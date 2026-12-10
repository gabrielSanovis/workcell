import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tempDir } from '../testing/fixtures.js';
import { applySourceRead, type Item, type ItemWrite, moveTarget, recordSourceRead, type TargetWrite, TransitionError } from './items.js';
import { BoardStore } from './store.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

const target = (status: TargetWrite['status'], extra: Partial<TargetWrite> = {}): TargetWrite => ({ status, fields: { description: 'x' }, hashes: { description: 'h' }, ...extra });

test('situação por destino: transições do data-model', () => {
  assert.equal(moveTarget(target('a-subir'), 'enviado', { key: 'DEMO-1', sentAt: 't' }).status, 'enviado');
  assert.deepEqual(moveTarget(target('a-subir'), 'pendente', { reason: 'Jira 502' }).reason, 'Jira 502');
  assert.equal(moveTarget(target('a-subir'), 'sincronizado-a-mao', { key: 'DEMO-2' }).key, 'DEMO-2');
  assert.equal(moveTarget(target('pendente', { reason: 'x' }), 'enviado').reason, undefined);
  assert.equal(moveTarget(target('pendente', { reason: 'x' }), 'pendente', { reason: 'y' }).reason, 'y');
  assert.equal(moveTarget(target('pendente', { reason: 'x' }), 'sincronizado-a-mao').status, 'sincronizado-a-mao');
});

test('enviado e sincronizado-a-mao são finais para aquela escrita', () => {
  assert.throws(() => moveTarget(target('enviado'), 'pendente'), TransitionError);
  assert.throws(() => moveTarget(target('enviado'), 'a-subir'), TransitionError);
  assert.throws(() => moveTarget(target('sincronizado-a-mao'), 'enviado'), TransitionError);
  assert.throws(() => moveTarget(target('a-subir'), 'a-subir'), TransitionError);
});

const read = (updated: string, readAt: string) => ({ name: 'jira', key: 'DEMO-1', type: 'História', status: 'Analysis', summary: 'S', description: 'D', updated, readAt });

test('leitura da origem cria o item com id origem-chave e guarda o texto como dado', () => {
  const item = applySourceRead(undefined, read('2026-11-26T10:00:00Z', '2026-11-26T10:01:00Z'));
  assert.equal(item.id, 'jira-DEMO-1');
  assert.deepEqual(item.keys, { jira: 'DEMO-1' });
  assert.equal(item.source?.description, 'D');
  assert.equal(item.changedAtSource, false);
});

test('mudança na origem é vista pela data de atualização, não pelo texto', () => {
  let item = applySourceRead(undefined, read('2026-11-26T10:00:00Z', '2026-11-26T10:01:00Z'));
  item = applySourceRead(item, { ...read('2026-11-26T10:00:00Z', '2026-11-26T11:00:00Z'), description: 'texto convertido diferente' });
  assert.equal(item.changedAtSource, false, 'mesma data de atualização: nada mudou lá');
  item = applySourceRead(item, read('2026-11-26T12:00:00Z', '2026-11-26T12:05:00Z'));
  assert.equal(item.changedAtSource, true, 'data mudou e a fábrica não enviou nada desde a última leitura');
});

test('data mudou por causa de uma escrita da própria fábrica: não marca mudança', () => {
  let item = applySourceRead(undefined, read('2026-11-26T10:00:00Z', '2026-11-26T10:01:00Z'));
  const write: ItemWrite = { at: 't', station: 'spec', stamp: 's', op: 'update_issue', html: {}, targets: { jira: target('enviado', { sentAt: '2026-11-26T10:30:00Z' }) } };
  item = { ...item, writes: [write] };
  item = applySourceRead(item, read('2026-11-26T10:30:01Z', '2026-11-26T10:40:00Z'));
  assert.equal(item.changedAtSource, false);
});

test('issue não encontrada na origem é marcada, sem apagar o item', () => {
  const item: Item = applySourceRead(undefined, read('2026-11-26T10:00:00Z', '2026-11-26T10:01:00Z'));
  const missing = applySourceRead(item, { name: 'jira', key: 'DEMO-1', readAt: '2026-11-27T00:00:00Z', missing: true });
  assert.equal(missing.missingAtSource, true);
  assert.equal(missing.source?.summary, 'S');
  assert.equal(missing.source?.readAt, '2026-11-27T00:00:00Z');
});

test('gravar a leitura no board liga a chave ao item', async (t) => {
  const store = await BoardStore.open(await tempDir(t), 'fab');
  await recordSourceRead(store, read('2026-11-26T10:00:00Z', '2026-11-26T10:01:00Z'));
  assert.deepEqual(await store.readKeys(), { 'jira:DEMO-1': 'jira-DEMO-1' });
  assert.equal((await store.readItem<Item>('jira-DEMO-1'))?.source?.summary, 'S');
});
