import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { denied, gitTool, KEY } from '../testing/forge-session.js';
import { flowOf, GITHUB_KIND, sdlcSession, type SdlcSession } from '../testing/sdlc.js';

/** The hook on a merge, and on the review it depends on (docs/specs/009-repository-forge/contracts/merge.md). */

const { begin, deliver, implemented, nextCall, tested } = flowOf(GITHUB_KIND);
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
  await p.readAll();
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
  await tested(p, commit);
  const { tool, args } = await mergeCall(p, commit);
  p.editManifest((m) => (m.targets.code.writeTools[tool]!.approval = 'none' as never));
  const asked = await p.ask(tool, args);
  assert.equal(asked.decision, 'ask', asked.reason);
  for (const found of [/Conditions of the merge:/, /- pull request: #57 is open/, /- review: published by review/, /- another session: /, /- report: /, /- checks: passing/, /- impact: low in the 1 file/, /- commits: 1 commit/]) assert.match(asked.reason, found);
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
  p.newSession('sender');
  await publish(p);
  const [review] = (await p.item()).code!.reviews;
  assert.deepEqual([review!.session, review!.origin], ['sender', 'other-batch']);
});

/** Publishes the review that is the last write of the board, from the session of now. */
async function publish(p: SdlcSession): Promise<void> {
  await p.readAll();
  const at = (await p.item()).writes.length - 1;
  for (let next = nextCall(await p.item(), at); next; next = nextCall(await p.item(), at)) {
    const made = await p.call(next.tool, next.args as Record<string, unknown>);
    assert.notEqual(made.decision, 'deny', made.reason);
    await p.readAll();
  }
}

test('the author records the review again before the reviewer publishes theirs: it is not of the reviewer', async (t) => {
  const { p, commit } = await open(t);
  const author = p.session();
  p.newSession('reviewer');
  await starts(p, 'review');
  await p.readAll();
  await p.batch('review', clean(commit).replace('No finding.', 'It does not do what the ticket asks.'));
  p.newSession(author);
  await starts(p, 'review');
  await p.readAll();
  await p.batch('review', clean(commit));
  p.newSession('reviewer');
  await publish(p);
  const [review] = (await p.item()).code!.reviews;
  assert.deepEqual([review!.session, review!.origin], ['reviewer', 'other-batch']);
  const { tool, args } = await mergeCall(p, commit);
  denied(await p.ask(tool, args), /outside the session that wrote it/);
});

test('a base changed in the forge after the batch: the old read is refused, and the new one shows it', async (t) => {
  const { p, commit } = await open(t);
  await begin(p, 'review');
  await p.readAll();
  await deliver(p, 'review', clean(commit));
  await tested(p, commit);
  await begin(p, 'merge');
  await p.readAll();
  await p.batch('merge', merge(commit));
  p.forge.pull.base = 'release';
  const item = await p.item();
  const { tool, args } = nextCall(item, item.writes.length - 1)!;
  const old = await p.ask(tool, args as Record<string, unknown>);
  denied(old, /- pull request: #57 was last read before the batch of the merge/);
  denied(old, /- checks: read before the batch of the merge/);
  await p.readAll();
  denied(await p.ask(tool, args as Record<string, unknown>), /goes to release, and the factory merges only to main/);
  p.forge.pull.base = 'main';
  await p.readAll();
  assert.equal((await p.ask(tool, args as Record<string, unknown>)).decision, 'ask');
});

test('a merge into another branch does not take the item to its product', async (t) => {
  const { p } = await open(t);
  p.forge.pull.base = 'release';
  p.forge.merge();
  for (const time of ['first', 'second']) {
    await p.readAll();
    const { state, code } = await p.item();
    assert.deepEqual([state, code!.pullRequest!.state], ['change', 'merged'], `the ${time} read`);
  }
});

test('a person already merged: the station moves only the status of the issue', async (t) => {
  const p = await sdlcSession(t, GITHUB_KIND, { mergedStatus: 'Done' });
  p.forge.checks = [{ name: 'test', ok: true }];
  const commit = await implemented(p);
  p.forge.pull.draft = false;
  p.forge.merge();
  await begin(p, 'merge');
  await p.readAll();
  assert.equal((await p.item()).state, 'merged', 'the read moves the item on the board, and not the issue');
  const { text } = await p.call(gitTool('merge_check'), { issue: KEY, commit });
  assert.match(text, /#57 is already merged into main/);
  assert.equal(await deliver(p, 'merge', `<write op="transition_issue" issue="${KEY}" state="merged" />`), 1, 'one question');
  const last = (await p.item()).writes.at(-1)!;
  assert.deepEqual([last.op, last.targets.jira!.status, last.targets.jira!.call!.args.issue_key], ['transition_issue', 'pushed', KEY]);
  assert.equal(p.state().transitioned, true, 'the station ends');
  // What the station and its inspector are told.
  const [skill, inspector] = ['skills/factory-merge/SKILL.md', 'agents/factory-inspector-merge.md'].map((file) => readFileSync(join(p.root, '.claude', file), 'utf8').replace(/\s+/g, ' '));
  assert.match(skill!, /already merged into the base[^.]*only the transition/);
  assert.match(inspector!, /already merged into the base[^.]*only the transition/);
});

test('a merge a person made in the forge takes the item to its product when it is read', async (t) => {
  const { p } = await open(t);
  p.forge.merge();
  await p.readAll();
  assert.equal((await p.item()).state, 'merged');
});
