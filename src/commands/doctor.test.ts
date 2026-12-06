import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { fakeGit, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { powershellSkip } from '../testing/powershell.js';
import type { CommandDeps } from './context.js';
import { runApply } from './run.js';

const skip = powershellSkip();

async function installed(t: Parameters<typeof tempDir>[0], local: string) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(PROJECT_CONFIG), 'factory/local.yaml': local });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  return root;
}

/** A pasta do board vem do LOCALAPPDATA no Windows e do XDG_DATA_HOME fora dele: as duas apontam para a mesma. */
function deps(env: NodeJS.ProcessEnv) {
  const io = { out: '', err: '' };
  const d: CommandDeps = { out: (s) => (io.out += s), err: (s) => (io.err += s), git: fakeGit().git, cacheDir: '', motorVersion: '0.1.0', env: { ...env, XDG_DATA_HOME: env.LOCALAPPDATA } };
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
  assert.deepEqual(out.errors.map((e) => e.code), ['chave-ausente', 'sem-nome']);
  assert.deepEqual(out.warnings.map((e) => e.code), ['limites-desligados']);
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
  const error = out.errors.find((e) => e.code === 'hook-nao-bloqueia')!;
  assert.equal(error.file, '.claude/factory/hooks/pre-tool-use.ps1');
  assert.match(error.message, /as escritas no tracker passariam sem estação, inspeção nem carimbo/);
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
  assert.deepEqual(codes.map((e) => e.code).filter((c) => c.startsWith('board') || c.startsWith('conversao')), ['board-nao-abre', 'board-pasta', 'conversao-falha']);
  assert.match(codes.find((e) => e.code === 'conversao-falha')!.message, /o render devolveu \{\}/);
});
