import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { runApply } from '../commands/run.js';
import { getProvider } from '../provider/registry.js';
import { fakeGit, PROJECT_CONFIG, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';

/**
 * De ponta a ponta, pelo `.claude/settings.json` gerado, como o Claude Code faz em cada sistema
 * (docs/specs/006-multiplataforma/research.md, R4): é o teste que pegaria o #47 de novo. Nada aqui
 * usa o `process.execPath`: o `node` vem do PATH, como o do Claude Code.
 */

async function project(t: Parameters<typeof tempDir>[0]) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(PROJECT_CONFIG), 'factory/local.yaml': 'person: Ana\n' });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  return root;
}

test('o hook de escrita do settings.json, rodado pelo command e pelos args dele, recusa a escrita sem estação', async (t) => {
  const root = await project(t);
  const provider = getProvider();
  const probe = provider.toolHookProbe(root, 'mcp__mcp-atlassian__jira_update_issue', 'e2e')!;
  assert.equal(probe.command, 'node', 'o mesmo programa nos três sistemas');
  const r = spawnSync(probe.command, probe.args, { input: probe.input, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  assert.equal(r.error, undefined, 'o node do PATH abre o hook');
  assert.ok(provider.refused({ status: r.status, stdout: r.stdout }), r.stderr || r.stdout);
  assert.match(r.stdout, /Nenhuma estação da fábrica está ativa/);
});

/** Os shells em que o Claude Code roda a linha de status: sh fora do Windows; Git Bash ou PowerShell nele. */
function shells(): [string, string[]][] {
  if (process.platform !== 'win32') return [['sh', ['-c']]];
  const found: [string, string[]][] = [['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command']]];
  if (spawnSync('bash', ['-c', 'exit 0']).status === 0) found.push(['bash', ['-c']]);
  return found;
}

test('a linha de status do settings.json roda nos shells do sistema, de uma subpasta do repositório', async (t) => {
  const root = await project(t);
  const git = spawnSync('git', ['init', '--quiet'], { cwd: root });
  if (git.status !== 0) return t.skip('sem git neste ambiente');
  await writeTree(root, { 'sub/pasta/x.txt': 'x' });
  const settings = JSON.parse(await readFile(join(root, '.claude/settings.json'), 'utf8')) as { statusLine: { command: string } };
  const input = JSON.stringify({ session_id: 'e2e', workspace: { project_dir: root }, cost: { total_cost_usd: 0.25 } });
  for (const [shell, args] of shells()) {
    const r = spawnSync(shell, [...args, settings.statusLine.command], { cwd: join(root, 'sub/pasta'), input, encoding: 'utf8' });
    assert.equal(r.status, 0, `${shell}: ${r.stderr}`);
    assert.equal(r.stdout, 'fábrica exemplo', shell);
  }
});
