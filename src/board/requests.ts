import { tBoard } from '../i18n/board.js';
import type { Item, LineRequest } from './items.js';
import { APPROVE, checkHashes, Refused, setTarget } from './lines.js';
import { BoardBusyError, BoardReadOnlyError, type BoardStore } from './store.js';

/**
 * The requests: lines the person sent that wait for their message to be found in the conversation
 * (issue #33). Only `confirmRequests` turns one into what the line asks for, and only the hooks call it,
 * in their own process: the board's command line has no way to it.
 */

/** A line of a message: each one is a request of its own, and the same one is never kept twice. */
export type RequestKey = Pick<LineRequest, 'session' | 'message' | 'line'>;

export const sameRequest = (a: RequestKey, b: RequestKey): boolean => a.session === b.session && a.message === b.message && a.line === b.line;

export function addRequest(item: Item, request: LineRequest): Item {
  const requests = item.requests ?? [];
  return requests.some((r) => sameRequest(r, request)) ? item : { ...item, requests: [...requests, request] };
}

/** The requests of a session, in the order they were sent. */
export const requestsOf = (item: Item, session: string): LineRequest[] => (item.requests ?? []).filter((r) => r.session === session);

export function dropRequest(item: Item, request: RequestKey): Item {
  const { requests = [], ...rest } = item;
  const left = requests.filter((r) => !sameRequest(r, request));
  return left.length ? { ...rest, requests: left } : rest;
}

/** What each kind of line does to the item once confirmed; it checks the line again and throws `Refused`. */
const APPLY: Record<LineRequest['kind'], (item: Item, request: LineRequest) => Item> = {
  approve(item, { target, line, by, at, session, message }) {
    const [, id, lineTarget, hashes = ''] = APPROVE.exec(line) ?? [];
    if (id !== item.id || lineTarget !== target) throw new Refused(tBoard('board.cmd.badLine'));
    checkHashes(item, target, hashes, 'approve');
    return setTarget(item, target, (tw) => ({ ...tw, approval: { by, at, hashes: Object.values(tw.hashes), used: false, session, message } }));
  },
};

/** The item with what the line asks for and without the request. Throws `Refused` when the line no longer holds. */
export const confirmRequest = (item: Item, request: LineRequest): Item => dropRequest(APPLY[request.kind](item, request), request);

/** Whether the person's message has the line. The caller asks the provider; the reason comes ready to be shown. */
export type RequestAnswer = { confirmed: true } | { confirmed: false; reason: string };

/** `waiting`: the request stays, not confirmed yet. `dropped`: it was removed, because the line no longer holds. */
export type RequestOutcome = { item: string; request: LineRequest } & ({ result: 'confirmed' } | { result: 'waiting' | 'dropped'; reason: string });

type Asked = { request: LineRequest; answer: RequestAnswer };

/** One request on the item; no outcome when it is no longer there (another hook took it). */
function settle(item: Item, { request, answer }: Asked): { item: Item; outcome?: RequestOutcome } {
  const about = { item: item.id, request };
  if (!requestsOf(item, request.session).some((r) => sameRequest(r, request))) return { item };
  if (!answer.confirmed) return { item, outcome: { ...about, result: 'waiting', reason: answer.reason } };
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

async function confirmItem(store: BoardStore, item: Item, asked: Asked[]): Promise<RequestOutcome[]> {
  // With nothing confirmed, nothing changes: the lock is not taken.
  if (!asked.some(({ answer }) => answer.confirmed)) return settleAll(item, asked).outcomes;
  let outcomes: RequestOutcome[] = [];
  try {
    await store.updateItem<Item>(item.id, (current) => {
      const settled = settleAll(current ?? item, asked);
      outcomes = settled.outcomes;
      return settled.item;
    });
    return outcomes;
  } catch (e) {
    if (!(e instanceof BoardBusyError) && !(e instanceof BoardReadOnlyError)) throw e;
    return asked.map(({ request }) => ({ item: item.id, request, result: 'waiting', reason: e.message }));
  }
}

/**
 * Confirms the requests of a session, of one item or of every item. `ask` reads the conversation, so it
 * runs before the lock; the line is checked again on the item read under it. Another session's requests
 * are left alone.
 */
export async function confirmRequests(store: BoardStore, of: { session: string; item?: string }, ask: (request: LineRequest) => RequestAnswer): Promise<RequestOutcome[]> {
  const items = of.item === undefined ? await store.listItems<Item>() : [await store.readItem<Item>(of.item)];
  const outcomes: RequestOutcome[] = [];
  for (const item of items) {
    const asked = item ? requestsOf(item, of.session).map((request) => ({ request, answer: ask(request) })) : [];
    if (item && asked.length) outcomes.push(...(await confirmItem(store, item, asked)));
  }
  return outcomes;
}
