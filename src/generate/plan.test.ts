import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runApply, runPlan } from '../commands/run.js';
import type { CommandDeps } from '../commands/context.js';
import { fakeGit, packFixture, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { listFiles, sha256Text } from '../util/hash.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

async function project(t: Parameters<typeof tempDir>[0], extra: Record<string, string> = {}, config = PROJECT_CONFIG) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(config), ...extra });
  const deps: CommandDeps = { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' };
  const opts = { dir: root, json: false, check: false };
  return { root, deps, opts };
}

test('prévia de um projeto novo: tudo a criar, inclusive os arquivos compartilhados e o lockfile', async (t) => {
  const { deps, opts } = await project(t);
  const { plan, diag } = await runPlan(opts, deps);
  assert.deepEqual(diag.errors, []);
  const kinds = new Set(plan!.changes.map((c) => c.kind));
  assert.deepEqual([...kinds], ['criar']);
  const paths = plan!.changes.map((c) => c.path);
  for (const p of ['.claude/skills/factory-refinar/SKILL.md', '.claude/agents/factory-inspetor-tickets.md', '.claude/skills/perguntas/SKILL.md', '.claude/settings.json', '.mcp.json', 'CLAUDE.md', '.gitignore', 'docs/agents/issue-tracker.md', 'factory/factory.lock.json']) {
    assert.ok(paths.includes(p), p);
  }
  assert.equal(plan!.writes[plan!.writes.length - 1]!.path, 'factory/factory.lock.json');
});

test('determinismo: mesma entrada, mesma saída, só \\n e sem data (FR-009)', async (t) => {
  const a = await project(t);
  const b = await project(t);
  await runApply(a.opts, a.deps);
  await runApply(b.opts, b.deps);
  const files = await listFiles(a.root);
  assert.deepEqual(await listFiles(b.root), files);
  for (const f of files) {
    const [x, y] = [await readFile(join(a.root, f), 'utf8'), await readFile(join(b.root, f), 'utf8')];
    assert.equal(x, y, f);
    assert.ok(!x.includes('\r'), f);
    assert.doesNotMatch(x, /20\d\d-\d\d-\d\dT/, f);
  }
  const again = await runPlan(a.opts, a.deps);
  assert.deepEqual(again.plan!.changes, []);
});

test('arquivo à mão no caminho de um gerado, sem a configuração citar a ferramenta: erro', async (t) => {
  const { deps, opts } = await project(t, { '.claude/skills/factory-refinar/SKILL.md': 'meu\n', '.claude/skills/perguntas/SKILL.md': 'minha versão\n' });
  const { diag } = await runPlan(opts, deps);
  assert.deepEqual(diag.errors.map((e) => [e.file, e.code]), [
    ['.claude/skills/factory-refinar/SKILL.md', 'conflito-com-arquivo-manual'],
    ['.claude/skills/perguntas/SKILL.md', 'conflito-com-arquivo-manual'],
  ]);
});

test('adoção: skill à mão que uma máquina cita é reescrita como gerada, com o hash anterior (FR-008a)', async (t) => {
  const pack = packFixture();
  const { root, deps, opts } = await project(t, {
    '.claude/skills/entrevista/SKILL.md': 'versão antiga escrita à mão\n',
    '.claude/skills/fatiador/SKILL.md': pack['skills/engenharia/fatiador/SKILL.md']!,
  });
  const { plan, diag } = await runApply(opts, deps);
  assert.deepEqual(diag.errors, []);
  const adopted = plan!.changes.filter((c) => c.kind === 'adotar');
  assert.deepEqual(adopted.map((c) => [c.path, c.detail]), [
    ['.claude/skills/entrevista/SKILL.md', undefined],
    ['.claude/skills/fatiador/SKILL.md', 'sem mudança no conteúdo'],
  ]);
  assert.match(adopted[0]!.diff!, /- versão antiga escrita à mão/);
  assert.equal(await readFile(join(root, '.claude/skills/entrevista/SKILL.md'), 'utf8'), pack['skills/produtividade/entrevista/SKILL.md']);
  const lock = JSON.parse(await readFile(join(root, 'factory/factory.lock.json'), 'utf8'));
  assert.equal(lock.adopted['.claude/skills/entrevista/SKILL.md'], sha256Text('versão antiga escrita à mão\n'));
  assert.deepEqual((await runPlan(opts, deps)).plan!.changes, []);
});

test('trocar a máquina remove as cópias que ninguém usa e muda só os arquivos da máquina', async (t) => {
  const { root, deps, opts } = await project(t, {
    'factory/machines/propria.md': '---\nstation: tickets\nversion: 2.0.0\ntooling: { local: ./factory/skills/propria }\nengine: { model: haiku, effort: low }\noperator: claude-code\ncan: [create_subtask]\n---\n',
    'factory/skills/propria/SKILL.md': '---\nname: propria\n---\nPrópria.\n',
  });
  await runApply(opts, deps);
  await writeTree(root, { 'factory/factory.yaml': `${PROJECT_CONFIG}stations:\n  tickets:\n    machine: propria\n` });
  const { plan } = await runApply(opts, deps);
  const byKind = (k: string) => plan!.changes.filter((c) => c.kind === k).map((c) => c.path);
  assert.deepEqual(byKind('remover'), ['.claude/skills/fatiador/LICENSE', '.claude/skills/fatiador/SKILL.md', '.claude/skills/pesquisa/LICENSE', '.claude/skills/pesquisa/SKILL.md']);
  assert.deepEqual(byKind('criar'), ['.claude/skills/propria/SKILL.md']);
  assert.deepEqual(byKind('alterar'), [
    '.claude/agents/factory-inspetor-tickets.md',
    '.claude/factory/manifest.json',
    '.claude/skills/factory-tickets/SKILL.md',
    'CLAUDE.md',
    'factory/factory.lock.json',
  ]);
  assert.deepEqual(await listFiles(join(root, '.claude/skills')).then((f) => f.filter((p) => p.startsWith('fatiador'))), []);
});

test('chave gerenciada que sai da configuração sai do arquivo compartilhado', async (t) => {
  const { root, deps, opts } = await project(t, { '.mcp.json': '{ "mcpServers": { "outro": { "url": "https://x" } } }\n' });
  await runApply(opts, deps);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8')).mcpServers), ['outro', 'factory-board', 'mcp-atlassian']);
  await writeTree(root, { 'factory/factory.yaml': PROJECT_CONFIG.replace('  mcpUrl: https://example.invalid/mcp\n', '') });
  await runApply(opts, deps);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8')).mcpServers), ['outro', 'factory-board']);
});

test('JSON compartilhado inválido não é reescrito', async (t) => {
  const { deps, opts } = await project(t, { '.claude/settings.json': '{ quebrado' });
  const { diag } = await runPlan(opts, deps);
  assert.deepEqual(diag.errors.map((e) => [e.file, e.code]), [['.claude/settings.json', 'arquivo-compartilhado-invalido']]);
});
