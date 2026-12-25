import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setLocale } from '../i18n/locale.js';
import { BRANCH, KEY_VALUE, scenario, refused, commitArgs, hook, TOKEN, HEADER, type Made } from '../testing/repository.js';

/** `factory-repo` against a bare repository in a folder: commit. After each test the remote has only the item's branch (SC-004). */

setLocale('en');

scenario('a project in a folder of the repository: paths from the root, and its own guard files', async (p) => {
  await p.ok('start_branch');
  await p.write({ 'app/src/a.ts': 'changed\n', 'app/factory/factory.yaml': 'x\n', 'factory/other.txt': 'not the plant\n' });
  await refused(p, 'repo.guardFile', 'commit', commitArgs(['app']));
  await p.ok('commit', commitArgs(['app/src', 'factory/other.txt']));
}, { folder: 'app' });

scenario('commit refuses the wrong branch, station, message and paths', async (p) => {
  await p.write({ 'src/a.ts': 'changed\n' });
  await refused(p, 'repo.notOnBranch', 'commit', commitArgs(['src/a.ts']));
  p.git(['checkout', '--quiet', 'src/a.ts']);
  await p.ok('start_branch');
  await p.write({ 'src/a.ts': 'changed\n' });
  for (const station of ['review', 'nobody', 'constructor']) await refused(p, 'repo.unknownStation', 'commit', { ...commitArgs(['src/a.ts']), station });
  for (const message of ['x\n\nFactory-Item: SHOP-1', 'factory-machine: y']) await refused(p, 'repo.reservedTrailer', 'commit', commitArgs(['src/a.ts'], message));
  await refused(p, 'repo.emptyMessage', 'commit', commitArgs(['src/a.ts'], ' \n'));
  for (const path of ['', '.', './', '/', '../work/src/a.ts', 'src/../..', '/etc/passwd', 'src/\0a.ts']) await refused(p, 'repo.invalidPath', 'commit', commitArgs([path]));
  await refused(p, 'repo.invalidPath', 'commit', commitArgs([]));
  for (const path of ['src/b.ts', 'missing.ts', ':/', ':(glob)**', '*', '--all']) await refused(p, 'repo.nothingToCommit', 'commit', commitArgs([path]));
  assert.equal(p.git(['rev-parse', 'HEAD']), p.first);
});

scenario('commit takes a deleted and a moved file, odd names, and joins the trailers the message has', async (p) => {
  await p.ok('start_branch');
  p.git(['mv', 'src/a.ts', 'src/moved.ts']);
  p.git(['rm', '--quiet', 'src/b.ts']);
  await p.write({ 'src/ação [1].ts': 'x\n' });
  await p.ok('commit', commitArgs(['src'], 'fix: a thing\n\n# not a comment\n\nCo-Authored-By: Ana <ana@example.invalid>'));
  assert.equal(p.git(['status', '--porcelain']), '');
  assert.match(p.git(['show', '-s', '--format=%B']), /# not a comment\n\nCo-Authored-By: Ana <ana@example\.invalid>\nFactory-Item: SHOP-12\n/);
});

scenario('a guard file stays out: asked for, in a folder, and put in by a hook of the project', async (p) => {
  await p.ok('start_branch');
  await p.write({ '.claude/settings.json': '{}', '.claude/skills/factory-x/SKILL.md': 'x', '.claude/skills/mine/SKILL.md': 'x', '.mcp.json': '{}', 'src/a.ts': 'changed\n', 'factory/factory.yaml': 'other\n' });
  for (const path of ['.claude', '.claude/settings.json', '.mcp.json', 'factory', '.claude/skills']) await refused(p, 'repo.guardFile', 'commit', commitArgs(['src/a.ts', path]));
  await p.ok('commit', commitArgs(['.claude/skills/mine']));
  hook(p, 'pre-commit', 'git add .mcp.json');
  const before = p.git(['rev-parse', 'HEAD']);
  const text = await refused(p, 'repo.guardFile', 'commit', commitArgs(['src/a.ts']));
  assert.match(text, /\.mcp\.json/);
  assert.equal(p.git(['rev-parse', 'HEAD']), before, 'undone');
  assert.equal(readFileSync(join(p.top, 'src/a.ts'), 'utf8'), 'changed\n', 'the change stays');
  assert.match(p.git(['status', '--porcelain']), /^\?\? \.mcp\.json$/m);
});

scenario("the project's hooks run: a file one adds is listed, and one that refuses leaves everything as it was", async (p) => {
  await p.ok('start_branch');
  await p.write({ 'src/a.ts': 'changed\n', 'src/new.ts': 'new\n' });
  hook(p, 'pre-commit', 'echo "lint failed at https://ana:pass@example.invalid/x" >&2; exit 1');
  const text = await refused(p, 'repo.git', 'commit', commitArgs(['src/a.ts', 'src/new.ts']));
  assert.match(text, /lint failed/);
  assert.ok(!text.includes('ana:pass'));
  assert.equal(p.git(['status', '--porcelain']), 'M src/a.ts\n?? src/new.ts');
  hook(p, 'pre-commit', 'echo made > generated.txt; git add generated.txt');
  assert.deepEqual((await p.ok<Made>('commit', commitArgs(['src/a.ts']))).added, ['generated.txt']);
  hook(p, 'pre-commit', 'exit 0');
  hook(p, 'commit-msg', 'echo "fix: other" > "$1"');
  const before = p.git(['rev-parse', 'HEAD']);
  await refused(p, 'repo.foreignCommit', 'commit', commitArgs(['src/new.ts']));
  assert.equal(p.git(['rev-parse', 'HEAD']), before);
});

scenario('a secret in a file or in the message undoes the commit, and the answer has the place and not the value', async (p) => {
  await p.ok('start_branch');
  for (const [content, line] of [[`ok\nconst t = "${TOKEN}";\n`, 2], [`${HEADER}\n`, 1], [`x\ny\nz=${KEY_VALUE}\n`, 3]] as const) {
    await p.write({ 'src/a.ts': content });
    const text = await refused(p, 'repo.secret', 'commit', commitArgs(['src/a.ts']));
    assert.match(text, new RegExp(`src/a\\.ts:${line}\\b`));
    assert.ok(!text.includes(TOKEN) && !text.includes(KEY_VALUE));
    assert.equal(p.git(['rev-parse', 'HEAD']), p.first);
  }
  await p.write({ 'src/a.ts': `${TOKEN}\n`, '.gitattributes': '*.ts binary\n' });
  await refused(p, 'repo.secret', 'commit', commitArgs(['src/a.ts', '.gitattributes']));
  await p.write({ 'src/a.ts': 'fine\n' });
  assert.match(await refused(p, 'repo.secret', 'commit', commitArgs(['src/a.ts'], `fix: ${TOKEN}`)), /commit message:1/);
  const suspect = ['q7Rk2mZ9pL4x', 'T8vB3nW6yC1d'].join('');
  await p.write({ 'src/a.ts': `fine\nid: ${suspect}\n` });
  assert.deepEqual((await p.ok<Made>('commit', commitArgs(['src/a.ts']))).suspects, [{ file: 'src/a.ts', line: 2 }]);
});

scenario('two calls at once run one after the other', async (p) => {
  await p.ok('start_branch');
  await p.write({ 'src/a.ts': '1\n', 'src/b.ts': '2\n' });
  await Promise.all([p.ok('commit', commitArgs(['src/a.ts'])), p.ok('commit', commitArgs(['src/b.ts']))]);
  assert.equal(p.git(['rev-list', '--count', `${p.first}..HEAD`]), '2');
});

scenario('a hook of the project that makes a commit of its own: refused, and nothing is undone', async (p) => {
  await p.ok('start_branch');
  await p.write({ 'src/a.ts': 'changed\n' });
  hook(p, 'post-commit', 'seen="$(git rev-parse --git-dir)/seen"; [ -f "$seen" ] || { : > "$seen"; git commit --quiet --allow-empty -m "from the hook"; }');
  assert.match(await refused(p, 'repo.hookMoved', 'commit', commitArgs(['src/a.ts'])), new RegExp(BRANCH));
  assert.equal(p.git(['log', '--format=%s', `${p.first}..HEAD`]), 'from the hook\nfix: a thing');
});
