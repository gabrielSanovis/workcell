import type { ItemCode, ManifestForgeTarget } from '../board/code.js';
import { resolveAddress } from '../repository/address.js';
import { changedPaths, mergeBase } from '../repository/changes.js';
import { createGit } from '../repository/git.js';
import { pathMatcher } from '../repository/guard-files.js';
import { fetchHeads } from '../repository/remote.js';

/** What git says of a change before it goes out (spec 009, contracts/guards.md). */

/**
 * The files of the CI a push of `commit` changes, against what the branch has on the remote now, or against
 * where it leaves the base on the first push (contracts/repository-server.md#files-of-the-ci). Throws when
 * the remote does not answer: it cannot tell.
 */
export async function ciFilesOfPush(project: string, env: NodeJS.ProcessEnv, target: ManifestForgeTarget, branch: string, commit: string): Promise<string[]> {
  if (target.ci.length === 0) return [];
  const git = createGit(project, env, target.keyVariables);
  const heads = await fetchHeads(git, await resolveAddress(git, target, 'push'), target.base, branch);
  const from = heads.branch ?? (await mergeBase(git, heads.base, commit));
  return (await changedPaths(git, from, commit)).filter(pathMatcher(target.ci));
}

/** How much a commit changes against the base the board has; `undefined` when git here cannot tell. */
export async function changeSize(project: string, env: NodeJS.ProcessEnv, target: ManifestForgeTarget, { baseCommit }: ItemCode, commit: string): Promise<{ commits: number; files: number } | undefined> {
  try {
    const git = createGit(project, env, target.keyVariables);
    const from = await mergeBase(git, baseCommit, commit);
    const commits = Number(await git.run(['rev-list', '--count', `${from}..${commit}`]));
    return { commits, files: (await changedPaths(git, from, commit)).length };
  } catch {
    return undefined;
  }
}
