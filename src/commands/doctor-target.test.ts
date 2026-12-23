import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { Diagnostics } from '../config/diagnostics.js';
import { setLocale } from '../i18n/index.js';
import { fakeGit, PROJECT_CONFIG, PROJECT_CONFIG_GITHUB, projectFixture, tempDir, writeTree } from '../testing/fixtures.js';
import type { CommandDeps } from './context.js';
import { checkTarget } from './doctor-target.js';
import { runApply } from './run.js';

/**
 * The target checks of the doctor (issue #117), from `workcell apply` to the output. The MCP server is a
 * fake `fetch` (principle VII): the real client and transport run over it, with no network.
 */

type T = Parameters<typeof tempDir>[0];
type Request = { url: string; headers: Headers; body: { id?: number; method: string; params?: Record<string, unknown> } };
type Diag = { file: string; field: string; code: string; message: string };

const KEY = 'fake-key-for-tests-123';

const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
const refuse = (status: number, body: string) => () => new Response(body, { status });
const toolError = (text: string) => ({ isError: true, content: [{ type: 'text', text }] });

/** An MCP server over HTTP that answers the test read with `result`; `first` may answer a request instead. */
function fakeServer(result: unknown, first?: (r: Request) => Response | undefined) {
  const requests: Request[] = [];
  const fetcher = (async (url: string | URL, init?: RequestInit) => {
    if (init?.method !== 'POST') return new Response(null, { status: 405 });
    const request: Request = { url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) as Request['body'] };
    requests.push(request);
    const early = first?.(request);
    if (early) return early;
    const { id, method, params } = request.body;
    if (method === 'initialize') return json({ jsonrpc: '2.0', id, result: { protocolVersion: params!.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
    if (method === 'tools/call') return json({ jsonrpc: '2.0', id, result });
    return new Response(null, { status: 202 });
  }) as typeof fetch;
  return { requests, fetcher };
}

const READS = { content: [{ type: 'text', text: '{"issues":[]}' }] };

async function installed(t: T, config = PROJECT_CONFIG_GITHUB) {
  const root = await tempDir(t);
  await writeTree(root, { ...projectFixture(config), 'factory/local.yaml': 'person: Ana\nlocale: en\n' });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  return root;
}

async function testEnv(t: T): Promise<NodeJS.ProcessEnv> {
  const home = await tempDir(t);
  return { ...process.env, GITHUB_MCP_TOKEN: KEY, TRACKER_MCP_KEY: KEY, LOCALAPPDATA: home, XDG_DATA_HOME: home, HOME: home, USERPROFILE: home };
}

/** The target check alone, without the hooks and the board. */
async function check(t: T, root: string, fetcher: typeof fetch, extra: NodeJS.ProcessEnv = {}) {
  setLocale('en');
  const diag = new Diagnostics();
  await checkTarget(root, { ...(await testEnv(t)), ...extra }, fetcher, diag);
  assert.ok(!diag.toText().includes(KEY), 'the key is never printed');
  return { errors: diag.errors as Diag[], warnings: diag.warnings as Diag[] };
}

/** The whole command. */
async function doctor(t: T, root: string, fetcher: typeof fetch) {
  const io = { out: '', err: '' };
  const env = await testEnv(t);
  const d: CommandDeps = { out: (s) => (io.out += s), err: (s) => (io.err += s), git: fakeGit().git, cacheDir: '', motorVersion: '0.1.0', env, run: async () => Promise.reject(new Error('not found')), fetch: fetcher };
  const exit = await run(['doctor', '--dir', root, '--json'], d);
  assert.ok(!(io.out + io.err).includes(KEY), 'the key is never printed');
  const { errors, warnings } = JSON.parse(io.out) as { errors: Diag[]; warnings: Diag[] };
  return { exit, errors, warnings };
}

const codes = (list: Diag[]) => list.map((d) => d.code);

async function editServer(root: string, change: (server: Record<string, unknown>) => Record<string, unknown>) {
  const mcp = JSON.parse(await readFile(join(root, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, Record<string, unknown>> };
  mcp.mcpServers.github = change(mcp.mcpServers.github!);
  await writeTree(root, { '.mcp.json': JSON.stringify(mcp) });
}

test('doctor: the key reads the repository → nothing to report, through the session server and a read tool', async (t) => {
  const { requests, fetcher } = fakeServer(READS);
  const { exit, errors, warnings } = await doctor(t, await installed(t), fetcher);
  assert.deepEqual([errors, warnings, exit], [[], [], EXIT.ok]);
  const call = requests.find((r) => r.body.method === 'tools/call')!;
  assert.deepEqual(call.body.params, { name: 'list_issues', arguments: { owner: 'octo-org', repo: 'app', perPage: 1 } });
  assert.equal(call.url, 'https://api.githubcopilot.com/mcp/x/issues?features=issues_granular,issue_dependencies');
  assert.equal(call.headers.get('authorization'), `Bearer ${KEY}`);
});

test('doctor: a refused key is an error, and an echo of the key by the server is hidden', async (t) => {
  const root = await installed(t);
  for (const status of [401, 403]) {
    const { exit, errors } = await doctor(t, root, fakeServer(READS, refuse(status, `bad token ${KEY}\nBearer ${KEY}`)).fetcher);
    assert.deepEqual(codes(errors), ['target-key-refused']);
    assert.equal(exit, EXIT.failed);
    assert.equal(errors[0]!.file, '.mcp.json');
    assert.match(errors[0]!.message, new RegExp(`HTTP ${status}: .*bad token \\*\\*\\*`));
  }
});

test('doctor: a repository the key does not read is an error; a failure that says nothing of the access is not checked', async (t) => {
  const root = await installed(t);
  for (const text of ["failed to list issues: Could not resolve to a Repository with the name 'octo-org/app'.", 'failed to list issues: Resource not accessible by personal access token']) {
    const { errors } = await check(t, root, fakeServer(toolError(text)).fetcher);
    assert.deepEqual(codes(errors), ['target-not-readable']);
    assert.match(errors[0]!.message, /cannot read octo-org\/app/);
  }
  for (const text of ['failed to list issues: API rate limit exceeded', '']) {
    const { errors, warnings } = await check(t, root, fakeServer(toolError(text)).fetcher);
    assert.deepEqual([errors, codes(warnings)], [[], ['target-not-checked']]);
  }
});

test('doctor: a JSON-RPC error (the server has no such tool) is not checked', async (t) => {
  const { fetcher } = fakeServer(READS, ({ body }) => (body.method === 'tools/call' ? json({ jsonrpc: '2.0', id: body.id, error: { code: -32602, message: 'unknown tool' } }) : undefined));
  const { errors, warnings } = await check(t, await installed(t), fetcher);
  assert.deepEqual([errors, codes(warnings)], [[], ['target-not-checked']]);
  assert.match(warnings[0]!.message, /answered, but the test read failed \(.*unknown tool/);
});

test('doctor: a refused request (wrong address, malformed key) is an error; no answer, a server failure and a rate limit are warnings', async (t) => {
  const root = await installed(t);
  // GitHub answers 400, not 401, to a key it cannot parse.
  for (const status of [400, 404]) {
    const wrong = await check(t, root, fakeServer(READS, refuse(status, 'no')).fetcher);
    assert.deepEqual([codes(wrong.errors), wrong.warnings], [['target-server-unreachable'], []]);
  }
  const offline = (async () => Promise.reject(new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND') }))) as typeof fetch;
  for (const fetcher of [offline, fakeServer(READS, refuse(503, 'down')).fetcher, fakeServer(READS, refuse(429, 'slow down')).fetcher]) {
    const { errors, warnings } = await check(t, root, fetcher);
    assert.deepEqual([errors, codes(warnings)], [[], ['target-server-unreachable']]);
    assert.match(warnings[0]!.message, /access to octo-org\/app were not checked/);
  }
});

test('doctor: a key that is not a valid header does not reach the output', async (t) => {
  const { requests, fetcher } = fakeServer(READS);
  const { errors, warnings } = await check(t, await installed(t), fetcher, { GITHUB_MCP_TOKEN: `${KEY}\nsecond-line` });
  assert.deepEqual([errors, codes(warnings), requests.length], [[], ['target-server-unreachable'], 0]);
  assert.doesNotMatch(warnings[0]!.message, /second-line/);
});

test('doctor: without the key variable, the server is not called and the access is not checked', async (t) => {
  const { requests, fetcher } = fakeServer(READS);
  const { errors, warnings } = await check(t, await installed(t), fetcher, { GITHUB_MCP_TOKEN: '' });
  assert.deepEqual([errors, codes(warnings), requests.length], [[], ['target-not-checked'], 0]);
  assert.match(warnings[0]!.message, /GITHUB_MCP_TOKEN/);
});

test('doctor: a local server, a missing one and a sign-in of the session are not checked', async (t) => {
  const root = await installed(t);
  await editServer(root, ({ url, type }) => ({ url, type }));
  const login = await check(t, root, fakeServer(READS, refuse(401, 'sign in')).fetcher);
  assert.deepEqual([login.errors, codes(login.warnings)], [[], ['target-not-checked']]);
  assert.match(login.warnings[0]!.message, /asks for a sign-in/);

  const { requests, fetcher } = fakeServer(READS);
  await editServer(root, () => ({ command: 'github-mcp-server', args: ['stdio'] }));
  const local = await check(t, root, fetcher);
  assert.deepEqual([local.errors, codes(local.warnings)], [[], ['target-not-checked']]);

  await writeTree(root, { '.mcp.json': '{}' });
  const missing = await check(t, root, fetcher);
  assert.ok(codes(missing.warnings).includes('target-not-checked'));
  assert.equal(requests.length, 0);
});

test('doctor: a target whose adapter has no access read (Jira) is left as before', async (t) => {
  const { requests, fetcher } = fakeServer(READS);
  const { errors, warnings } = await check(t, await installed(t, PROJECT_CONFIG), fetcher);
  assert.deepEqual([errors, warnings, requests.length], [[], [], 0]);
});
