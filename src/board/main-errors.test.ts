import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { MANIFEST_FILE } from './config.js';
import { boardCommand, type HookCommand } from './hook-commands.js';
import { main, type MainDeps } from './main.js';
import { boardDir } from './store.js';
import { testManifest } from './test-manifest.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

/** Todo erro dos comandos de hook sai como JSON com um código, nunca como stack trace sem saída. */

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'board-main-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function project(t: TestContext) {
  const root = await tempDir(t);
  await mkdir(dirname(join(root, MANIFEST_FILE)), { recursive: true });
  await writeFile(join(root, MANIFEST_FILE), JSON.stringify(testManifest()));
  const data = await tempDir(t);
  return { root, env: { LOCALAPPDATA: data, XDG_DATA_HOME: data } };
}

type Answer = { ok: boolean; error?: string; results?: { ok: boolean; message: string }[] };

/** As the hooks call it: in the same process, without the command line entry. */
const inProcess = async (command: HookCommand, input: string, base: { root: string; env: NodeJS.ProcessEnv }) =>
  (await boardCommand(command, input, base.root, base.env)) as unknown as Answer & { defect?: string };

async function run(command: string, input: string, base: { root: string; env: NodeJS.ProcessEnv }) {
  const output: string[] = [];
  const deps: MainDeps = { serve: async () => {}, stdin: async () => input, out: (s) => output.push(s), root: base.root, env: base.env };
  const code = await main([command], deps);
  assert.equal(output.length, 1, 'uma linha de JSON na saída');
  return { code, json: JSON.parse(output[0]!) as Answer };
}

test('entrada que não é objeto, ou id de item inválido: invalid-input, saída 0', async (t) => {
  const p = await project(t);
  const list = await run('command', '[]', p);
  assert.deepEqual([list.code, list.json.ok], [0, false]);
  assert.match(list.json.error!, /^invalid-input: a entrada não é um objeto JSON/);
  const empty = await run('render', '', p);
  assert.match(empty.json.error!, /^invalid-input: a entrada não é JSON/);
  for (const item of ['', 'a/b']) {
    const reserve = await inProcess('reserve', JSON.stringify({ item, target: 'jira', write: 0, hashes: [] }), p);
    assert.deepEqual([reserve.ok, reserve.defect], [false, undefined], item);
    assert.match(reserve.error!, /^invalid-input: id de item inválido/);
  }
});

test('board gravado por versão mais nova: cada linha do command sai recusada, em JSON', async (t) => {
  const p = await project(t);
  const dir = boardDir('exemplo', p.env);
  await mkdir(join(dir, 'items'), { recursive: true });
  await writeFile(join(dir, 'board.json'), JSON.stringify({ format: 99, factory: 'exemplo', createdAt: 'x' }));
  await writeFile(join(dir, 'items', 'jira-DEMO-1.json'), JSON.stringify({ id: 'jira-DEMO-1', keys: { jira: 'DEMO-1' }, writes: [{ at: 'x', station: 's', stamp: 's', op: 'add_comment', html: {}, targets: { jira: { status: 'to-push', fields: {}, hashes: {} } } }] }));
  const input = JSON.stringify({ person: 'Ana', prompt: 'Retiro o aval de jira-DEMO-1 para jira' });
  const out = await run('command', input, p);
  assert.deepEqual(await inProcess('command', input, p), out.json);
  assert.equal(out.code, 0);
  assert.equal(out.json.ok, true);
  assert.equal(out.json.results!.length, 1);
  assert.equal(out.json.results![0]!.ok, false);
});
