import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setLocale } from '../i18n/locale.js';
import { acmeForge, BRANCH, ForgePlant, forgeToolName, git, openLote, REPO, reviewLote, sha, updateLote } from '../testing/forge-plant.js';
import { recordBatch } from './batch.js';
import type { ManifestForgeTarget } from './code.js';
import { reserveApproval } from './commands.js';
import type { Item } from './items.js';

setLocale('en');

/** The writes of a forge on the board: one test per situation of spec 009, contracts/board.md. */

const comment = '<write op="add_comment" issue="DEMO-1"><field name="comment"><p>Implemented.</p></field></write>';

test('each write goes only to the targets whose kind has its operation', async (t) => {
  const p = await ForgePlant.open(t);
  await p.call(git('start_branch'), { issue: 'DEMO-1' });
  const commit = await p.commit('first');
  const { calls, waiting } = await p.batch('implement', `${openLote(commit)}${comment}`);
  assert.deepEqual(waiting, []);
  assert.deepEqual(calls.map((c) => [c.write, c.target, c.tool]).sort(), [[1, 'code', forgeToolName('create_pull_request')], [2, 'jira', 'mcp__mcp-atlassian__jira_add_comment']]);
  const item = await p.item();
  assert.deepEqual(item.writes.map((w) => [w.op, Object.keys(w.targets)]), [['open_pull_request', ['code']], ['add_comment', ['jira']]]);
  // The branch, the base and the repository are the board's, not the batch's.
  const { head, base, owner, repo, draft } = calls.find((c) => c.target === 'code')!.args;
  assert.deepEqual([head, base, owner, repo, draft], [BRANCH, 'main', 'example-org', 'app', true]);
});

test('from the branch to the pull request: what each result fills in item.code', async (t) => {
  const p = await ForgePlant.open(t);
  await p.call(git('start_branch'), { issue: 'DEMO-1' });
  assert.deepEqual(await p.code(), { target: 'code', branch: BRANCH, base: 'main', baseCommit: sha('base'), commits: [], deliveries: [], reviews: [], threads: [] });

  const commit = await p.commit('first');
  const [made] = (await p.code()).commits;
  assert.deepEqual({ ...made, at: '' }, { sha: commit, at: '', station: 'implement', session: 'session-1', subject: 'first' });

  // Recorded before the push: the call is ready, and the hook is the one that waits for the push.
  const { calls } = await p.batch('implement', openLote(commit));
  assert.equal((await p.write('open_pull_request')).hold, undefined);
  await p.push(commit);
  assert.equal((await p.code()).remote!.sha, commit);
  assert.equal((await p.item()).state, undefined);

  const outcome = await p.send(calls[0]!, 'implement');
  assert.deepEqual(outcome, { action: 'pushed', item: 'jira-DEMO-1', target: 'code', key: `${REPO}#57` });
  const item = await p.item();
  const { pullRequest, deliveries } = item.code!;
  assert.deepEqual([pullRequest!.number, pullRequest!.url, pullRequest!.state, pullRequest!.draft, pullRequest!.headSha, pullRequest!.title], [57, `https://github.com/${REPO}/pull/57`, 'open', true, commit, 'Accept a pasted email']);
  assert.match(pullRequest!.body, /^<!-- workcell:implement:begin -->\nTrims the value\.\n\nCommit: [0-9a-f]{40}\n\n----\n_fábrica exemplo/);
  assert.deepEqual(deliveries.map((d) => [d.sha, d.station, d.session]), [[commit, 'implement', 'session-1']]);
  assert.equal(item.keys.code, `${REPO}#57`);
  assert.equal((await p.store.readKeys())[`code:${REPO}#57`], 'jira-DEMO-1');
  assert.equal(item.state, 'implemented');
  assert.equal((await p.write('open_pull_request')).status, 'pushed');
});

test('with other tool and argument names the board does the same', async (t) => {
  const p = await ForgePlant.open(t, { adapter: acmeForge() });
  const commit = await p.delivered();
  const { keys, code, state } = await p.item();
  assert.deepEqual([keys.code, code!.pullRequest!.url, code!.pullRequest!.headSha, state], [`${REPO}#57`, 'https://forge.acme.example/c/57', commit, 'implemented']);
  p.forge.checks = [{ name: 'test', ok: false }];
  await p.readAcme('get_change_builds');
  // This forge says the commit of its checks: no second read is needed.
  const { sha: of, state: result, failing } = (await p.code()).checks!;
  assert.deepEqual([of, result, failing], [commit, 'failing', ['test']]);
});

test('the call the board stored is not the one made: nothing is recorded', async (t) => {
  const p = await ForgePlant.open(t);
  await p.call(git('start_branch'), { issue: 'DEMO-1' });
  const commit = await p.commit('first');
  const { calls } = await p.batch('implement', openLote(commit));
  await p.push(commit);
  const { tool, args } = calls[0]!;
  const stamped = p.stamped(tool, args, 'implement');
  // Text outside the block, or inside it and not in the stamp, is not what was approved.
  for (const body of [`${String(stamped.body)}\nMore.`, String(stamped.body).replace('Trims', 'Keeps'), String(stamped.body).replace('Commit: ', 'More. Commit: ')]) {
    const pulls = p.forge.pulls.length;
    assert.equal((await p.call(tool, { ...stamped, body })).action, 'ignored');
    p.forge.pulls.length = pulls;
  }
  assert.equal((await p.write('open_pull_request')).status, 'to-push');
});

test('the remote went past the commit: refused, and a write already recorded waits', async (t) => {
  const p = await ForgePlant.open(t);
  await p.call(git('start_branch'), { issue: 'DEMO-1' });
  const first = await p.commit('first');
  await p.batch('implement', openLote(first));
  const second = await p.commit('second');
  await p.push(second);
  const tw = await p.write('open_pull_request');
  assert.deepEqual([tw.status, tw.hold], ['pending', 'stale-pull-request']);
  assert.match(tw.reason!, /^stale-pull-request: /);
  await assert.rejects(p.batch('implement', openLote(first)), /^Error: stale-pull-request: /);
  assert.equal((await p.batch('implement', openLote(second))).calls.length, 1);
});

test('a second pull request for the item is refused', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  // The very same batch again is a retry of what was sent, not a second pull request.
  assert.match((await p.batch('implement', openLote(commit))).warnings.join(), /already/);
  const other = openLote(commit, 'Other words.');
  await assert.rejects(p.batch('implement', other), /already has the pull request #57 open: use update_pull_request/);
  // After the first one ended, the item may have another.
  p.forge.pull.state = 'closed';
  await p.call(...p.pullRead());
  const { calls } = await p.batch('implement', other);
  await p.send(calls[0]!, 'implement');
  assert.equal((await p.item()).keys.code, `${REPO}#58`);
});

test('no pull request on the board: an update and a review wait, with the reason', async (t) => {
  const p = await ForgePlant.open(t);
  await p.call(git('start_branch'), { issue: 'DEMO-1' });
  const commit = await p.commit('first');
  for (const [station, lote] of [['implement', updateLote(commit)], ['review', reviewLote(commit)]] as const) {
    const { calls, waiting } = await p.batch(station, lote);
    assert.deepEqual(calls, []);
    assert.match(waiting[0]!.reason, /^waiting for the pull request of the item/);
  }
});

test('a review or a merge of a commit that is not the head is refused', async (t) => {
  const p = await ForgePlant.open(t);
  const first = await p.delivered();
  const second = await p.commit('second');
  // The board knows of the commit, but the pull request is still at the first one.
  for (const [station, lote] of [['review', reviewLote(second)], ['finish', `<write op="merge" issue="DEMO-1" commit="${second}"></write>`]] as const) {
    await assert.rejects(p.batch(station, lote), /stale-pull-request: the commit [0-9a-f]+ is not the head/);
  }
  p.forge.pull.draft = false;
  await p.call(...p.pullRead());
  const { calls } = await p.batch('finish', `<write op="merge" issue="DEMO-1" commit="${first}"></write>`);
  await p.send(calls[0]!, 'finish');
  assert.equal((await p.code()).pullRequest!.state, 'merged');
  assert.equal((await p.write('merge')).status, 'pushed');
});

test('an answer goes only to a comment the board read on the pull request', async (t) => {
  const p = await ForgePlant.open(t);
  await p.delivered();
  const { id } = p.forge.comment('ana', { path: 'src/login.ts', line: 41, body: 'Why?' });
  p.forge.reviews[0]!.state = 'COMMENTED';
  const reply = `<write op="reply_review_comment" issue="DEMO-1" to="${id}"><field name="comment"><p>Fixed.</p></field></write>`;
  await assert.rejects(p.batch('implement', reply), /has not read the comment \d+ on the pull request #57/);
  await p.read('get_review_comments');
  const { calls } = await p.batch('implement', reply);
  assert.equal(calls[0]!.args.commentId, id);
  await p.send(calls[0]!, 'implement');
  assert.equal((await p.write('reply_review_comment')).status, 'pushed');
});

test('a body with a broken block is refused, and the text of people stays', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  p.forge.pull.body = `Mine.\n\n${p.forge.pull.body}\n\nMine too.`;
  await p.call(...p.pullRead());
  const { calls } = await p.batch('implement', updateLote(commit));
  const body = String(calls[0]!.args.body);
  assert.match(body, /^Mine\.\n\n<!-- workcell:implement:begin -->\nNow with a test\.[^]*<!-- workcell:implement:end -->\n\nMine too\.$/);

  p.forge.pull.body = '<!-- workcell:implement:begin -->\nhalf';
  await p.call(...p.pullRead());
  await assert.rejects(p.batch('implement', updateLote(commit)), /^Error: broken-block: /);
});

test('a commit the board does not know is refused; the head it read is enough', async (t) => {
  const p = await ForgePlant.open(t);
  await p.delivered();
  await assert.rejects(p.batch('implement', updateLote(sha('nobody'))), /does not know the commit/);
  p.forge.heads.set(BRANCH, sha('of a person'));
  await p.call(...p.pullRead());
  assert.equal((await p.batch('implement', updateLote(sha('of a person')))).calls.length, 1);
});

test('a write waits when the pull request is no longer the one it was built on', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  const recorded = async (): Promise<void> => {
    await p.batch('implement', updateLote(commit));
    await p.call(...p.pullRead());
    p.forge.comment('ana', { path: 'src/login.ts', line: 41, body: 'Hm.' });
    p.forge.reviews.length = 0;
    await p.read('get_review_comments');
    await p.read('get_check_runs');
    // The same pull request read again, a comment and a check change nothing.
    assert.equal((await p.write('update_pull_request')).status, 'to-push');
  };
  await recorded();
  p.forge.pull.body += '\nA person wrote this.';
  await p.call(...p.pullRead());
  assert.equal((await p.write('update_pull_request')).hold, 'stale-pull-request');

  await recorded();
  p.forge.heads.set(BRANCH, sha('of a person'));
  await p.call(...p.pullRead());
  assert.equal((await p.write('update_pull_request')).hold, 'stale-pull-request');

  p.forge.heads.set(BRANCH, commit);
  await p.call(...p.pullRead());
  assert.equal((await p.write('update_pull_request')).hold, undefined, 'and goes on when it is that one again');
  p.forge.pull.state = 'closed';
  await p.call(...p.pullRead());
  assert.equal((await p.write('update_pull_request')).hold, 'stale-pull-request');
});

test('line ends the forge changes are not another body', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  await p.batch('implement', updateLote(commit));
  p.forge.pull.body = p.forge.pull.body.replaceAll('\n', '\r\n');
  await p.call(...p.pullRead());
  assert.equal((await p.write('update_pull_request')).status, 'to-push');
});

test('a push that fails leaves the write pending with the message of git, until one goes through', async (t) => {
  const p = await ForgePlant.open(t);
  await p.call(git('start_branch'), { issue: 'DEMO-1' });
  const commit = await p.commit('first');
  await p.batch('implement', openLote(commit));
  p.pushFails = 'the remote rejected the push: protected branch';
  assert.equal((await p.push(commit)).action, 'pending');
  const held = await p.write('open_pull_request');
  assert.deepEqual([held.status, held.hold, held.reason], ['pending', 'push-failed', p.pushFails]);
  p.pushFails = undefined;
  await p.push(commit);
  const free = await p.write('open_pull_request');
  assert.deepEqual([free.status, free.hold, free.reason], ['to-push', undefined, undefined]);
});

test('the approval of a held write is not used, and does not pass to a call with other arguments', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  await p.batch('implement', updateLote(commit));
  await p.store.updateItem<Item>('jira-DEMO-1', (current) => {
    const item = structuredClone(current!);
    const tw = item.writes.at(-1)!.targets.code!;
    tw.approval = { by: 'ana', at: 'then', hashes: Object.values(tw.hashes), used: false, session: 'session-1', message: 'm1' } as unknown as NonNullable<typeof tw.approval>;
    return item;
  });
  const again = async () => (await p.batch('implement', updateLote(commit)), (await p.write('update_pull_request')).approval);
  assert.ok(await again(), 'the same text on the same body keeps it');

  p.forge.pull.body = `Mine.\n\n${p.forge.pull.body}`;
  await p.call(...p.pullRead());
  const item = await p.item();
  const index = item.writes.length - 1;
  const { approval } = item.writes[index]!.targets.code!;
  const reserved = await reserveApproval(p.store, { item: item.id, target: 'code', write: index, hashes: approval!.hashes }, p.now());
  assert.equal(reserved.reserved, false);
  assert.equal(await again(), undefined, 'the text is the same, and the body it replaces is not');
});

test('the checks of GitHub count only between two reads with the same head', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  p.forge.checks = [{ name: 'test', ok: true }];
  await p.read('get_check_runs');
  await p.read('get_status');
  await p.call(...p.pullRead());
  const { checks } = await p.code();
  assert.deepEqual([checks!.sha, checks!.state], [commit, 'passing']);

  // One more read, and a push before the next one of the pull request: nobody knows of which commit it was.
  await p.read('get_check_runs');
  assert.equal((await p.code()).checks!.sha, undefined);
  assert.equal((await p.code()).checks!.state, 'pending');
  p.forge.heads.set(BRANCH, sha('second'));
  await p.call(...p.pullRead());
  assert.notEqual((await p.code()).checks?.sha, sha('second'));
});

test('another computer: the pull request gives the item its branch by the key', async (t) => {
  const p = await ForgePlant.open(t);
  p.forge.heads.set(BRANCH, sha('elsewhere'));
  p.forge.open({ title: 'T', body: '', branch: BRANCH, draft: false });
  assert.equal((await p.call(...p.pullRead())).action, 'ignored');
  await p.store.updateItem<Item>('jira-DEMO-1', () => ({ id: 'jira-DEMO-1', keys: { jira: 'DEMO-1' }, writes: [] }));
  await p.call(...p.pullRead());
  assert.deepEqual([(await p.code()).branch, (await p.code()).pullRequest!.headSha], [BRANCH, sha('elsewhere')]);
});

test('a write of the forge is only of the issue of the station, and needs its branch', async (t) => {
  const p = await ForgePlant.open(t);
  await assert.rejects(p.batch('implement', openLote(sha('first'))), /does not have the branch of DEMO-1/);
  await p.call(git('start_branch'), { issue: 'DEMO-1' });
  const commit = await p.commit('first');
  await assert.rejects(p.batch('implement', openLote(commit), 'DEMO-2'), /must be of the issue of the station, DEMO-2/);
  assert.deepEqual((await p.item()).writes, []);
});

test('routes: one per batch, at the end, and an early one with only its comment', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  const say = (words: string): string => `<write op="add_comment" issue="DEMO-1"><field name="comment">${words}</field></write>`;
  await assert.rejects(p.batch('review', reviewLote(commit, [], '<p>route: rework</p><p>More.</p>')), /must be the last one of the text/);
  await assert.rejects(p.batch('review', `${reviewLote(commit, [], '<p>route: rework</p>')}${say('<p>route: rework</p>')}`), /a batch has one route/);
  await assert.rejects(p.batch('implement', updateLote(commit, 'route: rework')), /only goes at the end of the text of a review or of a comment/);
  await assert.rejects(p.batch('implement', `${updateLote(commit)}${say('<p>No criterion.</p><p>route: needs-spec</p>')}`), /leaves before the delivery: its batch has only the comment/);
  const before = (await p.item()).state;
  const { calls } = await p.batch('implement', say('<p>No criterion.</p><p>route: needs-spec</p>'));
  assert.equal(calls.length, 1);
  assert.equal((await p.item()).state, before);
});

test('the status of the tracker does not move a product that lives in the forge', async (t) => {
  const p = await ForgePlant.open(t);
  const move = '<write op="transition_issue" issue="DEMO-1" state="ready" />';
  await p.batch('implement', move);
  assert.equal((await p.item()).state, undefined);
  // A product that lives in the tracker moves with it, as before.
  await p.batch('refinar', move);
  assert.equal((await p.item()).state, 'ready');
});

test('a plant without a forge has none of this', async (t) => {
  const p = await ForgePlant.open(t);
  const { forges, ...manifest } = p.manifest;
  assert.ok(forges);
  const { jira } = manifest.targets;
  const plain = { ...manifest, targets: { jira: jira! } };
  const input = (lote: string) => ({ station: 'implement', issue: 'DEMO-1', lote, at: p.now() });
  await assert.rejects(recordBatch(p.store, plain, input(openLote(sha('first')))), /op="open_pull_request" does not exist/);
  // A line that looks like a route is only text there.
  const twice = comment.replace('Implemented.', 'route: a').repeat(2);
  const { calls } = await recordBatch(p.store, plain, input(twice));
  assert.deepEqual(calls.map((c) => c.target), ['jira', 'jira']);
});

test('the tools of a station limit the writes of the forge too', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  const { ops } = p.manifest.targets.code as ManifestForgeTarget;
  const review = p.manifest.stations.review!;
  review.tools = review.tools.filter((tool) => tool !== ops['submit_review.submit']);
  await assert.rejects(p.batch('review', reviewLote(commit)), /submit_review/);
});
