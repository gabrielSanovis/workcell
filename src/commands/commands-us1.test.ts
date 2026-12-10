import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EXIT, run } from '../cli.js';
import { looksLikeSecret } from '../config/check.js';
import { fakeGit, PROJECT_CONFIG_V2 as PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { listFiles } from '../util/hash.js';
import { VERSION } from '../version.js';
import type { CommandDeps } from './context.js';

const SPECKIT = { '.claude/skills/speckit-plan/SKILL.md': '---\nname: speckit-plan\n---\nEscrita à mão.\n', '.claude/settings.json': '{ "model": "opus" }\n', 'CLAUDE.md': '# Projeto\n\nRegras minhas.\n' };

async function setup(t: Parameters<typeof tempDir>[0], config = PROJECT_CONFIG) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(config), ...SPECKIT });
  const out: string[] = [];
  const err: string[] = [];
  const git = fakeGit();
  const deps: CommandDeps = { out: (s) => out.push(s), err: (s) => err.push(s), git: git.git, cacheDir: await tempDir(t), motorVersion: '0.1.0' };
  const cli = async (...args: string[]) => {
    out.length = 0;
    err.length = 0;
    return run([...args, '--dir', root], deps, root);
  };
  return { root, deps, cli, out, err, git };
}

test('validate, plan, apply e plan --check num projeto com skills do Spec Kit escritas à mão', async (t) => {
  const { root, cli, out } = await setup(t);
  assert.equal(await cli('validate'), EXIT.ok);
  assert.match(out.join(''), /workcell validate: ok \(fábrica exemplo, preset preset-exemplo@1\.2\.0, 2 estações\)/);
  assert.equal(await cli('plan'), EXIT.ok);
  assert.match(out.join(''), /^workcell plan: \d+ a criar, 2 a alterar, 0 a adotar, 0 a remover/);
  assert.match(out.join(''), /alterar +CLAUDE\.md \(chaves da fábrica\)/);
  assert.equal(await cli('apply'), EXIT.ok);
  assert.equal(await cli('plan', '--check'), EXIT.ok);
  assert.match(out.join(''), /plan --check: ok/);
  for (const [path, content] of Object.entries(SPECKIT).slice(0, 1)) assert.equal(await readFile(join(root, path), 'utf8'), content);
  const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8'));
  assert.equal(settings.model, 'opus');
  assert.match(await readFile(join(root, 'CLAUDE.md'), 'utf8'), /^# Projeto\n\nRegras minhas\.\n\n<!-- factory:begin -->/);
  assert.equal(await cli('apply'), EXIT.ok);
  assert.equal(out.join(''), 'workcell apply: nada a mudar\n');
});

test('plan --check falha com gerado editado, chave gerenciada alterada e gerado faltando, sem rede', async (t) => {
  const { root, cli, out, git } = await setup(t);
  assert.equal(await cli('apply'), EXIT.ok);
  let calls = git.calls.length;
  const skill = join(root, '.claude/skills/factory-refinar/SKILL.md');
  const original = await readFile(skill, 'utf8');
  await writeFile(skill, `${original}editado\n`);
  assert.equal(await cli('plan', '--check'), EXIT.failed);
  assert.match(out.join(''), /alterar +\.claude\/skills\/factory-refinar\/SKILL\.md/);
  await writeFile(skill, original.replace(/\n/g, '\r\n'));
  assert.equal(await cli('plan', '--check'), EXIT.ok, 'fim de linha \\r\\n do autocrlf não é diferença');
  await writeFile(join(root, '.claude/settings.json'), '{ "model": "opus", "permissions": { "ask": [] } }\n');
  assert.equal(await cli('plan', '--check'), EXIT.failed);
  assert.match(out.join(''), /alterar +\.claude\/settings\.json/);
  assert.equal(git.calls.length, calls, 'o --check não chama o git');
  assert.equal(await cli('apply'), EXIT.ok);
  calls = git.calls.length;
  await rm(join(root, '.claude/skills/perguntas/SKILL.md'));
  assert.equal(await cli('plan', '--check'), EXIT.failed);
  assert.match(out.join(''), /criar +\.claude\/skills\/perguntas\/SKILL\.md/);
  await writeFile(join(root, '.claude/skills/entrevista/SKILL.md'), 'mexeram na cópia\n');
  assert.equal(await cli('plan', '--check'), EXIT.failed);
  assert.match(out.join(''), /alterar +\.claude\/skills\/entrevista\/SKILL\.md \(difere do lockfile\)/);
  assert.equal(git.calls.length, calls, 'o --check não chama o git');
});

test('plan --check falha quando a configuração gera algo que não está no lockfile', async (t) => {
  const { root, cli, out } = await setup(t);
  assert.equal(await cli('apply'), EXIT.ok);
  await writeTree(root, { 'factory/factory.yaml': `${PROJECT_CONFIG}stations:\n  refinar:\n    with: { perguntas: 7 }\n` });
  assert.equal(await cli('plan', '--check'), EXIT.failed);
  assert.match(out.join(''), /factory-refinar\/SKILL\.md/);
  await rm(join(root, 'factory/factory.lock.json'));
  assert.equal(await cli('plan', '--check'), EXIT.failed);
});

test('nenhum arquivo gerado tem valor de segredo', async (t) => {
  const { root, cli } = await setup(t);
  assert.equal(await cli('apply'), EXIT.ok);
  for (const f of await listFiles(root)) {
    if (f === 'factory/factory.lock.json') continue;
    const tokens = (await readFile(join(root, f), 'utf8')).split(/[\s"'`,;()<>{}[\]|]+/);
    assert.deepEqual(tokens.filter(looksLikeSecret), [], f);
  }
  assert.match(await readFile(join(root, '.mcp.json'), 'utf8'), /"\$\{TRACKER_MCP_KEY\}"/);
});

test('códigos de saída: validação, schemaVersion desconhecida, uso e dependência externa', async (t) => {
  const bad = await setup(t, `${PROJECT_CONFIG}stations:\n  revisao-ux: {}\n`);
  assert.equal(await bad.cli('validate'), EXIT.failed);
  assert.match(bad.err.join(''), /stations\.revisao-ux: a estação não existe no preset/);
  assert.equal(await bad.cli('validate', '--json'), EXIT.failed);
  const json = JSON.parse(bad.out.join(''));
  assert.equal(json.formatVersion, 1);
  assert.equal(json.ok, false);
  assert.equal(json.errors[0].code, 'estacao-desconhecida');

  const schema = await setup(t, PROJECT_CONFIG.replace('schemaVersion: 2', 'schemaVersion: 99'));
  assert.equal(await schema.cli('plan'), EXIT.schema);

  const ok = await setup(t);
  assert.equal(await ok.cli('nada'), EXIT.usage);
  assert.equal(await ok.cli('validate', '--check'), EXIT.usage);
  assert.equal(await ok.cli('validate', 'extra'), EXIT.usage);
  assert.equal(await ok.cli('--opcao'), EXIT.usage);
  assert.equal(await ok.cli('--help'), EXIT.ok);
  assert.match(ok.out.join(''), /Uso: workcell/);
  ok.out.length = 0;
  assert.equal(await run(['--version'], ok.deps), EXIT.ok);
  assert.equal(ok.out.join(''), `${VERSION}\n`);

  ok.deps.git = async () => {
    throw new Error('sem rede');
  };
  assert.equal(await ok.cli('apply'), EXIT.external);
  assert.match(ok.err.join(''), /sem rede/);
  assert.equal(await ok.cli('plan', '--json'), EXIT.external);
  assert.equal(JSON.parse(ok.out.join('')).errors[0].code, 'dependencia-externa');
});

test('plan --json lista as mudanças sem a diferença; projeto sem fábrica', async (t) => {
  const { cli, out } = await setup(t);
  assert.equal(await cli('plan', '--json'), EXIT.ok);
  const json = JSON.parse(out.join(''));
  assert.equal(json.ok, true);
  assert.deepEqual(Object.keys(json.changes[0]).sort(), ['kind', 'path']);
  const empty = await tempDir(t);
  const deps: CommandDeps = { out: () => {}, err: (s) => out.push(s), git: fakeGit().git, cacheDir: empty, motorVersion: '0.1.0' };
  out.length = 0;
  assert.equal(await run(['validate', '--dir', empty], deps), EXIT.failed);
  assert.match(out.join(''), /the project has no factory/);
});

test('avisos não reprovam e aparecem na saída', async (t) => {
  const root = await tempDir(t);
  const files = projectFixture();
  files['factory/preset/stations/tickets.md'] = files['factory/preset/stations/tickets.md']!.replace(
    'inspection:',
    'deprecated: { since: 1.2.0, removedIn: 2.0.0, reason: "Sai." }\ninspection:',
  );
  await writeTree(root, files);
  const out: string[] = [];
  const deps: CommandDeps = { out: (s) => out.push(s), err: (s) => out.push(s), git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' };
  assert.equal(await run(['validate', '--dir', root], deps), EXIT.ok);
  assert.match(out.join(''), /aviso: .*tickets está depreciada/);
});

test('validate avisa, sem reprovar, que os hooks gerados só rodam no Windows', async (t) => {
  const { deps, root, out, err } = await setup(t);
  assert.equal(await run(['validate', '--dir', root], { ...deps, platform: 'linux' }), EXIT.ok);
  assert.match(out.join('') + err.join(''), /^aviso: \.claude\/settings\.json: os hooks e a linha de status gerados chamam o powershell\.exe \(Windows PowerShell\), que só existe no Windows/m);
  out.length = 0;
  assert.equal(await run(['validate', '--dir', root, '--json'], { ...deps, platform: 'win32' }), EXIT.ok);
  assert.deepEqual(JSON.parse(out.join('')).warnings, []);
});

test('linha de status da fábrica antiga é trocada pela nova; a do projeto fica', async (t) => {
  const { root, cli } = await setup(t);
  assert.equal(await cli('apply'), EXIT.ok);
  const settingsPath = join(root, '.claude/settings.json');
  const lockPath = join(root, 'factory/factory.lock.json');
  // Como um projeto instalado por uma versão anterior do motor: o comando relativo, que é da fábrica.
  const old = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File .claude/factory/statusline.ps1';
  const settings = JSON.parse(await readFile(settingsPath, 'utf8'));
  settings.statusLine = { type: 'command', command: old };
  await writeFile(settingsPath, JSON.stringify(settings));
  assert.equal(await cli('apply'), EXIT.ok);
  assert.match(JSON.parse(await readFile(settingsPath, 'utf8')).statusLine.command, /git rev-parse --show-toplevel/);
  assert.ok(JSON.parse(await readFile(lockPath, 'utf8')).managed['.claude/settings.json'].includes('statusLine'));

  // A linha de status de quem configura nunca é trocada, e deixa de ser da fábrica no lockfile.
  const mine = JSON.parse(await readFile(settingsPath, 'utf8'));
  mine.statusLine = { type: 'command', command: 'minha-linha.sh' };
  await writeFile(settingsPath, JSON.stringify(mine));
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  lock.managed['.claude/settings.json'] = lock.managed['.claude/settings.json'].filter((k: string) => k !== 'statusLine');
  await writeFile(lockPath, JSON.stringify(lock));
  assert.equal(await cli('apply'), EXIT.ok);
  assert.equal(JSON.parse(await readFile(settingsPath, 'utf8')).statusLine.command, 'minha-linha.sh');
});
