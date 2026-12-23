import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { lineHashes, type Item } from '../board/items.js';
import { boardDir } from '../board/store.js';
import { runApply } from '../commands/run.js';
import { conversation } from '../testing/conversation.js';
import { fakeGit, PROJECT_CONFIG_V3 as PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { runHook } from '../testing/hooks.js';
import type { Loose } from './common.js';

/**
 * The hook's decision by the operation's class (spec 008, contracts/guards.md, SC-005): one test per row
 * of the table, each column of the row in order. The class comes from `writeTools[tool]` in the
 * manifest; the tests set it there, since no built-in adapter has a class other than `external`.
 */

const POST = 'post-tool-use';
const SESSION = 'session-classes';
const RECORD = 'mcp__factory-board__record_batch';
const WRITE = 'mcp__mcp-atlassian__jira_update_issue';
const GET = 'mcp__mcp-atlassian__jira_get_issue';
const MANIFEST = '.claude/factory/manifest.json';
const LOTE = '<write op="update_issue" issue="DEMO-1"><field name="description"><p>Approved text.</p></field></write>';
const TEXT = 'Approved text.';

type Decision = { permissionDecision: string; permissionDecisionReason: string; updatedInput?: Record<string, unknown> };

async function project(t: Parameters<typeof tempDir>[0], local = 'person: Ana\n') {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(PROJECT_CONFIG), 'factory/local.yaml': local });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  const data = await tempDir(t);
  const chat = await conversation(t, root, { LOCALAPPDATA: data, XDG_DATA_HOME: data }, SESSION);
  return { root, env: chat.env, chat };
}

type P = Awaited<ReturnType<typeof project>>;

/** Changes the manifest as a newer adapter would generate it. */
async function editManifest(p: P, edit: (m: Record<string, Loose>) => void): Promise<void> {
  const path = join(p.root, MANIFEST);
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  edit(manifest);
  await writeFile(path, JSON.stringify(manifest, null, 2));
}

const setClass = (p: P, fields: Record<string, unknown>) =>
  editManifest(p, (m) => {
    Object.assign(m.targets.jira.writeTools[WRITE], fields);
  });

const pre = (p: P, tool_name: string, tool_input: unknown) =>
  p.chat.use(tool_name, tool_input);
const decision = (run: ReturnType<typeof pre>): Decision => (run.json as { hookSpecificOutput: Decision }).hookSpecificOutput;
const post = (p: P, payload: Record<string, unknown>) => runHook(p.root, POST, { session_id: SESSION, hook_event_name: 'PostToolUse', cwd: p.root, ...payload }, p.env);
const call = (text = TEXT, issue_key = 'DEMO-1') => ({ issue_key, fields: JSON.stringify({ description: text }) });
/** The text field of the call after the hook added the stamp. */
const stamped = (d: Decision) => String(JSON.parse(String(d.updatedInput!.fields)).description);
const startStation = (p: P) => pre(p, 'Skill', { skill: 'factory-refinar' });

let agents = 0;
/** The inspector approves the batch, and the station records it on the board. */
function approveAndRecord(p: P): void {
  const agent_id = `inspector-${++agents}`;
  post(p, { tool_name: 'mcp__factory-board__verdict', tool_input: { code: 'APPROVED', reasons: [] }, agent_id, agent_type: 'factory-inspector-refinar' });
  post(p, { tool_name: 'Agent', tool_input: { subagent_type: 'factory-inspector-refinar', prompt: `Issue DEMO-1.\n<<<LOTE\n${LOTE}\nLOTE>>>` }, tool_response: { status: 'completed', agentId: agent_id, content: [{ type: 'text', text: 'APPROVED' }] } });
  const input = { station: 'refinar', issue: 'DEMO-1', lote: LOTE };
  assert.equal(decision(pre(p, RECORD, input)).permissionDecision, 'allow');
  post(p, { tool_name: RECORD, tool_input: input, tool_response: [{ type: 'text', text: 'Lote gravado no board (1 item).' }] });
}

/** A write left on the board by an earlier session, and its call. */
async function boardWrite(p: P, lote = LOTE) {
  const { recordBatch } = await import('../board/batch.js');
  const { readBoardConfig } = await import('../board/config.js');
  const { BoardStore } = await import('../board/store.js');
  const store = await BoardStore.open(boardDir('exemplo', p.env), 'exemplo');
  const batch = await recordBatch(store, (await readBoardConfig(p.root)).manifest, { station: 'refinar', issue: 'DEMO-1', lote, at: '2026-12-21T10:00:00.000Z' });
  return batch.calls[0]!;
}

const boardItem = async (p: P) => JSON.parse(await readFile(join(boardDir('exemplo', p.env), 'items', 'jira-DEMO-1.json'), 'utf8')) as Item;

/** The person approves the item on the board, with the line the board screen writes; the next write confirms it. */
async function approveOnBoard(p: P): Promise<void> {
  const open = (await boardItem(p)).writes.flatMap((w) => (w.targets.jira ? [w.targets.jira] : []));
  const prompt = `Aprovo subir jira-DEMO-1 para jira (sha256 ${open.flatMap(lineHashes).join(',')})`;
  p.chat.say(prompt);
  assert.equal((await boardItem(p)).requests?.[0]?.by, 'Ana');
}

/** The machine of the active station loses the tool. */
const withoutTool = (p: P) =>
  editManifest(p, (m) => {
    m.stations.refinar.tools = m.stations.refinar.tools.filter((t: string) => t !== WRITE);
  });

test('read: a read of the target passes in every column, with no rule', async (t) => {
  const p = await project(t);
  assert.equal(pre(p, GET, { issue_key: 'DEMO-1' }).stdout, '', 'no station');
  startStation(p);
  assert.equal(pre(p, GET, { issue_key: 'OTHER-1', anything: 'x' }).stdout, '', 'station, no rules apply');
  await withoutTool(p);
  assert.equal(pre(p, GET, { issue_key: 'DEMO-1' }).stdout, '', 'machine cannot write');
});

test('local: denied with no station or when the machine cannot; allowed by the other rules, with no inspection, stamp or approval', async (t) => {
  const p = await project(t, '# no person\n');
  // A local operation has no content rules (content-rule-on-local) and no textField.
  await setClass(p, { class: 'local', args: { issue_key: 'issueKey' }, textField: undefined });
  const noStation = decision(pre(p, WRITE, { issue_key: 'DEMO-1' }));
  assert.equal(noStation.permissionDecision, 'deny');
  assert.match(noStation.permissionDecisionReason, /é uma operação local/);
  startStation(p);
  // Station, machine can, an argument fails an other rule or has no rule: deny.
  assert.match(decision(pre(p, WRITE, { issue_key: 'OTHER-1' })).permissionDecisionReason, /não passa nas regras da fábrica/);
  assert.equal(decision(pre(p, WRITE, { issue_key: 'DEMO-1', extra: 'x' })).permissionDecision, 'deny');
  // Station, machine can, inspection not approved: allow (and no person needed: local.yaml has none).
  const allowed = decision(pre(p, WRITE, { issue_key: 'DEMO-1' }));
  assert.equal(allowed.permissionDecision, 'allow');
  assert.match(allowed.permissionDecisionReason, /operação local .*jira_update_issue da estação refinar/);
  assert.equal(allowed.updatedInput, undefined, 'no stamp');
  // A station halted by inspection rejections does nothing until the person starts it again.
  const statePath = join(p.root, '.claude/factory/state', `${SESSION}.json`);
  const running = await readFile(statePath, 'utf8');
  await writeFile(statePath, JSON.stringify({ ...JSON.parse(running), halted: true, rejections: 3 }));
  const halted = decision(pre(p, WRITE, { issue_key: 'DEMO-1' }));
  assert.equal(halted.permissionDecision, 'deny');
  assert.match(halted.permissionDecisionReason, /reprovou 3 vezes: a estação para sem gravar/);
  await writeFile(statePath, running);
  // Station, machine cannot: deny.
  await withoutTool(p);
  assert.match(decision(pre(p, WRITE, { issue_key: 'DEMO-1' })).permissionDecisionReason, /não pode usar/);
});

test('external: denied until station, machine, inspection and content agree; then ask with the stamp', async (t) => {
  const p = await project(t);
  assert.match(decision(pre(p, WRITE, call())).permissionDecisionReason, /Nenhuma estação da fábrica está ativa/);
  startStation(p);
  assert.match(decision(pre(p, WRITE, call())).permissionDecisionReason, /ainda não passou pela inspeção/, 'inspection not approved');
  approveAndRecord(p);
  assert.match(decision(pre(p, WRITE, call(TEXT, 'OTHER-1'))).permissionDecisionReason, /OTHER-1/, 'other rule');
  assert.equal(decision(pre(p, WRITE, call('Another text.'))).permissionDecision, 'deny', 'content not in the batch');
  const asked = decision(pre(p, WRITE, call()));
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(stamped(asked), /aval de Ana \(conversa\)_$/);
  await withoutTool(p);
  assert.match(decision(pre(p, WRITE, call())).permissionDecisionReason, /não pode usar/, 'machine cannot');
});

test('external from the board: an unused, matching board approval allows the call and is spent', async (t) => {
  const p = await project(t);
  const call = await boardWrite(p);
  await approveOnBoard(p);
  const allowed = decision(pre(p, call.tool, call.args));
  assert.equal(allowed.permissionDecision, 'allow');
  assert.match(stamped(allowed), /aval de Ana \(board\)_$/);
  assert.equal((await boardItem(p)).writes[0]!.targets.jira!.approval?.used, true);
});

test('irreversible: the same refusals as external; approved, it asks; never allow', async (t) => {
  const p = await project(t);
  await setClass(p, { class: 'irreversible' });
  assert.equal(decision(pre(p, WRITE, call())).permissionDecision, 'deny', 'no station');
  startStation(p);
  assert.equal(decision(pre(p, WRITE, call())).permissionDecision, 'deny', 'inspection not approved');
  approveAndRecord(p);
  assert.match(decision(pre(p, WRITE, call(TEXT, 'OTHER-1'))).permissionDecisionReason, /OTHER-1/, 'other rule');
  assert.equal(decision(pre(p, WRITE, call('Another text.'))).permissionDecision, 'deny', 'content not in the batch');
  const asked = decision(pre(p, WRITE, call()));
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(stamped(asked), /aval de Ana \(conversa\)_$/);
  await withoutTool(p);
  assert.equal(decision(pre(p, WRITE, call())).permissionDecision, 'deny', 'machine cannot');
});

test('irreversible from the board: the approval is named, not reserved, and the person confirms', async (t) => {
  const p = await project(t);
  await setClass(p, { class: 'irreversible' });
  const call = await boardWrite(p);
  await approveOnBoard(p);
  const asked = decision(pre(p, call.tool, call.args));
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, /Ana aprovou no board; esta operação pede a sua confirmação agora/);
  assert.match(stamped(asked), /aval de Ana \(conversa\) · aval do board de Ana_$/);
  // A refused confirmation leaves the board approval unused, and the write stays to push.
  const target = (await boardItem(p)).writes[0]!.targets.jira!;
  assert.equal(target.approval?.used, false);
  assert.equal(target.status, 'to-push');
});

test('irreversible from the board: an approval with no confirmed message, or still to confirm, is not named', async (t) => {
  const p = await project(t);
  await setClass(p, { class: 'irreversible' });
  const call = await boardWrite(p);
  const path = join(boardDir('exemplo', p.env), 'items', 'jira-DEMO-1.json');
  const item = await boardItem(p);
  const tw = item.writes[0]!.targets.jira!;
  tw.approval = { by: 'Ana', at: '2026-12-21T10:30:00.000Z', hashes: Object.values(tw.hashes), used: false };
  await writeFile(path, JSON.stringify(item));
  const old = decision(pre(p, call.tool, call.args));
  delete tw.approval;
  await writeFile(path, JSON.stringify(item));
  p.chat.submit(`Aprovo subir jira-DEMO-1 para jira (sha256 ${lineHashes(tw).join(',')})`);
  const waiting = decision(pre(p, call.tool, call.args));
  for (const asked of [old, waiting]) {
    assert.equal(asked.permissionDecision, 'ask');
    assert.doesNotMatch(asked.permissionDecisionReason, /aprovou no board/);
    assert.match(stamped(asked), /aval de Ana \(conversa\)_$/);
  }
});

test('irreversible from the board with an argument the factory cannot check: the board approval is not named', async (t) => {
  const p = await project(t);
  const TRANSITION = 'mcp__mcp-atlassian__jira_transition_issue';
  await editManifest(p, (m) => {
    m.targets.jira.writeTools[TRANSITION].class = 'irreversible';
  });
  const call = await boardWrite(p, '<write op="transition_issue" issue="DEMO-1" state="refined" />');
  await approveOnBoard(p);
  const asked = decision(pre(p, call.tool, { ...call.args, transition_id: '31' }));
  assert.equal(asked.permissionDecision, 'ask');
  assert.match(asked.permissionDecisionReason, /A fábrica não confere transition_id desta chamada/);
  assert.doesNotMatch(asked.permissionDecisionReason, /aprovou no board/);
  assert.notEqual((await boardItem(p)).writes[0]!.targets.jira!.approval?.used, true);
});

test('irreversible with no person in factory/local.yaml: denied, from the board too', async (t) => {
  const p = await project(t, '# no person\n');
  await setClass(p, { class: 'irreversible' });
  const call = await boardWrite(p);
  const denied = decision(pre(p, call.tool, call.args));
  assert.equal(denied.permissionDecision, 'deny');
  assert.match(denied.permissionDecisionReason, /Falta o seu nome em factory\/local\.yaml/);
});

test('external with approval: ask is confirmed in the conversation, as irreversible, and the board approval is kept', async (t) => {
  const p = await project(t);
  await setClass(p, { approval: 'ask' });
  const call = await boardWrite(p);
  await approveOnBoard(p);
  assert.equal(decision(pre(p, call.tool, call.args)).permissionDecision, 'ask');
  assert.notEqual((await boardItem(p)).writes[0]!.targets.jira!.approval?.used, true);
});

test('a class the hook does not know is denied, not treated as external', async (t) => {
  const p = await project(t);
  startStation(p);
  for (const cls of ['read', 'destructive']) {
    await setClass(p, { class: cls });
    const denied = decision(pre(p, WRITE, call()));
    assert.equal(denied.permissionDecision, 'deny');
    assert.match(denied.permissionDecisionReason, new RegExp(`não conhece a classe ${cls}`));
  }
});
