import assert from 'node:assert/strict';
import { test } from 'node:test';
import { denied, KEY } from '../testing/forge-session.js';
import { flowOf, GITHUB_KIND, sdlcSession, type SdlcSession } from '../testing/sdlc.js';

/** The hook on a merge, and on the review it depends on (docs/specs/009-repository-forge/contracts/merge.md). */

const { begin, deliver, implemented, nextCall } = flowOf(GITHUB_KIND);
const clean = (commit: string): string => `<write op="submit_review" issue="${KEY}" commit="${commit}"><field name="comment"><p>No finding.</p></field></write>`;
const merge = (commit: string): string => `<write op="merge" issue="${KEY}" commit="${commit}" />`;

/** An open pull request that is not a draft, with its checks passing. */
async function open(t: Parameters<typeof sdlcSession>[0]): Promise<{ p: SdlcSession; commit: string }> {
  const p = await sdlcSession(t, GITHUB_KIND);
  p.forge.checks = [{ name: 'test', ok: true }];
  const commit = await implemented(p);
  p.forge.pull.draft = false;
  await p.readAll();
  return { p, commit };
}

/** The batch of the station `merge`, and what the hook says to its call. */
async function mergeCall(p: SdlcSession, commit: string) {
  await begin(p, 'merge');
  await p.readAll();
  await p.batch('merge', merge(commit));
  const item = await p.item();
  const { tool, args } = nextCall(item, item.writes.length - 1)!;
  return { tool, args: args as Record<string, unknown> };
}

const starts = async (p: SdlcSession, station: string): Promise<{ systemMessage?: string; context: string }> => {
  const { out } = await p.hook('pre-tool-use', { hook_event_name: 'UserPromptSubmit', prompt: `/factory-${station} ${KEY}`, prompt_id: 'm' });
  const said = out === '' ? {} : (JSON.parse(out) as { systemMessage?: string; hookSpecificOutput?: { additionalContext?: string } });
  return { ...(said.systemMessage ? { systemMessage: said.systemMessage } : {}), context: said.hookSpecificOutput?.additionalContext ?? '' };
};

const NOT_COUNTED = /will not count for a merge/;

test('a merge asks with what each condition found, even with an approval or a plant that asks for none', async (t) => {
  const { p, commit } = await open(t);
  await begin(p, 'review');
  await p.readAll();
  await deliver(p, 'review', clean(commit));
  const { tool, args } = await mergeCall(p, commit);
  p.editManifest((m) => (m.targets.code.writeTools[tool]!.approval = 'none' as never));
  const asked = await p.ask(tool, args);
  assert.equal(asked.decision, 'ask', asked.reason);
  for (const found of [/Conditions of the merge:/, /- pull request: #57 is open/, /- review: published by review/, /- another session: /, /- checks: passing/, /- impact: low in the 1 file/, /- commits: 1 commit/]) assert.match(asked.reason, found);
  // The checks of the commit run again: the same call is refused, and says only what is missing.
  p.forge.checks = [{ name: 'test', ok: undefined }];
  await p.readAll();
  const refused = await p.ask(tool, args);
  denied(refused, /What is missing:\n- checks: not known to pass/);
  assert.doesNotMatch(refused.reason, /- impact:/);
  assert.equal(p.forge.pull.state, 'open');
});

test('the session that made the change is told that its review will not count, and it does not', async (t) => {
  const { p, commit } = await open(t);
  const { systemMessage, context } = await starts(p, 'review');
  assert.match(systemMessage!, NOT_COUNTED);
  assert.match(context, NOT_COUNTED);
  assert.doesNotMatch((await starts(p, 'implement')).systemMessage ?? '', NOT_COUNTED);
  await starts(p, 'review');
  await deliver(p, 'review', clean(commit));
  const { tool, args } = await mergeCall(p, commit);
  denied(await p.ask(tool, args), /the session of the review also made the change/);
});

test('a copy of a conversation is marked when it starts, and stays marked when it is resumed', async (t) => {
  const { p, commit } = await open(t);
  p.newSession('copy');
  for (const source of ['fork', 'resume']) await p.hook('session-start', { hook_event_name: 'SessionStart', source });
  assert.match((await starts(p, 'review')).systemMessage!, NOT_COUNTED);
  await deliver(p, 'review', clean(commit));
  assert.equal((await p.item()).code!.reviews[0]!.origin, 'fork');
  const { tool, args } = await mergeCall(p, commit);
  denied(await p.ask(tool, args), /copy of a conversation/);
});

test('a session that did not write the review only sends it: it does not count', async (t) => {
  const { p, commit } = await open(t);
  await starts(p, 'review');
  await p.readAll();
  await p.batch('review', clean(commit));
  await p.readAll();
  p.newSession('sender');
  const at = (await p.item()).writes.length - 1;
  for (let next = nextCall(await p.item(), at); next; next = nextCall(await p.item(), at)) {
    const made = await p.call(next.tool, next.args as Record<string, unknown>);
    assert.notEqual(made.decision, 'deny', made.reason);
    await p.readAll();
  }
  const [review] = (await p.item()).code!.reviews;
  assert.deepEqual([review!.session, review!.origin], ['sender', 'other-batch']);
});

test('a merge a person made in the forge takes the item to its product when it is read', async (t) => {
  const { p } = await open(t);
  p.forge.merge();
  await p.readAll();
  assert.equal((await p.item()).state, 'merged');
});
