import { closeSync, fstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { PersonMessageAnswer, PersonMessageQuery, PersonMessageReason } from './adapter.js';

/**
 * Whether a message of a Claude Code session was written by the person, read from the session's
 * transcript (JSONL, `<config>/projects/<project>/<session>.jsonl`). The format is internal to Claude
 * Code (measured on 2.1.355) and may change: only the shape known here confirms, and anything else
 * answers "no" with the reason.
 *
 * It goes into the hooks bundle and runs before a tool: nothing but Node's own modules here.
 */

const WINDOWS = process.platform === 'win32';
const CHUNK = 64 * 1024;
const NEWLINE = 0x0a;

type Entry = Record<string, unknown>;

/** A question about a file that is already known. */
type FileQuery = PersonMessageQuery & { transcript: string };

const isRecord = (value: unknown): value is Entry => typeof value === 'object' && value !== null && !Array.isArray(value);

const no = (reason: PersonMessageReason): PersonMessageAnswer => ({ confirmed: false, reason });

export const userHome = (env: NodeJS.ProcessEnv): string => (WINDOWS ? env.USERPROFILE : env.HOME) || homedir();

/** Claude Code's conversations folder; `CLAUDE_CONFIG_DIR` replaces `~/.claude` (https://code.claude.com/docs/en/env-vars.md). */
const conversationsDir = (env: NodeJS.ProcessEnv): string => resolve(env.CLAUDE_CONFIG_DIR || join(userHome(env), '.claude'), 'projects');

const samePath = (a: string, b: string): boolean => (WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The real path, or `undefined` when there is nothing there. */
function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return undefined;
    throw e;
  }
}

/**
 * The transcript's real path, once it is this session's: exactly `<conversations>/<project>/<session>.jsonl`,
 * with the links followed. A deeper file (`<session>/subagents/...`) is not the main conversation.
 */
function locate({ transcript, session, env }: FileQuery): { path: string } | { reason: PersonMessageReason } {
  if (!/^[\w-]+$/.test(session) || !transcript || transcript.includes('\0')) return { reason: 'path-refused' };
  const root = conversationsDir(env);
  const isTheSessions = (path: string, conversations: string): boolean =>
    samePath(basename(path), `${session}.jsonl`) && samePath(dirname(dirname(path)), conversations);
  const path = realPath(transcript);
  if (path !== undefined) return isTheSessions(path, realPath(root) ?? root) ? { path } : { reason: 'path-refused' };
  return { reason: isTheSessions(resolve(transcript), root) ? 'missing' : 'path-refused' };
}

/** `length` bytes from `position`; a file cut while being read is an error, which becomes `unreadable`. */
function readAt(fd: number, position: number, length: number): Buffer {
  const buffer = Buffer.alloc(length);
  for (let done = 0; done < length; ) {
    const read = readSync(fd, buffer, done, length - done, position + done);
    if (read === 0) throw new RangeError();
    done += read;
  }
  return buffer;
}

/**
 * The lines from the last to the first, reading only what is asked for. They are cut at the newline
 * byte and decoded whole, so a character split between two chunks is not damaged.
 */
function* linesFromEnd(fd: number): Generator<string> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  /** The pieces, last to first, of the line whose start was not read yet. */
  let pending: Buffer[] = [];
  let position = fstatSync(fd).size;
  while (position > 0) {
    const length = Math.min(CHUNK, position);
    position -= length;
    let chunk = readAt(fd, position, length);
    for (let cut = chunk.lastIndexOf(NEWLINE); cut !== -1; cut = chunk.lastIndexOf(NEWLINE)) {
      pending.push(chunk.subarray(cut + 1));
      yield decoder.decode(Buffer.concat(pending.reverse()));
      pending = [];
      chunk = chunk.subarray(0, cut);
    }
    pending.push(chunk);
  }
  yield decoder.decode(Buffer.concat(pending.reverse()));
}

/** Fields of the user entries that Claude Code, a tool, a skill or a button of the app wrote. */
const NOT_WRITTEN_BY_THE_PERSON = [
  'isMeta',
  'isSidechain',
  'isCompactSummary',
  'isVisibleInTranscriptOnly',
  'toolUseResult',
  'sourceToolAssistantUUID',
  'sourceToolUseID',
  'permissionDecision',
  'invokedSkill',
  'turnCompanion',
  'rowSource',
  'interruptedByCancel',
  'agentId',
  'hostSaysNotTyped',
  'mayNotBeTyped',
  'textNotTyped',
];

const isSet = (value: unknown): boolean => value !== undefined && value !== null && value !== false;

/**
 * The entry must say that its origin is human: the desktop app and the interactive terminal always say it
 * for the person (both measured), so its absence is not the person's. A session without an interface (`claude -p`, the SDK) never
 * counts: the model can start one with the line, and nothing in the entry tells it from the person.
 */
function humanOrigin(entry: Entry): boolean {
  if (typeof entry.entrypoint === 'string' && entry.entrypoint.startsWith('sdk')) return false;
  if (isSet(entry.turnOrigin) && entry.turnOrigin !== 'human') return false;
  if (entry.promptSource === 'system') return false;
  return isRecord(entry.origin) && entry.origin.kind === 'human';
}

const byThePerson = (entry: Entry): boolean =>
  entry.type === 'user' && !NOT_WRITTEN_BY_THE_PERSON.some((field) => isSet(entry[field])) && humanOrigin(entry);

/** The text of a block the person sends (an image has none); `undefined` when it is of another kind. */
function blockText(block: unknown): string | undefined {
  if (!isRecord(block)) return undefined;
  if (block.type === 'image' || block.type === 'document') return '';
  return block.type === 'text' && typeof block.text === 'string' ? block.text : undefined;
}

/** The texts of the message, one per block; `undefined` when the shape is not the known one. */
function textsOf({ message, isSidechain, userType }: Entry): string[] | undefined {
  if (isSidechain !== false || userType !== 'external' || !isRecord(message) || message.role !== 'user') return undefined;
  if (typeof message.content === 'string') return [message.content];
  if (!Array.isArray(message.content)) return undefined;
  const texts = (message.content as unknown[]).map(blockText);
  return texts.every((text) => text !== undefined) ? texts : undefined;
}

/** What the app adds to the person's message; one left open goes to the end. */
const REMINDER = /<system-reminder>(?:[\s\S]*<\/system-reminder>|[\s\S]*$)/;
/**
 * What the person pasted: a log or an answer of the model may have the line without the person meaning
 * to approve. Up to the last closing tag, so that a closing tag inside the pasted text does not end it.
 */
const PASTED = /<pasted_content\b[^>]*>(?:[\s\S]*<\/pasted_content\b[^>]*>|[\s\S]*$)/;
/**
 * A text Claude Code wrapped in a tag: a slash command (`<command-message>`), the output of a `!`
 * command (`<bash-stdout>`), a task notice. A slash command has a human origin too.
 */
const WRAPPED = /^\s*<[a-z][\w-]*[\s>]/i;

/** Why the entry, already known to have the message's id, does not confirm the line; `null` when it does. */
function refusal(entry: Entry, { session, line }: PersonMessageQuery): PersonMessageReason | null {
  if (entry.sessionId !== session) return 'other-session';
  if (!byThePerson(entry)) return 'not-person';
  const texts = textsOf(entry)?.map((text) => text.replace(REMINDER, '').replace(PASTED, ''));
  if (!texts) return 'unknown-format';
  if (texts.some((text) => WRAPPED.test(text))) return 'not-person';
  const wanted = line.trim();
  const lines = texts.flatMap((text) => text.split(/\r?\n/)).map((l) => l.trim());
  return wanted && lines.includes(wanted) ? null : 'line-missing';
}

/**
 * Whether the entry is of the message. In a conversation continued in another session, the old messages
 * are copied with the `promptId` of the new one, and only `turnPromptId` keeps them apart: without this
 * check, an old approval line would count as sent again. The desktop app and the terminal always write
 * the field, so it cannot be missing. An entry with neither it nor an origin (a tool's result) passes here
 * only to give a better reason: `humanOrigin` refuses it.
 */
const isOf = (entry: Entry, message: string): boolean =>
  entry.promptId === message && (entry.turnPromptId === message || (entry.turnPromptId === undefined && !isSet(entry.origin)));

/** From the least to the most telling, for when several entries have the id and none is the person's. */
const TELLING: readonly PersonMessageReason[] = ['not-found', 'not-person', 'other-session', 'unknown-format'];

function search(fd: number, query: PersonMessageQuery): PersonMessageAnswer {
  let reason: PersonMessageReason = 'not-found';
  for (const text of linesFromEnd(fd)) {
    if (!text.trim()) continue;
    const entry: unknown = JSON.parse(text);
    if (!isRecord(entry)) return no('unreadable');
    if (!isOf(entry, query.message)) continue;
    const refused = refusal(entry, query);
    if (refused === null) return { confirmed: true };
    // The person's message was found, and it does not have the line.
    if (refused === 'line-missing') return no(refused);
    if (TELLING.indexOf(refused) > TELLING.indexOf(reason)) reason = refused;
  }
  return no(reason);
}

/** Looks in one file. A damaged line on the way to the answer recognises nothing. */
function inFile(query: FileQuery): PersonMessageAnswer {
  let fd: number | undefined;
  try {
    const found = locate(query);
    if ('reason' in found) return no(found.reason);
    if (!query.message) return no('not-found');
    fd = openSync(found.path, 'r');
    return search(fd, query);
  } catch {
    return no('unreadable');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Looks for the session in every project of the conversations folder: a worktree is another project. Only
 * a file with the session's name is opened. The same session may be in more than one project (moved to a
 * worktree, copied): one with the person's message is enough, since each one goes through the same checks.
 */
function inAnyProject(query: PersonMessageQuery): PersonMessageAnswer {
  if (!/^[\w-]+$/.test(query.session)) return no('path-refused');
  const root = conversationsDir(query.env);
  let projects: string[];
  try {
    projects = readdirSync(root);
  } catch (e) {
    return no((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable');
  }
  let answer = no('missing');
  for (const project of projects) {
    const found = inFile({ ...query, transcript: join(root, project, `${query.session}.jsonl`) });
    if (found.confirmed) return found;
    if (found.reason !== 'missing') answer = found;
  }
  return answer;
}

/** `ProviderAdapter.personMessage` for Claude Code. */
export function personMessage(query: PersonMessageQuery): PersonMessageAnswer {
  const { transcript } = query;
  return transcript === undefined ? inAnyProject(query) : inFile({ ...query, transcript });
}

/** `source` of `SessionStart`: `fork` is `--fork-session`, `/fork` and `/branch`. It does not say of which session. */
export const isCopy = (input: unknown): boolean => typeof input === 'object' && input !== null && (input as { source?: unknown }).source === 'fork';
