import { reserveApproval, runCommands } from './commands.js';
import { BoardConfigError, projectRoot, readBoardConfig } from './config.js';
import { renderForHook } from './render.js';
import { recordResult, type HookPayload } from './result.js';
import { serve } from './server.js';
import { BoardBusyError, boardDir, BoardReadOnlyError, BoardStore } from './store.js';

/**
 * Entrada do bundle do board (`.claude/factory/board.mjs` no projeto): `serve` é o servidor MCP por
 * stdio; os outros comandos são chamados pelos hooks, com JSON na entrada e na saída
 * (specs/005-board-local/contracts/board.md).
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

function parseInput(text: string): Record<string, unknown> {
  const value: unknown = JSON.parse(text.replace(/^﻿/, ''));
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('a entrada não é um objeto JSON');
  return value as Record<string, unknown>;
}

const HOOK_COMMANDS: Partial<Record<BoardCommand, (input: Record<string, unknown>, deps: MainDeps) => Promise<unknown>>> = {
  render: async (input, deps) => renderForHook(String(input.lote ?? ''), (await readBoardConfig(deps.root)).manifest),
  result: async (input, deps) => {
    const { factory, manifest } = await readBoardConfig(deps.root);
    const store = await BoardStore.open(boardDir(factory, deps.env), factory);
    return { ok: true, ...(await recordResult(store, manifest, input as HookPayload)) };
  },
  // A mensagem que a pessoa enviou: só as linhas de comando do board contam (R10).
  command: async (input, deps) => {
    const { factory, manifest } = await readBoardConfig(deps.root);
    const store = await BoardStore.open(boardDir(factory, deps.env), factory);
    const lines = String(input.prompt ?? '').split(/\r?\n/);
    const results = await runCommands({ store, manifest, person: String(input.person ?? ''), at: new Date().toISOString() }, lines);
    return { ok: true, results };
  },
  // O hook gasta o aval do board antes de liberar a chamada; board ocupado ou só leitura: não gasta.
  reserve: async (input, deps) => {
    const { factory } = await readBoardConfig(deps.root);
    const store = await BoardStore.open(boardDir(factory, deps.env), factory);
    const request = { item: String(input.item ?? ''), target: String(input.target ?? ''), write: Number(input.write), hashes: [input.hashes ?? []].flat().map(String) };
    try {
      return { ok: true, ...(await reserveApproval(store, request, new Date().toISOString())) };
    } catch (e) {
      if (!(e instanceof BoardBusyError) && !(e instanceof BoardReadOnlyError)) throw e;
      return { ok: true, reserved: false, why: e.message };
    }
  },
};

/** Os hooks leem a saída como JSON: erro conhecido também sai como JSON, com o código. */
async function runHookCommand(command: BoardCommand, deps: MainDeps): Promise<number> {
  const handler = HOOK_COMMANDS[command];
  if (!handler) {
    process.stderr.write(`board: o comando ${command} ainda não foi implementado\n`);
    return 1;
  }
  if (Number(process.versions.node.split('.')[0]) < 24) {
    deps.out(JSON.stringify({ ok: false, error: `node-antigo: o board precisa do Node 24 ou mais novo (este é ${process.version})` }));
    return 0;
  }
  try {
    deps.out(JSON.stringify(await handler(parseInput(await deps.stdin()), deps)));
  } catch (e) {
    if (!(e instanceof BoardConfigError) && !(e instanceof SyntaxError)) throw e;
    deps.out(JSON.stringify({ ok: false, error: `board-indisponivel: ${e.message}` }));
  }
  return 0;
}

export async function main(argv: string[], deps: MainDeps = DEFAULT_DEPS): Promise<number> {
  const [command] = argv;
  if (!BOARD_COMMANDS.includes(command as BoardCommand)) {
    process.stderr.write(`board: comando desconhecido ${command ?? '(nenhum)'}; os comandos são ${BOARD_COMMANDS.join(', ')}\n`);
    return 2;
  }
  if (command === 'serve') {
    // O processo segue vivo enquanto o Claude Code mantiver a entrada padrão aberta.
    await deps.serve();
    return 0;
  }
  return runHookCommand(command as BoardCommand, deps);
}

if (process.argv[1] && /board\.(mjs|js)$/.test(process.argv[1])) process.exitCode = await main(process.argv.slice(2));
