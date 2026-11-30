import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Station } from '../preset/model.js';
import { Diagnostics } from './diagnostics.js';
import { checkMachineFitsStation, parseMachine } from './machine.js';

const OK = `---
station: tickets
version: 1.0.0
tooling: { pack: mattpocock, skill: to-tickets }
engine: { model: haiku, effort: medium }
operator: claude-code
can: [create_subtask, link_issues, add_comment, transition_issue]
---
Quebre a spec em fatias verticais.
`;

const station: Station = {
  id: 'tickets',
  title: 'Tickets',
  issueTypes: ['Story'],
  accepts: ['specified'],
  produces: 'ready',
  writes: ['create_subtask', 'link_issues', 'add_comment', 'transition_issue'],
  defaultMachine: 'tickets-mattpocock',
  params: {},
  inspection: { maxReturns: 2, checks: [] },
  body: '',
  file: 'stations/tickets.md',
};

test('lê uma máquina válida', () => {
  const d = new Diagnostics();
  const m = parseMachine('tickets-haiku', OK, 'factory/machines/tickets-haiku.md', 'projeto', d);
  assert.deepEqual(d.errors, []);
  assert.deepEqual(m, {
    name: 'tickets-haiku',
    station: 'tickets',
    version: '1.0.0',
    tooling: { pack: 'mattpocock', skill: 'to-tickets' },
    engine: { model: 'haiku', effort: 'medium' },
    operator: 'claude-code',
    can: ['create_subtask', 'link_issues', 'add_comment', 'transition_issue'],
    body: 'Quebre a spec em fatias verticais.\n',
    origin: 'projeto',
    file: 'factory/machines/tickets-haiku.md',
  });
  checkMachineFitsStation(m!, station, d);
  assert.deepEqual(d.errors, []);
});

test('tooling local e engine opcional', () => {
  const d = new Diagnostics();
  const m = parseMachine(
    'argent',
    '---\nstation: tickets\nversion: 2.1.0\ntooling: { local: ./.claude/skills/argent }\noperator: claude-code\ncan: []\n---\n',
    'm.md',
    'projeto',
    d,
  );
  assert.deepEqual(d.errors, []);
  assert.deepEqual(m?.tooling, { local: './.claude/skills/argent' });
  assert.equal(m?.engine, undefined);
  assert.deepEqual(m?.can, []);
});

test('erros de cabeçalho', () => {
  const d = new Diagnostics();
  const m = parseMachine(
    'Ruim_Nome',
    '---\nstation: tickets\nversion: 1.0\ntooling: { local: caminho }\nengine: { model: opus, effort: turbo }\noperator: outro\ncan: [delete_issue]\nextra: 1\n---\n',
    'm.md',
    'projeto',
    d,
  );
  assert.equal(m, undefined);
  assert.deepEqual(d.errors.map((e) => `${e.field}:${e.code}`).sort(), [
    ':nome-invalido',
    'can:escrita-desconhecida',
    'engine.effort:valor-invalido',
    'extra:campo-desconhecido',
    'operator:operador-invalido',
    'tooling.local:caminho-invalido',
    'version:versao-invalida',
  ]);
});

test('sintaxe inválida e cabeçalho que não é mapa', () => {
  const d = new Diagnostics();
  assert.equal(parseMachine('a', 'sem cabeçalho', 'm.md', 'projeto', d), undefined);
  assert.equal(parseMachine('a', '---\n- x\n---\n', 'm.md', 'projeto', d), undefined);
  assert.equal(parseMachine('a', '---\ntooling: { pack: p }\n---\n', 'm.md', 'projeto', d), undefined);
  assert.deepEqual(d.errors.map((e) => e.code).slice(0, 2), ['sintaxe', 'tipo-invalido']);
});

test('can fora do writes da estação e máquina de outra estação', () => {
  const d = new Diagnostics();
  const m = parseMachine('x', OK.replace('can: [', 'can: [create_issue, ').replace('station: tickets', 'station: refinar'), 'm.md', 'projeto', d)!;
  checkMachineFitsStation(m, station, d);
  assert.deepEqual(d.errors.map((e) => e.code), ['maquina-de-outra-estacao', 'permissao-fora-da-estacao']);
  assert.match(d.errors[1]!.message, /create_issue/);
});
