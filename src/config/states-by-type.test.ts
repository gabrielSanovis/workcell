import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { recordBatch } from '../board/batch.js';
import { applySourceRead, type Item } from '../board/items.js';
import { BoardStore } from '../board/store.js';
import { testManifest } from '../board/test-manifest.js';
import { runApply } from '../commands/run.js';
import { fakeGit, miniPreset, PROJECT_CONFIG_V3, tempDir, writeTree } from '../testing/fixtures.js';
import { Diagnostics } from './diagnostics.js';
import { parseFactoryConfig, statusName } from './factory-config.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

/** `statesByType`: status próprios para um tipo cujo workflow no tracker tem outros status. */

/** O preset pequeno com um segundo tipo, Incident, que passa pelas mesmas estações da Story. */
function presetWithIncident(): Record<string, string> {
  const base = miniPreset();
  const both = (text: string) => text.replace('issueTypes: [Story]', 'issueTypes: [Story, Incident]');
  return {
    ...base,
    'preset.yaml': base['preset.yaml']!.replace('  Story: [refinar, tickets]\n', '  Story: [refinar, tickets]\n  Incident: [refinar, tickets]\n'),
    'stations/refinar.md': both(base['stations/refinar.md']!),
    'stations/tickets.md': both(base['stations/tickets.md']!),
  };
}

/** A estação `abertura`, que só o roteiro Incident tem e que produz `opened`. */
const OPENING = {
  'stations/abertura.md':
    '---\nid: abertura\ntitle: abrir um incidente\nissueTypes: [Incident]\naccepts: []\nproduces: opened\nwrites: [transition_issue]\ndefaultMachine: abridor\n' +
    'inspection:\n  maxReturns: 2\n  checks: [diz o porquê]\n---\nAbre.\n',
  'machines/abridor.md':
    '---\nstation: abertura\nversion: 1.0.0\ntooling: { pack: exemplo, skill: entrevista }\nengine: { model: sonnet, effort: medium }\noperator: claude-code\ncan: [transition_issue]\n---\nAbre.\n',
};

/** Incident: abertura → tickets; Story: refinar → tickets. tickets aceita o estado de cada uma. */
function presetWithOpening(): Record<string, string> {
  const base = miniPreset();
  return {
    ...base,
    ...OPENING,
    'preset.yaml': base['preset.yaml']!.replace('states: [refined, ready]', 'states: [refined, ready, opened]').replace('  Story: [refinar, tickets]\n', '  Story: [refinar, tickets]\n  Incident: [abertura, tickets]\n'),
    'stations/tickets.md': base['stations/tickets.md']!.replace('issueTypes: [Story]', 'issueTypes: [Story, Incident]').replace('accepts: [refined]', 'accepts: [refined, opened]'),
  };
}

const BY_TYPE = `    issueTypes:
      Story: "História"
      Incident: "Incidente"
    statesByType:
      Incident:
        refined: "Triaged"
        ready: "Accepted"
`;

function config(extra: string, states = '    states:\n      refined: "Refinada"\n      ready: "Pronto para dev"\n'): string {
  return PROJECT_CONFIG_V3.replace('    states:\n      refined: "Refinada"\n      ready: "Pronto para dev"\n', `${states}${extra}`);
}

async function apply(t: Parameters<typeof tempDir>[0], factoryYaml: string, presetFiles = presetWithIncident()) {
  const root = await tempDir(t);
  const preset = Object.fromEntries(Object.entries(presetFiles).map(([k, v]) => [`factory/preset/${k}`, v]));
  await writeTree(root, { 'factory/factory.yaml': factoryYaml, ...preset });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.3.0' });
  const read = (f: string) => readFile(join(root, f), 'utf8');
  return {
    diag,
    read,
    codes: diag.errors.map((e) => `${e.field}|${e.code}`).sort(),
    // The plants here are on 3 on purpose (the shape of statesByType): the migration warning is not what they test.
    warnings: diag.warnings.filter((w) => w.code !== 'old-schema').map((w) => `${w.field}|${w.code}`).sort(),
  };
}

test('statesByType é lido na schemaVersion 2 e vale antes de states para o tipo', () => {
  const diag = new Diagnostics();
  const parsed = parseFactoryConfig(config(BY_TYPE), diag);
  assert.deepEqual(diag.errors, []);
  const target = parsed!.tracker;
  assert.deepEqual(target.statesByType, { Incident: { refined: 'Triaged', ready: 'Accepted' } });
  assert.equal(statusName(target, 'refined', 'Incident'), 'Triaged');
  assert.equal(statusName(target, 'refined', 'Story'), 'Refinada');
  assert.equal(statusName(target, 'refined'), 'Refinada');
  assert.equal(statusName(target, 'inexistente', 'Incident'), undefined);
});

test('contra o preset: statesByType só com tipos de roteiro e estados do preset', async (t) => {
  const bad = config(`${BY_TYPE}      Inventado:\n        ready: "X"\n`).replace('        ready: "Accepted"\n', '        ready: "Accepted"\n        pronto: "Y"\n');
  const { codes } = await apply(t, bad);
  assert.deepEqual(codes, ['trackers.jira.statesByType.Incident.pronto|unknown-state', 'trackers.jira.statesByType.Inventado|unknown-type']);
});

test('statesByType de um tipo cujo nome real é também o de outro tipo: erro', async (t) => {
  const shared = config(BY_TYPE.replace('Story: "História"', 'Story: "Chamado"').replace('Incident: "Incidente"', 'Incident: "Chamado"'));
  const { codes } = await apply(t, shared);
  assert.deepEqual(codes, ['trackers.jira.statesByType.Incident|shared-type']);
});

test('estado produzido só por roteiros com status próprio não precisa de states; os outros continuam precisando', async (t) => {
  // Só o roteiro Incident disponível, e ele traduz os dois estados: states pode ficar vazio.
  const onlyIncident = `    issueTypes:\n      Incident: "Incidente"\n    statesByType:\n      Incident:\n        refined: "Triaged"\n        ready: "Accepted"\n`;
  assert.deepEqual((await apply(t, config(onlyIncident, '    states: {}\n'))).codes, []);
  // Com a Story disponível, o ready dela continua sem status.
  const missing = config(BY_TYPE, '    states:\n      refined: "Refinada"\n');
  assert.deepEqual((await apply(t, missing)).codes, ['trackers.jira.states.ready|unmapped-state']);
  // Estação fora de roteiro roda com qualquer tipo: o estado dela precisa de states.
  const loose = { ...miniPreset(), 'preset.yaml': miniPreset()['preset.yaml']!.replace('Story: [refinar, tickets]', 'Story: [refinar]') };
  assert.deepEqual((await apply(t, config('', '    states:\n      refined: "Refinada"\n'), loose)).codes, ['trackers.jira.states.ready|unmapped-state']);
});

test('statesByType parcial: o estado do roteiro do tipo que falta no mapa usa o status geral, com aviso', async (t) => {
  const partial = config(BY_TYPE.replace('        ready: "Accepted"\n', ''));
  const { codes, warnings, read } = await apply(t, partial);
  assert.deepEqual(codes, []);
  assert.deepEqual(warnings, ['trackers.jira.statesByType.Incident.ready|general-status-for-type']);
  assert.match(await read('.claude/skills/factory/SKILL.md'), /- Incidente:\n[^\n]*\n {3}2\. `factory-tickets` \(entra em `refined` \(status "Triaged"\); termina em `ready` \(status "Pronto para dev"\)\)/);
});

test('os textos gerados e o manifest levam o status de cada tipo', async (t) => {
  const { diag, read, warnings } = await apply(t, config(BY_TYPE));
  assert.ok(diag.ok, JSON.stringify(diag.errors));
  assert.deepEqual(warnings, []);
  const routes = await read('.claude/skills/factory/SKILL.md');
  assert.match(routes, /- História:\n {3}1\. `factory-refinar` \(entra sem carimbo da fábrica; termina em `refined` \(status "Refinada"\)\)/);
  assert.match(routes, /- Incidente:\n {3}1\. `factory-refinar` \(entra sem carimbo da fábrica; termina em `refined` \(status "Triaged"\)\)/);
  assert.match(routes, /2\. `factory-tickets` \(entra em `refined` \(status "Triaged"\); termina em `ready` \(status "Accepted"\)\)/);
  const refinar = await read('.claude/skills/factory-refinar/SKILL.md');
  assert.match(refinar, /Ao terminar: `refined` \(status "Refinada"; em Incidente, "Triaged"\)\./);
  const docs = await read('docs/agents/issue-tracker.md');
  assert.match(docs, /\| `ready` \| Pronto para dev; em Incidente, Accepted \|/);
  const manifest = JSON.parse(await read('.claude/factory/manifest.json')) as { targets: { jira: { statesByType?: unknown } } };
  assert.deepEqual(manifest.targets.jira.statesByType, { Incidente: { refined: 'Triaged', ready: 'Accepted' } });
});

test('sem statesByType, os textos gerados não mudam', async (t) => {
  const { diag, read } = await apply(t, PROJECT_CONFIG_V3);
  assert.ok(diag.ok, JSON.stringify(diag.errors));
  assert.match(await read('.claude/skills/factory-refinar/SKILL.md'), /Ao terminar: `refined` \(status "Refinada"\)\./);
  assert.match(await read('docs/agents/issue-tracker.md'), /\| `ready` \| Pronto para dev \|/);
  const manifest = JSON.parse(await read('.claude/factory/manifest.json')) as { targets: { jira: Record<string, unknown> } };
  assert.equal('statesByType' in manifest.targets.jira, false);
});

test('estação que abre um roteiro e vem depois de outra em outro: entra sem estado num e com o estado no outro', async (t) => {
  // Incident: abertura → refinar → tickets; Story: refinar → tickets. refinar aceita o opened da abertura.
  const base = presetWithIncident();
  const preset = {
    ...base,
    ...OPENING,
    'preset.yaml': base['preset.yaml']!.replace('states: [refined, ready]', 'states: [refined, ready, opened]').replace('  Incident: [refinar, tickets]\n', '  Incident: [abertura, refinar, tickets]\n'),
    'stations/refinar.md': base['stations/refinar.md']!.replace('accepts: []', 'accepts: [opened]'),
  };
  const { diag, read } = await apply(t, config(`${BY_TYPE}        opened: "New"\n`), preset);
  assert.ok(diag.ok, JSON.stringify(diag.errors));
  const routes = await read('.claude/skills/factory/SKILL.md');
  assert.match(routes, /- História:\n {3}1\. `factory-refinar` \(entra sem carimbo da fábrica;/);
  assert.match(routes, /- Incidente:\n {3}1\. `factory-abertura` \(entra sem carimbo da fábrica; termina em `opened` \(status "New"\)\)\n {3}2\. `factory-refinar` \(entra em `opened` \(status "New"\); termina em `refined` \(status "Triaged"\)\)/);
  const refinar = await read('.claude/skills/factory-refinar/SKILL.md');
  assert.match(refinar, /Entrada: issue nova, ainda sem estado da fábrica \(História\), ou `opened` \(status "New"\)\./);

  // Sem o tipo Incident no tracker, o texto do refinar não fala do roteiro dele.
  const off = await apply(t, config('    issueTypes:\n      Story: "História"\n'), preset);
  assert.ok(off.diag.ok, JSON.stringify(off.diag.errors));
  const alone = await off.read('.claude/skills/factory-refinar/SKILL.md');
  assert.match(alone, /Tipos aceitos: História\. Entrada: issue nova, ainda sem estado da fábrica \(História\)\. Ao terminar: `refined` \(status "Refinada"\)\./);
});

test('na tabela de roteiros, cada passo entra só no estado do passo anterior daquele roteiro', async (t) => {
  const { diag, read } = await apply(t, config(`${BY_TYPE}        opened: "New"\n`), presetWithOpening());
  assert.ok(diag.ok, JSON.stringify(diag.errors));
  const routes = await read('.claude/skills/factory/SKILL.md');
  assert.match(routes, /- História:\n {3}1\. `factory-refinar` [^\n]*\n {3}2\. `factory-tickets` \(entra em `refined` \(status "Refinada"\); termina/);
  assert.match(routes, /- Incidente:\n {3}1\. `factory-abertura` [^\n]*\n {3}2\. `factory-tickets` \(entra em `opened` \(status "New"\); termina/);
  const tickets = await read('.claude/skills/factory-tickets/SKILL.md');
  assert.match(tickets, /Entrada: `refined` \(status "Refinada"\) ou `opened` \(status "New"\)\./);
  // O passo 4 do /factory: avança só quando o status é o que a estação carimbada produz.
  assert.match(routes, /com carimbo e o status ainda o de quando ela entrou[^]*Rode a\n {5}mesma estação de novo/);
});

test('record_batch: a transição usa o status do tipo da issue lida na origem', async (t) => {
  const manifest = testManifest();
  Object.assign(manifest.targets.jira!, { statesByType: { Incidente: { ready: 'Accepted' } } });
  const store = await BoardStore.open(await tempDir(t), 'exemplo');
  const at = '2026-12-01T12:00:00.000Z';
  const put = (key: string, type: string) =>
    store.updateItem<Item>(`jira-${key}`, () => ({ id: `jira-${key}`, keys: { jira: key }, writes: [], source: { name: 'jira', key, type, readAt: at } }));
  await put('DEMO-3', 'Incidente');
  await put('DEMO-4', 'Story');
  await put('DEMO-6', 'incidente');
  const transition = (issue: string, state = 'ready') => recordBatch(store, manifest, { station: 'tickets', issue, lote: `<write op="transition_issue" issue="${issue}" state="${state}" />`, at });
  assert.equal((await transition('DEMO-3')).calls[0]!.args.transition_id, '<id da transição para "Accepted">');
  assert.equal((await transition('DEMO-4')).calls[0]!.args.transition_id, '<id da transição para "Pronto para dev">');
  // O nome lido na origem com outra caixa ainda acha o tipo.
  assert.equal((await transition('DEMO-6')).calls[0]!.args.transition_id, '<id da transição para "Accepted">');
  // Issue que o board ainda não leu: o status de ready muda com o tipo, então o lote é recusado.
  await assert.rejects(transition('DEMO-5'), /depende do tipo da issue DEMO-5[^]*leia a issue/);
  // Estado sem status nenhum: recusado, em vez de ir para um status com o nome do estado.
  await assert.rejects(transition('DEMO-4', 'mapped'), /não tem status para o estado mapped/);
});

test('uma leitura da origem sem algum campo não apaga o que a anterior trouxe', () => {
  const first = applySourceRead(undefined, { name: 'jira', key: 'DEMO-1', type: 'Incidente', status: 'New', summary: 'A', readAt: '2026-12-01T10:00:00.000Z' });
  const second = applySourceRead(first, { name: 'jira', key: 'DEMO-1', summary: 'B', readAt: '2026-12-01T11:00:00.000Z' });
  assert.deepEqual(second.source, { name: 'jira', key: 'DEMO-1', type: 'Incidente', status: 'New', summary: 'B', readAt: '2026-12-01T11:00:00.000Z' });
});
