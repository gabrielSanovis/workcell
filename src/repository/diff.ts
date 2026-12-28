import { DIFF_ARGS, HASH } from '../board/diff.js';
import { resolveAddress } from './address.js';
import type { RepoContext } from './context.js';
import { RepoError } from './error.js';
import { fetchHeads, isAncestor, localTip } from './remote.js';

/**
 * The change of the item, for who has no shell: an inspector reads it before there is a pull request
 * (spec 009, contracts/repository-server.md#branch_diff).
 */

export interface BranchDiff {
  branch: string;
  /** The commit the base has on the remote now. */
  baseCommit: string;
  commit: string;
  /** Every file of the change, as `git diff --name-status` writes it, whatever the `path` asked for. */
  files: string[];
  diff: string;
  /** Where the next piece starts; null in the last one. */
  next: number | null;
}

/** An answer larger than this is cut by the agent's own limit, without saying what is missing. */
export const PIECE = 40_000;

export interface DiffRequest {
  commit: string;
  path?: string | undefined;
  from?: number | undefined;
}

/** Ends a piece at the end of a line, when it has one. */
function pieceEnd(text: string, from: number): number {
  if (text.length <= from + PIECE) return text.length;
  const end = text.lastIndexOf('\n', from + PIECE - 1) + 1;
  return end > from ? end : from + PIECE;
}

export async function branchDiff({ git, target, branch }: RepoContext, { commit, path, from = 0 }: DiffRequest): Promise<BranchDiff> {
  const heads = await fetchHeads(git, await resolveAddress(git, target, 'fetch'), target.base, branch);
  const tips = [await localTip(git, branch), heads.branch].filter((tip) => tip !== undefined);
  let known = false;
  for (const tip of tips) known ||= HASH.test(commit) && (await isAncestor(git, commit, tip));
  if (!known) throw new RepoError('repo.notInBranch', { commit, branch });
  const range = `${heads.base}...${commit}`;
  const names = await git.run([...DIFF_ARGS, '--name-status', range, '--']);
  const text = await git.run([...DIFF_ARGS, range, '--', ...(path === undefined ? [] : [path])]);
  const end = pieceEnd(text, from);
  return { branch, baseCommit: heads.base, commit, files: names.split('\n').filter((line) => line !== ''), diff: text.slice(from, end), next: end < text.length ? end : null };
}
