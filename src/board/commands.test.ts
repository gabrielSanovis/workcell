import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateManifest } from '../generate/manifest.js';
import { textHash } from '../lote/normalize.js';
import { loadModel, PROJECT_CONFIG_V3, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { recordBatch } from './batch.js';
import { markSyncedByTool, reserveApproval, runCommands, type CommandContext } from './commands.js';
import { lineHashes, type Item } from './items.js';
import type { Manifest } from './manifest.js';
import { confirmRequests } from './requests.js';
import { recordResult } from './result.js';
import { BoardStore } from './store.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

/** As linhas da pessoa vindas da tela (contracts/board.md#ações-da-tela, R10). */

let cached: Manifest | undefined;
async function setup(t: Parameters<typeof tempDir>[0]) {
  if (!cached) {
    const root = await tempDir(t);
    await writeTree(root, projectFixture(PROJECT_CONFIG_V3));
    cached = JSON.parse(generateManifest(await loadModel(root))[0]!.content) as Manifest;
  }
  const store = await BoardStore.open(await tempDir(t), 'exemplo');
  const lote = '<write op="update_issue" issue="DEMO-1"><field name="summary">Cupom</field><field name="description"><p>Texto <em>novo</em>.</p></field></write>';
  const batch = await recordBatch(store, cached, { station: 'refinar', issue: 'DEMO-1', lote, at: '2026-11-27T10:00:00.000Z' });
  const ctx: CommandContext = { store, manifest: cached, person: 'Ana', at: '2026-11-27T11:00:00.000Z', session: 's1', message: 'm1' };
  const written = (await store.readItem<Item>('jira-DEMO-1'))!;
  // A linha da tela cita os hashes do texto e a identidade da escrita; o aval guarda os do texto.
  const line = lineHashes(written.writes[0]!.targets.jira!).join(',');
  return { store, ctx, batch, line, hashes: [textHash('Cupom'), textHash('Texto *novo*.')] };
}

/** The person's message is in the conversation. */
const confirm = (store: BoardStore) => confirmRequests(store, { session: 's1' }, () => ({ confirmed: true }));
/** What every approval says about the message that confirmed it. */
const confirmedBy = (line: string) => ({ session: 's1', message: 'm1', line: `Aprovo subir jira-DEMO-1 para jira (sha256 ${line})` });

const item = async (store: BoardStore) => (await store.readItem<Item>('jira-DEMO-1'))!;

test('aprovar deixa um pedido; confirmado, grava o aval com quem, quando e os hashes do texto atual; retirar apaga', async (t) => {
  const { store, ctx, hashes, line } = await setup(t);
  const [approved] = await runCommands(ctx, ['Pedido da pessoa', `Aprovo subir jira-DEMO-1 para jira (sha256 ${line})`]);
  assert.deepEqual([approved!.ok, approved!.waiting], [true, true], approved!.message);
  assert.equal((await item(store)).writes[0]!.targets.jira!.approval, undefined);
  await confirm(store);
  assert.deepEqual((await item(store)).writes[0]!.targets.jira!.approval, { by: 'Ana', at: ctx.at, hashes, used: false, ...confirmedBy(line) });
  const [revoked] = await runCommands(ctx, ['Retiro o aval de jira-DEMO-1 para jira.']);
  assert.equal(revoked!.ok, true);
  assert.equal((await item(store)).writes[0]!.targets.jira!.approval, undefined);
  const [again] = await runCommands(ctx, ['Retiro o aval de jira-DEMO-1 para jira']);
  assert.deepEqual([again!.ok, again!.message], [false, 'o item jira-DEMO-1 não tem aval do board para jira']);
});

test('recusas: hash que não bate, item ou destino desconhecido, linha fora do formato e sem nome', async (t) => {
  const { ctx, hashes, line } = await setup(t);
  const results = await runCommands(ctx, [
    `Aprovo subir jira-DEMO-1 para jira (sha256 ${hashes[0]},${'0'.repeat(64)})`,
    `Aprovo subir jira-DEMO-9 para jira (sha256 ${line})`,
    `Aprovo subir jira-DEMO-1 para trello (sha256 ${line})`,
    'Aprovo subir jira-DEMO-1 pra jira sem hash',
  ]);
  assert.deepEqual(
    results.map((r) => [r.ok, r.message]),
    [
      [false, 'o texto de jira-DEMO-1 para jira não é o que a linha aprovou (hash diferente): abra o board de novo e use a linha do texto atual'],
      [false, 'o board não tem o item jira-DEMO-9'],
      [false, 'o destino trello não existe nesta fábrica; os destinos são jira'],
      [false, 'a linha não está no formato do board; use o botão da tela ou copie a linha sem mudar'],
    ],
  );
  const [nobody] = await runCommands({ ...ctx, person: '' }, [`Aprovo subir jira-DEMO-1 para jira (sha256 ${line})`]);
  assert.match(nobody!.message, /falta o seu nome em factory\/local\.yaml/);
});

test('informar a chave deixa um pedido, depois de conferir o formato e o texto; confirmado, marca sincronizado à mão e liga a chave ao item', async (t) => {
  const { store, ctx, line } = await setup(t);
  const sha = `(sha256 ${line})`;
  const [noHash, stale, bad] = await runCommands(ctx, [
    'Sincronizei à mão jira-DEMO-1 no jira com a chave DEMO-1',
    `Sincronizei à mão jira-DEMO-1 no jira com a chave DEMO-1 (sha256 ${'0'.repeat(64)})`,
    `Sincronizei à mão jira-DEMO-1 no jira com a chave demo-1 ${sha}`,
  ]);
  // Sem os hashes do texto que a tela mostrou, uma linha colada de outro lugar não fecha a escrita.
  assert.deepEqual([noHash!.ok, noHash!.message], [false, 'a linha não está no formato do board; use o botão da tela ou copie a linha sem mudar']);
  assert.match(stale!.message, /não é o que a linha informou \(hash diferente\)/);
  assert.deepEqual([bad!.ok, bad!.message], [false, 'a chave demo-1 não tem o formato do Jira']);
  const [ok] = await runCommands(ctx, [`Sincronizei à mão jira-DEMO-1 no jira com a chave DEMO-1 ${sha}.`]);
  assert.deepEqual([ok!.ok, ok!.waiting], [true, true], ok!.message);
  assert.equal((await item(store)).writes[0]!.targets.jira!.status, 'to-push');
  await confirm(store);
  const { status, key, sentAt } = (await item(store)).writes[0]!.targets.jira!;
  assert.deepEqual([status, key, sentAt], ['synced-manually', 'DEMO-1', ctx.at]);
  assert.equal((await store.readKeys())['jira:DEMO-1'], 'jira-DEMO-1');
  const [nothing] = await runCommands({ ...ctx, message: 'm2' }, [`Sincronizei à mão jira-DEMO-1 no jira com a chave DEMO-1 ${sha}`]);
  assert.equal(nothing!.message, 'o item jira-DEMO-1 não tem nada a subir para jira');
});

test('reserve: o hook gasta o aval antes da chamada; uma vez só, só com os hashes do aval e só o confirmado', async (t) => {
  const { store, ctx, hashes, line } = await setup(t);
  const request = { item: 'jira-DEMO-1', target: 'jira', write: 0, hashes };
  assert.deepEqual(await reserveApproval(store, request, ctx.at), { reserved: false, why: 'o item jira-DEMO-1 não tem aval do board por usar para jira' });
  await runCommands(ctx, [`Aprovo subir jira-DEMO-1 para jira (sha256 ${line})`]);
  assert.equal((await reserveApproval(store, request, ctx.at)).reserved, false, 'só um pedido');
  await confirm(store);
  assert.equal((await reserveApproval(store, { ...request, hashes: [hashes[0]!] }, ctx.at)).reserved, false, 'hashes de outro aval');
  assert.equal((await reserveApproval(store, { ...request, write: 1 }, ctx.at)).reserved, false, 'outra escrita');
  assert.deepEqual(await reserveApproval(store, request, ctx.at), { reserved: true });
  assert.deepEqual((await item(store)).writes[0]!.targets.jira!.approval, { by: 'Ana', at: ctx.at, hashes, used: true, usedAt: ctx.at, ...confirmedBy(line) });
  assert.equal((await reserveApproval(store, request, ctx.at)).reserved, false, 'o aval já foi gasto');
  await store.updateItem<Item>('jira-DEMO-1', (current) => {
    current!.writes[0]!.targets.jira!.approval = { by: 'Ana', at: ctx.at, hashes, used: false };
    return current!;
  });
  assert.equal((await reserveApproval(store, request, ctx.at)).reserved, false, 'aval sem a mensagem que o confirmou');
});

test('mark_synced pelo modelo: confere a chave, sem pedir hash (a pessoa confirma a chamada)', async (t) => {
  const { ctx } = await setup(t);
  assert.deepEqual(await markSyncedByTool(ctx, 'jira-DEMO-1', 'jira', 'demo-1'), { ok: false, message: 'a chave demo-1 não tem o formato do Jira' });
  assert.equal((await markSyncedByTool(ctx, 'jira-DEMO-1', 'jira', 'DEMO-1')).ok, true);
});

test('a escrita que chega ao destino deixa o aval usado', async (t) => {
  const { store, ctx, batch, line } = await setup(t);
  await runCommands(ctx, [`Aprovo subir jira-DEMO-1 para jira (sha256 ${line})`]);
  await confirm(store);
  const call = batch.calls[0]!;
  await recordResult(store, ctx.manifest, { hook_event_name: 'PostToolUse', tool_name: call.tool, tool_input: call.args, tool_response: 'ok' }, ctx.at);
  const tw = (await item(store)).writes[0]!.targets.jira!;
  assert.deepEqual([tw.status, tw.approval?.used], ['pushed', true]);
});
