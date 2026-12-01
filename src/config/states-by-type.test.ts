import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { recordBatch } from '../board/batch.js';
import type { Item } from '../board/items.js';
import { BoardStore } from '../board/store.js';
import { testManifest } from '../board/test-manifest.js';
import { runApply } from '../commands/run.js';
import { fakeGit, miniPreset, PROJECT_CONFIG_V2, tempDir, writeTree } from '../testing/fixtures.js';
import { Diagnostics } from './diagnostics.js';
import { parseFactoryConfig, statusName } from './factory-config.js';

/** `statesByType`: status próprios para os tipos cujo workflow no tracker é outro (ex.: a Requisição). */

/** O preset pequeno com um segundo tipo, Request, que passa pelas mesmas estações da Story. */
function presetWithRequest(): Record<string, string> {
  const base = miniPreset();
  const both = (text: string) => text.replace('issueTypes: [Story]', 'issueTypes: [Story, Request]');
  return {
    ...base,
    'preset.yaml': base['preset.yaml']!.replace('  Story: [refinar, tickets]\n', '  Story: [refinar, tickets]\n  Request: [refinar, tickets]\n'),
    'stations/refinar.md': both(base['stations/refinar.md']!),
    'stations/tickets.md': both(base['stations/tickets.md']!),
  };
}

const BY_TYPE = `    issueTypes:
      Story: "História"
      Request: "Requisição"
    statesByType:
      Request:
        refined: "Refinement"
        ready: "Priorizado"
`;

function config(extra: string, states = '    states:\n      refined: "Refinada"\n      ready: "Pronto para dev"\n'): string {
  return PROJECT_CONFIG_V2.replace('    states:\n      refined: "Refinada"\n      ready: "Pronto para dev"\n', `${states}${extra}`);
}

async function apply(t: Parameters<typeof tempDir>[0], factoryYaml: string) {
  const root = await tempDir(t);
  const preset = Object.fromEntries(Object.entries(presetWithRequest()).map(([k, v]) => [`factory/preset/${k}`, v]));
  await writeTree(root, { 'factory/factory.yaml': factoryYaml, ...preset });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.3.0' });
  const read = (f: string) => readFile(join(root, f), 'utf8');
  return { diag, read, codes: diag.errors.map((e) => `${e.field}|${e.code}`).sort() };
}

test('statesByType é lido na schemaVersion 2 e vale antes de states para o tipo', () => {
  const diag = new Diagnostics();
  const parsed = parseFactoryConfig(config(BY_TYPE), diag);
  assert.deepEqual(diag.errors, []);
  const target = parsed!.tracker;
  assert.deepEqual(target.statesByType, { Request: { refined: 'Refinement', ready: 'Priorizado' } });
  assert.equal(statusName(target, 'refined', 'Request'), 'Refinement');
  assert.equal(statusName(target, 'refined', 'Story'), 'Refinada');
  assert.equal(statusName(target, 'refined'), 'Refinada');
  assert.equal(statusName(target, 'inexistente', 'Request'), undefined);
});

test('contra o preset: statesByType só com tipos de roteiro e estados do preset', async (t) => {
  const bad = config(`${BY_TYPE}      Inventado:\n        ready: "X"\n`).replace('        ready: "Priorizado"\n', '        ready: "Priorizado"\n        pronto: "Y"\n');
  const { codes } = await apply(t, bad);
  assert.deepEqual(codes, ['trackers.jira.statesByType.Inventado|tipo-desconhecido', 'trackers.jira.statesByType.Request.pronto|estado-desconhecido']);
});

test('estado produzido só por roteiros com status próprio não precisa de states; os outros continuam precisando', async (t) => {
  // Só o roteiro Request disponível, e ele traduz os dois estados: states pode ficar vazio.
  const onlyRequest = `    issueTypes:\n      Request: "Requisição"\n    statesByType:\n      Request:\n        refined: "Refinement"\n        ready: "Priorizado"\n`;
  assert.deepEqual((await apply(t, config(onlyRequest, '    states: {}\n'))).codes, []);
  // Com a Story disponível, o ready dela continua sem status.
  const missing = config(BY_TYPE, '    states:\n      refined: "Refinada"\n');
  assert.deepEqual((await apply(t, missing)).codes, ['trackers.jira.states.ready|estado-sem-traducao']);
});

test('os textos gerados e o manifest levam o status de cada tipo', async (t) => {
  const { diag, read } = await apply(t, config(BY_TYPE));
  assert.ok(diag.ok, JSON.stringify(diag.errors));
  const routes = await read('.claude/skills/factory/SKILL.md');
  assert.match(routes, /- História:\n {3}1\. `factory-refinar` \(entra sem carimbo da fábrica; termina em `refined` \(status "Refinada"\)\)/);
  assert.match(routes, /- Requisição:\n {3}1\. `factory-refinar` \(entra sem carimbo da fábrica; termina em `refined` \(status "Refinement"\)\)/);
  assert.match(routes, /2\. `factory-tickets` \(entra em `refined` \(status "Refinement"\); termina em `ready` \(status "Priorizado"\)\)/);
  const refinar = await read('.claude/skills/factory-refinar/SKILL.md');
  assert.match(refinar, /Ao terminar: `refined` \(status "Refinada"; em Requisição, "Refinement"\)\./);
  const docs = await read('docs/agents/issue-tracker.md');
  assert.match(docs, /\| `ready` \| Pronto para dev; em Requisição, Priorizado \|/);
  const manifest = JSON.parse(await read('.claude/factory/manifest.json')) as { targets: { jira: { statesByType?: unknown } } };
  assert.deepEqual(manifest.targets.jira.statesByType, { Requisição: { refined: 'Refinement', ready: 'Priorizado' } });
});

test('sem statesByType, os textos gerados não mudam', async (t) => {
  const { diag, read } = await apply(t, PROJECT_CONFIG_V2);
  assert.ok(diag.ok, JSON.stringify(diag.errors));
  assert.match(await read('.claude/skills/factory-refinar/SKILL.md'), /Ao terminar: `refined` \(status "Refinada"\)\./);
  assert.match(await read('docs/agents/issue-tracker.md'), /\| `ready` \| Pronto para dev \|/);
  const manifest = JSON.parse(await read('.claude/factory/manifest.json')) as { targets: { jira: Record<string, unknown> } };
  assert.equal('statesByType' in manifest.targets.jira, false);
});

test('estação que abre um roteiro e vem depois de outra em outro: entra sem estado num e com o estado no outro', async (t) => {
  // Request: triar → refinar → tickets; Story: refinar → tickets. refinar aceita o triaged da triar.
  const base = presetWithRequest();
  const preset = {
    ...base,
    'preset.yaml': base['preset.yaml']!.replace('states: [refined, ready]', 'states: [refined, ready, triaged]').replace('  Request: [refinar, tickets]\n', '  Request: [triar, refinar, tickets]\n'),
    'stations/refinar.md': base['stations/refinar.md']!.replace('accepts: []', 'accepts: [triaged]'),
    'stations/triar.md':
      '---\nid: triar\ntitle: triar uma Requisição\nissueTypes: [Request]\naccepts: []\nproduces: triaged\nwrites: [transition_issue]\ndefaultMachine: triagem\n' +
      'inspection:\n  maxReturns: 2\n  checks: [diz o porquê]\n---\nTria.\n',
    'machines/triagem.md':
      '---\nstation: triar\nversion: 1.0.0\ntooling: { pack: exemplo, skill: entrevista }\nengine: { model: sonnet, effort: medium }\noperator: claude-code\ncan: [transition_issue]\n---\nTria.\n',
  };
  const root = await tempDir(t);
  const files = Object.fromEntries(Object.entries(preset).map(([k, v]) => [`factory/preset/${k}`, v]));
  const yaml = config(`${BY_TYPE}        triaged: "Backlog"\n`);
  await writeTree(root, { 'factory/factory.yaml': yaml, ...files });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.3.0' });
  assert.ok(diag.ok, JSON.stringify(diag.errors));
  const read = (f: string) => readFile(join(root, f), 'utf8');
  const routes = await read('.claude/skills/factory/SKILL.md');
  assert.match(routes, /- História:\n {3}1\. `factory-refinar` \(entra sem carimbo da fábrica;/);
  assert.match(routes, /- Requisição:\n {3}1\. `factory-triar` \(entra sem carimbo da fábrica; termina em `triaged` \(status "Backlog"\)\)\n {3}2\. `factory-refinar` \(entra em `triaged` \(status "Backlog"\); termina em `refined` \(status "Refinement"\)\)/);
  const refinar = await read('.claude/skills/factory-refinar/SKILL.md');
  assert.match(refinar, /Entrada: issue nova, ainda sem estado da fábrica \(História\), ou `triaged` \(status "Backlog"\)\./);
});

test('record_batch: a transição usa o status do tipo da issue lida na origem', async (t) => {
  const manifest = testManifest();
  manifest.targets.jira!.statesByType = { Requisição: { ready: 'Priorizado' } };
  const store = await BoardStore.open(await tempDir(t), 'exemplo');
  const at = '2026-12-01T12:00:00.000Z';
  const source = (key: string, type: string) => ({ name: 'jira', key, type, readAt: at });
  await store.updateItem<Item>('jira-DEMO-3', () => ({ id: 'jira-DEMO-3', keys: { jira: 'DEMO-3' }, writes: [], source: source('DEMO-3', 'Requisição') }));
  await store.updateItem<Item>('jira-DEMO-4', () => ({ id: 'jira-DEMO-4', keys: { jira: 'DEMO-4' }, writes: [], source: source('DEMO-4', 'Story') }));
  const transition = (issue: string) => recordBatch(store, manifest, { station: 'tickets', issue, lote: `<write op="transition_issue" issue="${issue}" state="ready" />`, at });
  assert.equal((await transition('DEMO-3')).calls[0]!.args.transition_id, '<id da transição para "Priorizado">');
  assert.equal((await transition('DEMO-4')).calls[0]!.args.transition_id, '<id da transição para "Pronto para dev">');
  // Issue que o board ainda não leu: sem tipo conhecido, vale o status geral.
  assert.equal((await transition('DEMO-5')).calls[0]!.args.transition_id, '<id da transição para "Pronto para dev">');
});
