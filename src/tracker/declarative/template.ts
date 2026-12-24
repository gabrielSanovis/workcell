import type { CallContext, CallFields } from '../adapter.js';
import { isRecord } from '../read.js';

/**
 * The call template of a declarative adapter (spec 008, R8; contracts/adapter.md, "Call"): the tool's
 * arguments, where a text may hold `{name}` or `{name:arg}` expressions from a closed set.
 */

/** The expressions a call template may use. */
export const EXPRESSIONS = ['project', 'repository.owner', 'repository.name', 'subtaskType', 'key', 'number', 'type', 'status', 'field', 'attr'];

const EXPRESSION = /\{([\w.]+)(?::([\w.-]+))?\}/g;

export interface Expression {
  whole: string;
  name: string;
  arg?: string;
}

export function expressionsIn(text: string): Expression[] {
  return [...text.matchAll(EXPRESSION)].map((m) => ({ whole: m[0], name: m[1]!, ...(m[2] === undefined ? {} : { arg: m[2] }) }));
}

/** Replaces every `key` in `text`, with no `$` patterns (a status name is the person's text). */
export function sub(text: string, key: string, value: string): string {
  return text.split(key).join(value);
}

/** Fills a text: each expression the resolver knows is replaced; one it gives no value for becomes ''. */
export function fillText(text: string, resolve: (e: Expression) => unknown): string {
  return text.replace(EXPRESSION, (whole, name: string, arg?: string) => {
    const value = resolve({ whole, name, ...(arg === undefined ? {} : { arg }) });
    return value === undefined ? '' : String(value);
  });
}

/** The issue number of a `PROJECT-N` key; a placeholder for a key the batch is still creating stays as it is. */
export function issueNumber(key: string): number | string {
  const m = /-(\d+)$/.exec(key);
  return m ? Number(m[1]) : key;
}

/** What a filled call needs: the batch write and the board's context. */
export interface CallInput {
  attrs: Record<string, string>;
  fields: CallFields;
  ctx: CallContext;
}

function repositoryPart(ctx: CallContext, index: number): string {
  return (ctx.repository ?? '').split('/')[index] ?? '';
}

const ATTR_EXPRESSIONS: Record<string, (value: string, input: CallInput) => unknown> = {
  key: (value, { ctx }) => ctx.key(value),
  number: (value, { ctx }) => issueNumber(ctx.key(value)),
  type: (value, { ctx }) => ctx.issueType(value),
  status: (value, { attrs, ctx }) => ctx.status(value, attrs.issue),
  attr: (value) => value,
};

/** The value of one expression for a batch write; `undefined` when it has none (a missing attribute). */
export function callValue(e: Expression, input: CallInput): unknown {
  const { ctx, attrs, fields } = input;
  if (e.name === 'field') return fields[e.arg as keyof CallFields];
  const byAttr = ATTR_EXPRESSIONS[e.name];
  if (byAttr) {
    const value = attrs[e.arg ?? ''];
    return value === undefined ? undefined : byAttr(value, input);
  }
  const plain: Record<string, unknown> = {
    project: ctx.project,
    'repository.owner': repositoryPart(ctx, 0),
    'repository.name': repositoryPart(ctx, 1),
    subtaskType: ctx.subtaskType,
  };
  return plain[e.name];
}

/** No value: left out of the call, as the code before 008 did (`present()`). */
function empty(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.length === 0);
}

/** The value of an expression of a call; `alone` when the argument is that expression and nothing else. */
export type Resolve = (e: Expression, alone: boolean) => unknown;

/** One string of the template: exactly one expression keeps its value's type; otherwise a text. */
function fillString(template: string, resolve: Resolve): unknown {
  const only = expressionsIn(template);
  if (only.length === 1 && only[0]!.whole === template) return resolve(only[0]!, true);
  return only.length === 0 ? template : fillText(template, (e) => resolve(e, false));
}

/** The object of a template: `encode: json-text` sends it as JSON text, `keepEmpty` sends it even when empty. */
function fillObject(template: Record<string, unknown>, resolve: Resolve): unknown {
  const { encode, keepEmpty, ...rest } = template;
  const out = fillTemplate(rest, resolve);
  if (Object.keys(out).length === 0 && keepEmpty !== true) return undefined;
  return encode === 'json-text' ? JSON.stringify(out) : out;
}

/** Fills a call template with the values of `resolve`; an argument with no value is left out. */
export function fillTemplate(template: Record<string, unknown>, resolve: Resolve): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(template)) {
    let filled: unknown = value;
    if (typeof value === 'string') filled = fillString(value, resolve);
    else if (isRecord(value)) filled = fillObject(value, resolve);
    if (!empty(filled)) out[key] = filled;
  }
  return out;
}

/** Fills a tracker's call; `numbers.placeholder` says a number argument still waits for a key of the batch. */
export function fillArgs(template: Record<string, unknown>, input: CallInput, numbers: { placeholder: boolean }): Record<string, unknown> {
  return fillTemplate(template, (e, alone) => {
    const value = callValue(e, input);
    if (alone && e.name === 'number' && typeof value === 'string') numbers.placeholder = true;
    return value;
  });
}
