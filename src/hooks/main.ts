import { HookExit, type HookIO } from './common.js';
import { postToolUse } from './post-tool-use.js';
import { preToolUse } from './pre-tool-use.js';
import { sessionStart } from './session-start.js';
import { statusline } from './statusline.js';
import { stop } from './stop.js';

/**
 * Entrada do bundle dos hooks (`.claude/factory/hooks.mjs` no projeto): `node hooks.mjs <hook>`, com a
 * entrada do provedor pelo stdin. Um só programa nos três sistemas (docs/specs/006-multiplataforma,
 * R1). Este bundle não leva o servidor MCP do board: começa rápido, porque roda a cada chamada que o
 * matcher pega.
 */
export const HOOKS = {
  'pre-tool-use': preToolUse,
  'post-tool-use': postToolUse,
  'session-start': sessionStart,
  statusline,
  stop,
} as const satisfies Record<string, (io: HookIO) => void | Promise<void>>;

export type HookName = keyof typeof HOOKS;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Roda um hook e devolve o código de saída. Hook desconhecido sai com 2, que o provedor trata como
 * recusa: um `settings.json` que chama um hook que este bundle não tem não deixa a escrita passar.
 * Erro fora do que o hook trata sai com 1; no PreToolUse, o `onFailure: block` do settings.json faz
 * o provedor recusar a ferramenta também nesse caso.
 */
export async function runHook(name: string | undefined, io: HookIO): Promise<number> {
  const hook = HOOKS[name as HookName] as ((io: HookIO) => void | Promise<void>) | undefined;
  if (!hook) {
    io.err(`workcell: unknown hook ${name ?? '(none)'}; expected one of ${Object.keys(HOOKS).join(', ')}\n`);
    return 2;
  }
  try {
    await hook(io);
  } catch (e) {
    if (e instanceof HookExit) return 0;
    io.err(`workcell, ${name}: ${(e as Error).stack ?? String(e)}\n`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && /hooks\.mjs$/.test(process.argv[1])) {
  const io: HookIO = {
    stdin: await readStdin(),
    env: process.env,
    cwd: process.cwd(),
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  };
  process.exitCode = await runHook(process.argv[2], io);
}
