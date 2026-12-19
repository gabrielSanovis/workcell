import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { recordBatch } from './batch.js';
import type { Item } from './items.js';
import { recordResult } from './result.js';
import { BoardStore } from './store.js';
import { githubTestManifest } from './test-manifest.js';
import { setLocale } from '../i18n/locale.js';

setLocale('en');

/** The board with GitHub Issues: batches become GitHub calls, and their results find the right write. */

const AT = '2026-12-18T12:00:00.000Z';
const READ = 'mcp__github__issue_read';
const CREATE = 'mcp__github__create_issue';
const LABELS = 'mcp__github__update_issue_labels';
const COMMENT = 'mcp__github__add_issue_comment';
const REPO = { owner: 'octo-org', repo: 'app' };

async function store(t: TestContext): Promise<BoardStore> {
  const dir = await mkdtemp(join(tmpdir(), 'board-github-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return BoardStore.open(dir, 'exemplo');
}

const target = async (s: BoardStore, id: string, index = 0) => (await s.readItem<Item>(id))!.writes[index]!.targets.github!;

test('reading an issue with issue_read get registers the item with its PROJECT-N key, status and type', async (t) => {
  const s = await store(t);
  const m = githubTestManifest();
  const issue = { number: 7, title: 'Login', body: 'Text', labels: [{ name: 'factory:refined' }, { name: 'Story' }], updated_at: '2026-12-01T00:00:00Z' };
  const input = { method: 'get', ...REPO, issue_number: 7 };
  const outcome = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: READ, tool_input: input, tool_response: JSON.stringify(issue) }, AT);
  assert.deepEqual(outcome, { action: 'read', item: 'github-DEMO-7' });
  const item = (await s.readItem<Item>('github-DEMO-7'))!;
  assert.equal(item.source?.status, 'factory:refined');
  assert.equal(item.source?.type, 'Story');
  const comments = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: READ, tool_input: { ...input, method: 'get_comments' }, tool_response: '[]' }, AT);
  assert.equal(comments.action, 'ignored');
});

test('a comment batch becomes add_issue_comment; its result is recorded on the write', async (t) => {
  const s = await store(t);
  const m = githubTestManifest();
  const lote = '<write op="add_comment" issue="DEMO-7"><field name="comment"><p>Done *now*</p></field></write>';
  const batch = await recordBatch(s, m, { station: 'refinar', issue: 'DEMO-7', lote, at: AT });
  const call = batch.calls[0]!;
  assert.equal(call.tool, COMMENT);
  assert.deepEqual(call.args, { ...REPO, issue_number: 7, body: 'Done \\*now\\*' });
  const stamped = { ...call.args, body: `${String(call.args.body)}\n\n----\n_factory exemplo_` };
  const outcome = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: COMMENT, tool_input: stamped, tool_response: '{"id":1}' }, AT);
  assert.deepEqual(outcome, { action: 'pushed', item: 'github-DEMO-7', target: 'github' });
});

test('sub-issue created in the batch: its number from the URL resolves the placeholder of the transition', async (t) => {
  const s = await store(t);
  const m = githubTestManifest();
  const lote = '<write op="create_subtask" parent="DEMO-1" ref="t1"><field name="summary">Slice</field></write><write op="transition_issue" issue="t1" state="ready" />';
  const batch = await recordBatch(s, m, { station: 'tickets', issue: 'DEMO-1', lote, at: AT });
  const create = batch.calls.find((c) => c.tool === CREATE)!;
  assert.deepEqual(create.args, { ...REPO, title: 'Slice', parent_issue_number: 1 });
  const transition = batch.calls.find((c) => c.tool === LABELS)!;
  assert.match(String(transition.args.issue_number), /^<chave de t1/);
  const response = '{"id":991,"url":"https://github.com/octo-org/app/issues/40"}';
  const created = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: CREATE, tool_input: create.args, tool_response: response }, AT);
  assert.deepEqual(created, { action: 'pushed', item: create.item, target: 'github', key: 'DEMO-40' });
  const labels = (n: number) => ({ hook_event_name: 'PostToolUse', tool_name: LABELS, tool_input: { ...REPO, issue_number: n, labels: ['factory:ready'] }, tool_response: '{}' });
  assert.equal((await recordResult(s, m, labels(41), AT)).action, 'ignored');
  assert.deepEqual(await recordResult(s, m, labels(40), AT), { action: 'pushed', item: transition.item, target: 'github' });
});

test('a write GitHub cannot express stays pending with the reason', async (t) => {
  const s = await store(t);
  const m = githubTestManifest();
  const lote = '<write op="transition_issue" issue="DEMO-7" state="refined"><field name="comment"><p>why</p></field></write>';
  await recordBatch(s, m, { station: 'refinar', issue: 'DEMO-7', lote, at: AT });
  const tw = await target(s, 'github-DEMO-7');
  assert.equal(tw.status, 'pending');
  assert.match(tw.reason ?? '', /comment in transition_issue/);
});

test('a read of another repository does not touch the item with the same number', async (t) => {
  const s = await store(t);
  const m = githubTestManifest();
  const input = { method: 'get', owner: 'other-org', repo: 'lib', issue_number: 5 };
  const read = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: READ, tool_input: input, tool_response: '{"number":5,"title":"Not ours"}' }, AT);
  assert.equal(read.action, 'ignored');
  const missing = await recordResult(s, m, { hook_event_name: 'PostToolUseFailure', tool_name: READ, tool_input: input, error: '404 Not Found' }, AT);
  assert.equal(missing.action, 'ignored');
  assert.equal(await s.readItem<Item>('github-DEMO-5'), undefined);
});
