import { tRepo } from '../i18n/repository.js';
import { RepoError } from './error.js';
import { type Git, LONG_MS } from './git.js';

/** What the remote has now, asked of the checked address: a local ref is something a command can move. */
export interface RemoteHeads {
  base: string;
  /** The item's branch; absent when the remote does not have it. */
  branch?: string;
}

const isHash = (text: string): boolean => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(text);

export async function remoteHeads(git: Git, address: string, base: string, branch: string): Promise<RemoteHeads> {
  const refs = [`refs/heads/${base}`, `refs/heads/${branch}`];
  const { code, stdout, stderr } = await git.try(['ls-remote', '--refs', address, ...refs], { timeoutMs: LONG_MS });
  if (code !== 0) throw new RepoError('repo.baseUnknown', { base, detail: git.clean(stderr.trim()) });
  // ls-remote compares the end of each name, so another ref may come too.
  const heads = new Map(stdout.split(/\r?\n/).map((line) => [line.split('\t')[1], line.split('\t')[0]!]));
  const [baseCommit, branchCommit] = refs.map((ref) => heads.get(ref));
  if (baseCommit === undefined || !isHash(baseCommit)) throw new RepoError('repo.baseUnknown', { base, detail: tRepo('repo.baseMissing') });
  return { base: baseCommit, ...(branchCommit === undefined ? {} : { branch: branchCommit }) };
}

export const hasCommit = async (git: Git, sha: string): Promise<boolean> => (await git.try(['cat-file', '-e', `${sha}^{commit}`])).code === 0;

/** Brings the commits of the heads here, without moving or writing any ref. */
export async function fetchHeads(git: Git, address: string, base: string, branch: string): Promise<RemoteHeads> {
  for (let attempt = 0; ; attempt++) {
    const heads = await remoteHeads(git, address, base, branch);
    const wanted = [[base, heads.base], ...(heads.branch === undefined ? [] : [[branch, heads.branch]])] as [string, string][];
    const missing: string[] = [];
    for (const [name, sha] of wanted) if (!(await hasCommit(git, sha))) missing.push(name);
    if (missing.length === 0) return heads;
    // A branch may move between the question and the fetch: then it asks again.
    if (attempt >= 3) throw new RepoError('repo.baseUnknown', { base, detail: missing.join(', ') });
    await git.run(['fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', address, ...missing.map((name) => `refs/heads/${name}`)], { timeoutMs: LONG_MS });
  }
}

export const isAncestor = async (git: Git, older: string, newer: string): Promise<boolean> => (await git.try(['merge-base', '--is-ancestor', older, newer])).code === 0;

export async function localTip(git: Git, branch: string): Promise<string | undefined> {
  const { code, stdout } = await git.try(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  return code === 0 ? stdout.trim() : undefined;
}

/** The branch checked out, or undefined with a detached HEAD. */
export async function currentBranch(git: Git): Promise<string | undefined> {
  const { code, stdout } = await git.try(['symbolic-ref', '--quiet', 'HEAD']);
  return code === 0 ? stdout.trim().replace(/^refs\/heads\//, '') : undefined;
}
