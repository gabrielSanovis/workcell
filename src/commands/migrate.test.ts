import assert from 'node:assert/strict';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { Diagnostics } from '../config/diagnostics.js';
import { parseFactoryConfig } from '../config/factory-config.js';
import { fakeGit, PROJECT_CONFIG, PROJECT_CONFIG_V2, PROJECT_CONFIG_V3, PROJECT_CONFIG_V4, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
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
  assert.equal(after, await fixture('exemplo-v4.yaml'));
  assert.match(after, /^schemaVersion: 4$/m);
  assert.match(after, /^targets:\n {2}jira:\n {4}approval: ask\n {4}keyEnv: TRACKER_MCP_KEY\n {4}mcpServer: mcp-atlassian\n/m);
  assert.doesNotMatch(after, /type: jira|^ {2}local:|^access:|apimKeyEnv|^ {4}states:/m);
  assert.equal(after.split('\n').filter((l) => l.trim().startsWith('#')).length, before.split('\n').filter((l) => l.trim().startsWith('#')).length);
  const diag = new Diagnostics();
  const config = parseFactoryConfig(after, diag);
  assert.deepEqual(diag.errors, []);
  assert.deepEqual([config!.schemaVersion, config!.tracker.name, config!.tracker.approval, config!.tracker.project], [4, 'jira', 'ask', 'DEMO']);
  assert.equal(migrateText(after), undefined);
  // From 3 the same step: 1 → 4 is 1 → 3 and then 3 → 4.
  assert.equal(migrateText(await fixture('exemplo-v3.yaml')), after);
});

test('arquivo em CRLF continua em CRLF depois da migração, sem linha em LF no meio', async () => {
  const after = migrateText(crlf(await fixture('exemplo-v1.yaml')))!;
  assert.equal(after, crlf(await fixture('exemplo-v4.yaml')));
  assert.doesNotMatch(after, /[^\r]\n/);
});

test('workcell migrate grava, lembra do apply, e rodar de novo não muda nada', async (t) => {
  const p = await cli(t, PROJECT_CONFIG);
  assert.equal(p.code, EXIT.ok, p.err.join(''));
  assert.match(p.out.join(''), /workcell migrate: factory\.yaml na schemaVersion 4\. Rode workcell apply e commite os dois juntos\.\nO workcell apply renomeia os inspetores factory-inspetor-\* para factory-inspector-\*/);
  const migrated = await readFile(join(p.root, 'factory/factory.yaml'), 'utf8');
  assert.match(migrated, /^schemaVersion: 4\n[^]*\norigins:\n  jira: { target: jira, trigger: manual }\n/);
  assert.equal(await p.call(), EXIT.ok);
  assert.match(p.out.join(''), /já está atualizado/);
  assert.equal(await readFile(join(p.root, 'factory/factory.yaml'), 'utf8'), migrated);
  assert.equal(await run(['validate', '--dir', p.root], p.deps, p.root), EXIT.ok);
  assert.doesNotMatch(p.out.join('') + p.err.join(''), /old-schema|existe a schemaVersion/);
});

test('--check: 1 com migração pendente na 1, sem gravar; aviso na 2 e na 3; 0 sem nada na 4', async (t) => {
  const pending = await cli(t, PROJECT_CONFIG, '--check', '--json');
  assert.equal(pending.code, EXIT.failed);
  const report = JSON.parse(pending.out.join(''));
  assert.equal(report.ok, false);
  assert.deepEqual(report.errors.map((e: { code: string }) => e.code), ['pending-migration']);
  assert.match(await readFile(join(pending.root, 'factory/factory.yaml'), 'utf8'), /^schemaVersion: 1/m);
  // A 2 segue aceita: o --check só avisa, para o CI de quem subiu só o motor não quebrar.
  const two = await cli(t, PROJECT_CONFIG_V2, '--check', '--json');
  assert.equal(two.code, EXIT.ok, two.out.join(''));
  assert.deepEqual(JSON.parse(two.out.join('')).warnings.map((w: { code: string }) => w.code), ['pending-migration']);
  // A 3 também (SC-005): com ou sem locale, só o aviso.
  for (const config of [PROJECT_CONFIG_V3, withoutLocale(PROJECT_CONFIG_V3)]) {
    const three = await cli(t, config, '--check', '--json');
    assert.equal(three.code, EXIT.ok, three.out.join(''));
    assert.deepEqual(JSON.parse(three.out.join('')).warnings.map((w: { field: string; code: string }) => `${w.field}|${w.code}`), ['schemaVersion|pending-migration']);
    assert.equal(await readFile(join(three.root, 'factory/factory.yaml'), 'utf8'), config);
  }
  const four = await cli(t, PROJECT_CONFIG_V4, '--check', '--json');
  assert.equal(four.code, EXIT.ok);
  assert.deepEqual(JSON.parse(four.out.join('')).warnings, []);
});

test('configuração inválida: as mensagens do validate e nada muda; tracker em estilo de fluxo pede a migração à mão', async (t) => {
  const bad = await cli(t, PROJECT_CONFIG.replace('  project: DEMO\n', ''), '--json');
  assert.equal(bad.code, EXIT.failed);
  assert.deepEqual(JSON.parse(bad.out.join('')).errors.map((e: { field: string; code: string }) => `${e.field}|${e.code}`), ['tracker.project|required-field']);
  const flow = PROJECT_CONFIG.replace(/tracker:\n(?: {2}.*\n)+/, 'tracker: {type: jira, mcpServer: mcp-atlassian, project: DEMO, states: {refined: R, ready: P}}\n');
  const manual = await cli(t, flow);
  assert.equal(manual.code, EXIT.failed);
  assert.match(manual.err.join(''), /manual-migration|estilo de bloco/);
  assert.equal(await readFile(join(manual.root, 'factory/factory.yaml'), 'utf8'), flow);
});

test('da schemaVersion 2 para a 4: o número da 3 e depois os produtos, como da 3', () => {
  const v2 = PROJECT_CONFIG_V2.replace('name: exemplo\n', '# comentário\nname: exemplo\n');
  assert.equal(migrateText(v2), PROJECT_CONFIG_V4.replace('name: exemplo\n', '# comentário\nname: exemplo\n'));
  assert.equal(migrateText(PROJECT_CONFIG_V3), PROJECT_CONFIG_V4);
  assert.equal(migrateText(PROJECT_CONFIG_V4), undefined);
});

test('o migrate avisa quando o instalador novo já existe ao lado do antigo', async (t) => {
  const p = await cli(t, PROJECT_CONFIG_V2, '--check');
  await writeFile(join(p.root, 'instalar-exemplo.ps1'), 'antigo\n');
  await writeFile(join(p.root, 'install-exemplo.ps1'), 'novo\n');
  assert.equal(await p.call(), EXIT.ok);
  assert.match(p.out.join(''), /O instalar-exemplo\.ps1 ficou ao lado do install-exemplo\.ps1: apague o antigo/);
  assert.match(p.out.join(''), /board local deste computador passa para o formato 2/);
  assert.equal(await readFile(join(p.root, 'instalar-exemplo.ps1'), 'utf8'), 'antigo\n');
});

test('depois do migrate, o plan mostra os inspetores renomeados e o apply troca os arquivos e o lockfile', async (t) => {
  const p = await cli(t, PROJECT_CONFIG_V2, '--check');
  assert.equal(await run(['apply', '--dir', p.root], p.deps, p.root), EXIT.ok);
  const before = await readFile(join(p.root, 'factory/factory.lock.json'), 'utf8');
  assert.match(before, /factory-inspetor-refinar\.md/);
  await writeFile(join(p.root, 'instalar-exemplo.ps1'), '# rode: powershell -File instalar-exemplo.ps1\n');
  assert.equal(await p.call(), EXIT.ok);
  assert.match(p.out.join(''), /Instalador renomeado: instalar-exemplo\.ps1 → install-exemplo\.ps1\./);
  assert.equal(await readFile(join(p.root, 'install-exemplo.ps1'), 'utf8'), '# rode: powershell -File install-exemplo.ps1\n');
  await assert.rejects(access(join(p.root, 'instalar-exemplo.ps1')));

  p.out.length = 0;
  assert.equal(await run(['plan', '--dir', p.root, '--json'], p.deps, p.root), EXIT.ok);
  const changes = JSON.parse(p.out.join('')).changes as { kind: string; path: string; from?: string }[];
  const renamed = changes.find((c) => c.kind === 'renomear');
  assert.deepEqual(renamed && { path: renamed.path, from: renamed.from }, { path: '.claude/agents/factory-inspector-refinar.md', from: '.claude/agents/factory-inspetor-refinar.md' });
  // The only new file is the plant graph, which a plant on 4 gets (spec 007 R14).
  assert.ok(!changes.some((c) => c.kind === 'remover' || (c.kind === 'criar' && c.path !== 'docs/agents/factory-graph.md')), JSON.stringify(changes));
  assert.ok(changes.some((c) => c.kind === 'criar' && c.path === 'docs/agents/factory-graph.md'), JSON.stringify(changes));
  p.out.length = 0;
  assert.equal(await run(['plan', '--dir', p.root], p.deps, p.root), EXIT.ok);
  assert.match(p.out.join(''), /a renomear\n[^]*renomear +\.claude\/agents\/factory-inspector-refinar\.md \(era \.claude\/agents\/factory-inspetor-refinar\.md\)/);

  assert.equal(await run(['apply', '--dir', p.root], p.deps, p.root), EXIT.ok);
  await assert.rejects(access(join(p.root, '.claude/agents/factory-inspetor-refinar.md')));
  await access(join(p.root, '.claude/agents/factory-inspector-refinar.md'));
  const lock = await readFile(join(p.root, 'factory/factory.lock.json'), 'utf8');
  assert.doesNotMatch(lock, /factory-inspetor-/);
  const manifest = JSON.parse(await readFile(join(p.root, '.claude/factory/manifest.json'), 'utf8'));
  assert.equal(manifest.board.format, 2);
  assert.equal(manifest.stations.refinar.inspector, 'factory-inspector-refinar');
  assert.match(await readFile(join(p.root, '.claude/settings.json'), 'utf8'), /"matcher": "factory-inspector-\.\*"/);
  assert.equal(await run(['plan', '--check', '--dir', p.root], p.deps, p.root), EXIT.ok, p.out.join('') + p.err.join(''));
});

const withoutLocale = (config: string): string => config.replace('locale: pt-BR\n', '');

test('fábrica na schemaVersion 3 sem locale continua sem locale: é uma fábrica em inglês (spec 007 R10)', async (t) => {
  const before = withoutLocale(PROJECT_CONFIG_V3);
  assert.equal(migrateText(before), withoutLocale(PROJECT_CONFIG_V4));
  assert.equal(migrateText(crlf(before)), crlf(withoutLocale(PROJECT_CONFIG_V4)));
  const p = await cli(t, before);
  assert.equal(p.code, EXIT.ok, p.err.join(''));
  assert.match(p.out.join(''), /^workcell migrate: factory\.yaml in schemaVersion 4\. Run workcell apply and commit both together\.\nworkcell apply changes only factory\/factory\.lock\.json/);
  assert.equal(await readFile(join(p.root, 'factory/factory.yaml'), 'utf8'), withoutLocale(PROJECT_CONFIG_V4));
  assert.equal(await p.call(), EXIT.ok);
  assert.match(p.out.join(''), /already up to date/);
});

test('schemaVersion 1 sem locale: as duas mudanças juntas', async (t) => {
  const p = await cli(t, withoutLocale(PROJECT_CONFIG));
  assert.equal(p.code, EXIT.ok, p.err.join(''));
  assert.match(p.out.join(''), /schemaVersion 4 and with locale: pt-BR/);
  const migrated = await readFile(join(p.root, 'factory/factory.yaml'), 'utf8');
  assert.match(migrated, /^schemaVersion: 4\nname: exemplo\nlocale: pt-BR\npreset:/);
});

test('--check: locale ausente é migração pendente no campo locale, sem gravar', async (t) => {
  const before = withoutLocale(PROJECT_CONFIG_V2);
  const pending = await cli(t, before, '--check', '--json');
  assert.equal(pending.code, EXIT.failed);
  assert.deepEqual(JSON.parse(pending.out.join('')).errors.map((e: { field: string; code: string }) => `${e.field}|${e.code}`), ['locale|pending-migration']);
  assert.equal(await readFile(join(pending.root, 'factory/factory.yaml'), 'utf8'), before);
  const both = await cli(t, withoutLocale(PROJECT_CONFIG), '--check', '--json');
  assert.equal(both.code, EXIT.failed);
  assert.deepEqual(JSON.parse(both.out.join('')).errors.map((e: { field: string; code: string }) => `${e.field}|${e.code}`), ['schemaVersion|pending-migration', 'locale|pending-migration']);
});

test('estado de destino desabilitado que o preset não tem mais fica fora de products, e o validate segue passando', async (t) => {
  // Válido na 3: só os destinos habilitados são conferidos contra o preset.
  const disabled = '  github:\n    enabled: false\n    mcpServer: github\n    project: DEMO\n    repository: octo-org/app\n    states:\n      refined: "factory:refined"\n      obsolete: "factory:old"\n';
  const config = `${PROJECT_CONFIG_V3}${disabled}`;
  const p = await cli(t, config);
  assert.equal(p.code, EXIT.ok, p.err.join(''));
  assert.match(p.out.join(''), /Ficaram fora de products, porque o preset não os tem mais: os estados de destinos desabilitados obsolete \(github\)\./);
  const migrated = await readFile(join(p.root, 'factory/factory.yaml'), 'utf8');
  assert.match(migrated, / {6}github: \{ label: "factory:refined" \}\n/);
  assert.doesNotMatch(migrated, /obsolete|factory:old/);
  assert.equal(await run(['validate', '--dir', p.root], p.deps, p.root), EXIT.ok, p.out.join('') + p.err.join(''));
  // Sem saber os produtos do preset (um preset remoto), nada é deixado de fora.
  assert.match(migrateText(config)!, /obsolete:\n {4}lives:\n {6}github: \{ label: "factory:old" \}/);
});

test('--check com trackers em estilo de fluxo na 2 e na 3: aviso, não erro; sem --check, erro no bloco trackers', async (t) => {
  const flow = PROJECT_CONFIG_V3.replace(/trackers:\n(?: {2}.*\n)+/, 'trackers: { jira: { mcpServer: mcp-atlassian, project: DEMO, states: { refined: R, ready: P } } }\n');
  for (const config of [flow, flow.replace('schemaVersion: 3', 'schemaVersion: 2')]) {
    const check = await cli(t, config, '--check', '--json');
    assert.equal(check.code, EXIT.ok, check.out.join(''));
    const report = JSON.parse(check.out.join(''));
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.warnings.map((w: { field: string; code: string }) => `${w.field}|${w.code}`), ['schemaVersion|pending-migration']);
    assert.match(report.warnings[0].message, /estilo de bloco/);
  }
  // Na 2 sem locale, o erro do locale continua: o formato do bloco não decide se o CI acusa a falta dele.
  const noLocale = await cli(t, withoutLocale(flow.replace('schemaVersion: 3', 'schemaVersion: 2')), '--check', '--json');
  assert.equal(noLocale.code, EXIT.failed, noLocale.out.join(''));
  const both = JSON.parse(noLocale.out.join(''));
  assert.deepEqual(both.errors.map((e: { field: string; code: string }) => `${e.field}|${e.code}`), ['locale|pending-migration']);
  assert.deepEqual(both.warnings.map((w: { field: string; code: string }) => `${w.field}|${w.code}`), ['schemaVersion|pending-migration']);
  const write = await cli(t, flow, '--json');
  assert.equal(write.code, EXIT.failed);
  assert.deepEqual(JSON.parse(write.out.join('')).errors.map((e: { field: string; code: string }) => `${e.field}|${e.code}`), ['trackers|manual-migration']);
  assert.equal(await readFile(join(write.root, 'factory/factory.yaml'), 'utf8'), flow);
});
