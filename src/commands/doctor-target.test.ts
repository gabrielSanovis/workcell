import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { EXIT, run } from '../cli.js';
import { Diagnostics } from '../config/diagnostics.js';
import { setLocale } from '../i18n/index.js';
import { ACME_ADAPTER, acmePreset, acmeProject } from '../testing/acme.js';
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

async function installed(t: T, config = PROJECT_CONFIG_GITHUB, files = projectFixture(config)) {
  const root = await tempDir(t);
  await writeTree(root, { ...files, 'factory/local.yaml': 'person: Ana\nlocale: en\n' });
  const { diag } = await runApply({ dir: root, json: false, check: false }, { out: () => {}, err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0' });
  assert.deepEqual(diag.errors, []);
  return root;
}

async function testEnv(t: T): Promise<NodeJS.ProcessEnv> {
  const home = await tempDir(t);
  return { ...process.env, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '', GITHUB_MCP_TOKEN: KEY, TRACKER_MCP_KEY: KEY, LOCALAPPDATA: home, XDG_DATA_HOME: home, HOME: home, USERPROFILE: home };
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

/** The error of a server that repeats what it was sent, as it came: the address, and the headers in JSON. */
const echo = (r: Request) => new Response(`bad request ${r.url} ${JSON.stringify([...r.headers.values()])}`, { status: 400 });

test('doctor: the key never comes out of an echoed request, in the address or escaped', async (t) => {
  const root = await installed(t);
  const base = 'https://api.example.com/mcp';
  const cases: { server: Record<string, unknown>; key?: string; hidden: string[] }[] = [
    { server: { url: `${base}?key=fake-literal-999` }, hidden: ['fake-literal-999'] },
    { server: { url: `${base}?key=\${GITHUB_MCP_TOKEN}` }, key: 'fake key/123"x', hidden: ['fake%20key', 'fake key', '123%22x'] },
    { server: { url: base, headers: { Authorization: 'Bearer ${GITHUB_MCP_TOKEN}' } }, key: 'fa"ke\\key-123', hidden: ['ke\\', 'key-123'] },
    { server: { url: base, headers: { 'X-Api-Key': 'fake-header-777' } }, hidden: ['fake-header-777'] },
  ];
  for (const { server, key, hidden } of cases) {
    await editServer(root, () => ({ type: 'http', ...server }));
    const { errors } = await check(t, root, fakeServer(READS, echo).fetcher, key ? { GITHUB_MCP_TOKEN: key } : {});
    assert.deepEqual(codes(errors), ['target-server-unreachable']);
    assert.match(errors[0]!.message, /bad request .*\*\*\*/, 'the echo is there, without the key');
    for (const part of hidden) assert.ok(!errors[0]!.message.includes(part), `${part}: ${errors[0]!.message}`);
  }
});

test('doctor: a double-escaped or fully encoded key is hidden too', async (t) => {
  const root = await installed(t);
  const key = 'fa"ke\\ké.123';
  const forms = [JSON.stringify(JSON.stringify(key)), encodeURIComponent(key).toLowerCase(), '\\u0066\\u0061\\u0022ke\\u005Ck\\u00E9.123'];
  const run = { key: 'fake\\\\\\key-123', forms: ['fake%5C%5C%5Ckey-123', 'fake\\u005c\\u005c\\u005ckey-123', 'fake\\\\%5c\\\\key-123'] };
  for (const form of forms) {
    const { errors } = await check(t, root, fakeServer(READS, refuse(401, `got ${form} end`)).fetcher, { GITHUB_MCP_TOKEN: key });
    assert.match(errors[0]!.message, /got ["\\]*\*\*\*["\\]* end/, form);
  }
  // A run of backslashes in the key, each one encoded.
  for (const form of run.forms) {
    const { errors } = await check(t, root, fakeServer(READS, refuse(401, `got ${form} end`)).fetcher, { GITHUB_MCP_TOKEN: run.key });
    assert.match(errors[0]!.message, /got \*\*\* end/, form);
  }
});

test('doctor: a message made to slow the search for the key down does not', async (t) => {
  const root = await installed(t);
  const plain = 'abcdefghijklmnopqrstuvwxyz0123456789ABCD';
  const cases = [
    { key: plain, text: [...plain.slice(0, -1)].map((c) => `\\${c}`).join('') },
    { key: `${'\\'.repeat(39)}x`, text: '\\'.repeat(2000) },
    { key: 'a\\'.repeat(20), text: 'a\\\\\\'.repeat(19) },
    { key: '\\u'.repeat(20), text: '\\\\u005c\\u'.repeat(200) },
    { key: '\\u005c'.repeat(7), text: '\\u005c'.repeat(2000) },
    { key: plain, text: `${'a'.repeat(40_000)}${plain}` },
    { key: 'a\\b\\c', text: `a${'%5c'.repeat(15_000)}` },
    { key: '\\b', text: '\\u005c'.repeat(8_000) },
  ];
  for (const { key, text } of cases) {
    const start = performance.now();
    await check(t, root, fakeServer(READS, refuse(401, text)).fetcher, { GITHUB_MCP_TOKEN: key });
    assert.ok(performance.now() - start < 2000, key);
  }
});

test('doctor: a variable that is not a key does not turn the sign-in of the session into a refused key', async (t) => {
  const root = await installed(t);
  const refused = fakeServer(READS, refuse(401, 'sign in')).fetcher;
  for (const server of [{ url: 'https://${MCP_HOST:-api.example.com}/mcp' }, { url: 'https://api.example.com/mcp', headers: { 'X-Mode': '${MODE:-safe}' } }]) {
    await editServer(root, () => ({ type: 'http', ...server }));
    const { errors, warnings } = await check(t, root, refused);
    assert.deepEqual([errors, codes(warnings)], [[], ['target-not-checked']]);
  }
  // The factory's key variable counts wherever it goes, and a parameter named as a key does too.
  for (const server of [{ url: 'https://api.example.com/mcp', headers: { 'X-Acme': '${GITHUB_MCP_TOKEN}' } }, { url: 'https://api.example.com/mcp?token=fake-literal-999' }]) {
    await editServer(root, () => ({ type: 'http', ...server }));
    assert.deepEqual(codes((await check(t, root, refused)).errors), ['target-key-refused']);
  }
});

test('doctor: a key the session would send empty is never a pass, and the server is not called', async (t) => {
  const root = await installed(t);
  const { requests, fetcher } = fakeServer(READS);
  const scrubbed = await check(t, root, fetcher, { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' });
  assert.deepEqual([scrubbed.errors, codes(scrubbed.warnings)], [[], ['target-not-checked']]);
  assert.match(scrubbed.warnings[0]!.message, /GITHUB_MCP_TOKEN empty.*Turn it off/);

  await editServer(root, (server) => ({ ...server, headers: { Authorization: 'Bearer ${NPM_TOKEN}' } }));
  for (const NPM_TOKEN of [KEY, undefined]) {
    const { errors, warnings } = await check(t, root, fetcher, { NPM_TOKEN });
    assert.deepEqual([codes(errors), warnings], [['target-key-not-sent'], []]);
    assert.match(errors[0]!.message, /NPM_TOKEN empty.*name of your own/);
  }
  assert.equal(requests.length, 0);
});

test('doctor: an address that is not a URL is an error, and the server is not called', async (t) => {
  const root = await installed(t);
  const { requests, fetcher } = fakeServer(READS);
  // Put together here: the repository's secret scan refuses an address with a password in it.
  const withPassword = `https://${['user', 'fake-pass-1'].join(':')}@api.example.com/mcp`;
  for (const url of ['api.example.com/mcp', 'localhost:3000/mcp', withPassword]) {
    await editServer(root, () => ({ type: 'http', url }));
    const { errors, warnings } = await check(t, root, fetcher);
    assert.deepEqual([codes(errors), warnings, requests.length], [['target-server-unreachable'], [], 0]);
    assert.match(errors[0]!.message, /not a valid http or https URL/);
    assert.doesNotMatch(errors[0]!.message, /fake-pass-1/);
  }
});

test('doctor: an answer that is not MCP is a warning that says so', async (t) => {
  const root = await installed(t);
  const page = () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const broken = () => new Response('{', { status: 200, headers: { 'content-type': 'application/json' } });
  for (const answer of [page, broken, () => json({ hello: 'world' })]) {
    const { errors, warnings } = await check(t, root, fakeServer(READS, answer).fetcher);
    assert.deepEqual([errors, codes(warnings)], [[], ['target-server-unreachable']]);
    assert.match(warnings[0]!.message, /something answered .* but not as an MCP server/);
  }
});

const ACME_ACCESS = `  access:
    tool: acme_find_cards
    call: { board: '{project}', page: { size: 1, of: '{project}' } }
    denied: no such board
`;
const ACME_COPY = '.claude/factory/adapters/acme.json';
const acmeWith = (access: string) => ACME_ADAPTER.replace('createdKey:', () => `${access}createdKey:`);

/** A factory on the preset's own tracker, with the preset deleted: the doctor has only what `apply` wrote. */
async function acmeInstalled(t: T, access: string) {
  const root = await installed(t, undefined, acmeProject(undefined, acmePreset(acmeWith(access))));
  await rm(join(root, 'factory/preset'), { recursive: true });
  return root;
}

test('doctor: the access of a preset adapter is checked with the read it declares', async (t) => {
  const root = await acmeInstalled(t, ACME_ACCESS);
  const env = { ACME_MCP_KEY: KEY };
  const { requests, fetcher } = fakeServer(READS);
  assert.deepEqual(await check(t, root, fetcher, env), { errors: [], warnings: [] });
  const call = requests.find((r) => r.body.method === 'tools/call')!;
  assert.deepEqual(call.body.params, { name: 'acme_find_cards', arguments: { board: 'DEMO', page: { size: 1, of: 'DEMO' } } });
  assert.equal(call.url, 'https://example.invalid/mcp?toolsets=issues');
  assert.equal(call.headers.get('authorization'), `Bearer ${KEY}`);

  const denied = await check(t, root, fakeServer(toolError('No such board')).fetcher, env);
  assert.deepEqual(codes(denied.errors), ['target-not-readable']);
  assert.match(denied.errors[0]!.message, /cannot read DEMO/);
  assert.deepEqual(codes((await check(t, root, fakeServer(READS, refuse(401, 'no')).fetcher, env)).errors), ['target-key-refused']);
});

test('doctor: a preset adapter with no test read opens nothing', async (t) => {
  const { requests, fetcher } = fakeServer(READS);
  assert.deepEqual(await check(t, await acmeInstalled(t, ''), fetcher, { ACME_MCP_KEY: KEY }), { errors: [], warnings: [] });
  assert.equal(requests.length, 0);
});

test('doctor: a copy of the preset adapter that is missing or edited is not checked, and its call is never sent', async (t) => {
  const root = await acmeInstalled(t, ACME_ACCESS);
  const { requests, fetcher } = fakeServer(READS);
  const copy = JSON.parse(await readFile(join(root, ACME_COPY), 'utf8')) as { reads: { access: Record<string, unknown> } };
  copy.reads.access.tool = 'acme_edit_card';
  for (const broken of [JSON.stringify(copy), '{', undefined]) {
    if (broken === undefined) await rm(join(root, ACME_COPY));
    else await writeTree(root, { [ACME_COPY]: broken });
    const { errors, warnings } = await check(t, root, fetcher, { ACME_MCP_KEY: KEY });
    assert.deepEqual([errors, codes(warnings)], [[], ['target-not-checked']]);
    assert.equal(warnings[0]!.file, ACME_COPY);
    assert.match(warnings[0]!.message, /run workcell apply/);
  }
  assert.equal(requests.length, 0);
});

test('validate: a preset adapter with a test read the doctor could not run safely is refused', async (t) => {
  const cases = [
    { access: ACME_ACCESS.replace('acme_find_cards', 'acme_edit_card'), code: 'adapter-schema' },
    { access: ACME_ACCESS.replace("of: '{project}'", "of: '{key:issue}'"), code: 'unknown-expression' },
    // Acme takes no `repository`: the argument would always go empty.
    { access: ACME_ACCESS.replace("board: '{project}'", "board: '{repository.name}'"), code: 'unknown-expression' },
    { access: ACME_ACCESS.replace('no such board', "'('"), code: 'invalid-pattern' },
  ];
  for (const { access, code } of cases) {
    const root = await tempDir(t);
    await writeTree(root, acmeProject(undefined, acmePreset(acmeWith(access))));
    const io = { out: '' };
    const exit = await run(['validate', '--dir', root, '--json'], { out: (s) => (io.out += s), err: () => {}, git: fakeGit().git, cacheDir: await tempDir(t), motorVersion: '0.1.0', env: await testEnv(t) });
    assert.equal(exit, EXIT.failed);
    assert.deepEqual(codes((JSON.parse(io.out) as { errors: Diag[] }).errors), [code], access);
  }
});
