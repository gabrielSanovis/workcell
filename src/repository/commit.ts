import { contentOf, messageOf, type Place, trailers } from './commits.js';
import type { RepoContext } from './context.js';
import { RepoError } from './error.js';
import { type Git, LONG_MS, nulList } from './git.js';
import { currentBranch } from './remote.js';

export interface CommitInput {
  station: string;
  message: string;
  paths: string[];
}

export interface MadeCommit {
  branch: string;
  commit: string;
  subject: string;
  /** Files outside `paths` that a git hook of the project put in the commit. */
  added: string[];
  /** Added lines that may be a secret. */
  suspects: Place[];
}

const FROM_INPUT = ['--pathspec-from-file=-', '--pathspec-file-nul'];
const input = (files: readonly string[]): string => files.map((file) => `${file}\0`).join('');
export const placesText = (places: readonly Place[]): string => places.slice(0, 20).map(({ file, line }) => `${file}:${line}`).join(', ');

/** A path relative to the repository's root, with `/`; the root itself is "everything", which is not an option. */
export function cleanPath(path: string, platform: NodeJS.Platform = process.platform): string {
  const slashed = platform === 'win32' ? path.replaceAll('\\', '/') : path;
  const parts = slashed.split('/').filter((part) => part !== '' && part !== '.');
  const outside = slashed.startsWith('/') || parts.includes('..') || slashed.includes('\0') || (platform === 'win32' && /^[a-z]:/i.test(slashed));
  if (outside || parts.length === 0) throw new RepoError('repo.invalidPath', { path: JSON.stringify(path) });
  return parts.join('/');
}

/** The message with the factory's trailers, in the block of trailers it already has, if any. */
export function withTrailers(message: string, values: Record<string, string>): string {
  const text = message.trim();
  if (text === '') throw new RepoError('repo.emptyMessage');
  if (/^factory-/im.test(text)) throw new RepoError('repo.reservedTrailer');
  const paragraphs = text.split(/\r?\n[ \t]*\r?\n/);
  const joins = paragraphs.length > 1 && paragraphs.at(-1)!.split(/\r?\n/).every((line) => /^[A-Za-z][A-Za-z0-9-]*: /.test(line));
  return `${text}${joins ? '\n' : '\n\n'}${Object.entries(values).map(([name, value]) => `${name}: ${value}`).join('\n')}\n`;
}

interface Changes {
  files: string[];
  /** The ones git does not know yet. */
  untracked: string[];
}

async function changesIn(git: Git, paths: string[]): Promise<Changes> {
  const entries = nulList(await git.run(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', '--ignore-submodules=none', '--', ...paths]));
  const files = entries.map((entry) => entry.slice(3));
  return { files, untracked: entries.filter((entry) => entry.startsWith('??')).map((entry) => entry.slice(3)) };
}

/** The index goes back to HEAD in these files, and the files stay as they are. */
const unstage = (git: Git, files: readonly string[]): Promise<unknown> => (files.length === 0 ? Promise.resolve() : git.run(['reset', '--quiet', ...FROM_INPUT], { input: input(files) }));

/** Only `files`: what the shell had staged stays staged, and out. The project's own git hooks run. */
async function makeCommit(git: Git, message: string, { files, untracked }: Changes): Promise<void> {
  try {
    // `--only` takes files git knows.
    if (untracked.length > 0) await git.run(['add', '--intent-to-add', ...FROM_INPUT], { input: input(untracked) });
    await git.run(['commit', '--quiet', '--only', '--no-status', '--cleanup=whitespace', '-m', message, ...FROM_INPUT], { input: input(files), timeoutMs: LONG_MS });
  } catch (e) {
    await unstage(git, untracked);
    throw e;
  }
}

const refuseGuards = (files: string[], isGuardFile: (path: string) => boolean): void => {
  const guards = files.filter(isGuardFile);
  if (guards.length > 0) throw new RepoError('repo.guardFile', { files: guards.join(', ') });
};

function stationTrailers({ stations, target }: RepoContext, id: string): Record<string, string> {
  const station = Object.hasOwn(stations, id) ? stations[id] : undefined;
  if (!station?.tools.includes(`mcp__${target.gitServer}__commit`)) throw new RepoError('repo.unknownStation', { station: id });
  return { 'Factory-Station': id, 'Factory-Machine': `${station.machine}@${station.version}` };
}

/** Looks at the commit as it was made: a git hook of the project may have staged more, or changed the message. */
async function checkMade({ git, key, isGuardFile }: RepoContext, sha: string, asked: string[]): Promise<Omit<MadeCommit, 'branch'>> {
  const { paths, secrets, suspects } = await contentOf(git, sha);
  refuseGuards(paths, isGuardFile);
  if (secrets.length > 0) throw new RepoError('repo.secret', { places: placesText(secrets) });
  const message = await messageOf(git, sha);
  const items = trailers(message, 'Factory-Item');
  if (items.length !== 1 || items[0] !== key) throw new RepoError('repo.foreignCommit', { issue: key, commits: sha });
  return { commit: sha, subject: message.split('\n')[0]!, added: paths.filter((path) => !asked.includes(path)), suspects };
}

export async function commit(ctx: RepoContext, { station, message, paths }: CommitInput): Promise<MadeCommit> {
  const { git, branch, key } = ctx;
  const text = withTrailers(message, { 'Factory-Item': key, ...stationTrailers(ctx, station) });
  if (paths.length === 0) throw new RepoError('repo.invalidPath', { path: '[]' });
  const wanted = paths.map((path) => cleanPath(path));
  if ((await currentBranch(git)) !== branch) throw new RepoError('repo.notOnBranch', { branch });
  const changes = await changesIn(git, wanted);
  if (changes.files.length === 0) throw new RepoError('repo.nothingToCommit', { paths: wanted.join(', ') });
  refuseGuards(changes.files, ctx.isGuardFile);

  const before = (await git.run(['rev-parse', 'HEAD'])).trim();
  await makeCommit(git, text, changes);
  const [sha = '', ...parents] = (await git.run(['rev-list', '--parents', '-1', 'HEAD'])).trim().split(' ');
  if (parents.length !== 1 || parents[0] !== before || (await currentBranch(git)) !== branch) throw new RepoError('repo.hookMoved', { branch });
  try {
    return { branch, ...(await checkMade(ctx, sha, changes.files)) };
  } catch (e) {
    // Undone only if it is still the last one; the changes stay in the files.
    const files = nulList(await git.run(['diff-tree', '-r', '--no-commit-id', '--no-renames', '--name-only', '-z', sha]));
    await git.run(['update-ref', '-m', 'factory-repo undoes a refused commit', 'HEAD', before, sha]);
    await unstage(git, files);
    throw e;
  }
}
