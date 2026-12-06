import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { Diagnostics } from '../config/diagnostics.js';
import { parseFactoryConfig } from '../config/factory-config.js';
import { fakeGit, PROJECT_CONFIG, PROJECT_CONFIG_V2, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { migrateText } from './migrate.js';

const DIR = new URL('../../src/commands/testdata/migrate/', import.meta.url);
// O checkout do Windows pode trazer as fixtures em CRLF; o teste compara em LF e cobre o CRLF à parte.
const fixture = async (name: string) => (await readFile(new URL(name, DIR), 'utf8')).replace(/\r\n/g, '\n');
const crlf = (text: string) => text.replace(/\n/g, '\r\n');

async function cli(t: Parameters<typeof tempDir>[0], config: string, ...args: string[]) {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(config));
  const out: string[] = [];
  const err: string[] = [];
  const deps = { out: (s: string) => out.push(s), err: (s: string) => err.push(s), git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' };
  const call = async (...more: string[]) => {
    out.length = 0;
    err.length = 0;
    return run(['migrate', '--dir', root, ...more], deps, root);
  };
  return { root, out, err, call, deps, code: await call(...args) };
}

test('migra o factory.yaml de exemplo: comentários e ordem ficam, approval: ask e a keyEnv entram, access e o bloco local não', async () => {
  const before = await fixture('exemplo-v1.yaml');
  const after = migrateText(before)!;
  assert.equal(after, await fixture('exemplo-v2.yaml'));
  assert.match(after, /^schemaVersion: 2$/m);
  assert.match(after, /^trackers:\n {2}jira:\n {4}approval: ask\n {4}keyEnv: TRACKER_MCP_KEY\n {4}mcpServer: mcp-atlassian\n/m);
  assert.doesNotMatch(after, /type: jira|^ {2}local:|^access:|apimKeyEnv/m);
  assert.equal(after.split('\n').filter((l) => l.trim().startsWith('#')).length, before.split('\n').filter((l) => l.trim().startsWith('#')).length);
  const diag = new Diagnostics();
  const config = parseFactoryConfig(after, diag);
  assert.deepEqual(diag.errors, []);
  assert.deepEqual([config!.schemaVersion, config!.tracker.name, config!.tracker.approval, config!.tracker.project], [2, 'jira', 'ask', 'DEMO']);
  assert.equal(migrateText(after), undefined);
});

test('arquivo em CRLF continua em CRLF depois da migração, sem linha em LF no meio', async () => {
  const after = migrateText(crlf(await fixture('exemplo-v1.yaml')))!;
  assert.equal(after, crlf(await fixture('exemplo-v2.yaml')));
  assert.doesNotMatch(after, /[^\r]\n/);
});

test('workcell migrate grava, lembra do apply, e rodar de novo não muda nada', async (t) => {
  const p = await cli(t, PROJECT_CONFIG);
  assert.equal(p.code, EXIT.ok, p.err.join(''));
  assert.match(p.out.join(''), /workcell migrate: factory\.yaml na schemaVersion 2\. Rode workcell apply e commite os dois juntos\./);
  const migrated = await readFile(join(p.root, 'factory/factory.yaml'), 'utf8');
  assert.match(migrated, /^schemaVersion: 2/m);
  assert.equal(await p.call(), EXIT.ok);
  assert.match(p.out.join(''), /já está atualizado/);
  assert.equal(await readFile(join(p.root, 'factory/factory.yaml'), 'utf8'), migrated);
  assert.equal(await run(['validate', '--dir', p.root], p.deps, p.root), EXIT.ok);
  assert.doesNotMatch(p.out.join('') + p.err.join(''), /schema-antiga|existe a schemaVersion 2/);
});

test('--check: 1 com migração pendente, sem gravar; 0 na schemaVersion 2', async (t) => {
  const pending = await cli(t, PROJECT_CONFIG, '--check', '--json');
  assert.equal(pending.code, EXIT.failed);
  const report = JSON.parse(pending.out.join(''));
  assert.equal(report.ok, false);
  assert.deepEqual(report.errors.map((e: { code: string }) => e.code), ['migracao-pendente']);
  assert.match(await readFile(join(pending.root, 'factory/factory.yaml'), 'utf8'), /^schemaVersion: 1/m);
  assert.equal((await cli(t, PROJECT_CONFIG_V2, '--check')).code, EXIT.ok);
});

test('configuração inválida: as mensagens do validate e nada muda; tracker em estilo de fluxo pede a migração à mão', async (t) => {
  const bad = await cli(t, PROJECT_CONFIG.replace('  project: DEMO\n', ''), '--json');
  assert.equal(bad.code, EXIT.failed);
  assert.deepEqual(JSON.parse(bad.out.join('')).errors.map((e: { field: string; code: string }) => `${e.field}|${e.code}`), ['tracker.project|campo-obrigatorio']);
  const flow = PROJECT_CONFIG.replace(/tracker:\n(?: {2}.*\n)+/, 'tracker: {type: jira, mcpServer: mcp-atlassian, project: DEMO, states: {refined: R, ready: P}}\n');
  const manual = await cli(t, flow);
  assert.equal(manual.code, EXIT.failed);
  assert.match(manual.err.join(''), /migracao-manual|estilo de bloco/);
  assert.equal(await readFile(join(manual.root, 'factory/factory.yaml'), 'utf8'), flow);
});

test('a geração dá o mesmo resultado antes e depois do migrate', async (t) => {
  const p = await cli(t, PROJECT_CONFIG, '--check');
  assert.equal(await run(['apply', '--dir', p.root], p.deps, p.root), EXIT.ok);
  assert.equal(await p.call(), EXIT.ok);
  assert.equal(await run(['plan', '--check', '--dir', p.root], p.deps, p.root), EXIT.ok, p.out.join('') + p.err.join(''));
});

const withoutLocale = (config: string): string => config.replace('locale: pt-BR\n', '');

test('fábrica na schemaVersion 2 sem locale ganha locale: pt-BR depois do name e continua em português', async (t) => {
  const before = withoutLocale(PROJECT_CONFIG_V2);
  assert.equal(migrateText(before), PROJECT_CONFIG_V2);
  assert.equal(migrateText(crlf(before)), crlf(PROJECT_CONFIG_V2));
  assert.equal(migrateText(PROJECT_CONFIG_V2), undefined);
  const p = await cli(t, before);
  assert.equal(p.code, EXIT.ok, p.err.join(''));
  assert.match(p.out.join(''), /^workcell migrate: factory\.yaml with locale: pt-BR, so messages stay in Portuguese\./);
  assert.equal(await readFile(join(p.root, 'factory/factory.yaml'), 'utf8'), PROJECT_CONFIG_V2);
  assert.equal(await p.call(), EXIT.ok);
  assert.match(p.out.join(''), /já está atualizado/);
});

test('schemaVersion 1 sem locale: as duas mudanças juntas', async (t) => {
  const p = await cli(t, withoutLocale(PROJECT_CONFIG));
  assert.equal(p.code, EXIT.ok, p.err.join(''));
  assert.match(p.out.join(''), /schemaVersion 2 and with locale: pt-BR/);
  const migrated = await readFile(join(p.root, 'factory/factory.yaml'), 'utf8');
  assert.match(migrated, /^schemaVersion: 2\nname: exemplo\nlocale: pt-BR\npreset:/);
});

test('--check: locale ausente é migração pendente no campo locale, sem gravar', async (t) => {
  const before = withoutLocale(PROJECT_CONFIG_V2);
  const pending = await cli(t, before, '--check', '--json');
  assert.equal(pending.code, EXIT.failed);
  assert.deepEqual(JSON.parse(pending.out.join('')).errors.map((e: { field: string; code: string }) => `${e.field}|${e.code}`), ['locale|migracao-pendente']);
  assert.equal(await readFile(join(pending.root, 'factory/factory.yaml'), 'utf8'), before);
  const both = await cli(t, withoutLocale(PROJECT_CONFIG), '--check', '--json');
  assert.equal(both.code, EXIT.failed);
  assert.deepEqual(JSON.parse(both.out.join('')).errors.map((e: { field: string; code: string }) => `${e.field}|${e.code}`), ['schemaVersion|migracao-pendente', 'locale|migracao-pendente']);
});
