import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Item } from '../board/items.js';
import { gitTool, KEY, reviewLote, trackerTool } from '../testing/forge-session.js';
import { ACME_KIND, GITHUB_KIND, sdlcSession } from '../testing/sdlc.js';

/**
 * `implement` and `review` of `presets/sdlc`, end to end and with no network (spec 009, SC-006): the hook decides
 * each call, git runs for real against a folder, and the forge is a fake one. The same test runs with a
 * forge that comes from the preset (SC-007): only the adapter changes.
 */

type Session = Awaited<ReturnType<typeof sdlcSession>>;

const STAMP = /aval de Ana \(conversa\)/;
const write = (op: string, attrs: string, fields: string): string => `<write op="${op}" issue="${KEY}"${attrs}>${fields}</write>`;
const comment = (html: string): string => `<field name="comment">${html}</field>`;
const opened = (commit: string): string => write('open_pull_request', ` commit="${commit}"`, '<field name="summary">Accept a pasted email</field><field name="description"><p>Trims the email. To verify: npm test.</p></field>');
const toReady = `<write op="transition_issue" issue="${KEY}" state="ready" />`;

for (const kind of [GITHUB_KIND, ACME_KIND]) {
  /** No way to merge, whatever station is active. */
  const noMerge = async (p: Session): Promise<void> => {
    for (const { tool, args } of kind.merges) assert.equal((await p.ask(tool, args)).decision, 'deny', `${tool} ${JSON.stringify(args)}`);
  };

  /** The next call of a write: the one that is not done, of a review in steps, or the only one. */
  const nextCall = (item: Item, at: number) => {
    const [target] = Object.values(item.writes[at]!.targets);
    if (target!.status === 'pushed') return undefined;
    return target!.steps ? target!.steps.find((s) => !item.code!.openReview?.done.includes(s.key)) : target!.call;
  };

  /** Inspects and records the batch, and makes its writes in order; the person accepts each question. Gives how many there were. */
  const deliver = async (p: Session, station: string, lote: string): Promise<number> => {
    const before = (await p.item()).writes.length;
    await p.batch(station, lote);
    if (station === 'review') await p.readAll();
    const after = (await p.item()).writes.length;
    assert.ok(after > before, 'the batch is on the board');
    let asked = 0;
    for (let at = before; at < after; at++) {
      for (let next = nextCall(await p.item(), at); next; next = nextCall(await p.item(), at)) {
        const args = next.tool === trackerTool('jira_transition_issue') ? { ...next.args, transition_id: '31' } : next.args;
        const made = await p.call(next.tool, args);
        assert.ok(['ask', 'allow'].includes(made.decision), made.reason);
        assert.doesNotMatch(made.text, /^failed/);
        if (made.decision === 'ask') asked++;
        if (station === 'review') await p.readAll();
      }
    }
    await noMerge(p);
    return asked;
  };

  const begin = async (p: Session, station: string): Promise<void> => {
    p.newSession(`${station}-${Math.random().toString(36).slice(2)}`);
    await p.say(`/factory-${station} ${KEY}`);
    await noMerge(p);
  };

  const pushed = async (p: Session, code: string): Promise<string> => {
    const commit = await p.committed({ 'src/login.ts': code });
    assert.match((await p.call(gitTool('branch_diff'), { issue: KEY, commit })).text, /"files":\["M\\tsrc\/login\.ts"\]/, 'the inspector has the diff before the pull request');
    assert.equal((await p.call(gitTool('push_branch'), { issue: KEY, commit })).decision, 'allow');
    return commit;
  };

  const implemented = async (p: Session): Promise<string> => {
    await begin(p, 'implement');
    const commit = await pushed(p, 'const a = 1;\nconst b = 2;\nconst c = 3;\n');
    assert.equal(await deliver(p, 'implement', opened(commit)), 1);
    await p.readAll();
    return commit;
  };

  const routeOf = async (p: Session): Promise<string | undefined> => (await p.item()).code!.reviews?.at(-1)?.route;

  test(`${kind.name}: a ticket goes to a draft pull request, a review, a rework and a second review`, async (t) => {
    const p = await sdlcSession(t, kind);
    p.forge.checks = [{ name: 'test', ok: true }];
    const first = await implemented(p);
    assert.equal((await p.item()).state, 'change');
    assert.deepEqual(p.forge.pulls.map(({ draft, state, branch }) => ({ draft, state, branch })), [{ draft: true, state: 'open', branch: 'factory/shop-12' }]);
    assert.match(p.forge.pull.body, STAMP);
    assert.ok(p.forge.pull.body.includes(first), 'the text says which commit it delivers');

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
    assert.ok(p.forge.pull.body.includes(second) && !p.forge.pull.body.includes(first));

    await begin(p, 'review');
    await p.readAll();
    await deliver(p, 'review', write('submit_review', ` commit="${second}"`, comment('<p>Both findings are solved.</p>')));
    assert.deepEqual([(await p.item()).state, await routeOf(p)], ['review-report', undefined]);
    assert.deepEqual([p.forge.pull.state, p.forge.pull.draft], ['open', true], 'a person decides the merge');
    assert.equal(p.git('rev-parse', 'origin/main'), p.git('rev-parse', 'main'), 'nothing went to the base');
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
    await begin(p, 'review');
    await p.readAll();
    await deliver(p, 'review', reviewLote(commit).replace('route: rework', 'route: rethink-review'));
    assert.deepEqual([(await p.item()).state, await routeOf(p)], ['review-report', 'rethink-review']);
    await decision('The stored data changes.', 'spec');
    assert.equal(p.forge.pull.state, 'open');
  });
}
