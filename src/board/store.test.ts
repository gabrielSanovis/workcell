import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { tempDir } from '../testing/fixtures.js';
import { BOARD_FORMAT, BoardBusyError, BoardReadOnlyError, BoardStore, boardDir } from './store.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

interface Counter {
  id: string;
  n: number;
}

test('pasta do board: LOCALAPPDATA no Windows, XDG ou ~/.local/share nos outros', () => {
  assert.equal(boardDir('fab', { LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\H'), join('C:\\L', 'workcell', 'boards', 'fab'));
  assert.equal(boardDir('fab', {}, 'win32', 'C:\\H'), join('C:\\H', 'AppData', 'Local', 'workcell', 'boards', 'fab'));
  assert.equal(boardDir('fab', {}, 'linux', '/h'), join('/h', '.local', 'share', 'workcell', 'boards', 'fab'));
  assert.equal(boardDir('fab', { XDG_DATA_HOME: '/x' }, 'linux', '/h'), join('/x', 'workcell', 'boards', 'fab'));
});

test('abrir cria board.json com a versão do formato; grava e lê itens', async (t) => {
  const dir = await tempDir(t);
  const store = await BoardStore.open(dir, 'fab', { now: () => Date.UTC(2026, 10, 26) });
  const info = JSON.parse(await readFile(join(dir, 'board.json'), 'utf8'));
  assert.deepEqual(info, { format: BOARD_FORMAT, factory: 'fab', createdAt: '2026-11-26T00:00:00.000Z' });
  await store.updateItem<Counter>('jira-DEMO-1', (c) => ({ id: 'jira-DEMO-1', n: (c?.n ?? 0) + 1 }));
  await store.updateItem<Counter>('jira-DEMO-1', (c) => ({ id: 'jira-DEMO-1', n: (c?.n ?? 0) + 1 }));
  assert.deepEqual(await store.readItem<Counter>('jira-DEMO-1'), { id: 'jira-DEMO-1', n: 2 });
  assert.equal(await store.readItem('jira-DEMO-2'), undefined);
  assert.deepEqual(await store.listItems<Counter>(), [{ id: 'jira-DEMO-1', n: 2 }]);
  await store.addKeys({ 'jira:DEMO-9': 'new-x' });
  await store.addKeys({ 'jira:DEMO-10': 'new-y' });
  assert.deepEqual(await store.readKeys(), { 'jira:DEMO-9': 'new-x', 'jira:DEMO-10': 'new-y' });
});

test('id de item com caminho é recusado', async (t) => {
  const store = await BoardStore.open(await tempDir(t), 'fab');
  await assert.rejects(store.readItem('../fora'), /id de item inválido/);
});

test('formato mais novo abre só para leitura', async (t) => {
  const dir = await tempDir(t);
  await BoardStore.open(dir, 'fab');
  await writeFile(join(dir, 'board.json'), JSON.stringify({ format: BOARD_FORMAT + 1, factory: 'fab', createdAt: 'x' }));
  const store = await BoardStore.open(dir, 'fab');
  assert.equal(store.readOnly, true);
  await assert.rejects(store.updateItem('a', () => ({})), BoardReadOnlyError);
});

test('trava de outra sessão: espera e desiste; trava velha é descartada', async (t) => {
  const dir = await tempDir(t);
  const store = await BoardStore.open(dir, 'fab', { lockWaitMs: 50 });
  const lock = join(dir, 'items', 'a.json.lock');
  await writeFile(lock, '');
  await assert.rejects(store.updateItem('a', () => ({ ok: true })), BoardBusyError);
  const old = new Date(Date.now() - 60_000);
  await utimes(lock, old, old);
  assert.deepEqual(await store.updateItem('a', () => ({ ok: true })), { ok: true });
});

test('duas sessões gravando o mesmo item em processos separados não perdem escrita', async (t) => {
  const dir = await tempDir(t);
  await BoardStore.open(dir, 'fab');
  const storeUrl = pathToFileURL(join(import.meta.dirname, 'store.js')).href;
  const script = join(await tempDir(t), 'incrementa.mjs');
  await writeFile(
    script,
    `import { BoardStore } from ${JSON.stringify(storeUrl)};
const store = await BoardStore.open(process.argv[2], 'fab', { lockWaitMs: 20000 });
for (let i = 0; i < 25; i++) await store.updateItem('item', (c) => ({ n: (c?.n ?? 0) + 1 }));`,
  );
  const run = () =>
    new Promise<number>((resolve, reject) => {
      const p = spawn(process.execPath, [script, dir], { stdio: 'inherit' });
      p.on('error', reject);
      p.on('exit', (code) => resolve(code ?? -1));
    });
  assert.deepEqual(await Promise.all([run(), run()]), [0, 0]);
  const store = await BoardStore.open(dir, 'fab');
  assert.deepEqual(await store.readItem('item'), { n: 50 });
});
