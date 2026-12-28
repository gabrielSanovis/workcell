import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineHashes } from '../board/items.js';
import { denied, type ForgeSession, forgeSession, ITEM, KEY, reviewLote, trackerTool } from '../testing/forge-session.js';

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

  // Another conversation did not ask the person: it asks again, once.
  const before = p.chat.session;
  p.newSession('another-session');
  assert.equal((await p.ask(second!.tool, second!.args)).decision, 'ask');
  assert.equal((await p.ask(second!.tool, second!.args)).decision, 'allow', 'the person answered in this one too');
  p.newSession(before);

  assert.equal((await p.call(second!.tool, second!.args)).decision, 'allow');
  await p.read('get_reviews');
  await p.read('get_review_comments');
  const last = (await steps()).at(-1)!;
  denied(await p.ask(submit!.tool, { ...last.args, event: 'APPROVE' }), /No open write/);
  assert.equal((await p.call(last.tool, last.args)).decision, 'allow');
  assert.equal(p.forge.reviews[0]!.state, 'COMMENTED');
  assert.equal((await p.item()).writes.at(-1)!.targets.code!.status, 'pushed');
  assert.notEqual(p.state().transitioned, true, 'the product has a status in the tracker too');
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
