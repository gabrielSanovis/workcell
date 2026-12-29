import { type Git, nulList } from './git.js';

/** What git says of the change between two commits, whatever the configuration of the person. */

/** The paths between two commits: a file moved counts in both places, and one deleted counts too. */
export async function changedPaths(git: Git, from: string, to: string): Promise<string[]> {
  return nulList(await git.run(['diff-tree', '-r', '--no-renames', '--ignore-submodules=none', '--no-ext-diff', '--name-only', '-z', from, to]));
}

export const mergeBase = async (git: Git, a: string, b: string): Promise<string> => (await git.run(['merge-base', a, b])).trim();
