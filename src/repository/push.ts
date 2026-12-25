import { resolveAddress } from './address.js';
import { placesText } from './commit.js';
import { contentOf, messageOf, trailers } from './commits.js';
import type { RepoContext } from './context.js';
import { RepoError } from './error.js';
import { LONG_MS } from './git.js';
import { fetchHeads, hasCommit, isAncestor, localTip } from './remote.js';

export interface PushedBranch {
  branch: string;
  commit: string;
  /** What the remote's branch had before; null when it did not exist. */
  previous: string | null;
}

/** What the board knows: only a commit the factory made, for an item whose pull request is not over. */
function checkRecord({ item }: RepoContext, commit: string): void {
  const code = item.code;
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) || !code?.commits.some(({ sha }) => sha === commit)) throw new RepoError('repo.notRecorded', { commit });
  const state = code.pullRequest?.state;
  if (state !== undefined && state !== 'open') throw new RepoError('repo.pullRequestClosed', { state });
}

/** Each commit by itself: what a later one takes out is still sent. */
async function checkCommits({ git, key, isGuardFile }: RepoContext, commits: string[]): Promise<void> {
  const foreign: string[] = [];
  for (const sha of commits) {
    const items = trailers(await messageOf(git, sha), 'Factory-Item');
    if (items.length !== 1 || items[0] !== key) foreign.push(sha.slice(0, 12));
  }
  if (foreign.length > 0) throw new RepoError('repo.foreignCommit', { issue: key, commits: foreign.join(', ') });
  for (const sha of commits) {
    const { paths, secrets } = await contentOf(git, sha);
    const guards = paths.filter(isGuardFile);
    if (guards.length > 0) throw new RepoError('repo.guardFile', { files: guards.map((path) => `${path} (${sha.slice(0, 12)})`).join(', ') });
    if (secrets.length > 0) throw new RepoError('repo.secret', { places: `${placesText(secrets)} (${sha.slice(0, 12)})` });
  }
}

/**
 * The hook checked before; this process is the last one before the network and checks again (spec 009,
 * contracts/repository-server.md#push_branch).
 */
export async function pushBranch(ctx: RepoContext, commit: string): Promise<PushedBranch> {
  const { git, target, branch } = ctx;
  checkRecord(ctx, commit);
  const tip = await localTip(git, branch);
  if (tip === undefined || !(await hasCommit(git, commit)) || !(await isAncestor(git, commit, tip))) throw new RepoError('repo.notInBranch', { commit, branch });
  const address = await resolveAddress(git, target, 'push');
  const { base, branch: previous } = await fetchHeads(git, address, target.base, branch);
  if (previous === commit) return { branch, commit, previous };
  if (previous !== undefined && !(await isAncestor(git, previous, commit))) throw new RepoError('repo.branchDiverged', { branch });
  await checkCommits(ctx, (await git.run(['rev-list', '--reverse', commit, `^${previous ?? base}`])).split(/\r?\n/).filter((sha) => sha !== ''));
  // An empty `push.pushOption` clears the ones of the person's configuration, which some forges take as orders.
  await git.run(['-c', 'push.pushOption=', 'push', '--quiet', '--no-follow-tags', '--no-recurse-submodules', address, `${commit}:refs/heads/${branch}`], { timeoutMs: LONG_MS });
  return { branch, commit, previous: previous ?? null };
}
