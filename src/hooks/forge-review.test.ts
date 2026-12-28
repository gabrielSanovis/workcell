import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Item, lineHashes } from '../board/items.js';
import { denied, type ForgeSession, forgeSession, gitTool, ITEM, KEY, openLote, reviewLote, trackerTool } from '../testing/forge-session.js';

/** The steps of a review, and the order inside a batch (docs/specs/009-repository-forge/contracts/review.md#publishing). */

const body = (v: { input?: Record<string, unknown> }): string => String(v.input?.body);

test('a review: one question for all of it, then each step once, in order and as the board has it', async (t) => {
  const p = await forgeSession(t);
  const commit = await p.delivered();
  await p.say(`/factory-review ${KEY}`);
  await p.batch('review', reviewLote(commit));
  const steps = async () => (await p.item()).writes.at(-1)!.targets.code!.steps!;
  const [open, first, second, submit] = await steps();
  denied(await p.ask(open!.tool, open!.args), /not the one to make now/);
  await p.read('get_reviews');
  await p.read('get_review_comments');
  denied(await p.ask(first!.tool, first!.args), /comment:f1/);

  const asked = await p.call(open!.tool, open!.args);
  assert.equal(asked.decision, 'ask', asked.reason);
  for (const text of [/Pull request #57/, /Not yet\./, /\[src\/login\.ts:2\]\n[^]*The first problem\./, /\[src\/login\.ts:3\]\n[^]*The second problem\./]) assert.match(asked.reason, text);

  denied(await p.ask(second!.tool, second!.args), /comment:f2/);
  denied(await p.ask(first!.tool, { ...first!.args, side: 'LEFT' }), /No open write/);
  denied(await p.ask(submit!.tool, submit!.args), /submit/);
  const one = await p.call(first!.tool, first!.args);
  assert.equal(one.decision, 'allow', one.reason);
  assert.match(body(one), /aval de Ana \(conversa\)/);
  denied(await p.ask(first!.tool, first!.args), /comment:f1/);

  // Another conversation did not ask the person. A refusal there is not an answer: it asks again, until a step runs.
  p.newSession('another-session');
  assert.equal((await p.ask(second!.tool, second!.args)).decision, 'ask');
  assert.equal((await p.ask(second!.tool, second!.args)).decision, 'ask', 'the person refused the first question');
  assert.equal((await p.call(second!.tool, second!.args)).decision, 'ask');
  await p.read('get_reviews');
  await p.read('get_review_comments');
  const last = (await steps()).at(-1)!;
  denied(await p.ask(submit!.tool, { ...last.args, event: 'APPROVE' }), /No open write/);
  const sent = await p.call(last.tool, last.args);
  assert.equal(sent.decision, 'allow', 'the person accepted a step of it in this conversation');
  assert.match(body(sent), /aval de Ana \(conversa\)/);
  assert.equal(p.forge.reviews[0]!.state, 'COMMENTED');
  assert.equal((await p.item()).writes.at(-1)!.targets.code!.status, 'pushed');
  p.newSession(p.chat.session);
  assert.notEqual(p.state().transitioned, true, 'the product has a status in the tracker too');
});

/** A review opened in one conversation, and another one that goes on from its first comment. */
async function continued(t: Parameters<typeof forgeSession>[0]) {
  const p = await forgeSession(t);
  p.newSession('first-session');
  const commit = await p.delivered();
  await p.say(`/factory-review ${KEY}`);
  await p.batch('review', reviewLote(commit));
  await p.read('get_reviews');
  await p.read('get_review_comments');
  const [open, first, second] = (await p.item()).writes.at(-1)!.targets.code!.steps!;
  assert.equal((await p.call(open!.tool, open!.args)).decision, 'ask');
  p.newSession(p.chat.session);
  return { p, first: first!, second: second! };
}

test('a step that failed is not the answer of the person: the next one asks', async (t) => {
  const { p, first } = await continued(t);
  const { decision, input } = await p.ask(first.tool, first.args);
  assert.equal(decision, 'ask');
  await p.hook('post-tool-use', { hook_event_name: 'PostToolUseFailure', tool_name: first.tool, tool_input: input, error: 'timeout' });
  await p.read('get_reviews');
  await p.read('get_review_comments');
  const again = await p.ask(first.tool, first.args);
  assert.equal(again.decision, 'ask', again.reason);
});

test('a step the approval of the board released is not the answer of the person in the conversation', async (t) => {
  const { p, first, second } = await continued(t);
  assert.equal((await p.ask(first.tool, first.args)).decision, 'ask', 'and the person refuses');
  const tw = (await p.item()).writes.at(-1)!.targets.code!;
  await p.say(`Aprovo subir ${ITEM} para code (sha256 ${lineHashes(tw).join(',')})`);
  const one = await p.call(first.tool, first.args);
  assert.equal(one.decision, 'allow', one.reason);
  assert.match(body(one), /aval de Ana \(board\)/);
  // Without that approval, nothing the person answered here covers the review.
  await p.store.updateItem<Item>(ITEM, (item) => {
    delete item!.writes.at(-1)!.targets.code!.approval;
    return item!;
  });
  assert.equal((await p.ask(second.tool, second.args)).decision, 'ask');
});

test('a review with the approval of the board: spent at the first step, it covers the others in any session', async (t) => {
  const p = await forgeSession(t);
  const commit = await p.delivered();
  await p.say(`/factory-review ${KEY}`);
  await p.batch('review', reviewLote(commit));
  await p.read('get_reviews');
  await p.read('get_review_comments');
  const { steps, ...tw } = (await p.item()).writes.at(-1)!.targets.code!;
  await p.say(`Aprovo subir ${ITEM} para code (sha256 ${lineHashes(tw).join(',')})`);
  assert.equal((await p.call(steps![0]!.tool, steps![0]!.args)).decision, 'allow');
  const one = await p.call(steps![1]!.tool, steps![1]!.args);
  assert.equal(one.decision, 'allow', one.reason);
  assert.match(body(one), /aval de Ana \(board\)/);
});

test('a write of the tracker waits for the ones of its batch before it', async (t) => {
  const p = await forgeSession(t);
  const commit = await p.delivered();
  await p.say(`/factory-review ${KEY}`);
  const { calls } = await p.batch('review', `${reviewLote(commit)}<write op="transition_issue" issue="${KEY}" state="review-report" />`);
  const transition = calls.find((c) => c.tool === trackerTool('jira_transition_issue')) ?? { tool: trackerTool('jira_transition_issue'), args: (await p.item()).writes.at(-1)!.targets.jira!.call!.args };
  denied(await p.ask(transition.tool, { ...transition.args, transition_id: '31' }), /comes after write 1 of the same batch \(submit_review\)/);
});

test('a write of the tracker waits for the pull request of its batch, even one ready to be opened', async (t) => {
  const p = await forgeSession(t);
  await p.say(`/factory-implement ${KEY}`);
  const commit = await p.committed();
  await p.call(gitTool('push_branch'), { issue: KEY, commit });
  await p.batch('implement', `${openLote(commit)}<write op="add_comment" issue="${KEY}"><field name="comment"><p>The pull request is open.</p></field></write>`);
  const [open, comment] = (await p.item()).writes.slice(-2).map((w) => (w.targets.code ?? w.targets.jira)!.call!);
  const early = /comes after write 1 of the same batch \(open_pull_request\)/;
  denied(await p.ask(comment!.tool, comment!.args), early);
  p.newSession('no-station');
  denied(await p.ask(comment!.tool, comment!.args), early);

  const { input } = await p.ask(open!.tool, open!.args);
  await p.hook('post-tool-use', { hook_event_name: 'PostToolUseFailure', tool_name: open!.tool, tool_input: input, error: 'timeout' });
  denied(await p.ask(comment!.tool, comment!.args), early);
  assert.equal((await p.call(open!.tool, open!.args)).decision, 'ask');
  const after = await p.ask(comment!.tool, comment!.args);
  assert.equal(after.decision, 'ask', after.reason);
});

test('a batch recorded again: the same comment, left open by the first one, waits for the new pull request too', async (t) => {
  const p = await forgeSession(t);
  await p.say(`/factory-implement ${KEY}`);
  const commit = await p.committed();
  await p.call(gitTool('push_branch'), { issue: KEY, commit });
  const comment = `<write op="add_comment" issue="${KEY}"><field name="comment"><p>The pull request is open.</p></field></write>`;
  await p.batch('implement', openLote(commit) + comment);
  await p.batch('implement', openLote(commit).replace('Trims the email.', 'Trims the email, and says so.') + comment);
  const { tool, args } = (await p.item()).writes.at(-1)!.targets.jira!.call!;
  denied(await p.ask(tool, args), /comes after write 1 of the same batch \(open_pull_request\)/);
  const open = (await p.item()).writes.find((w) => w.op === 'open_pull_request')!.targets.code!.call!;
  assert.equal((await p.call(open.tool, open.args)).decision, 'ask');
  const after = await p.ask(tool, args);
  assert.equal(after.decision, 'ask', after.reason);
});

test('an operation that asks at the moment of the call asks at each step, and keeps the approval', async (t) => {
  const p: ForgeSession = await forgeSession(t);
  const commit = await p.delivered();
  await p.say(`/factory-review ${KEY}`);
  await p.batch('review', reviewLote(commit));
  await p.read('get_reviews');
  await p.read('get_review_comments');
  p.editManifest((m) => {
    for (const tool of Object.values(m.targets.code.ops)) if (tool.includes('review')) m.targets.code.writeTools[tool]!.class = 'irreversible';
  });
  const { steps } = (await p.item()).writes.at(-1)!.targets.code!;
  assert.equal((await p.call(steps![0]!.tool, steps![0]!.args)).decision, 'ask');
  assert.equal((await p.call(steps![1]!.tool, steps![1]!.args)).decision, 'ask');
});
