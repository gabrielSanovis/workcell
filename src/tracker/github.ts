import type { Write } from '../preset/model.js';
import {
  type BuiltCall,
  type CallContext,
  type CallFields,
  type IssueRead,
  mcpToolName,
  type ReadContext,
  type TrackerAdapter,
  type TrackerDocContext,
  UnsupportedWrite,
  type WriteTool,
} from './adapter.js';
import { ACCEPTED_TAGS } from '../lote/html.js';
import { githubMarkdown } from './github-markdown.js';
import { isRecord, pick } from './read.js';
import { generatedMd } from '../generate/types.js';
import { tGenerated } from '../i18n/generated.js';

/**
 * GitHub Issues through the official GitHub MCP server (`github/github-mcp-server`), with the
 * `issues_granular` and `issue_dependencies` features on. The granular tools give each factory write
 * its own tool, which is what the hook relies on to tell a transition from an edit: with the default
 * `issue_write`, editing the body and changing the labels would be the same tool.
 *
 * Inside the factory a GitHub issue keeps the `PROJECT-N` key every target uses (`WORKCELL-83`): the
 * board, the batch and the stamps do not change. Only this adapter and the hook know that GitHub wants
 * `owner`, `repo` and the number `N`.
 */

/** Features the server must run with, in `?features=` (remote) or `GITHUB_FEATURES` (local). */
export const GITHUB_FEATURES = ['issues_granular', 'issue_dependencies'] as const;

const REPO = { owner: 'repoOwner', repo: 'repoName' } as const;

const CREATE: WriteTool = {
  tool: 'create_issue',
  textField: 'body',
  args: { ...REPO, title: 'content', body: 'content', parent_issue_number: 'issueNumber' },
};

/** Arguments the factory accepts in each tool; the rest (assignees, milestone, state) is refused by the hook. */
const WRITE_TOOLS: Record<Write, WriteTool> = {
  update_issue: { tool: 'update_issue_body', textField: 'body', args: { ...REPO, issue_number: 'issueNumber', body: 'content' } },
  create_issue: CREATE,
  // A subtask is a sub-issue: the same creation with `parent_issue_number`.
  create_subtask: CREATE,
  link_issues: {
    tool: 'issue_dependency_write',
    args: { ...REPO, method: { oneOf: ['add'] }, type: { oneOf: ['blocking'] }, issue_number: 'issueNumber', related_issue_number: 'issueNumber' },
  },
  // The factory state is a label. The labels the issue already has are read first and kept: the call
  // replaces the whole list. Labels carry no batch text, so the rule is `free`, and the person still
  // confirms the call.
  transition_issue: { tool: 'update_issue_labels', args: { ...REPO, issue_number: 'issueNumber', labels: 'free' } },
  add_comment: { tool: 'add_issue_comment', textField: 'body', args: { ...REPO, issue_number: 'issueNumber', body: 'content' } },
};

function repoArgs(ctx: CallContext): { owner: string; repo: string } {
  const [owner = '', repo = ''] = (ctx.repository ?? '').split('/');
  return { owner, repo };
}

/** The issue number of a `PROJECT-N` key; a placeholder for a key the batch is still creating stays as it is. */
export function issueNumber(key: string): number | string {
  const m = /-(\d+)$/.exec(key);
  return m ? Number(m[1]) : key;
}

/** What GitHub cannot record in one call: one message per case, in the factory's language. */
type Unsupported = 'newLabels' | 'updateTitle' | 'updateLabels' | 'updateNoBody' | 'linkType' | 'linkComment' | 'transitionComment';

function unsupported(what: Unsupported, params: Record<string, string> = {}): never {
  throw new UnsupportedWrite(tGenerated(`generated.github.unsupported.${what}`, params));
}

function present(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined && !(Array.isArray(v) && v.length === 0)));
}

function createCall(fields: CallFields, ctx: CallContext, parent?: string, type?: string): BuiltCall {
  if (fields.labels?.length) unsupported('newLabels');
  const args = present({ ...repoArgs(ctx), title: fields.summary, body: fields.description, parent_issue_number: parent === undefined ? undefined : issueNumber(parent) });
  // The granular create tool takes no type and no labels: say so in the call instead of losing it quietly.
  return { tool: CREATE.tool, args, ...(type ? { note: tGenerated('generated.github.typeNote', { type }) } : {}) };
}

/**
 * Each batch write as a GitHub MCP call. `from Blocks to` is the dependency "from is blocking to".
 * What GitHub cannot take in the same call (a link comment, a transition comment, a new title) is
 * refused, so the person moves it to its own write instead of losing it.
 */
type Builder = (attrs: Record<string, string>, fields: CallFields, ctx: CallContext) => BuiltCall;

const at = (ctx: CallContext, ref: string) => ({ ...repoArgs(ctx), issue_number: issueNumber(ctx.key(ref)) });

const BUILDERS: Record<Write, Builder> = {
  update_issue: (attrs, fields, ctx) => {
    if (fields.summary !== undefined) unsupported('updateTitle');
    if (fields.labels?.length) unsupported('updateLabels');
    if (fields.description === undefined) unsupported('updateNoBody');
    return { tool: 'update_issue_body', args: { ...at(ctx, attrs.issue!), body: fields.description } };
  },
  // With `parent`, the new issue is a sub-issue of it (a decision ticket under its epic, station map).
  create_issue: (attrs, fields, ctx) => createCall(fields, ctx, attrs.parent === undefined ? undefined : ctx.key(attrs.parent), ctx.issueType(attrs.type!)),
  create_subtask: (attrs, fields, ctx) => createCall(fields, ctx, ctx.key(attrs.parent!)),
  link_issues: (attrs, fields, ctx) => {
    if (attrs.type !== 'Blocks') unsupported('linkType', { type: attrs.type ?? '' });
    if (fields.comment !== undefined) unsupported('linkComment');
    return {
      tool: 'issue_dependency_write',
      args: { ...repoArgs(ctx), method: 'add', type: 'blocking', issue_number: issueNumber(ctx.key(attrs.from!)), related_issue_number: issueNumber(ctx.key(attrs.to!)) },
    };
  },
  add_comment: (attrs, fields, ctx) => ({ tool: 'add_issue_comment', args: { ...at(ctx, attrs.issue!), body: fields.comment } }),
  transition_issue: (attrs, fields, ctx) => {
    if (fields.comment !== undefined) unsupported('transitionComment');
    const status = ctx.status(attrs.state!, attrs.issue);
    return {
      tool: 'update_issue_labels',
      args: { ...at(ctx, attrs.issue!), labels: `<issue labels with "${status}">` },
      note: tGenerated('generated.github.transitionNote', { status }),
    };
  },
};

const NUMBER_ARGS = ['issue_number', 'parent_issue_number', 'related_issue_number'];

/**
 * A call that waits for an issue created in the same batch carries its marker in a number argument: the
 * note says it takes the number, not the `PROJECT-N` key the station's text talks about.
 */
function buildCall(write: Write, attrs: Record<string, string>, fields: CallFields, ctx: CallContext): BuiltCall {
  const call = BUILDERS[write](attrs, fields, ctx);
  if (!NUMBER_ARGS.some((arg) => typeof call.args[arg] === 'string')) return call;
  const marker = tGenerated('generated.github.markerNote', { project: ctx.project });
  return { ...call, note: call.note ? `${call.note}; ${marker}` : marker };
}

const READ_TOOLS = ['issue_read', 'search_issues', 'list_issues', 'list_issue_types', 'get_label', 'list_label'] as const;

/** Label names of a GitHub issue: plain names or `{ name }` objects. */
function labelNames(issue: Record<string, unknown>): string[] {
  const labels = Array.isArray(issue.labels) ? issue.labels : [];
  return labels.map((l) => (typeof l === 'string' ? l : isRecord(l) && typeof l.name === 'string' ? l.name : '')).filter((l) => l !== '');
}

/**
 * The issue read by `issue_read` with `method: get`. The status is the label of a factory state, and the
 * type is the issue type or the label of a preset type. Other methods (comments, sub-issues, labels) are
 * reads too, but not of the issue itself.
 */
function readIssue(input: Record<string, unknown>, issue: Record<string, unknown>, ctx: ReadContext): IssueRead | undefined {
  if (input.method !== undefined && input.method !== 'get') return undefined;
  if (!sameRepository(input, ctx.repository)) return undefined;
  const labels = labelNames(issue);
  const statuses = new Set(Object.values(ctx.states));
  const types = new Set(Object.values(ctx.issueTypes));
  const number = typeof issue.number === 'number' ? issue.number : Number(input.issue_number);
  const read: IssueRead = {
    key: Number.isInteger(number) && number > 0 ? `${ctx.project}-${number}` : undefined,
    summary: pick(issue, ['title']),
    status: labels.find((l) => statuses.has(l)),
    type: pick(issue, ['type', 'name'], ['type']) ?? labels.find((l) => types.has(l)),
    description: pick(issue, ['body']),
    updated: pick(issue, [ctx.updatedField]),
  };
  return Object.fromEntries(Object.entries(read).filter(([, v]) => v !== undefined)) as IssueRead;
}

/** The remote server takes the features in `?features=` (the `X-MCP-Features` header would win over it). */
function mcpUrlProblem(url: URL): string | undefined {
  const on = new Set((url.searchParams.get('features') ?? '').split(',').map((f) => f.trim()));
  const missing = GITHUB_FEATURES.filter((f) => !on.has(f));
  return missing.length ? tGenerated('generated.github.featuresMissing', { features: GITHUB_FEATURES.join(','), missing: missing.join(', ') }) : undefined;
}

/**
 * The call is about the target's repository. A read of another repository (an issue of a library the
 * agent looked up) must not become, or mark as missing, the item with the same number.
 */
function sameRepository(input: Record<string, unknown>, repository: string | undefined): boolean {
  if (!repository) return true;
  const [owner = '', repo = ''] = repository.toLowerCase().split('/');
  return String(input.owner ?? '').toLowerCase() === owner && String(input.repo ?? '').toLowerCase() === repo;
}

function askedKey(input: Record<string, unknown>, project: string, repository?: string): string | undefined {
  if (!sameRepository(input, repository)) return undefined;
  const n = Number(input.issue_number);
  return Number.isInteger(n) && n > 0 ? `${project}-${n}` : undefined;
}

/** The new issue's number, from the JSON `number` field or the issue URL in the response. */
function createdKey(text: string, project: string): string | undefined {
  const m = /"number"\s*:\s*(\d+)/.exec(text) ?? /\/issues\/(\d+)\b/.exec(text);
  return m ? `${project}-${m[1]}` : undefined;
}

export const github: TrackerAdapter = {
  type: 'github',
  displayName: 'GitHub',
  place: 'label',
  writeTool: (write) => WRITE_TOOLS[write],
  buildCall,
  readTools: READ_TOOLS,
  readToolPattern: `^(${READ_TOOLS.join('|')})$`,
  getIssueTool: 'issue_read',
  listSubtasks: { tool: 'issue_read', how: (locale) => tGenerated('generated.github.subtasksHow', {}, locale) },
  // There are no transitions: the station reads the labels the issue has before replacing them.
  getTransitionsTool: 'issue_read',
  textFormat: 'HTML restrito do lote, que a fábrica converte para o Markdown do GitHub',
  formatStamp: (stamp) => `\n\n----\n_${stamp}_`,
  renderHtml: (blocks) => githubMarkdown(blocks),
  keyPattern: '^[A-Z][A-Z0-9_]*-\\d+$',
  issueUpdatedField: 'updated_at',
  issueTrackerDoc,
  readIssue,
  askedKey,
  createdKey,
  // The `gh` CLI is usually installed and signed in: an issue edit or comment through it would skip the hook.
  shellDenied: ['gh issue', 'gh api'],
  // The general GitHub MCP server, remote or local, writes to the same issues by another name.
  otherServerPattern: 'api\\.githubcopilot\\.com|github-mcp-server|server-github',
  keyScheme: 'Bearer',
  keyHeader: 'Authorization',
  requiredKeys: ['repository'],
  mcpUrlProblem,
};

function issueTrackerDoc(ctx: TrackerDocContext): string {
  const tool = (name: string) => `\`${mcpToolName(ctx.mcpServer, name)}\``;
  const params = {
    generatedMd: generatedMd(ctx.locale),
    project: ctx.project,
    repository: ctx.repository ?? '',
    mcpServer: ctx.mcpServer,
    decisionType: ctx.decisionType,
    issueTypes: ctx.issueTypes.map((type) => `- ${type}`).join('\n'),
    states: ctx.states.map((s) => `| \`${s.state}\` | \`${s.status}\` |`).join('\n'),
    tags: ACCEPTED_TAGS.map((tag) => `\`<${tag}>\``).join(', '),
    issueRead: tool('issue_read'),
    search: tool('search_issues'),
    updateBody: tool('update_issue_body'),
    createIssue: tool('create_issue'),
    dependency: tool('issue_dependency_write'),
    addComment: tool('add_issue_comment'),
    updateLabels: tool('update_issue_labels'),
  };
  return tGenerated('generated.github.issueTrackerDoc', params, ctx.locale);
}
