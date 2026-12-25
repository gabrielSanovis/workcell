import { tBoardBoth } from '../i18n/board-both.js';
import { citesWrite, isConfirmed, type Item, type LineRequest, type TargetWrite } from './items.js';

/** What the board shows about the lines the person sent for a write (issue #139): approved, or still waiting. */

/** A line received and not confirmed yet; its session and message stay in the item. */
export interface WaitingLine {
  kind: LineRequest['kind'];
  /** When it was sent. */
  at: string;
}

export interface ApprovalState {
  /** Whether an unused and confirmed approval lets the write through; absent when nothing was sent. */
  approved?: boolean;
  /** At most one line of each kind, the newest. */
  waiting?: WaitingLine[];
  /** The unused approval does not say which message gave it, so it does not count. */
  noMessageRecord?: true;
  /** There is an approval, or a request for one, to withdraw. */
  withdrawable?: true;
}

export function newestByKind(lines: WaitingLine[]): WaitingLine[] {
  const newest = new Map<string, WaitingLine>();
  for (const { kind, at } of lines) if (at >= (newest.get(kind)?.at ?? '')) newest.set(kind, { kind, at });
  return [...newest.values()];
}

const isApprove = ({ kind }: { kind: LineRequest['kind'] }): boolean => kind === 'approve';

/** The requests about this write: a line left over from an earlier write of the item does not wait for it. */
const requestsFor = (item: Item, target: string, tw: TargetWrite): LineRequest[] => (item.requests ?? []).filter((r) => r.target === target && citesWrite(r.line, tw));

/** The unused approval of the write: valid, or `old` when it does not say which message gave it. */
function unusedApproval({ approval }: TargetWrite): 'valid' | 'old' | undefined {
  if (!approval || approval.used) return undefined;
  return isConfirmed(approval) ? 'valid' : 'old';
}

/**
 * The state of an open write. A valid approval hides a request to approve, such as one left by another
 * conversation: the write already has what it asks for. A manual sync still to confirm is always shown,
 * and the write is not approved meanwhile: the person said it is already in the target.
 */
export function approvalState(item: Item, target: string, tw: TargetWrite): ApprovalState {
  const approval = unusedApproval(tw);
  const sent = newestByKind(requestsFor(item, target, tw));
  if (!approval && sent.length === 0) return {};
  const toApprove = sent.some(isApprove);
  const waiting = approval === 'valid' ? sent.filter((line) => !isApprove(line)) : sent;
  const state: ApprovalState = { approved: approval === 'valid' && waiting.length === 0 };
  if (waiting.length > 0) state.waiting = waiting;
  // With a new line on the way, the old approval no longer matters.
  if (approval === 'old' && !toApprove) state.noMessageRecord = true;
  if (approval || toApprove) state.withdrawable = true;
  return state;
}

export const waitingLabel = (line: WaitingLine): string => tBoardBoth(isApprove(line) ? 'boardUi.waitingApprove' : 'boardUi.waitingSynced');

/** When the line was sent and what it still depends on; `at` as the reader should see it. */
export const waitingNote = (line: WaitingLine, at: string): string => tBoardBoth(isApprove(line) ? 'boardUi.waitingApproveNote' : 'boardUi.waitingSyncedNote', { at });
