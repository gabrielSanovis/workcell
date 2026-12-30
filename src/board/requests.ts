import { tBoard } from '../i18n/board.js';
import { citesWrite, type HandledLine, type Item, type LineRequest } from './items.js';
import { APPROVE, checkHashes, closeByHand, openWrites, Refused, setTarget, SYNCED } from './lines.js';
import { BoardBusyError, BoardReadOnlyError, type BoardStore } from './store.js';

/**
 * The requests: lines the person sent that wait for their message to be found in the conversation
 * (issue #33). Only `confirmRequests` turns one into what the line asks for, and only the hooks call it,
 * in their own process: the board's command line has no way to it.
 */

/** A line of a message: each one is a request of its own, and the same one is never kept twice. */
export type RequestKey = Pick<LineRequest, 'session' | 'message' | 'line'>;

export const sameRequest = (a: RequestKey, b: RequestKey): boolean => a.session === b.session && a.message === b.message && a.line === b.line;

/** The same thing asked by the same message, however the line is written. */
export const sameHandled = (a: HandledLine, b: HandledLine): boolean => a.kind === b.kind && a.target === b.target && a.message === b.message;

/** Whether a line that says an open write of the target was synced by hand waits, from whatever session. */
export const syncWaits = (item: Item, target: string): boolean =>
  (item.requests ?? []).some((r) => r.kind === 'synced' && r.target === target && openWrites(item, target).some(({ tw }) => citesWrite(r.line, tw)));

export const isHandled = (item: Item, line: HandledLine): boolean => (item.handledLines ?? []).some((h) => sameHandled(h, line));

function markHandled(item: Item, { kind, target, message }: HandledLine): Item {
  const line: HandledLine = { kind, target, message };
  return isHandled(item, line) ? item : { ...item, handledLines: [...(item.handledLines ?? []), line] };
}

/** The item with the request, whose line is handled from now on. */
export function addRequest(item: Item, request: LineRequest): Item {
  const requests = item.requests ?? [];
  return requests.some((r) => sameRequest(r, request)) ? item : markHandled({ ...item, requests: [...requests, request] }, request);
}

/** The requests of a session, in the order they were sent. */
export const requestsOf = (item: Item, session: string): LineRequest[] => (item.requests ?? []).filter((r) => r.session === session);

export function dropRequest(item: Item, request: RequestKey): Item {
  const { requests = [], ...rest } = item;
  const left = requests.filter((r) => !sameRequest(r, request));
  const base: Item = left.length ? { ...rest, requests: left } : rest;
  return requests.filter((r) => sameRequest(r, request)).reduce((next, r) => markHandled(next, r), base);
}

/**
 * The item without the approval and without the approval requests of the target, from every session; their
 * lines stay handled. No item when there is nothing to withdraw. A line that says the write was synced by
 * hand is not an approval, and stays.
 */
export function withdraw(item: Item, target: string): Item | undefined {
  const requests = (item.requests ?? []).filter((r) => r.kind === 'approve' && r.target === target);
  const approvals = openWrites(item, target).flatMap(({ tw }) => (tw.approval ? [tw.approval] : []));
  if (requests.length + approvals.length === 0) return undefined;
  const cleared = setTarget(item, target, (tw) => {
    const rest = { ...tw };
    delete rest.approval;
    return rest;
  });
  const marked = approvals.reduce((next, { message }) => (message ? markHandled(next, { kind: 'approve', target, message }) : next), cleared);
  return requests.reduce((next, request) => dropRequest(next, request), marked);
}

/** What each kind of line does to the item once confirmed; it checks the line again and throws `Refused`. */
const APPLY: Record<LineRequest['kind'], (item: Item, request: LineRequest) => Item> = {
  approve(item, { target, line, by, at, session, message }) {
    const [, id, lineTarget, hashes = ''] = APPROVE.exec(line) ?? [];
    if (id !== item.id || lineTarget !== target) throw new Refused(tBoard('board.cmd.badLine'));
    checkHashes(item, target, hashes, 'approve');
    return setTarget(item, target, (tw) => ({ ...tw, approval: { by, at, hashes: Object.values(tw.hashes), used: false, session, message, line } }));
  },
  // The key's format was checked on the submit, and the line is the same one.
  synced(item, { target, line, at }) {
    const [, id, lineTarget, key = '', hashes = ''] = SYNCED.exec(line) ?? [];
    if (id !== item.id || lineTarget !== target) throw new Refused(tBoard('board.cmd.badLine'));
    checkHashes(item, target, hashes, 'inform');
    return closeByHand(item, target, key, at);
  },
};

/**
 * The item with what the line asks for and without the request. Throws `Refused` when the line no longer
 * holds. The requests run in the order of the lines: after a line that closed the write, an approval of it
 * has nothing left to approve.
 */
export function confirmRequest(item: Item, request: LineRequest): Item {
  if (openWrites(item, request.target).length === 0) throw new Refused(tBoard('board.cmd.closedMeanwhile', { id: item.id, target: request.target }));
  return dropRequest(APPLY[request.kind](item, request), request);
}

/** Whether the person's message has the line. The caller asks the provider; the reason comes ready to be shown. */
export type RequestAnswer = { confirmed: true } | { confirmed: false; reason: string };

/**
 * `waiting`: the request stays, not confirmed yet. `dropped`: it was removed, because the line no longer
 * holds or because the next message came before it was confirmed.
 */
export type RequestOutcome = { item: string; request: LineRequest } & ({ result: 'confirmed' } | { result: 'waiting' | 'dropped'; reason: string });

/** The requests to confirm: a session's, of one item or of every item. */
export interface RequestScope {
  session: string;
  item?: string;
  /**
   * The message being sent now, on the submit hook: the requests of the earlier ones are confirmed or
   * dropped, and its own, which the conversation cannot have yet, are left alone. Empty when the provider
   * does not say which message it is.
   */
  sending?: string;
}

/** `last`: not confirmed now, the request is dropped. */
type Asked = { request: LineRequest; answer: RequestAnswer; last: boolean };

/** One request on the item; no outcome when it is no longer there (another hook took it). */
function settle(item: Item, { request, answer, last }: Asked): { item: Item; outcome?: RequestOutcome } {
  const about = { item: item.id, request };
  if (!requestsOf(item, request.session).some((r) => sameRequest(r, request))) return { item };
  if (!answer.confirmed) return { item: last ? dropRequest(item, request) : item, outcome: { ...about, result: last ? 'dropped' : 'waiting', reason: answer.reason } };
  try {
    return { item: confirmRequest(item, request), outcome: { ...about, result: 'confirmed' } };
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    return { item: dropRequest(item, request), outcome: { ...about, result: 'dropped', reason: e.message } };
  }
}

function settleAll(item: Item, asked: Asked[]): { item: Item; outcomes: RequestOutcome[] } {
  const outcomes: RequestOutcome[] = [];
  let next = item;
  for (const one of asked) {
    const settled = settle(next, one);
    next = settled.item;
    if (settled.outcome) outcomes.push(settled.outcome);
  }
  return { item: next, outcomes };
}

/** The keys the confirmed lines gave, for the board's map of keys. */
function givenKeys(item: Item, outcomes: RequestOutcome[]): Record<string, string> {
  const synced = outcomes.filter((o) => o.result === 'confirmed' && o.request.kind === 'synced');
  return Object.fromEntries(synced.map(({ request: { target } }) => [`${target}:${item.keys[target]}`, item.id]));
}

/**
 * The keys go to the map before the item is saved, under the item's lock. If the process dies in between, or
 * the map is busy, the request is still on the item, and the next hook confirms it again from the start.
 */
async function confirmItem(store: BoardStore, item: Item, asked: Asked[], after: (item: Item) => Item): Promise<RequestOutcome[]> {
  // With nothing confirmed or dropped, nothing changes: the lock is not taken.
  if (!asked.some(({ answer, last }) => answer.confirmed || last)) return settleAll(item, asked).outcomes;
  let outcomes: RequestOutcome[] = [];
  try {
    await store.updateItem<Item>(item.id, async (current) => {
      const settled = settleAll(current ?? item, asked);
      outcomes = settled.outcomes;
      const keys = givenKeys(settled.item, outcomes);
      if (Object.keys(keys).length) await store.addKeys(keys);
      return after(settled.item);
    });
    return outcomes;
  } catch (e) {
    if (!(e instanceof BoardBusyError) && !(e instanceof BoardReadOnlyError)) throw e;
    // The board did not take the change, so nothing was dropped either: the next hook tries again.
    return asked.map(({ request }) => ({ item: item.id, request, result: 'waiting', reason: e.message }));
  }
}

/**
 * Confirms the requests of the scope. `ask` reads the conversation, so it runs before the lock; the line
 * is checked again on the item read under it. Another session's requests are left alone. `after` is what else
 * changes in an item whose writes the lines closed.
 */
export async function confirmRequests(store: BoardStore, of: RequestScope, ask: (request: LineRequest) => RequestAnswer, after: (item: Item) => Item = (item) => item): Promise<RequestOutcome[]> {
  const items = of.item === undefined ? await store.listItems<Item>() : [await store.readItem<Item>(of.item)];
  const outcomes: RequestOutcome[] = [];
  for (const item of items) {
    const requests = item ? requestsOf(item, of.session).filter((r) => r.message !== of.sending) : [];
    const asked = requests.map((request) => ({ request, answer: ask(request), last: of.sending !== undefined }));
    if (item && asked.length) outcomes.push(...(await confirmItem(store, item, asked, after)));
  }
  return outcomes;
}
