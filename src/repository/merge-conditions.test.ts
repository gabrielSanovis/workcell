import assert from 'node:assert/strict';
import type { ItemCode, ItemFinding, ItemPullRequest, ItemReport, Severity } from '../board/code.js';
import { setLocale } from '../i18n/locale.js';
import { type Changed, changing, check, failing, fails, ready, recorded, T, withImpact, withReport } from '../testing/merge.js';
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
    [{ state: 'closed' }, /#57 is closed/], [{ state: 'merged' }, /#57 is already merged into main/], [{ state: 'merged', base: 'release' }, /#57 was merged into release, and not into main/], [{ draft: true }, /is a draft/],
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

scenario('the review: a finding above low refuses it, even with no way back', async (p) => {
  const commit = await oneCommit(p);
  const finding = (id: string, severity: Severity): ItemFinding => ({ id, severity, path: 'src/a.ts', line: 1 });
  for (const severity of ['high', 'medium'] as const) {
    await ready(p, commit, { review: { findings: [finding('f1', 'low'), finding('f2', severity)] } });
    await fails(p, commit, 'review', new RegExp(`above low: f2 \\(${severity}\\)$`));
  }
  await ready(p, commit, { review: { findings: [finding('f1', 'low')] } });
  assert.deepEqual(await failing(p, commit), [], 'a low finding blocks nothing');
}, withImpact());

scenario('the report of qa: of this commit, after its review and with no way back, in a plant that has one', async (p) => {
  const commit = await oneCommit(p);
  const names = ['pullRequest', 'review', 'session', 'report', 'checks', 'impact', 'commits'];
  const [before, after] = ['2026-12-28T10:30:00.000Z', '2026-12-28T11:30:00.000Z'];
  const report = (at: string, more: Partial<ItemReport> = {}): ItemReport => ({ station: 'implement', session: 'tester', sha: commit, at, ...more });
  const cases: [ItemReport[] | undefined, RegExp | undefined][] = [
    [undefined, /has not published a report/],
    [[report(after, { sha: p.first })], /has not published a report/],
    [[report(after, { station: 'other' })], /has not published a report/],
    [[report(before)], /from before its last review/],
    [[report(T.review)], /from before its last review/],
    [[report(before), report(after, { route: 'defect' })], /sends it back \(defect\)/],
    [[report(before, { route: 'defect' }), report(after)], undefined],
  ];
  for (const [reports, why] of cases) {
    await ready(p, commit, { code: reports ? { reports } : {} });
    const failed = await failing(p, commit, names);
    assert.deepEqual(failed.map(([name]) => name), why ? ['report'] : [], JSON.stringify(failed));
    if (why) assert.match(failed[0]![1], why);
  }
}, withReport);

scenario('the reads: once the merge is on the board, the pull request and every part of the checks are read after it', async (p) => {
  const commit = await oneCommit(p);
  const [before, batch, after] = [T.read, '2026-12-28T13:00:00.000Z', '2026-12-28T14:00:00.000Z'];
  const role = (at: string) => ({ sha: commit, state: 'passing', failing: [], at, head: commit });
  const checks = { sha: commit, state: 'passing', failing: [], readAt: after };
  await ready(p, commit);
  assert.deepEqual(await failing(p, commit), [], 'before the batch, the reads after the review are enough');
  await recorded(p, commit, batch);
  const old = await failing(p, commit);
  assert.deepEqual(old.map(([name]) => name), ['pullRequest', 'checks']);
  for (const [, found] of old) assert.match(found, /before the batch of the merge/);
  await ready(p, commit, { pr: { readAt: after }, code: { checksRead: { checks: role(after), statuses: role(before) }, checks } as never });
  await recorded(p, commit, batch);
  await fails(p, commit, 'checks', /before the batch of the merge/);
  await ready(p, commit, { pr: { readAt: after }, code: { checksRead: { checks: role(after), statuses: role(after) }, checks } as never });
  await recorded(p, commit, batch);
  assert.deepEqual(await failing(p, commit), []);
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
