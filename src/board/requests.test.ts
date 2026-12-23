import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setLocale } from '../i18n/locale.js';
import { tempDir } from '../testing/fixtures.js';
import { recordBatch } from './batch.js';
import { runCommands } from './commands.js';
import { lineHashes, type Item, type LineRequest } from './items.js';
import { confirmRequests, dropRequest } from './requests.js';
import { BoardBusyError, BoardStore } from './store.js';
import { testManifest } from './test-manifest.js';

setLocale('pt-BR');

/** What the hooks call to confirm: the cases that take two items or two processes at once. */

const AT = '2026-11-27T12:00:00.000Z';
const yes = () => ({ confirmed: true }) as const;

/** Two items, each with a request of the session `s1`; the first one also has one of `s2`. */
async function setup(t: Parameters<typeof tempDir>[0]) {
  const store = await BoardStore.open(await tempDir(t), 'exemplo');
  const manifest = testManifest();
  const read = async (n: number) => (await store.readItem<Item>(`jira-DEMO-${n}`))!;
  for (const [n, session] of [[1, 's1'], [2, 's1'], [1, 's2']] as const) {
    const lote = `<write op="add_comment" issue="DEMO-${n}"><field name="comment"><p>Ok.</p></field></write>`;
    if (session === 's1') await recordBatch(store, manifest, { station: 'refinar', issue: `DEMO-${n}`, lote, at: AT });
    const line = `Aprovo subir jira-DEMO-${n} para jira (sha256 ${lineHashes((await read(n)).writes[0]!.targets.jira!).join(',')})`;
    const [result] = await runCommands({ store, manifest, person: 'Ana', at: AT, session, message: `m-${session}` }, [line]);
    assert.deepEqual([result!.ok, result!.waiting], [true, true], result!.message);
  }
  const approved = async (n: number) => (await read(n)).writes[0]!.targets.jira!.approval?.session;
  return { store, read, approved };
}

test('confirm: every item of the session, or only the one asked for; another session is left alone', async (t) => {
  const { store, read, approved } = await setup(t);
  assert.deepEqual((await confirmRequests(store, { session: 's1', item: 'jira-DEMO-2' }, yes)).map((o) => [o.item, o.result]), [['jira-DEMO-2', 'confirmed']]);
  assert.deepEqual([await approved(1), await approved(2)], [undefined, 's1']);
  const outcomes = await confirmRequests(store, { session: 's1' }, yes);
  assert.deepEqual(outcomes.map((o) => [o.item, o.result]), [['jira-DEMO-1', 'confirmed']]);
  assert.deepEqual([await approved(1), (await read(1)).requests?.map((r) => r.session)], ['s1', ['s2']]);
  assert.deepEqual(await confirmRequests(store, { session: 's1' }, yes), []);
  assert.deepEqual(await confirmRequests(store, { session: 's1', item: 'jira-DEMO-9' }, yes), []);
});

test('confirm: a request removed while the conversation was read does not come back, and a busy board keeps it waiting', async (t) => {
  const { store, read, approved } = await setup(t);
  const busy = Object.create(store) as BoardStore;
  busy.updateItem = async () => {
    throw new BoardBusyError('ocupado');
  };
  const [waiting] = await confirmRequests(busy, { session: 's1', item: 'jira-DEMO-1' }, yes);
  assert.deepEqual([waiting!.result, 'reason' in waiting! && waiting.reason], ['waiting', 'ocupado']);

  const racing = Object.create(store) as BoardStore;
  racing.updateItem = async (id, change) => {
    await store.updateItem<Item>(id, (item) => dropRequest(item!, item!.requests![0]!));
    return store.updateItem(id, change);
  };
  assert.deepEqual(await confirmRequests(racing, { session: 's1', item: 'jira-DEMO-1' }, yes), []);
  assert.deepEqual([await approved(1), (await read(1)).requests?.length], [undefined, 1]);
});

test('confirm: a stored line of another item or target is dropped', async (t) => {
  const { store, read, approved } = await setup(t);
  const edit = (n: number, change: Partial<LineRequest>) => store.updateItem<Item>(`jira-DEMO-${n}`, (item) => ({ ...item!, requests: [{ ...item!.requests![0]!, ...change }] }));
  await edit(1, { line: (await read(2)).requests![0]!.line });
  await edit(2, { target: 'github' });
  assert.deepEqual((await confirmRequests(store, { session: 's1' }, yes)).map((o) => o.result), ['dropped', 'dropped']);
  assert.deepEqual([await approved(1), await approved(2), (await read(1)).requests], [undefined, undefined, undefined]);
});
