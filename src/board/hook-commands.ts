import { tBoard } from '../i18n/board.js';
import { setLocale } from '../i18n/locale.js';
import { reserveApproval, runCommands } from './commands.js';
import { BoardConfigError, readBoardConfig, readBoardLocale } from './config.js';
import { renderForHook } from './render.js';
import { recordResult, type HookPayload } from './result.js';
import { BoardBusyError, boardDir, BoardReadOnlyError, BoardStore, InvalidItemIdError } from './store.js';

/**
 * Os comandos do board que os hooks usam (docs/specs/005-board-local/contracts/board.md), sem o
 * servidor MCP: os hooks em Node os chamam no mesmo processo, e o `board.mjs` os expõe pela linha de
 * comando. Este módulo não importa o servidor, para o bundle dos hooks não levar o SDK do MCP.
 */
export type HookCommand = 'render' | 'result' | 'command' | 'reserve';

/** A versão mínima do Node para o board e a conversão do lote (spec 005, R7). */
export const MIN_NODE_MAJOR = 24;

/** Entrada do hook que não dá para usar: o erro é de quem chamou, não do board. */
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

const HOOK_COMMANDS: Record<HookCommand, (input: Record<string, unknown>, root: string, env: NodeJS.ProcessEnv) => Promise<unknown>> = {
  render: async (input, root) => renderForHook(String(input.lote ?? ''), (await readBoardConfig(root)).manifest),
  result: async (input, root, env) => {
    const { store, manifest } = await openStore(root, env);
    return { ok: true, ...(await recordResult(store, manifest, input as HookPayload)) };
  },
  // A mensagem que a pessoa enviou: só as linhas de comando do board contam (R10).
  command: async (input, root, env) => {
    const { store, manifest } = await openStore(root, env);
    const lines = String(input.prompt ?? '').split(/\r?\n/);
    const results = await runCommands({ store, manifest, person: String(input.person ?? ''), at: new Date().toISOString() }, lines);
    return { ok: true, results };
  },
  // O hook gasta o aval do board antes de liberar a chamada; board ocupado ou só leitura: não gasta.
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

/** O código que o hook mostra para cada erro conhecido; o resto é defeito do board. */
function errorCode(e: unknown): string | undefined {
  if (e instanceof BoardConfigError) return 'board-unavailable';
  if (e instanceof BoardBusyError) return 'board-busy';
  if (e instanceof BoardReadOnlyError) return 'board-read-only';
  if (e instanceof InputError || e instanceof InvalidItemIdError) return 'invalid-input';
  return undefined;
}

/**
 * Um comando do board com a entrada em JSON; a resposta é sempre um objeto. Erro conhecido volta como
 * `{ ok: false, error: '<código>: …' }`; defeito do board volta como `internal-error`, com o detalhe em
 * `defect` para quem chamou registrar. As mensagens saem no idioma do projeto, como no servidor.
 */
export async function boardCommand(command: HookCommand, text: string, root: string, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  if (Number(process.versions.node.split('.')[0]) < MIN_NODE_MAJOR) {
    return { ok: false, error: `node-outdated: ${tBoard('board.main.oldNode', { version: process.version })}` };
  }
  setLocale(readBoardLocale(root));
  try {
    return (await HOOK_COMMANDS[command](parseInput(text), root, env)) as Record<string, unknown>;
  } catch (e) {
    const code = errorCode(e);
    return { ok: false, error: `${code ?? 'internal-error'}: ${(e as Error).message}`, ...(code ? {} : { defect: (e as Error).stack ?? String(e) }) };
  }
}
