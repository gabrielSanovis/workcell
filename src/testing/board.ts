import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { BOARD_BUNDLE } from '../board/config.js';

/** Runs the project's generated board bundle as a process, as someone at the terminal would. */
export function runBoard(project: string, command: string, input: unknown, env: Record<string, string>): { status: number | null; json: unknown } {
  const result = spawnSync(process.execPath, [join(project, BOARD_BUNDLE), command], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: project, ...env },
  });
  return { status: result.status, json: JSON.parse(result.stdout) };
}
