import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Item } from '../board/items.js';
import { recordBatch } from '../board/batch.js';
import { readBoardConfig } from '../board/config.js';
import { boardDir, BoardStore } from '../board/store.js';
import { runApply } from '../commands/run.js';
import { acmeProject } from '../testing/acme.js';
import { fakeGit, tempDir, writeTree } from '../testing/fixtures.js';
import { runHook } from '../testing/hooks.js';

/**
 * A factory on a tracker only its preset knows (spec 008, SC-003), end to end on the generated bundles:
 * `apply`, the issue read at the source, the approved batch on the board, the write through the hook
 * and the key of the issue it created. The preset folder is deleted after `apply`, as in a clone where
 * it lives in `node_modules`.
 */

const SESSION = 'session-acme';
const RECORD = 'mcp__factory-board__record_batch';
const acmeTool = (name: string) => `mcp__acme-mcp__${name}`;

type Decision = { permissionDecision: string; permissionDecisionReason: string; updatedInput?: Record<string, unknown> };

async function project(t: Parameters<typeof tempDir>[0]) {
  const root = await tempDir(t);
  await writeTree(root, { ...acmeProject(), 'factory/local.yaml': 'person: Ana\n' });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  await rm(join(root, 'factory/preset'), { recursive: true });
  const data = await tempDir(t);
  const env = { LOCALAPPDATA: data, XDG_DATA_HOME: data };
  const hook = (name: 'pre-tool-use' | 'post-tool-use', payload: Record<string, unknown>) =>
    runHook(root, name, { session_id: SESSION, hook_event_name: name === 'pre-tool-use' ? 'PreToolUse' : 'PostToolUse', cwd: root, ...payload }, env);
  const pre = (tool_name: string, tool_input: unknown) => hook('pre-tool-use', { tool_name, tool_input });
  const decide = (tool_name: string, tool_input: unknown) => (pre(tool_name, tool_input).json as { hookSpecificOutput: Decision }).hookSpecificOutput;
  const items = async () => (await BoardStore.open(boardDir('exemplo', env), 'exemplo')).listItems<Item>();
  return { root, env, hook, pre, decide, items };
}

type P = Awaited<ReturnType<typeof project>>;

/** The person types the station's command, the inspector approves the batch, and the board records it: returns the calls. */
async function record(p: P, station: string, lote: string) {
  runHook(p.root, 'pre-tool-use', { session_id: SESSION, hook_event_name: 'UserPromptSubmit', cwd: p.root, prompt: `/factory-${station} DEMO-1` }, p.env);
  const agent_type = `factory-inspector-${station}`;
  const agent_id = `agent-of-${station}`;
  p.hook('post-tool-use', { tool_name: 'mcp__factory-board__verdict', tool_input: { code: 'APPROVED', reasons: [] }, agent_id, agent_type });
  p.hook('post-tool-use', { tool_name: 'Agent', tool_input: { subagent_type: agent_type, prompt: `Issue DEMO-1.\n<<<LOTE\n${lote}\nLOTE>>>` }, tool_response: { status: 'completed', agentId: agent_id, content: [{ type: 'text', text: 'APPROVED' }] } });
  const input = { station, issue: 'DEMO-1', lote };
  assert.equal(p.decide(RECORD, input).permissionDecision, 'allow');
  const store = await BoardStore.open(boardDir('exemplo', p.env), 'exemplo');
  const result = await recordBatch(store, (await readBoardConfig(p.root)).manifest, { ...input, at: '2026-12-23T10:00:00.000Z' });
  p.hook('post-tool-use', { tool_name: RECORD, tool_input: input, tool_response: [{ type: 'text', text: 'recorded' }] });
  return result;
}

test('apply: the server, the reads and the document are the ones of the preset adapter', async (t) => {
  const { root } = await project(t);
  const mcp = JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8'));
  assert.deepEqual(mcp.mcpServers['acme-mcp'].headers, { Authorization: 'Bearer ${ACME_MCP_KEY}' });
  const { permissions } = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8'));
  // permissions.allow frees what the hook frees and preset-reads lists: the role tools too (008 R7).
  const freed = permissions.allow.filter((tool: string) => tool.startsWith(acmeTool('')));
  assert.deepEqual(freed, ['acme_find_cards', 'acme_get_card', 'acme_list_stages'].map(acmeTool));
  assert.match(await readFile(join(root, 'docs/agents/issue-tracker.md'), 'utf8'), /Board DEMO, on the MCP server acme-mcp/);
});

test('the listed reads pass the hook and any other tool of the server is refused', async (t) => {
  const p = await project(t);
  for (const read of ['acme_get_card', 'acme_find_cards', 'acme_list_stages']) assert.equal(p.pre(acmeTool(read), { card: 'DEMO-1' }).stdout, '', read);
  for (const other of ['acme_delete_card', 'acme_get_card_and_close', 'xacme_get_card']) assert.equal(p.decide(acmeTool(other), {}).permissionDecision, 'deny', other);
  assert.equal(p.decide(acmeTool('acme_edit_card'), { card: 'DEMO-1' }).permissionDecision, 'deny', 'a write with no station');
});

test('read, batch, write and created key, with the preset adapter from its run-time copy', async (t) => {
  const p = await project(t);
  p.hook('post-tool-use', { tool_name: acmeTool('acme_get_card'), tool_input: { card: 'DEMO-1' }, tool_response: [{ type: 'text', text: JSON.stringify({ id: 'DEMO-1', title: 'Pay by card', stage: 'New', kind: 'Story', changedAt: '2026-12-22' }) }] });
  assert.equal((await p.items())[0]?.source?.summary, 'Pay by card');

  const refine = await record(p, 'refinar', '<write op="update_issue" issue="DEMO-1"><field name="description"><p>With <strong>criteria</strong></p></field></write><write op="transition_issue" issue="DEMO-1" state="refined"/>');
  assert.deepEqual(refine.calls.map(({ tool, args }) => ({ tool, args })), [
    { tool: acmeTool('acme_edit_card'), args: { card: 'DEMO-1', body: 'With **criteria**' } },
    { tool: acmeTool('acme_move_card'), args: { card: 'DEMO-1', stage: 'Refined' } },
  ]);
  const edit = p.decide(refine.calls[0]!.tool, refine.calls[0]!.args);
  assert.equal(edit.permissionDecision, 'ask', edit.permissionDecisionReason);
  assert.match(String(edit.updatedInput!.body), /^With \*\*criteria\*\*\n\n\[fábrica exemplo · estação refinar .*\]$/);
  assert.equal(p.decide(acmeTool('acme_edit_card'), { card: 'DEMO-1', body: 'Not in the batch' }).permissionDecision, 'deny');
  assert.equal(p.decide(acmeTool('acme_edit_card'), { ...refine.calls[0]!.args, archived: true }).permissionDecision, 'deny', 'an argument with no rule');

  const slice = await record(p, 'tickets', '<write op="create_subtask" parent="DEMO-1" ref="api"><field name="summary">API</field><field name="description"><p>The endpoint</p></field></write>');
  const [create] = slice.calls;
  assert.deepEqual(create!.args, { board: 'DEMO', parent: 'DEMO-1', kind: 'Subtask', title: 'API', body: 'The endpoint' });
  const ask = p.decide(create!.tool, create!.args);
  assert.equal(ask.permissionDecision, 'ask', ask.permissionDecisionReason);
  p.hook('post-tool-use', { tool_name: create!.tool, tool_input: ask.updatedInput, tool_response: [{ type: 'text', text: '{"id": "DEMO-7"}' }] });
  assert.equal((await p.items()).find((i) => i.id === create!.item)?.keys.acme, 'DEMO-7');
});

test('what the target cannot take stays pending on the board, with the message of the preset adapter', async (t) => {
  const p = await project(t);
  const { calls, waiting } = await record(p, 'tickets', '<write op="link_issues" type="Relates" from="DEMO-2" to="DEMO-3"/>');
  assert.deepEqual(calls, []);
  assert.match(waiting[0]!.reason, /Blocks.*Relates/);
});
