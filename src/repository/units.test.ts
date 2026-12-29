import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cleanPath, withTrailers } from './commit.js';
import { addedLines } from './commits.js';
import { branchName } from './context.js';
import { cleaner, createGit } from './git.js';
import { guardMatcher } from './guard-files.js';
import { tempDir } from '../testing/fixtures.js';

test('the lines a patch adds, also the ones that look like a header', () => {
  const patch = ['diff --git a/x b/x', '--- a/x', '+++ b/x', '@@ -3,2 +3,2 @@ fn', '--- gone', '-b', '+++ b/other', '+c', '\\ No newline at end of file', '@@ -9 +9 @@', '-d', '+e', 'diff --git a/y b/y', '--- /dev/null', '+++ "b/y z"', '@@ -0,0 +1 @@', '+@@ -1 +1 @@'];
  assert.deepEqual(addedLines(patch.join('\n')), [
    { file: 'x', line: 3, text: '++ b/other' },
    { file: 'x', line: 4, text: 'c' },
    { file: 'x', line: 9, text: 'e' },
    { file: 'y z', line: 1, text: '@@ -1 +1 @@' },
  ]);
});

test('guard files: the case and the end of the name count as in the system, and a link in the place of a folder is one', () => {
  const [linux, windows, mac] = (['linux', 'win32', 'darwin'] as const).map((platform) => guardMatcher('', platform));
  for (const path of ['.claude/settings.json', '.claude/settings.local.json', '.claude/factory/hooks.mjs', '.claude/agents/a.md', '.claude/skills/factory/SKILL.md', '.claude/skills/factory-x/a/b', '.mcp.json', 'factory/factory.yaml', '.claude', 'factory', '.claude/skills/factory-x']) {
    for (const guard of [linux!, windows!, mac!]) assert.ok(guard(path), path);
  }
  for (const path of ['src/factory/a.ts', '.claude/settingsXjson', '.claude/skills/mine/a.md', 'factory.ts', 'docs/.mcp.json', '.claude/commands/x.md']) {
    for (const guard of [linux!, windows!, mac!]) assert.ok(!guard(path), path);
  }
  assert.ok(windows!('.Claude/Settings.JSON') && mac!('Factory/x') && !linux!('Factory/x'));
  assert.ok(windows!('.claude./settings.json ') && !linux!('.claude./settings.json'));
  const inFolder = guardMatcher('apps/(shop)/', 'linux');
  assert.ok(inFolder('apps/(shop)/factory/x') && !inFolder('factory/x'));
});

test('a path is inside the repository, and on Windows has no drive', () => {
  assert.equal(cleanPath('./src//a.ts/', 'linux'), 'src/a.ts');
  assert.equal(cleanPath('src\\a.ts', 'win32'), 'src/a.ts');
  assert.equal(cleanPath('src\\a.ts', 'linux'), 'src\\a.ts');
  for (const path of ['C:\\x', 'c:x', '\\\\server\\x', 'a\\..\\..\\b']) assert.throws(() => cleanPath(path, 'win32'), path);
});

test('the trailers go in the block the message has, and a subject is not one', () => {
  const values = { 'Factory-Item': 'A-1' };
  assert.equal(withTrailers('fix: x', values), 'fix: x\n\nFactory-Item: A-1\n');
  assert.equal(withTrailers('x\n\nSee: y\nand more', values), 'x\n\nSee: y\nand more\n\nFactory-Item: A-1\n');
  assert.equal(withTrailers('x\r\n\r\nCloses: 3\r\n', values), 'x\r\n\r\nCloses: 3\nFactory-Item: A-1\n');
});

test('the name of a branch, from the key', () => {
  assert.equal(branchName('factory/{key}', 'SHOP-12'), 'factory/shop-12');
  assert.equal(branchName('w/{key}-x', 'acme/shop#5 $&'), 'w/acme-shop-5----x');
});

test('credentials leave the messages', () => {
  const clean = cleaner(['the-value-1']);
  assert.equal(clean('fatal: https://ana:p%40ss@host/x and ssh://git@host/y the-value-1'), 'fatal: https://host/x and ssh://host/y ***');
});

test('git that takes too long is stopped, and one that does not start is an error', async (t) => {
  const dir = await tempDir(t);
  const slow = await createGit(dir, process.env, []).try(['-c', 'alias.wait=!sleep 3; echo late > late.txt', 'wait'], { timeoutMs: 1000 });
  assert.equal(slow.code, null);
  assert.match(slow.stderr, /no answer in 1 s/);
  await new Promise((done) => setTimeout(done, 3000));
  assert.ok(!existsSync(join(dir, 'late.txt')), 'what git started stops too');
  const none = await createGit(dir, { PATH: dir, Path: dir }, []).try(['--version']);
  assert.equal(none.code, null);
});

test('the bundle starts as an MCP server, and has no other command', async (t) => {
  const bundle = fileURLToPath(new URL('../../bin/repo.mjs', import.meta.url));
  const env = { ...process.env, CLAUDE_PROJECT_DIR: await tempDir(t) };
  const hello = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  const list = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const served = spawnSync(process.execPath, [bundle, 'serve'], { env, encoding: 'utf8', input: `${hello}\n${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n${list}\n`, timeout: 20_000 });
  const tools = JSON.parse(served.stdout.trim().split('\n').at(-1)!).result.tools as { name: string; inputSchema: { properties: object } }[];
  assert.deepEqual(Object.fromEntries(tools.map((tool) => [tool.name, Object.keys(tool.inputSchema.properties)])), {
    branch_status: ['issue'],
    branch_diff: ['issue', 'commit', 'path', 'from'],
    start_branch: ['issue'],
    commit: ['issue', 'station', 'message', 'paths'],
    merge_check: ['issue', 'commit'], push_branch: ['issue', 'commit'],
  });
  const other = spawnSync(process.execPath, [bundle, 'push'], { env, encoding: 'utf8' });
  assert.equal(other.status, 2);
});
