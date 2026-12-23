import { tBoard } from '../i18n/board.js';
import { setLocale } from '../i18n/locale.js';
import { projectRoot, readBoardLocale } from './config.js';
import { boardCommand, terminalLines, type HookCommand } from './hook-commands.js';
import { serve } from './server.js';

/**
 * Entrada do bundle do board (`.claude/factory/board.mjs` no projeto): `serve` é o servidor MCP por
 * stdio; os outros comandos usam JSON na entrada e na saída (docs/specs/005-board-local/contracts/board.md).
 * The hooks call the board in their own process, never through here: this entry does not approve, close
 * a write or use an approval, whatever the input says.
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

/** What only a hook can do: use an approval, and record what a target answered (which closes the write). */
function terminalRefusal(command: HookCommand): Record<string, unknown> | undefined {
  if (command === 'reserve') return { reserved: false, why: tBoard('board.terminal.reserveRefused') };
  if (command === 'result') return { action: 'ignored', why: tBoard('board.terminal.resultRefused') };
  return undefined;
}

/**
 * Quem chama lê a saída como JSON: todo erro sai como JSON, com o código. Erro conhecido sai com 0;
 * defeito do board sai como `internal-error`, com o detalhe no stderr e saída 1.
 */
async function runCommand(command: HookCommand, deps: MainDeps): Promise<number> {
  // Refused before reading the input: nothing in it changes the answer.
  const refusal = terminalRefusal(command);
  if (refusal) {
    deps.out(JSON.stringify({ ok: true, ...refusal }));
    return 0;
  }
  const text = await deps.stdin();
  const { defect, ...out } = await (command === 'command' ? terminalLines(text, deps.root, deps.env) : boardCommand(command, text, deps.root, deps.env));
  deps.out(JSON.stringify(out));
  if (defect === undefined) return 0;
  process.stderr.write(`${String(defect)}\n`);
  return 1;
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
  return runCommand(command as HookCommand, deps);
}

if (process.argv[1] && /board\.(mjs|js)$/.test(process.argv[1])) process.exitCode = await main(process.argv.slice(2));
