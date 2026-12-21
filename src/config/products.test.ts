import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from '../cli.js';
import { migrateText } from '../commands/migrate.js';
import { runApply } from '../commands/run.js';
import {
  exampleEngine,
  fakeGit,
  miniPreset,
  PROJECT_CONFIG_GITHUB,
  PROJECT_CONFIG_GITHUB_V4,
  PROJECT_CONFIG_V3,
  PROJECT_CONFIG_V4,
  presetExampleDir,
  projectFixture,
  tempDir,
  writeTree,
} from '../testing/fixtures.js';
import { GRAPH_DOC } from '../generate/graph.js';
import { readLock } from '../generate/lock.js';
import { listFiles } from '../util/hash.js';
import { checkAgainstPreset, parseFactoryConfig } from './factory-config.js';
import { Diagnostics } from './diagnostics.js';
import { loadPreset } from '../preset/preset.js';
import { setLocale } from '../i18n/index.js';

/** `schemaVersion` 4 (docs/specs/007-plant-products): targets, origins and products, read into the model of 3. */

setLocale('en');

type T = Parameters<typeof tempDir>[0];
const LOCK = 'factory/factory.lock.json';

/** Every file `workcell apply` writes, by path (the plant and the preset left out). */
async function applied(t: T, files: Record<string, string>): Promise<Record<string, string>> {
  const root = await tempDir(t);
  await writeTree(root, files);
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.ok(diag.ok, diag.toText());
  // listFiles leaves dot folders out: the provider's files are listed on their own.
  const hidden = [...(await listFiles(join(root, '.claude'))).map((f) => `.claude/${f}`), '.mcp.json'];
  const paths = [...(await listFiles(root)).filter((f) => !f.startsWith('factory/preset/') && f !== 'factory/factory.yaml'), ...hidden];
  assert.ok(hidden.includes('.claude/factory/manifest.json'), hidden.join());
  return Object.fromEntries(await Promise.all(paths.sort().map(async (f) => [f, await readFile(join(root, f), 'utf8')] as const)));
}

/** The lockfile without the two fields only a plant on 4 records. */
function lockOf(tree: Record<string, string>): { lock: Record<string, unknown>; extra: Record<string, unknown> } {
  const { schemaVersion, presetSchema, ...lock } = JSON.parse(tree[LOCK]!) as Record<string, unknown>;
  return { lock, extra: { ...(schemaVersion === undefined ? {} : { schemaVersion }), ...(presetSchema === undefined ? {} : { presetSchema }) } };
}

/** The mini preset with Incident, a second type through the same stations, for the places by type. */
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

const inPreset = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([k, v]) => [`factory/preset/${k}`, v]));

/** A v3 plant with every shape that moves: board columns, states by type and a disabled target with states. */
const V3_FULL = `schemaVersion: 3
name: exemplo
locale: pt-BR
preset:
  uses: ./factory/preset
# where things live
trackers:
  local:
    states:
      refined: "Refinadas"
  jira:
    mcpServer: mcp-atlassian
    mcpUrl: https://example.invalid/mcp
    project: DEMO
    keyEnv: TRACKER_MCP_KEY
    approval: ask
    issueTypes: { Story: "História", Incident: "Incidente" }
    states:
      refined: "Refinada"
      ready: "Pronto para dev"
    statesByType:
      Incident:
        refined: "Triaged"
        ready: "Accepted"
    source: true
  github:
    enabled: false
    mcpServer: github
    project: DEMO
    repository: octo-org/app
    states:
      refined: "factory:refined"
      ready: "factory:ready"
`;

const CASES: [string, string, Record<string, string>][] = [
  ['Jira', PROJECT_CONFIG_V3, miniPreset()],
  ['Jira, English (no locale)', PROJECT_CONFIG_V3.replace('locale: pt-BR\n', ''), miniPreset()],
  ['GitHub Issues (labels)', PROJECT_CONFIG_GITHUB, miniPreset()],
  ['columns, states by type and a disabled target', V3_FULL, presetWithIncident()],
];

for (const [name, v3, preset] of CASES) {
  test(`migrate + apply from 3 changes only the lockfile and adds the plant graph: ${name} (SC-001, FR-009, R14)`, async (t) => {
    const v4 = migrateText(v3)!;
    assert.match(v4, /^schemaVersion: 4$/m);
    const before = await applied(t, { 'factory/factory.yaml': v3, ...inPreset(preset) });
    const after = await applied(t, { 'factory/factory.yaml': v4, ...inPreset(preset) });
    assert.deepEqual(Object.keys(after), [...Object.keys(before), GRAPH_DOC].sort());
    assert.match(after[GRAPH_DOC]!, /```mermaid\nflowchart LR\n/);
    for (const path of Object.keys(before).filter((p) => p !== LOCK)) assert.equal(after[path], before[path], path);
    // The lockfile of 3 is the one 0.41.0 wrote; the one of 4 adds the two versions and the graph's hash (R10, R14).
    assert.deepEqual(lockOf(before).extra, {});
    assert.deepEqual(lockOf(after).extra, { schemaVersion: 4, presetSchema: 1 });
    const { [GRAPH_DOC]: graph, ...generated } = lockOf(after).lock.generated as Record<string, string>;
    assert.match(graph!, /^[0-9a-f]{64}$/);
    assert.deepEqual({ ...lockOf(after).lock, generated }, lockOf(before).lock);
  });
}

test('the fixtures in 4 are what migrate writes from 3, and the generated files match', async (t) => {
  assert.equal(migrateText(PROJECT_CONFIG_V3), PROJECT_CONFIG_V4);
  assert.equal(migrateText(PROJECT_CONFIG_GITHUB), PROJECT_CONFIG_GITHUB_V4);
  const v4 = parse(PROJECT_CONFIG_V4);
  assert.deepEqual(v4.diag.errors, []);
  assert.deepEqual(v4.diag.warnings, []);
  assert.deepEqual(v4.config?.origin, { name: 'jira', target: 'jira', trigger: 'manual' });
  assert.deepEqual(parse(PROJECT_CONFIG_GITHUB_V4).config?.tracker.states, { refined: 'factory:refined', ready: 'factory:ready' });
  const tree = await applied(t, projectFixture(PROJECT_CONFIG_V4));
  assert.deepEqual(JSON.parse(tree['.claude/factory/manifest.json']!).targets.jira.states, { refined: 'Refinada', ready: 'Pronto para dev' });
});

/** A lockfile 0.41.0 wrote for `projectFixture(PROJECT_CONFIG_V3)` (built from the v0.41.0 tag). */
const LOCK_0_41 = new URL('../../src/generate/testdata/factory.lock-0.41.0.json', import.meta.url);

/**
 * The form of a lockfile without its hashes: the keys of each object, and for the maps by path
 * (generated files, packs, shared files, adopted) only the form of their values.
 */
function lockShape(value: unknown, byPath = false): unknown {
  if (Array.isArray(value)) return [...new Set(value.map((v) => JSON.stringify(lockShape(v))))];
  if (typeof value !== 'object' || value === null) return typeof value;
  const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
  if (byPath) return [...new Set(entries.map(([, v]) => JSON.stringify(lockShape(v))))].sort();
  return Object.fromEntries(entries.map(([k, v]) => [k, lockShape(v, PATH_MAPS.has(k))]));
}
const PATH_MAPS = new Set(['generated', 'packs', 'managed', 'adopted', 'files']);

test('a plant on 3 writes a lockfile of the same form as 0.41.0, which still reads clean (SC-002, R10)', async (t) => {
  const old = JSON.parse(await readFile(LOCK_0_41, 'utf8')) as Record<string, unknown>;
  assert.equal(old.motor, '0.41.0');
  const tree = await applied(t, projectFixture(PROJECT_CONFIG_V3));
  const now = JSON.parse(tree[LOCK]!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(now).sort(), Object.keys(old).sort());
  assert.deepEqual(lockShape(now), lockShape(old));
  assert.deepEqual(now.preset && Object.keys(now.preset), old.preset && Object.keys(old.preset));
  // The engine reads 0.41.0's lockfile with nothing to say about it.
  const root = await tempDir(t);
  await writeTree(root, { [LOCK]: JSON.stringify(old) });
  const diag = new Diagnostics();
  const read = await readLock(root, diag);
  assert.deepEqual([diag.errors, diag.warnings], [[], []]);
  assert.equal(read?.locale, 'pt-BR');
});

test('plan --check of a plant on 3 stays green with a lockfile that has no schemaVersion (SC-002)', async (t) => {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(PROJECT_CONFIG_V3));
  const deps = { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' };
  assert.equal(await run(['apply', '--dir', root], deps, root), 0);
  const lock = JSON.parse(await readFile(join(root, LOCK), 'utf8')) as Record<string, unknown>;
  assert.equal('schemaVersion' in lock || 'presetSchema' in lock, false);
  // The motor changes on an engine update; `plan --check` does not count it, and nothing else differs.
  await writeFile(join(root, LOCK), JSON.stringify({ ...lock, motor: '0.41.0' }, null, 2) + '\n');
  assert.equal(await run(['plan', '--check', '--dir', root], deps, root), 0);
});

function parse(text: string) {
  // `workcell apply` above sets the factory's locale; the messages here are checked in English.
  setLocale('en');
  const diag = new Diagnostics();
  const config = parseFactoryConfig(text, diag);
  return { config, diag, codes: diag.errors.map((e) => `${e.field}|${e.code}`).sort() };
}

/** The plant against a preset folder, with the codes of both checks. */
async function check(text: string, presetDir: string) {
  const { config, diag } = parse(text);
  assert.ok(config, diag.toText());
  const preset = await loadPreset(presetDir, 'factory/preset', exampleEngine(), diag);
  assert.ok(preset, diag.toText());
  checkAgainstPreset(config, preset, 'factory/preset', [], diag);
  return { diag, codes: diag.errors.map((e) => `${e.field}|${e.code}`).sort(), warnings: diag.warnings.map((w) => `${w.field}|${w.code}`).sort() };
}

async function miniDir(t: T, files = miniPreset()): Promise<string> {
  const dir = await tempDir(t);
  await writeTree(dir, files);
  return dir;
}

const products = (body: string) => PROJECT_CONFIG_V4.slice(0, PROJECT_CONFIG_V4.indexOf('products:\n')) + `products:\n${body}`;

test('a delivered product without a place in the external target: unmapped-product (US1.2)', async (t) => {
  const { codes } = await check(products('  refined:\n    lives:\n      jira: { status: "Refinada" }\n'), await miniDir(t));
  assert.deepEqual(codes, ['products.ready.lives.jira|unmapped-product']);
  // A place with neither the word nor byType is no place.
  assert.deepEqual(parse(products('  ready:\n    lives:\n      jira: {}\n')).codes, ['products.ready.lives.jira|unmapped-product']);
});

test('a place the adapter does not offer: unsupported-place, saying what it offers (US1.3, FR-011)', () => {
  const bad = parse(products('  refined:\n    lives:\n      jira: { description: "x", label: "y" }\n      local: { status: "z" }\n'));
  assert.deepEqual(bad.codes, [
    'products.refined.lives.jira.description|unsupported-place',
    'products.refined.lives.jira.label|unsupported-place',
    'products.refined.lives.local.status|unsupported-place',
  ]);
  assert.match(bad.diag.errors[0]!.message, /it offers status, byType/);
  assert.match(bad.diag.errors[2]!.message, /it offers column$/);
  // GitHub offers label, not status.
  const github = parse(PROJECT_CONFIG_GITHUB_V4.replace('github: { label: "factory:ready" }', 'github: { status: "factory:ready" }'));
  assert.deepEqual(github.codes, ['products.ready.lives.github.status|unsupported-place']);
  // A target the plant does not have.
  assert.deepEqual(parse(products('  refined:\n    lives:\n      linear: { status: "R" }\n')).codes, ['products.refined.lives.linear|unknown-field']);
});

test('a product the preset does not have: unknown-product', async (t) => {
  const { codes } = await check(PROJECT_CONFIG_V4 + '  shipped:\n    lives:\n      jira: { status: "Done" }\n', await miniDir(t));
  assert.deepEqual(codes, ['products.shipped|unknown-product']);
});

test('the board column comes from lives.local.column; without it, the product name (as today)', async (t) => {
  const plant = PROJECT_CONFIG_V4.replace('      jira: { status: "Refinada" }\n', '      jira: { status: "Refinada" }\n      local: { column: "Refinadas" }\n');
  const { config } = parse(plant);
  assert.deepEqual(config?.local.states, { refined: 'Refinadas' });
  const tree = await applied(t, projectFixture(plant));
  const columns = JSON.parse(tree['.claude/factory/manifest.json']!).board.columns as { state: string; name: string }[];
  assert.deepEqual(columns, [{ state: 'refined', name: 'Refinadas' }, { state: 'ready', name: 'ready' }]);
});

test('byType: a place with only byType passes when it covers every line the target takes (US1.5)', async (t) => {
  const plant = PROJECT_CONFIG_V4.replace('    approval: ask\n', '    approval: ask\n    issueTypes: { Incident: "Incidente" }\n').replace(
    'products:\n',
    'products:\n  opened:\n    lives:\n      jira: { byType: { Incident: "New" } }\n',
  );
  const files = presetWithIncident();
  const dir = await miniDir(t, { ...files, 'preset.yaml': files['preset.yaml']!.replace('states: [refined, ready]', 'states: [refined, ready, opened]') });
  const { codes, warnings } = await check(plant, dir);
  assert.deepEqual(codes, []);
  assert.ok(warnings.includes('targets.jira.issueTypes|route-without-type'), warnings.join());
  const { config } = parse(plant);
  assert.deepEqual(config?.tracker.statesByType, { Incident: { opened: 'New' } });
});

test('a product delivered only by a line the target cannot take needs no place there (US1.4)', async () => {
  // The example preset: mapped is delivered only by the epic line, and this target takes no Epic.
  const plant = products('  refined:\n    lives:\n      jira: { status: "Refined" }\n  specified:\n    lives:\n      jira: { status: "Specified" }\n  ready:\n    lives:\n      jira: { status: "Ready" }\n').replace(
    '    approval: ask\n',
    '    approval: ask\n    issueTypes: { Story: Story, Bug: Bug }\n',
  );
  const { codes, warnings } = await check(plant, presetExampleDir());
  assert.deepEqual(codes, []);
  assert.deepEqual(warnings, ['targets.jira.issueTypes|route-without-type']);
});

test('origins: exactly one, on the enabled external target, manual (single-origin)', () => {
  const two = parse(PROJECT_CONFIG_V4.replace('origins:\n', 'origins:\n  other: { target: jira, trigger: manual }\n'));
  assert.deepEqual(two.codes, ['origins|single-origin']);
  const event = parse(PROJECT_CONFIG_V4.replace('trigger: manual', 'trigger: event'));
  assert.deepEqual(event.codes, ['origins.jira.trigger|single-origin']);
  const disabled = parse(
    PROJECT_CONFIG_V4.replace('origins:\n  jira: { target: jira', 'origins:\n  jira: { target: github').replace(
      '    approval: ask\n',
      '    approval: ask\n  github: { enabled: false, mcpServer: gh, project: DEMO, repository: octo-org/app }\n',
    ),
  );
  assert.deepEqual(disabled.codes, ['origins.jira.target|single-origin']);
  assert.deepEqual(parse(PROJECT_CONFIG_V4.replace('trigger: manual }', 'trigger: manual, filter: x }')).codes, ['origins.jira.filter|unknown-field']);
  assert.deepEqual(parse(PROJECT_CONFIG_V4.replace(/origins:\n.*\n\n/, '')).codes, ['origins|required-field']);
});

test('in 4 the v3 keys are refused with the place they moved to', () => {
  const trackers = parse(PROJECT_CONFIG_V4.replace('targets:', 'trackers:'));
  assert.ok(trackers.codes.includes('trackers|field-moved'), trackers.codes.join());
  assert.match(trackers.diag.errors.find((e) => e.field === 'trackers')!.message, /trackers is called targets/);
  const states = parse(PROJECT_CONFIG_V4.replace('    approval: ask\n', '    approval: ask\n    states: { refined: R }\n    source: true\n'));
  assert.deepEqual(states.codes, ['targets.jira.source|unknown-field', 'targets.jira.states|unknown-field']);
  assert.deepEqual(parse(PROJECT_CONFIG_V4 + 'lines: {}\n').codes, ['lines|preset-structure']);
});

test('3 is still read, with the old-schema warning that points to migrate (US2.3)', () => {
  const { codes, diag } = parse(PROJECT_CONFIG_V3);
  assert.deepEqual(codes, []);
  assert.deepEqual(diag.warnings.map((w) => `${w.field}|${w.code}`), ['schemaVersion|old-schema']);
  assert.match(diag.warnings[0]!.message, /schemaVersion 4 is available .*workcell migrate/);
});
