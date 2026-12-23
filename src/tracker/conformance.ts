import { renderedText, renderLote } from '../board/render.js';
import { type ArgContext, checkArgs } from '../hooks/arg-rules.js';
import { message } from '../hooks/common.js';
import { getLocale, hookMessages, LOCALES, t } from '../i18n/index.js';
import type { LoteWrite } from '../lote/envelope.js';
import { normalizeText } from '../lote/normalize.js';
import type { Write } from '../preset/model.js';
import { type BuiltCall, type CallContext, type TrackerAdapter, UnsupportedWrite, type WriteTool } from './adapter.js';
import { isRecord } from './read.js';
import { issueNumber } from './declarative/template.js';

/**
 * The conformance suite of a tracker adapter (issue #59, spec 008 FR-016): sample batch writes go
 * through the same conversion, call template and argument rules as a factory's, with no network. It
 * finds what the shape of the file cannot tell: a template the hook would refuse, an approved text the
 * call leaves out, a stamp with nowhere to go. The tests run it on the built-in adapters and
 * `preset-check` on the preset's.
 */

const PROJECT = 'DEMO';
const REPOSITORY = 'example-org/app';
const SERVER = 'conformance-server';
const STATUS = 'Conformance status';
const STAMP = 'conformance stamp';

const SUMMARY = '<field name="summary">Sample title</field>';
const DESCRIPTION = '<field name="description"><h2>Context</h2><p>Text with <strong>emphasis</strong>, <code>code</code> and {braces} | *marks*.</p><ul><li>one</li><li>two</li></ul></field>';
const LABELS = '<field name="labels">alpha, beta</field>';
const COMMENT = '<field name="comment"><p>Sample comment with <strong>emphasis</strong>.</p></field>';

const write = (attrs: string, ...fields: string[]): string => `<write ${attrs}>${fields.join('')}</write>`;

/** The batch writes each operation is tried with: every field together and apart, since a target may refuse some. */
const SAMPLES: Record<Write, string[]> = {
  update_issue: [[SUMMARY, DESCRIPTION, LABELS], [SUMMARY, DESCRIPTION], [DESCRIPTION], [SUMMARY], [LABELS]].map((f) => write('op="update_issue" issue="DEMO-101"', ...f)),
  create_issue: [
    ...[[SUMMARY, DESCRIPTION, LABELS], [SUMMARY, DESCRIPTION], [SUMMARY]].map((f) => write('op="create_issue" type="Story"', ...f)),
    write('op="create_issue" type="Story" parent="DEMO-102"', SUMMARY, DESCRIPTION),
  ],
  create_subtask: [[SUMMARY, DESCRIPTION, LABELS], [SUMMARY, DESCRIPTION], [SUMMARY]].map((f) => write('op="create_subtask" parent="DEMO-102"', ...f)),
  link_issues: ['Blocks', 'Relates'].flatMap((type) => [write(`op="link_issues" type="${type}" from="DEMO-103" to="DEMO-104"`), write(`op="link_issues" type="${type}" from="DEMO-103" to="DEMO-104"`, COMMENT)]),
  transition_issue: [write('op="transition_issue" issue="DEMO-101" state="ready"'), write('op="transition_issue" issue="DEMO-101" state="ready"', COMMENT)],
  add_comment: [write('op="add_comment" issue="DEMO-101"', COMMENT)],
};

/** The attributes that name an issue: each one must reach the call, as a key or as its number. */
const KEY_ATTRS = ['issue', 'parent', 'from', 'to'];

const CONTEXT: CallContext = {
  project: PROJECT,
  repository: REPOSITORY,
  issueType: (type) => type,
  subtaskType: 'Subtask',
  key: (ref) => ref,
  status: () => STATUS,
};

/** Every value of a call, with the ones inside objects and JSON texts. */
function leaves(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(leaves);
  if (isRecord(value)) return Object.values(value).flatMap(leaves);
  if (typeof value !== 'string' || !value.startsWith('{')) return [value];
  try {
    return [value, ...leaves(JSON.parse(value))];
  } catch {
    return [value];
  }
}

function hasText(call: BuiltCall, text: string): boolean {
  const wanted = normalizeText(text);
  return leaves(call.args).some((leaf) => typeof leaf === 'string' && normalizeText(leaf).includes(wanted));
}

/** The batch fields with no value in the call: the inspector approved them, and the target would never get them. */
function lostFields(call: BuiltCall, fields: Record<string, string | string[]>): string[] {
  return Object.entries(fields)
    .filter(([, value]) => ![value].flat().every((text) => hasText(call, text)))
    .map(([name]) => name);
}

/** The issues and the status of the write that the call does not carry. */
function lostAttrs(call: BuiltCall, { attrs }: LoteWrite): string[] {
  const values = leaves(call.args);
  const keys = KEY_ATTRS.filter((name) => attrs[name] !== undefined && !values.some((v) => v === attrs[name] || String(v) === String(issueNumber(attrs[name]!))));
  const status = attrs.state !== undefined && !hasText(call, STATUS) && !(call.note ?? '').includes(STATUS);
  return [...keys, ...(status ? ['state'] : [])];
}

/** A container that is not JSON has no field to stamp: `undefined`, reported as `noStamp`. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The rule and the value of the argument that takes the stamp; `a.b` is the field `b` inside `a`. */
function stampPlace(tool: WriteTool, args: Record<string, unknown>): { rule: unknown; value: unknown } {
  const field = tool.textField!;
  if (!tool.jsonContainer) return { rule: tool.args[field], value: args[field] };
  const dot = field.indexOf('.');
  const container = field.slice(0, dot);
  const rule = tool.args[container];
  const raw = args[container];
  const value = typeof raw === 'string' ? parseJson(raw) : raw;
  return {
    rule: typeof rule === 'object' && 'json' in rule ? rule.json[field.slice(dot + 1)] : undefined,
    value: isRecord(value) ? value[field.slice(dot + 1)] : undefined,
  };
}

/** The stamp goes after a text of the batch: with one in the write, its argument exists and is not empty. */
function losesStamp(tool: WriteTool, call: BuiltCall, sample: LoteWrite): boolean {
  if (tool.textField === undefined || !sample.fields.some((f) => f.kind === 'html')) return false;
  const { rule, value } = stampPlace(tool, call.args);
  return rule !== 'content' || typeof value !== 'string' || value === '';
}

function ruleContext(approved: string): ArgContext {
  const manifest = { messages: hookMessages(getLocale()) };
  return { project: PROJECT, repository: REPOSITORY, approved, msg: (key, params) => message(manifest, key, params) };
}

/** The problems of one sample write; `undefined` when the target refuses it, which the board keeps pending. */
function sampleProblems(adapter: TrackerAdapter, op: Write, text: string): string[] | undefined {
  const manifest = { targets: { [adapter.type]: { type: adapter.type } }, adapters: { [adapter.type]: adapter } };
  const render = renderLote(text, manifest);
  const sample = render.lote.writes[0]!;
  const { fields, notCovered } = render.targets[adapter.type]![0]!;
  if (notCovered) return undefined;
  let call: BuiltCall;
  try {
    call = adapter.buildCall(op, sample.attrs, fields, CONTEXT);
  } catch (e) {
    if (e instanceof UnsupportedWrite) return undefined;
    throw e;
  }
  const tool = adapter.writeTool(op);
  const refused = checkArgs(ruleContext(renderedText(render)[adapter.type]!), call.args, tool.args);
  const lost = [...lostFields(call, fields), ...lostAttrs(call, sample)];
  return [
    ...(refused ? [t('preset.conformance.refused', { op, why: refused })] : []),
    ...(lost.length > 0 ? [t('preset.conformance.lost', { op, names: lost.join(', ') })] : []),
    ...(losesStamp(tool, call, sample) ? [t('preset.conformance.noStamp', { op, field: tool.textField! })] : []),
  ];
}

function operationProblems(adapter: TrackerAdapter, op: Write): string[] {
  const results = SAMPLES[op].map((text) => sampleProblems(adapter, op, text));
  if (results.every((r) => r === undefined)) return [t('preset.conformance.noCall', { op })];
  return results.flatMap((r) => r ?? []);
}

/** The document the skills read names the server, the project and the statuses, in every locale. */
function documentProblems(adapter: TrackerAdapter): string[] {
  const base = { factory: 'conformance', project: PROJECT, repository: REPOSITORY, mcpServer: SERVER, issueTypes: ['Story'], subtaskType: 'Subtask', decisionType: 'Decision', states: [{ state: 'ready', status: STATUS }] };
  return LOCALES.flatMap((locale) => {
    const text = adapter.issueTrackerDoc({ ...base, locale });
    const missing = [SERVER, PROJECT, STATUS].filter((value) => !text.includes(value));
    return missing.length > 0 ? [t('preset.conformance.document', { locale, missing: missing.join(', ') })] : [];
  });
}

function readProblems(adapter: TrackerAdapter): string[] {
  const re = new RegExp(adapter.readToolPattern, 'i');
  const reads = [...adapter.readTools, adapter.getIssueTool, adapter.getTransitionsTool, adapter.listSubtasks.tool];
  const refused = reads.filter((tool) => !re.test(tool));
  const freed = adapter.writes.map((w) => adapter.writeTool(w).tool).filter((tool) => re.test(tool));
  return refused.length + freed.length > 0 ? [t('preset.conformance.reads', { tools: [...new Set([...refused, ...freed])].join(', ') })] : [];
}

/** What is wrong with an adapter, one sentence per problem; none when it conforms. */
export function conformanceProblems(adapter: TrackerAdapter): string[] {
  return [
    ...new Set([
      ...adapter.writes.flatMap((op) => operationProblems(adapter, op)),
      ...readProblems(adapter),
      ...documentProblems(adapter),
      // The hook checks the keys as PROJECT-N, whatever the target.
      ...(new RegExp(adapter.keyPattern).test(`${PROJECT}-101`) ? [] : [t('preset.conformance.key', { key: `${PROJECT}-101` })]),
      ...(adapter.formatStamp(STAMP).includes(STAMP) ? [] : [t('preset.conformance.stamp')]),
    ]),
  ];
}
