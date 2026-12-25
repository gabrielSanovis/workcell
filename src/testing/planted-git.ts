import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import type { tempDir } from './fixtures.js';

/** Puts in a folder a `git.exe` that is not git (Windows): it refuses any argument. */
export function plantGit(folder: string): void {
  copyFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), join(folder, 'git.exe'));
}

/** Some terminals set this variable, which takes the current folder out of the search and would hide the problem. */
export function searchCurrentFolder(t: Parameters<typeof tempDir>[0]): void {
  const name = 'NoDefaultCurrentDirectoryInExePath';
  const before = process.env[name];
  delete process.env[name];
  t.after(async () => {
    if (before !== undefined) process.env[name] = before;
  });
}
