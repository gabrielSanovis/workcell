import { checkArgs, type ForgeArgContext } from '../hooks/arg-rules.js';
import { message } from '../hooks/common.js';
import { getLocale, hookMessages, LOCALES, t } from '../i18n/index.js';
import { blockText } from '../lote/blocks.js';
import { normalizeText } from '../lote/normalize.js';
import type { ArgRule, BuiltCall, WriteTool } from './adapter.js';
import { UnsupportedWrite } from './adapter.js';
import type { ForgeAdapter, ForgeCallInput, ForgeFinding, ReviewCall } from './declarative/forge-adapter.js';
import { type ChecksRead, readChecks, readPullRequest, readReviews, readThreads, roleOfCall } from './declarative/forge-reads.js';
import { READ_ROLES, type ReadRole } from './declarative/forge-spec.js';
import type { ForgeWrite } from './declarative/spec.js';
import { isRecord } from './read.js';

/**
 * The conformance suite of a forge adapter (spec 009, contracts/forge-adapter.md, "Conformance"), with no
 * network: the adapter's own calls pass its own rules, the same calls about another branch, pull request,
 * commit or repository do not, and each read role reads its recorded answer.
 */

/** The files of `examples/`, by name without `.json`: `{ input, response }` per role, and the addresses of `remotes`. */
export type ForgeExamples = Record<string, unknown>;

const REPOSITORY = 'example-org/app';
const SHA = '4f1c0a9d2b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c';
const OTHER_SHA = 'b7e8c6a5d3f1e0b9c8a7d6e5f4a3b2c4f1c0a9d2';
const STATION = 'implement';
const BODY = 'Text of a person.\n\n<!-- workcell:handoff:begin -->\nAnother station.\n<!-- workcell:handoff:end -->';
const TITLE = 'Sample title';
const TEXT = 'Sample text with **emphasis**.';
const COMMENT_ID = '4788586617';
const REVIEW = 'Sample summary of the review.';
const FINDINGS: ForgeFinding[] = [
  { path: 'src/login.ts', line: 42, text: 'First finding.' },
  { text: 'Finding with no place.' },
  { path: 'src/old.ts', line: 12, startLine: 9, side: 'old', text: 'Second finding.' },
];

const INPUT: ForgeCallInput = {
  attrs: { issue: 'DEMO-101', commit: SHA, to: COMMENT_ID },
  fields: { summary: TITLE, description: TEXT, comment: TEXT },
  ctx: { repository: REPOSITORY, base: 'main', branch: 'factory/demo-101', station: STATION, draft: true, pullRequest: { number: 57, body: BODY } },
  review: REVIEW,
  findings: FINDINGS,
};

/** The context the hook has for the sample; each `change` is what another item, write or plant would have. */
function context(input: ForgeCallInput, finding: ForgeFinding | undefined, change: Partial<ForgeArgContext> = {}): ForgeArgContext {
  const { ctx } = input;
  return {
    branch: ctx.branch,
    base: ctx.base,
    ...(ctx.pullRequest ? { pullNumber: ctx.pullRequest.number } : {}),
    commit: SHA,
    block: { body: ctx.pullRequest?.body ?? '', station: STATION, text: blockText(TEXT, SHA) },
    ...(finding ? { finding } : {}),
    findings: FINDINGS.filter((f) => f.path !== undefined),
    reviewComments: [COMMENT_ID],
    ...change,
  };
}

function refusal(tool: WriteTool, call: BuiltCall, forge: ForgeArgContext, repository = REPOSITORY): string {
  const manifest = { messages: hookMessages(getLocale()) };
  const approved = normalizeText([TITLE, TEXT, REVIEW, ...FINDINGS.map((f) => f.text)].join('\n'));
  return checkArgs({ project: '', repository, approved, forge, msg: (key, params) => message(manifest, key, params) }, call.args, tool.args);
}

const rulesOf = (args: Record<string, ArgRule>): ArgRule[] => Object.values(args).flatMap((rule) => (typeof rule === 'object' && 'list' in rule ? [rule, ...rulesOf(rule.list)] : [rule]));

/** What each rule compares, changed: with the rule in the call, the changed context must refuse it. */
const OTHER: Partial<Record<string, Partial<ForgeArgContext>>> = {
  itemBranch: { branch: 'factory/demo-999' },
  baseBranch: { base: 'develop' },
  pullNumber: { pullNumber: 58 },
  commit: { commit: OTHER_SHA },
  block: { block: { body: 'Another text.', station: STATION, text: blockText(TEXT, SHA) } },
  reviewComment: { reviewComments: ['1'] },
};

/** The rules an operation cannot be without: they are what ties its call to the item. */
const NEEDS: Record<ForgeWrite, string[]> = {
  open_pull_request: ['itemBranch', 'baseBranch', 'block'],
  update_pull_request: ['pullNumber', 'block'],
  submit_review: ['pullNumber'],
  reply_review_comment: ['reviewComment'],
  pull_request_comment: ['pullNumber'],
  merge: ['pullNumber', 'commit'],
};

function callProblems(op: string, tool: WriteTool, call: BuiltCall, input: ForgeCallInput, finding?: ForgeFinding): string[] {
  const refused = refusal(tool, call, context(input, finding));
  if (refused) return [t('preset.conformance.refused', { op, why: refused })];
  const rules = rulesOf(tool.args);
  const accepted = Object.entries(OTHER).filter(([rule, change]) => rules.includes(rule as ArgRule) && refusal(tool, call, context(input, finding, change)) === '');
  const anyRepository = refusal(tool, call, context(input, finding), 'another-org/other') === '';
  return [...accepted.map(([name]) => name), ...(anyRepository ? ['repository'] : [])].map((name) => t('preset.conformance.forge.accepted', { op, name }));
}

function needsProblems(op: ForgeWrite, tools: WriteTool[]): string[] {
  const uses = (tool: WriteTool, rule: string): boolean => rulesOf(tool.args).includes(rule as ArgRule);
  return NEEDS[op].filter((rule) => !tools.every((tool) => uses(tool, rule))).map((rule) => t('preset.conformance.forge.unused', { op, rule }));
}

const has = (call: BuiltCall, text: string): boolean => JSON.stringify(call.args).includes(JSON.stringify(text).slice(1, -1));

/** The stamp goes at the end of a text of the batch, or inside the block. */
function stampProblem(op: string, tool: WriteTool, call: BuiltCall): string[] {
  if (tool.textField === undefined || op === 'merge') return [];
  const rule = tool.args[tool.textField];
  const ok = (rule === 'content' || rule === 'block') && typeof call.args[tool.textField] === 'string';
  return ok ? [] : [t('preset.conformance.noStamp', { op, field: tool.textField })];
}

function operationProblems(adapter: ForgeAdapter, op: Exclude<ForgeWrite, 'submit_review'>): string[] {
  const tool = adapter.writeTools(op).call!;
  // A pull request is opened for an item that has none.
  const input = op === 'open_pull_request' ? { ...INPUT, ctx: { ...INPUT.ctx, pullRequest: undefined } as ForgeCallInput['ctx'] } : INPUT;
  let call: BuiltCall;
  try {
    call = adapter.buildCall(op, input);
  } catch (e) {
    if (e instanceof UnsupportedWrite) return [t('preset.conformance.noCall', { op })];
    throw e;
  }
  const lost = op === 'merge' ? [] : [...(has(call, TEXT) ? [] : ['text']), ...(op === 'open_pull_request' && !has(call, TITLE) ? ['summary'] : [])];
  return [
    ...callProblems(op, tool, call, input),
    ...needsProblems(op, [tool]),
    ...stampProblem(op, tool, call),
    ...(lost.length > 0 ? [t('preset.conformance.lost', { op, names: lost.join(', ') })] : []),
  ];
}

function reviewProblems(adapter: ForgeAdapter): string[] {
  const op = 'submit_review';
  const tools = adapter.writeTools(op);
  const calls = adapter.buildReview(INPUT);
  const toolOf = (call: ReviewCall): WriteTool => tools.call ?? tools[call.step]!;
  const placed = FINDINGS.filter((f) => f.path !== undefined);
  const comments = calls.filter((c) => c.step === 'comment');
  const last = calls.at(-1)!;
  const published = has(last, REVIEW) && (tools.call !== undefined || (calls[0]!.step === 'open' && comments.length === placed.length && comments.every((c, i) => has(c, placed[i]!.text))));
  return [
    ...calls.flatMap((call) => callProblems(`${op} (${call.step})`, toolOf(call), call, INPUT, call.finding === undefined ? undefined : FINDINGS[call.finding])),
    ...needsProblems(op, Object.values(tools)),
    ...calls.filter((c) => c.step !== 'open').flatMap((call) => stampProblem(`${op} (${call.step})`, toolOf(call), call)),
    ...(published ? [] : [t('preset.conformance.forge.review')]),
  ];
}

/** The text of a batch cannot open or close a block of the body, not even written as code. */
function markerProblems(adapter: ForgeAdapter): string[] {
  const marker = '<!-- workcell:implement:end -->';
  const samples = [adapter.renderHtml([{ kind: 'p', children: [{ kind: 'text', text: marker }] }]), adapter.renderHtml([{ kind: 'p', children: [{ kind: 'code', text: marker }] }])];
  return samples.some((r) => 'text' in r && r.text.includes(marker)) ? [t('preset.conformance.forge.marker')] : [];
}

function remoteProblems(adapter: ForgeAdapter, examples: ForgeExamples): string[] {
  const addresses = examples.remotes;
  if (!Array.isArray(addresses) || addresses.length === 0) return [t('preset.conformance.forge.example', { name: 'remotes' })];
  const read = (address: string): string | undefined => adapter.repositoryOf(address)?.toLowerCase();
  return addresses.map(String).flatMap((address) => {
    const other = address.replace(REPOSITORY, 'another-org/other');
    const wrong = [...(read(address) === REPOSITORY ? [] : [[address, REPOSITORY]]), ...(read(other) === 'another-org/other' ? [] : [[other, 'another-org/other']])];
    return wrong.map(([a = '', repository = '']) => t('preset.conformance.forge.remote', { address: a, repository }));
  });
}

interface RoleResult {
  /** The fields the role did not read. */
  missing: string[];
  complete: boolean;
}

const checksResult = (read: ChecksRead | undefined): RoleResult | undefined => read && { missing: read.count > 0 && read.pending.length < read.count ? [] : ['state'], complete: read.complete };

/** Which of the role's mapped fields the answer gave: each one, at least in one item. */
function readRole({ spec }: ForgeAdapter, role: ReadRole, input: Record<string, unknown>, response: unknown): RoleResult | undefined {
  const mapped = Object.keys(spec.reads.roles[role]!.fields);
  const missingIn = (items: object[], skip: string[] = []): string[] => mapped.filter((name) => !skip.includes(name) && !items.some((item) => (item as Record<string, unknown>)[name] !== undefined));
  if (role === 'pullRequest') {
    const read = readPullRequest(spec, input, response, REPOSITORY);
    return read && { missing: [...missingIn([read], ['headRepository']), ...(read.body === '' ? ['body'] : [])], complete: true };
  }
  if (role === 'checks' || role === 'statuses') return checksResult(readChecks(spec, role, input, response));
  const read = role === 'reviews' ? readReviews(spec, input, response) : readThreads(spec, input, response);
  return read && { missing: missingIn(read.items), complete: read.complete };
}

function roleProblems(adapter: ForgeAdapter, examples: ForgeExamples): string[] {
  const { roles } = adapter.spec.reads;
  return READ_ROLES.filter((role) => roles[role]).flatMap((role) => {
    const read = (name: string): RoleResult | string => {
      const example = examples[name];
      if (example === undefined) return t('preset.conformance.forge.example', { name });
      const { input, response } = isRecord(example) ? example : {};
      if (!isRecord(input) || roleOfCall(adapter.spec, roles[role]!.tool, input, REPOSITORY) !== role) return t('preset.conformance.forge.role', { name, fields: 'input' });
      return readRole(adapter, role, input, response) ?? t('preset.conformance.forge.role', { name, fields: Object.keys(roles[role]!.fields).join(', ') });
    };
    const whole = read(role);
    const problems = typeof whole === 'string' ? [whole] : [...whole.missing, ...(whole.complete ? [] : ['total'])].map((fields) => t('preset.conformance.forge.role', { name: role, fields }));
    if (!roles[role]!.total && !roles[role]!.pages) return problems;
    const page = read(`${role}.partial`);
    if (typeof page === 'string') return [...problems, page];
    return page.complete ? [...problems, t('preset.conformance.forge.partial', { name: `${role}.partial` })] : problems;
  });
}

function documentProblems(adapter: ForgeAdapter): string[] {
  const ctx = { repository: REPOSITORY, base: 'main', branch: 'factory/{key}', mcpServer: 'conformance-server', gitServer: 'conformance-git' };
  return LOCALES.flatMap((locale) => {
    const text = adapter.forgeDoc({ ...ctx, locale });
    const missing = Object.values(ctx).filter((value) => !text.includes(value));
    return missing.length > 0 ? [t('preset.conformance.document', { locale, missing: missing.join(', ') })] : [];
  });
}

/** What is wrong with a forge adapter, one sentence per problem; none when it conforms. */
export function forgeProblems(adapter: ForgeAdapter, examples: ForgeExamples): string[] {
  return [
    ...new Set([
      ...adapter.writes.flatMap((op) => (op === 'submit_review' ? reviewProblems(adapter) : operationProblems(adapter, op))),
      ...markerProblems(adapter),
      ...remoteProblems(adapter, examples),
      ...roleProblems(adapter, examples),
      ...documentProblems(adapter),
      ...(adapter.formatStamp('conformance stamp').includes('conformance stamp') ? [] : [t('preset.conformance.stamp')]),
    ]),
  ];
}
