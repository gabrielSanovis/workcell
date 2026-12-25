import { type Write, WRITES } from '../../preset/model.js';
import { getLocale, type Locale } from '../../i18n/locale.js';
import { ACCEPTED_TAGS } from '../../lote/html.js';
import { type AccessProbe, type BuiltCall, type CallContext, type CallFields, mcpToolName, type TrackerAdapter, type TrackerDocContext, UnsupportedWrite, type WriteTool } from '../adapter.js';
import { generatedMd } from '../../generate/types.js';
import { CONVERTERS } from './converters.js';
import { askedKey, createdKey, readIssue } from './reads.js';
import { tGenerated } from '../../i18n/generated.js';
import { type AccessSpec, type AdapterSpec, type Condition, defaultApproval, FLOORS, type Kind, type Message, type OperationSpec } from './spec.js';
import { callValue, type CallInput, expressionsIn, fillArgs, fillText, sub } from './template.js';

/**
 * A `TrackerAdapter` made from data (spec 008): the engine keeps talking to the same interface, and
 * the tool names, rules, calls and texts come from the adapter file.
 */

/** A message in the locale asked, or in English. */
export function messageText(message: Message, locale: Locale = getLocale()): string {
  return typeof message === 'string' ? message : (message[locale] ?? message.en!);
}

/** The operation of a write; a preset adapter may not map it, and then the target cannot take the write. */
function operationOf(spec: AdapterSpec, write: Write): OperationSpec {
  const op = spec.operations[write];
  if (!op) throw new UnsupportedWrite(tGenerated('generated.adapter.unmapped', { operations: write }));
  return op;
}

export function writeTool(op: OperationSpec, kind: Kind, write: string): WriteTool {
  // Unreachable while every write has a floor above `read` (parseAdapter refuses it); refused here too
  // rather than read as external (R9).
  if (op.class === 'read') throw new UnsupportedWrite(tGenerated('generated.adapter.classBelowFloor', { class: op.class, floor: FLOORS[kind][write]!, kind }));
  return {
    tool: op.tool,
    ...(op.textField ? { textField: op.textField } : {}),
    ...(op.jsonContainer ? { jsonContainer: true } : {}),
    args: op.args,
    // Only what is not the default: an external write with the board approval reads as it did before 008.
    ...(op.class === 'external' ? {} : { class: op.class }),
    ...(op.approval && op.approval !== defaultApproval(op.class) ? { approval: op.approval } : {}),
  };
}

/** A field "is there" when it has a value and, for a list, at least one item. */
function hasField(fields: CallFields, name: string): boolean {
  const value = fields[name as keyof CallFields];
  return value !== undefined && !(Array.isArray(value) && value.length === 0);
}

export function matches(when: Condition, attrs: Record<string, string>, fields: CallFields): boolean {
  if ('field' in when) return hasField(fields, when.field);
  if ('noField' in when) return !hasField(fields, when.noField);
  return !when.notIn.includes(attrs[when.attr] ?? '');
}

/** A message filled with the expressions of a call; `undefined` when one of them has no value. */
function noteFor(spec: AdapterSpec, key: string, input: CallInput): string | undefined {
  const text = messageText(spec.messages[key]!);
  if (expressionsIn(text).some((e) => callValue(e, input) === undefined)) return undefined;
  return fillText(text, (e) => callValue(e, input));
}

function buildCall(spec: AdapterSpec, write: Write, attrs: Record<string, string>, fields: CallFields, ctx: CallContext): BuiltCall {
  const op = operationOf(spec, write);
  const input = { attrs, fields, ctx };
  const refusal = op.refuse.find((r) => matches(r.when, attrs, fields));
  if (refusal) throw new UnsupportedWrite(fillText(messageText(spec.messages[refusal.message]!), (e) => callValue(e, input)));
  const numbers = { placeholder: false };
  const args = fillArgs(op.call, input, numbers);
  const notes = [op.note === undefined ? undefined : noteFor(spec, op.note, input), numbers.placeholder && spec.messages.markerNote ? noteFor(spec, 'markerNote', input) : undefined];
  const note = notes.filter((n) => n !== undefined).join('; ');
  return { tool: op.tool, args, ...(note ? { note } : {}) };
}

/** The document of the skills (`docs/agents/issue-tracker.md`): the adapter's template and row formats. */
function issueTrackerDoc(spec: AdapterSpec, ctx: TrackerDocContext): string {
  const { rows, templates } = spec.doc;
  const params: Record<string, string> = {
    generatedMd: generatedMd(ctx.locale),
    project: ctx.project,
    repository: ctx.repository ?? '',
    mcpServer: ctx.mcpServer,
    subtaskType: ctx.subtaskType,
    decisionType: ctx.decisionType,
    issueTypes: ctx.issueTypes.map((type) => sub(rows.issueTypes!, '{type}', type)).join('\n'),
    states: ctx.states.map((s) => sub(sub(rows.states!, '{state}', s.state), '{status}', s.status)).join('\n'),
    tags: ACCEPTED_TAGS.map((tag) => sub(rows.tags!, '{tag}', tag)).join(', '),
  };
  const template = templates[ctx.locale] ?? templates.en!;
  return fillText(template, (e) => (e.name === 'tool' ? `\`${mcpToolName(ctx.mcpServer, e.arg ?? '')}\`` : (params[e.name] ?? e.whole)));
}

/** What is missing in the MCP server address: each `server.urlQuery` parameter must list its values. */
export function mcpUrlProblem(spec: Pick<AdapterSpec, 'server' | 'messages'>, url: URL): string | undefined {
  for (const [param, values] of Object.entries(spec.server.urlQuery ?? {})) {
    const on = new Set((url.searchParams.get(param) ?? '').split(',').map((f) => f.trim()));
    const missing = values.filter((v) => !on.has(v));
    if (missing.length === 0) continue;
    const text = messageText(spec.messages.urlQueryMissing ?? { en: '{param}={features} missing in the address: {missing}' });
    return fillText(text, (e) => ({ param, features: values.join(','), missing: missing.join(', ') })[e.name]);
  }
  return undefined;
}

/** The address's own values, not only the required ones: the server may let the header replace the parameter. */
export function mcpUrlHeaders(headers: Record<string, string>, url: URL): Record<string, string> {
  const values = (param: string) => (url.searchParams.get(param) ?? '').split(',').map((v) => v.trim()).filter(Boolean).join(',');
  return Object.fromEntries(Object.entries(headers).map(([param, name]) => [name, values(param)]).filter(([, value]) => value));
}

function accessProbe({ tool, call, denied }: AccessSpec, target: { project: string; repository?: string }): AccessProbe {
  // The call uses only the target's own expressions (parseAdapter checks): the rest of the context is never read.
  const same = (value: string) => value;
  const ctx: CallContext = { ...target, subtaskType: '', issueType: same, key: same, status: same };
  return { tool, args: fillArgs(call, { attrs: {}, fields: {}, ctx }, { placeholder: false }), denied: (text) => new RegExp(denied, 'i').test(text) };
}

export function declarativeAdapter(spec: AdapterSpec): TrackerAdapter {
  const { server, reads, text } = spec;
  const { access } = reads;
  return {
    type: spec.type,
    displayName: spec.displayName,
    place: spec.place,
    keyPattern: spec.keyPattern,
    formatStamp: (stamp) => sub(text.stamp, '{stamp}', stamp),
    renderHtml: (blocks, where) => CONVERTERS[(where && spec.operations[where.op]?.converters[where.field]) || text.converter]!(blocks),
    textFormat: text.format,
    writes: WRITES.filter((w) => w in spec.operations),
    writeTool: (write) => writeTool(operationOf(spec, write), spec.kind, write),
    buildCall: (write, attrs, fields, ctx) => buildCall(spec, write, attrs, fields, ctx),
    readTools: reads.tools,
    readToolPattern: reads.pattern,
    getIssueTool: reads.issue.tool,
    getTransitionsTool: reads.transitions.tool,
    listSubtasks: { tool: reads.listSubtasks.tool, how: (locale) => messageText(spec.messages[reads.listSubtasks.how]!, locale) },
    issueUpdatedField: reads.issue.updatedField,
    issueTrackerDoc: (ctx) => issueTrackerDoc(spec, ctx),
    readIssue: (input, issue, ctx) => readIssue(spec, input, issue, ctx),
    askedKey: (input, project, repository) => askedKey(reads.askedKey, input, project, repository),
    createdKey: (responseText, project) => createdKey(spec, responseText, project),
    ...(access ? { accessProbe: (target: { project: string; repository?: string }) => accessProbe(access, target) } : {}),
    ...(server.keyScheme ? { keyScheme: server.keyScheme } : {}),
    ...(server.keyHeader ? { keyHeader: server.keyHeader } : {}),
    ...(server.urlQuery ? { mcpUrlProblem: (url: URL) => mcpUrlProblem(spec, url) } : {}),
    ...(server.urlQueryHeaders ? { mcpUrlHeaders: (url: URL) => mcpUrlHeaders(server.urlQueryHeaders!, url) } : {}),
    ...(spec.shellDenied ? { shellDenied: spec.shellDenied } : {}),
    ...(server.otherServers ? { otherServerPattern: server.otherServers } : {}),
    ...(server.requiredKeys ? { requiredKeys: server.requiredKeys } : {}),
  };
}
