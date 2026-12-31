import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markSyncedByTool } from '../board/commands.js';
import { readBoardConfig } from '../board/config.js';
import type { MergeReport } from '../repository/merge-conditions.js';
import { denied, gitTool, ITEM, KEY, reviewLote } from '../testing/forge-session.js';
import { ACME_KIND, brief, described, flowOf, GITHUB_KIND, qaReport, sdlcSession, type SdlcSession } from '../testing/sdlc.js';

/**
 * `implement`, `handoff`, `review`, `qa` and `merge` of `presets/sdlc`, end to end and with no network (spec 009, SC-006): the hook decides
 * each call, git runs for real against a folder, and the forge is a fake one. The same test runs with a
 * forge that comes from the preset (SC-007): only the adapter changes.
 */

type Session = SdlcSession;

const STAMP = /aval de Ana \(conversa\)/;
const write = (op: string, attrs: string, fields: string): string => `<write op="${op}" issue="${KEY}"${attrs}>${fields}</write>`;
const comment = (html: string): string => `<field name="comment">${html}</field>`;
const toReady = `<write op="transition_issue" issue="${KEY}" state="ready" />`;

for (const kind of [GITHUB_KIND, ACME_KIND]) {
  const { deliver, begin, pushed, implemented, handedOff, tested } = flowOf(kind);
  const routeOf = async (p: Session): Promise<string | undefined> => (await p.item()).code!.reviews?.at(-1)?.route;

  test(`${kind.name}: a ticket goes to a draft pull request, its description, a review, a rework, a second review, the test and the merge`, async (t) => {
    const p = await sdlcSession(t, kind);
    p.forge.checks = [{ name: 'test', ok: true }];
    const first = await implemented(p);
    assert.equal((await p.item()).state, 'change');
    assert.deepEqual(p.forge.pulls.map(({ draft, state, branch }) => ({ draft, state, branch })), [{ draft: true, state: 'open', branch: 'factory/shop-12' }]);
    assert.match(p.forge.pull.body, STAMP);
    assert.ok(p.forge.pull.body.includes(first), 'the text says which commit it delivers');

    const byImplement = p.forge.pull.body;
    await handedOff(p, first);
    const partOf = (station: string): string => new RegExp(`<!-- workcell:${station}:begin -->[^]*<!-- workcell:${station}:end -->`).exec(p.forge.pull.body)?.[0] ?? '';
    assert.ok(byImplement.includes(partOf('implement')) && partOf('implement') !== '', 'the part of implement stays as it was');
    assert.match(partOf('handoff'), /src\/login\.ts trims it/);
    assert.match(partOf('handoff'), STAMP);
    assert.equal(p.forge.conversation.length, 1);
    assert.match(p.forge.conversation[0]!, new RegExp(`at ${first}: paste`));
    assert.match(p.forge.conversation[0]!, STAMP);

    await begin(p, 'review');
    await p.readAll();
    assert.deepEqual([(await p.item()).code!.checks!.sha, (await p.item()).code!.checks!.state], [first, 'passing']);
    assert.equal(await deliver(p, 'review', reviewLote(first)), 1, 'one question for the whole review');
    assert.deepEqual([(await p.item()).state, await routeOf(p)], ['review-report', 'rework']);
    const [review] = p.forge.reviews;
    assert.deepEqual([p.forge.reviews.length, review!.state, review!.commit, review!.comments.length], [1, 'COMMENTED', first, 2]);
    assert.match(review!.body, STAMP);
    if (kind.steps) for (const found of review!.comments) assert.match(found.body, STAMP);

    // The rework: one finding fixed, the other one answered.
    await begin(p, 'implement');
    await p.readAll();
    const second = await pushed(p, 'const a = 1;\nconst b = 20;\nconst c = 3;\n');
    const [fixed, kept] = review!.comments;
    await deliver(p, 'implement', [
      write('reply_review_comment', ` to="${fixed!.id}"`, comment('<p>Fixed in src/login.ts.</p>')),
      write('reply_review_comment', ` to="${kept!.id}"`, comment('<p>It stays: the ticket asks for it.</p>')),
      write('update_pull_request', ` commit="${second}"`, '<field name="description"><p>Trims the email, and checks it.</p></field>'),
    ].join(''));
    assert.equal((await p.item()).state, 'change');
    assert.deepEqual([p.forge.pulls.length, p.forge.head()], [1, second]);
    assert.ok(partOf('implement').includes(second) && !partOf('implement').includes(first));
    assert.ok(partOf('handoff').includes(first), 'only handoff rewrites its part, so it is of the old commit until then');
    await handedOff(p, second, 'An email pasted with spaces is accepted, and checked. src/login.ts does both.');
    assert.ok(!p.forge.pull.body.includes(first) && p.forge.pull.body.split('workcell:handoff:begin').length === 2);

    await begin(p, 'review');
    await p.readAll();
    await deliver(p, 'review', write('submit_review', ` commit="${second}"`, comment('<p>Both findings are solved.</p>')));
    assert.deepEqual([(await p.item()).state, await routeOf(p)], ['review-report', undefined]);
    assert.deepEqual([p.forge.pull.state, p.forge.pull.draft], ['open', true], 'nothing takes it out of a draft');
    assert.equal(p.git('rev-parse', 'origin/main'), p.git('rev-parse', 'main'), 'nothing went to the base');

    // The merge: refused without the report of qa and while it is a draft, and then a question, always.
    await begin(p, 'merge');
    await p.readAll();
    const check = async (): Promise<MergeReport> => JSON.parse((await p.call(gitTool('merge_check'), { issue: KEY, commit: second })).text) as MergeReport;
    const failing = async (): Promise<string[]> => (await check()).conditions.filter((c) => !c.holds).map((c) => c.condition);
    assert.deepEqual(await failing(), ['pullRequest', 'report']);
    await tested(p, second);
    assert.equal((await p.item()).state, 'qa-report');
    assert.match(p.forge.conversation.at(-1)!, STAMP);
    await begin(p, 'merge');
    await p.readAll();
    assert.deepEqual(await failing(), ['pullRequest']);
    p.forge.pull.draft = false;
    await p.readAll();
    assert.deepEqual([(await check()).ready, (await check()).paths!.low], [true, ['src/login.ts']]);
    assert.equal(await deliver(p, 'merge', `<write op="merge" issue="${KEY}" commit="${second}" />`), 1, 'one question');
    assert.deepEqual([p.forge.pull.state, (await p.item()).state], ['merged', 'merged']);
  });

  test(`${kind.name}: a review that finds only the text wrong goes back to handoff, and the commit stays`, async (t) => {
    const p = await sdlcSession(t, kind);
    const commit = await implemented(p);
    await handedOff(p, commit, 'Refuses the email.');
    await begin(p, 'review');
    await p.readAll();
    const wrong = '<p>The text says the email is refused, and the diff accepts it.</p><p>route: redescribe</p>';
    await deliver(p, 'review', write('submit_review', ` commit="${commit}"`, comment(wrong)));
    assert.deepEqual([(await p.item()).state, await routeOf(p)], ['review-report', 'redescribe']);

    // The brief for QA was right: only the description goes again.
    await begin(p, 'handoff');
    await p.readAll();
    assert.equal(await deliver(p, 'handoff', described(commit)), 1);
    assert.deepEqual([(await p.item()).state, p.forge.head(), p.forge.conversation.length], ['pr-description', commit, 1]);
    assert.ok(!p.forge.pull.body.includes('Refuses the email.'));

    // The same commit is reviewed again, now with nothing to send back.
    await begin(p, 'review');
    await p.readAll();
    await deliver(p, 'review', write('submit_review', ` commit="${commit}"`, comment('<p>The text says what the diff does.</p>')));
    assert.deepEqual([(await p.item()).state, await routeOf(p)], ['review-report', undefined]);
  });

  test(`${kind.name}: qa tests what the review let through, and sends a defect to implement and a wrong text to handoff`, async (t) => {
    const p = await sdlcSession(t, kind);
    const commit = await implemented(p);
    await handedOff(p, commit);
    const review = async (sha: string, text: string): Promise<void> => {
      await begin(p, 'review');
      await p.readAll();
      await deliver(p, 'review', write('submit_review', ` commit="${sha}"`, comment(text)));
    };
    const reports = async () => (await p.item()).code!.reports!.map(({ sha, station, route }) => [sha, station, route]);

    // No review of the commit, one that sends it back, and a commit that is not the head.
    await begin(p, 'qa');
    await p.readAll();
    await assert.rejects(p.batch('qa', qaReport(commit)), /has not published a review of it|não publicou uma revisão dele/);
    await review(commit, '<p>The text is wrong.</p><p>route: redescribe</p>');
    await begin(p, 'qa');
    await p.readAll();
    await assert.rejects(p.batch('qa', qaReport(commit)), /\(redescribe\)/);
    await review(commit, '<p>It does what it says.</p>');
    await begin(p, 'qa');
    await p.readAll();
    await assert.rejects(p.batch('qa', qaReport('b'.repeat(40))), /b{40}/);
    await assert.rejects(p.batch('qa', qaReport(commit, 'rework')), /rework/, 'a route of another station');

    // Only the text is wrong: the commit stays, and the brief goes again.
    await tested(p, commit, 'rebrief');
    assert.deepEqual([(await p.item()).state, await reports()], ['qa-report', [[commit, 'qa', 'rebrief']]]);
    await handedOff(p, commit, 'Another text.');
    await review(commit, '<p>Now it does.</p>');

    // A defect: another commit, with its description, its review and its report.
    await tested(p, commit, 'defect');
    await begin(p, 'implement');
    await p.readAll();
    const second = await pushed(p, 'const a = 1;\nconst b = 20;\nconst c = 3;\n');
    await deliver(p, 'implement', described(second, 'With the missing test.'));
    assert.equal((await p.item()).state, 'change');
    await handedOff(p, second);
    await review(second, '<p>Solved.</p>');
    await tested(p, second);
    assert.deepEqual([(await p.item()).state, await reports()], ['qa-report', [[commit, 'qa', 'rebrief'], [commit, 'qa', 'defect'], [second, 'qa', undefined]]]);
  });

  test(`${kind.name}: the brief for QA goes to the pull request of the item and to no other`, async (t) => {
    const p = await sdlcSession(t, kind);
    const commit = await implemented(p);
    await begin(p, 'handoff');
    await p.readAll();
    await p.batch('handoff', described(commit) + brief(commit));
    const { tool, args } = (await p.item()).writes.at(-1)!.targets.code!.call!;
    const number = Object.entries(args).find(([, value]) => value === p.forge.pull.number)![0];
    assert.equal((await p.ask(tool, { ...args, [number]: 58 })).decision, 'deny');
    assert.equal((await p.ask(tool, { ...args, reaction: 'heart' })).decision, 'deny');
    assert.equal((await p.ask(tool, args)).decision, 'ask');
  });

  test(`${kind.name}: handoff delivers with both texts out, in any order`, async (t) => {
    const p = await sdlcSession(t, kind);
    const commit = await implemented(p);
    await begin(p, 'handoff');
    await p.readAll();
    await p.batch('handoff', described(commit) + brief(commit));
    const callOf = async (at: number) => (await p.item()).writes.at(at)!.targets.code!.call!;
    const [text, qa] = [await callOf(-2), await callOf(-1)];
    await p.call(text.tool, text.args);
    assert.equal((await p.item()).writes.at(-2)!.targets.code!.status, 'pushed');
    assert.equal((await p.item()).state, 'change', 'QA has no brief yet');
    assert.equal(p.state().transitioned, false, 'the station goes on');
    await p.call(qa.tool, qa.args);
    assert.equal((await p.item()).state, 'pr-description');
    assert.equal(p.state().transitioned, true);

    // The other order, in the next round.
    await begin(p, 'review');
    await p.readAll();
    await deliver(p, 'review', write('submit_review', ` commit="${commit}"`, comment('<p>The text is wrong.</p><p>route: redescribe</p>')));
    await begin(p, 'handoff');
    await p.readAll();
    await p.batch('handoff', brief(commit) + described(commit, 'Another text.'));
    const [again, other] = [await callOf(-2), await callOf(-1)];
    await p.call(again.tool, again.args);
    assert.equal((await p.item()).state, 'review-report', 'the description of the round before does not count');
    await p.call(other.tool, other.args);
    assert.equal((await p.item()).state, 'pr-description');
  });

  test(`${kind.name}: the brief for QA in the issue counts too, and one marked by hand is out`, async (t) => {
    const p = await sdlcSession(t, kind);
    const commit = await implemented(p);
    // Only now: a changed file of the engine stops the git server.
    p.editManifest((m) => ((m.targets as unknown as { jira: { states: Record<string, string> } }).jira.states['pr-description'] = 'Described'));
    await begin(p, 'handoff');
    await p.readAll();
    await p.batch('handoff', described(commit) + write('add_comment', '', comment('<p>To test: paste an email.</p>')) + `<write op="transition_issue" issue="${KEY}" state="pr-description" />`);
    const { writes } = await p.item();
    const [text, qa, status] = [writes.at(-3)!.targets.code!.call!, writes.at(-2)!.targets.jira!.call!, writes.at(-1)!.targets.jira!.call!];
    denied(await p.ask(qa.tool, qa.args), /comes after write 1 of the same batch/);
    await p.call(text.tool, text.args);
    assert.equal((await p.item()).state, 'change');
    denied(await p.ask(status.tool, { ...status.args, transition_id: '31' }), /comes after write 2 of the same batch \(add_comment\)/);
    const { manifest } = await readBoardConfig(p.root);
    const marked = await markSyncedByTool({ store: p.store, manifest, person: 'Ana', at: new Date().toISOString() }, ITEM, 'jira', KEY);
    assert.ok(marked.ok, marked.message);
    assert.equal((await p.item()).state, 'pr-description');
  });

  test(`${kind.name}: a description without a brief for QA of its commit is refused`, async (t) => {
    const p = await sdlcSession(t, kind);
    const missing = /no brief for QA|não há roteiro para o QA/;
    const inIssue = write('add_comment', '', comment('<p>To test: paste an email.</p>'));
    const sendBack = async (commit: string, route: string): Promise<void> => {
      await begin(p, 'review');
      await p.readAll();
      await deliver(p, 'review', write('submit_review', ` commit="${commit}"`, comment(`<p>Not yet.</p><p>route: ${route}</p>`)));
    };
    const rework = async (code: string): Promise<string> => {
      await begin(p, 'implement');
      await p.readAll();
      const commit = await pushed(p, code);
      await deliver(p, 'implement', described(commit, 'Checks the email.'));
      await begin(p, 'handoff');
      await p.readAll();
      return commit;
    };

    // The first round: nothing went out for QA.
    const first = await implemented(p);
    await begin(p, 'handoff');
    await p.readAll();
    const before = (await p.item()).writes.length;
    await assert.rejects(p.batch('handoff', described(first)), missing);
    assert.deepEqual([(await p.item()).writes.length, (await p.item()).state], [before, 'change']);
    await deliver(p, 'handoff', described(first) + brief(first));
    assert.equal((await p.item()).state, 'pr-description');

    // A rework: the brief that is out is of the commit before.
    await sendBack(first, 'rework');
    const second = await rework('const a = 1;\nconst b = 20;\nconst c = 3;\n');
    await assert.rejects(p.batch('handoff', described(second)), missing);
    await deliver(p, 'handoff', described(second) + inIssue);
    assert.equal((await p.item()).state, 'pr-description');

    // The one on the issue holds for the same commit, and not for the next one.
    await sendBack(second, 'redescribe');
    await begin(p, 'handoff');
    await p.readAll();
    await deliver(p, 'handoff', described(second, 'Another text.'));
    assert.equal((await p.item()).state, 'pr-description');
    await sendBack(second, 'rework');
    const third = await rework('const a = 1;\nconst b = 30;\nconst c = 3;\n');
    await assert.rejects(p.batch('handoff', described(third)), missing);
    assert.equal((await p.item()).state, 'change');
  });

  test(`${kind.name}: a brief for QA of a commit that is no longer the head does not go out`, async (t) => {
    const p = await sdlcSession(t, kind);
    const commit = await implemented(p);
    await begin(p, 'handoff');
    await p.readAll();
    await p.batch('handoff', described(commit) + brief(commit));
    const target = async () => (await p.item()).writes.at(-1)!.targets.code!;
    const { tool, args } = (await target()).call!;
    // Only the text of the pull request changed: the brief is still true.
    p.forge.pull.body += '\n\nA note of a person.';
    await p.readAll();
    assert.equal((await p.item()).writes.at(-2)!.targets.code!.hold, 'stale-pull-request');
    assert.equal((await target()).hold, undefined);
    assert.equal((await p.ask(tool, args)).decision, 'ask');
    p.forge.heads.set('factory/shop-12', 'b'.repeat(40));
    await p.readAll();
    assert.equal((await target()).hold, 'stale-pull-request');
    assert.equal((await p.ask(tool, args)).decision, 'deny');
  });

  test(`${kind.name}: a Bug goes back to decide, before the pull request and after its review`, async (t) => {
    const p = await sdlcSession(t, kind);
    const decision = async (why: string, route: string): Promise<void> => {
      await begin(p, 'decide');
      await deliver(p, 'decide', write('add_comment', '', comment(`<p>${why}</p><p>route: ${route}</p>`)) + toReady);
      assert.equal((await p.item()).state, 'ready');
    };
    await decision('A wrong comparison.', 'direct');

    // The fix would change a rule: only a comment, and no pull request.
    await begin(p, 'implement');
    const back = write('add_comment', '', comment('<p>This changes the rule of docs/rules.</p><p>route: rethink-change</p>'));
    await assert.rejects(p.batch('implement', back + toReady), /rethink-change/);
    await deliver(p, 'implement', back);
    assert.deepEqual([(await p.item()).state, p.forge.pulls.length], ['ready', 0]);

    await decision('The rule stays, and the fix is in the banner.', 'direct');
    const commit = await implemented(p);
    await handedOff(p, commit);
    await begin(p, 'review');
    await p.readAll();
    await deliver(p, 'review', reviewLote(commit).replace('route: rework', 'route: rethink-review'));
    assert.deepEqual([(await p.item()).state, await routeOf(p)], ['review-report', 'rethink-review']);
    await decision('The stored data changes.', 'spec');
    assert.equal(p.forge.pull.state, 'open');
  });
}
