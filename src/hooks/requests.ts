import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { confirmRequests as confirmOnBoard } from '../board/hook-commands.js';
import type { LineRequest } from '../board/items.js';
import type { RequestOutcome, RequestScope } from '../board/requests.js';
import type { PersonMessageReason } from '../provider/adapter.js';
import { getHooksProvider } from '../provider/hooks-registry.js';
import { boardPath, type HookIO, type Loose, message, s } from './common.js';

/** Why the provider did not find the person's message, for the person. */
const REASONS: Record<PersonMessageReason, string> = {
  'path-refused': 'hooks.message.pathRefused',
  missing: 'hooks.message.missing',
  unreadable: 'hooks.message.unreadable',
  'not-found': 'hooks.message.notFound',
  'not-person': 'hooks.message.notPerson',
  'other-session': 'hooks.message.otherSession',
  'unknown-format': 'hooks.message.unknownFormat',
  'line-missing': 'hooks.message.lineMissing',
};

/**
 * The reasons when the message of an approval already confirmed is looked for again: it did have the line once,
 * so having sent it while Claude was working does not explain it.
 */
const REASONS_AGAIN: Record<PersonMessageReason, string> = {
  ...REASONS,
  'not-person': 'hooks.message.approvedNotPerson',
  'line-missing': 'hooks.message.approvedLineMissing',
};

/** The ones that read differently when the conversation is not this hook's. */
const REASONS_ELSEWHERE: Record<PersonMessageReason, string> = {
  ...REASONS_AGAIN,
  'path-refused': 'hooks.message.elsewherePathRefused',
  missing: 'hooks.message.elsewhereMissing',
  'not-found': 'hooks.message.elsewhereNotFound',
};

/**
 * Why the conversation of the session does not have the person's message with the line; '' when it has.
 * The file of this hook's session comes in the input; the one of another session, the provider finds.
 */
export function messageRefusal(io: HookIO, manifest: Loose, payload: Loose, of: { session: string; message: string; line: string }): string {
  const here = of.session === s(payload?.session_id);
  const answer = getHooksProvider().personMessage({ ...of, ...(here ? { transcript: s(payload?.transcript_path) } : {}), env: io.env });
  if (answer.confirmed) return '';
  if (here) return message(manifest, REASONS_AGAIN[answer.reason]);
  return message(manifest, 'hooks.message.elsewhere', { why: message(manifest, REASONS_ELSEWHERE[answer.reason]) });
}

export interface Confirmation {
  outcomes: RequestOutcome[];
  /** Why the board could not be used at all. */
  error?: string;
}

/** Confirms the requests of this hook's session against the conversation. The reasons come in the factory's language. */
export async function confirmRequests(io: HookIO, project: string, manifest: Loose, payload: Loose, of: Omit<RequestScope, 'session'>): Promise<Confirmation> {
  const session = s(payload?.session_id);
  const transcript = s(payload?.transcript_path);
  const { personMessage } = getHooksProvider();
  return confirmOnBoard({ ...of, session }, project, io.env, (request) => {
    const answer = personMessage({ transcript, session, message: request.message, line: request.line, env: io.env });
    return answer.confirmed ? answer : { confirmed: false, reason: message(manifest, REASONS[answer.reason]) };
  });
}

/** The file of an item; another name in the folder is not one (store.ts). */
const ITEM_FILE = /^([A-Za-z0-9][A-Za-z0-9._-]*)\.json$/;

/** Whether the file of an item seems to have a request of the session; one that cannot be read now is seen next time. */
function mayHaveRequest(path: string, session: string): boolean {
  try {
    const text = readFileSync(path);
    return text.includes('"requests"') && text.includes(JSON.stringify(session));
  } catch {
    return false;
  }
}

/**
 * The items that may have a request of the session, by the text of the files: this runs on every message
 * and at the end of every turn, and almost always there is none. The board is not opened (nor created).
 */
function itemsToSettle(manifest: Loose, env: NodeJS.ProcessEnv, session: string): string[] {
  if (session === '') return [];
  const dir = join(boardPath(manifest, env), 'items');
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const id = ITEM_FILE.exec(name)?.[1];
    return id !== undefined && mayHaveRequest(join(dir, name), session) ? [id] : [];
  });
}

/** What did not happen because the lines of each kind did not count, and how to go on. */
const DROPPED: Record<LineRequest['kind'], string> = { approve: 'hooks.board.dropped', synced: 'hooks.board.droppedSync' };

/** What to tell the person about the requests that were dropped, by kind; '' when there is none. */
export function droppedNotice(manifest: Loose, outcomes: RequestOutcome[]): string {
  const texts = Object.entries(DROPPED).flatMap(([kind, head]) => {
    const lines = outcomes.flatMap((o) => (o.result === 'dropped' && o.request.kind === kind ? [message(manifest, 'hooks.board.droppedRequest', { item: o.item, target: o.request.target, why: o.reason })] : []));
    return lines.length ? [message(manifest, head), ...lines] : [];
  });
  return texts.join('\n');
}

/** When the requests are settled outside a write: at the end of the turn, or on the submit of the message `sending`. */
export type SettleMoment = { hook: 'stop' } | { hook: 'pre-tool-use'; sending: string };

/**
 * Confirms this session's requests in every item, and returns what to tell the person about the ones that
 * were dropped; '' when none was. It never throws: a board problem goes to the log, and the requests stay.
 */
export async function settleRequests(io: HookIO, project: string, manifest: Loose, payload: Loose, { hook, ...of }: SettleMoment): Promise<string> {
  const log = (why: string) => io.err(`${message(manifest, 'hooks.log', { hook, message: why })}\n`);
  const settled: RequestOutcome[] = [];
  try {
    for (const item of itemsToSettle(manifest, io.env, s(payload?.session_id))) {
      const { outcomes, error } = await confirmRequests(io, project, manifest, payload, { ...of, item });
      if (error !== undefined) log(error);
      settled.push(...outcomes);
    }
  } catch (e) {
    log((e as Error).message);
  }
  return droppedNotice(manifest, settled);
}
