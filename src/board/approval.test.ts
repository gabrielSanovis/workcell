import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { recordBatch } from './batch.js';
import { runCommands, type CommandContext } from './commands.js';
import { readPerson } from './config.js';
import { lineHashes, type Item } from './items.js';
import { confirmRequests } from './requests.js';
import { BoardStore } from './store.js';
import { testManifest } from './test-manifest.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

/** O aval por linha da tela cobre só as escritas que a tela mostrou, também as sem texto. */

const AT = '2026-11-27T12:00:00.000Z';
const COMMENT = '<write op="add_comment" issue="DEMO-1"><field name="comment"><p>Ok.</p></field></write>';
const TRANSITION = '<write op="transition_issue" issue="DEMO-1" state="refined" />';

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'board-aval-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function setup(t: TestContext) {
  const store = await BoardStore.open(await tempDir(t), 'exemplo');
  const manifest = testManifest();
  await recordBatch(store, manifest, { station: 'refinar', issue: 'DEMO-1', lote: COMMENT, at: AT });
  const item = (await store.readItem<Item>('jira-DEMO-1'))!;
  const line = `Aprovo subir jira-DEMO-1 para jira (sha256 ${lineHashes(item.writes[0]!.targets.jira!).join(',')})`;
  const ctx: CommandContext = { store, manifest, person: 'Ana', at: AT, session: 's1', message: 'm1' };
  return { store, manifest, line, ctx };
}

const approvals = async (store: BoardStore) => (await store.readItem<Item>('jira-DEMO-1'))!.writes.map((w) => w.targets.jira!.approval?.by);

test('escrita sem texto gravada depois não ganha aval pela linha antiga', async (t) => {
  const { store, manifest, line, ctx } = await setup(t);
  await recordBatch(store, manifest, { station: 'refinar', issue: 'DEMO-1', lote: TRANSITION, at: '2026-11-27T12:05:00.000Z' });
  const [result] = await runCommands(ctx, [line]);
  assert.equal(result!.ok, false);
  assert.match(result!.message, /hash diferente/);
  assert.deepEqual(await approvals(store), [undefined, undefined]);
});

test('escrita gravada por outra sessão entre a leitura e a trava também é conferida', async (t) => {
  const { store, manifest, line, ctx } = await setup(t);
  // Outra sessão grava a transição no instante entre a conferência e a gravação do aval.
  const racing = Object.create(store) as BoardStore;
  racing.updateItem = async (id, change) => {
    await recordBatch(store, manifest, { station: 'refinar', issue: 'DEMO-1', lote: TRANSITION, at: '2026-11-27T12:05:00.000Z' });
    return store.updateItem(id, change);
  };
  const [result] = await runCommands({ ...ctx, store: racing }, [line]);
  assert.equal(result!.ok, false);
  assert.deepEqual(await approvals(store), [undefined, undefined]);
});

test('a linha com a identidade de cada escrita aberta aprova, inclusive a sem texto', async (t) => {
  const { store, manifest, ctx } = await setup(t);
  await recordBatch(store, manifest, { station: 'refinar', issue: 'DEMO-1', lote: TRANSITION, at: '2026-11-27T12:05:00.000Z' });
  const item = (await store.readItem<Item>('jira-DEMO-1'))!;
  const hashes = item.writes.flatMap((w) => lineHashes(w.targets.jira!));
  const [result] = await runCommands(ctx, [`Aprovo subir jira-DEMO-1 para jira (sha256 ${hashes.join(',')})`]);
  assert.equal(result!.ok, true, result!.message);
  assert.deepEqual(await approvals(store), [undefined, undefined], 'só depois de confirmada');
  await confirmRequests(store, { session: 's1' }, () => ({ confirmed: true }));
  assert.deepEqual(await approvals(store), ['Ana', 'Ana']);
});

test('person vazio não lê a linha seguinte do local.yaml', async (t) => {
  const root = await tempDir(t);
  await mkdir(join(root, 'factory'));
  await writeFile(join(root, 'factory/local.yaml'), 'person:\nmachine: claude-code\n');
  assert.equal(await readPerson(root), '');
  await writeFile(join(root, 'factory/local.yaml'), 'person: "Ana Lima"  # quem aprova\n');
  assert.equal(await readPerson(root), 'Ana Lima');
});
