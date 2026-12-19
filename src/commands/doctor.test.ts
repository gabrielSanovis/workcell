import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { fakeGit, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import type { CommandDeps } from './context.js';
import { runApply } from './run.js';

const SETTINGS = '.claude/settings.json';

type Hook = { command: string; args: string[] };
type Settings = { hooks: Record<string, { matcher?: string; hooks: Hook[] }[]> };

/** Changes, in the generated settings.json, the factory hook of an event, as if the project called it some other way. */
async function replaceHook(root: string, event: string, change: (h: Hook) => void) {
  const settings = JSON.parse(await readFile(join(root, SETTINGS), 'utf8')) as Settings;
  for (const entry of settings.hooks[event]!) for (const h of entry.hooks) change(h);
  await writeTree(root, { [SETTINGS]: JSON.stringify(settings, null, 2) });
}

/** The write hook becomes a factory script that does what the test wants (exit with 1, for example). */
async function writeHookScript(root: string, body: string) {
  await writeTree(root, { '.claude/factory/teste-hook.mjs': body });
  await replaceHook(root, 'PreToolUse', (h) => (h.args = ['${CLAUDE_PROJECT_DIR}/.claude/factory/teste-hook.mjs']));
}

async function installed(t: Parameters<typeof tempDir>[0], local: string) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(PROJECT_CONFIG), 'factory/local.yaml': local });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  return root;
}

/**
 * The board folder comes from LOCALAPPDATA on Windows and from XDG_DATA_HOME elsewhere: both point to
 * the same one. `claude --version` is fake (Principle VII): no `claude`, unless the test gives the
 * output.
 */
function deps(env: NodeJS.ProcessEnv, claudeVersion?: string) {
  const io = { out: '', err: '' };
  const fakeRun: CommandDeps['run'] = async (cmd) => {
    if (cmd === 'claude' && claudeVersion !== undefined) return claudeVersion;
    throw new Error(`${cmd}: not found`);
  };
  const d: CommandDeps = { out: (s) => (io.out += s), err: (s) => (io.err += s), git: fakeGit().git, cacheDir: '', motorVersion: '0.1.0', env: { ...env, XDG_DATA_HOME: env.LOCALAPPDATA }, run: fakeRun };
  return { io, d };
}

// O doctor confere a pasta do board: nos testes, ela fica na pasta temporária, nunca na pasta real do computador.
const DATA = join(tmpdir(), 'factory-doctor-dados');
const withKey = { ...process.env, TRACKER_MCP_KEY: 'valor-de-teste', LOCALAPPDATA: DATA };
const withoutKey = { ...process.env, TRACKER_MCP_KEY: '', LOCALAPPDATA: DATA };

type Json = { errors: { code: string; file: string; message: string }[]; warnings: { code: string; message: string }[] };

test('doctor: computador em ordem → tudo certo e saída 0', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root], d), EXIT.ok, io.err);
  assert.equal(io.out, 'workcell doctor: tudo certo\n');
});

test('doctor: o mesmo diagnóstico do início de sessão, com onde olhar, e --json', async (t) => {
  const root = await installed(t, 'limits:\n  enforce: false\n');
  const text = deps(withoutKey);
  assert.equal(await run(['doctor', '--dir', root], text.d), EXIT.failed);
  assert.match(text.io.err, /^variáveis de ambiente: A variável TRACKER_MCP_KEY não está definida/m);
  assert.match(text.io.err, /^factory\/local\.yaml: Falta o seu nome/m);
  assert.match(text.io.err, /^aviso: factory\/local\.yaml: Os limites de tempo e custo estão desligados/m);
  assert.doesNotMatch(text.io.err, /valor-de-teste/);

  const json = deps(withoutKey);
  assert.equal(await run(['doctor', '--dir', root, '--json'], json.d), EXIT.failed);
  const out = JSON.parse(json.io.out) as { formatVersion: number; ok: boolean } & Json;
  assert.equal(out.formatVersion, 1);
  assert.equal(out.ok, false);
  assert.deepEqual(out.errors.map((e) => e.code), ['key-env-unset', 'missing-name']);
  assert.deepEqual(out.warnings.map((e) => e.code), ['limits-disabled']);
});

test('doctor: projeto sem a fábrica instalada (sem fábrica, a mensagem sai em inglês)', async (t) => {
  const root = await tempDir(t);
  const { io, d } = deps(withKey);
  assert.equal(await run(['doctor', '--dir', root], d), EXIT.failed);
  assert.match(io.err, /\.claude\/factory\/hooks\.mjs: the project does not have the factory hooks: run workcell apply/);
});

test('doctor: hook de escrita que não bloqueia neste computador é erro', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await writeHookScript(root, 'process.exit(1);\n');
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const error = (JSON.parse(io.out) as Json).errors.find((e) => e.code === 'hook-not-blocking')!;
  assert.equal(error.file, '.claude/factory/hooks.mjs');
  assert.match(error.message, /as escritas no tracker passariam sem estação, inspeção nem carimbo/);
});

test('doctor: deny com saída 1 não protege (no Claude Code, saída 1 é erro que não bloqueia)', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const deny = '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny"}}';
  await writeHookScript(root, `process.stdout.write('${deny}'); process.exit(1);\n`);
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  assert.match((JSON.parse(io.out) as Json).errors.find((e) => e.code === 'hook-not-blocking')!.message, /\(saída 1: /);
});

test('doctor: hook da fábrica cujo matcher não cobre a escrita no tracker é erro', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const settings = JSON.parse(await readFile(join(root, SETTINGS), 'utf8')) as Settings;
  for (const entry of settings.hooks.PreToolUse!) entry.matcher = 'Skill';
  await writeTree(root, { [SETTINGS]: JSON.stringify(settings) });
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const out = JSON.parse(io.out) as Json;
  assert.deepEqual(out.errors.map((e) => e.code), ['hook-not-blocking']);
  assert.match(out.errors[0]!.message, /não registra o hook de escrita da fábrica para mcp__/);
});

test('doctor: runs the write hook with the settings.json command', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await replaceHook(root, 'PreToolUse', (h) => (h.command = 'programa-que-nao-existe'));
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const out = JSON.parse(io.out) as Json;
  assert.deepEqual(out.errors.map((e) => e.code), ['hook-not-blocking']);
  assert.match(out.errors[0]!.message, /programa-que-nao-existe não rodou/);
});

test('doctor: without the Node settings.json calls, the hooks do not start and the doctor says how to install it', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await replaceHook(root, 'SessionStart', (h) => (h.command = 'node-que-nao-existe'));
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const out = JSON.parse(io.out) as Json;
  assert.deepEqual(out.errors.map((e) => e.code), ['node-missing']);
  assert.match(out.errors[0]!.message, /os hooks da fábrica não começam neste computador .*Eles rodam com o node-que-nao-existe: instale o Node 24/);
});

test('doctor: a settings.json without the factory hooks is an error', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await writeTree(root, { [SETTINGS]: '{}\n' });
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.failed);
  const out = JSON.parse(io.out) as Json;
  assert.deepEqual(out.errors.map((e) => e.code), ['hook-not-blocking']);
  assert.match(out.errors[0]!.message, /não registra o hook de início de sessão/);
});

test('doctor: a Claude Code too old to refuse a hook that cannot start is a warning; without claude, nothing', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const old = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) }, '2.1.200 (Claude Code)');
  assert.equal(await run(['doctor', '--dir', root, '--json'], old.d), EXIT.ok);
  const warning = (JSON.parse(old.io.out) as Json).warnings.find((w) => w.code === 'provider-fails-open')!;
  assert.match(warning.message, /o Claude Code 2\.1\.200 é mais antigo que o 2\.1\.295/);
  const current = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) }, '2.2.0 (Claude Code)');
  assert.equal(await run(['doctor', '--dir', root, '--json'], current.d), EXIT.ok);
  assert.deepEqual((JSON.parse(current.io.out) as Json).warnings, []);
});

test('doctor: o board abre, a pasta aceita gravação e a conversão bate; bundle estragado ou pasta sem gravação são erros', async (t) => {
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

test('doctor: the engine running is the one in the lockfile → no engine-mismatch', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.ok, io.err);
  assert.deepEqual((JSON.parse(io.out) as Json).warnings.filter((w) => w.code === 'engine-mismatch'), []);
});

test('doctor: another engine than the lockfile (a working tree, say) → engine-mismatch warning, exit 0', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  d.motorVersion = '0.2.0-dev';
  assert.equal(await run(['doctor', '--dir', root, '--json'], d), EXIT.ok, io.err);
  const out = JSON.parse(io.out) as { warnings: { code: string; file: string; field: string; message: string }[] };
  const w = out.warnings.find((x) => x.code === 'engine-mismatch')!;
  assert.equal(w.file, 'factory/factory.lock.json');
  assert.equal(w.field, 'motor');
  assert.match(w.message, /0\.2\.0-dev/);
  assert.match(w.message, /0\.1\.0/);
  assert.match(w.message, /npx workcell/);
  assert.match(w.message, /workcell apply/, 'the lockfile may be the side that is behind: both ways are named');

  const text = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  text.d.motorVersion = '0.2.0-dev';
  assert.equal(await run(['doctor', '--dir', root], text.d), EXIT.ok);
  assert.match(text.io.out + text.io.err, /^aviso: factory\/factory\.lock\.json: motor: o motor que está rodando \(0\.2\.0-dev\)/m);
  assert.match(text.io.out + text.io.err, /commite a versão e os arquivos juntos/);
});

test('doctor: a project without a lockfile has nothing to compare → no engine-mismatch', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await rm(join(root, 'factory/factory.lock.json'));
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  d.motorVersion = '0.2.0-dev';
  await run(['doctor', '--dir', root, '--json'], d);
  assert.deepEqual((JSON.parse(io.out) as Json).warnings.filter((w) => w.code === 'engine-mismatch'), []);
});

/** The project's package.json, pinning workcell in devDependencies. */
async function pin(root: string, version: string) {
  await writeTree(root, { 'package.json': JSON.stringify({ name: 'project', devDependencies: { workcell: version } }) });
}

/** A folder that looks like a workcell package: package.json with `version`, and `src/` for a working tree. */
async function enginePackage(dir: string, version: string, workingTree: boolean) {
  await writeTree(dir, { 'package.json': JSON.stringify({ name: 'workcell', version }), ...(workingTree ? { 'src/cli.ts': '' } : {}) });
  return dir;
}

async function engineWarnings(root: string, t: Parameters<typeof tempDir>[0], engineRoot: string, motorVersion = '0.1.0', dir = root) {
  const { io, d } = deps({ ...withKey, LOCALAPPDATA: await tempDir(t) });
  d.engineRoot = engineRoot;
  d.motorVersion = motorVersion;
  assert.equal(await run(['doctor', '--dir', dir, '--json'], d), EXIT.ok, io.err);
  return (JSON.parse(io.out) as Json).warnings.filter((w) => w.code === 'engine-mismatch');
}

test('doctor: a working tree with the same version as the lockfile → engine-mismatch all the same', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const clone = await enginePackage(await tempDir(t), '0.1.0', true);
  const [w, ...rest] = await engineWarnings(root, t, clone);
  assert.deepEqual(rest, []);
  assert.match(w!.message, /working tree/);
  assert.match(w!.message, /npm ci/);
});

test('doctor: the project installs workcell and another engine runs (global, npx without npm ci) → engine-mismatch', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await enginePackage(join(root, 'node_modules/workcell'), '0.1.0', false);
  const global = await enginePackage(await tempDir(t), '0.1.0', false);
  const [w, ...rest] = await engineWarnings(root, t, global);
  assert.deepEqual(rest, []);
  assert.match(w!.message, /node_modules\/workcell/);
  assert.match(w!.message, /npx workcell/);
});

test('doctor: the installed engine is newer than the lockfile (a bot bumped it) → suggests workcell apply', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await pin(root, '0.2.0');
  const pkg = await enginePackage(join(root, 'node_modules/workcell'), '0.2.0', false);
  const [w, ...rest] = await engineWarnings(root, t, pkg, '0.2.0');
  assert.deepEqual(rest, []);
  assert.match(w!.message, /instalado \(0\.2\.0\).*\(0\.1\.0\)/);
  assert.match(w!.message, /workcell apply/);
  assert.doesNotMatch(w!.message, /working tree/);
});

test('doctor: the installed engine, same version as the lockfile → no engine-mismatch', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const pkg = await enginePackage(join(root, 'node_modules/workcell'), '0.1.0', false);
  assert.deepEqual(await engineWarnings(root, t, pkg), []);
});

test('doctor: the lockfile is ahead of the installed engine (git pull without npm ci) → npm ci, never workcell apply', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  await pin(root, '0.2.0');
  const lockPath = join(root, 'factory/factory.lock.json');
  await writeTree(root, { 'factory/factory.lock.json': JSON.stringify({ ...JSON.parse(await readFile(lockPath, 'utf8')), motor: '0.2.0' }) });
  const pkg = await enginePackage(join(root, 'node_modules/workcell'), '0.1.0', false);
  const [w, ...rest] = await engineWarnings(root, t, pkg);
  assert.deepEqual(rest, []);
  assert.match(w!.message, /instalado \(0\.1\.0\).*package\.json \(0\.2\.0\)/);
  assert.match(w!.message, /npm ci/);
  assert.match(w!.message, /não rode workcell apply/);
});

test('doctor: the installed engine without a pin in package.json, another version than the lockfile → both ways', async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const pkg = await enginePackage(join(root, 'node_modules/workcell'), '0.2.0', false);
  const [w, ...rest] = await engineWarnings(root, t, pkg, '0.2.0');
  assert.deepEqual(rest, []);
  assert.match(w!.message, /npm ci/);
  assert.match(w!.message, /workcell apply/);
});

test('doctor: the installed engine with --dir in another case (Windows) → still the installed one', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await installed(t, 'person: Ana\n');
  const pkg = await enginePackage(join(root, 'node_modules/workcell'), '0.1.0', false);
  const other = root.slice(0, 1) === root.slice(0, 1).toUpperCase() ? root.slice(0, 1).toLowerCase() + root.slice(1) : root.slice(0, 1).toUpperCase() + root.slice(1);
  assert.deepEqual(await engineWarnings(root, t, pkg, '0.1.0', other), []);
  assert.deepEqual(await engineWarnings(root, t, pkg.toUpperCase(), '0.1.0', other.toLowerCase()), []);
});
