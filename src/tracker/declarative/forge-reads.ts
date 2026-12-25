import { isRecord } from '../read.js';
import { type ForgeAlternative, type ForgeSpec, READ_ROLES, type ReadRole, type RoleSpec } from './forge-spec.js';
import { sub } from './template.js';

/**
 * The reads of a forge (spec 009, contracts/forge-adapter.md, "Reads"): what each role gives of a tool's
 * answer. Everything here came from the forge, so it is data. A read says when it may be only a page of
 * the answer: a check that failed, or the person's draft, could be on the next one.
 */

type Input = Record<string, unknown>;

export interface PullRequestRead {
  number: number;
  url: string;
  title: string;
  body: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  headBranch: string;
  headSha: string;
  base: string;
  updated?: string;
}

export type CheckState = 'pending' | 'passing' | 'failing';

/** One read of `checks` or of `statuses`. */
export interface ChecksRead {
  /** The commit, when every check says the same one. */
  sha?: string;
  failing: string[];
  /** Checks that did not finish, or whose state the adapter does not know. */
  pending: string[];
  count: number;
  complete: boolean;
}

export interface ReviewRead {
  id: string;
  /** Absent when the forge no longer has the commit. */
  sha?: string;
  url?: string;
  author?: string;
  body: string;
  pending: boolean;
}

export interface ThreadRead {
  comment: string;
  url: string;
  path?: string;
  line?: number;
  author?: string;
  resolved: boolean;
  body?: string;
}

/** What one answer says of the whole list, to put it together with the other pages. */
export interface PageRead {
  /** What tells each thing of the page from the others, readable or not. */
  keys: string[];
  /** How many there are in all, when the answer says. */
  total?: number;
  /** Without a total: the page was asked with the largest size and is not full, so none follows. */
  last: boolean;
  /** Everything in the page could be read. */
  readable: boolean;
}

export interface ListRead<T> {
  items: T[];
  complete: boolean;
  page: PageRead;
}

function at(value: unknown, path: string[]): unknown {
  return path.reduce<unknown>((cur, key) => (isRecord(cur) ? cur[key] : undefined), value);
}

/** A value as text; an object, a list and what is absent have none. */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : undefined;
}

interface Source {
  input: Input;
  /** Where the paths are looked up, in order: a comment, then its thread. */
  objects: unknown[];
  updatedField: string;
}

function lookup(path: string[], source: Source): string | undefined {
  const real = path.map((p) => (p === '{updatedField}' ? source.updatedField : p));
  for (const object of source.objects) {
    const value = textOf(at(object, real));
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

function extract(alt: ForgeAlternative, source: Source): string | undefined {
  if (Array.isArray(alt)) return lookup(alt, source);
  if ('arg' in alt) return textOf(source.input[alt.arg]);
  if ('from' in alt) {
    const value = first(alt.from, source);
    return value === undefined ? undefined : sub(alt.format ?? '{value}', '{value}', value);
  }
  const value = lookup('map' in alt ? alt.map : alt.match, source);
  return value === undefined ? undefined : translate(alt, value);
}

function translate(alt: Extract<ForgeAlternative, { map: string[] } | { match: string[] }>, value: string): string | undefined {
  if ('match' in alt) return new RegExp(alt.pattern).exec(value)?.[1];
  return Object.hasOwn(alt.values, value) ? alt.values[value] : alt.else;
}

function first(alts: ForgeAlternative[] | undefined, source: Source): string | undefined {
  for (const alt of alts ?? []) {
    const value = extract(alt, source);
    if (value !== undefined) return value;
  }
  return undefined;
}

function positiveInt(value: string | undefined): number | undefined {
  const n = Number(value);
  return value !== undefined && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** The call is about the target's repository, named in two arguments or in one. */
function aboutRepository(input: Input, repository: string): boolean {
  const [owner, name] = [textOf(input.owner), textOf(input.repo)];
  const asked = owner !== undefined && name !== undefined ? `${owner}/${name}` : textOf(input.repository);
  return asked?.toLowerCase() === repository.toLowerCase();
}

/** The role of a call to a read tool; `undefined` when no role reads that answer. */
export function roleOfCall(spec: ForgeSpec, tool: string, input: Input, repository: string): ReadRole | undefined {
  return READ_ROLES.find((name) => {
    const role = spec.reads.roles[name];
    if (role?.tool !== tool) return false;
    if (role.only && !role.only.in.includes(textOf(input[role.only.arg]) ?? '')) return false;
    return !role.sameRepository || aboutRepository(input, repository);
  });
}

const source = (role: RoleSpec, input: Input, ...objects: unknown[]): Source => ({ input, objects, updatedField: role.updatedField ?? '' });

/** The list of an answer, and whether it is all of it. An answer with no list is none, never an empty one. */
function listOf(role: RoleSpec, input: Input, response: unknown): Omit<ListRead<unknown>, 'page'> | undefined {
  const items = at(response, role.list ?? []);
  if (!Array.isArray(items)) return undefined;
  return { items, complete: isComplete(role, input, response, items.length) };
}

/** The list with what could be read of each thing in it; one with a part that could not is not whole. */
function readList<T>(role: RoleSpec, input: Input, response: unknown, read: (raw: unknown) => { found: T[]; readable: boolean; key: string | undefined }): ListRead<T> | undefined {
  const list = listOf(role, input, response);
  if (!list) return undefined;
  const parts = list.items.map(read);
  const readable = parts.every((p) => p.readable);
  const total = role.total && Number(textOf(at(response, role.total)) ?? NaN);
  const { pages } = role;
  const last = !role.total && (!pages || (Number(input[pages.size]) === pages.max && list.items.length < pages.max));
  const keys = parts.map((p, i) => p.key ?? JSON.stringify(list.items[i]));
  return { items: parts.flatMap((p) => p.found), complete: list.complete && readable, page: { keys, ...(total !== undefined && Number.isSafeInteger(total) ? { total } : {}), last, readable } };
}

function isComplete(role: RoleSpec, input: Input, response: unknown, length: number): boolean {
  if (role.total && Number(textOf(at(response, role.total)) ?? NaN) !== length) return false;
  if (!role.pages) return true;
  const { size, max, other } = role.pages;
  return Number(input[size]) === max && length < max && other.every((arg) => input[arg] === undefined || Number(input[arg]) === 1);
}

/** The fields without which there is no knowing which pull request it is, or at which commit. */
const IDENTITY = ['url', 'state', 'headBranch', 'headSha', 'base'] as const;

export function readPullRequest(spec: ForgeSpec, input: Input, response: unknown, repository: string): PullRequestRead | undefined {
  const role = spec.reads.roles.pullRequest!;
  const from = source(role, input, response);
  const field = (name: string): string | undefined => first(role.fields[name], from);
  const number = positiveInt(field('number'));
  const identity = Object.fromEntries(IDENTITY.map((name) => [name, field(name)]));
  if (number === undefined || Object.values(identity).some((value) => value === undefined)) return undefined;
  // A fork may have a branch with the item's name: its pull request is not the item's.
  if ((field('headRepository') ?? repository).toLowerCase() !== repository.toLowerCase()) return undefined;
  const { url, state, headBranch, headSha, base } = identity as Record<(typeof IDENTITY)[number], string>;
  const text = (name: string): string => field(name) ?? '';
  const updated = field('updated');
  return {
    number, url, headBranch, base,
    headSha: headSha.toLowerCase(),
    title: text('title'),
    // Forges leave an empty body out of the answer.
    body: text('body'),
    state: state as PullRequestRead['state'],
    draft: field('draft') === 'true',
    ...(updated === undefined ? {} : { updated }),
  };
}

export function readChecks(spec: ForgeSpec, name: 'checks' | 'statuses', input: Input, response: unknown): ChecksRead | undefined {
  const role = spec.reads.roles[name];
  const list = role && listOf(role, input, response);
  if (!role || !list) return undefined;
  const checks = list.items.map((item) => {
    const from = source(role, input, item);
    return { name: first(role.fields.name, from) ?? '?', state: first(role.fields.state, from), sha: first(role.fields.sha, from) };
  });
  const shas = new Set(checks.map((c) => c.sha));
  const sha = role.shaField ? textOf(at(response, role.shaField)) : shas.size === 1 ? [...shas][0] : undefined;
  return {
    ...(sha ? { sha: sha.toLowerCase() } : {}),
    failing: checks.filter((c) => c.state === 'failing').map((c) => c.name),
    pending: checks.filter((c) => c.state !== 'failing' && c.state !== 'passing').map((c) => c.name),
    count: checks.length,
    complete: list.complete,
  };
}

/**
 * The state of the checks of one commit, with the reads of every role the adapter has (`undefined` for
 * one not read yet). Passing needs the whole of each list, all of it passing, and at least one check.
 */
export function checksState(reads: (ChecksRead | undefined)[]): CheckState {
  if (reads.some((r) => r && r.failing.length > 0)) return 'failing';
  const passing = reads.every((r) => r?.complete && r.pending.length === 0) && reads.some((r) => r && r.count > 0);
  return passing ? 'passing' : 'pending';
}

export function readReviews(spec: ForgeSpec, input: Input, response: unknown): ListRead<ReviewRead> | undefined {
  const role = spec.reads.roles.reviews!;
  return readList<ReviewRead>(role, input, response, (item) => {
    const from = source(role, input, item);
    const field = (name: string): string | undefined => first(role.fields[name], from);
    const [id, sha, url, author, pending] = ['id', 'sha', 'url', 'author', 'pending'].map(field);
    // One that cannot be read may be the person's draft: the list does not count as whole.
    if (!id || (role.fields.pending && pending === undefined)) return { found: [], readable: false, key: id };
    const review = { id, ...(sha ? { sha: sha.toLowerCase() } : {}), ...(url ? { url } : {}), ...(author ? { author } : {}), body: field('body') ?? '', pending: pending === 'true' };
    return { found: [review], readable: true, key: id };
  });
}

export function readThreads(spec: ForgeSpec, input: Input, response: unknown): ListRead<ThreadRead> | undefined {
  const role = spec.reads.roles.threads;
  return role && readList<ThreadRead>(role, input, response, (thread) => {
    const comments = role.comments ? at(thread, role.comments) : [thread];
    if (!Array.isArray(comments)) return { found: [], readable: false, key: undefined };
    const found = comments.flatMap((comment): ThreadRead[] => {
      const from = source(role, input, comment, thread);
      const field = (name: string): string | undefined => first(role.fields[name], from);
      const [id, url, path, author, body] = ['comment', 'url', 'path', 'author', 'body'].map(field);
      const line = positiveInt(field('line'));
      if (!id || !url) return [];
      return [{ comment: id, url, ...(path ? { path } : {}), ...(line ? { line } : {}), ...(author ? { author } : {}), resolved: field('resolved') === 'true', ...(body ? { body } : {}) }];
    });
    return { found, readable: found.length === comments.length, key: found[0]?.comment };
  });
}
