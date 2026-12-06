import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { runApply } from '../../commands/run.js';
import { fakeGit, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../../testing/fixtures.js';
import { fakeNode, pathWithoutNode, powershellSkip, runHook } from '../../testing/powershell.js';

const skip = powershellSkip();
const HOOK = '.claude/factory/hooks/session-start.ps1';
const KEY = { TRACKER_MCP_KEY: 'valor-de-teste' };
const NO_KEY = { TRACKER_MCP_KEY: '' };

type Start = { systemMessage: string; hookSpecificOutput: { hookEventName: string; additionalContext: string } };
type Doctor = { factory: string; checks: { level: string; code: string; where: string; message: string }[]; notes: string[] };

/** git de verdade num repositório local; o "remoto" é uma pasta, sem rede. */
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=Teste', '-c', 'user.email=teste@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * Remoto, um clone de quem configura (work) e um clone de outro computador (clone), os dois na main.
 * Com `behind`, a main recebe uma mudança na configuração depois do clone.
 */
async function computers(t: Parameters<typeof tempDir>[0], { local = 'person: "Ana Souza"\n', behind = false } = {}) {
  const base = await tempDir(t);
  const remote = join(base, 'remote.git');
  const work = join(base, 'work');
  const clone = join(base, 'clone');
  git(base, 'init', '--quiet', '--bare', '-b', 'main', remote);
  await writeTree(work, { ...projectFixture(PROJECT_CONFIG), 'README.md': 'projeto\n' });
  const { diag } = await runApply({ dir: work, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  git(work, 'init', '--quiet', '-b', 'main');
  git(work, 'add', '-A');
  git(work, 'commit', '--quiet', '-m', 'fábrica');
  git(work, 'remote', 'add', 'origin', remote);
  git(work, 'push', '--quiet', 'origin', 'main');
  git(base, 'clone', '--quiet', remote, clone);
  await writeTree(clone, { 'factory/local.yaml': local });
  if (behind) {
    await writeFile(join(work, 'factory/factory.yaml'), `${PROJECT_CONFIG}# mudança na main\n`);
    git(work, 'commit', '--quiet', '-am', 'muda a configuração');
    git(work, 'push', '--quiet', 'origin', 'main');
  }
  return { base, remote, work, clone };
}

const start = (root: string, env: Record<string, string> = KEY) =>
  runHook(root, HOOK, { session_id: 's1', hook_event_name: 'SessionStart', cwd: root, source: 'startup' }, env);
const doctor = (root: string, env: Record<string, string> = KEY) => start(root, { ...env, FACTORY_DOCTOR: '1' }).json as Doctor;
const codes = (root: string, env: Record<string, string> = KEY) => doctor(root, env).checks.map((c) => c.code);

test('computador atualizado: uma linha de confirmação, nada mais', { skip }, async (t) => {
  const { clone } = await computers(t);
  const run = start(clone);
  assert.equal(run.status, 0, run.stderr);
  const out = run.json as Start;
  assert.equal(out.systemMessage, 'Fábrica exemplo (preset preset-exemplo@1.2.0): pronta.');
  assert.equal(out.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.deepEqual(doctor(clone), { factory: 'exemplo', checks: [], notes: [] });
});

test('clone atrás da main nos arquivos da fábrica: avisa como atualizar e não mexe', { skip }, async (t) => {
  const { clone } = await computers(t, { behind: true });
  const head = git(clone, 'rev-parse', 'HEAD');
  const out = start(clone).json as Start;
  assert.match(out.systemMessage, /1 aviso\(s\)/);
  assert.match(out.systemMessage, /A fábrica deste clone está 1 commit\(s\) atrás da main\. Atualize da main/);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), head);
});

test('mudança na main fora dos arquivos da fábrica não conta', { skip }, async (t) => {
  const { work, clone } = await computers(t);
  await writeFile(join(work, 'README.md'), 'outro texto\n');
  git(work, 'commit', '--quiet', '-am', 'só o README');
  git(work, 'push', '--quiet', 'origin', 'main');
  assert.deepEqual(codes(clone), []);
});

test('role reader e árvore limpa: baixa da main (só pull --ff-only) e pede para reabrir', { skip }, async (t) => {
  const { clone, remote } = await computers(t, { local: 'person: Ana\nrole: reader\n', behind: true });
  // O doctor só confere: não atualiza.
  assert.deepEqual(codes(clone), ['factory-outdated']);
  const out = start(clone).json as Start;
  assert.match(out.systemMessage, /pronta|atualizada/);
  assert.match(out.systemMessage, /fábrica atualizada da main \(1 commit\(s\)\); reabra a sessão/);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), git(remote, 'rev-parse', 'main'));
  assert.match(await readFile(join(clone, 'factory/factory.yaml'), 'utf8'), /# mudança na main/);
});

test('role reader com mudança local: avisa e não mistura nem descarta', { skip }, async (t) => {
  const { clone } = await computers(t, { local: 'person: Ana\nrole: reader\n', behind: true });
  await writeFile(join(clone, 'README.md'), 'mudança minha\n');
  const head = git(clone, 'rev-parse', 'HEAD');
  const out = start(clone).json as Start;
  assert.match(out.systemMessage, /tem mudanças locais \(ou não está na main\)\. Nada foi atualizado/);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), head);
  assert.equal(await readFile(join(clone, 'README.md'), 'utf8'), 'mudança minha\n');
});

test('sem rede ou sem acesso ao remoto: avisa e a sessão segue', { skip }, async (t) => {
  const { clone, base } = await computers(t);
  git(clone, 'remote', 'set-url', 'origin', join(base, 'nao-existe.git'));
  const run = start(clone);
  assert.equal(run.status, 0);
  assert.match((run.json as Start).systemMessage, /Não deu para conferir se a fábrica está igual à main/);
  assert.equal(doctor(clone).checks[0]!.level, 'warn');
});

test('sem a variável da chave do APIM: aviso só com o nome, nunca o valor', { skip }, async (t) => {
  const { clone } = await computers(t);
  const out = start(clone, NO_KEY).json as Start;
  assert.match(out.systemMessage, /A variável TRACKER_MCP_KEY não está definida/);
  assert.doesNotMatch(start(clone).stdout, /valor-de-teste/);
});

test('gerado editado à mão difere do lockfile; fim de linha CRLF não conta', { skip }, async (t) => {
  const { clone } = await computers(t);
  const skill = join(clone, '.claude/skills/factory-refinar/SKILL.md');
  const hook = join(clone, HOOK);
  await writeFile(hook, (await readFile(hook, 'utf8')).replace(/\n/g, '\r\n'));
  assert.deepEqual(codes(clone), [], 'CRLF e BOM do .ps1 batem com o lockfile');
  await writeFile(skill, `${await readFile(skill, 'utf8')}\nMinha regra.\n`);
  const check = doctor(clone).checks[0]!;
  assert.equal(check.code, 'generated-mismatch');
  assert.match(check.message, /\.claude\/skills\/factory-refinar\/SKILL\.md/);
});

test('sem nome em local.yaml e limites desligados: avisa e pede o nome ao Claude', { skip }, async (t) => {
  const { clone } = await computers(t, { local: 'limits:\n  enforce: false\n' });
  assert.deepEqual(codes(clone), ['missing-name', 'limits-disabled']);
  const out = start(clone).json as Start;
  assert.match(out.hookSpecificOutput.additionalContext, /Pergunte o nome da pessoa e grave em factory\/local\.yaml/);
  assert.match(out.systemMessage, /O consumo continua medido/);
});

test('estação depreciada no manifest: avisa com a substituta', { skip }, async (t) => {
  const { clone } = await computers(t);
  const path = join(clone, '.claude/factory/manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  manifest.deprecated = [{ station: 'refinar', since: '1.1.0', removedIn: '2.0.0', replacedBy: 'refinar-v2', reason: 'Troca de máquina.' }];
  await writeFile(path, JSON.stringify(manifest));
  const check = doctor(clone).checks.find((c) => c.code === 'deprecated-station')!;
  assert.equal(check.message, 'A estação refinar está depreciada desde 1.1.0 e sai em 2.0.0; use refinar-v2. Troca de máquina.');
});

test('projeto sem fábrica: o hook não faz nada', { skip }, async (t) => {
  const { clone } = await computers(t);
  const root = await tempDir(t);
  await writeTree(root, { [HOOK]: await readFile(join(clone, HOOK), 'utf8') });
  assert.equal(start(root).stdout, '');
});

test('linha de status que não é a da fábrica: o limite de US$ não vale, e o início de sessão avisa', { skip }, async (t) => {
  const { clone } = await computers(t);
  // O hook lê os limites do manifest gerado; aqui o limite de US$ é ligado direto nele.
  const path = join(clone, '.claude/factory/manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  manifest.limits = { usdPerRun: 5, stations: {} };
  manifest.enforce = { default: true };
  await writeFile(path, JSON.stringify(manifest));
  const settings = JSON.parse(await readFile(join(clone, '.claude/settings.json'), 'utf8'));
  assert.match(settings.statusLine.command, /\.claude\/factory\/statusline\.ps1/);
  assert.ok(!codes(clone).includes('cost-not-measured'), 'com a linha da fábrica, nada a avisar');
  settings.statusLine = { type: 'command', command: 'minha-linha.sh' };
  await writeFile(join(clone, '.claude/settings.json'), JSON.stringify(settings));
  const check = doctor(clone).checks.find((c) => c.code === 'cost-not-measured')!;
  assert.equal(check.where, '.claude/settings.json');
  assert.match(check.message, /o limite de US\$ não vale \(o de tempo continua\)/);
});

test('outro servidor MCP para o mesmo tracker: o início de sessão avisa', { skip }, async (t) => {
  const { clone } = await computers(t);
  const mcp = JSON.parse(await readFile(join(clone, '.mcp.json'), 'utf8'));
  mcp.mcpServers['jira-pessoal'] = { type: 'http', url: 'https://example.invalid/mcp' };
  await writeFile(join(clone, '.mcp.json'), JSON.stringify(mcp));
  const check = doctor(clone).checks.find((c) => c.code === 'other-tracker-server')!;
  assert.equal(check.where, '.mcp.json');
  assert.match(check.message, /O servidor MCP jira-pessoal, em \.mcp\.json, aponta para o mesmo tracker que mcp-atlassian/);
});

/** Projeto com a fábrica aplicada, fora do git (a conferência da main não roda), e uma pasta de dados própria. */
async function plain(t: Parameters<typeof tempDir>[0], config = PROJECT_CONFIG) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(config), 'factory/local.yaml': 'person: Ana\n' });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  return { root, data: await tempDir(t) };
}

test('Node: ausente ou mais antigo que o 24 avisa, com o que fazer', { skip }, async (t) => {
  const { root, data } = await plain(t);
  const env = { ...KEY, LOCALAPPDATA: data };
  assert.ok(!codes(root, env).some((c) => c.startsWith('node-')));
  const system = pathWithoutNode();
  const missing = doctor(root, { ...env, PATH: system, Path: system }).checks.find((c) => c.code === 'node-missing')!;
  assert.deepEqual([missing.level, missing.where], ['warn', 'computador']);
  assert.match(missing.message, /o board da fábrica \(\/factory\) não abre e as estações não gravam nada\. Rode o instalador da fábrica de novo/);
  const fake = await tempDir(t);
  await fakeNode(fake, 'v20.11.1');
  const withFake = `${fake}${delimiter}${system}`;
  const old = doctor(root, { ...env, PATH: withFake, Path: withFake }).checks.find((c) => c.code === 'node-outdated')!;
  assert.match(old.message, /O Node deste computador é o v20\.11\.1; a fábrica precisa do 24 ou mais novo/);
});

test('board gravado por versão mais nova e destino sem servidor MCP: avisos', { skip }, async (t) => {
  const { root, data } = await plain(t, PROJECT_CONFIG.replace('mcpServer: mcp-atlassian', 'mcpServer: mcp-inexistente').replace('  mcpUrl: https://example.invalid/mcp\n', ''));
  await writeTree(data, { 'workcell/boards/exemplo/board.json': '{"format":99,"factory":"exemplo","createdAt":"x"}' });
  const checks = doctor(root, { ...KEY, LOCALAPPDATA: data }).checks;
  const board = checks.find((c) => c.code === 'board-outdated')!;
  assert.deepEqual([board.level, board.where], ['warn', 'board local']);
  assert.match(board.message, /formato 99, gravado por um workcell mais novo que o desta branch .*; aqui ele abre só para leitura/);
  const server = checks.find((c) => c.code === 'target-without-server')!;
  assert.match(server.message, /O destino jira usa o servidor MCP mcp-inexistente, que não está configurado/);
  const { root: ok, data: okData } = await plain(t);
  // O board convertido para o formato 2 por uma branch já migrada: a fábrica na 1, com o mesmo motor, lê e grava nele.
  await writeTree(okData, { 'workcell/boards/exemplo/board.json': '{"format":2,"factory":"exemplo","createdAt":"x"}' });
  const okCodes = codes(ok, { ...KEY, LOCALAPPDATA: okData });
  assert.ok(!okCodes.includes('target-without-server'));
  assert.ok(!okCodes.includes('board-outdated'));
});
