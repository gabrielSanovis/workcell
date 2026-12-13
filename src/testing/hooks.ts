import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { HOOKS_BUNDLE } from '../generate/hooks.js';
import type { HookName } from '../hooks/main.js';

export interface HookRun {
  status: number | null;
  stdout: string;
  stderr: string;
  json: unknown;
}

/**
 * Runs a hook of the project's generated `hooks.mjs`, as the provider does: `node <bundle> <hook>`, with
 * the hook input on stdin and the project's `CLAUDE_PROJECT_DIR`.
 */
export function runHook(project: string, hook: HookName, input: unknown, env: Record<string, string> = {}): HookRun {
  const result = spawnSync(process.execPath, [join(project, HOOKS_BUNDLE), hook], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: project, ...env },
  });
  const stdout = result.stdout ?? '';
  let json: unknown;
  try {
    json = stdout.trim() ? JSON.parse(stdout) : undefined;
  } catch {
    json = undefined;
  }
  return { status: result.status, stdout, stderr: result.stderr ?? '', json };
}
