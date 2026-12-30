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

/**
 * The pending review the factory opened is no longer the one there: somebody sent it or threw it away. Another
 * one in its place says so, or its absence from the whole list; it may be on a page not read yet.
 */
export function isGone(code: ItemCode, open: OpenReview): boolean {
  const { reviewsRead } = code;
  if (!reviewsRead || reviewsRead.at <= open.openedAt) return false;
  return reviewsRead.pending ? open.id !== undefined && reviewsRead.pending.id !== open.id : reviewsRead.complete;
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
function missingRead(code: ItemCode, { step, key }: StepCall, since: string, open: OpenReview | undefined): string | undefined {
  if (!open) return step === 'open' && readSince(code, since) ? undefined : tBoard('board.review.readFirst');
  return readAfter(code, key, step, open);
}

/** What the steps after the first one need. */
function readAfter(code: ItemCode, key: string, step: StepCall['step'], open: OpenReview): string | undefined {
  const isRead = readSince(code, open.at);
  if (open.unsure?.key === key && !isRead) return tBoard('board.review.readUnsure');
  // The factory's review has to be seen there, which is more than not seeing that it is gone.
  const isSeen = isRead && code.reviewsRead?.pending !== undefined;
  return step === 'submit' && !isSeen ? tBoard('board.review.readBefore') : undefined;
}

const isOpen = (tw: TargetWrite): boolean => tw.status === 'to-push' || tw.status === 'pending';

/**
 * The first write that goes before this one of the tracker in its batch, and holds it: one of the forge, which is the
 * only one with `attrs`, and for the transition also a comment, since the status says that the texts of the batch are out.
 */
function heldBy(items: Pick<Item, 'writes'>[], write: ItemWrite, holds: (tw: TargetWrite) => boolean): ItemWrite | undefined {
  if (write.batch === undefined || write.attrs) return undefined;
  const batch = items.flatMap((i) => i.writes).filter((w) => w.batch === write.batch);
  const isText = (w: ItemWrite): boolean => write.op === 'transition_issue' && w.op === 'add_comment' && batch.some((other) => other.attrs);
  return batch.find((w) => (w.attrs || isText(w)) && w.batchIndex! < write.batchIndex! && Object.values(w.targets).some(holds));
}

/**
 * The write a later one of the same batch, in the tracker, comes after: it says what the first one did,
 * so it waits while that one has no call to make now, has steps to go, or failed. One with
 * its call ready does not hold it: the board lists the calls in order, and the hook uses `openBefore`.
 */
export function comesAfter(items: Pick<Item, 'writes'>[], write: ItemWrite): ItemWrite | undefined {
  const isReady = (tw: TargetWrite): boolean => tw.status === 'to-push' && tw.call !== undefined && !tw.hold;
  return heldBy(items, write, (tw) => isOpen(tw) && !isReady(tw));
}

/** The same at the moment of the call, for the hook: the first one has to have gone through, ready or not. */
export const openBefore = (items: Pick<Item, 'writes'>[], write: ItemWrite): ItemWrite | undefined => heldBy(items, write, isOpen);

export const afterText = ({ batchIndex, op }: ItemWrite): string => tBoard('board.review.comesAfter', { n: batchIndex! + 1, op });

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
