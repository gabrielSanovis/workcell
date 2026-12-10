import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateManifest } from '../generate/manifest.js';
import { LoteError } from '../lote/html.js';
import { loadModel, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { BatchError, batchText, recordBatch } from './batch.js';
import { createLocalItem, type Item } from './items.js';
import type { Manifest } from './manifest.js';
import { renderForHook } from './render.js';
import { recordResult } from './result.js';
import { BoardStore } from './store.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

/** O `record_batch` e o registro do resultado de cada chamada (spec 005). */

let cached: Manifest | undefined;
async function manifest(t: Parameters<typeof tempDir>[0]): Promise<Manifest> {
  if (cached) return cached;
  const root = await tempDir(t);
  await writeTree(root, projectFixture(PROJECT_CONFIG));
  cached = JSON.parse(generateManifest(await loadModel(root))[0]!.content) as Manifest;
  return cached;
}

async function setup(t: Parameters<typeof tempDir>[0]) {
  return { store: await BoardStore.open(await tempDir(t), 'exemplo'), manifest: await manifest(t) };
}

const AT = '2026-11-27T12:00:00.000Z';
const TICKETS = `<<<LOTE
<write op="create_subtask" parent="DEMO-1" ref="t1">
  <field name="summary">Fatia 1</field>
  <field name="description"><p>Total por <strong>prateleira</strong>.</p></field>
  <field name="labels">fatia, piloto</field>
</write>
<write op="create_subtask" parent="DEMO-1" ref="t2"><field name="summary">Fatia 2</field></write>
<write op="link_issues" type="Blocks" from="t1" to="t2" />
<write op="transition_issue" issue="DEMO-1" state="ready" />
LOTE>>>`;

test('record_batch grava o lote, cria os itens dos ref e devolve as chamadas prontas, na ordem', async (t) => {
  const { store, manifest: m } = await setup(t);
  const result = await recordBatch(store, m, { station: 'tickets', issue: 'DEMO-1', lote: TICKETS, at: AT });
  assert.deepEqual(result.waiting, []);
  assert.deepEqual(
    result.calls.map((c) => [c.write, c.tool]),
    [
      [1, 'mcp__mcp-atlassian__jira_create_issue'],
      [2, 'mcp__mcp-atlassian__jira_create_issue'],
      [3, 'mcp__mcp-atlassian__jira_create_issue_link'],
      [4, 'mcp__mcp-atlassian__jira_transition_issue'],
    ],
  );
  assert.deepEqual(result.calls[0]!.args, {
    project_key: 'DEMO',
    summary: 'Fatia 1',
    issue_type: 'Subtask',
    description: 'Total por **prateleira**.',
    additional_fields: '{"parent":"DEMO-1","labels":["fatia","piloto"]}',
  });
  assert.deepEqual(result.calls[2]!.args, { link_type: 'Blocks', inward_issue_key: '<chave de t1 no jira>', outward_issue_key: '<chave de t2 no jira>' });
  assert.deepEqual(result.calls[3]!.args, { issue_key: 'DEMO-1', transition_id: '<id da transição para "Pronto para dev">' });
  const items = await store.listItems<Item>();
  const issue = items.find((i) => i.id === 'jira-DEMO-1')!;
  assert.deepEqual([issue.state, issue.station, issue.writes.map((w) => w.op)], ['ready', 'tickets', ['transition_issue']]);
  assert.equal(issue.writes[0]!.stamp, 'fábrica exemplo · estação tickets · máquina fatiador@1.0.0 · sonnet medium');
  const t1 = items.find((i) => i.ref === 't1')!;
  assert.deepEqual([t1.parent, t1.keys, t1.writes.map((w) => w.op)], ['jira-DEMO-1', {}, ['create_subtask', 'link_issues']]);
  assert.deepEqual(t1.writes[0]!.html, { summary: 'Fatia 1', description: '<p>Total por <strong>prateleira</strong>.</p>', labels: ['fatia', 'piloto'] });
  assert.equal(t1.writes[0]!.targets.jira!.status, 'a-subir');
  assert.match(batchText(result), /^Lote gravado no board \(3 itens\)\.\nAgora chame cada ferramenta abaixo, na ordem/);
});

test('lote recusado pelo parser, ou com escrita fora do can da máquina, não grava nada', async (t) => {
  const { store, manifest: m } = await setup(t);
  await assert.rejects(recordBatch(store, m, { station: 'tickets', issue: 'DEMO-1', lote: '<write op="add_comment" issue="DEMO-1"><field name="comment"><div>x</div></field></write>', at: AT }), LoteError);
  await assert.rejects(recordBatch(store, m, { station: 'refinar', issue: 'DEMO-1', lote: TICKETS, at: AT }), (e: Error) => e instanceof BatchError && /não pode fazer create_subtask/.test(e.message));
  await assert.rejects(recordBatch(store, m, { station: 'nenhuma', issue: 'DEMO-1', lote: TICKETS, at: AT }), /a estação nenhuma não existe/);
  assert.deepEqual(await store.listItems(), []);
});

test('marcação que o destino não cobre deixa a escrita pendente, com o motivo, sem chamada', async (t) => {
  const { store, manifest: m } = await setup(t);
  const lote = '<write op="update_issue" issue="DEMO-1"><field name="description"><pre><code>a {code} b</code></pre></field></write>';
  const result = await recordBatch(store, m, { station: 'refinar', issue: 'DEMO-1', lote, at: AT });
  assert.deepEqual(result.calls, []);
  assert.match(result.waiting[0]!.reason, /^o Jira não cobre esta marcação \(description: /);
  assert.equal((await store.readItem<Item>('jira-DEMO-1'))!.writes[0]!.targets.jira!.status, 'pendente');
  const hook = renderForHook(lote, m);
  assert.ok(hook.ok && hook.rendered.jira === '' && hook.notCovered.jira!.length === 1);
});

test('item do board (local-<n>) sem chave no destino: o lote fica no board e espera, sem chamada', async (t) => {
  const { store, manifest: m } = await setup(t);
  const local = await createLocalItem(store, { title: 'Cupom', type: 'História', text: 'colado', at: AT });
  const lote = `<write op="update_issue" issue="${local.id}"><field name="summary">Cupom no PDV</field></write><write op="transition_issue" issue="${local.id}" state="refined" />`;
  const result = await recordBatch(store, m, { station: 'refinar', issue: local.id, lote, at: AT });
  assert.deepEqual(result.calls, []);
  assert.deepEqual(result.waiting.map((w) => w.reason), ['aguardando a issue de local-1 no Jira', 'aguardando a issue de local-1 no Jira']);
  const item = (await store.readItem<Item>('local-1'))!;
  assert.deepEqual([item.state, item.source?.type, item.writes.length], ['refined', 'História', 2]);
  await assert.rejects(recordBatch(store, m, { station: 'refinar', issue: 'local-9', lote: lote.replace(/local-1/g, 'local-9'), at: AT }), /o board não tem o item local-9/);
});

test('resultado: criação guarda a chave devolvida no item e no mapa; leitura da origem registra o item', async (t) => {
  const { store, manifest: m } = await setup(t);
  const { calls } = await recordBatch(store, m, { station: 'tickets', issue: 'DEMO-1', lote: TICKETS, at: AT });
  const created = await recordResult(store, m, { hook_event_name: 'PostToolUse', tool_name: calls[0]!.tool, tool_input: calls[0]!.args, tool_response: [{ type: 'text', text: '{"message":"ok","issue":{"key":"DEMO-7","summary":"Fatia 1"}}' }] }, AT);
  assert.deepEqual(created, { action: 'enviado', item: calls[0]!.item, target: 'jira', key: 'DEMO-7' });
  assert.equal((await store.readKeys())['jira:DEMO-7'], calls[0]!.item);
  const linkInput = { link_type: 'Blocks', inward_issue_key: 'DEMO-7', outward_issue_key: 'DEMO-8' };
  assert.equal((await recordResult(store, m, { hook_event_name: 'PostToolUse', tool_name: calls[2]!.tool, tool_input: linkInput, tool_response: 'ok' }, AT)).action, 'enviado');
  const other = await recordResult(store, m, { hook_event_name: 'PostToolUse', tool_name: calls[0]!.tool, tool_input: { summary: 'outra' }, tool_response: 'ok' }, AT);
  assert.equal(other.action, 'ignorado');
  const read = await recordResult(store, m, { hook_event_name: 'PostToolUse', tool_name: 'mcp__mcp-atlassian__jira_get_issue', tool_input: { issue_key: 'DEMO-2' }, tool_response: { content: [{ type: 'text', text: '{"key":"DEMO-2","fields":{"summary":"Outra","status":{"name":"To Do"}}}' }] } }, AT);
  assert.deepEqual(read, { action: 'lido', item: 'jira-DEMO-2' });
  assert.deepEqual([(await store.readItem<Item>('jira-DEMO-2'))!.source?.summary], ['Outra']);
  const gone = await recordResult(store, m, { hook_event_name: 'PostToolUseFailure', tool_name: 'mcp__mcp-atlassian__jira_get_issue', tool_input: { issue_key: 'DEMO-2' }, error: 'Issue Does Not Exist (404)' }, AT);
  assert.equal(gone.action, 'lido');
  assert.equal((await store.readItem<Item>('jira-DEMO-2'))!.missingAtSource, true);
  assert.equal((await recordResult(store, m, { tool_name: 'mcp__mcp-atlassian__jira_search', tool_input: {} }, AT)).action, 'ignorado');
  assert.equal((await recordResult(store, m, { tool_name: 'mcp__outro__x' }, AT)).action, 'ignorado');
});

test('resultado: resposta embrulhada em result (mcp-atlassian 0.24.x) guarda tipo, status e chave criada', async (t) => {
  const { store, manifest: m } = await setup(t);
  const wrap = (inner: unknown) => [{ type: 'text', text: JSON.stringify({ result: JSON.stringify(inner) }) }];
  const issue = { id: '1941650', key: 'DEMO-3', summary: 'Enquadramento', status: { name: 'Analysis' }, issue_type: { name: 'Bug' }, updated: '2026-12-02 18:08:59' };
  const readIssue = (response: unknown) => recordResult(store, m, { hook_event_name: 'PostToolUse', tool_name: 'mcp__mcp-atlassian__jira_get_issue', tool_input: { issue_key: 'DEMO-3' }, tool_response: response }, AT);
  assert.deepEqual(await readIssue(wrap(issue)), { action: 'lido', item: 'jira-DEMO-3' });
  const source = (await store.readItem<Item>('jira-DEMO-3'))!.source;
  assert.deepEqual([source?.summary, source?.status, source?.type, source?.updated], ['Enquadramento', 'Analysis', 'Bug', '2026-12-02 18:08:59']);
  assert.equal((await store.readItem<Item>('jira-DEMO-3'))!.changedAtSource, false);
  // Outra leitura com outra data de atualização, envelope com campo a mais e `result` já em objeto: o board vê a mudança na origem.
  await readIssue([{ type: 'text', text: JSON.stringify({ result: { ...issue, status: { name: 'To Dev' }, updated: '2026-12-02 18:53:21' }, _meta: {} }) }]);
  const changed = (await store.readItem<Item>('jira-DEMO-3'))!;
  assert.deepEqual([changed.source?.status, changed.source?.updated, changed.changedAtSource], ['To Dev', '2026-12-02 18:53:21', true]);
  const { calls } = await recordBatch(store, m, { station: 'tickets', issue: 'DEMO-1', lote: TICKETS, at: AT });
  const created = await recordResult(store, m, { hook_event_name: 'PostToolUse', tool_name: calls[0]!.tool, tool_input: calls[0]!.args, tool_response: wrap({ message: 'ok', issue: { key: 'DEMO-7', summary: 'Fatia 1' } }) }, AT);
  assert.deepEqual(created, { action: 'enviado', item: calls[0]!.item, target: 'jira', key: 'DEMO-7' });
});

test('nova tentativa: subtarefa que já tem chave não é criada de novo, e o link usa a chave dela', async (t) => {
  const { store, manifest: m } = await setup(t);
  const first = await recordBatch(store, m, { station: 'tickets', issue: 'DEMO-1', lote: TICKETS, at: AT });
  const create1 = first.calls[0]!;
  await recordResult(store, m, { hook_event_name: 'PostToolUse', tool_name: create1.tool, tool_input: create1.args, tool_response: '{"issue":{"key":"DEMO-7"}}' }, AT);
  const again = await recordBatch(store, m, { station: 'tickets', issue: 'DEMO-1', lote: TICKETS, at: '2026-11-27T13:00:00.000Z' });
  assert.deepEqual(again.skipped, [{ write: 1, item: create1.item, target: 'jira', key: 'DEMO-7' }]);
  assert.deepEqual(again.calls.map((c) => c.write), [2, 3, 4]);
  assert.equal(again.calls[1]!.args.inward_issue_key, 'DEMO-7');
  assert.match(batchText(again), /Já existem no destino e não são criadas de novo:\n- escrita 1 \(.*\): DEMO-7 no jira/);
  const items = await store.listItems<Item>();
  assert.equal(items.filter((i) => i.ref === 't1').length, 1);
});

test('issue que mudou na origem: record_batch avisa antes do aval', async (t) => {
  const { store, manifest: m } = await setup(t);
  await store.updateItem<Item>('jira-DEMO-1', () => ({ id: 'jira-DEMO-1', keys: { jira: 'DEMO-1' }, writes: [], changedAtSource: true }));
  const result = await recordBatch(store, m, { station: 'refinar', issue: 'DEMO-1', lote: '<write op="transition_issue" issue="DEMO-1" state="refined" />', at: AT });
  assert.match(batchText(result), /^Lote gravado no board \(1 item\)\.\nAtenção: a issue DEMO-1 mudou na origem desde a última escrita da fábrica: diga isso à pessoa antes de pedir o aval\./);
});
