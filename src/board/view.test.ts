import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineHashes } from './items.js';
import { parseBoardConfig } from './config.js';
import type { Item } from './items.js';
import { boardData, copyText, MAX_ITEMS, pendingWrites, summaryText, toCard, type BoardConfig } from './view.js';
import { approveLine, byColumn, copyBlock, detailRequest, formatDate, isHtml, openTargetNames, openTargets, rereadRequest, revokeLine, safeHref, syncedLine, uploadRequest, visibleCards } from './ui/model.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

const CONFIG: BoardConfig = { factory: 'exemplo', columns: [{ state: 'refined', name: 'Refinada' }], targets: [{ name: 'jira', type: 'jira', displayName: 'Jira' }] };

function item(id: string, over: Partial<Item> = {}): Item {
  return { id, keys: {}, writes: [], ...over };
}

function write(target: string, status: 'to-push' | 'pushed' | 'pending' | 'synced-manually', at = '2026-11-20T10:00:00Z', summary?: string): Item['writes'][number] {
  return { at, station: 'refinar', stamp: 's', op: 'create_subtask', html: summary ? { summary } : {}, targets: { [target]: { status, fields: { summary: 'x' }, hashes: {} } } };
}

test('o cartão mostra a situação que pede atenção em cada destino', () => {
  const card = toCard(item('new-1', { writes: [write('jira', 'pushed'), write('jira', 'to-push'), write('trello', 'synced-manually')] }));
  assert.deepEqual(card.targets, { jira: 'to-push', trello: 'synced-manually' });
  assert.equal(toCard(item('new-2', { writes: [write('jira', 'to-push'), write('jira', 'pending')] })).targets.jira, 'pending');
});

test('título: resumo da origem, depois o summary da escrita, depois o id', () => {
  assert.equal(toCard(item('a', { source: { name: 'jira', key: 'D-1', summary: 'Da origem', readAt: 't' } })).title, 'Da origem');
  assert.equal(toCard(item('b', { writes: [write('jira', 'to-push', 't', 'Subtarefa nova')] })).title, 'Subtarefa nova');
  assert.equal(toCard(item('c')).title, 'c');
});

test('estado que saiu do preset vira coluna própria; marcações da origem vão no cartão', () => {
  const data = boardData(CONFIG, [item('x', { state: 'antigo', changedAtSource: true, missingAtSource: true, parent: 'p', station: 'tickets' })]);
  assert.deepEqual(data.columns.map((c) => c.state), ['', 'refined', 'antigo']);
  assert.equal(data.items[0]!.changedAtSource, true);
  assert.equal(data.items[0]!.missingAtSource, true);
  assert.equal(data.items[0]!.parent, 'p');
});

test('no máximo 200 itens; o resumo avisa e pede filtro; só leitura avisa', () => {
  const items = Array.from({ length: MAX_ITEMS + 5 }, (_, i) => item(`i-${String(i).padStart(3, '0')}`, { state: 'refined' }));
  const data = boardData(CONFIG, items, {}, true);
  assert.equal(data.items.length, MAX_ITEMS);
  assert.equal(data.total, MAX_ITEMS + 5);
  const text = summaryText(data);
  assert.match(text, /A tela mostra os 200 mais recentes; para ver os outros, chame open_board com filter\./);
  assert.match(text, /abre só para leitura/);
  assert.match(text, /- Jira \(jira\): nada gravado pela fábrica/);
});

test('filtros por estado e destino; filtro sem resultado não é o board vazio', () => {
  const items = [item('a', { state: 'refined', keys: { jira: 'D-1' } }), item('b')];
  assert.deepEqual(boardData(CONFIG, items, { state: '' }).items.map((c) => c.id), ['b']);
  assert.deepEqual(boardData(CONFIG, items, { target: 'jira' }).items.map((c) => c.id), ['a']);
  const none = boardData(CONFIG, items, { item: 'zzz' });
  assert.match(summaryText(none), /0 itens \(filtro: item = zzz\)/);
});

test('pending: ordem de gravação, filtros por destino e item', () => {
  const items = [
    item('a', { writes: [write('jira', 'pending', '2026-11-21T00:00:00Z'), write('jira', 'pushed')] }),
    item('b', { writes: [write('jira', 'to-push', '2026-11-20T00:00:00Z'), write('trello', 'to-push', '2026-11-22T00:00:00Z')] }),
  ];
  assert.deepEqual(pendingWrites(items).map((p) => `${p.item}:${p.target}`), ['b:jira', 'a:jira', 'b:trello']);
  assert.deepEqual(pendingWrites(items, { target: 'trello' }).map((p) => p.item), ['b']);
  assert.deepEqual(pendingWrites(items, { item: 'a' }).map((p) => p.status), ['pending']);
});

test('tela: filtro por destino e situação, agrupamento por coluna e pedido de detalhe', () => {
  const data = boardData(CONFIG, [item('a', { state: 'refined', keys: { jira: 'D-1' }, writes: [write('jira', 'pending')] }), item('b', { writes: [write('trello', 'to-push')] })]);
  assert.deepEqual(visibleCards(data, { target: 'jira', status: '' }).map((c) => c.id), ['a']);
  assert.deepEqual(visibleCards(data, { target: '', status: 'to-push' }).map((c) => c.id), ['b']);
  assert.deepEqual(visibleCards(data, { target: 'jira', status: 'to-push' }).map((c) => c.id), []);
  const groups = byColumn(data, data.items);
  assert.deepEqual(groups.get('refined')!.map((c) => c.id), ['a']);
  assert.deepEqual(groups.get('')!.map((c) => c.id), ['b']);
  assert.equal(detailRequest(data.items[0]!), 'Abra no board o item a.');
});

test('tela: HTML só nos campos que começam com marcação; link só web; data legível', () => {
  assert.equal(isHtml('  <p>x</p>'), true);
  assert.equal(isHtml('Título'), false);
  assert.equal(safeHref('https://x.test/a'), 'https://x.test/a');
  assert.equal(safeHref('javascript:alert(1)'), undefined);
  assert.equal(formatDate('nada'), 'nada');
  assert.match(formatDate('2026-11-20T10:05:00Z'), /^20\/11\/2026 \d\d:05$/);
});

test('seção board do manifest: lida inteira, ou erro que pede o apply', () => {
  const manifest = { manifestVersion: 2, board: { dir: 'f', columns: [{ state: 'a', name: 'A' }] }, targets: { jira: { type: 'jira', displayName: 'Jira' } }, stations: {} };
  const ok = parseBoardConfig(JSON.stringify(manifest));
  assert.deepEqual([ok.factory, ok.columns, ok.targets], ['f', [{ state: 'a', name: 'A' }], [{ name: 'jira', type: 'jira', displayName: 'Jira' }]]);
  assert.throws(() => parseBoardConfig('{'), /não é um JSON válido/);
  assert.throws(() => parseBoardConfig('{}'), /não tem a seção board da versão 2/);
  assert.throws(() => parseBoardConfig(JSON.stringify({ ...manifest, manifestVersion: 1 })), /não tem a seção board da versão 2/);
  assert.throws(() => parseBoardConfig(JSON.stringify({ ...manifest, board: { dir: 'f', columns: [{ state: 1 }] } })), /está incompleta/);
});

test('tela: aval com os hashes do texto mostrado; sem o detalhe não há aval; retirar e subir', () => {
  const pendingItem = item('jira-D-1', {
    keys: { jira: 'D-1' },
    writes: [
      { ...write('jira', 'to-push'), targets: { jira: { status: 'to-push', fields: { description: 'A' }, hashes: { description: 'h1' } } } },
      { ...write('jira', 'pending'), targets: { jira: { status: 'pending', fields: { summary: 'B' }, hashes: { summary: 'h2' }, approval: { by: 'Ana', at: 't', hashes: ['h2'], used: false, session: 's', message: 'm', line: 'l' } } } },
      write('jira', 'pushed'),
    ],
  });
  const detail = toCard(pendingItem, true);
  assert.deepEqual(openTargetNames(detail), ['jira']);
  const line = [0, 1].flatMap((i) => lineHashes(pendingItem.writes[i]!.targets.jira!));
  assert.equal(approveLine(detail, 'jira'), `Aprovo subir jira-D-1 para jira (sha256 ${line.join(',')})`);
  assert.equal(approveLine(toCard(pendingItem), 'jira'), undefined);
  assert.equal(approveLine(detail, 'trello'), undefined);
  assert.deepEqual(openTargets(detail, 'jira').map((tw) => tw.approved ?? false), [false, true]);
  assert.equal(revokeLine(detail, 'jira'), 'Retiro o aval de jira-D-1 para jira');
  assert.equal(uploadRequest(detail, 'jira'), 'Suba jira-D-1 para jira.');
  const listed = pendingWrites([pendingItem]);
  assert.deepEqual(listed.map((p) => p.approved ?? false), [false, true]);
});

test('tela: texto para colar à mão, linha da chave e pedido de releitura dos itens visíveis', () => {
  const tw = { status: 'pending' as const, fields: { summary: 'T', labels: ['a', 'b'] }, hashes: { summary: 'h' } };
  const w = { ...write('jira', 'pending'), stamp: 'fábrica f · estação s', targets: { jira: tw } };
  assert.equal(copyText(w, tw, 'jira', { stampFormats: { jira: '\n\n----\n_{stamp}_' }, person: '' }), 'summary:\nT\n\nlabels:\na, b\n\n----\n_fábrica f · estação s · aval de <seu nome> (à mão)_');
  const card = toCard(item('jira-D-1', { keys: { jira: 'D-1' }, source: { name: 'jira', key: 'D-1', readAt: 't' }, writes: [w] }), true, { stampFormats: {}, person: 'Ana' });
  assert.match(copyBlock(card, 'jira')!, /^summary:\nT[\s\S]*aval de Ana \(à mão\)$/);
  assert.equal(copyBlock(toCard(item('x', { writes: [w] })), 'jira'), undefined);
  assert.equal(syncedLine(card, 'jira', ' D-9 '), `Sincronizei à mão jira-D-1 no jira com a chave D-9 (sha256 ${lineHashes(w.targets.jira!).join(',')})`);
  assert.equal(syncedLine(card, 'jira', 'D 9'), undefined);
  assert.equal(syncedLine(toCard(item('x', { writes: [w] })), 'jira', 'D-9'), undefined, 'sem o detalhe, a tela não tem os hashes do texto');
  const local = toCard(item('local-1', { source: { name: 'local', key: 'local-1', readAt: 't' } }));
  assert.equal(rereadRequest([card, local, card]), 'Releia na origem: D-1');
  assert.equal(rereadRequest([local]), undefined);
});
