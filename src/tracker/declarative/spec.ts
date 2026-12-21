import type { ArgRule } from '../adapter.js';
import { WRITES, type Write } from '../../preset/model.js';
import { isRecord } from '../read.js';
import { tGenerated } from '../../i18n/generated.js';
import { CONVERTERS } from './converters.js';
import { EXPRESSIONS, expressionsIn } from './template.js';

/**
 * The declarative adapter (`adapterSchema: 1`, spec 008, contracts/adapter.md): the data that ties one
 * MCP server to one kind of target. This module reads and checks the shape; `adapter.ts` turns it into
 * the engine's `TrackerAdapter`.
 */

export const CLASSES = ['read', 'local', 'external', 'irreversible'] as const;
export type OperationClass = (typeof CLASSES)[number];

/** The kinds the engine drives (008 R3). Only `tracker` in this version: its operations are the six writes. */
export const KINDS = { tracker: WRITES } as const satisfies Record<string, readonly string[]>;
export type Kind = keyof typeof KINDS;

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
  approval?: 'board' | 'ask';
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

const ARG_RULES = ['content', 'contentList', 'issueKey', 'projectKey', 'issueNumber', 'repoOwner', 'repoName', 'free'];
const ROWS = ['states', 'issueTypes', 'tags'];

type Problem = 'notText' | 'notList' | 'notMap' | 'expectedOneOf' | 'noMessage' | 'condition' | 'alternatives' | 'messageEn' | 'docEn' | 'unknownOperation' | 'unknownExtractor' | 'unknownPlaceholder' | 'unknownExpression' | 'unknownConverter' | 'unknownArgRule' | 'argRuleShape' | 'argWithoutRule' | 'groups' | 'badPattern';

function fail(code: string, where: string, problem: Problem, params: Record<string, string | number> = {}): never {
  throw new AdapterError(code, tGenerated('generated.adapter.problem', { where, problem: tGenerated(`generated.adapter.${problem}`, params) }));
}

function str(value: unknown, where: string): string {
  if (typeof value !== 'string' || value === '') fail('adapter-schema', where, 'notText');
  return value;
}

function strList(value: unknown, where: string): string[] {
  if (!Array.isArray(value)) fail('adapter-schema', where, 'notList');
  return value.map((v, i) => str(v, `${where}[${i}]`));
}

function obj(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) fail('adapter-schema', where, 'notMap');
  return value;
}

function pattern(value: unknown, where: string, groups?: number): string {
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

function argRule(value: unknown, where: string): ArgRule {
  if (typeof value === 'string') {
    if (!ARG_RULES.includes(value)) fail('unknown-arg-rule', where, 'unknownArgRule', { name: value });
    return value as ArgRule;
  }
  const rule = obj(value, where);
  if (Array.isArray(rule.oneOf)) return { oneOf: strList(rule.oneOf, `${where}.oneOf`) };
  if (isRecord(rule.json)) return { json: argRules(rule.json, `${where}.json`) };
  return fail('unknown-arg-rule', where, 'argRuleShape');
}

function argRules(value: unknown, where: string): Record<string, ArgRule> {
  return Object.fromEntries(Object.entries(obj(value, where)).map(([k, v]) => [k, argRule(v, `${where}.${k}`)]));
}

/** Every expression of a text must be one the template language has. */
function checkExpressions(text: string, where: string): void {
  for (const { name } of expressionsIn(text)) if (!EXPRESSIONS.includes(name)) fail('unknown-expression', where, 'unknownExpression', { name });
}

const TEMPLATE_KEYS = ['encode', 'keepEmpty'];

/** The call template: every argument it writes has a rule (`template-arg-without-rule`). */
function checkCall(call: unknown, rules: Record<string, ArgRule> | undefined, where: string): void {
  for (const [key, value] of Object.entries(obj(call, where))) {
    if (TEMPLATE_KEYS.includes(key)) continue;
    const rule = rules?.[key];
    if (rule === undefined) fail('template-arg-without-rule', `${where}.${key}`, 'argWithoutRule');
    if (typeof value === 'string') checkExpressions(value, `${where}.${key}`);
    else if (isRecord(value)) checkCall(value, typeof rule === 'object' && 'json' in rule ? rule.json : undefined, `${where}.${key}`);
  }
}

function condition(value: unknown, where: string): Condition {
  const c = obj(value, where);
  if (typeof c.field === 'string') return { field: c.field };
  if (typeof c.noField === 'string') return { noField: c.noField };
  if (typeof c.attr === 'string') return { attr: c.attr, notIn: strList(c.notIn, `${where}.notIn`) };
  return fail('adapter-schema', where, 'condition');
}

function refusals(value: unknown, where: string, messages: Record<string, unknown>): Refusal[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail('adapter-schema', where, 'notList');
  return value.map((r, i) => {
    const at = `${where}[${i}]`;
    const message = messageKey(obj(r, at).message, `${at}.message`, messages);
    return { when: condition(obj(r, at).when, `${at}.when`), message };
  });
}

function messageKey(value: unknown, where: string, messages: Record<string, unknown>): string {
  const key = str(value, where);
  if (!(key in messages)) fail('adapter-schema', where, 'noMessage', { key });
  return key;
}

function converters(value: unknown, where: string): Record<string, string> {
  const map = value === undefined ? {} : obj(value, where);
  for (const [field, name] of Object.entries(map)) converter(name, `${where}.${field}`);
  return map as Record<string, string>;
}

function converter(value: unknown, where: string): string {
  const name = str(value, where);
  if (!(name in CONVERTERS)) fail('unknown-converter', where, 'unknownConverter', { name });
  return name;
}

function operationClass(value: unknown, where: string): OperationClass {
  if (!(CLASSES as readonly unknown[]).includes(value)) fail('adapter-schema', where, 'expectedOneOf', { values: CLASSES.join(', ') });
  return value as OperationClass;
}

function operation(value: unknown, where: string, messages: Record<string, unknown>): OperationSpec {
  const op = obj(value, where);
  const args = argRules(op.args, `${where}.args`);
  checkCall(op.call, args, `${where}.call`);
  return {
    tool: str(op.tool, `${where}.tool`),
    class: operationClass(op.class, `${where}.class`),
    ...(op.approval === 'board' || op.approval === 'ask' ? { approval: op.approval } : {}),
    ...(op.textField === undefined ? {} : { textField: str(op.textField, `${where}.textField`) }),
    ...(op.jsonContainer === true ? { jsonContainer: true } : {}),
    args,
    call: op.call as Record<string, unknown>,
    refuse: refusals(op.refuse, `${where}.refuse`, messages),
    converters: converters(op.converters, `${where}.converters`),
    ...(op.note === undefined ? {} : { note: messageKey(op.note, `${where}.note`, messages) }),
  };
}

function operations(value: unknown, kind: Kind, messages: Record<string, unknown>): Record<string, OperationSpec> {
  const known: readonly string[] = KINDS[kind];
  return Object.fromEntries(
    Object.entries(obj(value, 'operations')).map(([name, op]) => {
      if (!known.includes(name)) fail('unknown-operation', `operations.${name}`, 'unknownOperation', { kind });
      return [name, operation(op, `operations.${name}`, messages)];
    }),
  );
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
      if (!Array.isArray(alts)) fail('adapter-schema', `reads.issue.fields.${name}`, 'alternatives');
      return [name, alts.map((a, i) => alternative(a, `reads.issue.fields.${name}[${i}]`))];
    }),
  );
  const only = issue.only === undefined ? undefined : obj(issue.only, 'reads.issue.only');
  return {
    tool: str(issue.tool, 'reads.issue.tool'),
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

function reads(value: unknown, messages: Record<string, unknown>): AdapterSpec['reads'] {
  const r = obj(value, 'reads');
  const subtasks = obj(r.listSubtasks, 'reads.listSubtasks');
  return {
    tools: strList(r.tools, 'reads.tools'),
    pattern: pattern(r.pattern, 'reads.pattern'),
    issue: issueRead(r.issue),
    transitions: { tool: str(obj(r.transitions, 'reads.transitions').tool, 'reads.transitions.tool') },
    listSubtasks: { tool: str(subtasks.tool, 'reads.listSubtasks.tool'), how: messageKey(subtasks.how, 'reads.listSubtasks.how', messages) },
    askedKey: keyArg(r.askedKey, 'reads.askedKey'),
  };
}

function server(value: unknown): AdapterSpec['server'] {
  const s = value === undefined ? {} : obj(value, 'server');
  const urlQuery = s.urlQuery === undefined ? undefined : obj(s.urlQuery, 'server.urlQuery');
  return {
    ...(s.keyHeader === undefined ? {} : { keyHeader: str(s.keyHeader, 'server.keyHeader') }),
    ...(s.keyScheme === undefined ? {} : { keyScheme: str(s.keyScheme, 'server.keyScheme') }),
    ...(s.requiredKeys === undefined ? {} : { requiredKeys: strList(s.requiredKeys, 'server.requiredKeys') }),
    ...(urlQuery ? { urlQuery: Object.fromEntries(Object.entries(urlQuery).map(([k, v]) => [k, strList(v, `server.urlQuery.${k}`)])) } : {}),
    ...(s.otherServers === undefined ? {} : { otherServers: pattern(s.otherServers, 'server.otherServers') }),
  };
}

function messagesOf(value: unknown): Record<string, Message> {
  const m = value === undefined ? {} : obj(value, 'messages');
  for (const [key, msg] of Object.entries(m)) {
    if (typeof msg === 'string') continue;
    for (const [locale, text] of Object.entries(obj(msg, `messages.${key}`))) str(text, `messages.${key}.${locale}`);
    if (!('en' in (msg as object))) fail('adapter-schema', `messages.${key}`, 'messageEn');
  }
  return m as Record<string, Message>;
}

function doc(value: unknown, templates: Record<string, string>): AdapterSpec['doc'] {
  const rows = obj(obj(value, 'doc').rows, 'doc.rows');
  for (const row of ROWS) str(rows[row], `doc.rows.${row}`);
  if (!('en' in templates)) fail('adapter-schema', 'doc.en.md', 'docEn');
  for (const [locale, text] of Object.entries(templates)) checkDocTemplate(text, `doc.${locale}.md`);
  return { rows: rows as Record<string, string>, templates };
}

const DOC_PLACEHOLDERS = ['generatedMd', 'project', 'repository', 'mcpServer', 'subtaskType', 'decisionType', 'issueTypes', 'states', 'tags', 'tool'];

function checkDocTemplate(text: string, where: string): void {
  for (const { name } of expressionsIn(text)) if (!DOC_PLACEHOLDERS.includes(name)) fail('unknown-expression', where, 'unknownPlaceholder', { name });
}

function text(value: unknown): AdapterSpec['text'] {
  const t = obj(value, 'text');
  return { converter: converter(t.converter, 'text.converter'), stamp: str(t.stamp, 'text.stamp'), format: str(t.format, 'text.format') };
}

function kind(value: unknown): Kind {
  if (typeof value !== 'string' || !(value in KINDS)) fail('unknown-kind', 'kind', 'expectedOneOf', { values: Object.keys(KINDS).join(', ') });
  return value as Kind;
}

/**
 * Reads an adapter file already parsed from YAML, with its document templates by locale. Throws
 * `AdapterError` on the first problem, with its code.
 */
export function parseAdapter(raw: unknown, templates: Record<string, string>): AdapterSpec {
  const a = obj(raw, 'adapter');
  if (a.adapterSchema !== 1) fail('adapter-schema', 'adapterSchema', 'expectedOneOf', { values: '1' });
  const k = kind(a.kind);
  const messages = messagesOf(a.messages);
  const created = obj(a.createdKey, 'createdKey');
  return {
    adapterSchema: 1,
    type: str(a.type, 'type'),
    kind: k,
    displayName: str(a.displayName, 'displayName'),
    place: str(a.place, 'place'),
    keyPattern: pattern(a.keyPattern, 'keyPattern'),
    server: server(a.server),
    ...(a.shellDenied === undefined ? {} : { shellDenied: strList(a.shellDenied, 'shellDenied') }),
    text: text(a.text),
    operations: operations(a.operations, k, messages),
    reads: reads(a.reads, messages),
    createdKey: {
      patterns: strList(created.patterns, 'createdKey.patterns').map((p, i) => pattern(p, `createdKey.patterns[${i}]`, 1)),
      ...(created.format === undefined ? {} : { format: str(created.format, 'createdKey.format') }),
    },
    messages,
    doc: doc(a.doc, templates),
  };
}

/** The operations a `tracker` adapter must map today: every write a station can do (008 R3). */
export function unmappedWrites(spec: AdapterSpec): Write[] {
  return WRITES.filter((w) => !(w in spec.operations));
}
