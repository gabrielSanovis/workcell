import { HookExit, type HookIO } from './common.js';
import { postToolUse } from './post-tool-use.js';
import { preToolUse } from './pre-tool-use.js';
import { sessionStart } from './session-start.js';
import { statusline } from './statusline.js';
import { stop } from './stop.js';

/**
 * Entry point of the hooks bundle (`.claude/factory/hooks.mjs` in the project): `node hooks.mjs <hook>`,
 * with the provider's input on stdin. One program on all three systems (docs/specs/006-multiplataforma,
 * R1). This bundle does not carry the board's MCP server: it starts fast, because it runs on every call
 * the matcher catches.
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
 * Runs a hook and returns the exit code. An unknown hook exits with 2, which the provider treats as a
 * refusal: a `settings.json` that calls a hook this bundle does not have does not let the write through.
 * An error the hook does not handle exits with 1; on PreToolUse, the `onFailure: block` of settings.json
 * makes the provider refuse the tool in that case too.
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
