import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { tempDir, writeTree } from '../testing/fixtures.js';
import { plantGit, searchCurrentFolder } from '../testing/planted-git.js';
import { gitContains, gitDiff, inDiff, parseDiff } from './diff.js';

/** Where a finding has a place in the diff (spec 009, contracts/review.md). */

const DIFF = `diff --git a/a.ts b/a.ts
index 1..2 100644
--- a/a.ts
+++ b/a.ts
@@ -10,3 +10,3 @@ function x() {
 ten
--- a/not-a-header
+++ b/not-a-header
 twelve
@@ -40 +40,2 @@
 forty
+forty one
\\ No newline at end of file
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
--- a/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-one
-two
diff --git a/with space.ts b/with space.ts
--- a/with space.ts\t
+++ b/with space.ts\t
@@ -0,0 +1 @@
+one
`;

test('the lines of each hunk, by side', () => {
  const lines = parseDiff(DIFF);
  assert.deepEqual([...lines.keys()], ['a.ts', 'gone.ts', 'with space.ts']);
  const at = (path: string, line: number, startLine?: number, side?: 'old' | 'new') => inDiff(lines, { path, line, ...(startLine ? { startLine } : {}), ...(side ? { side } : {}) });
  assert.deepEqual([9, 10, 11, 12, 13].map((line) => at('a.ts', line)), [false, true, true, true, false]);
  assert.deepEqual([at('a.ts', 11, undefined, 'old'), at('a.ts', 10, undefined, 'old')], [true, false], 'the old side has only what was removed');
  assert.deepEqual([at('a.ts', 12, 10), at('a.ts', 41, 12)], [true, false], 'a range does not cross hunks');
  assert.deepEqual([at('gone.ts', 2, undefined, 'old'), at('gone.ts', 2), at('with space.ts', 1), at('other.ts', 1)], [true, false, true, false]);
  assert.equal(inDiff(lines, {}), false);
});

test('on Windows, a git.exe in the project is not the one that runs', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await tempDir(t);
  searchCurrentFolder(t);
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  const base = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'two');
  const commit = git('rev-parse', 'HEAD');
  plantGit(root);
  assert.equal(await gitDiff(root)(base, commit), '');
  assert.equal(await gitContains(root)(commit, base), true);
  // With no git at all, it fails as git does.
  const none = { ...process.env, PATH: root, Path: root };
  await assert.rejects(gitDiff(root, none)(base, commit), /git ENOENT/);
  assert.equal(await gitContains(root, none)(commit, base), false);
});

test('git gives the change since the two parted, whatever the configuration of the person', async (t) => {
  const root = await tempDir(t);
  const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'diff.noprefix', 'true');
  git('config', 'diff.context', '0');
  const commit = async (files: Record<string, string>): Promise<string> => {
    await writeTree(root, files);
    git('add', '.');
    git('commit', '-qm', 'c');
    return git('rev-parse', 'HEAD');
  };
  const base = await commit({ 'ação.ts': 'a\nb\nc\n' });
  const change = await commit({ 'ação.ts': 'a\nB\nc\n' });
  git('checkout', '-q', base);
  const later = await commit({ 'other.ts': 'x\n' });
  const lines = parseDiff(await gitDiff(root, { ...process.env, GIT_DIR: join(root, 'nowhere') })(later, change));
  assert.deepEqual([...lines.keys()], ['ação.ts']);
  assert.ok(inDiff(lines, { path: 'ação.ts', line: 3 }), 'with three lines of context');
  await assert.rejects(gitDiff(root)(base, '--output=x'));
  await assert.rejects(gitDiff(root)(base, 'f'.repeat(40)));

  const contains = gitContains(root, { ...process.env, GIT_DIR: join(root, 'nowhere') });
  const pairs: [string, string][] = [[change, base], [base, base], [base, change], [change, later], [change, 'f'.repeat(40)], [change, '--help']];
  assert.deepEqual(await Promise.all(pairs.map(([commit, other]) => contains(commit, other))), [true, true, false, false, false, false]);
});
