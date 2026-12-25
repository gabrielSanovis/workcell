import { checksState, type ChecksRead, type ListRead, type PullRequestRead, type ReviewRead, type ThreadRead } from '../tracker/declarative/forge-reads.js';
import type { ByStation, ItemChecks, ItemCode, ItemPullRequest, ListReadInfo, StoredChecks } from './code.js';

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
  const { number, url, state, draft, headSha, title, body, updated } = read;
  const pullRequest: ItemPullRequest = { number, url, state, draft, headSha, title, body, ...(updated === undefined ? {} : { updated }), readAt: at };
  return withChecks({ ...setRemote(kept, headSha, at), pullRequest }, confirmChecks(kept.checksRead, headSha), roles);
}

/** Without a head to say which commit they may be of, the checks are of nothing: the pull request comes first. */
export function applyChecks(code: ItemCode, role: 'checks' | 'statuses', read: ChecksRead, roles: readonly ('checks' | 'statuses')[], at: string): ItemCode {
  const head = code.pullRequest?.headSha;
  if (head === undefined) return code;
  return withChecks(code, { ...code.checksRead, [role]: { ...read, at, head } }, roles);
}

/** The reviews read are not the item's `reviews`, which are what the factory published: only the pending one matters. */
export function applyReviews(code: ItemCode, read: ListRead<ReviewRead>, usable: boolean, at: string): ItemCode {
  const found = [...read.items].reverse().find((r) => r.pending);
  const pending = found && { id: found.id, ...(found.url ? { url: found.url } : {}), ...(found.author ? { author: found.author } : {}) };
  const { openReview } = code;
  const urls = new Map(read.items.map((r) => [r.id, r.url]));
  const reviews = code.reviews.map((r) => (r.url === undefined && r.id !== undefined && urls.get(r.id) !== undefined ? { ...r, url: urls.get(r.id)! } : r));
  // The first pending review seen after the factory opened one is the factory's: the forge takes one per person.
  const mine = pending && openReview && openReview.id === undefined && at > openReview.openedAt;
  return {
    ...code,
    reviews,
    reviewsRead: { at, complete: read.complete, usable, ...(pending ? { pending } : {}) },
    ...(mine ? { openReview: { ...openReview, id: pending.id, ...(pending.author ? { author: pending.author } : {}) } } : {}),
  };
}

export function applyThreads(code: ItemCode, read: ListRead<ThreadRead>, usable: boolean, at: string): ItemCode {
  const threadsRead: ListReadInfo = { at, complete: read.complete, usable };
  // A page of the comments adds to the ones known; the whole list also says which ones are gone.
  const seen = new Set(read.items.map((t) => t.comment));
  const threads = read.complete ? read.items : [...code.threads.filter((t) => !seen.has(t.comment)), ...read.items];
  return { ...code, threads, threadsRead };
}
