import assert from 'node:assert/strict';
import { test } from 'node:test';
import { denied, forgeSession, gitTool, KEY } from '../testing/forge-session.js';

/** The engine's git server behind the hook, with real git (docs/specs/009-repository-forge/contracts/guards.md#tools). */

const start = { issue: KEY };

test('git: only a station bound to the item, whose machine can, and with its own arguments', async (t) => {
  const p = await forgeSession(t);
  for (const name of ['start_branch', 'commit', 'push_branch']) denied(await p.ask(gitTool(name), start), /only an active station/);
  await p.say('/factory-implement');
  denied(await p.ask(gitTool('start_branch'), start), /without the key of its item/);
  await p.say(`/factory-implement shop-12 and look at SHOP-13 too`);
  assert.equal(p.state().item, KEY, 'the first key, as the tracker writes it');
  denied(await p.ask(gitTool('start_branch'), { issue: 'SHOP-13' }), /works on SHOP-12, and this call is on SHOP-13/);
  denied(await p.ask(gitTool('start_branch'), {}), /leaves out issue/);
  denied(await p.ask(gitTool('start_branch'), { ...start, base: 'other' }), /base is not expected/);
  denied(await p.ask(gitTool('merge_now'), start), /neither a known read/);
  denied(await p.ask(gitTool('commit'), { ...start, station: 'review', message: 'm', paths: ['a'] }), /not the active station/);
  denied(await p.ask(gitTool('push_branch'), { ...start, commit: 'a'.repeat(40) }), /not the full hash of a commit the factory made/);
  const commit = await p.committed();
  denied(await p.ask(gitTool('push_branch'), { ...start, commit: commit.slice(0, 10) }), /not the full hash/);
  denied(await p.ask(gitTool('push_branch'), { ...start, commit, force: true }), /force is not expected/);
  const pushed = await p.call(gitTool('push_branch'), { ...start, commit });
  assert.equal(pushed.decision, 'allow', pushed.reason);
  assert.equal(pushed.input, undefined, 'no stamp');
  assert.equal((await p.item()).code!.remote!.sha, commit);
  await p.say(`/factory-review ${KEY}`);
  denied(await p.ask(gitTool('start_branch'), start), /cannot use/);
  for (const read of ['branch_status', 'branch_diff', 'merge_check']) assert.equal((await p.ask(gitTool(read), start)).decision, '', 'a read passes');
});

test('git: a station halted by rejections does nothing', async (t) => {
  const p = await forgeSession(t);
  await p.say(`/factory-implement ${KEY}`);
  for (let i = 0; i < 3; i++) {
    const who = { agent_id: `i-${i}`, agent_type: 'factory-inspector-implement' };
    await p.hook('post-tool-use', { hook_event_name: 'PostToolUse', tool_name: 'mcp__factory-board__verdict', tool_input: { code: 'REJECTED', reasons: ['x'] }, ...who });
    await p.hook('post-tool-use', { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_input: { subagent_type: who.agent_type, prompt: '<<<LOTE\nx\nLOTE>>>' }, tool_response: { status: 'completed', agentId: who.agent_id } });
  }
  denied(await p.ask(gitTool('start_branch'), start), /rejected 3 times/);
});

test('the station started by the Skill tool takes the item from its arguments, once', async (t) => {
  const p = await forgeSession(t);
  await p.ask('Skill', { skill: 'factory-implement', args: `${KEY} paste the email` });
  assert.equal(p.state().item, KEY);
  await p.ask('Skill', { skill: 'factory-implement', args: 'SHOP-99' });
  assert.equal(p.state().item, KEY);
});

test('a push that changes what the CI runs asks, against what the remote has; one that cannot tell is refused', async (t) => {
  const p = await forgeSession(t);
  await p.say(`/factory-implement ${KEY}`);
  const commit = await p.committed({ '.github/workflows/ci.yml': 'on: push\n', 'src/a.ts': 'a\n' });
  const asked = await p.call(gitTool('push_branch'), { ...start, commit });
  assert.equal(asked.decision, 'ask');
  assert.match(asked.reason, new RegExp(`${commit.slice(0, 12)} to factory/shop-12`));
  assert.match(asked.reason, /- \.github\/workflows\/ci\.yml$/);
  const next = await p.committed({ 'src/a.ts': 'b\n' });
  assert.equal((await p.ask(gitTool('push_branch'), { ...start, commit: next })).decision, 'allow', 'the change is on the remote already');
  p.git('remote', 'set-url', 'origin', 'https://example.invalid/other/repo.git');
  denied(await p.ask(gitTool('push_branch'), { ...start, commit: next }), /could not tell/);
});
