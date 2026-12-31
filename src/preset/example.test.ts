import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Diagnostics } from '../config/diagnostics.js';
import { parseYamlText } from '../config/files.js';
import { exampleEngine, presetExampleDir } from '../testing/fixtures.js';
import { checkCompatConfigs } from './compat.js';
import { loadPreset } from './preset.js';
import type { Preset } from './model.js';

async function load(dir: string, version = exampleEngine()): Promise<Preset> {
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
  assert.equal(preset.presetSchema, 2);
  assert.deepEqual(
    preset.lines.map((l) => `${l.name}:${l.type}:${l.delivers}`),
    ['story:Story:ready', 'epic:Epic:ready', 'bug:Bug:ready'],
  );
  assert.deepEqual(preset.packs.mattpocock, { source: 'https://github.com/mattpocock/skills', ref: 'v1.3.2', exclude: ['setup-matt-pocock-skills'] });
  const machines = new Map(preset.machines.map((m) => [m.name, m]));
  for (const s of preset.stations) {
    assert.ok(machines.has(s.defaultMachine), `${s.id} has a default machine`);
    assert.equal(s.inspection.maxReturns, 2);
  }
  assert.deepEqual(
    preset.machines.map((m) => [m.station, m.tooling?.map((one) => ('skill' in one ? one.skill : '')).join() ?? '']).sort(),
    [['decide', 'grill-me'], ['diagnose', 'diagnosing-bugs'], ['map', 'wayfinder'], ['refine', 'grill-me'], ['spec', 'to-spec'], ['tickets', 'to-tickets']],
  );
});

test('the English example preset accepts this CLI version and its compat/ configurations', async () => {
  const preset = await load(presetExampleDir());
  const diag = new Diagnostics();
  assert.equal(await checkCompatConfigs(preset, 'presets/example', diag), 3);
  assert.deepEqual(diag.errors, []);
  assert.deepEqual(diag.warnings, []);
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
