import { execFile } from 'node:child_process';
import { gitProgram } from '../util/git-program.js';
import type { BatchFinding } from './code.js';

/**
 * The lines of a change a review can comment on (spec 009, contracts/review.md): the forge refuses a
 * comment on a line that is not in the diff, so a finding there goes in the summary, and the board finds
 * it out before the person approves.
 */

/** Gives the diff of `base...commit`; it throws with git's message when the repository does not have one of them. */
export type DiffReader = (base: string, commit: string) => Promise<string>;

type Side = 'new' | 'old';
type Hunk = Record<Side, ReadonlySet<number>>;

/** Path of the file → the lines of each hunk. A file with a name git had to quote is not in it. */
export type DiffLines = ReadonlyMap<string, readonly Hunk[]>;

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** The path of a `---` or `+++` line; git ends one with spaces with a tab. */
function pathOf(line: string): string | undefined {
  const name = line.slice(4).replace(/\t$/, '');
  return name === '/dev/null' || name.startsWith('"') ? undefined : name.slice(2);
}

interface Cursor {
  hunk: { new: Set<number>; old: Set<number> };
  old: number;
  new: number;
  oldLeft: number;
  newLeft: number;
}

function startHunk(m: RegExpExecArray): Cursor {
  const count = (value: string | undefined): number => (value === undefined ? 1 : Number(value));
  return { hunk: { new: new Set(), old: new Set() }, old: Number(m[1]), new: Number(m[3]), oldLeft: count(m[2]), newLeft: count(m[4]) };
}

/** Goes over one line of a hunk. The new side has its context too; the old one, only what was removed. */
function step(cur: Cursor, mark: string | undefined): void {
  if (mark === '\\') return;
  if (mark !== '+') {
    if (mark === '-') cur.hunk.old.add(cur.old);
    cur.old++;
    cur.oldLeft--;
  }
  if (mark !== '-') {
    cur.hunk.new.add(cur.new);
    cur.new++;
    cur.newLeft--;
  }
}

/** Reads a unified diff. The counts of each hunk say where it ends: a removed `-- a/x` is not a header. */
export function parseDiff(text: string): DiffLines {
  const files = new Map<string, Hunk[]>();
  let names: Names = {};
  let cur: Cursor | undefined;
  for (const line of text.split('\n')) {
    if (cur && (cur.oldLeft > 0 || cur.newLeft > 0)) {
      step(cur, line[0]);
      continue;
    }
    const m = HUNK.exec(line);
    if (!m) {
      names = header(names, line);
      continue;
    }
    cur = startHunk(m);
    if (names.path !== undefined) files.set(names.path, [...(files.get(names.path) ?? []), cur.hunk]);
  }
  return files;
}

interface Names {
  old?: string | undefined;
  path?: string | undefined;
}

/** The names a line between hunks gives; a file that was removed has only the old one. */
function header(names: Names, line: string): Names {
  if (line.startsWith('diff --git ')) return {};
  if (line.startsWith('--- ')) return { old: pathOf(line) };
  if (line.startsWith('+++ ')) return { ...names, path: line === '+++ /dev/null' ? names.old : pathOf(line) };
  return names;
}

/** Whether the forge takes a comment there: the line, and the first one of a range, in the same hunk and side. */
export function inDiff(lines: DiffLines, { path, line, startLine = line, side = 'new' }: Pick<BatchFinding, 'path' | 'line' | 'startLine' | 'side'>): boolean {
  if (path === undefined || line === undefined) return false;
  return (lines.get(path) ?? []).some((hunk) => hunk[side].has(line) && hunk[side].has(startLine!));
}

/**
 * The options that make the output the same whatever the person's git configuration says, and as the forge
 * makes its own diff.
 */
export const DIFF_ARGS: readonly string[] = [
  '--no-replace-objects', '-c', 'core.quotePath=false', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-relative', '-M', '-U3',
  '--inter-hunk-context=0', '--diff-algorithm=myers', '--ignore-submodules=none', '--src-prefix=a/', '--dst-prefix=b/',
];
export const HASH = /^[0-9a-f]{40,64}$/;

/** Runs git in the project, by argument list and with nothing that points it at another repository. */
function runGit(root: string, env: NodeJS.ProcessEnv, args: string[], timeout: number): Promise<string> {
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !/^GIT_/i.test(name)));
  return new Promise((resolve, reject) => {
    const program = gitProgram(root, clean);
    if (program === undefined) {
      reject(new Error('spawn git ENOENT'));
      return;
    }
    execFile(program, args, { cwd: root, env: clean, timeout, maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message));
      else resolve(stdout);
    });
  });
}

/** `git diff` in the project. */
export function gitDiff(root: string, env: NodeJS.ProcessEnv = process.env): DiffReader {
  return async (base, commit) => {
    if (!HASH.test(base) || !HASH.test(commit)) throw new Error(`${base}...${commit}`);
    return runGit(root, env, [...DIFF_ARGS, `${base}...${commit}`, '--'], 60_000);
  };
}

/** Whether `commit` has `other` in its history. What git cannot tell, such as a commit nobody fetched, is no. */
export type ContainsCommit = (commit: string, other: string) => Promise<boolean>;

export function gitContains(root: string, env: NodeJS.ProcessEnv = process.env): ContainsCommit {
  return async (commit, other) => {
    if (!HASH.test(commit) || !HASH.test(other)) return false;
    return runGit(root, env, ['--no-replace-objects', 'merge-base', '--is-ancestor', other, commit], 10_000).then(() => true, () => false);
  };
}
