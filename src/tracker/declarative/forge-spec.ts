import { FORGE_ARG_RULES } from '../adapter.js';
import { isRecord } from '../read.js';
import {
  type AdapterOrigin,
  adapterKind,
  type AdapterSpec,
  approval,
  type Approval,
  checkCall,
  checkDocTemplates,
  checkFloor,
  checkReads,
  checkSharedTools,
  createdKeyOf,
  ENGINE_OPERATIONS,
  exactPattern,
  fail,
  FORGE_WRITES,
  type ForgeWrite,
  type Language,
  type Message,
  messagesOf,
  obj,
  operation,
  operationClass,
  type OperationClass,
  type OperationSpec,
  pattern,
  server,
  str,
  strList,
  text,
  toolName,
} from './spec.js';

/**
 * The adapter file of a forge (`kind: forge`, spec 009, contracts/forge-adapter.md): what ties one MCP
 * server to the pull requests of a repository. The parts it shares with a tracker's are read by
 * `spec.ts`; `forge-adapter.ts` turns the result into what the engine talks to.
 */

/** The expressions a forge's call may use. */
const FORGE: Language = {
  argRules: ['content', 'contentList', 'repoOwner', 'repoName', 'free', ...FORGE_ARG_RULES],
  listRule: true,
  expressions: [
    'repository', 'repository.owner', 'repository.name', 'branch', 'base', 'pullRequest', 'commit', 'draft', 'to',
    'path', 'line', 'startLine', 'side', 'startSide', 'finding', 'findings', 'review', 'field', 'attr', 'block',
  ],
  withArg: ['field', 'attr', 'block'],
};

export const REVIEW_STEPS = ['open', 'comment', 'submit'] as const;
export type ReviewStep = (typeof REVIEW_STEPS)[number];

/** A review published by steps, for a forge with no tool that takes the whole review (contracts/review.md). */
export interface SteppedReview {
  class: OperationClass;
  approval?: Approval;
  steps: Record<ReviewStep, OperationSpec>;
}

/** An operation in one call; `finding` is the template of each item of `{findings}`. */
export type SingleCall = OperationSpec & { finding?: Record<string, unknown> };

/** A path in the response, or an extractor: 008's `arg` and `from`, and the two that 009 adds. */
export type ForgeAlternative =
  | string[]
  | { arg: string }
  | { from: ForgeAlternative[]; format?: string }
  | { map: string[]; values: Record<string, string>; else?: string }
  | { match: string[]; pattern: string };

/**
 * How a tool answers by pages when it does not say how many items there are: the argument with the size
 * of the page, the largest size, and the arguments that ask for another page.
 */
export interface PagesSpec {
  size: string;
  max: number;
  other: string[];
}

export interface RoleSpec {
  tool: string;
  only?: { arg: string; in: string[] };
  sameRepository?: boolean;
  updatedField?: string;
  /** The path of the list in the response; empty = the response is the list. */
  list?: string[];
  total?: string[];
  pages?: PagesSpec;
  with?: Record<string, unknown>;
  shaField?: string[];
  comments?: string[];
  fields: Record<string, ForgeAlternative[]>;
}

export const READ_ROLES = ['pullRequest', 'checks', 'statuses', 'reviews', 'threads'] as const;
export type ReadRole = (typeof READ_ROLES)[number];

export interface ForgeSpec {
  adapterSchema: 1;
  type: string;
  kind: 'forge';
  displayName: string;
  place: 'pullRequest';
  server: AdapterSpec['server'];
  remotes: string[];
  shell?: { program: string; reads: string[] };
  pipelines: string[];
  ci: string[];
  denied: string[];
  text: AdapterSpec['text'];
  operations: Partial<Record<ForgeWrite, SingleCall>>;
  review: SteppedReview | SingleCall;
  /** The adapter's words for the sides of a diff. */
  sides: { new: string; old: string };
  reads: { tools: string[]; pattern: string; roles: Partial<Record<ReadRole, RoleSpec>>; diff?: Pick<RoleSpec, 'tool' | 'only'> };
  createdKey: AdapterSpec['createdKey'];
  messages: Record<string, Message>;
  doc: Record<string, string>;
}

export const isStepped = (review: SteppedReview | SingleCall): review is SteppedReview => 'steps' in review;

const REQUIRED: readonly ForgeWrite[] = ['open_pull_request', 'update_pull_request', 'submit_review'];
/** What each operation that carries a text needs: the argument where the stamp goes. */
const WITH_TEXT: readonly string[] = ['open_pull_request', 'update_pull_request', 'reply_review_comment', 'pull_request_comment'];

/** The argument of the stamp exists: the hook would have nowhere to write it. */
function needsText(op: OperationSpec, where: string): void {
  if (op.textField === undefined || !(op.textField.split('.')[0]! in op.args)) fail('adapter-schema', `${where}.textField`, 'textFieldMissing');
}

function singleCall(raw: unknown, where: string, messages: Record<string, unknown>): SingleCall {
  const value = obj(raw, where);
  const op = operation(value, where, messages, FORGE);
  const lists = Object.entries(op.call).filter(([, template]) => template === '{findings}');
  if (lists.length === 0 && value.finding === undefined) return op;
  const rule = lists.length === 1 ? op.args[lists[0]![0]] : undefined;
  if (typeof rule !== 'object' || !('list' in rule) || !isRecord(value.finding)) fail('adapter-schema', `${where}.finding`, 'findingTemplate');
  checkCall(value.finding, rule.list, `${where}.finding`, FORGE);
  return { ...op, finding: value.finding };
}

/** One step reads as an operation whose class and approval are the review's. */
function step(raw: unknown, where: string, parent: Record<string, unknown>, messages: Record<string, unknown>): OperationSpec {
  return operation({ ...obj(raw, where), class: parent.class, ...(parent.approval === undefined ? {} : { approval: parent.approval }) }, where, messages, FORGE);
}

function steppedReview(value: Record<string, unknown>, where: string, messages: Record<string, unknown>): SteppedReview {
  for (const key of ['tool', 'args', 'call', 'textField', 'finding']) if (value[key] !== undefined) fail('adapter-schema', `${where}.${key}`, 'reviewShape');
  const raw = obj(value.steps, `${where}.steps`);
  const missing = REVIEW_STEPS.filter((name) => raw[name] === undefined);
  if (missing.length > 0) fail('incomplete-review-steps', `${where}.steps`, 'incompleteSteps', { missing: missing.join(', ') });
  for (const name of Object.keys(raw)) if (!(REVIEW_STEPS as readonly string[]).includes(name)) fail('adapter-schema', `${where}.steps.${name}`, 'expectedOneOf', { values: REVIEW_STEPS.join(', ') });
  const cls = operationClass(value.class, `${where}.class`);
  const appr = approval(value.approval, cls, `${where}.approval`);
  const steps = Object.fromEntries(REVIEW_STEPS.map((name) => [name, step(raw[name], `${where}.steps.${name}`, value, messages)])) as Record<ReviewStep, OperationSpec>;
  needsText(steps.comment, `${where}.steps.comment`);
  needsText(steps.submit, `${where}.steps.submit`);
  return { class: cls, ...(appr ? { approval: appr } : {}), steps };
}

function reviewOf(raw: unknown, messages: Record<string, unknown>): SteppedReview | SingleCall {
  const where = 'operations.submit_review';
  const value = obj(raw, where);
  if (value.steps !== undefined) return steppedReview(value, where, messages);
  const op = singleCall(value, where, messages);
  needsText(op, where);
  return op;
}

/** A merge that does not say which commit it expects would merge whatever is there (`merge-without-head`). */
function checkMerge(op: OperationSpec): void {
  const head = Object.entries(op.args).filter(([, rule]) => rule === 'commit').map(([name]) => name);
  if (!head.some((name) => op.call[name] === '{commit}')) fail('merge-without-head', 'operations.merge.args', 'mergeWithoutHead');
}

function sidesOf(raw: unknown): ForgeSpec['sides'] {
  const value = obj(raw, 'operations').submit_review;
  const sides = isRecord(value) ? value.sides : undefined;
  if (sides === undefined) return { new: 'new', old: 'old' };
  const s = obj(sides, 'operations.submit_review.sides');
  return { new: str(s.new, 'operations.submit_review.sides.new'), old: str(s.old, 'operations.submit_review.sides.old') };
}

type Operations = Pick<ForgeSpec, 'operations' | 'review' | 'sides'>;

function operationsOf(raw: unknown, messages: Record<string, unknown>): Operations {
  const map = obj(raw, 'operations');
  for (const name of Object.keys(map)) {
    if ((ENGINE_OPERATIONS as readonly string[]).includes(name)) fail('engine-operation', `operations.${name}`, 'engineOperation');
    if (!(FORGE_WRITES as readonly string[]).includes(name)) fail('unknown-operation', `operations.${name}`, 'unknownOperation', { kind: 'forge' });
  }
  const missing = REQUIRED.filter((name) => map[name] === undefined);
  if (missing.length > 0) fail('missing-operation', 'operations', 'missingOperation', { operations: missing.join(', ') });
  const operations: ForgeSpec['operations'] = {};
  for (const name of FORGE_WRITES) {
    if (name === 'submit_review' || map[name] === undefined) continue;
    const op = singleCall(map[name], `operations.${name}`, messages);
    checkFloor('forge', name, op.class);
    if (WITH_TEXT.includes(name)) needsText(op, `operations.${name}`);
    operations[name] = op;
  }
  if (operations.merge) checkMerge(operations.merge);
  const review = reviewOf(map.submit_review, messages);
  checkFloor('forge', 'submit_review', review.class);
  return { operations, review, sides: sidesOf(raw) };
}

/** Every call an adapter's operations make, by where it is: a review by steps has one per step. */
export function callsOf({ operations, review }: Pick<ForgeSpec, 'operations' | 'review'>): Record<string, OperationSpec> {
  const steps = isStepped(review) ? Object.entries(review.steps).map(([name, op]): [string, OperationSpec] => [`submit_review.steps.${name}`, op]) : [['submit_review', review] as [string, OperationSpec]];
  return Object.fromEntries([...Object.entries(operations), ...steps]);
}

interface RoleRules {
  required: string[];
  optional: string[];
  /** The fields with a closed set of values, which a `map` must stay in. */
  values?: Record<string, string[]>;
  list: boolean;
}

const BOOLEAN = ['true', 'false'];
const CHECK: RoleRules = { required: ['name', 'state'], optional: ['sha'], values: { state: ['passing', 'failing', 'pending'] }, list: true };
const ROLES: Record<ReadRole, RoleRules> = {
  pullRequest: {
    required: ['number', 'url', 'body', 'state', 'headBranch', 'headSha', 'base'],
    optional: ['title', 'draft', 'headRepository', 'updated'],
    values: { state: ['open', 'closed', 'merged'], draft: BOOLEAN },
    list: false,
  },
  checks: CHECK,
  statuses: CHECK,
  reviews: { required: ['id', 'sha'], optional: ['url', 'author', 'body', 'pending'], values: { pending: BOOLEAN }, list: true },
  threads: { required: ['comment', 'url'], optional: ['path', 'line', 'author', 'resolved', 'body'], values: { resolved: BOOLEAN }, list: true },
};

/** A closed translation: what it can give stays in the field's own values. */
function translation(alt: Record<string, unknown>, where: string, allowed: string[] | undefined): ForgeAlternative {
  const values = Object.fromEntries(Object.entries(obj(alt.values, `${where}.values`)).map(([k, v]) => [k, str(v, `${where}.values.${k}`)]));
  const other = alt.else === undefined ? {} : { else: str(alt.else, `${where}.else`) };
  if (allowed && [...Object.values(values), ...Object.values(other)].some((v) => !allowed.includes(v))) fail('adapter-schema', `${where}.values`, 'expectedOneOf', { values: allowed.join(', ') });
  return { map: strList(alt.map, `${where}.map`), values, ...other };
}

function alternative(value: unknown, where: string, allowed: string[] | undefined): ForgeAlternative {
  if (Array.isArray(value)) return strList(value, where);
  const alt = obj(value, where);
  if (typeof alt.arg === 'string') return { arg: alt.arg };
  if (Array.isArray(alt.from)) {
    return { from: alt.from.map((a, i) => alternative(a, `${where}.from[${i}]`, undefined)), ...(alt.format === undefined ? {} : { format: str(alt.format, `${where}.format`) }) };
  }
  if (alt.map !== undefined) return translation(alt, where, allowed);
  if (alt.match !== undefined) return { match: strList(alt.match, `${where}.match`), pattern: pattern(alt.pattern, `${where}.pattern`, 1) };
  return fail('unknown-extractor', where, 'unknownExtractor');
}

function fieldsOf(value: unknown, where: string, rules: RoleRules): Record<string, ForgeAlternative[]> {
  const known = [...rules.required, ...rules.optional];
  const map = obj(value, where);
  for (const name of rules.required) if (map[name] === undefined) fail('adapter-schema', where, 'missingField', { name });
  return Object.fromEntries(
    Object.entries(map).map(([name, alts]) => {
      if (!known.includes(name)) fail('adapter-schema', `${where}.${name}`, 'expectedOneOf', { values: known.join(', ') });
      if (!Array.isArray(alts)) fail('adapter-schema', `${where}.${name}`, 'alternatives');
      return [name, alts.map((a, i) => alternative(a, `${where}.${name}[${i}]`, rules.values?.[name]))];
    }),
  );
}

function onlyOf(value: unknown, where: string): Pick<RoleSpec, 'only'> {
  if (value === undefined) return {};
  const only = obj(value, where);
  return { only: { arg: str(only.arg, `${where}.arg`), in: strList(only.in, `${where}.in`) } };
}

function pagesOf(value: unknown, where: string): PagesSpec {
  const p = obj(value, where);
  if (typeof p.max !== 'number' || !Number.isInteger(p.max) || p.max < 1) fail('adapter-schema', `${where}.max`, 'positiveInteger');
  return { size: str(p.size, `${where}.size`), max: p.max, other: p.other === undefined ? [] : strList(p.other, `${where}.other`) };
}

function roleOf(value: unknown, name: ReadRole): RoleSpec {
  const where = `reads.${name}`;
  const role = obj(value, where);
  const rules = ROLES[name];
  const path = (key: 'total' | 'shaField' | 'comments'): object => (role[key] === undefined ? {} : { [key]: strList(role[key], `${where}.${key}`) });
  return {
    tool: toolName(role.tool, `${where}.tool`),
    ...onlyOf(role.only, `${where}.only`),
    ...(role.sameRepository === true ? { sameRepository: true } : {}),
    ...(role.updatedField === undefined ? {} : { updatedField: str(role.updatedField, `${where}.updatedField`) }),
    ...(rules.list ? { list: strList(role.list, `${where}.list`) } : {}),
    ...path('total'),
    ...path('shaField'),
    ...path('comments'),
    ...(role.pages === undefined ? {} : { pages: pagesOf(role.pages, `${where}.pages`) }),
    ...(role.with === undefined ? {} : { with: obj(role.with, `${where}.with`) }),
    fields: fieldsOf(role.fields, `${where}.fields`, rules),
  };
}

type Reads = ForgeSpec['reads'];

function readPlaces(read: Omit<Reads, 'pattern'>): [string, string][] {
  const roles = READ_ROLES.flatMap((name): [string, string][] => (read.roles[name] ? [[`reads.${name}.tool`, read.roles[name].tool]] : []));
  return [...read.tools.map((tool, i): [string, string] => [`reads.tools[${i}]`, tool]), ...roles, ...(read.diff ? [['reads.diff.tool', read.diff.tool] as [string, string]] : [])];
}

/** The tools that pass the hook as reads, each once, in order. */
export function freedForgeReads(read: Omit<Reads, 'pattern'>): string[] {
  return [...new Set(readPlaces(read).map(([, tool]) => tool))].sort();
}

function readsOf(value: unknown, origin: AdapterOrigin): Reads {
  const r = obj(value, 'reads');
  if (origin === 'preset' && r.pattern !== undefined) fail('preset-read-pattern', 'reads.pattern', 'presetReadPattern');
  const tools = strList(r.tools, 'reads.tools').map((tool, i) => toolName(tool, `reads.tools[${i}]`));
  const missing = ['pullRequest', 'checks', 'reviews'].filter((name) => r[name] === undefined);
  if (missing.length > 0) fail('missing-read-role', 'reads', 'missingReadRole', { roles: missing.join(', ') });
  const roles = Object.fromEntries(READ_ROLES.flatMap((name) => (r[name] === undefined ? [] : [[name, roleOf(r[name], name)]]))) as Reads['roles'];
  const diff = r.diff === undefined ? undefined : obj(r.diff, 'reads.diff');
  const read = { tools, roles, ...(diff ? { diff: { tool: toolName(diff.tool, 'reads.diff.tool'), ...onlyOf(diff.only, 'reads.diff.only') } } : {}) };
  return { ...read, pattern: origin === 'preset' ? exactPattern(freedForgeReads(read)) : pattern(r.pattern, 'reads.pattern') };
}

/** What a review by steps, and an answer in a thread, need to read (contracts/review.md). */
function checkRolesOfReview({ operations, review }: Operations, roles: Reads['roles']): void {
  if (isStepped(review)) {
    const missing = [...(roles.reviews?.fields.pending ? [] : ['reads.reviews.fields.pending']), ...(roles.threads ? [] : ['reads.threads'])];
    if (missing.length > 0) fail('incomplete-review-steps', 'operations.submit_review.steps', 'incompleteSteps', { missing: missing.join(', ') });
  }
  if (operations.reply_review_comment && !roles.threads) fail('missing-read-role', 'reads', 'missingReadRole', { roles: 'threads' });
}

/** A path pattern of the repository: relative, with `/`, and never out of it. */
function pathPatterns(value: unknown, where: string): string[] {
  return strList(value, where).map((p, i) => {
    if (p.startsWith('/') || p.includes('\\') || p.split('/').includes('..')) fail('adapter-schema', `${where}[${i}]`, 'pathPattern', { pattern: p });
    return p;
  });
}

function shellOf(value: unknown): ForgeSpec['shell'] {
  const s = obj(value, 'shell');
  const program = str(s.program, 'shell.program');
  if (!/^[A-Za-z0-9_-]+$/.test(program)) fail('adapter-schema', 'shell.program', 'programName', { name: program });
  return { program, reads: strList(s.reads, 'shell.reads') };
}

/**
 * The run-time copy of a preset's forge (008 R12), in the shape `parseForgeAdapter` reads: without the document,
 * which only `apply` writes, and the read pattern, which the engine writes again when it reads the copy.
 */
export function runtimeForgeAdapter(spec: ForgeSpec): Record<string, unknown> {
  const { operations, review, sides, reads, ...rest } = spec;
  const out: Partial<typeof rest> = { ...rest };
  delete out.doc;
  const { tools, roles, diff } = reads;
  return { ...out, operations: { ...operations, submit_review: { ...review, sides } }, reads: { tools, ...roles, ...(diff ? { diff } : {}) } };
}

const PLACEHOLDERS = ['generatedMd', 'repository', 'base', 'branch', 'mcpServer', 'gitServer', 'tool'];
const PLANT_KEYS = ['repository', 'base'];

/** Reads a forge's adapter file, already parsed from YAML. Throws `AdapterError` on the first problem, with its code. */
export function parseForgeAdapter(raw: unknown, templates: Record<string, string> | undefined, origin: AdapterOrigin = 'builtin'): ForgeSpec {
  const a = obj(raw, 'adapter');
  if (a.adapterSchema !== 1) fail('adapter-schema', 'adapterSchema', 'expectedOneOf', { values: '1' });
  adapterKind(a, ['forge']);
  if (a.place !== 'pullRequest') fail('adapter-schema', 'place', 'expectedOneOf', { values: 'pullRequest' });
  const messages = messagesOf(a.messages, FORGE);
  const ops = operationsOf(a.operations, messages);
  const calls = callsOf(ops);
  checkSharedTools(calls);
  const reads = readsOf(a.reads, origin);
  checkReads(readPlaces(reads), reads.pattern, calls);
  checkRolesOfReview(ops, reads.roles);
  if (templates) checkDocTemplates(templates, PLACEHOLDERS);
  return {
    adapterSchema: 1,
    type: str(a.type, 'type'),
    kind: 'forge',
    displayName: str(a.displayName, 'displayName'),
    place: 'pullRequest',
    server: server(a.server, PLANT_KEYS),
    remotes: strList(a.remotes, 'remotes').map((p, i) => pattern(p, `remotes[${i}]`, 1)),
    ...(a.shell === undefined ? {} : { shell: shellOf(a.shell) }),
    pipelines: pathPatterns(a.pipelines, 'pipelines'),
    ci: pathPatterns(a.ci, 'ci'),
    denied: a.denied === undefined ? [] : strList(a.denied, 'denied').map((tool, i) => toolName(tool, `denied[${i}]`)),
    text: text(a.text),
    ...ops,
    reads,
    createdKey: createdKeyOf(a.createdKey),
    messages,
    doc: templates ?? {},
  };
}
