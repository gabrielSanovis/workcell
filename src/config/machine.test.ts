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
    tooling: [{ pack: 'mattpocock', skill: 'to-tickets' }],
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

test('without tooling, a machine is only its text; without a text too, it is refused', () => {
  const parse = (text: string) => {
    const d = new Diagnostics();
    return { machine: parseMachine('merge', text, 'm.md', 'preset', d), errors: d.errors.map((e) => e.field) };
  };
  const bare = OK.replace(/^tooling.*\n/m, '');
  const { machine, errors } = parse(bare);
  assert.deepEqual([errors, machine!.tooling, 'tooling' in machine!], [[], undefined, false]);
  assert.deepEqual(parse(bare.replace(/---\n[^-]*$/, '---\n')).errors, ['tooling']);
  assert.equal(parse(OK.replace(/^tooling.*$/m, 'tooling: {}')).machine, undefined, 'one that is there has to be whole');
});

test('tooling: a list keeps its order, and each error says which one', () => {
  const parse = (tooling: string) => {
    const d = new Diagnostics();
    const machine = parseMachine('qa', OK.replace(/^tooling.*$/m, `tooling: ${tooling}`), 'm.md', 'preset', d);
    return { tooling: machine?.tooling, errors: d.errors.map((e) => `${e.field} ${e.code}`) };
  };
  assert.deepEqual(parse('[{ preset: qa-plan }, { pack: p, skill: s }, { local: ./x }]'), { tooling: [{ preset: 'qa-plan' }, { pack: 'p', skill: 's' }, { local: './x' }], errors: [] });
  assert.deepEqual(parse('{ preset: qa-plan }').tooling, [{ preset: 'qa-plan' }]);
  assert.deepEqual(parse('[{ preset: ../out }, { preset: ok, skill: s }]').errors, ['tooling[0].preset invalid-name', 'tooling[1].skill unknown-field']);
  assert.deepEqual(parse('[]').tooling, undefined);
  assert.equal(parse('[]').errors.length, 1);
});

test('tooling local e engine opcional', () => {
  const d = new Diagnostics();
  const m = parseMachine(
    'qa-e2e',
    '---\nstation: tickets\nversion: 2.1.0\ntooling: { local: ./.claude/skills/qa-e2e }\noperator: claude-code\ncan: []\n---\n',
    'm.md',
    'projeto',
    d,
  );
  assert.deepEqual(d.errors, []);
  assert.deepEqual(m?.tooling, [{ local: './.claude/skills/qa-e2e' }]);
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
    ':invalid-name',
    'can:unknown-write',
    'engine.effort:invalid-value',
    'extra:unknown-field',
    'operator:invalid-operator',
    'tooling.local:invalid-path',
    'version:invalid-version',
  ]);
});

test('sintaxe inválida e cabeçalho que não é mapa', () => {
  const d = new Diagnostics();
  assert.equal(parseMachine('a', 'sem cabeçalho', 'm.md', 'projeto', d), undefined);
  assert.equal(parseMachine('a', '---\n- x\n---\n', 'm.md', 'projeto', d), undefined);
  assert.equal(parseMachine('a', '---\ntooling: { pack: p }\n---\n', 'm.md', 'projeto', d), undefined);
  assert.deepEqual(d.errors.map((e) => e.code).slice(0, 2), ['syntax-error', 'invalid-type']);
});

test('can fora do writes da estação e máquina de outra estação', () => {
  const d = new Diagnostics();
  const m = parseMachine('x', OK.replace('can: [', 'can: [create_issue, ').replace('station: tickets', 'station: refinar'), 'm.md', 'projeto', d)!;
  checkMachineFitsStation(m, station, d);
  assert.deepEqual(d.errors.map((e) => e.code), ['machine-of-other-station', 'permission-outside-station']);
  assert.match(d.errors[1]!.message, /create_issue/);
});
