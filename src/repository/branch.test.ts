import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setLocale } from '../i18n/locale.js';
import { tRepo } from '../i18n/repository.js';
import { type BranchDiff, PIECE } from './diff.js';
import { plantGit, searchCurrentFolder } from '../testing/planted-git.js';
import { BRANCH, KEY, repositoryProject, scenario, refused, commitArgs, push, oneCommit, type Made } from '../testing/repository.js';

/** `factory-repo` against a bare repository in a folder: branch. After each test the remote has only the item's branch (SC-004). */

setLocale('en');

test('a git.exe in the root of the project is not the git that runs', { skip: process.platform !== 'win32' && 'only Windows looks in the current folder' }, async (t) => {
  const p = await repositoryProject(t);
  searchCurrentFolder(t);
  plantGit(p.top);
  assert.deepEqual(await p.ok('branch_status'), { branch: BRANCH, base: 'main', baseCommit: p.first, checkedOut: false, tip: null, ahead: 0, remote: null, clean: false });
});

scenario('a branch from start to push: only the asked file, with the trailers, and nothing else on the remote', async (p) => {
  assert.deepEqual(await p.ok('start_branch'), { branch: BRANCH, base: 'main', baseCommit: p.first, resumed: false });
  assert.equal(p.git(['branch', '--show-current']), BRANCH);
  await p.write({ 'src/a.ts': 'changed\n', 'src/b.ts': 'staged\n', 'src/new.ts': 'new\n', 'src/left.ts': 'left\n' });
  p.git(['add', 'src/b.ts']);
  const made = await p.ok<Made & { subject: string }>('commit', commitArgs(['src/a.ts', 'src/new.ts'], 'fix: a thing\n\nWhy.'));
  assert.deepEqual({ ...made, commit: '' }, { branch: BRANCH, commit: '', subject: 'fix: a thing', added: [], suspects: [] });
  assert.equal(p.git(['show', '-s', '--format=%B']), `fix: a thing\n\nWhy.\n\nFactory-Item: ${KEY}\nFactory-Station: implement\nFactory-Machine: implement@1.0.0`);
  assert.deepEqual(p.git(['show', '--name-only', '--format=']).split('\n'), ['src/a.ts', 'src/new.ts']);
  assert.equal(p.git(['status', '--porcelain']), 'M  src/b.ts\n?? src/left.ts', 'what was staged stays staged, and out');

  await p.record(made.commit);
  assert.deepEqual(await p.ok('push_branch', push(made.commit)), { branch: BRANCH, commit: made.commit, previous: null });
  assert.deepEqual(await p.ok('push_branch', push(made.commit)), { branch: BRANCH, commit: made.commit, previous: made.commit }, 'again: sends nothing');
  assert.equal(p.remoteRefs()[`refs/heads/${BRANCH}`], made.commit);
  assert.deepEqual(await p.ok('branch_status'), { branch: BRANCH, base: 'main', baseCommit: p.first, checkedOut: true, tip: made.commit, ahead: 1, remote: made.commit, clean: false });
});

scenario('start_branch resumes: here, on the remote, and what a person pushed by hand', async (p) => {
  const commit = await oneCommit(p);
  await p.ok('push_branch', push(commit));
  p.git(['checkout', '--quiet', 'main']);
  assert.equal((await p.ok<{ resumed: boolean }>('start_branch')).resumed, true);
  assert.equal(p.git(['branch', '--show-current']), BRANCH);
  const byHand = await p.elsewhere(BRANCH, { 'src/b.ts': 'by hand\n' });
  await p.write({ 'src/a.ts': 'in the middle\n' });
  await p.ok('start_branch');
  assert.equal(p.git(['rev-parse', 'HEAD']), commit, 'with changes, the branch checked out stays where it is');
  p.git(['checkout', '--quiet', 'src/a.ts']);
  await p.ok('start_branch');
  assert.equal(p.git(['rev-parse', 'HEAD']), byHand);
  p.git(['checkout', '--quiet', 'main']);
  p.git(['branch', '--quiet', '-D', BRANCH]);
  await p.ok('start_branch');
  assert.equal(p.git(['rev-parse', 'HEAD']), byHand, 'from the remote');
  // What the remote already has is not checked again.
  await p.write({ 'src/a.ts': 'on top\n' });
  const { commit: next } = await p.ok<Made>('commit', commitArgs(['src/a.ts']));
  await p.record(next);
  assert.equal((await p.ok<{ previous: string }>('push_branch', push(next))).previous, byHand);
});

scenario('start_branch refuses what it would have to discard or join, and changes nothing', async (p) => {
  await p.write({ 'src/a.ts': 'mine\n' });
  await refused(p, 'repo.dirtyTree', 'start_branch');
  p.git(['checkout', '--quiet', 'src/a.ts']);
  await p.write({ 'src/new.ts': 'mine\n' });
  await refused(p, 'repo.dirtyTree', 'start_branch');
  p.git(['clean', '-fdq']);
  assert.equal(p.git(['branch', '--show-current']), 'main');

  await p.ok('push_branch', push(await oneCommit(p)));
  await p.elsewhere(BRANCH, { 'src/b.ts': 'there\n' });
  await p.write({ 'src/a.ts': 'here\n' });
  const { commit } = await p.ok<Made>('commit', commitArgs(['src/a.ts']));
  await p.record(commit);
  await refused(p, 'repo.branchDiverged', 'push_branch', push(commit));
  p.git(['checkout', '--quiet', 'main']);
  await refused(p, 'repo.branchDiverged', 'start_branch');
  assert.equal(p.git(['branch', '--show-current']), 'main');
});

scenario('the base is the commit of the remote, whatever the local refs say', async (p) => {
  const moved = await p.elsewhere('main', { 'src/b.ts': 'newer\n' });
  p.git(['update-ref', 'refs/remotes/origin/main', p.first]);
  assert.equal((await p.ok<{ baseCommit: string }>('start_branch')).baseCommit, moved);
  assert.equal(p.git(['rev-parse', 'HEAD']), moved);
  assert.equal(p.git(['rev-parse', 'refs/remotes/origin/main']), p.first, 'no ref moved');
  assert.ok(!existsSync(join(p.top, '.git/FETCH_HEAD')));
});

scenario('the item: not on the board, a branch of another item, and the base as its branch', async (p) => {
  await refused(p, 'repo.noKey', 'start_branch', { issue: 'SHOP-99' });
  await p.addItem('SHOP-13', { branch: BRANCH.toUpperCase() });
  await refused(p, 'repo.branchTaken', 'start_branch');
  await p.addItem('SHOP-13', { branch: 'factory/other' });
  await p.addItem('SHOP-14', { branch: 'main' });
  await refused(p, 'repo.badBranch', 'start_branch', { issue: 'SHOP-14' });
  await p.addItem('SHOP-15', { branch: '--force' });
  await refused(p, 'repo.git', 'start_branch', { issue: 'SHOP-15' });
});

scenario('the remote does not answer, or does not have the base', async (p) => {
  const commit = await oneCommit(p);
  p.git(['remote', 'set-url', 'origin', `${p.remote.replace('/acme/', '/gone/acme/')}`]);
  for (const name of ['start_branch', 'branch_status']) await refused(p, 'repo.baseUnknown', name);
  await refused(p, 'repo.baseUnknown', 'push_branch', push(commit));
  p.git(['remote', 'set-url', 'origin', p.remote]);
  p.git(['update-ref', '-d', 'refs/heads/main'], p.remote);
  for (const name of ['start_branch', 'branch_status']) assert.ok((await refused(p, 'repo.baseUnknown', name)).includes(tRepo('repo.baseMissing')));
  p.git(['update-ref', 'refs/heads/main', p.first], p.remote);
});

test('a plant with no complete forge target has nothing to serve', async (t) => {
  for (const target of [{ kind: 'tracker' }, { remotes: undefined }, { base: '' }] as object[]) {
    const p = await repositoryProject(t, { target });
    await refused(p, 'repo.notConfigured', 'branch_status');
  }
});

scenario('branch_diff gives the change of a commit before any push, whole, by file and in pieces', async (p) => {
  const commit = await oneCommit(p);
  const whole = await p.ok<BranchDiff>('branch_diff', { commit });
  assert.deepEqual({ ...whole, diff: '' }, { branch: BRANCH, baseCommit: p.first, commit, files: ['M\tsrc/a.ts'], diff: '', next: null });
  assert.match(whole.diff, /^diff --git a\/src\/a\.ts b\/src\/a\.ts\n/);

  const line = `${'x'.repeat(99)}\n`;
  await p.write({ 'docs/long.md': line.repeat(1000), 'src/c.ts': 'c\n' });
  const { commit: next } = await p.ok<Made>('commit', commitArgs(['docs/long.md', 'src/c.ts']));
  const one = await p.ok<BranchDiff>('branch_diff', { commit: next, path: 'src/c.ts' });
  assert.deepEqual([one.files.length, one.next, /long\.md/.test(one.diff)], [3, null, false], 'the list has every file, the diff only the one asked for');
  let [text, from, pieces] = ['', 0 as number | null, 0];
  while (from !== null) {
    const piece: BranchDiff = await p.ok<BranchDiff>('branch_diff', { commit: next, from });
    assert.ok(piece.diff.length <= PIECE && piece.diff.endsWith('\n'));
    [text, from, pieces] = [text + piece.diff, piece.next, pieces + 1];
  }
  assert.ok(pieces > 2);
  assert.equal(text.trimEnd(), p.git(['diff', `${p.first}...${next}`]));
  assert.equal(p.git(['rev-parse', 'HEAD']), next, 'nothing moved');
});

scenario('branch_diff refuses what is not a commit of the item', async (p) => {
  await oneCommit(p);
  const other = await p.elsewhere('main', { 'src/b.ts': 'other\n' });
  for (const commit of [other, 'HEAD', '--output=src/a.ts', 'a'.repeat(40)]) await refused(p, 'repo.notInBranch', 'branch_diff', { commit });
});
