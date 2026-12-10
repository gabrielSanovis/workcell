import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { recordBatch } from './batch.js';
import type { Item } from './items.js';
import { recordResult } from './result.js';
import { BoardStore } from './store.js';
import { testManifest } from './test-manifest.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

/** O resultado de uma chamada vai para a escrita certa: argumento a argumento, não por trecho de texto. */

const AT = '2026-11-27T12:00:00.000Z';
const TRANSITION = 'mcp__mcp-atlassian__jira_transition_issue';
const CREATE = 'mcp__mcp-atlassian__jira_create_issue';

async function store(t: TestContext): Promise<BoardStore> {
  const dir = await mkdtemp(join(tmpdir(), 'board-result-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return BoardStore.open(dir, 'exemplo');
}

const status = async (s: BoardStore, id: string, index = 0) => (await s.readItem<Item>(id))!.writes[index]!.targets.jira!.status;

test('chave que é prefixo de outra: a transição de DEMO-12 não é registrada em DEMO-1', async (t) => {
  const s = await store(t);
  const m = testManifest();
  for (const key of ['DEMO-1', 'DEMO-12']) await recordBatch(s, m, { station: 'refinar', issue: key, lote: `<write op="transition_issue" issue="${key}" state="refined" />`, at: AT });
  const outcome = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: TRANSITION, tool_input: { issue_key: 'DEMO-12', transition_id: '31' }, tool_response: 'ok' }, AT);
  assert.deepEqual(outcome, { action: 'enviado', item: 'jira-DEMO-12', target: 'jira' });
  assert.equal(await status(s, 'jira-DEMO-1'), 'a-subir');
  assert.equal(await status(s, 'jira-DEMO-12'), 'enviado');
});

test('escrita só com marcadores ainda sem chave não casa com qualquer transição', async (t) => {
  const s = await store(t);
  const m = testManifest();
  const lote = '<write op="create_subtask" parent="DEMO-1" ref="t1"><field name="summary">Fatia</field></write><write op="transition_issue" issue="t1" state="ready" />';
  const batch = await recordBatch(s, m, { station: 'tickets', issue: 'DEMO-1', lote, at: AT });
  const transition = batch.calls.find((c) => c.tool === TRANSITION)!;
  assert.match(String(transition.args.issue_key), /^<chave de t1/);
  const other = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: TRANSITION, tool_input: { issue_key: 'OUTRO-5', transition_id: '31' }, tool_response: 'ok' }, AT);
  assert.equal(other.action, 'ignorado');
  // Com a subtarefa criada, a chave dela confere a transição.
  await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: CREATE, tool_input: batch.calls[0]!.args, tool_response: '{"key":"DEMO-40"}' }, AT);
  const wrong = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: TRANSITION, tool_input: { issue_key: 'DEMO-41', transition_id: '31' }, tool_response: 'ok' }, AT);
  assert.equal(wrong.action, 'ignorado');
  const right = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: TRANSITION, tool_input: { issue_key: 'DEMO-40', transition_id: '31' }, tool_response: 'ok' }, AT);
  assert.deepEqual(right, { action: 'enviado', item: transition.item, target: 'jira' });
});

test('título que é começo de outro: a chave criada para "Nova tela" não vai para "Nova"', async (t) => {
  const s = await store(t);
  const m = testManifest();
  const lote = '<write op="create_subtask" parent="DEMO-1"><field name="summary">Nova</field></write><write op="create_subtask" parent="DEMO-1"><field name="summary">Nova tela</field></write>';
  const batch = await recordBatch(s, m, { station: 'tickets', issue: 'DEMO-1', lote, at: AT });
  const [nova, novaTela] = batch.calls;
  const outcome = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: CREATE, tool_input: novaTela!.args, tool_response: '{"key":"DEMO-9"}' }, AT);
  assert.deepEqual(outcome, { action: 'enviado', item: novaTela!.item, target: 'jira', key: 'DEMO-9' });
  assert.deepEqual((await s.readItem<Item>(nova!.item))!.keys, {});
});

test('o carimbo que o hook acrescenta no fim do texto não impede o registro', async (t) => {
  const s = await store(t);
  const m = testManifest();
  const lote = '<write op="add_comment" issue="DEMO-3"><field name="comment"><p>Feito.</p></field></write>';
  const batch = await recordBatch(s, m, { station: 'refinar', issue: 'DEMO-3', lote, at: AT });
  const args = { ...batch.calls[0]!.args, comment: `${String(batch.calls[0]!.args.comment)}\n\n----\n_fábrica exemplo · estação refinar_` };
  const outcome = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: 'mcp__mcp-atlassian__jira_add_comment', tool_input: args, tool_response: 'ok' }, AT);
  assert.equal(outcome.action, 'enviado');
});

test('transição sem comentário: o comment que o hook acrescenta só com o carimbo não impede o registro', async (t) => {
  const s = await store(t);
  const m = testManifest();
  await recordBatch(s, m, { station: 'refinar', issue: 'DEMO-5', lote: '<write op="transition_issue" issue="DEMO-5" state="refined" />', at: AT });
  const stamped = { issue_key: 'DEMO-5', transition_id: '31', comment: '----\n_fábrica exemplo · estação refinar_' };
  assert.deepEqual(await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: TRANSITION, tool_input: stamped, tool_response: 'ok' }, AT), { action: 'enviado', item: 'jira-DEMO-5', target: 'jira' });
  // Um comment com outro texto não é o carimbo: não casa.
  await recordBatch(s, m, { station: 'refinar', issue: 'DEMO-6', lote: '<write op="transition_issue" issue="DEMO-6" state="refined" />', at: AT });
  const other = await recordResult(s, m, { hook_event_name: 'PostToolUse', tool_name: TRANSITION, tool_input: { issue_key: 'DEMO-6', transition_id: '31', comment: 'outro texto' }, tool_response: 'ok' }, AT);
  assert.equal(other.action, 'ignorado');
});

test('link para uma issue que o lote não toca: a chamada sai com a chave dela, esteja ela no board ou não', async (t) => {
  const s = await store(t);
  const m = testManifest();
  await s.updateItem<Item>('jira-DEMO-2', () => ({ id: 'jira-DEMO-2', keys: { jira: 'DEMO-2' }, writes: [] }));
  for (const to of ['DEMO-2', 'DEMO-3']) {
    const batch = await recordBatch(s, m, { station: 'tickets', issue: 'DEMO-1', lote: `<write op="link_issues" type="Relates" from="DEMO-1" to="${to}" />`, at: AT });
    assert.deepEqual(batch.waiting, [], to);
    assert.deepEqual([batch.calls[0]!.args.inward_issue_key, batch.calls[0]!.args.outward_issue_key], ['DEMO-1', to]);
  }
});
