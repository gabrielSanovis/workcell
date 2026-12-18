import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Diagnostics } from '../config/diagnostics.js';
import { parseYamlText } from '../config/files.js';
import { presetExemploDir } from '../testing/fixtures.js';
import { VERSION } from '../version.js';
import { loadPreset } from './preset.js';

test('o preset de exemplo (presets/exemplo) passa na validação', async () => {
  const diag = new Diagnostics();
  const preset = await loadPreset(presetExemploDir(), '@acme/factory-preset', '0.1.0', diag);
  assert.deepEqual(diag.errors, []);
  assert.deepEqual(diag.warnings, []);
  assert.ok(preset);
  assert.deepEqual(preset.routes, { Story: ['refinar', 'spec', 'tickets'], Epic: ['mapear', 'spec', 'tickets'], Bug: ['diagnosticar', 'decidir'] });
  assert.deepEqual(preset.states, ['refined', 'mapped', 'specified', 'ready']);
  assert.deepEqual(preset.packs.mattpocock, { source: 'https://github.com/mattpocock/skills', ref: 'v1.3.2', exclude: ['setup-matt-pocock-skills'] });
  const machines = new Map(preset.machines.map((m) => [m.name, m]));
  for (const s of preset.stations) {
    assert.ok(machines.has(s.defaultMachine), `${s.id} tem máquina padrão`);
    assert.equal(s.inspection.maxReturns, 2);
  }
  assert.deepEqual(
    preset.machines.map((m) => [m.station, 'skill' in m.tooling ? m.tooling.skill : '']).sort(),
    [['decidir', 'grill-me'], ['diagnosticar', 'diagnosing-bugs'], ['mapear', 'wayfinder'], ['refinar', 'grill-me'], ['spec', 'to-spec'], ['tickets', 'to-tickets']],
  );
});

test('o preset aceita a versão deste CLI', async () => {
  const diag = new Diagnostics();
  await loadPreset(presetExemploDir(), 'p', VERSION, diag);
  assert.deepEqual(diag.errors, []);
});

interface BenchCase {
  issue: { type: string; title: string; description: string };
  answers?: string[];
  subtasks?: string[];
  linked?: string[];
  changedBeforeWrite?: { description: string };
  repo?: Record<string, string>;
  expect: string[];
}

const BENCH = [
  ['refinar', ['Story']],
  ['spec', ['Story', 'Epic']],
  ['tickets', ['Story', 'Epic']],
  ['diagnosticar', ['Bug']],
  ['decidir', ['Bug']],
  ['mapear', ['Epic']],
] as const;

for (const [station, types] of BENCH) {
  test(`a bancada da estação ${station} tem ao menos três casos válidos`, async () => {
    const dir = join(presetExemploDir(), 'bench', station);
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
      if (station === 'diagnosticar') assert.ok(repo.length > 0, `${name}: diagnosticar precisa de código para reproduzir`);
    }
  });
}
