import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from '../cli.js';
import { Diagnostics } from '../config/diagnostics.js';
import { setLocale } from '../i18n/index.js';
import { runHook } from '../testing/hooks.js';
import { fakeGit, PROJECT_CONFIG_V4, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { applied, FORGE_CONFIG, forgeProject } from '../testing/forge-project.js';
import type { CommandDeps } from './context.js';
import { checkForge } from './doctor-forge.js';
import { runApply } from './run.js';

/** The checks of the doctor on the repository of a forge, on a plant the generators wrote (spec 009, part 5). */

type T = Parameters<typeof tempDir>[0];

const ORIGIN = 'https://github.com/acme/shop.git';
// Built from parts: a whole one would look like a credential to the secrets scan.
const SECRET = ['fake', 'value', 'of', 'the', 'forge'].join('-');

/** The issues on GitHub too, whose reads the doctor tests: two targets of the same service, each with its server. */
const GITHUB_ISSUES = FORGE_CONFIG.replace(/ {2}jira:\n {4}mcpServer: .*\n {4}mcpUrl: .*\n {4}keyEnv: .*\n {4}project: .*\n/, '  issues:\n    type: github\n    mcpServer: github-issues\n    mcpUrl: https://api.githubcopilot.com/mcp/x/issues?features=issues_granular,issue_dependencies\n    keyEnv: TRACKER_MCP_KEY\n    project: SHOP\n    repository: acme/shop\n')
  .replace('jira: { target: jira,', 'issues: { target: issues,')
  .replace(/jira: \{ status: "(Ready for dev|In review)" \}/g, 'issues: { label: "$1" }');

/**
 * git without the person's own configuration: no rewrite of an address comes from it. Nor does it reach the
 * network: the session start fetches from `origin`, which here is an address of the real GitHub.
 */
async function isolated(t: T, config = ''): Promise<NodeJS.ProcessEnv> {
  const home = await tempDir(t);
  await writeTree(home, { gitconfig: config });
  return { ...process.env, GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '', LOCALAPPDATA: home, XDG_DATA_HOME: home, HOME: home, USERPROFILE: home, FORGE_MCP_TOKEN: SECRET, TRACKER_MCP_KEY: SECRET };
}

async function withOrigin(t: T, origin?: string, files = forgeProject()): Promise<string> {
  const { root } = await applied(t, files);
  execFileSync('git', ['init', '--quiet', root]);
  if (origin) execFileSync('git', ['-C', root, 'remote', 'add', 'origin', origin]);
  return root;
}

async function check(root: string, env: NodeJS.ProcessEnv) {
  setLocale('en');
  const diag = new Diagnostics();
  const notes = await checkForge(root, env, diag);
  assert.equal(diag.toText().includes(SECRET), false, 'the key is never printed');
  return { errors: diag.errors.map((e) => e.code), warnings: diag.warnings.map((w) => w.code), notes, text: diag.toText() };
}

test('the address of origin: the repository of the plant passes, and each problem has its code', async (t) => {
  const root = await withOrigin(t, ORIGIN);
  const env = await isolated(t);
  const ok = await check(root, env);
  assert.deepEqual([ok.errors, ok.warnings], [[], ['key-visible-to-shell']]);
  assert.match(ok.text, /FORGE_MCP_TOKEN/);
  assert.equal(ok.notes.length, 1);
  assert.match(ok.notes[0]!, /acme\/shop.*branch main is protected/);

  const set = (...args: string[]) => execFileSync('git', ['-C', root, 'remote', 'set-url', ...args]);
  set('origin', 'https://github.com/acme/other.git');
  assert.deepEqual((await check(root, env)).errors, ['remote-mismatch'], 'the same problem in the two addresses is one');
  set('origin', `https://someone:${SECRET}@github.com/acme/shop.git`);
  assert.deepEqual((await check(root, env)).errors, ['credential-in-remote']);
  set('origin', ORIGIN);
  set('--push', 'origin', 'https://github.com/acme/other.git');
  assert.deepEqual((await check(root, env)).errors, ['remote-mismatch'], 'only the address of the push is wrong');
});

test('no origin, and an address the configuration of git rewrites', async (t) => {
  const none = await withOrigin(t);
  assert.deepEqual((await check(none, await isolated(t))).errors, ['remote-mismatch']);
  const root = await withOrigin(t, ORIGIN);
  const rewritten = await isolated(t, '[url "https://elsewhere.invalid/"]\n\tinsteadOf = https://github.com/\n');
  assert.deepEqual((await check(root, rewritten)).errors, ['remote-mismatch']);
});

test('without git there is one error, and none about the address', async (t) => {
  const root = await withOrigin(t, ORIGIN);
  const env = await isolated(t);
  const empty = await tempDir(t);
  const noGit = Object.fromEntries(Object.entries(env).filter(([name]) => name.toUpperCase() !== 'PATH'));
  const { errors, notes } = await check(root, { ...noGit, PATH: empty });
  assert.deepEqual([errors, notes.length], [['git-missing'], 1]);
});

test('a forge with no key has no warning about one, and a plant without a forge has no check', async (t) => {
  const root = await withOrigin(t, ORIGIN, forgeProject(FORGE_CONFIG.replace('    keyEnv: FORGE_MCP_TOKEN\n', '')));
  assert.deepEqual((await check(root, await isolated(t))).warnings, []);
  const plain = await tempDir(t);
  await writeTree(plain, projectFixture(PROJECT_CONFIG_V4));
  await runApply({ dir: plain, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  const { errors, warnings, notes } = await check(plain, await isolated(t));
  assert.deepEqual([errors, warnings, notes], [[], [], []]);
});

test('the whole command, in text and in JSON: the reminder shows, and the tracker checks leave the forge alone', async (t) => {
  const root = await withOrigin(t, ORIGIN, forgeProject(GITHUB_ISSUES));
  await writeTree(root, { 'factory/local.yaml': 'person: Ana\nlocale: en\n' });
  const env = await isolated(t);
  const urls: string[] = [];
  const fetcher = (async (url: string | URL) => {
    urls.push(String(url));
    return new Response('no', { status: 500 });
  }) as typeof fetch;
  const doctor = async (...flags: string[]) => {
    let out = '';
    const deps: CommandDeps = { out: (s) => (out += s), err: (s) => (out += s), git: fakeGit().git, cacheDir: '', motorVersion: '0.1.0', env, run: async () => Promise.reject(new Error('not found')), fetch: fetcher };
    await run(['doctor', '--dir', root, ...flags], deps);
    return out;
  };
  const report = JSON.parse(await doctor('--json')) as { errors: { code: string }[]; warnings: { code: string }[]; notes: string[] };
  assert.equal(report.warnings.some((w) => w.code === 'offline'), true, 'the fetch of the session start stays on this computer');
  assert.equal(report.notes.length, 1);
  assert.equal(report.errors.some((e) => e.code === 'hook-not-blocking'), false, JSON.stringify(report.errors));
  assert.ok(urls.length > 0 && urls.every((url) => url.includes('/x/issues')), urls.join());
  assert.match(await doctor(), /The doctor cannot see the rules of the forge/);
});

test('session start: another server of the forge has its own warning, and the servers of the plant have none', async (t) => {
  const both = await withOrigin(t, ORIGIN, forgeProject(GITHUB_ISSUES));
  const root = await withOrigin(t, ORIGIN);
  const env = await isolated(t);
  type Checks = { checks: { code: string; message: string }[] };
  const start = (extra: Record<string, string> = {}, dir = root) => (runHook(dir, 'session-start', { session_id: 's1', hook_event_name: 'SessionStart', cwd: dir }, { ...(env as Record<string, string>), FACTORY_DOCTOR: '1', ...extra }).json as Checks).checks;
  const of = (checks: Checks['checks'], ...codes: string[]) => checks.filter((c) => codes.includes(c.code));
  const [fetched, ...others] = of(start(), 'offline', 'git-not-logged-in');
  assert.deepEqual([fetched?.code, others], ['offline', []], 'the fetch stays on this computer');
  assert.doesNotMatch(fetched!.message, /15 s/, 'refused at once, not by the time limit');
  assert.deepEqual(of(start(), 'other-forge-server', 'other-tracker-server', 'target-without-server', 'key-missing'), []);
  // Two targets of the same service: neither server is a stranger to the other.
  assert.deepEqual(of(start({}, both), 'other-forge-server', 'other-tracker-server'), []);

  const mcp = JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, object> };
  mcp.mcpServers['my-github'] = { type: 'http', url: 'https://api.githubcopilot.com/mcp/' };
  await writeTree(root, { '.mcp.json': JSON.stringify(mcp) });
  const [other, ...rest] = of(start(), 'other-forge-server', 'other-tracker-server');
  assert.deepEqual([other!.code, rest], ['other-forge-server', []]);
  assert.match(other!.message, /my-github.*github-code/);
  assert.equal(start({ FORGE_MCP_TOKEN: '' }).filter((c) => c.message.includes('FORGE_MCP_TOKEN')).length, 1);
});
