import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runApply } from '../../commands/run.js';
import { fakeGit, projectFixture, tempDir, writeTree } from '../../testing/fixtures.js';
import { powershellSkip, runHook } from '../../testing/powershell.js';

const skip = powershellSkip();
const SESSION = 'sessao-2';

async function project(t: Parameters<typeof tempDir>[0]) {
  const root = await tempDir(t);
  await writeTree(root, projectFixture());
  await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  return root;
}

async function writeState(root: string, transitioned: boolean) {
  const startedAt = Math.floor(Date.now() / 1000) - 12 * 60;
  await writeTree(root, { [`.claude/factory/state/${SESSION}.json`]: JSON.stringify({ station: 'refinar', machine: 'entrevista', startedAt, costAtStart: 0.5, transitioned }) });
}

const statusline = (root: string, usd: number) =>
  runHook(root, '.claude/factory/statusline.ps1', { session_id: SESSION, workspace: { project_dir: root }, cost: { total_cost_usd: usd } });

test('linha de status grava o custo da sessão e mostra a fábrica', { skip }, async (t) => {
  const root = await project(t);
  const run = statusline(root, 0.42);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, 'fábrica exemplo');
  assert.deepEqual(JSON.parse(await readFile(join(root, '.claude/factory/state', `${SESSION}.cost.json`), 'utf8')), { usd: 0.42 });
});

test('com estação ativa, mostra estação, tempo e consumo desde o início', { skip }, async (t) => {
  const root = await project(t);
  await writeState(root, false);
  assert.equal(statusline(root, 1.75).stdout, 'fábrica exemplo · estação refinar · 12 min · US$ 1.25');
});

test('Stop: com a transição pedida, mostra o consumo e apaga o estado', { skip }, async (t) => {
  const root = await project(t);
  await writeState(root, true);
  await writeTree(root, { [`.claude/factory/state/${SESSION}.cost.json`]: '{"usd":2}' });
  const run = runHook(root, '.claude/factory/hooks/stop.ps1', { session_id: SESSION, hook_event_name: 'Stop', cwd: root });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.json, { systemMessage: 'Estação refinar concluída: 12 min, US$ 1.50 estimados.' });
  await assert.rejects(access(join(root, '.claude/factory/state', `${SESSION}.json`)));
});

test('Stop: estação sem transição continua ativa', { skip }, async (t) => {
  const root = await project(t);
  await writeState(root, false);
  const run = runHook(root, '.claude/factory/hooks/stop.ps1', { session_id: SESSION, hook_event_name: 'Stop', cwd: root });
  assert.equal(run.stdout, '');
  await access(join(root, '.claude/factory/state', `${SESSION}.json`));
});
