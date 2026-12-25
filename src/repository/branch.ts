import { resolveAddress } from './address.js';
import type { RepoContext } from './context.js';
import { RepoError } from './error.js';
import type { Git } from './git.js';
import { currentBranch, fetchHeads, isAncestor, localTip } from './remote.js';

export interface BranchStatus {
  branch: string;
  base: string;
  /** The commit the base has on the remote now. */
  baseCommit: string;
  checkedOut: boolean;
  /** The last commit of the branch here; null when it does not exist here. */
  tip: string | null;
  /** How many commits it has that the base does not. */
  ahead: number;
  /** The last commit of the branch on the remote; null when it is not there. */
  remote: string | null;
  clean: boolean;
}

export interface StartedBranch {
  branch: string;
  base: string;
  baseCommit: string;
  /** The branch already existed, here or on the remote. */
  resumed: boolean;
}

/** A new file counts: it would go along to the other branch without anybody asking. */
const isClean = async (git: Git): Promise<boolean> => (await git.run(['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none'])) === '';

export async function branchStatus({ git, target, branch }: RepoContext): Promise<BranchStatus> {
  const heads = await fetchHeads(git, await resolveAddress(git, target, 'fetch'), target.base, branch);
  const tip = await localTip(git, branch);
  const ahead = tip === undefined ? 0 : Number(await git.run(['rev-list', '--count', tip, `^${heads.base}`]));
  return { branch, base: target.base, baseCommit: heads.base, checkedOut: (await currentBranch(git)) === branch, tip: tip ?? null, ahead, remote: heads.branch ?? null, clean: await isClean(git) };
}

/** The remote's commit when it goes past the local one; two branches that went apart are refused. */
async function newerCommit(git: Git, branch: string, local: string, remote: string): Promise<string | undefined> {
  if (await isAncestor(git, remote, local)) return undefined;
  if (await isAncestor(git, local, remote)) return remote;
  throw new RepoError('repo.branchDiverged', { branch });
}

/** Never stashes, resets, rebases or deletes: what it cannot do by going forward, it refuses. */
export async function startBranch({ git, target, branch }: RepoContext): Promise<StartedBranch> {
  const checkedOut = (await currentBranch(git)) === branch;
  const clean = await isClean(git);
  if (!checkedOut && !clean) throw new RepoError('repo.dirtyTree', { branch });
  const { base: baseCommit, branch: remote } = await fetchHeads(git, await resolveAddress(git, target, 'fetch'), target.base, branch);
  const local = await localTip(git, branch);
  const answer = { branch, base: target.base, baseCommit };
  if (local === undefined) {
    await git.run(['checkout', '--quiet', '--no-track', '-b', branch, remote ?? baseCommit]);
    return { ...answer, resumed: remote !== undefined };
  }
  const ahead = remote === undefined ? undefined : await newerCommit(git, branch, local, remote);
  if (!checkedOut) await git.run(['checkout', '--quiet', branch, '--']);
  // With changes in the files the branch stays where it is; the push says it when it is behind.
  if (ahead !== undefined && clean) await git.run(['merge', '--quiet', '--ff-only', ahead]);
  return { ...answer, resumed: true };
}
