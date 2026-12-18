import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Diagnostics } from '../config/diagnostics.js';
import { parseYamlText } from '../config/files.js';
import { presetExampleDir, presetExemploDir } from '../testing/fixtures.js';
import { VERSION } from '../version.js';
import { checkCompatConfigs } from './compat.js';
import { loadPreset } from './preset.js';
import type { Preset } from './model.js';

async function load(dir: string, version = '0.1.0'): Promise<Preset> {
  const diag = new Diagnostics();
  const preset = await loadPreset(dir, '@acme/preset-example', version, diag);
  assert.deepEqual(diag.errors, []);
  assert.deepEqual(diag.warnings, []);
  assert.ok(preset);
  return preset;
}

test('the English example preset (presets/example) passes validation', async () => {
  const preset = await load(presetExampleDir());
  assert.equal(preset.name, 'preset-example');
  assert.deepEqual(preset.routes, { Story: ['refine', 'spec', 'tickets'], Epic: ['map', 'spec', 'tickets'], Bug: ['diagnose', 'decide'] });
  assert.deepEqual(preset.states, ['refined', 'mapped', 'specified', 'ready']);
  assert.deepEqual(preset.packs.mattpocock, { source: 'https://github.com/mattpocock/skills', ref: 'v1.3.2', exclude: ['setup-matt-pocock-skills'] });
  const machines = new Map(preset.machines.map((m) => [m.name, m]));
  for (const s of preset.stations) {
    assert.ok(machines.has(s.defaultMachine), `${s.id} has a default machine`);
    assert.equal(s.inspection.maxReturns, 2);
  }
  assert.deepEqual(
    preset.machines.map((m) => [m.station, 'skill' in m.tooling ? m.tooling.skill : '']).sort(),
    [['decide', 'grill-me'], ['diagnose', 'diagnosing-bugs'], ['map', 'wayfinder'], ['refine', 'grill-me'], ['spec', 'to-spec'], ['tickets', 'to-tickets']],
  );
});

test('the English example preset accepts this CLI version and its compat/ configurations', async () => {
  const preset = await load(presetExampleDir(), VERSION);
  const diag = new Diagnostics();
  assert.equal(await checkCompatConfigs(preset, 'presets/example', diag), 2);
  assert.deepEqual(diag.errors, []);
  assert.deepEqual(diag.warnings, []);
});

// presets/exemplo keeps the 1.1.0 line in Portuguese: presets are not translated, so stations added
// later (decide) exist only in presets/example. What the Portuguese preset has must still match.
const STATION_NAMES: Record<string, string> = { refinar: 'refine', mapear: 'map', diagnosticar: 'diagnose', spec: 'spec', tickets: 'tickets' };
// Parameter names and string defaults are translated on purpose; numbers and booleans are not.
const PARAM_NAMES: Record<string, string> = { perguntasPorRodada: 'questionsPerRound', tamanhoMaximo: 'maxSliceSize' };
const STRING_DEFAULTS: Record<string, string> = { 'uma sessão': 'one session' };

test('presets/exemplo matches the stations it has in presets/example (contracts, machines and number of bench cases)', async () => {
  const [en, pt] = await Promise.all([load(presetExampleDir()), load(presetExemploDir())]);
  const rename = (id: string) => STATION_NAMES[id] ?? `missing translation for ${id}`;
  assert.equal(en.motor, pt.motor);
  assert.deepEqual(en.states, pt.states);
  assert.deepEqual(en.packs, pt.packs);
  assert.deepEqual(en.prices, pt.prices);
  assert.deepEqual(Object.keys(en.routes), Object.keys(pt.routes));
  // Each Portuguese route is the start of the English one: later stations are appended, never reordered.
  for (const [type, ids] of Object.entries(pt.routes)) assert.deepEqual(en.routes[type]!.slice(0, ids.length), ids.map(rename), type);
  type Params = Preset['stations'][number]['params'];
  const station = (s: Preset['stations'][number], params: Params) => ({
    issueTypes: s.issueTypes,
    accepts: s.accepts,
    produces: s.produces,
    writes: s.writes,
    defaultMachine: s.defaultMachine,
    params: Object.fromEntries(Object.entries(params).map(([name, p]) => [name, [p.type, p.default]])),
    maxReturns: s.inspection.maxReturns,
    checks: s.inspection.checks.length,
  });
  const translate = (params: Params): Params =>
    Object.fromEntries(
      Object.entries(params).map(([name, p]) => [
        PARAM_NAMES[name] ?? `missing translation for ${name}`,
        { ...p, default: typeof p.default === 'string' ? (STRING_DEFAULTS[p.default] ?? `missing translation for ${p.default}`) : p.default },
      ]),
    );
  const ptStations = new Map(pt.stations.map((s) => [rename(s.id), station(s, translate(s.params))]));
  assert.deepEqual(new Map(en.stations.filter((s) => ptStations.has(s.id)).map((s) => [s.id, station(s, s.params)])), ptStations);
  const machine = (m: Preset['machines'][number]) => [m.name, m.version, m.tooling, m.engine, m.can];
  assert.deepEqual(
    en.machines.filter((m) => Object.values(STATION_NAMES).includes(m.station)).map((m) => [m.station, ...machine(m)]).sort(),
    pt.machines.map((m) => [rename(m.station), ...machine(m)]).sort(),
  );
  for (const [ptId, enId] of Object.entries(STATION_NAMES)) {
    const count = async (dir: string, id: string) => (await readdir(join(dir, 'bench', id))).filter((f) => f.endsWith('.yaml')).length;
    assert.equal(await count(presetExampleDir(), enId), await count(presetExemploDir(), ptId), `bench of ${enId}`);
  }
});

interface BenchCase {
  issue: { type: string; title: string; description: string };
  subtasks?: string[];
  linked?: string[];
  changedBeforeWrite?: { description: string };
  repo?: Record<string, string>;
  expect: string[];
}

const BENCH = [
  ['refine', ['Story']],
  ['spec', ['Story', 'Epic']],
  ['tickets', ['Story', 'Epic']],
  ['diagnose', ['Bug']],
  ['decide', ['Bug']],
  ['map', ['Epic']],
] as const;

for (const [station, types] of BENCH) {
  test(`the bench of the ${station} station has at least three valid cases`, async () => {
    const dir = join(presetExampleDir(), 'bench', station);
    const cases = (await readdir(dir)).filter((f) => f.endsWith('.yaml'));
    assert.ok(cases.length >= 3);
    for (const name of cases) {
      const data = parseYamlText(await readFile(join(dir, name), 'utf8'), name) as BenchCase;
      assert.ok((types as readonly string[]).includes(data.issue.type), name);
      assert.ok(data.issue.title && data.issue.description, name);
      assert.ok(Array.isArray(data.expect) && data.expect.length > 0, name);
      for (const titles of [data.subtasks, data.linked]) assert.ok(titles === undefined || titles.every((s) => typeof s === 'string'), name);
      assert.ok(data.changedBeforeWrite === undefined || typeof data.changedBeforeWrite.description === 'string', name);
      const repo = Object.entries(data.repo ?? {});
      assert.ok(repo.every(([path, text]) => !path.startsWith('/') && !path.includes('..') && typeof text === 'string'), name);
      if (station === 'diagnose') assert.ok(repo.length > 0, `${name}: diagnose needs code to reproduce`);
    }
  });
}
