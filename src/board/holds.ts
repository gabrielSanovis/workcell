import { tBoard } from '../i18n/board.js';
import type { BasedOn, HoldCode, ItemCode, ItemPullRequest, OpenReview } from './code.js';
import { bodyHash, mapOpen, remotePast } from './forge.js';
import type { Item, ItemWrite, TargetWrite } from './items.js';
import { isGone, openReviewOf, placedComments } from './review-turn.js';

/**
 * Whether an open write of a forge may go out now (spec 009, contracts/board.md and contracts/review.md),
 * from what the board has read and nothing else.
 */

export interface Hold {
  code: HoldCode;
  reason: string;
}

const hold = (code: HoldCode, key: Parameters<typeof tBoard>[0], params: Record<string, string> = {}): Hold => ({ code, reason: `${code}: ${tBoard(key, params)}` });

const COMMIT_OPS = ['open_pull_request', 'update_pull_request', 'submit_review', 'pull_request_comment', 'merge'];

/** What changed since the write was built, as the end of the message's key. */
function changed(code: ItemCode, write: ItemWrite, tw: TargetWrite): 'alreadyOpen' | 'state' | 'body' | 'head' | undefined {
  const { pullRequest: pr } = code;
  if (write.op === 'open_pull_request') return pr?.state === 'open' ? 'alreadyOpen' : undefined;
  return pr && tw.basedOn && differs(pr, tw.basedOn, write);
}

function differs(pr: ItemPullRequest, basedOn: BasedOn, write: ItemWrite): 'state' | 'body' | 'head' | undefined {
  if (pr.number !== basedOn.number || pr.state !== basedOn.state) return 'state';
  if (!COMMIT_OPS.includes(write.op)) return undefined;
  // A comment is about the commit: a new text of the pull request does not change it.
  if (write.op !== 'pull_request_comment' && bodyHash(pr.body) !== basedOn.body) return 'body';
  return pr.headSha === basedOn.headSha || pr.headSha === write.attrs?.commit ? undefined : 'head';
}

function staleHold(code: ItemCode, write: ItemWrite, tw: TargetWrite): Hold | undefined {
  const commit = write.attrs?.commit;
  const what = commit !== undefined && remotePast(code, commit) ? 'remote' : changed(code, write, tw);
  if (what === undefined) return undefined;
  const found = hold('stale-pull-request', `board.hold.stale.${what}`);
  return openReviewOf(code, tw) ? { ...found, reason: `${found.reason}. ${tBoard('board.hold.discard')}` } : found;
}

/** A comment of the token's owner that is not of the write: it entered the factory's pending review. */
function hasForeignComment(code: ItemCode, open: OpenReview, write: ItemWrite): boolean {
  const { threadsRead } = code;
  // With only a part of the comments, before or now, there is no telling which ones are new.
  if (!threadsRead?.complete || !open.before || threadsRead.at <= open.openedAt) return false;
  return placedComments(code, open, write).others.length > 0;
}

function reviewHold(code: ItemCode, write: ItemWrite, tw: TargetWrite): Hold | undefined {
  // The board could not tell an answer sent now from a comment of the person in the factory's review.
  if (write.op === 'reply_review_comment') return code.openReview && !isGone(code, code.openReview) ? hold('review-in-progress', 'board.hold.reviewInProgress') : undefined;
  if (write.op !== 'submit_review') return undefined;
  const open = openReviewOf(code, tw);
  if (!open) return draftHold(code);
  if (isGone(code, open)) return hold('pending-review-changed', 'board.hold.reviewGone');
  return hasForeignComment(code, open, write) ? hold('pending-review-changed', 'board.hold.reviewChanged') : undefined;
}

/** The token's owner has a pending review: theirs, or one of the factory that stopped halfway. */
function draftHold({ reviewsRead, openReview, pullRequest }: ItemCode): Hold | undefined {
  const pending = reviewsRead?.pending;
  if (!pending) return undefined;
  const own = openReview?.id === pending.id;
  return hold('pending-review-exists', own ? 'board.hold.ownReview' : 'board.hold.reviewExists', { url: pending.url ?? pullRequest?.url ?? '' });
}

/** Why the write may not go out, if there is a reason. A failed push stays until one goes through. */
function holdOf(code: ItemCode, write: ItemWrite, tw: TargetWrite): Hold | undefined {
  const found = staleHold(code, write, tw) ?? reviewHold(code, write, tw);
  return found ?? (tw.hold === 'push-failed' ? { code: 'push-failed', reason: tw.reason ?? '' } : undefined);
}

/** The write is no longer held, and is to be pushed again. */
export function release(tw: TargetWrite): TargetWrite {
  const rest = { ...tw, status: 'to-push' as const };
  delete rest.hold;
  delete rest.reason;
  return rest;
}

/** The open writes of the item in the forge, each one held or let go by what the board knows now. */
export function withHolds(item: Item, name: string): Item {
  const { code } = item;
  if (!code) return item;
  return mapOpen(item, name, (tw, write) => {
    if (!tw.call && !tw.steps) return tw;
    const found = holdOf(code, write, tw);
    if (found) return { ...tw, status: 'pending', hold: found.code, reason: found.reason };
    return tw.hold ? release(tw) : tw;
  });
}
