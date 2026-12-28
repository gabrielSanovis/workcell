import assert from 'node:assert/strict';
import type { ItemCode, ItemPullRequest } from '../board/code.js';
import { setLocale } from '../i18n/locale.js';
import { type Changed, changing, check, failing, fails, ready, T, withImpact } from '../testing/merge.js';
import { KEY, oneCommit, scenario } from '../testing/repository.js';

/** `merge_check` (docs/specs/009-repository-forge/contracts/merge.md): what the board says. Each condition fails alone, and all of them hold (SC-009). */

setLocale('en');

scenario('every condition holds: the report says what each one found, and the paths by level', async (p) => {
  const commit = await oneCommit(p);
  await ready(p, commit);
  const report = await check(p, commit);
  assert.deepEqual([report.ready, report.commit, report.baseCommit, report.paths], [true, commit, p.first, { low: ['src/a.ts'], medium: [], high: [] }]);
  assert.match(report.conditions[1]!.found, /published by review/);
}, withImpact());

scenario('the pull request: one that is over, a draft, another base, another head, or read before the review', async (p) => {
  const commit = await oneCommit(p);
  const cases: [Partial<ItemPullRequest>, RegExp][] = [
    [{ state: 'closed' }, /#57 is closed/], [{ state: 'merged' }, /#57 is merged/], [{ draft: true }, /is a draft/],
    [{ base: 'release' }, /goes to release/], [{ base: undefined as never }, /goes to -/],
    [{ headSha: p.first }, /another commit/], [{ readAt: T.review }, /before its review/],
  ];
  for (const [pr, why] of cases) {
    await ready(p, commit, { pr });
    await fails(p, commit, 'pullRequest', why);
  }
}, withImpact());

scenario('the review: none of this commit, or a way back in the last one', async (p) => {
  const commit = await oneCommit(p);
  await ready(p, commit, { review: { sha: p.first } });
  assert.deepEqual((await failing(p, commit)).map(([name]) => name), ['review', 'session'], 'without a review, nobody reviewed');
  await ready(p, commit, { review: { route: 'rework' } });
  await fails(p, commit, 'review', /sends it back \(rework\)/);
  const item = (await p.store.readItem<{ id: string; code: ItemCode }>(`jira-${KEY}`))!;
  const [back] = item.code.reviews;
  const clean = { ...back! };
  delete clean.route;
  await ready(p, commit, { code: { reviews: [back!, { ...clean, at: T.review }] } });
  assert.deepEqual(await failing(p, commit), [], 'the last review of the commit counts');
  await ready(p, commit, { code: { reviews: [clean, back!] } });
  await fails(p, commit, 'review', /rework/);
}, withImpact());

scenario('the session: the author, a copy, a subagent, the batch of another one, or not known', async (p) => {
  const commit = await oneCommit(p);
  const cases: [Changed, RegExp][] = [
    [{ review: { session: 's' } }, /also made the change/],
    [{ review: { session: 'd' }, code: { deliveries: [{ session: 'd' }] as never } }, /also made the change/],
    [{ review: { origin: 'fork' } }, /copy of a conversation/], [{ review: { origin: 'subagent' } }, /by a subagent/], [{ review: { origin: 'other-batch' } }, /outside the session/],
    [{ review: { origin: undefined as never } }, /does not say in which session the review/], [{ review: { session: '' } }, /does not say in which session the review/],
    [{ code: { deliveries: [{ session: '' }] as never } }, /opened or updated/], [{ code: { commits: [] } }, /did not make these commits/],
  ];
  for (const [changed, why] of cases) {
    await ready(p, commit, changed);
    await fails(p, commit, 'session', why);
  }
}, withImpact());

scenario('a commit by hand among the ones of the factory', async (p) => {
  await oneCommit(p);
  await p.write({ 'src/b.ts': 'by hand\n' });
  p.git(['commit', '--quiet', '-am', 'by hand']);
  const hand = p.git(['rev-parse', 'HEAD']);
  const last = await changing(p, { 'src/a.ts': 'again\n' });
  await ready(p, last);
  await fails(p, last, 'session', new RegExp(hand.slice(0, 12)));
}, withImpact());

scenario('the checks: none, of another commit, failing or not known', async (p) => {
  const commit = await oneCommit(p);
  const cases: [unknown, RegExp][] = [
    [undefined, /none read/], [{ sha: p.first, state: 'passing', failing: [] }, /none read/], [{ state: 'passing', failing: [] }, /not known to pass/],
    [{ sha: commit, state: 'failing', failing: ['test'] }, /failing \(test\)/], [{ sha: commit, state: 'pending', failing: [] }, /private repository/],
  ];
  for (const [checks, why] of cases) {
    await ready(p, commit, { code: { checks: checks as never } });
    await fails(p, commit, 'checks', why);
  }
}, withImpact());
