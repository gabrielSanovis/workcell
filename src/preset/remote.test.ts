import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runApply, runPlan } from '../commands/run.js';
import { fakeGit, miniPreset, PROJECT_CONFIG, tempDir, writeTree } from '../testing/fixtures.js';
import { hashDir } from '../util/hash.js';
import { remoteFetcher, type Runner } from './remote.js';
import { ExternalError, resolvePreset } from './resolve.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

const GIT_USES = 'git+https://github.com/acme/preset-fork#v1.2.0';
const FEED_USES = '@acme/preset-exemplo@1.2.0';

/** git falso: o clone do preset copia o preset pequeno; o do pacote de skills, o pacote. */
function gitFor(presetUrl: string) {
  const pack = fakeGit();
  const calls: string[][] = [];
  const git = async (args: string[], cwd?: string) => {
    calls.push(args);
    if (args[0] === 'clone' && args.includes(presetUrl)) {
      await writeTree(args.at(-1)!, { ...miniPreset(), '.git/HEAD': 'ref\n' });
      return '';
    }
    return pack.git(args, cwd);
  };
  return { git, calls };
}

/** npm e tar falsos: o npm pack deixa um .tgz e o tar o abre em package/. */
function npmFor(presetFiles = miniPreset()) {
  const calls: { cmd: string; args: string[]; cwd?: string }[] = [];
  const run: Runner = async (cmd, args, cwd) => {
    calls.push({ cmd, args, cwd });
    if (cmd === 'npm') {
      await writeTree(args[args.indexOf('--pack-destination') + 1]!, { 'acme-preset-exemplo-1.2.0.tgz': 'tgz' });
      return '';
    }
    if (cmd === 'tar') {
      await writeTree(join(args[args.indexOf('-C') + 1]!, 'package'), presetFiles);
      return '';
    }
    throw new Error(`${cmd} não esperado`);
  };
  return { run, calls };
}

test('preset em git: clone raso da tag no cache, uma vez por versão (FR-002b)', async (t) => {
  const root = await tempDir(t);
  const cacheDir = join(await tempDir(t), 'packs');
  const { git, calls } = gitFor('https://github.com/acme/preset-fork');
  const remote = remoteFetcher({ git, run: npmFor().run, cacheDir, projectRoot: root });
  const first = await resolvePreset(GIT_USES, root, remote);
  assert.deepEqual(calls[0]!.slice(0, 6), ['clone', '--quiet', '--depth', '1', '--branch', 'v1.2.0']);
  assert.ok(first.dir.startsWith(join(cacheDir, '..', 'presets', 'git')), first.dir);
  assert.equal(first.resolved, GIT_USES);
  assert.equal(first.sha256, await hashDir(first.dir), 'a pasta .git não conta no hash');
  await resolvePreset(GIT_USES, root, remote);
  assert.equal(calls.length, 1, 'a segunda vez usa o cache');
});

test('preset do feed: npm pack na raiz do projeto (o .npmrc dele) e o pacote aberto no cache', async (t) => {
  const root = await tempDir(t);
  const cacheDir = join(await tempDir(t), 'packs');
  const npm = npmFor();
  const remote = remoteFetcher({ git: fakeGit().git, run: npm.run, cacheDir, projectRoot: root });
  const r = await resolvePreset(FEED_USES, root, remote);
  assert.equal(npm.calls[0]!.cmd, 'npm');
  assert.deepEqual(npm.calls[0]!.args.slice(0, 2), ['pack', '@acme/preset-exemplo@1.2.0']);
  assert.equal(npm.calls[0]!.cwd, root);
  assert.equal(npm.calls[1]!.cmd, 'tar');
  assert.equal(r.dir, join(cacheDir, '..', 'presets', 'feed', '_acme_preset-exemplo', '1.2.0', 'package'));
  assert.match(await readFile(join(r.dir, 'preset.yaml'), 'utf8'), /name: preset-exemplo/);
  await resolvePreset(FEED_USES, root, remote);
  assert.equal(npm.calls.length, 2, 'a segunda vez usa o cache');
});

test('falha do feed ou do git é dependência externa, com o que conferir', async (t) => {
  const root = await tempDir(t);
  const cacheDir = join(await tempDir(t), 'packs');
  const fail: Runner = async () => {
    throw new Error('401 Unauthorized');
  };
  const failGit = async () => {
    throw new Error('repository not found');
  };
  const remote = remoteFetcher({ git: failGit, run: fail, cacheDir, projectRoot: root });
  await assert.rejects(resolvePreset(FEED_USES, root, remote), (e: Error) => e instanceof ExternalError && /confira o \.npmrc do projeto/.test(e.message) && /401/.test(e.message));
  await assert.rejects(resolvePreset(GIT_USES, root, remote), (e: Error) => e instanceof ExternalError && /repository not found/.test(e.message));
  const empty = remoteFetcher({ git: failGit, run: npmFor({ 'README.md': 'x' }).run, cacheDir: join(await tempDir(t), 'packs'), projectRoot: root });
  await assert.rejects(resolvePreset(FEED_USES, root, empty), /não tem preset\.yaml/);
});

test('apply com preset em git: lockfile com a origem, a versão e o sha256 do conteúdo', async (t) => {
  const root = await tempDir(t);
  await writeTree(root, { 'factory/factory.yaml': PROJECT_CONFIG.replace('./factory/preset', GIT_USES) });
  const cacheDir = join(await tempDir(t), 'packs');
  const { git } = gitFor('https://github.com/acme/preset-fork');
  const deps = { out: () => {}, err: () => {}, git, cacheDir, motorVersion: '0.1.0', run: npmFor().run };
  const { diag } = await runApply({ dir: root, json: false, check: false }, deps);
  assert.deepEqual(diag.errors, []);
  const lock = JSON.parse(await readFile(join(root, 'factory/factory.lock.json'), 'utf8'));
  assert.equal(lock.preset.uses, GIT_USES);
  assert.equal(lock.preset.resolved, GIT_USES);
  assert.equal(lock.preset.version, '1.2.0');
  assert.equal(lock.preset.sha256, await hashDir(join(cacheDir, '..', 'presets', 'git', 'https___github.com_acme_preset-fork', 'v1.2.0')));
  const check = await runPlan({ dir: root, json: false, check: true }, deps);
  assert.deepEqual(check.plan?.changes, []);
});
