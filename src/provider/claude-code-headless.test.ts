import assert from 'node:assert/strict';
import { join, resolve, sep } from 'node:path';
import { type TestContext, test } from 'node:test';
import { preToolUseMatcher } from '../generate/hooks.js';
import { setLocale } from '../i18n/index.js';
import { tempDir, writeTree } from '../testing/fixtures.js';
import type { HeadlessCommand, UnattendedRequest } from './adapter.js';
import { getProvider } from './registry.js';

const provider = getProvider();
const hook = (event: string) => [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/factory/hooks.mjs', event] }] }];
const HOOKS = { SessionStart: hook('session-start'), PreToolUse: hook('pre-tool-use') };
const BOARD = { command: 'node', args: ['.claude/factory/board.mjs', 'serve'] };
const TRACKER = { type: 'http', url: 'https://x.example/mcp', headers: { Authorization: 'Bearer ${TRACKER_KEY}' } };

async function checkout(t: TestContext, settings: unknown = { hooks: HOOKS }): Promise<string> {
  const root = await tempDir(t);
  await writeTree(root, { '.claude/settings.json': JSON.stringify(settings), '.mcp.json': JSON.stringify({ mcpServers: { board: BOARD, tracker: TRACKER } }) });
  return root;
}

const request = (dir: string, more: Partial<UnattendedRequest> = {}): UnattendedRequest => ({
  tools: 'station',
  dir,
  session: '550e8400-e29b-41d4-a716-446655440000',
  prompt: 'Station refine, item X.',
  model: 'sonnet',
  effort: 'medium',
  usd: 1.5,
  allow: ['Edit(./docs/**)'],
  deny: ['WebFetch'],
  servers: ['board'],
  shell: 'none',
  hidden: [],
  readOnly: [],
  env: { PATH: '/bin' },
  ...more,
});

function started(req: UnattendedRequest): HeadlessCommand {
  const call = provider.headlessRun(req);
  assert.ok(!('refused' in call), JSON.stringify(call));
  return call;
}
const refusal = (req: UnattendedRequest) => {
  const call = provider.headlessRun(req);
  return 'refused' in call ? call.refused : undefined;
};
const valueOf = (call: HeadlessCommand, flag: string): string => call.args[call.args.indexOf(flag) + 1]!;
interface Settings {
  permissions: { allow: string[]; deny: string[] };
  sandbox?: Record<string, unknown>;
}
const settingsOf = (call: HeadlessCommand): Settings => JSON.parse(valueOf(call, '--settings')) as Settings;

/** The sandbox does not exist on Windows; the arguments are the same everywhere else. */
function onPlatform(t: TestContext, platform: string): void {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { ...original, value: platform });
  t.after(() => Object.defineProperty(process, 'platform', original));
}

test('Claude Code headless: a station run asks nobody, keeps the hooks and connects only its servers', async (t) => {
  const dir = await checkout(t);
  const call = started(request(dir));
  const settings = { permissions: { allow: ['Edit(./docs/**)'], deny: ['WebFetch', ...provider.shellTools] } };
  assert.deepEqual(call, {
    command: 'claude',
    args: [
      ...['-p', '--output-format', 'json', '--model', 'sonnet', '--effort', 'medium', '--session-id', '550e8400-e29b-41d4-a716-446655440000'],
      ...['--max-budget-usd', '1.5', '--permission-mode', 'dontAsk', '--setting-sources', 'project', '--settings', JSON.stringify(settings)],
      ...['--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: { board: BOARD } })],
    ],
    env: { PATH: '/bin' },
    input: 'Station refine, item X.',
  });
});

test('Claude Code headless: a push run has no built-in tool but the search, and the key stays a variable', async (t) => {
  const call = started(request(await checkout(t), { tools: 'push', servers: ['board', 'tracker'] }));
  assert.equal(valueOf(call, '--tools'), 'ToolSearch');
  assert.deepEqual(JSON.parse(valueOf(call, '--mcp-config')), { mcpServers: { board: BOARD, tracker: TRACKER } });
  for (const tool of provider.shellTools) assert.ok(settingsOf(call).permissions.deny.includes(tool), tool);
});

test('Claude Code headless: the hidden and the read-only paths are closed for the file tools', async (t) => {
  const dir = await checkout(t);
  const { deny } = settingsOf(started(request(dir, { hidden: [join(dir, '..', 'data')], readOnly: ['.claude'] }))).permissions;
  const rule = (path: string) => `/${resolve(dir, path).replaceAll('\\', '/').replace(/^([A-Z]):/i, (_, d: string) => `/${d.toLowerCase()}`)}`;
  for (const expected of [`Read(${rule('../data')}/**)`, `Edit(${rule('../data')}/**)`, `Edit(${rule('.claude')})`, `Edit(${rule('.claude')}/**)`]) {
    assert.ok(deny.includes(expected), `${expected} in ${deny.join(' ')}`);
    assert.match(expected, /^\w+\(\/\/\w/, 'an absolute path takes two slashes');
  }
  assert.ok(!deny.some((r) => r.startsWith(`Read(${rule('.claude')}`)), 'read-only can be read');
});

test('Claude Code headless: a shell only in the sandbox, that must start and cannot be left', async (t) => {
  const dir = await checkout(t);
  onPlatform(t, 'linux');
  const { permissions, sandbox } = settingsOf(started(request(dir, { shell: { hosts: ['lab.example'] }, hidden: ['data'], readOnly: ['.claude'] })));
  assert.deepEqual(sandbox, {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: false,
    filesystem: { denyRead: [resolve(dir, 'data')], denyWrite: [resolve(dir, 'data'), resolve(dir, '.claude')] },
    network: { allowedDomains: ['lab.example'] },
  });
  assert.ok(permissions.deny.includes('PowerShell') && !permissions.deny.includes('Bash'));
  assert.equal(refusal(request(dir, { tools: 'push', shell: { hosts: [] } })), 'push-with-shell');
  onPlatform(t, 'win32');
  assert.equal(refusal(request(dir, { shell: { hosts: [] } })), 'sandbox-unavailable');
});

test('Claude Code headless: without the hooks, a limit, a server or a path it can close, nothing starts', async (t) => {
  for (const settings of [{}, { hooks: { ...HOOKS, PreToolUse: [] } }, { hooks: { ...HOOKS, SessionStart: [] } }, { hooks: HOOKS, disableAllHooks: true }]) {
    assert.equal(refusal(request(await checkout(t, settings))), 'hooks-missing', JSON.stringify(settings));
  }
  const dir = await checkout(t);
  for (const usd of [0, -1, NaN, Infinity]) assert.equal(refusal(request(dir, { usd })), 'no-limit', String(usd));
  assert.equal(refusal(request(dir, { servers: ['board', 'other'] })), 'server-missing');
  assert.equal(refusal(request(dir, { hidden: ['data[1]'] })), 'path-not-closable');
});

test('Claude Code headless: a hook that does not see every tool it guards is a hook that is missing', async (t) => {
  const guarded = (matcher: string) => ({ hooks: { ...HOOKS, PreToolUse: [{ matcher, ...hook('pre-tool-use')[0] }] } });
  const servers = ['factory-board', 'tracker'];
  const dirOf = async (matcher: string, more: string[] = []): Promise<string> => {
    const dir = await checkout(t, guarded(matcher));
    await writeTree(dir, { '.mcp.json': JSON.stringify({ mcpServers: Object.fromEntries([...servers, 'code', ...more].map((name) => [name, BOARD])) }) });
    return dir;
  };
  // What `apply` writes, without a forge and with one.
  const [plain, forge] = [preToolUseMatcher('tracker'), preToolUseMatcher('tracker', ['code', 'factory-repo'])];
  started(request(await dirOf(plain), { servers }));
  started(request(await dirOf(forge, ['factory-repo']), { servers: [...servers, 'code', 'factory-repo'] }));

  assert.equal(refusal(request(await dirOf('Read'), { servers })), 'hooks-missing');
  assert.equal(refusal(request(await dirOf(plain.replace('mcp__tracker__.*|', '')), { servers })), 'hooks-missing', 'the tracker is not guarded');
  assert.equal(refusal(request(await dirOf(plain), { servers: [...servers, 'code'] })), 'hooks-missing', 'another server is not guarded');
  for (const tool of ['Bash', 'Edit', 'NotebookEdit']) {
    assert.equal(refusal(request(await dirOf(forge.replace(`|${tool}`, ''), ['factory-repo']), { servers })), 'hooks-missing', tool);
  }
});

test('Claude Code headless: with a shell, a project that opens the sandbox does not start', async (t) => {
  onPlatform(t, 'linux');
  const shell = { hosts: [] };
  const run = async (more: object, asked: Partial<UnattendedRequest> = { shell }) => refusal(request(await checkout(t, { hooks: HOOKS, ...more }), asked));
  for (const sandbox of [
    { excludedCommands: ['npm *'] },
    { filesystem: { allowWrite: ['/data'] } },
    { filesystem: { allowRead: ['/data'] } },
    { network: { allowedDomains: ['x.example'] } },
    { network: { allowAllUnixSockets: true } },
    { enableWeakerNestedSandbox: true },
    { aKeyOfALaterVersion: true },
    'on',
  ]) {
    assert.equal(await run({ sandbox }), 'sandbox-widened', JSON.stringify(sandbox));
  }
  for (const allow of ['WebFetch(domain:x.example)', 'Edit(//data/**)', 'Edit(~/x)', 'Write(../x)', 'Edit(docs/../../x)']) assert.equal(await run({ permissions: { allow: [allow] } }), 'sandbox-widened', allow);
  assert.equal(await run({ permissions: { additionalDirectories: ['../x'] } }), 'sandbox-widened');

  const closing = { enabled: false, excludedCommands: [], filesystem: { denyRead: ['/x'], denyWrite: ['/x'] }, network: { deniedDomains: ['x.example'] } };
  assert.equal(await run({ sandbox: closing, permissions: { allow: ['Edit(./docs/**)', 'Edit(a..b)', 'Bash(npm test)', 'WebFetch'] } }), undefined);
  assert.equal(await run({ sandbox: { excludedCommands: ['npm *'] } }, {}), undefined, 'without a shell there is nothing to take out of the sandbox');
});

test('Claude Code headless: a path with a backslash in its name is not closable', { skip: sep === '\\' && 'on Windows it separates folders' }, async (t) => {
  assert.equal(refusal(request(await checkout(t), { hidden: ['a\\b'] })), 'path-not-closable');
});

const RESULT = { type: 'result', subtype: 'success', is_error: false, result: 'Done.', total_cost_usd: 0.25, permission_denials: [] };
const read = (more: Record<string, unknown> = {}) => provider.headlessResult(JSON.stringify({ ...RESULT, ...more }));

test('Claude Code headless: the answer, the cost and the refused calls of a run that ended well', () => {
  assert.deepEqual(read(), { text: 'Done.', costUsd: 0.25, denied: [] });
  const permission_denials = [{ tool_name: 'Bash', tool_use_id: '1', tool_input: {} }, { tool_name: 'Bash', tool_use_id: '2', tool_input: {} }, 3];
  assert.deepEqual(read({ permission_denials }), { text: 'Done.', costUsd: 0.25, denied: ['Bash', 'Bash', '?'] });
  assert.equal(read({ total_cost_usd: undefined }).costUsd, undefined, 'a cost that is not known is not zero');
});

test('Claude Code headless: only an output that says it is a success is one', () => {
  for (const output of ['', 'Error: unknown option', '{"type":"result"', 'null', '[]', '{}', '{"type":"system"}']) {
    const { error, costUsd } = provider.headlessResult(output);
    assert.equal(error?.reason, 'unreadable', output);
    assert.equal(costUsd, undefined);
  }
  for (const more of [{ is_error: true }, { is_error: undefined }, { subtype: undefined }, { subtype: 'error_max_turns' }, { result: undefined }]) {
    assert.equal(read(more).error?.reason, 'failed', JSON.stringify(more));
  }
  assert.deepEqual(read({ subtype: 'error_max_budget_usd', is_error: true, result: undefined, errors: ['Reached the budget'] }), {
    text: '',
    costUsd: 0.25,
    denied: [],
    error: { reason: 'budget', detail: 'Reached the budget' },
  });
  assert.equal(read({ is_error: true, api_error_status: 429, result: 'API Error' }).error?.reason, 'usage-limit');
  assert.equal(read({ is_error: true, result: "You've hit your weekly limit · resets Mon 12:00am" }).error?.reason, 'usage-limit');
  assert.equal(read({ is_error: true, result: "You've hit your monthly spend limit" }).error?.reason, 'failed');
  assert.equal(read({ result: "You've hit your weekly limit" }).error, undefined, 'the answer of a run that ended well is not read for errors');
});

test('Claude Code headless: an old version, or one that cannot be read, does not serve', () => {
  setLocale('en');
  assert.match(provider.headlessGap('2.1.313 (Claude Code)')!, /2\.1\.313 is older than 2\.1\.314/);
  assert.match(provider.headlessGap('')!, /could not be read/);
  assert.equal(provider.headlessGap('2.1.314 (Claude Code)'), null);
});
