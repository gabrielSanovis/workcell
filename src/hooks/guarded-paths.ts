import { realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createGit } from '../repository/git.js';
import { guardMatcher } from '../repository/guard-files.js';
import { boardPath, type Loose } from './common.js';

/**
 * Whether a station edits a file that holds the factory's guards (spec 009, contracts/guards.md#guard-files):
 * the ones of the list, git's own folder and the board's, by whatever name the path gives them.
 */

/** The path with its links resolved, as far as it exists: a new file goes where its folder really is. */
function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

/** On Windows, `x.json::$DATA` is `x.json`. */
const withoutStream = (path: string): string => (process.platform === 'win32' ? path.replace(/(?<=[^\\/]{2,}):[^\\/]*$/, '') : path);

/** The path from a folder, with `/`; `undefined` when it is outside. Node compares without case on Windows only. */
function inside(folder: string, path: string): string | undefined {
  const lower = (text: string): string => (process.platform === 'darwin' ? text.toLowerCase() : text);
  const from = relative(lower(folder), lower(path)).replaceAll('\\', '/');
  return from === '..' || from.startsWith('../') || resolve(from) === from || /^[A-Za-z]:/.test(from) ? undefined : from;
}

/** git's folder and the common one, which in a worktree are outside the project. */
async function gitFolders(project: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const { code, stdout } = await createGit(project, env, []).try(['rev-parse', '--git-dir', '--git-common-dir']);
  const found = code === 0 ? stdout.split(/\r?\n/).filter((line) => line !== '') : [];
  return [join(project, '.git'), ...found.map((folder) => resolve(project, folder))];
}

export async function isGuarded(project: string, manifest: Loose, env: NodeJS.ProcessEnv, file: string): Promise<boolean> {
  const asked = withoutStream(resolve(project, file));
  const paths = [asked, realPath(asked)];
  const isGuardFile = guardMatcher();
  for (const root of [resolve(project), realPath(resolve(project))]) {
    for (const path of paths) {
      const from = inside(root, path);
      if (from !== undefined && isGuardFile(from)) return true;
    }
  }
  const folders = [boardPath(manifest, env), ...(await gitFolders(project, env))];
  return [...folders, ...folders.map(realPath)].some((folder) => paths.some((path) => inside(folder, path) !== undefined));
}
