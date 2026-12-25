import { tBoard } from '../i18n/board.js';
import type { ItemCode, ItemThread, OpenReview, StepCall } from './code.js';
import type { Item, ItemWrite, TargetWrite } from './items.js';

/**
 * Where the publication of a review by steps is, and what to call now (spec 009, contracts/review.md), from
 * what the board has read and nothing else. `holds.ts` says when a write may not go out at all.
 */

/** The publication of this write that is on the way. */
export function openReviewOf(code: ItemCode, tw: TargetWrite): OpenReview | undefined {
  return tw.id !== undefined && code.openReview?.write === tw.id ? code.openReview : undefined;
}

/** The comment each finding published so far has, by path and line; one comment serves one finding. */
export function placedComments(code: ItemCode, open: OpenReview, write: ItemWrite): { found: Map<string, ItemThread>; others: ItemThread[] } {
  const before = new Set(open.before);
  const others = code.threads.filter((t) => !before.has(t.comment) && (open.author === undefined || t.author === undefined || t.author === open.author));
  const found = new Map<string, ItemThread>();
  for (const f of write.findings ?? []) {
    if (!f.placed || !open.done.includes(`comment:${f.id}`)) continue;
    const at = others.findIndex((t) => t.path === f.path && t.line === f.line);
    if (at !== -1) found.set(f.id, others.splice(at, 1)[0]!);
  }
  return { found, others };
}

/** The pending review the factory opened is no longer the one there: somebody sent it or threw it away. */
export function isGone(code: ItemCode, open: OpenReview): boolean {
  const { reviewsRead } = code;
  if (!reviewsRead?.usable || reviewsRead.at <= open.openedAt) return false;
  return !reviewsRead.pending || (open.id !== undefined && reviewsRead.pending.id !== open.id);
}

export interface ReviewTurn {
  /** The step to call now. */
  next?: StepCall;
  /** Why none may be called yet, and what to do. */
  waits?: string;
  /** The steps not done, in order, with \`next\` first. */
  left: StepCall[];
}

/** The reads a step needs, both later than an instant. */
function readSince(code: ItemCode, at: string): boolean {
  return [code.reviewsRead, code.threadsRead].every((read) => read?.usable && read.at > at);
}

/**
 * The turn of a review published by steps: each step once, in order. The first one needs to know that the
 * token's owner has no review of their own there, and the last one that nobody entered the factory's.
 */
export function reviewTurn(code: ItemCode | undefined, write: ItemWrite, tw: TargetWrite): ReviewTurn {
  const open = code && openReviewOf(code, tw);
  const left = (tw.steps ?? []).filter((s) => !open?.done.includes(s.key));
  if (tw.hold) return { waits: tw.reason ?? tw.hold, left };
  const [next] = left;
  if (!next || !code) return { left };
  const since = [write.at, tw.retryAt, code.repliedAt].reduce<string>((last, at) => (at !== undefined && at > last ? at : last), '');
  const waits = missingRead(code, next, since, open);
  return waits === undefined ? { next, left } : { waits, left };
}

/** `since`: the batch was recorded, a try failed, or an answer of the factory went out, whichever came last. */
function missingRead(code: ItemCode, { step }: StepCall, since: string, open: OpenReview | undefined): string | undefined {
  if (step === 'open' && !readSince(code, since)) return tBoard('board.review.readFirst');
  return step === 'submit' && !(open && readSince(code, open.at)) ? tBoard('board.review.readBefore') : undefined;
}

export interface WriteTurn {
  /** The call to make now. */
  call?: { tool: string; args: Record<string, unknown>; note?: string };
  waits?: string;
}

/** What to do now with an open write of the forge: a call, or the reason to wait. */
export function writeTurn({ code }: Pick<Item, 'code'>, write: ItemWrite, tw: TargetWrite): WriteTurn {
  if (tw.hold || !tw.steps) return tw.hold || !tw.call ? { waits: tw.reason ?? '' } : { call: tw.call };
  const { next, waits, left } = reviewTurn(code, write, tw);
  if (!next) return { waits: waits ?? '' };
  return { call: { tool: next.tool, args: next.args, note: tBoard('board.review.steps', { count: left.length }) } };
}
