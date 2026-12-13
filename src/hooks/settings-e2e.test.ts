import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runApply } from '../commands/run.js';
import { getProvider } from '../provider/registry.js';
import { fakeGit, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';

/**
 * End to end, through the generated `.claude/settings.json`, the way Claude Code runs it on each system
 * (docs/specs/006-multiplataforma/research.md, R4): this is the test that would catch #47 again. Nothing
 * here uses `process.execPath`: `node` comes from the PATH, like Claude Code's.
 */

async function project(t: Parameters<typeof tempDir>[0]) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(PROJECT_CONFIG), 'factory/local.yaml': 'person: Ana\n' });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  return root;
}

test('the settings.json write hook, run through its command and args, refuses a write without a station', async (t) => {
  const root = await project(t);
  const provider = getProvider();
  const probe = provider.toolHookProbe(root, 'mcp__mcp-atlassian__jira_update_issue', 'e2e')!;
  assert.equal(probe.command, 'node', 'the same program on all three systems');
  const r = spawnSync(probe.command, probe.args, { input: probe.input, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  assert.equal(r.error, undefined, 'the node on the PATH opens the hook');
  assert.ok(provider.refused({ status: r.status, stdout: r.stdout }), r.stderr || r.stdout);
  assert.match(r.stdout, /Nenhuma estação da fábrica está ativa/);
});

/** The shells Claude Code runs the status line in: sh outside Windows; Git Bash or PowerShell on it. */
function shells(): [string, string[]][] {
  if (process.platform !== 'win32') return [['sh', ['-c']]];
  const found: [string, string[]][] = [['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command']]];
  if (spawnSync('bash', ['-c', 'exit 0']).status === 0) found.push(['bash', ['-c']]);
  return found;
}

test('the settings.json status line runs in the system shells, from a subfolder of the repository', async (t) => {
  const root = await project(t);
  const git = spawnSync('git', ['init', '--quiet'], { cwd: root });
  if (git.status !== 0) return t.skip('no git in this environment');
  await writeTree(root, { 'sub/folder/x.txt': 'x' });
  const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')) as { statusLine: { command: string } };
  const input = JSON.stringify({ session_id: 'e2e', workspace: { project_dir: root }, cost: { total_cost_usd: 0.25 } });
  for (const [shell, args] of shells()) {
    const r = spawnSync(shell, [...args, settings.statusLine.command], { cwd: join(root, 'sub/folder'), input, encoding: 'utf8' });
    assert.equal(r.status, 0, `${shell}: ${r.stderr}`);
    assert.equal(r.stdout, 'fábrica exemplo', shell);
  }
});
