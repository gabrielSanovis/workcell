import { repositoryOfAddress } from '../tracker/address.js';
import { RepoError } from './error.js';
import { type Git, nulList } from './git.js';

/**
 * Where a push or a fetch goes: the one address of `origin`, checked to be the target's repository and to
 * be one that git does not send elsewhere (spec 009, contracts/repository-server.md#the-address).
 */

const REMOTE = 'origin';

/** `user:password@`, or a token alone in place of the user of an HTTP address; `git@` of SSH is no credential. */
function hasCredential(address: string): boolean {
  const user = /^([a-z][a-z0-9+.-]*):\/\/([^/@]+)@/i.exec(address);
  if (!user) return false;
  return user[2]!.includes(':') || /^https?$/i.test(user[1]!);
}

/** git's effective configuration, of every scope and with the included files. */
async function configEntries(git: Git, pattern: string): Promise<{ key: string; value: string }[]> {
  // Exit code 1 is "nothing matches".
  const { code, stdout, stderr } = await git.try(['config', '--includes', '--null', '--get-regexp', pattern]);
  if (code !== 0 && code !== 1) throw new RepoError('repo.git', { message: git.clean(stderr.trim()) });
  return nulList(stdout).map((entry) => {
    const at = entry.indexOf('\n');
    return at < 0 ? { key: entry, value: '' } : { key: entry.slice(0, at), value: entry.slice(at + 1) };
  });
}

/** Git rewrites an address given on the command line too, and reads it first as the name of a remote. */
async function isRewritten(git: Git, address: string): Promise<boolean> {
  const rules = await configEntries(git, '^url\\..*\\.(insteadof|pushinsteadof)$');
  if (rules.some(({ value }) => address.startsWith(value))) return true;
  // `remote.<name>.<key>`: the name may have dots.
  const remotes = await configEntries(git, '^remote\\.');
  return remotes.some(({ key }) => key.slice('remote.'.length, key.lastIndexOf('.')) === address);
}

async function originAddresses(git: Git, use: 'fetch' | 'push'): Promise<string[]> {
  const { code, stdout } = await git.try(['remote', 'get-url', ...(use === 'push' ? ['--push'] : []), '--all', REMOTE]);
  return code === 0 ? stdout.split(/\r?\n/).filter((line) => line !== '') : [];
}

export async function resolveAddress(git: Git, target: { repository: string; remotes: readonly string[] }, use: 'fetch' | 'push'): Promise<string> {
  const addresses = await originAddresses(git, use);
  // Before anything that would put the address in a message.
  if (addresses.some(hasCredential)) throw new RepoError('repo.credentialInRemote');
  const [address] = addresses;
  const found = address === undefined ? undefined : repositoryOfAddress(target.remotes, address);
  if (address === undefined || addresses.length > 1 || found?.toLowerCase() !== target.repository.toLowerCase()) {
    throw new RepoError('repo.remoteMismatch', { repository: target.repository, addresses: git.clean(addresses.join(', ')) || '-' });
  }
  if (await isRewritten(git, address)) throw new RepoError('repo.addressRewritten', { address });
  return address;
}
