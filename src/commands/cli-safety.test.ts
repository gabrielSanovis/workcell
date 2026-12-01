import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { LOCK_FILE } from '../generate/types.js';
import { fakeGit, loadModel, PROJECT_CONFIG_V2, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { benchEnv } from './bench.js';
import type { CommandDeps } from './context.js';
import { installerScript } from './installer.js';

/** O que a CLI não pode fazer: apagar fora do projeto, executar valor no instalador, levar a chave à bancada. */

async function setup(t: Parameters<typeof tempDir>[0], git = fakeGit().git) {
  const root = await tempDir(t);
  await writeTree(root, projectFixture(PROJECT_CONFIG_V2));
  const io = { out: '', err: '' };
  const deps: CommandDeps = { out: (s) => (io.out += s), err: (s) => (io.err += s), git, cacheDir: await tempDir(t), motorVersion: '0.1.0' };
  return { root, io, deps };
}

test('lockfile adulterado com ../ não faz o apply apagar o arquivo fora do projeto', async (t) => {
  const { root, io, deps } = await setup(t);
  assert.equal(await run(['apply', '--dir', root], deps), EXIT.ok, io.err);
  const victim = join(root, '..', `vitima-${Date.now()}.txt`);
  await writeFile(victim, 'não apague');
  t.after(() => import('node:fs/promises').then((fs) => fs.rm(victim, { force: true })));
  const lock = JSON.parse(await readFile(join(root, LOCK_FILE), 'utf8')) as { generated: Record<string, string> };
  lock.generated[`../${victim.split(/[\\/]/).pop()}`] = 'x';
  await writeFile(join(root, LOCK_FILE), JSON.stringify(lock));
  assert.equal(await run(['apply', '--dir', root], deps), EXIT.failed);
  assert.match(io.err, /lockfile-invalido|caminhos fora das pastas da fábrica/);
  assert.equal(await readFile(victim, 'utf8'), 'não apague');
});

test('instalador: a mensagem final é here-string literal, com a pasta por Replace', async (t) => {
  const { root } = await setup(t);
  const text = installerScript(await loadModel(root), 'https://github.com/acme/projeto');
  assert.match(text, /Write-Host \(@'\r?\nPara usar a fábrica:/);
  assert.match(text, /'@\)\.Replace\('\{PASTA\}', \$Folder\)/);
  assert.doesNotMatch(text, /Write-Host @"/);
});

test('bancada: o claude -p roda sem a chave do destino e sem outras chaves, mas com as do modelo', async (t) => {
  const { root } = await setup(t);
  const env = benchEnv(await loadModel(root), { PATH: '/bin', TRACKER_MCP_KEY: 'x', GITHUB_TOKEN: 'y', NPM_TOKEN: 'z', ANTHROPIC_API_KEY: 'k', AWS_SECRET_ACCESS_KEY: 'a', HOME: '/home/a' });
  assert.deepEqual(Object.keys(env).sort(), ['ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'HOME', 'PATH']);
});

test('update sem rede ou sem acesso ao repositório sai com 3 (dependência externa), não com "diga a versão"', async (t) => {
  const git = async (args: string[]) => {
    if (args[0] === 'ls-remote') throw new Error('Could not resolve host');
    return fakeGit().git(args);
  };
  const { root, io, deps } = await setup(t, git);
  assert.equal(await run(['update', 'exemplo', '--dir', root], deps), EXIT.external, io.err);
  assert.match(io.err, /Could not resolve host/);
});
