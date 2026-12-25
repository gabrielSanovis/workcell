import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

/** With links and short names (`RUNNER~1`) resolved, so that two names of one folder compare equal. */
function realFolder(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

function isInside(folder: string, parent: string): boolean {
  const path = relative(parent, folder);
  return !isAbsolute(path) && path.split(/[\\/]/)[0] !== '..';
}

const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/** PATH as Node hands it to a child: the name has no case, and of two names the first in order counts. */
function pathFolders(env: NodeJS.ProcessEnv): string[] {
  const name = Object.keys(env).sort().find((key) => key.toUpperCase() === 'PATH');
  return ((name && env[name]) || '').split(';').map((folder) => folder.replaceAll('"', ''));
}

/**
 * The program to start for git in a project; undefined when there is none. On Windows a bare name is looked
 * for in the current folder first, so a `git.exe` that came with the project would run instead of the
 * installed one: there it is the full path of the first one in PATH, skipping empty and relative entries
 * and the folders of the project. The environment stays as it is, because git and the project's own git hooks
 * inherit it. The other systems do not look in the current folder, and get the name.
 */
export function gitProgram(project: string, env: NodeJS.ProcessEnv): string | undefined {
  if (process.platform !== 'win32') return 'git';
  const root = realFolder(project) ?? project;
  for (const folder of pathFolders(env)) {
    const real = isAbsolute(folder) ? realFolder(folder) : undefined;
    const program = join(folder, 'git.exe');
    if (real !== undefined && !isInside(real, root) && isFile(program)) return program;
  }
  return undefined;
}
