import type { IssueRead, ReadContext } from '../adapter.js';
import { isRecord, pick } from '../read.js';
import type { Alternative, AdapterSpec, KeyArgSpec } from './spec.js';
import { sub } from './template.js';

/**
 * The reads of a declarative adapter (contracts/adapter.md, "Reads and keys"): the issue's fields from a
 * read's response, the key a read asked for, and the key a creation returned. The extractors are a
 * closed set of the engine (`unknown-extractor`).
 */

type Input = Record<string, unknown>;

/** Label names of an issue: plain names or `{ name }` objects. */
function labelNames(issue: Input): string[] {
  const labels = Array.isArray(issue.labels) ? issue.labels : [];
  return labels.map((l) => (typeof l === 'string' ? l : isRecord(l) && typeof l.name === 'string' ? l.name : '')).filter((l) => l !== '');
}

function at(obj: Input, path: string[]): unknown {
  return path.reduce<unknown>((cur, p) => (isRecord(cur) ? cur[p] : undefined), obj);
}

/** A positive integer, or `undefined`. */
function positiveInt(value: unknown): number | undefined {
  const n = Number(value);
  return value !== undefined && value !== null && value !== '' && Number.isInteger(n) && n > 0 ? n : undefined;
}

interface ReadInput {
  input: Input;
  issue: Input;
  ctx: ReadContext;
}

/** Inside `from`: the first value present, a path taking a number too, an argument as sent. */
function rawValue(alt: Alternative, r: ReadInput): unknown {
  if (Array.isArray(alt)) {
    const value = at(r.issue, path(alt, r.ctx));
    return typeof value === 'number' || (typeof value === 'string' && value !== '') ? value : undefined;
  }
  if ('arg' in alt) return r.input[alt.arg] ?? undefined;
  return extract(alt, r);
}

function path(alt: string[], ctx: ReadContext): string[] {
  return alt.map((p) => (p === '{updatedField}' ? ctx.updatedField : p));
}

function fromValue(alt: Extract<Alternative, { from: Alternative[] }>, r: ReadInput): string | undefined {
  let value: unknown;
  for (const a of alt.from) {
    value = rawValue(a, r);
    if (value !== undefined) break;
  }
  if (alt.positiveInt) value = positiveInt(value);
  if (value === undefined) return undefined;
  return sub(sub(alt.format ?? '{value}', '{project}', r.ctx.project), '{value}', String(value));
}

/** One alternative outside `from`: a path gives non-empty text only, as `pick` does. */
function extract(alt: Alternative, r: ReadInput): string | undefined {
  if (Array.isArray(alt)) return pick(r.issue, path(alt, r.ctx));
  if ('arg' in alt) return typeof r.input[alt.arg] === 'string' ? (r.input[alt.arg] as string) : undefined;
  if ('labelIn' in alt) {
    const values = new Set(Object.values(alt.labelIn === 'products' ? r.ctx.states : r.ctx.issueTypes));
    return labelNames(r.issue).find((l) => values.has(l));
  }
  return fromValue(alt, r);
}

function first(alts: Alternative[], r: ReadInput): string | undefined {
  for (const alt of alts) {
    const value = extract(alt, r);
    if (value !== undefined) return value;
  }
  return undefined;
}

/**
 * The call is about the target's repository. A read of another repository (an issue of a library the
 * agent looked up) must not become, or mark as missing, the item with the same number.
 */
function sameRepository(input: Input, repository: string | undefined): boolean {
  if (!repository) return true;
  const [owner = '', repo = ''] = repository.toLowerCase().split('/');
  return String(input.owner ?? '').toLowerCase() === owner && String(input.repo ?? '').toLowerCase() === repo;
}

/** The read's filter compares the argument as sent: a list or a number is not one of its texts. */
function onlyMatches(only: NonNullable<AdapterSpec['reads']['issue']['only']>, value: unknown): boolean {
  return (typeof value === 'string' && only.in.includes(value)) || (only.orAbsent === true && value === undefined);
}

export function readIssue(spec: AdapterSpec, input: Input, issue: Input, ctx: ReadContext): IssueRead | undefined {
  const { only, fields } = spec.reads.issue;
  if (only && !onlyMatches(only, input[only.arg])) return undefined;
  if (spec.reads.issue.sameRepository && !sameRepository(input, ctx.repository)) return undefined;
  const r = { input, issue, ctx };
  const read = Object.fromEntries(Object.entries(fields).map(([name, alts]) => [name, first(alts, r)]));
  return Object.fromEntries(Object.entries(read).filter(([, v]) => v !== undefined)) as IssueRead;
}

export function askedKey(key: KeyArgSpec, input: Input, project: string, repository?: string): string | undefined {
  if (key.sameRepository && !sameRepository(input, repository)) return undefined;
  const raw = input[key.arg];
  const value = key.positiveInt ? positiveInt(raw) : typeof raw === 'string' ? raw : undefined;
  if (value === undefined) return undefined;
  return sub(sub(key.format ?? '{value}', '{project}', project), '{value}', String(value));
}

/** The key a creation returned, from the tool's response text. */
export function createdKey(spec: AdapterSpec, text: string, project: string): string | undefined {
  const p = project.replace(/[^A-Za-z0-9_]/g, '');
  for (const source of spec.createdKey.patterns) {
    const m = new RegExp(sub(source, '{project}', p)).exec(text);
    if (m) return sub(sub(spec.createdKey.format ?? '{1}', '{project}', project), '{1}', m[1]!);
  }
  return undefined;
}
