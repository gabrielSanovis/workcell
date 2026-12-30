import { tBoard } from '../i18n/board.js';
import { setLocale } from '../i18n/locale.js';
import { reserveApproval, runCommands } from './commands.js';
import { BoardConfigError, readBoardConfig, readBoardLocale } from './config.js';
import { withDescription } from './delivery.js';
import { gitContains } from './diff.js';
import type { LineRequest } from './items.js';
import { renderForHook } from './render.js';
import { confirmRequests as confirmInStore, type RequestAnswer, type RequestOutcome, type RequestScope } from './requests.js';
import { recordResult, type HookPayload } from './result.js';
import { BoardBusyError, boardDir, BoardReadOnlyError, BoardStore, InvalidItemIdError } from './store.js';

/**
 * The board commands the hooks use (docs/specs/005-board-local/contracts/board.md), without the MCP
 * server: the Node hooks call them in the same process. On the command line, `board.mjs` runs `render`
 * as it is, `command` only for withdrawals, and refuses `result` and `reserve` (main.ts). This module
 * does not import the server, so the hooks bundle does not carry the MCP SDK.
 */
export type HookCommand = 'render' | 'result' | 'command' | 'reserve';

/** The minimum Node version for the board and the batch conversion (spec 005, R7). */
export const MIN_NODE_MAJOR = 24;

/** Hook input that cannot be used: the error is the caller's, not the board's. */
class InputError extends Error {}

function parseInput(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^﻿/, ''));
  } catch (e) {
    throw new InputError(tBoard('board.main.notJson', { error: (e as Error).message }));
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new InputError(tBoard('board.main.notObject'));
  return value as Record<string, unknown>;
}

async function openStore(root: string, env: NodeJS.ProcessEnv) {
  const { factory, manifest } = await readBoardConfig(root);
  return { manifest, store: await BoardStore.open(boardDir(factory, env), factory, { format: manifest.board.format }) };
}

/** The message the person sent: only the board command lines count (R10). */
async function runLines(input: Record<string, unknown>, root: string, env: NodeJS.ProcessEnv, withdrawOnly: boolean) {
  const { store, manifest } = await openStore(root, env);
  const lines = String(input.prompt ?? '').split(/\r?\n/);
  const text = (value: unknown) => String(value ?? '');
  const sent = { person: text(input.person), session: text(input.session), message: text(input.message) };
  const results = await runCommands({ store, manifest, ...sent, at: new Date().toISOString(), withdrawOnly }, lines);
  return { ok: true, results };
}

const HOOK_COMMANDS: Record<HookCommand, (input: Record<string, unknown>, root: string, env: NodeJS.ProcessEnv) => Promise<unknown>> = {
  render: async (input, root) => renderForHook(String(input.lote ?? ''), (await readBoardConfig(root)).manifest),
  result: async (input, root, env) => {
    const { store, manifest } = await openStore(root, env);
    return { ok: true, ...(await recordResult(store, manifest, input as HookPayload, undefined, gitContains(root, env))) };
  },
  command: (input, root, env) => runLines(input, root, env, false),
  // The hook spends the board approval before allowing the call; a busy or read-only board does not spend it.
  reserve: async (input, root, env) => {
    const { store } = await openStore(root, env);
    const request = { item: String(input.item ?? ''), target: String(input.target ?? ''), write: Number(input.write), hashes: [input.hashes ?? []].flat().map(String) };
    try {
      return { ok: true, ...(await reserveApproval(store, request, new Date().toISOString())) };
    } catch (e) {
      if (!(e instanceof BoardBusyError) && !(e instanceof BoardReadOnlyError)) throw e;
      return { ok: true, reserved: false, why: e.message };
    }
  },
};

/** The code the hook shows for each known error; anything else is a board defect. */
function errorCode(e: unknown): string | undefined {
  if (e instanceof BoardConfigError) return 'board-unavailable';
  if (e instanceof BoardBusyError) return 'board-busy';
  if (e instanceof BoardReadOnlyError) return 'board-read-only';
  if (e instanceof InputError || e instanceof InvalidItemIdError) return 'invalid-input';
  return undefined;
}

/**
 * Runs a command on JSON input; the answer is always an object. A known error comes back as
 * `{ ok: false, error: '<code>: …' }`; a board defect comes back as `internal-error`, with the detail in
 * `defect` for the caller to log. Messages come out in the project's language, as in the server.
 */
async function answer(text: string, root: string, run: (input: Record<string, unknown>) => Promise<unknown>): Promise<Record<string, unknown>> {
  if (Number(process.versions.node.split('.')[0]) < MIN_NODE_MAJOR) {
    return { ok: false, error: `node-outdated: ${tBoard('board.main.oldNode', { version: process.version })}` };
  }
  setLocale(readBoardLocale(root));
  try {
    return (await run(parseInput(text))) as Record<string, unknown>;
  } catch (e) {
    const code = errorCode(e);
    return { ok: false, error: `${code ?? 'internal-error'}: ${(e as Error).message}`, ...(code ? {} : { defect: (e as Error).stack ?? String(e) }) };
  }
}

/** A board command called by a hook, in the same process. */
export function boardCommand(command: HookCommand, text: string, root: string, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  return answer(text, root, (input) => HOOK_COMMANDS[command](input, root, env));
}

/**
 * Confirms the requests of a session (requests.ts). It is not a `HookCommand`, so no command name leads
 * to it: a hook calls it in the same process, with the function that looks for the message.
 */
export async function confirmRequests(
  of: RequestScope,
  root: string,
  env: NodeJS.ProcessEnv,
  ask: (request: LineRequest) => RequestAnswer,
): Promise<{ outcomes: RequestOutcome[]; error?: string }> {
  const out = await answer(JSON.stringify(of), root, async () => {
    const { store, manifest } = await openStore(root, env);
    return { outcomes: await confirmInStore(store, of, ask, (item) => withDescription(manifest, item)) };
  });
  return { outcomes: (out.outcomes as RequestOutcome[] | undefined) ?? [], ...(out.error === undefined ? {} : { error: String(out.error) }) };
}

/** `command` from the terminal: withdrawals run; approving and syncing by hand are refused, line by line. */
export function terminalLines(text: string, root: string, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  return answer(text, root, (input) => runLines(input, root, env, true));
}
