import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { recordBatch } from './batch.js';
import type { Item } from './items.js';
import { BoardBusyError, BoardStore } from './store.js';
import { testManifest } from './test-manifest.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

/** Lote gravado pela metade e nova tentativa; a trava de outra sessão. */

const AT = '2026-11-27T12:00:00.000Z';
const LOTE = `<write op="update_issue" issue="DEMO-1"><field name="summary">Pedido</field></write>
<write op="create_subtask" parent="DEMO-1" ref="t1"><field name="summary">Fatia 1</field></write>
<write op="transition_issue" issue="t1" state="ready" />`;

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'board-retry-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('lote que parou no meio da gravação: a nova tentativa não duplica nem cria a subtarefa de novo', async (t) => {
  const store = await BoardStore.open(await tempDir(t), 'exemplo');
  const manifest = testManifest();
  // A segunda gravação de item falha (board ocupado) na primeira tentativa.
  let saves = 0;
  const flaky = Object.create(store) as BoardStore;
  flaky.updateItem = async (id, change) => {
    if (++saves === 2) throw new BoardBusyError('ocupado');
    return store.updateItem(id, change);
  };
  await assert.rejects(recordBatch(flaky, manifest, { station: 'tickets', issue: 'DEMO-1', lote: LOTE, at: AT }), BoardBusyError);
  const again = await recordBatch(store, manifest, { station: 'tickets', issue: 'DEMO-1', lote: LOTE, at: '2026-11-27T12:01:00.000Z' });
  assert.deepEqual(again.calls.map((c) => c.write), [1, 2, 3]);
  const items = await store.listItems<Item>();
  assert.equal(items.filter((i) => i.ref === 't1').length, 1);
  assert.deepEqual(items.map((i) => i.writes.length).sort(), [1, 2]);
  // Uma terceira tentativa igual também não acrescenta nada.
  await recordBatch(store, manifest, { station: 'tickets', issue: 'DEMO-1', lote: LOTE, at: '2026-11-27T12:02:00.000Z' });
  assert.deepEqual((await store.listItems<Item>()).map((i) => i.writes.length).sort(), [1, 2]);
});

test('subtarefa ainda por subir de um lote anterior é refeita no lugar, não criada outra vez', async (t) => {
  const store = await BoardStore.open(await tempDir(t), 'exemplo');
  const manifest = testManifest();
  const first = '<write op="create_subtask" parent="DEMO-1"><field name="summary">Fatia 1</field><field name="description"><p>v1</p></field></write>';
  const second = '<write op="create_subtask" parent="DEMO-1"><field name="summary">Fatia 1</field><field name="description"><p>v2</p></field></write>';
  await recordBatch(store, manifest, { station: 'tickets', issue: 'DEMO-1', lote: first, at: AT });
  const result = await recordBatch(store, manifest, { station: 'tickets', issue: 'DEMO-1', lote: second, at: '2026-11-27T12:01:00.000Z' });
  assert.match(result.warnings.join('\n'), /já estava no board por subir/);
  const subtasks = (await store.listItems<Item>()).filter((i) => i.parent === 'jira-DEMO-1');
  assert.equal(subtasks.length, 1);
  assert.equal(subtasks[0]!.writes.length, 1);
  assert.equal(subtasks[0]!.writes[0]!.html.description, '<p>v2</p>');
});

test('a trava de outra sessão não é apagada por quem esperou por ela', async (t) => {
  const dir = await tempDir(t);
  const store = await BoardStore.open(dir, 'exemplo', { lockWaitMs: 50 });
  const lock = join(dir, 'items', 'x.json.lock');
  await writeFile(lock, `999:outra:${Date.now()}`);
  await assert.rejects(store.updateItem('x', () => ({ n: 1 })), BoardBusyError);
  assert.equal(await readFile(lock, 'utf8').then((s) => s.startsWith('999:outra:')), true);
});

test('trava velha (pelo instante gravado nela, no relógio do board) é descartada', async (t) => {
  const dir = await tempDir(t);
  // Relógio falso que anda a cada consulta, longe do relógio do sistema.
  let clock = 1_000_000;
  const store = await BoardStore.open(dir, 'exemplo', { lockWaitMs: 50, staleLockMs: 30_000, now: () => (clock += 20) });
  const lock = join(dir, 'items', 'x.json.lock');
  await writeFile(lock, `999:morta:${clock - 60_000}`);
  assert.deepEqual(await store.updateItem('x', () => ({ n: 1 })), { n: 1 });
  // A do próprio relógio, recente, não é velha.
  await writeFile(lock, `999:viva:${clock}`);
  await assert.rejects(store.updateItem('x', () => ({ n: 2 })), BoardBusyError);
});

test('o mesmo lote gravado de novo depois de enviado: não sai de novo, e a estação recebe o aviso', async (t) => {
  const store = await BoardStore.open(await tempDir(t), 'exemplo');
  const manifest = testManifest();
  const lote = '<write op="transition_issue" issue="DEMO-1" state="refined" />';
  const first = await recordBatch(store, manifest, { station: 'refinar', issue: 'DEMO-1', lote, at: AT });
  await store.updateItem<Item>(first.calls[0]!.item, (current) => ({ ...current!, writes: current!.writes.map((w) => ({ ...w, targets: { jira: { ...w.targets.jira!, status: 'enviado', sentAt: '2026-11-27T12:10:00.000Z' } } })) }));
  const again = await recordBatch(store, manifest, { station: 'refinar', issue: 'DEMO-1', lote, at: '2026-11-28T09:00:00.000Z' });
  assert.deepEqual(again.calls, []);
  assert.match(again.warnings.join('\n'), /já foi enviada para jira em 2026-11-27T12:10:00\.000Z; o mesmo lote não sai de novo/);
});
