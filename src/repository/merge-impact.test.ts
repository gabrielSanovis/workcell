import assert from 'node:assert/strict';
import { MANIFEST_FILE } from '../board/config.js';
import { setLocale } from '../i18n/locale.js';
import { changing, check, failing, fails, ready, withImpact } from '../testing/merge.js';
import { BRANCH, commitArgs, type Made, oneCommit, scenario } from '../testing/repository.js';

/** `merge_check` (docs/specs/009-repository-forge/contracts/merge.md#impact): what git says of the change (SC-009). */

setLocale('en');

scenario('the impact: medium, high, without a level, a pipeline, and a file moved out of its level', async (p) => {
  await oneCommit(p);
  const start = p.git(['rev-parse', 'HEAD']);
  for (const [path, level] of [['src/api/x.ts', 'medium'], ['src/api/keys/x.ts', 'high'], ['README.md', 'high'], ['.ci/build.yml', 'high']] as const) {
    p.git(['reset', '--quiet', '--hard', start]);
    const commit = await changing(p, { [path]: 'x\n' });
    await ready(p, commit);
    await fails(p, commit, 'impact', new RegExp(`${level}: ${path.replaceAll('.', '\\.')}`));
    assert.deepEqual((await check(p, commit)).paths![level], [path]);
  }
  // From a folder with no level to one that is low: the place it left counts.
  p.git(['reset', '--quiet', '--hard', start]);
  await p.elsewhere('main', { 'legacy/x.ts': 'a file with some lines\nto be moved\n' });
  p.git(['fetch', '--quiet', 'origin']);
  p.git(['checkout', '--quiet', '-B', BRANCH, 'origin/main']);
  p.git(['mv', 'legacy/x.ts', 'src/x.ts']);
  p.git(['commit', '--quiet', '-m', 'move']);
  const moved = p.git(['rev-parse', 'HEAD']);
  await p.record(moved);
  await ready(p, moved);
  await fails(p, moved, 'impact', /high: legacy\/x\.ts/);
}, withImpact({ ci: ['.ci/**'] }));

scenario('a file of the factory is high, whatever its level', async (p) => {
  await oneCommit(p);
  await p.write({ 'factory/factory.yaml': 'name: other\n' });
  p.git(['commit', '--quiet', '-am', 'by hand']);
  const commit = p.git(['rev-parse', 'HEAD']);
  await p.record(commit);
  await ready(p, commit);
  await fails(p, commit, 'impact', /high: factory\/factory\.yaml/);
}, withImpact());

scenario('the levels are the ones of the base on the remote, and not the ones here', async (p) => {
  const commit = await oneCommit(p);
  await ready(p, commit);
  assert.deepEqual((await failing(p, commit)).map(([name]) => name), ['impact'], 'the base has no levels');
  // The copy here says that everything is low.
  const manifest = JSON.parse(p.git(['show', `HEAD:${MANIFEST_FILE}`])) as { targets: { code: { impact?: unknown } } };
  manifest.targets.code.impact = { low: ['**'] };
  await p.write({ [MANIFEST_FILE]: JSON.stringify(manifest) });
  await fails(p, commit, 'impact', /has no level of impact/);
  // The base has them, in a shape nobody can read.
  await p.elsewhere('main', { [MANIFEST_FILE]: JSON.stringify({ targets: { code: { ...manifest.targets.code, impact: { low: 'src/**' } } } }) });
  await fails(p, commit, 'impact', /has no level of impact/);
  await p.elsewhere('main', { [MANIFEST_FILE]: JSON.stringify(manifest) });
  assert.deepEqual(await failing(p, commit), [], 'and now they are there');
});

scenario('the commits: one that is not here, and one that changes nothing', async (p) => {
  const commit = await oneCommit(p);
  const other = 'f'.repeat(40);
  await ready(p, other);
  const missing = await failing(p, other);
  assert.deepEqual(missing.map(([name]) => name), ['session', 'impact', 'commits'], 'without the change, nothing about it is known');
  assert.match(missing[2]![1], /is not here/);
  // A ref here on the commit of the pull request says nothing: the base is asked of the remote.
  p.git(['update-ref', 'refs/remotes/origin/main', commit]);
  p.git(['branch', '--force', 'main', commit]);
  await ready(p, commit);
  assert.deepEqual(await failing(p, commit), []);
  await ready(p, p.first);
  const empty = await failing(p, p.first);
  assert.match(empty.at(-1)![1], /no change against the base/);
}, withImpact());

scenario('a remote that does not answer: nothing about the change is known', async (p) => {
  const commit = await oneCommit(p);
  await ready(p, commit);
  p.git(['remote', 'set-url', 'origin', p.remote.replace('shop.git', 'gone.git')]);
  const failed = await failing(p, commit);
  assert.deepEqual(failed.map(([name]) => name), ['session', 'impact', 'commits']);
  assert.equal((await check(p, commit)).baseCommit, null);
  p.git(['remote', 'set-url', 'origin', p.remote]);
}, withImpact());

scenario('a project in a folder of the repository: its files of the factory, and its manifest at the base', async (p) => {
  await p.ok('start_branch');
  await p.write({ 'app/src/a.ts': 'changed\n' });
  const { commit } = await p.ok<Made>('commit', commitArgs(['app/src/a.ts']));
  await p.record(commit);
  await ready(p, commit);
  assert.deepEqual(await failing(p, commit), []);
}, { folder: 'app', target: { impact: { low: ['app/**'] } } });
