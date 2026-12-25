import { looksLikeSecret, hasKnownSecret } from '../config/secrets.js';
import { type Git, nulList } from './git.js';

/** What a commit carries: its paths, and the added lines that look like a secret (contracts/repository-server.md#secrets). */

/** A place in a commit: never the text that was found there. */
export interface Place {
  file: string;
  line: number;
}

export interface CommitContent {
  paths: string[];
  /** A known format of key, or the value of a key variable. */
  secrets: Place[];
  /** What only the general rule marks: for the station to look at. */
  suspects: Place[];
}

/** Where a secret in the text of the commit itself is said to be. */
export const MESSAGE_PLACE = 'commit message';

interface Added extends Place {
  text: string;
}

const fileOf = (header: string): string => {
  const path = header.slice('+++ '.length).replace(/^"(.*)"$/, '$1').replace(/\t$/, '');
  return path.replace(/^b\//, '');
};

/** The lines a patch adds. It counts the lines of each hunk: an added line may look like a header. */
export function addedLines(patch: string): Added[] {
  const out: Added[] = [];
  let file = '';
  let line = 0;
  let removed = 0;
  let added = 0;
  for (const text of patch.split('\n')) {
    if (removed > 0 && text.startsWith('-')) removed--;
    else if (added > 0 && text.startsWith('+')) {
      added--;
      out.push({ file, line: line++, text: text.slice(1) });
    } else if (text.startsWith('+++ ')) file = fileOf(text);
    else {
      const hunk = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
      if (hunk) [removed, line, added] = [Number(hunk[1] ?? 1), Number(hunk[2]), Number(hunk[3] ?? 1)];
    }
  }
  return out;
}

const places = (lines: Added[]): Place[] => lines.map(({ file, line }) => ({ file, line }));

export function findSecrets(lines: Added[], keyValues: readonly string[]): Pick<CommitContent, 'secrets' | 'suspects'> {
  const isSecret = ({ text }: Added): boolean => hasKnownSecret(text) || keyValues.some((value) => text.includes(value));
  const isSuspect = ({ text }: Added): boolean => text.split(/[\s"'`,;()<>{}[\]|]+/).some(looksLikeSecret);
  const secrets = lines.filter(isSecret);
  return { secrets: places(secrets), suspects: places(lines.filter((l) => !secrets.includes(l) && isSuspect(l))) };
}

/** The message as it is in the object: no configuration of the person changes it. */
export async function messageOf(git: Git, sha: string): Promise<string> {
  const raw = await git.run(['cat-file', 'commit', sha]);
  return raw.slice(raw.indexOf('\n\n') + 2);
}

// Against every parent, with no rename (a moved file counts in both paths) and no driver of the project.
const DIFF = ['diff-tree', '-r', '-m', '--root', '--no-commit-id', '--no-renames', '--ignore-submodules=none', '--no-ext-diff', '--no-textconv', '--no-color'];

export async function pathsOf(git: Git, sha: string): Promise<string[]> {
  return [...new Set(nulList(await git.run([...DIFF, '--name-only', '-z', sha])))];
}

export async function contentOf(git: Git, sha: string): Promise<CommitContent> {
  // `--text`: a file the project marks as binary is read too.
  const patch = await git.run([...DIFF, '-p', '-U0', '--text', '--src-prefix=a/', '--dst-prefix=b/', sha]);
  const message = (await messageOf(git, sha)).split('\n').map((text, i) => ({ file: MESSAGE_PLACE, line: i + 1, text }));
  return { paths: await pathsOf(git, sha), ...findSecrets([...message, ...addedLines(patch)], git.keyValues) };
}

/** The values of the factory's trailers in a message. */
export const trailers = (message: string, name: string): string[] => message.split(/\r?\n/).flatMap((line) => (line.toLowerCase().startsWith(`${name.toLowerCase()}:`) ? [line.slice(name.length + 1).trim()] : []));
