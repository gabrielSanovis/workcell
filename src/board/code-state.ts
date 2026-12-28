import { checksState, type ChecksRead, type ListRead, type PageRead, type PullRequestRead, type ReviewRead, type ThreadRead } from '../tracker/declarative/forge-reads.js';
import type { ByStation, ItemChecks, ItemCode, ItemPullRequest, ItemThread, ListReadInfo, PendingReview, StoredChecks } from './code.js';

/**
 * What each answer of git and of the forge changes in `item.code` (spec 009, contracts/board.md#the-item).
 * Pure functions: `forge-result.ts` finds the item and stores what they give.
 */

export interface StartedBranch {
  branch: string;
  base: string;
  baseCommit: string;
}

/** The item's branch. The same one keeps what the board has of it; only where the base is now changes. */
export function startCode(code: ItemCode | undefined, target: string, { branch, base, baseCommit }: StartedBranch): ItemCode {
  if (code?.branch === branch && code.target === target) return { ...code, base, baseCommit };
  return { target, branch, base, baseCommit, commits: [], deliveries: [], reviews: [], threads: [] };
}

export function addCommit(code: ItemCode, by: ByStation, subject: string): ItemCode {
  if (code.commits.some((c) => c.sha === by.sha)) return code;
  return { ...code, commits: [...code.commits, { ...by, subject }] };
}

/** `at` is when the board first saw the remote at this commit: it tells what came after what. */
export function setRemote(code: ItemCode, sha: string, at: string): ItemCode {
  return code.remote?.sha === sha ? code : { ...code, remote: { sha, at } };
}

/** The item has one pull request at a time: another one only takes the place of one that ended. */
function replaces(current: ItemPullRequest | undefined, read: PullRequestRead): boolean {
  if (!current || current.number === read.number) return true;
  return current.state !== 'open' && (read.state === 'open' || read.number > current.number);
}

const isSettled = (checks: StoredChecks): boolean => checks.sha !== undefined;

/** The reads that wait for the head: with the same one before and after, they are of it; otherwise they go. */
function confirmChecks(read: ItemCode['checksRead'], head: string): ItemCode['checksRead'] {
  const kept = Object.entries(read ?? {}).filter(([, c]) => isSettled(c) || c.head === head);
  return Object.fromEntries(kept.map(([role, c]) => [role, isSettled(c) ? c : { ...c, sha: head }]));
}

/** The checks of one commit, from the last read of each role; roles of different commits do not add up. */
function checksOf(read: ItemCode['checksRead'], roles: readonly ('checks' | 'statuses')[]): ItemChecks | undefined {
  const reads = Object.values(read ?? {}).sort((a, b) => (a.at < b.at ? 1 : -1));
  const [last] = reads;
  if (!last) return undefined;
  const { sha } = last;
  if (sha === undefined) return { state: 'pending', failing: [], readAt: last.at };
  const same = roles.map((role) => (read?.[role]?.sha === sha ? read[role] : undefined));
  return { sha, state: checksState(same), failing: same.flatMap((r) => r?.failing ?? []), readAt: last.at };
}

/** A copy of the code with none of these parts. */
function without(code: ItemCode, ...parts: ('checks' | 'checksRead' | 'reviewsRead' | 'threadsRead' | 'openReview' | 'pullRequest')[]): ItemCode {
  const rest = { ...code };
  for (const part of parts) delete rest[part];
  return rest;
}

function withChecks(code: ItemCode, read: ItemCode['checksRead'], roles: readonly ('checks' | 'statuses')[]): ItemCode {
  const rest = without(code, 'checks', 'checksRead');
  const checks = checksOf(read, roles);
  return checks ? { ...rest, checksRead: read!, checks } : rest;
}

/** Another pull request: what was read of the last one is of no use. What the factory published stays. */
function withoutReads(code: ItemCode): ItemCode {
  return { ...without(code, 'checks', 'checksRead', 'reviewsRead', 'threadsRead', 'openReview', 'pullRequest'), threads: [] };
}

/** The pull request the factory just opened. The reads of the one before it are not of this one. */
export function openedPullRequest(code: ItemCode, pullRequest: ItemPullRequest): ItemCode {
  const kept = code.pullRequest && code.pullRequest.number !== pullRequest.number ? withoutReads(code) : code;
  return { ...kept, pullRequest };
}

export function applyPullRequest(code: ItemCode, read: PullRequestRead, roles: readonly ('checks' | 'statuses')[], at: string): ItemCode {
  if (!replaces(code.pullRequest, read)) return code;
  const kept = code.pullRequest && code.pullRequest.number !== read.number ? withoutReads(code) : code;
  const { number, url, state, draft, base, headSha, title, body, updated } = read;
  const pullRequest: ItemPullRequest = { number, url, state, draft, base, headSha, title, body, ...(updated === undefined ? {} : { updated }), readAt: at };
  return withChecks({ ...setRemote(kept, headSha, at), pullRequest }, confirmChecks(kept.checksRead, headSha), roles);
}

/** Without a head to say which commit they may be of, the checks are of nothing: the pull request comes first. */
export function applyChecks(code: ItemCode, role: 'checks' | 'statuses', read: ChecksRead, roles: readonly ('checks' | 'statuses')[], at: string): ItemCode {
  const head = code.pullRequest?.headSha;
  if (head === undefined) return code;
  return withChecks(code, { ...code.checksRead, [role]: { ...read, at, head } }, roles);
}

/** The first page of a list, one with its number, or one that goes on from a place the forge gave. */
export type PageAsked = number | 'next';

type Pages = NonNullable<ListReadInfo['pages']>;
const NO_PAGES: Pages = { number: 0, keys: [], items: [], readable: true };

function follows(last: Pages, { total }: PageRead, asked: PageAsked): boolean {
  if (asked === 1) return true;
  if (last.number === 0) return false;
  return total === undefined ? asked === last.number + 1 : last.total === total;
}

const goesOn = (before: ListReadInfo | undefined): ListReadInfo | undefined => (before?.pages ? before : undefined);

/**
 * A page put together with the ones before it; `undefined` when it does not follow them, and then it says nothing
 * of the whole. With a total, the pages are all when so many different things came; without one, when they
 * came in order and the last one was not full.
 */
function joinPages(before: ListReadInfo | undefined, { page }: ListRead<unknown>, ids: string[], asked: PageAsked, at: string): { info: ListReadInfo; items: string[] } | undefined {
  const start = { at, pages: NO_PAGES };
  const { at: since, pages: last = NO_PAGES } = asked === 1 ? start : goesOn(before) ?? start;
  if (!follows(last, page, asked)) return undefined;
  const { total } = page;
  const known = total === undefined ? {} : { total };
  const pages: Pages = {
    number: last.number + 1,
    keys: [...new Set([...last.keys, ...page.keys])],
    items: [...last.items, ...ids],
    readable: last.readable && page.readable,
    ...known,
  };
  const usable = total === undefined ? page.last : pages.keys.length === total;
  const info = { at: since, complete: usable && pages.readable, usable };
  return { info: usable ? info : { ...info, pages }, items: pages.items };
}

/** The draft of the token's owner in a page: it only shows to them. */
function pendingIn({ items }: ListRead<ReviewRead>): PendingReview | undefined {
  const found = [...items].reverse().find((r) => r.pending);
  return found && { id: found.id, ...(found.url ? { url: found.url } : {}), ...(found.author ? { author: found.author } : {}) };
}

/** The pending review, until the first page of another read. */
const pendingBefore = ({ reviewsRead }: ItemCode, asked: PageAsked): PendingReview | undefined => (asked === 1 ? undefined : reviewsRead?.pending);

/** The first pending review seen after the factory opened one is the factory's: the forge takes one per person. */
function withId(code: ItemCode, pending: PendingReview | undefined, at: string): ItemCode {
  const { openReview: open } = code;
  if (!pending || !open || open.id !== undefined || at <= open.openedAt) return code;
  return { ...code, openReview: { ...open, id: pending.id, ...(pending.author ? { author: pending.author } : {}) } };
}

/** The reviews read are not the item's `reviews`, which are what the factory published: only the pending one matters. */
export function applyReviews(code: ItemCode, read: ListRead<ReviewRead>, asked: PageAsked, at: string): ItemCode {
  const joined = joinPages(code.reviewsRead, read, [], asked, at);
  if (!joined) return code;
  const { info } = joined;
  const pending = pendingIn(read) ?? pendingBefore(code, asked);
  const urls = new Map(read.items.map((r) => [r.id, r.url]));
  const reviews = code.reviews.map((r) => (r.url === undefined && r.id !== undefined && urls.get(r.id) !== undefined ? { ...r, url: urls.get(r.id)! } : r));
  return withId({ ...code, reviews, reviewsRead: { ...info, ...(pending ? { pending } : {}) } }, pending, info.at);
}

/** The texts stay in the forge: the board keeps where each comment is. */
function threadOf(read: ThreadRead): ItemThread {
  const thread = { ...read };
  delete thread.body;
  return thread;
}

export function applyThreads(code: ItemCode, read: ListRead<ThreadRead>, asked: PageAsked, at: string): ItemCode {
  // A page of the comments adds to the ones known; the whole list also says which ones are gone.
  const seen = new Set(read.items.map((t) => t.comment));
  const threads = [...code.threads.filter((t) => !seen.has(t.comment)), ...read.items.map(threadOf)];
  const joined = joinPages(code.threadsRead, read, [...seen], asked, at);
  if (!joined) return { ...code, threads };
  const { items, info: threadsRead } = joined;
  return { ...code, threads: threadsRead.complete ? threads.filter((t) => items.includes(t.comment)) : threads, threadsRead };
}
