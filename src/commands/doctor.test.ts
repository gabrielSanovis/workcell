import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { fakeGit, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { powershell, powershellSkip } from '../testing/powershell.js';
import type { CommandDeps } from './context.js';
import { runApply } from './run.js';

const skip = powershellSkip();

const SETTINGS = '.claude/settings.json';

/** Troca o programa do hook de escrita no settings.json gerado, como se o projeto o chamasse por outro. */
async function hookCommand(root: string, command: string) {
  const settings = JSON.parse(await readFile(join(root, SETTINGS), 'utf8')) as { hooks: { PreToolUse: { hooks: { command: string }[] }[] } };
  for (const entry of settings.hooks.PreToolUse) for (const h of entry.hooks) h.command = command;
  await writeTree(root, { [SETTINGS]: JSON.stringify(settings, null, 2) });
}

/**
 * A fábrica instalada. Fora do Windows (o pipeline), o settings.json chama o `powershell.exe`, que lá
 * não existe, e o doctor reprova (issue #47); para conferir o resto, o hook passa a chamar o `pwsh`.
 * O teste "fora do Windows" abaixo usa o settings.json como gerado.
 */
async function installed(t: Parameters<typeof tempDir>[0], local: string, asGenerated = false) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(PROJECT_CONFIG), 'factory/local.yaml': local });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  if (!asGenerated && process.platform !== 'win32') await hookCommand(root, powershell()!);
  return root;
}

/**
 * A pasta do board vem do LOCALAPPDATA no Windows e do XDG_DATA_HOME fora dele: as duas apontam para a mesma.
 * O sistema é o Windows, para o aviso de plataforma não entrar nas saídas conferidas; o teste dele passa o de verdade.
 */
function deps(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = 'win32') {
  const io = { out: '', err: '' };
  const d: CommandDeps = { out: (s) => (io.out += s), err: (s) => (io.err += s), git: fakeGit().git, cacheDir: '', motorVersion: '0.1.0', env: { ...env, XDG_DATA_HOME: env.LOCALAPPDATA }, platform };
  return { io, d };
}

// O doctor confere a pasta do board: nos testes, ela fica na pasta temporária, nunca na pasta real do computador.
const DATA = join(tmpdir(), 'factory-doctor-dados');
const withKey = { ...process.env, TRACKER_MCP_KEY: 'valor-de-teste', LOCALAPPDATA: DATA };
const withoutKey = { ...process.env, TRACKER_MCP_KEY: '', LOCALAPPDATA: DATA };

test('doctor: computador em ordem → tudo certo e saída 0', { skip }, async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root], d), EXIT.ok);
  assert.equal(io.out, 'workcell doctor: tudo certo\n');
});

test('doctor: o mesmo diagnóstico do início de sessão, com onde olhar, e --json', { skip }, async (t) => {
  const root = await installed(t, 'limits:\n  enforce: false\n');
  const text = deps(withoutKey);
  assert.equal(await run(['doctor', '--dir', root], text.d), EXIT.failed);
  assert.match(text.io.err, /^variáveis de ambiente: A variável TRACKER_MCP_KEY não está definida/m);
  assert.match(text.io.err, /^factory\/local\.yaml: Falta o seu nome/m);
  assert.match(text.io.err, /^aviso: factory\/local\.yaml: Os limites de tempo e custo estão desligados/m);
  assert.doesNotMatch(text.io.err, /valor-de-teste/);

  const json = deps(withoutKey);
  assert.equal(await run(['doctor', '--dir', root, '--json'], json.d), EXIT.failed);
  const out = JSON.parse(json.io.out) as { formatVersion: number; ok: boolean; errors: { code: string }[]; warnings: { code: string }[] };
  assert.equal(out.formatVersion, 1);
  assert.equal(out.ok, false);
  assert.deepEqual(out.errors.map((e) => e.code), ['key-env-unset', 'missing-name']);
  assert.deepEqual(out.warnings.map((e) => e.code), ['limits-disabled']);
});

test('doctor: projeto sem a fábrica instalada (sem fábrica, a mensagem sai em inglês)', async (t) => {
  const root = await tempDir(t);
  const { io, d } = deps(withKey);
  assert.equal(await run(['doctor', '--dir', root], d), EXIT.failed);
  assert.match(io.err, /\.claude\/factory\/hooks\/session-start\.ps1: the project does not have the factory hooks: run workcell apply/);
});

test('doctor: hook de escrita que não bloqueia neste computador é erro', { skip }, async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await writeTree(root, { '.claude/factory/hooks/pre-tool-use.ps1': 'exit 1\n' });
  const { io, d } = deps(withKey);
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const out = JSON.parse(io.out) as { errors: { code: string; file: string; message: string }[] };
  const error = out.errors.find((e) => e.code === 'hook-not-blocking')!;
  assert.equal(error.file, '.claude/factory/hooks/pre-tool-use.ps1');
  assert.match(error.message, /as escritas no tracker passariam sem estação, inspeção nem carimbo/);
});

test('doctor: deny com saída 1 não protege (no Claude Code, saída 1 é erro que não bloqueia)', { skip }, async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const deny = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny"}}';
  await writeTree(root, { '.claude/factory/hooks/pre-tool-use.ps1': `Write-Output '${deny}'\nexit 1\n` });
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const out = JSON.parse(io.out) as { errors: { code: string; message: string }[] };
  // O script trocado também é `generated-mismatch` no início de sessão; aqui importa o hook.
  assert.match(out.errors.find((e) => e.code === 'hook-not-blocking')!.message, /\(saída 1: /);
});

test('doctor: hook da fábrica cujo matcher não cobre a escrita no tracker é erro', { skip }, async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const settings = JSON.parse(await readFile(join(root, SETTINGS), 'utf8')) as { hooks: { PreToolUse: { matcher: string }[] } };
  for (const entry of settings.hooks.PreToolUse) entry.matcher = 'Skill';
  await writeTree(root, { [SETTINGS]: JSON.stringify(settings) });
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const out = JSON.parse(io.out) as { errors: { code: string; message: string }[] };
  assert.deepEqual(out.errors.map((e) => e.code), ['hook-not-blocking']);
  assert.match(out.errors[0]!.message, /não registra o hook de escrita da fábrica para mcp__/);
});

test('doctor: roda o hook de escrita com o comando do settings.json, não com o PowerShell que achou', { skip }, async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await hookCommand(root, 'programa-que-nao-existe');
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const out = JSON.parse(io.out) as { errors: { code: string; message: string }[] };
  assert.deepEqual(out.errors.map((e) => e.code), ['hook-not-blocking']);
  assert.match(out.errors[0]!.message, /programa-que-nao-existe não rodou/);
});

test('doctor: settings.json sem o hook de escrita da fábrica é erro', { skip }, async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await writeTree(root, { [SETTINGS]: '{}\n' });
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const out = JSON.parse(io.out) as { errors: { code: string; message: string }[] };
  assert.deepEqual(out.errors.map((e) => e.code), ['hook-not-blocking']);
  assert.match(out.errors[0]!.message, /não registra o hook de escrita/);
});

test('doctor: fora do Windows, avisa e reprova enquanto o settings.json chama o powershell.exe', { skip: skip || (process.platform === 'win32' && 'só fora do Windows') }, async (t) => {
  const root = await installed(t, 'person: Ana\n', true);
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) }, process.platform);
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const out = JSON.parse(io.out) as { errors: { code: string; message: string }[]; warnings: { code: string }[] };
  assert.deepEqual(out.errors.map((e) => e.code), ['hook-not-blocking']);
  assert.match(out.errors[0]!.message, /powershell\.exe não rodou/);
  assert.deepEqual(out.warnings.map((w) => w.code), ['hooks-windows-only']);
});

test('doctor: sem PowerShell nenhum fora do Windows, mostra o aviso e o hook que não abre, não só a falta do pwsh', async (t) => {
  const root = await installed(t, 'person: Ana\n', true);
  await hookCommand(root, 'programa-que-nao-existe');
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) }, 'linux');
  assert.equal(await run(['doctor', '--dir', root, '--json'], { ...d, powershell: null }), EXIT.failed);
  const out = JSON.parse(io.out) as { errors: { code: string; message: string }[]; warnings: { code: string }[] };
  assert.deepEqual(out.errors.map((e) => e.code), ['hook-not-blocking']);
  assert.match(out.errors[0]!.message, /programa-que-nao-existe não rodou/);
  assert.deepEqual(out.warnings.map((w) => w.code), ['hooks-windows-only']);
});

test('doctor: o board abre, a pasta aceita gravação e a conversão bate; bundle estragado ou pasta sem gravação são erros', { skip }, async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const data = await tempDir(t);
  const ok = deps({ ...withKey, LOCALAPPDATA: data });
  assert.equal(await run(['doctor', '--dir', root], ok.d), EXIT.ok, ok.io.err);
  await writeTree(data, { blocked: 'um arquivo onde a pasta deveria estar' });
  await writeTree(root, { '.claude/factory/board.mjs': 'process.stdout.write("{}"); process.exit(0);\n' });
  const bad = deps({ ...withKey, LOCALAPPDATA: `${data}/blocked` });
  assert.equal(await run(['doctor', '--dir', root, '--json'], bad.d), EXIT.failed);
  const codes = (JSON.parse(bad.io.out) as { errors: { code: string; message: string }[] }).errors;
  assert.deepEqual(codes.map((e) => e.code).filter((c) => c.startsWith('board') || c.startsWith('conversion')), ['board-not-starting', 'board-folder-not-writable', 'conversion-mismatch']);
  assert.match(codes.find((e) => e.code === 'conversion-mismatch')!.message, /o render devolveu \{\}/);
});
