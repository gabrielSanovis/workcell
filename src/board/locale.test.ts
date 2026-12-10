import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult, ReadResourceResult } from '@modelcontextprotocol/sdk/types.js';
import { generateManifest } from '../generate/manifest.js';
import { CATALOGS } from '../i18n/index.js';
import { getLocale, LOCALES, setLocale } from '../i18n/locale.js';
import { parseLote } from '../lote/envelope.js';
import { LoteError } from '../lote/html.js';
import { loadModel, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { BATCH_RECORDED, batchText } from './batch.js';
import { LEGACY_LOCALE, localLocale, MANIFEST_FILE, manifestLocale, readBoardLocale } from './config.js';
import { main, type MainDeps } from './main.js';
import { BOARD_UI_URI, createBoardServer } from './server.js';
import { testManifest } from './test-manifest.js';
import { detailRequest, rereadRequest, uploadRequest } from './ui/model.js';
import type { BoardData } from './view.js';

/** O manifest que o `apply` gera, com o `locale` que o `factory.yaml` pedir (sem a linha, `en`). */
async function generated(t: Parameters<typeof tempDir>[0], config: string): Promise<Record<string, unknown>> {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(config));
  return JSON.parse(generateManifest(await loadModel(root))[0]!.content) as Record<string, unknown>;
}

test('o apply grava o locale da fábrica no manifest', async (t) => {
  assert.equal((await generated(t, PROJECT_CONFIG)).locale, 'pt-BR');
  assert.equal((await generated(t, PROJECT_CONFIG.replace('locale: pt-BR\n', ''))).locale, 'en');
});

test('idioma do board: local.yaml, depois o manifest; manifest antigo ou ausente fica em pt-BR', async (t) => {
  assert.equal(LEGACY_LOCALE, 'pt-BR');
  assert.equal(manifestLocale(JSON.stringify({ ...testManifest(), locale: 'en' })), 'en');
  assert.equal(manifestLocale(JSON.stringify(testManifest())), 'pt-BR');
  assert.equal(manifestLocale(JSON.stringify({ ...testManifest(), locale: 'fr' })), 'pt-BR');
  assert.equal(manifestLocale('{'), 'pt-BR');
  assert.equal(localLocale('person: "Ana"\nlocale: en # só para mim\n'), 'en');
  assert.equal(localLocale("locale: 'pt-BR'"), 'pt-BR');
  assert.equal(localLocale('locale:\nperson: x'), undefined);
  assert.equal(localLocale('locale: fr'), undefined);

  const root = await tempDir(t);
  assert.equal(readBoardLocale(root), 'pt-BR');
  await writeTree(root, { [MANIFEST_FILE]: JSON.stringify({ ...testManifest(), locale: 'en' }) });
  assert.equal(readBoardLocale(root), 'en');
  await writeTree(root, { 'factory/local.yaml': 'person: Ana\nlocale: pt-BR\n' });
  assert.equal(readBoardLocale(root), 'pt-BR');
});

async function connect(t: Parameters<typeof tempDir>[0], manifest: object) {
  const root = await tempDir(t);
  const data = await tempDir(t);
  await writeTree(root, { [MANIFEST_FILE]: JSON.stringify(manifest) });
  const server = createBoardServer({ root, env: { LOCALAPPDATA: data, XDG_DATA_HOME: data }, html: '<!doctype html><html lang="pt-BR"><title>board</title></html>' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'teste', version: '1' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  t.after(() => client.close());
  return client;
}

const textOf = (r: CallToolResult) => (r.content[0] as { text: string }).text;

test('manifest em en: ferramentas, resultados, erros e a tela em inglês', async (t) => {
  const before = getLocale();
  t.after(() => setLocale(before));
  const client = await connect(t, { ...testManifest(), locale: 'en' });
  const tools = (await client.listTools()).tools;
  const open = tools.find((tool) => tool.name === 'open_board')!;
  assert.equal(open.title, 'Open the factory board');
  assert.match(open.description!, /^Opens the factory's local board in the chat/);
  assert.equal(tools.find((tool) => tool.name === 'verdict')!.title, 'Give the inspection verdict');

  const board = (await client.callTool({ name: 'open_board', arguments: {} })) as CallToolResult;
  assert.equal((board.structuredContent as unknown as BoardData).locale, 'en');
  assert.match(textOf(board), /^The board of the factory exemplo is empty\./);
  assert.equal((board.structuredContent as unknown as BoardData).columns[0]!.name, 'At the source');

  const missing = (await client.callTool({ name: 'get_item', arguments: { item: 'local-9' } })) as CallToolResult;
  assert.equal(textOf(missing), 'The board does not have the item local-9.');
  const lote = (await client.callTool({ name: 'record_batch', arguments: { station: 'refinar', issue: 'DEMO-1', lote: '<<<LOTE\n<write op="nada" issue="DEMO-1" />\nLOTE>>>' } })) as CallToolResult;
  assert.match(textOf(lote), /^The batch was not recorded: op="nada" does not exist; the writes are update_issue, .* \(line 2\)\.$/);
  const verdict = (await client.callTool({ name: 'verdict', arguments: { code: 'APPROVED' } })) as CallToolResult;
  assert.equal(textOf(verdict), 'APPROVED: the batch passed the inspection checks.');

  const ui = (await client.readResource({ uri: BOARD_UI_URI })) as ReadResourceResult;
  assert.match((ui.contents[0] as { text: string }).text, /<html lang="en">/);
});

test('manifest sem locale (antigo): o board continua em português', async (t) => {
  const before = getLocale();
  t.after(() => setLocale(before));
  const client = await connect(t, testManifest());
  assert.equal((await client.listTools()).tools.find((tool) => tool.name === 'open_board')!.title, 'Abrir o board da fábrica');
  const board = (await client.callTool({ name: 'open_board', arguments: {} })) as CallToolResult;
  assert.equal((board.structuredContent as unknown as BoardData).locale, 'pt-BR');
  assert.match(textOf(board), /^O board da fábrica exemplo está vazio\./);
  const ui = (await client.readResource({ uri: BOARD_UI_URI })) as ReadResourceResult;
  assert.match((ui.contents[0] as { text: string }).text, /<html lang="pt-BR">/);
});

test('o lote recusa no idioma do processo; a tela pede o detalhe no idioma dela', (t) => {
  const before = getLocale();
  t.after(() => setLocale(before));
  setLocale('en');
  assert.throws(() => parseLote('<<<LOTE\n<write op="update_issue" issue="DEMO-1"><field name="description"><blink>x</blink></field></write>\nLOTE>>>'), (e: unknown) => e instanceof LoteError && /^markup not accepted: <blink>; accepted: p, h1/.test(e.message));
  assert.equal(detailRequest({ id: 'local-1' } as Parameters<typeof detailRequest>[0]), 'Open the item local-1 on the board.');
  setLocale('pt-BR');
  assert.throws(() => parseLote('<<<LOTE\nLOTE>>>'), /o lote não tem nenhuma escrita <write>/);
  assert.equal(detailRequest({ id: 'local-1' } as Parameters<typeof detailRequest>[0]), 'Abra no board o item local-1.');
});

test('os comandos dos hooks respondem no idioma do manifest', async (t) => {
  const before = getLocale();
  t.after(() => setLocale(before));
  const root = await tempDir(t);
  await writeTree(root, { [MANIFEST_FILE]: JSON.stringify({ ...testManifest(), locale: 'en' }) });
  const out: string[] = [];
  const deps: MainDeps = { serve: async () => {}, stdin: async () => 'não é json', out: (text) => out.push(text), root, env: {} };
  assert.equal(await main(['render'], deps), 0);
  assert.match(JSON.parse(out[0]!).error, /^entrada-invalida: the input is not JSON \(/);
});

test('em en, a resposta do record_batch ainda traz o marcador que o post-tool-use procura', async (t) => {
  const before = getLocale();
  t.after(() => setLocale(before));
  // O texto que o hook casa, lido do próprio hook: se um dos dois mudar, este teste acusa.
  const hook = await readFile(fileURLToPath(new URL('../../src/templates/hooks/post-tool-use.ps1', import.meta.url)), 'utf8');
  const marker = /-match '([^']+)'/.exec(hook.split('\n').find((l) => l.includes('Get-ResponseText') && l.includes('-match'))!)![1]!;
  assert.equal(marker, BATCH_RECORDED);
  const result = { items: ['a', 'b'], calls: [], waiting: [], skipped: [], warnings: [] };
  for (const locale of ['en', 'pt-BR'] as const) {
    setLocale(locale);
    assert.match(batchText(result).split('\n')[0]!, new RegExp(marker), locale);
  }
  setLocale('en');
  assert.equal(batchText({ ...result, items: ['a'] }).split('\n')[0], 'Lote gravado no board · Batch recorded on the board (1 item).');
  setLocale('pt-BR');
  assert.equal(batchText(result).split('\n')[0], 'Lote gravado no board (2 itens).');
});

test('os pedidos da tela são as frases que a skill /factory ensina, em cada idioma', (t) => {
  const before = getLocale();
  t.after(() => setLocale(before));
  // A skill gerada (src/generate/board.ts, área generated) cita estas frases: mudar uma pede mudar a outra.
  const card = { id: 'local-1', source: { name: 'jira', key: 'DEMO-1', readAt: 't' } } as Parameters<typeof detailRequest>[0];
  const expected = {
    en: ['Open the item local-1 on the board.', 'Push local-1 to jira.', 'Re-read from the source: DEMO-1'],
    'pt-BR': ['Abra no board o item local-1.', 'Suba local-1 para jira.', 'Releia na origem: DEMO-1'],
  } as const;
  for (const locale of ['en', 'pt-BR'] as const) {
    setLocale(locale);
    assert.deepEqual([detailRequest(card), uploadRequest(card, 'jira'), rereadRequest([card])], expected[locale], locale);
  }
});

test('a skill /factory gerada ensina cada pedido da tela, nos dois idiomas', () => {
  // Lido dos dois catálogos, não de cópias: se a tela ou a skill mudar a frase, este teste acusa.
  const keys = ['boardUi.detailRequest', 'boardUi.uploadRequest', 'boardUi.rereadRequest'] as const;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const locale of LOCALES) {
    const skill = CATALOGS[locale]['generated.board.skill'];
    for (const key of keys) {
      // Cada {param} da tela vira o marcador da skill (<item>, <destino>, "<key>, <key>...").
      const pattern = CATALOGS[locale][key].split(/\{\w+\}/).map(escape).join('<[^>]+>(?:, <[^>]+>)*(?:\\.\\.\\.)?');
      assert.match(skill, new RegExp(`"${pattern}"`), `${locale}: ${key}`);
    }
  }
});
