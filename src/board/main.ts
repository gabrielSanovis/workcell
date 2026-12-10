import { tBoard } from '../i18n/board.js';
import { setLocale } from '../i18n/locale.js';
import { reserveApproval, runCommands } from './commands.js';
import { BoardConfigError, projectRoot, readBoardConfig, readBoardLocale } from './config.js';
import { renderForHook } from './render.js';
import { recordResult, type HookPayload } from './result.js';
import { serve } from './server.js';
import { BoardBusyError, boardDir, BoardReadOnlyError, BoardStore, InvalidItemIdError } from './store.js';

/**
 * Entrada do bundle do board (`.claude/factory/board.mjs` no projeto): `serve` é o servidor MCP por
 * stdio; os outros comandos são chamados pelos hooks, com JSON na entrada e na saída
 * (docs/specs/005-board-local/contracts/board.md).
 */
export const BOARD_COMMANDS = ['serve', 'render', 'result', 'command', 'reserve'] as const;
type BoardCommand = (typeof BOARD_COMMANDS)[number];

export interface MainDeps {
  serve: () => Promise<void>;
  stdin: () => Promise<string>;
  out: (text: string) => void;
  root: string;
  env: NodeJS.ProcessEnv;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

const DEFAULT_DEPS: MainDeps = {
  serve,
  stdin: readStdin,
  out: (text) => process.stdout.write(`${text}\n`),
  root: projectRoot(),
  env: process.env,
};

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

type HookCommand = Exclude<BoardCommand, 'serve'>;

const HOOK_COMMANDS: Record<HookCommand, (input: Record<string, unknown>, deps: MainDeps) => Promise<unknown>> = {
  render: async (input, deps) => renderForHook(String(input.lote ?? ''), (await readBoardConfig(deps.root)).manifest),
  result: async (input, deps) => {
    const { factory, manifest } = await readBoardConfig(deps.root);
    const store = await BoardStore.open(boardDir(factory, deps.env), factory, { format: manifest.board.format });
    return { ok: true, ...(await recordResult(store, manifest, input as HookPayload)) };
  },
  // A mensagem que a pessoa enviou: só as linhas de comando do board contam (R10).
  command: async (input, deps) => {
    const { factory, manifest } = await readBoardConfig(deps.root);
    const store = await BoardStore.open(boardDir(factory, deps.env), factory, { format: manifest.board.format });
    const lines = String(input.prompt ?? '').split(/\r?\n/);
    const results = await runCommands({ store, manifest, person: String(input.person ?? ''), at: new Date().toISOString() }, lines);
    return { ok: true, results };
  },
  // O hook gasta o aval do board antes de liberar a chamada; board ocupado ou só leitura: não gasta.
  reserve: async (input, deps) => {
    const { factory, manifest } = await readBoardConfig(deps.root);
    const store = await BoardStore.open(boardDir(factory, deps.env), factory, { format: manifest.board.format });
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
 * Os hooks leem a saída como JSON: todo erro sai como JSON, com o código. Erro conhecido sai com 0;
 * defeito do board sai como `internal-error`, com o detalhe no stderr e saída 1.
 */
async function runHookCommand(command: HookCommand, deps: MainDeps): Promise<number> {
  const handler = HOOK_COMMANDS[command];
  if (Number(process.versions.node.split('.')[0]) < 24) {
    deps.out(JSON.stringify({ ok: false, error: `node-outdated: ${tBoard('board.main.oldNode', { version: process.version })}` }));
    return 0;
  }
  try {
    deps.out(JSON.stringify(await handler(parseInput(await deps.stdin()), deps)));
  } catch (e) {
    const code = errorCode(e);
    deps.out(JSON.stringify({ ok: false, error: `${code ?? 'internal-error'}: ${(e as Error).message}` }));
    if (code) return 0;
    process.stderr.write(`${(e as Error).stack ?? String(e)}\n`);
    return 1;
  }
  return 0;
}

export async function main(argv: string[], deps: MainDeps = DEFAULT_DEPS): Promise<number> {
  const [command] = argv;
  // As mensagens saem no idioma do projeto (o do factory/local.yaml ou o do manifest), como no servidor.
  setLocale(readBoardLocale(deps.root));
  if (!BOARD_COMMANDS.includes(command as BoardCommand)) {
    process.stderr.write(tBoard('board.main.unknownCommand', { command: command ?? tBoard('board.main.noCommand'), commands: BOARD_COMMANDS.join(', ') }));
    return 2;
  }
  if (command === 'serve') {
    // O processo segue vivo enquanto o Claude Code mantiver a entrada padrão aberta.
    await deps.serve();
    return 0;
  }
  return runHookCommand(command as HookCommand, deps);
}

if (process.argv[1] && /board\.(mjs|js)$/.test(process.argv[1])) process.exitCode = await main(process.argv.slice(2));
