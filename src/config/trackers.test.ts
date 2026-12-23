import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runApply } from '../commands/run.js';
import { loadFactory } from '../factory.js';
import { fakeGit, PROJECT_CONFIG, PROJECT_CONFIG_V2, PROJECT_CONFIG_V3, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { listFiles } from '../util/hash.js';
import { Diagnostics } from './diagnostics.js';
import { parseFactoryConfig } from './factory-config.js';
import { localStateName } from './trackers.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

function parse(text: string) {
  const diag = new Diagnostics();
  const config = parseFactoryConfig(text, diag);
  return { config, diag, codes: diag.errors.map((e) => `${e.field}|${e.code}`).sort() };
}

/** The plant checked against the mini preset, whose loading tells what the target's type needs. */
async function validated(t: Parameters<typeof tempDir>[0], text: string) {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(text.replace('uses: ./p', 'uses: ./factory/preset')));
  const diag = new Diagnostics();
  await loadFactory(root, { motorVersion: '0.1.0' }, diag);
  return { diag, codes: diag.errors.map((e) => `${e.field}|${e.code}`).sort() };
}

const v2 = (trackers: string) => `schemaVersion: 3\nname: exemplo\npreset: {uses: ./p}\ntrackers:\n${trackers}`;
const JIRA = '  jira:\n    mcpServer: mcp-atlassian\n    project: DEMO\n    states: {refined: R, ready: P}\n';

test('schemaVersion 2: um bloco por destino; type é o nome do bloco; local padrão', () => {
  const { config, diag } = parse(PROJECT_CONFIG_V3);
  assert.deepEqual(diag.errors, []);
  assert.equal(config?.schemaVersion, 3);
  assert.deepEqual(config?.local, { states: {} });
  assert.deepEqual(config?.tracker, {
    name: 'jira',
    type: 'jira',
    enabled: true,
    source: true,
    approval: 'ask',
    mcpServer: 'mcp-atlassian',
    mcpUrl: 'https://example.invalid/mcp',
    keyEnv: 'TRACKER_MCP_KEY',
    project: 'DEMO',
    states: { refined: 'Refinada', ready: 'Pronto para dev' },
    path: 'trackers.jira',
  });
  assert.deepEqual(Object.keys(config!.trackers), ['jira']);
});

test('bloco local traduz as colunas; sem tradução, a coluna tem o nome do estado', () => {
  const { config, diag } = parse(v2(`  local:\n    states: {refined: Refinada}\n${JIRA}`));
  assert.deepEqual(diag.errors, []);
  assert.equal(localStateName(config!.local, 'refined'), 'Refinada');
  assert.equal(localStateName(config!.local, 'ready'), 'ready');
});

test('schemaVersion 1 vira o mesmo modelo da 2', () => {
  const one = parse(PROJECT_CONFIG).config!;
  const two = parse(PROJECT_CONFIG_V3).config!;
  const strip = (config: typeof one) => {
    const { tracker, trackers, ...rest } = config;
    return {
    ...rest,
    schemaVersion: 0,
    tracker: { ...tracker, path: '' },
    trackers: Object.fromEntries(Object.entries(trackers).map(([k, t]) => [k, { ...t, path: '' }])),
    };
  };
  assert.deepEqual(strip(one), strip(two));
});

test('recusas da schemaVersion 2', () => {
  assert.deepEqual(parse(v2(`  local:\n    enabled: false\n${JIRA}`)).codes, ['trackers.local.enabled|local-board-required']);
  assert.deepEqual(parse(v2(JIRA.replace('  jira:\n', '  jira:\n    approval: auto\n'))).codes, ['trackers.jira.approval|approval-required']);
  // Whether the type has an adapter is only known with the preset (spec 008): src/preset/adapters.test.ts.
  assert.deepEqual(parse(v2(JIRA.replace('  jira:\n', '  jira:\n    type: trello\n'))).codes, []);
  assert.deepEqual(parse(v2(JIRA.replace('  jira:\n', '  Jira:\n'))).codes, ['trackers.Jira|invalid-name']);
  assert.deepEqual(parse(`schemaVersion: 2\nname: e\npreset: {uses: ./p}\ntracker:\n  type: jira\ntrackers:\n${JIRA}`).codes, ['tracker|use-trackers']);
  assert.deepEqual(parse(`schemaVersion: 1\nname: e\npreset: {uses: ./p}\ntrackers:\n${JIRA}`).codes, ['trackers|unknown-field', 'tracker|required-field']);
});

test('nesta versão: exatamente um destino externo habilitado, que é a origem', () => {
  assert.deepEqual(parse(v2(JIRA.replace('  jira:\n', '  jira:\n    enabled: false\n'))).codes, ['trackers|single-external-target']);
  assert.deepEqual(parse(v2(JIRA.replace('  jira:\n', '  jira:\n    source: false\n'))).codes, ['trackers|single-external-target']);
  const two = `${JIRA}  jira-prod:\n    type: jira\n    mcpServer: mcp-atlassian\n    project: P\n    states: {refined: R, ready: P}\n`;
  assert.deepEqual(parse(v2(two)).codes, ['trackers.jira-prod.mcpServer|duplicate-server', 'trackers|single-external-target']);
  const disabled = two.replace('  jira-prod:\n', '  jira-prod:\n    enabled: false\n').replace('mcpServer: mcp-atlassian\n    project: P', 'mcpServer: outro\n    project: P');
  assert.deepEqual(parse(v2(disabled)).codes, []);
});

test('a geração dá o mesmo resultado para a schemaVersion 1 e a 2', async (t) => {
  const generated = async (config: string) => {
    const root = await tempDir(t);
    await writeTree(root, projectFixture(config));
    const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
    assert.ok(diag.ok, JSON.stringify(diag.errors));
    const files = (await listFiles(root)).filter((f) => !f.startsWith('factory/preset/') && f !== 'factory/factory.yaml');
    const dotfiles = ['.mcp.json', '.claude'];
    const hidden: string[] = [];
    for (const d of dotfiles) hidden.push(...(d === '.mcp.json' ? [d] : (await listFiles(join(root, d))).map((f) => `${d}/${f}`)));
    return Object.fromEntries(await Promise.all([...files, ...hidden].sort().map(async (f) => [f, await readFile(join(root, f), 'utf8')] as const)));
  };
  const one = await generated(PROJECT_CONFIG);
  const two = await generated(PROJECT_CONFIG_V2);
  assert.ok(Object.keys(one).some((f) => f.startsWith('.claude/skills/')));
  assert.deepEqual(two, one);
});

test('local é reservado ao board; a schemaVersion 1 passa com o aviso de migração', () => {
  assert.deepEqual(parse(v2(`  local:\n    type: jira\n${JIRA}`)).codes, ['trackers.local.type|invalid-type']);
  const old = parse('schemaVersion: 1\nname: e\npreset: {uses: ./p}\ntracker:\n  type: jira\n  mcpServer: m\n  project: P\n  states: {refined: R}\n');
  assert.deepEqual(old.codes, []);
  assert.deepEqual(old.diag.warnings.map((w) => `${w.field}|${w.code}`), ['schemaVersion|old-schema']);
  assert.match(old.diag.warnings[0]!.message, /rode workcell migrate/);
  // 3 also gets the warning: 4 has targets, origins and products (spec 007).
  assert.deepEqual(parse(v2(JIRA)).diag.warnings.map((w) => `${w.field}|${w.code}`), ['schemaVersion|old-schema']);
  const two = parse(v2(JIRA).replace('schemaVersion: 3', 'schemaVersion: 2'));
  assert.deepEqual(two.diag.warnings.map((w) => `${w.field}|${w.code}`), ['schemaVersion|old-schema']);
  assert.match(two.diag.warnings[0]!.message, /factory-inspector-/);
});

test('contra o preset: cada destino habilitado traduz todo estado produzido; o local só estados do preset', async (t) => {
  const root = await tempDir(t);
  const config = PROJECT_CONFIG_V3.replace('      ready: "Pronto para dev"\n', '').replace('trackers:\n', 'trackers:\n  local:\n    states: {inventado: X}\n');
  await writeTree(root, projectFixture(config));
  const out: string[] = [];
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: (s) => out.push(s), err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors.map((e) => `${e.field}|${e.code}`).sort(), ['trackers.jira.states.ready|unmapped-state', 'trackers.local.states.inventado|unknown-state']);
});

const GITHUB = '  github:\n    mcpServer: github\n    project: DEMO\n    repository: octo-org/app\n    states: {refined: "factory:refined", ready: "factory:ready"}\n';

test('GitHub: repository is owner/name, required for github and refused elsewhere, once the preset is loaded', async (t) => {
  const ok = parse(v2(GITHUB));
  assert.deepEqual(ok.diag.errors, []);
  assert.equal(ok.config?.tracker.type, 'github');
  assert.equal(ok.config?.tracker.repository, 'octo-org/app');
  assert.deepEqual((await validated(t, v2(GITHUB.replace('    repository: octo-org/app\n', '')))).codes, ['trackers.github.repository|required-field']);
  assert.deepEqual((await validated(t, v2(GITHUB.replace('octo-org/app', 'octo-org')))).codes, ['trackers.github.repository|invalid-value']);
  assert.deepEqual((await validated(t, v2(GITHUB.replace('octo-org/app', 'https://github.com/octo-org/app')))).codes, ['trackers.github.repository|invalid-value']);
  assert.deepEqual((await validated(t, v2(JIRA.replace('    project: DEMO\n', '    project: DEMO\n    repository: octo-org/app\n')))).codes, ['trackers.jira.repository|unknown-field']);
});

test('GitHub on schemaVersion 1: read as before, with no repository (User Story 4); migrate brings it', async (t) => {
  const v1 = 'schemaVersion: 1\nname: exemplo\npreset: {uses: ./p}\ntracker:\n  type: github\n  mcpServer: github\n  project: DEMO\n  states: {refined: "factory:refined", ready: "factory:ready"}\n';
  assert.deepEqual((await validated(t, v1)).codes, []);
  // Nor is the address checked against the adapter, as before #113.
  assert.deepEqual((await validated(t, v1.replace('  project: DEMO\n', '  mcpUrl: https://api.githubcopilot.com/mcp/x/issues\n  project: DEMO\n'))).codes, []);
});

test('GitHub: the remote server address must turn on the granular tools', async (t) => {
  const url = (features: string) => v2(GITHUB.replace('    project: DEMO\n', `    mcpUrl: https://api.githubcopilot.com/mcp/x/issues${features}\n    project: DEMO\n`));
  assert.deepEqual((await validated(t, url('?features=issues_granular,issue_dependencies'))).codes, []);
  assert.deepEqual((await validated(t, url(''))).codes, ['trackers.github.mcpUrl|invalid-url']);
  assert.match((await validated(t, url('?features=issues_granular'))).diag.errors[0]!.message, /issue_dependencies/);
});
