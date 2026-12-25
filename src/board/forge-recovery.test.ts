import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setLocale } from '../i18n/locale.js';
import { BRANCH, finding, ForgePlant, forgeToolName, git, openLote, reviewLote, sha, updateLote } from '../testing/forge-plant.js';
import type { ItemWrite, TargetWrite } from './items.js';
import { writeTurn, type WriteTurn } from './review-turn.js';

setLocale('en');

/**
 * What the board does when things come in another order than the usual one (spec 009): an answer between
 * two reads, a result nobody recorded, a second pull request, a batch tried again, a push of a person.
 */

const PLACE = 'path="src/login.ts" line="41"';
const REVIEW = [finding('f1', 'high', PLACE)];
const comment = '<write op="add_comment" issue="DEMO-1"><field name="comment"><p>Reviewed.</p></field></write>';
const replyLote = (to: number): string => `<write op="reply_review_comment" issue="DEMO-1" to="${to}"><field name="comment"><p>Fixed.</p></field></write>`;

async function find(p: ForgePlant, op: string): Promise<[ItemWrite, TargetWrite]> {
  const write = (await p.item()).writes.filter((w) => w.op === op).at(-1)!;
  return [write, write.targets.code!];
}
const turn = async (p: ForgePlant, op = 'submit_review'): Promise<WriteTurn> => writeTurn(await p.item(), ...(await find(p, op)));

async function step(p: ForgePlant, op = 'submit_review'): Promise<string> {
  const { call, waits } = await turn(p, op);
  assert.ok(call, waits);
  await p.send(call, 'review');
  return call.tool.replace(/^mcp__forge__/, '');
}

/** A pull request with a comment of someone else, which the factory answers in the batch of its review. */
async function answering(t: Parameters<typeof ForgePlant.open>[0]): Promise<ForgePlant> {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  const { id } = p.forge.comment('ana', { path: 'src/login.ts', line: 42, body: 'Why?' });
  p.forge.reviews[0]!.state = 'COMMENTED';
  await p.read('get_review_comments');
  await p.batch('review', `${replyLote(id)}${reviewLote(commit, REVIEW)}`);
  return p;
}

test('the answer of the factory sent after the reads does not stop its own review', async (t) => {
  const p = await answering(t);
  await p.readReviews();
  await step(p, 'reply_review_comment');
  // What the pull request had before the review has to include the answer.
  assert.match((await turn(p)).waits!, /^before the first step, read/);
  await p.readReviews();
  await step(p);
  await step(p);
  await p.readReviews();
  assert.equal((await find(p, 'submit_review'))[1].hold, undefined);
  assert.equal(await step(p), 'submit_pending_pull_request_review');
  assert.equal((await p.code()).reviews.length, 1);
});

test('an answer waits while a review of the factory is half published, and goes after it', async (t) => {
  const p = await answering(t);
  await p.readReviews();
  await step(p);
  const [, held] = await find(p, 'reply_review_comment');
  assert.deepEqual([held.status, held.hold], ['pending', 'review-in-progress']);
  assert.equal((await turn(p, 'reply_review_comment')).call, undefined);
  await step(p);
  await p.readReviews();
  await step(p);
  assert.equal(await step(p, 'reply_review_comment'), 'add_reply_to_pull_request_comment');
});

test('after an answer, a comment of the person in the review of the factory still stops it', async (t) => {
  const p = await answering(t);
  await p.readReviews();
  await step(p, 'reply_review_comment');
  await p.readReviews();
  await step(p);
  p.forge.comment('octocat', { path: 'src/login.ts', line: 43, body: 'Mine.' });
  await step(p);
  await p.readReviews();
  assert.equal((await find(p, 'submit_review'))[1].hold, 'pending-review-changed');
  assert.equal((await turn(p)).call, undefined);
});

test('the result of open was lost: the board does not guess, and the review starts again after the discard', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  await p.batch('review', reviewLote(commit, REVIEW));
  await p.readReviews();
  // The forge opened the review and nobody told the board.
  p.forge.startReview();
  const [, tw] = await find(p, 'submit_review');
  const { tool, args } = tw.steps![1]!;
  const outcome = await p.send({ tool, args }, 'review');
  assert.equal(outcome.action, 'pending');
  const [, lost] = await find(p, 'submit_review');
  assert.deepEqual([lost.status, (await p.code()).openReview], ['pending', undefined]);
  assert.match(lost.reason!, /did not record/);

  // It does not open a second one on what it knew before: it reads again, and finds the half review.
  assert.match((await turn(p)).waits!, /^before the first step, read/);
  await p.readReviews();
  const [, held] = await find(p, 'submit_review');
  assert.equal(held.hold, 'pending-review-exists');
  assert.match(held.reason!, /or one the factory started/);

  p.forge.reviews.length = 0;
  await p.readReviews();
  assert.equal(await step(p), 'create_pull_request_review');
  assert.equal(await step(p), 'add_pull_request_review_comment');
  await p.readReviews();
  assert.equal(await step(p), 'submit_pending_pull_request_review');
  assert.deepEqual([p.forge.reviews.length, p.forge.reviews[0]!.comments.length, (await p.code()).reviews.length], [1, 1, 1]);
});

test('a second pull request has nothing of the first one', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  const { id } = p.forge.comment('ana', { path: 'src/login.ts', line: 41, body: 'Why?' });
  p.forge.reviews[0]!.state = 'COMMENTED';
  p.forge.checks = [{ name: 'test', ok: false }];
  await p.readReviews();
  await p.read('get_check_runs');
  await p.call(...p.pullRead());
  assert.equal((await p.code()).checks!.state, 'failing');
  // An answer recorded for the first one, and not sent.
  await p.batch('implement', replyLote(id));

  p.forge.pull.state = 'closed';
  await p.call(...p.pullRead());
  const { calls } = await p.batch('implement', openLote(commit, 'Another one.'));
  await p.send(calls[0]!, 'implement');
  const code = await p.code();
  assert.equal(code.pullRequest!.number, 58);
  assert.deepEqual([code.checks, code.checksRead, code.threads, code.threadsRead, code.reviewsRead], [undefined, undefined, [], undefined, undefined]);
  await assert.rejects(p.batch('review', replyLote(id)), /has not read the comment \d+ on the pull request #58/);
  assert.equal((await find(p, 'reply_review_comment'))[1].hold, 'stale-pull-request', 'its call is still for #57');
});

test('a batch already sent in part goes on, although its pull request moved', async (t) => {
  const p = await ForgePlant.open(t);
  const commit = await p.delivered();
  const lote = `${reviewLote(commit, REVIEW)}${comment}`;
  await p.batch('review', lote);
  await p.readReviews();
  await step(p);
  await step(p);
  await p.readReviews();
  await step(p);
  p.forge.heads.set(BRANCH, sha('of a person'));
  await p.call(...p.pullRead());
  const { calls, warnings } = await p.batch('review', lote);
  assert.match(warnings.join(), /already/);
  assert.deepEqual(calls.map((c) => c.target), ['jira']);
  // What was not sent is checked as before.
  await assert.rejects(p.batch('review', reviewLote(commit, REVIEW, '<p>Again.</p>')), /stale-pull-request/);
});

test('a commit made on top of the push of a person is not behind it', async (t) => {
  const p = await ForgePlant.open(t);
  const first = await p.delivered();
  p.forge.heads.set(BRANCH, sha('of a person'));
  p.pushedOnTopOf(sha('of a person'), first);
  await p.call(git('start_branch'), { issue: 'DEMO-1' });
  const mine = await p.commit('mine');
  // The board sees the push of the person only now, after the commit.
  await p.call(...p.pullRead());
  const { calls } = await p.batch('implement', updateLote(mine));
  assert.equal(calls[0]!.tool, forgeToolName('update_pull_request_body'));
  assert.equal((await find(p, 'update_pull_request'))[1].hold, undefined);
  await p.push(mine);
  await p.send(calls[0]!, 'implement');
  assert.equal((await find(p, 'update_pull_request'))[1].status, 'pushed');
});

test('recorded before the board sees that push, the write is not held by it', async (t) => {
  const p = await ForgePlant.open(t);
  const first = await p.delivered();
  p.forge.heads.set(BRANCH, sha('of a person'));
  p.pushedOnTopOf(sha('of a person'), first);
  await p.call(git('start_branch'), { issue: 'DEMO-1' });
  const mine = await p.commit('mine');
  await p.batch('implement', updateLote(mine));
  await p.call(git('branch_status'), { issue: 'DEMO-1' });
  assert.equal((await find(p, 'update_pull_request'))[1].hold, undefined);
});

test('a commit that does not have the push of a person is refused, whenever the board saw it', async (t) => {
  const p = await ForgePlant.open(t);
  const first = await p.delivered();
  // Seen before the commit, which was made without it: the times would say that all is well.
  p.forge.heads.set(BRANCH, sha('of a person'));
  p.pushedOnTopOf(sha('of a person'), first);
  await p.call(...p.pullRead());
  const mine = await p.commit('mine');
  await assert.rejects(p.batch('implement', updateLote(mine)), /^Error: stale-pull-request: /);

  // And seen after it.
  p.forge.heads.set(BRANCH, first);
  const q = await ForgePlant.open(t);
  const other = await q.delivered();
  const behind = await q.commit('behind');
  q.forge.heads.set(BRANCH, sha('of a person'));
  q.pushedOnTopOf(sha('of a person'), other);
  await q.batch('implement', updateLote(behind));
  await q.call(...q.pullRead());
  assert.equal((await find(q, 'update_pull_request'))[1].hold, 'stale-pull-request');
  await assert.rejects(q.batch('implement', updateLote(behind)), /^Error: stale-pull-request: /);
});
