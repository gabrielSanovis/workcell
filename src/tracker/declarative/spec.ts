import type { ArgRule } from '../adapter.js';
import { WRITES, type Write } from '../../preset/model.js';
import { isRecord } from '../read.js';
import { tGenerated } from '../../i18n/generated.js';
import { stableJson } from '../../generate/text.js';
import { CONVERTERS } from './converters.js';
import { EXPRESSIONS, type Expression, expressionsIn } from './template.js';

/**
 * The declarative adapter (`adapterSchema: 1`, spec 008, contracts/adapter.md): the data that ties one
 * MCP server to one kind of target. This module reads and checks the shape; `adapter.ts` turns it into
 * the engine's `TrackerAdapter`.
 */

/** The four classes, in order: a class may only be raised above its floor (008 R2, R7). */
export const CLASSES = ['read', 'local', 'external', 'irreversible'] as const;
export type OperationClass = (typeof CLASSES)[number];
export type Approval = 'board' | 'ask';

/** The approval a class gets when the adapter writes none: `read` and `local` have none (008 R6). */
export function defaultApproval(cls: OperationClass): Approval | undefined {
  if (cls === 'external') return 'board';
  if (cls === 'irreversible') return 'ask';
  return undefined;
}

/** The operations of a forge that an adapter maps (009, data model, "Kind `forge`"). */
export const FORGE_WRITES = ['open_pull_request', 'update_pull_request', 'submit_review', 'reply_review_comment', 'pull_request_comment', 'merge'] as const;
export type ForgeWrite = (typeof FORGE_WRITES)[number];

/** The git operations of a forge: the engine's, the same for every forge (`engine-operation`, 009 FR-004). */
export const ENGINE_OPERATIONS = ['start_branch', 'commit', 'push_branch'] as const;

/** The kinds the engine drives (008 R3): a `tracker` has the six writes, a `forge` the ones of 009. */
export const KINDS = { tracker: WRITES, forge: FORGE_WRITES } as const satisfies Record<string, readonly string[]>;
export type Kind = keyof typeof KINDS;

/**
 * The floor of each operation of a kind: the adapter's class must be equal or higher
 * (`class-below-floor`, 008 R7). Every tracker write is `external`; in a forge, `merge` changes the
 * branch everyone builds on (009 R3).
 */
export const FLOORS: Record<Kind, Readonly<Record<string, OperationClass>>> = {
  tracker: Object.fromEntries(WRITES.map((w) => [w, 'external'])),
  forge: Object.fromEntries(FORGE_WRITES.map((w) => [w, w === 'merge' ? 'irreversible' : 'external'])),
};

/** A message: one text for every locale, or a text per locale (`en` is the fallback). */
export type Message = string | Readonly<Record<string, string>>;

export type Condition = { field: string } | { noField: string } | { attr: string; notIn: string[] };

export interface Refusal {
  when: Condition;
  message: string;
}

export interface OperationSpec {
  tool: string;
  class: OperationClass;
  /** As written in the adapter; `defaultApproval(class)` when absent. */
  approval?: Approval;
  textField?: string;
  jsonContainer?: boolean;
  args: Record<string, ArgRule>;
  call: Record<string, unknown>;
  refuse: Refusal[];
  converters: Record<string, string>;
  note?: string;
}

/** A path in the response object, or an extractor (contracts/adapter.md, "Reads and keys"). */
export type Alternative = string[] | { arg: string } | { labelIn: 'products' | 'issueTypes' } | { from: Alternative[]; positiveInt?: boolean; format?: string };

export interface IssueReadSpec {
  tool: string;
  updatedField: string;
  only?: { arg: string; in: string[]; orAbsent?: boolean };
  sameRepository?: boolean;
  fields: Record<string, Alternative[]>;
}

export interface KeyArgSpec {
  arg: string;
  positiveInt?: boolean;
  format?: string;
  sameRepository?: boolean;
}

/** The smallest read that shows the key reaches the target (the doctor), and the errors that say it does not. */
export interface AccessSpec {
  tool: string;
  call: Record<string, unknown>;
  denied: string;
}

export interface AdapterSpec {
  adapterSchema: 1;
  type: string;
  kind: Kind;
  displayName: string;
  place: string;
  keyPattern: string;
  server: {
    keyHeader?: string;
    keyScheme?: string;
    requiredKeys?: string[];
    urlQuery?: Record<string, string[]>;
    /** The header that carries a `urlQuery` parameter too, by parameter. */
    urlQueryHeaders?: Record<string, string>;
    otherServers?: string;
  };
  shellDenied?: string[];
  text: { converter: string; stamp: string; format: string };
  operations: Record<string, OperationSpec>;
  reads: {
    tools: string[];
    pattern: string;
    issue: IssueReadSpec;
    transitions: { tool: string };
    listSubtasks: { tool: string; how: string };
    askedKey: KeyArgSpec;
    access?: AccessSpec;
  };
  createdKey: { patterns: string[]; format?: string };
  messages: Record<string, Message>;
  doc: { rows: Record<string, string>; templates: Record<string, string> };
}

/** A problem in an adapter file, with the diagnostic code of contracts/adapter.md. */
export class AdapterError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AdapterError';
  }
}

/** What an adapter of a kind may write: its argument rules, and the expressions of its calls. */
export interface Language {
  argRules: readonly string[];
  /** `{ list: rules }`, the rule of `{findings}`: only a forge has it. */
  listRule?: boolean;
  expressions: readonly string[];
  /** The expressions that take an argument (`{field:summary}`). */
  withArg: readonly string[];
}

const TRACKER: Language = {
  argRules: ['content', 'contentList', 'issueKey', 'projectKey', 'issueNumber', 'repoOwner', 'repoName', 'free'],
  expressions: EXPRESSIONS,
  withArg: ['field', 'key', 'number', 'type', 'status', 'attr'],
};

const ROWS = ['states', 'issueTypes', 'tags'];

type Problem =
  | 'notText'
  | 'notList'
  | 'notMap'
  | 'expectedOneOf'
  | 'noMessage'
  | 'condition'
  | 'alternatives'
  | 'messageEn'
  | 'docEn'
  | 'unknownOperation'
  | 'unknownExtractor'
  | 'unknownPlaceholder'
  | 'unknownExpression'
  | 'unknownConverter'
  | 'unknownArgRule'
  | 'argRuleShape'
  | 'argWithoutRule'
  | 'groups'
  | 'badPattern'
  | 'noClass'
  | 'classBelowFloor'
  | 'irreversibleApproval'
  | 'approvalOnClass'
  | 'toolConflict'
  | 'contentOnLocal'
  | 'toolName'
  | 'headerName'
  | 'repeatedHeader'
  | 'presetReadPattern'
  | 'readIsOperation'
  | 'readOutsidePattern'
  | 'patternMatchesOperation'
  | 'engineOperation'
  | 'missingOperation'
  | 'missingReadRole'
  | 'mergeWithoutHead'
  | 'incompleteSteps'
  | 'reviewShape'
  | 'findingTemplate'
  | 'textFieldMissing'
  | 'onlyInForge'
  | 'programName'
  | 'pathPattern'
  | 'missingField'
  | 'positiveInteger';

export function fail(code: string, where: string, problem: Problem, params: Record<string, string | number> = {}): never {
  throw new AdapterError(code, tGenerated('generated.adapter.problem', { where, problem: tGenerated(`generated.adapter.${problem}`, params) }));
}

export function str(value: unknown, where: string): string {
  if (typeof value !== 'string' || value === '') fail('adapter-schema', where, 'notText');
  return value;
}

/**
 * A tool's name in the MCP server. It goes after `mcp__<server>__` in the permission lists, where a `*`
 * would free every tool of the server.
 */
export function toolName(value: unknown, where: string): string {
  const name = str(value, where);
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) fail('adapter-schema', where, 'toolName', { name });
  return name;
}

export function strList(value: unknown, where: string): string[] {
  if (!Array.isArray(value)) fail('adapter-schema', where, 'notList');
  return value.map((v, i) => str(v, `${where}[${i}]`));
}

export function obj(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) fail('adapter-schema', where, 'notMap');
  return value;
}

export function pattern(value: unknown, where: string, groups?: number): string {
  const text = str(value, where);
  let re: RegExp;
  try {
    re = new RegExp(text.replaceAll('{project}', 'X'));
  } catch (e) {
    fail('invalid-pattern', where, 'badPattern', { detail: (e as Error).message });
  }
  if (groups !== undefined && new RegExp(`${re.source}|`).exec('')!.length - 1 !== groups) fail('invalid-pattern', where, 'groups', { groups });
  return text;
}

function argRule(value: unknown, where: string, lang: Language): ArgRule {
  if (typeof value === 'string') {
    if (!lang.argRules.includes(value)) fail('unknown-arg-rule', where, 'unknownArgRule', { name: value });
    return value as ArgRule;
  }
  const rule = obj(value, where);
  if (Array.isArray(rule.oneOf)) return { oneOf: strList(rule.oneOf, `${where}.oneOf`) };
  if (isRecord(rule.json)) return { json: argRules(rule.json, `${where}.json`, lang) };
  if (lang.listRule && isRecord(rule.list)) return { list: argRules(rule.list, `${where}.list`, lang) };
  return fail('unknown-arg-rule', where, 'argRuleShape');
}

function argRules(value: unknown, where: string, lang: Language): Record<string, ArgRule> {
  return Object.fromEntries(Object.entries(obj(value, where)).map(([k, v]) => [k, argRule(v, `${where}.${k}`, lang)]));
}

/** Every expression of a text must be one the template language has. */
/** The batch fields a call or a refusal can name (`CallFields`). */
const FIELDS = ['summary', 'description', 'comment', 'labels'];
/** What a message may use besides the call's expressions: the `urlQuery` check's own values. */
const MESSAGE_EXPRESSIONS = ['param', 'features', 'missing'];
/** The fields of the issue a read records (`IssueRead`). */
const ISSUE_FIELDS = ['key', 'summary', 'status', 'type', 'description', 'updated'];

/** One expression is in the closed set, with an argument only where it takes one, and a known field. */
function checkExpression(e: Expression, known: readonly string[], where: string, withArg: readonly string[]): void {
  const shown = e.whole;
  if (!known.includes(e.name)) fail('unknown-expression', where, 'unknownExpression', { name: shown });
  if (withArg.includes(e.name) !== (e.arg !== undefined)) fail('unknown-expression', where, 'unknownExpression', { name: shown });
  if ((e.name === 'field' || e.name === 'block') && !FIELDS.includes(e.arg!)) fail('unknown-expression', where, 'unknownExpression', { name: shown });
}

export function checkExpressions(text: string, where: string, known: readonly string[], withArg: readonly string[] = TRACKER.withArg): void {
  for (const e of expressionsIn(text)) checkExpression(e, known, where, withArg);
}

const TEMPLATE_KEYS = ['encode', 'keepEmpty'];

/** `encode` is `json-text` and `keepEmpty` a boolean: anything else would be ignored without a word. */
export function checkTemplateKeys(call: Record<string, unknown>, where: string): void {
  if (call.encode !== undefined && call.encode !== 'json-text') fail('adapter-schema', `${where}.encode`, 'expectedOneOf', { values: 'json-text' });
  if (call.keepEmpty !== undefined && typeof call.keepEmpty !== 'boolean') fail('adapter-schema', `${where}.keepEmpty`, 'expectedOneOf', { values: 'true, false' });
}

/** The call template: every argument it writes has a rule (`template-arg-without-rule`). */
export function checkCall(call: unknown, rules: Record<string, ArgRule> | undefined, where: string, lang: Language = TRACKER): void {
  checkTemplateKeys(obj(call, where), where);
  for (const [key, value] of Object.entries(obj(call, where))) {
    if (TEMPLATE_KEYS.includes(key)) continue;
    const rule = rules?.[key];
    if (rule === undefined) fail('template-arg-without-rule', `${where}.${key}`, 'argWithoutRule');
    if (typeof value === 'string') checkExpressions(value, `${where}.${key}`, lang.expressions, lang.withArg);
    else if (isRecord(value)) checkCall(value, typeof rule === 'object' && 'json' in rule ? rule.json : undefined, `${where}.${key}`, lang);
  }
}

function batchField(name: string, where: string): string {
  if (!FIELDS.includes(name)) fail('unknown-expression', where, 'unknownExpression', { name });
  return name;
}

function condition(value: unknown, where: string): Condition {
  const c = obj(value, where);
  if (typeof c.field === 'string') return { field: batchField(c.field, `${where}.field`) };
  if (typeof c.noField === 'string') return { noField: batchField(c.noField, `${where}.noField`) };
  if (typeof c.attr === 'string') return { attr: c.attr, notIn: strList(c.notIn, `${where}.notIn`) };
  return fail('adapter-schema', where, 'condition');
}

export function refusals(value: unknown, where: string, messages: Record<string, unknown>): Refusal[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('adapter-schema', where, 'notList');
  return value.map((r, i) => {
    const at = `${where}[${i}]`;
    const message = messageKey(obj(r, at).message, `${at}.message`, messages);
    return { when: condition(obj(r, at).when, `${at}.when`), message };
  });
}

export function messageKey(value: unknown, where: string, messages: Record<string, unknown>): string {
  const key = str(value, where);
  if (!(key in messages)) fail('adapter-schema', where, 'noMessage', { key });
  return key;
}

function converters(value: unknown, where: string): Record<string, string> {
  const map = value === undefined ? {} : obj(value, where);
  for (const [field, name] of Object.entries(map)) converter(name, `${where}.${field}`);
  return map as Record<string, string>;
}

export function converter(value: unknown, where: string): string {
  const name = str(value, where);
  if (!(name in CONVERTERS)) fail('unknown-converter', where, 'unknownConverter', { name });
  return name;
}

export function operationClass(value: unknown, where: string): OperationClass {
  if (value === undefined) fail('operation-without-class', where, 'noClass');
  if (!(CLASSES as readonly unknown[]).includes(value)) fail('unknown-operation-class', where, 'expectedOneOf', { values: CLASSES.join(', ') });
  return value as OperationClass;
}

/**
 * The approval: `ask` on an `irreversible` operation, whatever is written (008 R6); `board` or `ask`
 * on an `external` one; none on `read` and `local`.
 */
export function approval(value: unknown, cls: OperationClass, where: string): Approval | undefined {
  if (value === undefined) return undefined;
  if (cls === 'irreversible' && value !== 'ask') fail('irreversible-needs-approval', where, 'irreversibleApproval');
  if (value !== 'board' && value !== 'ask') fail('unknown-approval', where, 'expectedOneOf', { values: 'board, ask' });
  if (defaultApproval(cls) === undefined) fail('unknown-approval', where, 'approvalOnClass', { class: cls });
  return value;
}

/** A `local` operation carries no batch text: a content rule there could never pass (`content-rule-on-local`). */
function hasContentRule(rules: Record<string, ArgRule>): boolean {
  return Object.values(rules).some((rule) => rule === 'content' || rule === 'contentList' || (typeof rule === 'object' && 'json' in rule && hasContentRule(rule.json)));
}

export function operation(value: unknown, where: string, messages: Record<string, unknown>, lang: Language = TRACKER): OperationSpec {
  const op = obj(value, where);
  const args = argRules(op.args, `${where}.args`, lang);
  checkCall(op.call, args, `${where}.call`, lang);
  const cls = operationClass(op.class, `${where}.class`);
  const appr = approval(op.approval, cls, `${where}.approval`);
  if (cls === 'local' && hasContentRule(args)) fail('content-rule-on-local', `${where}.args`, 'contentOnLocal');
  return {
    tool: toolName(op.tool, `${where}.tool`),
    class: cls,
    ...(appr ? { approval: appr } : {}),
    ...(op.textField === undefined ? {} : { textField: str(op.textField, `${where}.textField`) }),
    ...(op.jsonContainer === true ? { jsonContainer: true } : {}),
    args,
    call: op.call as Record<string, unknown>,
    refuse: refusals(op.refuse, `${where}.refuse`, messages),
    converters: converters(op.converters, `${where}.converters`),
    ...(op.note === undefined ? {} : { note: messageKey(op.note, `${where}.note`, messages) }),
  };
}

/** An adapter may only raise the class of an operation above the floor of the kind (`class-below-floor`). */
export function checkFloor(kind: Kind, name: string, cls: OperationClass): void {
  const floor = FLOORS[kind][name]!;
  if (CLASSES.indexOf(cls) < CLASSES.indexOf(floor)) fail('class-below-floor', `operations.${name}.class`, 'classBelowFloor', { class: cls, floor, kind });
}

function operations(value: unknown, kind: Kind, messages: Record<string, unknown>): Record<string, OperationSpec> {
  const known: readonly string[] = KINDS[kind];
  const ops = Object.fromEntries(
    Object.entries(obj(value, 'operations')).map(([name, raw]) => {
      if (!known.includes(name)) fail('unknown-operation', `operations.${name}`, 'unknownOperation', { kind });
      const op = operation(raw, `operations.${name}`, messages);
      checkFloor(kind, name, op.class);
      return [name, op];
    }),
  );
  checkSharedTools(ops);
  return ops;
}

/**
 * What the hook reads of a tool (`writeTools[tool]`): operations on the same tool must agree on all of
 * it. Keys are sorted at every level, so the same rules written in another order are the same guard.
 */
function guardOf(op: OperationSpec): string {
  const { class: cls, textField, jsonContainer, args } = op;
  return stableJson({ cls, approval: op.approval ?? defaultApproval(cls), textField, jsonContainer: jsonContainer === true, args });
}

/** Two operations on one tool: the manifest has one entry per tool, so the guards must be the same (`tool-class-conflict`). */
export function checkSharedTools(ops: Record<string, OperationSpec>): void {
  const byTool = new Map<string, string>();
  for (const [name, op] of Object.entries(ops)) {
    const first = byTool.get(op.tool);
    if (first === undefined) byTool.set(op.tool, name);
    else if (guardOf(ops[first]!) !== guardOf(op)) fail('tool-class-conflict', `operations.${name}`, 'toolConflict', { tool: op.tool, other: first });
  }
}

function alternative(value: unknown, where: string): Alternative {
  if (Array.isArray(value)) return strList(value, where);
  const alt = obj(value, where);
  if (typeof alt.arg === 'string') return { arg: alt.arg };
  if (alt.labelIn === 'products' || alt.labelIn === 'issueTypes') return { labelIn: alt.labelIn };
  if (Array.isArray(alt.from)) {
    return {
      from: alt.from.map((a, i) => alternative(a, `${where}.from[${i}]`)),
      ...(alt.positiveInt === true ? { positiveInt: true } : {}),
      ...(alt.format === undefined ? {} : { format: str(alt.format, `${where}.format`) }),
    };
  }
  return fail('unknown-extractor', where, 'unknownExtractor');
}

function issueRead(value: unknown): IssueReadSpec {
  const issue = obj(value, 'reads.issue');
  const fields = Object.fromEntries(
    Object.entries(obj(issue.fields, 'reads.issue.fields')).map(([name, alts]) => {
      if (!ISSUE_FIELDS.includes(name)) fail('adapter-schema', `reads.issue.fields.${name}`, 'expectedOneOf', { values: ISSUE_FIELDS.join(', ') });
      if (!Array.isArray(alts)) fail('adapter-schema', `reads.issue.fields.${name}`, 'alternatives');
      return [name, alts.map((a, i) => alternative(a, `reads.issue.fields.${name}[${i}]`))];
    }),
  );
  const only = issue.only === undefined ? undefined : obj(issue.only, 'reads.issue.only');
  return {
    tool: toolName(issue.tool, 'reads.issue.tool'),
    updatedField: str(issue.updatedField, 'reads.issue.updatedField'),
    ...(only ? { only: { arg: str(only.arg, 'reads.issue.only.arg'), in: strList(only.in, 'reads.issue.only.in'), ...(only.orAbsent === true ? { orAbsent: true } : {}) } } : {}),
    ...(issue.sameRepository === true ? { sameRepository: true } : {}),
    fields,
  };
}

function keyArg(value: unknown, where: string): KeyArgSpec {
  const k = obj(value, where);
  return {
    arg: str(k.arg, `${where}.arg`),
    ...(k.positiveInt === true ? { positiveInt: true } : {}),
    ...(k.format === undefined ? {} : { format: str(k.format, `${where}.format`) }),
    ...(k.sameRepository === true ? { sameRepository: true } : {}),
  };
}

/** What an access call may use: there is no batch write behind it. The repository only where the target has one. */
function accessExpressions(needs: string[]): string[] {
  return ['project', ...(needs.includes('repository') ? ['repository.owner', 'repository.name'] : [])];
}

/** The expressions of an access call, at any depth. */
function checkAccessCall(call: Record<string, unknown>, where: string, known: string[]): void {
  checkTemplateKeys(call, where);
  for (const [key, arg] of Object.entries(call)) {
    if (typeof arg === 'string') checkExpressions(arg, `${where}.${key}`, known);
    else if (isRecord(arg)) checkAccessCall(arg, `${where}.${key}`, known);
  }
}

/** The access call must be one of the adapter's reads: the doctor never calls a tool that could write. */
function access(value: unknown, tools: string[], known: string[]): AccessSpec {
  const a = obj(value, 'reads.access');
  const tool = toolName(a.tool, 'reads.access.tool');
  if (!tools.includes(tool)) fail('adapter-schema', 'reads.access.tool', 'expectedOneOf', { values: tools.join(', ') });
  const call = obj(a.call, 'reads.access.call');
  checkAccessCall(call, 'reads.access.call', known);
  return { tool, call, denied: pattern(a.denied, 'reads.access.denied') };
}

type Reads = AdapterSpec['reads'];

function reads(value: unknown, messages: Record<string, unknown>, origin: AdapterOrigin, needs: string[]): Reads {
  const r = obj(value, 'reads');
  const subtasks = obj(r.listSubtasks, 'reads.listSubtasks');
  if (origin === 'preset' && r.pattern !== undefined) fail('preset-read-pattern', 'reads.pattern', 'presetReadPattern');
  const tools = strList(r.tools, 'reads.tools').map((tool, i) => toolName(tool, `reads.tools[${i}]`));
  const read: Reads = {
    tools,
    pattern: '',
    issue: issueRead(r.issue),
    transitions: { tool: toolName(obj(r.transitions, 'reads.transitions').tool, 'reads.transitions.tool') },
    listSubtasks: { tool: toolName(subtasks.tool, 'reads.listSubtasks.tool'), how: messageKey(subtasks.how, 'reads.listSubtasks.how', messages) },
    askedKey: keyArg(r.askedKey, 'reads.askedKey'),
    ...(r.access === undefined ? {} : { access: access(r.access, tools, accessExpressions(needs)) }),
  };
  return { ...read, pattern: origin === 'preset' ? exactPattern(freedReads(read)) : pattern(r.pattern, 'reads.pattern') };
}

/** Every read an adapter frees, by where it is declared: `reads.tools` and the role tools (008 R7). */
function readsByPlace(read: Reads): [string, string][] {
  return [
    ...read.tools.map((tool, i): [string, string] => [`reads.tools[${i}]`, tool]),
    ['reads.issue.tool', read.issue.tool],
    ['reads.transitions.tool', read.transitions.tool],
    ['reads.listSubtasks.tool', read.listSubtasks.tool],
  ];
}

/** The tools that pass the hook as reads, each once, in order: what `preset-reads` lists. */
export function freedReads(read: Reads): string[] {
  return [...new Set(readsByPlace(read).map(([, tool]) => tool))].sort();
}

/** The hook's pattern for a preset adapter: exactly the tools it lists, nothing wider (008 R7). */
export function exactPattern(tools: string[]): string {
  return `^(${tools.map((tool) => tool.replace(/[.-]/g, '\\$&')).join('|')})$`;
}

/**
 * A read passes with no station, inspection, stamp or approval, so none may be the tool of an
 * operation, and the list and the pattern must agree (008 R7). Case is ignored, as in the hook.
 */
export function checkReads(places: [string, string][], source: string, ops: Record<string, { tool: string }>): void {
  const re = new RegExp(source, 'i');
  const byTool = new Map(Object.entries(ops).map(([name, op]) => [op.tool.toLowerCase(), name]));
  for (const [where, tool] of places) {
    const operationName = byTool.get(tool.toLowerCase());
    if (operationName !== undefined) fail('read-tool-is-operation', where, 'readIsOperation', { tool, operation: operationName });
    if (!re.test(tool)) fail('read-tool-outside-pattern', where, 'readOutsidePattern', { tool });
  }
  for (const [name, op] of Object.entries(ops)) {
    if (re.test(op.tool)) fail('read-pattern-matches-operation', 'reads.pattern', 'patternMatchesOperation', { tool: op.tool, operation: name });
  }
}

/** The plant keys an adapter can ask for; another one would be required without a check. */
const PLANT_KEYS: readonly string[] = ['repository'];

function requiredKeys(value: unknown, known: readonly string[]): string[] {
  const keys = strList(value, 'server.requiredKeys');
  if (keys.some((k) => !known.includes(k))) fail('adapter-schema', 'server.requiredKeys', 'expectedOneOf', { values: known.join(', ') });
  return keys;
}

/** Each one names a parameter of `urlQuery`: a header for another one would never be checked nor sent. */
function urlQueryHeaders(value: unknown, params: string[], keyHeader: unknown): Record<string, string> {
  const where = 'server.urlQueryHeaders';
  // Header names ignore case.
  const used = new Set(typeof keyHeader === 'string' ? [keyHeader.toLowerCase()] : []);
  return Object.fromEntries(
    Object.entries(obj(value, where)).map(([param, v]) => {
      if (!params.includes(param)) fail('adapter-schema', `${where}.${param}`, 'expectedOneOf', { values: params.join(', ') });
      const name = str(v, `${where}.${param}`);
      if (!/^[A-Za-z0-9-]+$/.test(name)) fail('adapter-schema', `${where}.${param}`, 'headerName', { name });
      if (used.has(name.toLowerCase())) fail('adapter-schema', `${where}.${param}`, 'repeatedHeader', { name });
      used.add(name.toLowerCase());
      return [param, name];
    }),
  );
}

export function server(value: unknown, plantKeys: readonly string[] = PLANT_KEYS): AdapterSpec['server'] {
  const s = value === undefined ? {} : obj(value, 'server');
  const urlQuery = s.urlQuery === undefined ? undefined : obj(s.urlQuery, 'server.urlQuery');
  const text = (key: 'keyHeader' | 'keyScheme'): object => (s[key] === undefined ? {} : { [key]: str(s[key], `server.${key}`) });
  return {
    ...text('keyHeader'),
    ...text('keyScheme'),
    ...(s.requiredKeys === undefined ? {} : { requiredKeys: requiredKeys(s.requiredKeys, plantKeys) }),
    ...(urlQuery ? { urlQuery: Object.fromEntries(Object.entries(urlQuery).map(([k, v]) => [k, strList(v, `server.urlQuery.${k}`)])) } : {}),
    ...(s.urlQueryHeaders === undefined ? {} : { urlQueryHeaders: urlQueryHeaders(s.urlQueryHeaders, Object.keys(urlQuery ?? {}), s.keyHeader) }),
    ...(s.otherServers === undefined ? {} : { otherServers: pattern(s.otherServers, 'server.otherServers') }),
  };
}

export function messagesOf(value: unknown, lang: Language = TRACKER): Record<string, Message> {
  const m = value === undefined ? {} : obj(value, 'messages');
  const known = [...lang.expressions, ...MESSAGE_EXPRESSIONS];
  for (const [key, msg] of Object.entries(m)) {
    if (typeof msg === 'string') {
      checkExpressions(msg, `messages.${key}`, known, lang.withArg);
      continue;
    }
    for (const [locale, text] of Object.entries(obj(msg, `messages.${key}`))) checkExpressions(str(text, `messages.${key}.${locale}`), `messages.${key}.${locale}`, known, lang.withArg);
    if (!('en' in (msg as object))) fail('adapter-schema', `messages.${key}`, 'messageEn');
  }
  return m as Record<string, Message>;
}

function doc(value: unknown, templates: Record<string, string>): AdapterSpec['doc'] {
  const rows = obj(obj(value, 'doc').rows, 'doc.rows');
  for (const row of ROWS) str(rows[row], `doc.rows.${row}`);
  checkDocTemplates(templates, DOC_PLACEHOLDERS);
  return { rows: rows as Record<string, string>, templates };
}

const DOC_PLACEHOLDERS = ['generatedMd', 'project', 'repository', 'mcpServer', 'subtaskType', 'decisionType', 'issueTypes', 'states', 'tags', 'tool'];

/** The document templates of an adapter: one in English at least, with the placeholders of its kind only. */
export function checkDocTemplates(templates: Record<string, string>, placeholders: readonly string[]): void {
  if (!('en' in templates)) fail('adapter-schema', 'doc.en.md', 'docEn');
  for (const [locale, text] of Object.entries(templates)) {
    for (const { name } of expressionsIn(text)) if (!placeholders.includes(name)) fail('unknown-expression', `doc.${locale}.md`, 'unknownPlaceholder', { name });
  }
}

export function text(value: unknown): AdapterSpec['text'] {
  const t = obj(value, 'text');
  return { converter: converter(t.converter, 'text.converter'), stamp: str(t.stamp, 'text.stamp'), format: str(t.format, 'text.format') };
}

/** The kind an adapter file declares; one the engine does not drive is refused (`unknown-kind`). */
export function adapterKind(raw: unknown, known: readonly string[] = Object.keys(KINDS)): Kind {
  const value = obj(raw, 'adapter').kind;
  if (typeof value !== 'string' || !known.includes(value)) fail('unknown-kind', 'kind', 'expectedOneOf', { values: known.join(', ') });
  return value as Kind;
}

/** The keys that only a forge has: in a tracker they would be ignored without a word (009, forge-adapter.md). */
const FORGE_KEYS = ['remotes', 'shell', 'pipelines', 'ci', 'denied'];

/** The key patterns and the format of the key a creation returned. */
export function createdKeyOf(value: unknown): AdapterSpec['createdKey'] {
  const created = obj(value, 'createdKey');
  return {
    patterns: strList(created.patterns, 'createdKey.patterns').map((p, i) => pattern(p, `createdKey.patterns[${i}]`, 1)),
    ...(created.format === undefined ? {} : { format: str(created.format, 'createdKey.format') }),
  };
}

/** Who wrote the adapter: a preset's one may not have `reads.pattern` (008 R7). */
export type AdapterOrigin = 'builtin' | 'preset';

/**
 * Reads a tracker's adapter file (a forge's is `parseForgeAdapter`) already parsed from YAML, with its document templates by locale; without them
 * it is the run-time copy, which has no document (008 R12). Throws `AdapterError` on the first problem,
 * with its code.
 */
export function parseAdapter(raw: unknown, templates: Record<string, string> | undefined, origin: AdapterOrigin = 'builtin'): AdapterSpec {
  const a = obj(raw, 'adapter');
  if (a.adapterSchema !== 1) fail('adapter-schema', 'adapterSchema', 'expectedOneOf', { values: '1' });
  const k = adapterKind(a, ['tracker']);
  for (const key of FORGE_KEYS) if (a[key] !== undefined) fail('adapter-schema', key, 'onlyInForge');
  const messages = messagesOf(a.messages);
  const ops = operations(a.operations, k, messages);
  const srv = server(a.server);
  const read = reads(a.reads, messages, origin, srv.requiredKeys ?? []);
  checkReads(readsByPlace(read), read.pattern, ops);
  return {
    adapterSchema: 1,
    type: str(a.type, 'type'),
    kind: k,
    displayName: str(a.displayName, 'displayName'),
    place: str(a.place, 'place'),
    keyPattern: pattern(a.keyPattern, 'keyPattern'),
    server: srv,
    ...(a.shellDenied === undefined ? {} : { shellDenied: strList(a.shellDenied, 'shellDenied') }),
    text: text(a.text),
    operations: ops,
    reads: read,
    createdKey: createdKeyOf(a.createdKey),
    messages,
    doc: templates ? doc(a.doc, templates) : { rows: {}, templates: {} },
  };
}

/**
 * The run-time copy of a preset adapter (008 R12): the checked spec without the document, which only
 * `apply` writes, and without the read pattern, which the engine writes again when it reads the copy.
 */
export function runtimeAdapter(spec: AdapterSpec): Record<string, unknown> {
  const out: Partial<AdapterSpec> = { ...spec };
  delete out.doc;
  const read: Partial<Reads> = { ...spec.reads };
  delete read.pattern;
  return { ...out, reads: read };
}

/** The writes of a station with no operation in the adapter: a built-in one maps every write (008 R3). */
export function unmappedWrites(spec: AdapterSpec): Write[] {
  return WRITES.filter((w) => !(w in spec.operations));
}
