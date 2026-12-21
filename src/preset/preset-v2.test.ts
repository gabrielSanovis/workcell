import assert from 'node:assert/strict';
import { cp, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { migrateText } from '../commands/migrate.js';
import { Diagnostics } from '../config/diagnostics.js';
import { type FactoryModel } from '../factory.js';
import { generateAgents } from '../generate/agents.js';
import { generateBoard } from '../generate/board.js';
import { generateDocs } from '../generate/docs.js';
import { managedOutput } from '../generate/managed.js';
import { generateManifest } from '../generate/manifest.js';
import { generateSkills } from '../generate/skills.js';
import { exampleEngine, loadModel, miniPreset, presetExampleDir, tempDir, writeTree } from '../testing/fixtures.js';
import { checkAgainstPrevious } from './compat.js';
import type { Preset } from './model.js';
import { loadPreset } from './preset.js';

/** `presetSchema` 2 (docs/specs/007-plant-products/contracts/preset.md): products and lines. */

type T = Parameters<typeof tempDir>[0];

/** The example preset as it was in 1.2.0, in `presetSchema` 1: states, routes, accepts and produces. */
const PRESET_V1 = `presetSchema: 1
name: preset-example
version: 1.2.0
motor: ">=0.1.0 <1.0.0"
states: [refined, mapped, specified, ready]
routes:
  Story: [refine, spec, tickets]
  Epic: [map, spec, tickets]
  Bug: [diagnose, decide]
packs:
  mattpocock:
    source: "https://github.com/mattpocock/skills"
    ref: v1.3.2
    exclude: [setup-matt-pocock-skills]
prices:
  opus: { input: 15, output: 75 }
  sonnet: { input: 3, output: 15 }
  haiku: { input: 1, output: 5 }
`;

/** A copy of the example preset written back in `presetSchema` 1, in `dir`. */
async function exampleV1(dir: string, version = '1.2.0'): Promise<void> {
  await cp(presetExampleDir(), dir, { recursive: true, filter: (src) => !src.includes('node_modules') });
  await writeFile(join(dir, 'preset.yaml'), PRESET_V1.replace('version: 1.2.0', `version: ${version}`));
  for (const name of await readdir(join(dir, 'stations'))) {
    const file = join(dir, 'stations', name);
    const text = await readFile(file, 'utf8');
    await writeFile(file, text.replace(/^receives:/m, 'accepts:').replace(/^delivers:/m, 'produces:'));
  }
}

async function load(dir: string): Promise<Preset> {
  const diag = new Diagnostics();
  const preset = await loadPreset(dir, 'preset', exampleEngine(), diag);
  assert.ok(preset, diag.toText());
  return preset;
}

/** What the engine reads of a preset, without where it came from, nor the routes 1 cannot say (issue #106). */
function shape(p: Preset) {
  return {
    states: p.states,
    routes: p.routes,
    lines: p.lines.map((l) => ({ name: l.name, type: l.type, stations: l.stations, delivers: l.delivers })),
    stations: p.stations.map((s) => ({ ...s, file: '' })),
    machines: p.machines.map((m) => ({ ...m, file: '' })),
    packs: p.packs,
    prices: p.prices,
  };
}

test('the example preset reads the same in presetSchema 1 and 2 (US3, R8)', async (t) => {
  const dir = await tempDir(t);
  await exampleV1(dir);
  const v1 = await load(dir);
  const v2 = await load(presetExampleDir());
  assert.equal(v1.presetSchema, 1);
  assert.equal(v2.presetSchema, 2);
  assert.deepEqual(shape(v2), shape(v1));
  assert.deepEqual(v2.lines.find((l) => l.name === 'bug')?.routes?.map((r) => r.name), ['direct', 'spec']);
  // In 1 the lines are the routes, named after the type in lower case.
  assert.deepEqual(v1.lines[0], { name: 'story', type: 'Story', stations: ['refine', 'spec', 'tickets'], delivers: 'ready' });
});

test('the example preset in 2 is a compatible MINOR of 1.2.0 in 1 (SC-003)', async (t) => {
  const dir = await tempDir(t);
  await exampleV1(dir);
  const diag = new Diagnostics();
  checkAgainstPrevious(await load(presetExampleDir()), await load(dir), 'presets/example', diag);
  assert.deepEqual(diag.errors, []);
});

/** Every text the engine generates (the pack copies aside, which are the same files either way). */
function generated(model: FactoryModel): Record<string, string> {
  const files = [...generateSkills(model), ...generateAgents(model), ...generateDocs(model), ...generateManifest(model), ...generateBoard(model)];
  return { ...Object.fromEntries(files.map((f) => [f.path, f.content])), managed: JSON.stringify(managedOutput(model)) };
}

const PLANT_V3 = `schemaVersion: 3
name: example
preset:
  uses: ./factory/preset
trackers:
  local:
    states: { ready: "Ready" }
  jira:
    mcpServer: mcp-atlassian
    project: EXAMPLE
    issueTypes: { Story: Story, Epic: Epic, Bug: Bug, Incident: Incident }
    states:
      refined: "Refined"
      mapped: "Mapped"
      specified: "Specified"
      ready: "Ready for dev"
    statesByType:
      Bug: { ready: "Triaged" }
`;

test('a v3 plant on the preset in 1 and the migrated v4 plant on the preset in 2 generate the same files (FR-009)', async (t) => {
  const old = await tempDir(t);
  // The same version: only the schema differs, as the generated files name the preset's version.
  await exampleV1(join(old, 'factory/preset'), '1.3.0');
  await writeTree(old, { 'factory/factory.yaml': PLANT_V3.replace('Incident: Incident ', '').replace(', Incident: Incident', '') });
  const now = await tempDir(t);
  await cp(presetExampleDir(), join(now, 'factory/preset'), { recursive: true, filter: (src) => !src.includes('node_modules') });
  // The routes of the bug line (issue #106) have no shape in 1: without them, the two read the same.
  const yaml = join(now, 'factory/preset/preset.yaml');
  await writeFile(yaml, (await readFile(yaml, 'utf8')).replace(/\r\n/g, '\n').replace(/ {4}routes:\n( {6}.*\n)+/, ''));
  const v4 = migrateText(PLANT_V3.replace(', Incident: Incident', ''), ['refined', 'mapped', 'specified', 'ready'])!;
  assert.match(v4, /products:\n {2}refined:\n/);
  assert.match(v4, / {6}jira: \{ status: "Ready for dev", byType: \{ Bug: "Triaged" \} \}\n {6}local: \{ column: "Ready" \}\n/);
  await writeTree(now, { 'factory/factory.yaml': v4 });
  const before = generated(await loadModel(old, exampleEngine()));
  const after = generated(await loadModel(now, exampleEngine()));
  assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
  for (const path of Object.keys(before)) assert.equal(after[path], before[path], path);
});

/** The mini preset in `presetSchema` 2. */
function miniV2(preset: string): Record<string, string> {
  const files = miniPreset();
  const flip = (text: string) => text.replace(/^accepts:/m, 'receives:').replace(/^produces:/m, 'delivers:');
  return { ...files, 'preset.yaml': preset, 'stations/refinar.md': flip(files['stations/refinar.md']!), 'stations/tickets.md': flip(files['stations/tickets.md']!) };
}

const HEAD = 'presetSchema: 2\nname: preset-exemplo\nversion: 1.2.0\nmotor: ">=0.1.0 <1.0.0"\npacks:\n  exemplo: { source: "https://example.invalid/skills", ref: v1.0.0 }\n';

async function errors(t: T, preset: string, extra: Record<string, string> = {}) {
  const dir = await tempDir(t);
  await writeTree(dir, { ...miniV2(preset), ...extra });
  const diag = new Diagnostics();
  const loaded = await loadPreset(dir, 'p', '0.1.0', diag);
  return { loaded, codes: diag.errors.map((e) => `${e.field}|${e.code}`).sort(), warnings: diag.warnings.map((w) => `${w.field}|${w.code}`).sort() };
}

test('presetSchema 2: products and lines, read into routes for the generators', async (t) => {
  const ok = await errors(t, `${HEAD}products:\n  refined: { description: "Refined" }\n  ready: {}\nlines:\n  story: { type: Story, stations: [refinar, tickets], delivers: ready }\n`);
  assert.deepEqual(ok.codes, []);
  assert.deepEqual(ok.loaded?.routes, { Story: ['refinar', 'tickets'] });
  assert.deepEqual(ok.loaded?.states, ['refined', 'ready']);
  assert.deepEqual(ok.loaded?.descriptions, { refined: 'Refined' });
});

test('presetSchema 2: line-delivers-mismatch, duplicate-line, reserved keys and unused-product', async (t) => {
  const products = 'products:\n  refined: {}\n  ready: {}\n';
  const mismatch = await errors(t, `${HEAD}${products}lines:\n  story: { type: Story, stations: [refinar, tickets], delivers: refined }\n`);
  assert.deepEqual(mismatch.codes, ['lines.story.delivers|line-delivers-mismatch']);
  const twice = await errors(
    t,
    `${HEAD}${products}lines:\n  story: { type: Story, stations: [refinar, tickets], delivers: ready }\n  other: { type: Story, stations: [refinar, tickets], delivers: ready }\n`,
  );
  assert.deepEqual(twice.codes, ['lines.other.type|duplicate-line']);
  const reserved = await errors(t, `${HEAD}${products}lines:\n  story: { type: Story, stations: [refinar, tickets], delivers: ready, origin: jira, when: x }\n`);
  assert.deepEqual(reserved.codes, ['lines.story.origin|unknown-field', 'lines.story.when|unknown-field']);
  const unused = await errors(t, `${HEAD}products:\n  refined: {}\n  ready: {}\n  shipped: {}\nlines:\n  story: { type: Story, stations: [refinar, tickets], delivers: ready }\n`);
  assert.deepEqual(unused.codes, []);
  assert.deepEqual(unused.warnings, ['products.shipped|unused-product']);
});

test('presetSchema 2 refuses the keys of 1, and 1 the keys of 2', async (t) => {
  const old = await errors(t, `${HEAD}states: [refined, ready]\nroutes:\n  Story: [refinar, tickets]\n`);
  assert.deepEqual(old.codes, ['lines|required-field', 'products|required-field', 'routes|unknown-field', 'states|unknown-field']);
  const files = miniPreset();
  const station = await errors(t, `${HEAD}products:\n  refined: {}\n  ready: {}\nlines:\n  story: { type: Story, stations: [refinar, tickets], delivers: ready }\n`, {
    'stations/tickets.md': files['stations/tickets.md']!,
  });
  assert.deepEqual(station.codes, ['accepts|unknown-field', 'delivers|required-field', 'produces|unknown-field']);
});
