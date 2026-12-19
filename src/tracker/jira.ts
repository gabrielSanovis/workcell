import type { Write } from '../preset/model.js';
import { type BuiltCall, type CallContext, type CallFields, type IssueRead, mcpToolName, type ReadContext, type TrackerAdapter, type TrackerDocContext, type WriteTool } from './adapter.js';
import { pick } from './read.js';
import { ACCEPTED_TAGS } from '../lote/html.js';
import { jiraMarkdown, jiraPlainWiki } from './jira-markdown.js';
import { generatedMd } from '../generate/types.js';
import { tGenerated } from '../i18n/generated.js';

/** Tipos de link que as estações usam: bloqueio entre decisões e subtarefas, e decisão ligada ao épico. */
export const LINK_TYPES = ['Blocks', 'Relates'];

/**
 * Criar issue ou subtarefa: título, descrição e rótulos têm de estar no lote; o pai é uma issue do
 * projeto. `assignee`, `components` e o resto dos `additional_fields` não são aceitos.
 */
const CREATE: WriteTool = {
  tool: 'jira_create_issue',
  textField: 'description',
  args: {
    project_key: 'projectKey',
    summary: 'content',
    issue_type: 'free',
    description: 'content',
    additional_fields: { json: { parent: 'issueKey', labels: 'contentList' } },
  },
};

/**
 * Ferramentas de escrita do `mcp-atlassian` 0.24.8 ou mais novo. Os argumentos de cada uma são os que
 * as estações usam; o resto (`attachments`, que lê arquivos do disco do servidor, `assignee`, `fields`
 * da transição) é recusado pelo hook.
 */
const WRITE_TOOLS: Record<Write, WriteTool> = {
  update_issue: {
    tool: 'jira_update_issue',
    textField: 'fields.description',
    jsonContainer: true,
    args: { issue_key: 'issueKey', fields: { json: { summary: 'content', description: 'content', labels: 'contentList' } } },
  },
  create_issue: CREATE,
  // O tipo real da subtarefa vem de tracker.issueTypes.Subtask; o docs/agents/issue-tracker.md o informa às skills.
  create_subtask: CREATE,
  // O jira_create_issue_link grava o comment sem passar pelo conversor de Markdown do servidor, ao
  // contrário das outras escritas: o campo vai convertido direto para wiki markup (jiraPlainWiki).
  link_issues: {
    tool: 'jira_create_issue_link',
    textField: 'comment',
    args: { link_type: { oneOf: LINK_TYPES }, inward_issue_key: 'issueKey', outward_issue_key: 'issueKey', comment: 'content' },
  },
  transition_issue: { tool: 'jira_transition_issue', textField: 'comment', args: { issue_key: 'issueKey', transition_id: 'free', comment: 'content' } },
  add_comment: { tool: 'jira_add_comment', textField: 'comment', args: { issue_key: 'issueKey', comment: 'content' } },
};

/** Só os campos que vieram: argumento vazio não vai na chamada (o hook recusa argumento sem regra). */
function present(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0)));
}

function createCall(issueType: string, fields: CallFields, ctx: CallContext, parent?: string): BuiltCall {
  const extra = present({ parent, labels: fields.labels });
  return {
    tool: CREATE.tool,
    args: present({
      project_key: ctx.project,
      summary: fields.summary,
      issue_type: issueType,
      description: fields.description,
      // O mcp-atlassian recebe additional_fields como texto JSON.
      additional_fields: Object.keys(extra).length ? JSON.stringify(extra) : undefined,
    }),
  };
}

/**
 * Cada escrita do lote como chamada do `mcp-atlassian`. `from`/`to` de um link: `from` vai em
 * `inward_issue_key` e `to` em `outward_issue_key` ("from Blocks to": from bloqueia to). A transição
 * precisa do id lido em `jira_get_transitions`, que só existe na hora.
 */
function buildCall(write: Write, attrs: Record<string, string>, fields: CallFields, ctx: CallContext): BuiltCall {
  switch (write) {
    case 'update_issue': {
      const changed = present({ summary: fields.summary, description: fields.description, labels: fields.labels });
      return { tool: 'jira_update_issue', args: { issue_key: ctx.key(attrs.issue!), fields: JSON.stringify(changed) } };
    }
    case 'create_issue':
      // A parent on a new issue is Jira's `parent` field (an epic's child in team-managed projects).
      return createCall(ctx.issueType(attrs.type!), fields, ctx, attrs.parent === undefined ? undefined : ctx.key(attrs.parent));
    case 'create_subtask':
      return createCall(ctx.subtaskType, fields, ctx, ctx.key(attrs.parent!));
    case 'link_issues':
      return {
        tool: 'jira_create_issue_link',
        args: present({ link_type: attrs.type, inward_issue_key: ctx.key(attrs.from!), outward_issue_key: ctx.key(attrs.to!), comment: fields.comment }),
      };
    case 'add_comment':
      return { tool: 'jira_add_comment', args: { issue_key: ctx.key(attrs.issue!), comment: fields.comment } };
    case 'transition_issue': {
      const status = ctx.status(attrs.state!, attrs.issue);
      return {
        tool: 'jira_transition_issue',
        args: present({ issue_key: ctx.key(attrs.issue!), transition_id: `<id da transição para "${status}">`, comment: fields.comment }),
        note: `leia as transições com jira_get_transitions e troque o marcador pelo id da que leva a "${status}"; se não houver, avise a pessoa`,
      };
    }
  }
}

const READ_TOOLS = ['jira_get_issue', 'jira_search', 'jira_get_transitions', 'jira_get_link_types', 'jira_get_project_issues'] as const;

export const jira: TrackerAdapter = {
  type: 'jira',
  displayName: 'Jira',
  place: 'status',
  writeTool: (write) => WRITE_TOOLS[write],
  buildCall,
  readTools: READ_TOOLS,
  // No mcp-atlassian, as leituras se chamam jira_get_* e jira_search*; as escritas, outros nomes.
  readToolPattern: '^jira_(get_|search)',
  getIssueTool: 'jira_get_issue',
  listSubtasks: { tool: 'jira_search', how: (locale) => tGenerated('generated.jira.subtasksHow', {}, locale) },
  getTransitionsTool: 'jira_get_transitions',
  textFormat: 'HTML restrito do lote, que a fábrica converte para o Jira',
  formatStamp: (stamp) => `\n\n----\n_${stamp}_`,
  renderHtml: (blocks, where) => (where?.op === 'link_issues' && where.field === 'comment' ? jiraPlainWiki(blocks) : jiraMarkdown(blocks)),
  keyPattern: '^[A-Z][A-Z0-9_]*-\\d+$',
  issueUpdatedField: 'updated',
  issueTrackerDoc,
  readIssue,
  askedKey: (input) => (typeof input.issue_key === 'string' ? input.issue_key : undefined),
  createdKey,
};

/** The issue read in `mcp-atlassian`: its simplified object or the Jira API format. */
function readIssue(input: Record<string, unknown>, issue: Record<string, unknown>, ctx: ReadContext): IssueRead {
  const updated = ctx.updatedField;
  const read: IssueRead = {
    key: pick(issue, ['key']) ?? (typeof input.issue_key === 'string' ? input.issue_key : undefined),
    summary: pick(issue, ['summary'], ['fields', 'summary']),
    status: pick(issue, ['status', 'name'], ['status'], ['fields', 'status', 'name']),
    type: pick(issue, ['issue_type', 'name'], ['issuetype', 'name'], ['fields', 'issuetype', 'name']),
    description: pick(issue, ['description'], ['fields', 'description']),
    updated: pick(issue, [updated], ['fields', updated]),
  };
  return Object.fromEntries(Object.entries(read).filter(([, v]) => v !== undefined)) as IssueRead;
}

/** The key of the created issue, in the target's project: in the JSON `key` field or anywhere in the text. */
function createdKey(text: string, project: string): string | undefined {
  const p = project.replace(/[^A-Za-z0-9_]/g, '');
  const m = new RegExp(`"key"\\s*:\\s*"(${p}-\\d+)"`).exec(text) ?? new RegExp(`\\b(${p}-\\d+)\\b`).exec(text);
  return m?.[1];
}

function issueTrackerDoc(ctx: TrackerDocContext): string {
  const tool = (name: string) => `\`${mcpToolName(ctx.mcpServer, name)}\``;
  const params = {
    generatedMd: generatedMd(ctx.locale),
    project: ctx.project,
    mcpServer: ctx.mcpServer,
    subtaskType: ctx.subtaskType,
    decisionType: ctx.decisionType,
    issueTypes: ctx.issueTypes.map((type) => `- ${type}`).join('\n'),
    states: ctx.states.map((s) => `| \`${s.state}\` | ${s.status} |`).join('\n'),
    tags: ACCEPTED_TAGS.map((tag) => `\`<${tag}>\``).join(', '),
    getIssue: tool('jira_get_issue'),
    search: tool('jira_search'),
    getTransitions: tool('jira_get_transitions'),
    getLinkTypes: tool('jira_get_link_types'),
    updateIssue: tool('jira_update_issue'),
    createIssue: tool('jira_create_issue'),
    createLink: tool('jira_create_issue_link'),
    addComment: tool('jira_add_comment'),
    transitionIssue: tool('jira_transition_issue'),
  };
  return tGenerated('generated.jira.issueTrackerDoc', params, ctx.locale);
}
