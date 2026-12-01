import type { Write } from '../preset/model.js';
import { type BuiltCall, type CallContext, type CallFields, mcpToolName, type TrackerAdapter, type TrackerDocContext, type WriteTool } from './adapter.js';
import { ACCEPTED_TAGS } from '../lote/html.js';
import { jiraMarkdown, jiraPlainWiki } from './jira-markdown.js';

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
      return createCall(ctx.issueType(attrs.type!), fields, ctx);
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
  writeTool: (write) => WRITE_TOOLS[write],
  buildCall,
  readTools: READ_TOOLS,
  // No mcp-atlassian, as leituras se chamam jira_get_* e jira_search*; as escritas, outros nomes.
  readToolPattern: '^jira_(get_|search)',
  getIssueTool: 'jira_get_issue',
  listSubtasks: { tool: 'jira_search', how: 'JQL `parent = <chave>`' },
  getTransitionsTool: 'jira_get_transitions',
  textFormat: 'HTML restrito do lote, que a fábrica converte para o Jira',
  formatStamp: (stamp) => `\n\n----\n_${stamp}_`,
  renderHtml: (blocks, where) => (where?.op === 'link_issues' && where.field === 'comment' ? jiraPlainWiki(blocks) : jiraMarkdown(blocks)),
  keyPattern: '^[A-Z][A-Z0-9_]*-\\d+$',
  issueUpdatedField: 'updated',
  issueTrackerDoc,
};

function issueTrackerDoc(ctx: TrackerDocContext): string {
  const tool = (t: string) => `\`${mcpToolName(ctx.mcpServer, t)}\``;
  const states = ctx.states.map((s) => `| \`${s.state}\` | ${s.status} |`).join('\n');
  return `<!-- gerado pelo workcell apply a partir de factory/factory.yaml; não edite -->
# Issue tracker: Jira

As issues deste repositório ficam no Jira, projeto **${ctx.project}**, acessado só pelo servidor MCP
\`${ctx.mcpServer}\`. Este arquivo substitui o setup das skills externas: use estas regras sempre que
uma skill falar em "issue tracker".

## Ler

- Uma issue: ${tool('jira_get_issue')} com \`issue_key\` (ex.: \`${ctx.project}-123\`).
- Busca: ${tool('jira_search')} com JQL, sempre com \`project = ${ctx.project}\`.
- Subtarefas de uma issue: ${tool('jira_search')} com JQL \`parent = <chave>\`.
- Transições disponíveis: ${tool('jira_get_transitions')}, antes de mudar o status.
- Tipos de link: ${tool('jira_get_link_types')}.

## Gravar

Toda gravação passa pela estação da fábrica, que mostra o lote e pede o aval antes. Nunca grave
direto de uma skill externa.

| Ação | Ferramenta | Observação |
|---|---|---|
| Atualizar descrição ou campos | ${tool('jira_update_issue')} | \`fields\` é um texto JSON, ex.: \`{"description": "..."}\` |
| Criar issue | ${tool('jira_create_issue')} | \`project_key: ${ctx.project}\` |
| Criar subtarefa | ${tool('jira_create_issue')} | \`issue_type: ${ctx.subtaskType}\` e \`{"parent": "<chave da mãe>"}\` em \`additional_fields\` |
| Ligar issues (bloqueio) | ${tool('jira_create_issue_link')} | tipo \`Blocks\`; confira o nome com ${tool('jira_get_link_types')} |
| Comentar | ${tool('jira_add_comment')} | |
| Mudar o status | ${tool('jira_transition_issue')} | use o \`transition_id\` lido em ${tool('jira_get_transitions')} |

## Tipos de issue

${ctx.issueTypes.map((t) => `- ${t}`).join('\n')}

## Wayfinding operations

Como a skill wayfinder (estação mapear) se expressa neste Jira. A estação só desenha o mapa; ela
não resolve tickets, não dispara pesquisa em subagente e não cria branch.

- **O mapa é o próprio épico.** Destination, Notes, Decisions so far, Not yet specified e Out of
  scope vão na descrição do épico (${tool('jira_update_issue')}), como seções \`<h2>\`. Não crie outra
  issue para o mapa nem o rótulo \`wayfinder:map\`.
- **Ticket de decisão:** ${tool('jira_create_issue')} com \`issue_type: ${ctx.decisionType}\`, \`project_key: ${ctx.project}\`,
  o título com a pergunta, a descrição com a seção \`<h2>Question</h2>\` e o rótulo do tipo em
  \`additional_fields\`, ex.: \`{"labels": ["wayfinder-grilling"]}\` (\`wayfinder-research\`,
  \`wayfinder-prototype\`, \`wayfinder-grilling\`, \`wayfinder-task\`).
- **Ligado ao épico:** ${tool('jira_create_issue_link')} do ticket com o épico, tipo \`Relates\`.
- **Bloqueio:** ${tool('jira_create_issue_link')} tipo \`Blocks\`, na segunda passada, depois que todos os
  tickets têm chave. Confira os nomes dos tipos de link com ${tool('jira_get_link_types')}.
- **Tickets do mapa e fronteira:** ${tool('jira_search')} com JQL
  \`issue in linkedIssues(<chave do épico>, "relates to") AND statusCategory != Done\`; os
  bloqueados aparecem nos links \`is blocked by\` de cada um.

## Estados da fábrica

O status real de cada estado da fábrica. Quando uma skill externa falar em rótulo ou estado (ex.:
"ready-for-agent"), use o status do estado \`ready\`.

| Estado da fábrica | Status no Jira |
|---|---|
${states}

## Formato do texto

Descrições e comentários são escritos no HTML restrito do lote da estação, nunca em wiki markup nem
em Markdown: a fábrica converte o lote para o Jira por código, e o hook confere a gravação contra
essa conversão. Tags aceitas: ${ACCEPTED_TAGS.map((t) => `\`<${t}>\``).join(', ')}; atributos só
\`href\` (http ou https) em \`<a>\` e \`class="language-<nome>"\` no \`<code>\` dentro de \`<pre>\`.

| Para | Escreva |
|---|---|
| Título | \`<h2>Título</h2>\` |
| Negrito, itálico | \`<strong>negrito</strong>\`, \`<em>itálico</em>\` |
| Código na linha | \`<code>codigo</code>\` |
| Bloco de código | \`<pre><code class="language-ts">...</code></pre>\` |
| Lista | \`<ul><li>item</li></ul>\`; numerada: \`<ol>\` |
| Link | \`<a href="https://endereco">texto</a>\` |
| Tabela | \`<table>\` com uma linha de \`<th>\` e as linhas de \`<td>\` |

Quando o Jira não consegue gravar uma marcação sem mudar o texto, a escrita fica pendente com o
motivo. O carimbo da fábrica fecha cada texto gravado; ele é acrescentado na confirmação, não o escreva.
`;
}
