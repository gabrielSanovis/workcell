import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256Text } from '../util/hash.js';
import { FAKE_GITHUB_TOKEN, tempDir, writeTree } from '../testing/fixtures.js';
import { setLocale } from '../i18n/index.js';
import { getProvider } from './registry.js';

const provider = getProvider();
const TOOL = 'mcp__jira__create_issue';
const FACTORY = { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/factory/hooks.mjs', 'pre-tool-use'], onFailure: 'block' };
const SESSION = { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.claude/factory/hooks.mjs', 'session-start'] };
const MINE = { type: 'command', command: 'meu-hook', args: [] };

async function project(t: Parameters<typeof tempDir>[0], settings: unknown) {
  const root = await tempDir(t);
  await writeTree(root, { '.claude/settings.json': typeof settings === 'string' ? settings : JSON.stringify(settings) });
  return root;
}

test('Claude Code: o hook da fábrica do PreToolUse que cobre a ferramenta, com a pasta do projeto e a entrada do evento', async (t) => {
  const root = await project(t, { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [MINE] }, { matcher: 'Skill|mcp__jira__.*', hooks: [MINE, FACTORY] }] } });
  const probe = provider.toolHookProbe(root, TOOL, 'sessao-x')!;
  assert.equal(probe.command, 'node', 'the factory hook, not the first of the entry');
  assert.deepEqual(probe.args, [`${root}/.claude/factory/hooks.mjs`, 'pre-tool-use']);
  assert.deepEqual(JSON.parse(probe.input), { session_id: 'sessao-x', hook_event_name: 'PreToolUse', cwd: root, tool_name: TOOL, tool_input: {} });
});

test('Claude Code: a pasta do projeto entra também no command', async (t) => {
  const wrapper = { type: 'command', command: '${CLAUDE_PROJECT_DIR}/.claude/factory/hooks/run.cmd', args: [] };
  const root = await project(t, { hooks: { PreToolUse: [{ hooks: [wrapper] }] } });
  assert.equal(provider.toolHookProbe(root, TOOL, 's')!.command, `${root}/.claude/factory/hooks/run.cmd`);
  assert.equal(provider.settingsFile, '.claude/settings.json');
});

test('Claude Code: matcher que não cobre a ferramenta não conta; vazio e * cobrem tudo', async (t) => {
  assert.equal(provider.toolHookProbe(await project(t, { hooks: { PreToolUse: [{ matcher: 'Skill', hooks: [FACTORY] }] } }), TOOL, 's'), null);
  assert.equal(provider.toolHookProbe(await project(t, { hooks: { PreToolUse: [{ matcher: 'mcp__jira', hooks: [FACTORY] }] } }), TOOL, 's'), null, 'o matcher pega o nome inteiro');
  assert.equal(provider.toolHookProbe(await project(t, { hooks: { PreToolUse: [{ matcher: '(', hooks: [FACTORY] }] } }), TOOL, 's'), null, 'matcher inválido');
  for (const matcher of [undefined, '', '*']) assert.ok(provider.toolHookProbe(await project(t, { hooks: { PreToolUse: [{ matcher, hooks: [FACTORY] }] } }), TOOL, 's'), String(matcher));
});

test('Claude Code: sem settings.json, com null ou outro formato, ou sem o hook da fábrica, não há chamada', async (t) => {
  assert.equal(provider.toolHookProbe(await tempDir(t), TOOL, 's'), null);
  for (const settings of ['null', '[]', '{ "hooks": null }', '{ "hooks": { "PreToolUse": {} } }', '{ "hooks": { "PreToolUse": [null, { "hooks": null }] } }', 'não é JSON']) {
    assert.equal(provider.toolHookProbe(await project(t, settings), TOOL, 's'), null, settings);
  }
  assert.equal(provider.toolHookProbe(await project(t, { hooks: { PreToolUse: [{ hooks: [MINE] }] } }), TOOL, 's'), null);
});

test('Claude Code: recusa é deny com saída 0, ou saída 2; deny com saída 1 não bloqueia', () => {
  const deny = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' } });
  assert.equal(provider.refused({ status: 0, stdout: deny }), true);
  assert.equal(provider.refused({ status: 2, stdout: '' }), true);
  assert.equal(provider.refused({ status: 1, stdout: deny }), false);
  assert.equal(provider.refused({ status: null, stdout: deny }), false);
  assert.equal(provider.refused({ status: 0, stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: 'ask' } }) }), false);
  assert.equal(provider.refused({ status: 0, stdout: 'null' }), false);
});

test('Claude Code: the factory hook at session start, if the matcher catches a new session', async (t) => {
  const root = await project(t, { hooks: { SessionStart: [{ matcher: 'compact', hooks: [MINE] }, { matcher: 'startup|resume|clear', hooks: [MINE, SESSION] }] } });
  const probe = provider.sessionHookProbe(root, 'doctor')!;
  assert.deepEqual([probe.command, ...probe.args], ['node', `${root}/.claude/factory/hooks.mjs`, 'session-start']);
  assert.deepEqual(JSON.parse(probe.input), { session_id: 'doctor', hook_event_name: 'SessionStart', cwd: root, source: 'startup' });
  assert.equal(provider.sessionHookProbe(await project(t, { hooks: { SessionStart: [{ matcher: 'compact', hooks: [SESSION] }] } }), 'd'), null);
  assert.equal(provider.sessionHookProbe(await project(t, { hooks: { PreToolUse: [{ hooks: [FACTORY] }] } }), 'd'), null);
});

test('Claude Code: before 2.1.295, a hook that cannot start does not block (fails open)', () => {
  assert.deepEqual(provider.versionCommand, { command: 'claude', args: ['--version'] });
  assert.match(provider.versionGap('2.1.294 (Claude Code)')!, /Claude Code 2\.1\.294 is older than 2\.1\.295/);
  assert.equal(provider.versionGap('2.1.295 (Claude Code)'), null);
  assert.equal(provider.versionGap('2.10.0 (Claude Code)'), null);
  assert.equal(provider.versionGap('no version'), null, 'output that cannot be read is no warning');
  setLocale('pt-BR');
  try {
    assert.match(provider.versionGap('1.0.0')!, /o Claude Code 1\.0\.0 é mais antigo que o 2\.1\.295/);
  } finally {
    setLocale('en');
  }
});

test('Claude Code: a denied command matches the program that runs, by path, with .exe and through another program; not a text that quotes it', () => {
  const rules = getProvider().shellDenyRules(['gh issue', 'gh api']);
  const glob = (rule: string) => new RegExp(`^${rule.replace(/[.\\/()|$^+?{}[\]]/g, (c) => `\\${c}`).replaceAll('*', '[^]*')}$`);
  for (const tool of ['Bash', 'PowerShell']) {
    const globs = rules.filter((r) => r.startsWith(`${tool}(`)).map((r) => glob(r.slice(tool.length + 1, -1)));
    const matches = (cmd: string) => globs.some((g) => g.test(cmd));
    // One subcommand each: Claude Code splits `a && b`, `a | b` and `$(a)` and drops `FOO=1` and `timeout 5` before it compares.
    for (const cmd of ['gh issue create --title x', 'gh issue edit 83 --body x', 'gh api repos/o/r/issues', 'gh.exe issue edit 1', '/usr/bin/gh issue comment 1', '~/bin/gh issue list', './gh issue list',
      'C:\\tools\\gh.exe issue edit 1', 'C:/tools/gh.exe issue edit 1', '"C:\\Program Files\\GitHub CLI\\gh.exe" issue edit 1', '& "C:\\Program Files\\GitHub CLI\\gh.exe" issue edit 1',
      'cmd /c gh issue list', 'cmd.exe /c gh issue list', 'bash -c "gh issue edit 83 --body x"', "sh -c 'gh issue edit 83 --body x'", '/bin/bash -c "cd x; gh api y"', 'pwsh -Command "gh issue list"',
      'xargs -n1 gh issue close', 'sudo gh issue list', 'env X=1 gh api x', 'find . -name x -exec gh issue close {} +',
      // PowerShell's call operator and eval, more programs that run another, and the runners by path.
      '& gh issue close 1', 'iex "gh issue close 1"', 'Invoke-Expression "gh api x"', 'watch -n5 gh issue list', 'setsid gh issue close 1', 'ionice -c3 gh api x', 'flock /tmp/l gh issue close 1',
      'nohup gh api x', '/usr/bin/env gh api x', '/usr/bin/sudo gh api x', 'C:\\Windows\\System32\\cmd.exe /c gh api x', 'C:/Windows/System32/cmd.exe /c gh api x', 'dash -c "gh api x"', 'wsl gh issue close 1',
      './scripts/gh issue list', '.\\gh.exe issue list']) assert.ok(matches(cmd), `${tool}: ${cmd}`);
    for (const cmd of ['git commit -m "fix(hooks): deny gh issue in a pipe"', 'git commit -m "docs: `gh api`"', 'gh pr comment 1 --body "usa gh api"', 'gh pr comment 1 --body-file x.md', 'gh pr view 118',
      'grep -rn "gh issue" src', "rg 'gh api' docs/", 'git commit -m "high issue count"', 'echo laugh issue', 'git commit -m "first line\n\ngh issue in the body"',
      // A script by its relative path that only quotes the text.
      './scripts/lint.sh "gh issue"', '..\\tools\\check.ps1 "gh api"']) assert.ok(!matches(cmd), `${tool}: ${cmd}`);
  }
});

test('Claude Code: the deny rules are the same, byte for byte, with the list of programs shared with the shell guard', () => {
  const rules = getProvider().shellDenyRules(['gh issue', 'gh api']);
  // Taken before the list moved to src/util/shell-runners.ts. Another program in the list changes both, and every generated settings file.
  assert.equal(rules.length, 696);
  assert.equal(sha256Text(rules.join('\n')), '08af3072e861c2b8190d219e1031854484cab41e45d7965a9fd3535e9f8058e1');
});

test('Claude Code: the MCP server of a session, by scope, with the variables filled in and the secrets listed', async (t) => {
  const root = await tempDir(t);
  const home = await tempDir(t);
  const env = { HOME: home, USERPROFILE: home, KEY: 'k-1' };
  const http = (url: string) => ({ type: 'http', url, headers: { Authorization: 'Bearer ${KEY}', 'X-Mode': '${MODE:-safe}' } });
  assert.equal(provider.mcpServer(root, 'gh', env), undefined);
  await writeTree(home, { '.claude.json': JSON.stringify({ mcpServers: { gh: http('https://user.example') } }) });
  assert.equal(provider.mcpServer(root, 'gh', env)!.http!.url, 'https://user.example');
  await writeTree(root, { '.mcp.json': JSON.stringify({ mcpServers: { gh: http('https://project.example/${GONE}') } }) });
  const server = provider.mcpServer(root, 'gh', env)!;
  assert.deepEqual([server.where, server.http, server.missing, server.hasKey], ['.mcp.json', { url: 'https://project.example/', headers: { Authorization: 'Bearer k-1', 'X-Mode': 'safe' } }, ['GONE'], true]);
  assert.ok(server.secrets.includes('k-1') && server.secrets.includes('Bearer k-1'));
  await writeTree(home, { '.claude.json': JSON.stringify({ projects: { [root]: { mcpServers: { gh: { command: 'local' } } } } }) });
  assert.deepEqual(provider.mcpServer(root, 'gh', env), { where: '~/.claude.json', hasKey: false, variables: [], missing: [], secrets: [] });
});

test('Claude Code: a variable the session sends empty to a remote server is reported, set or not', async (t) => {
  setLocale('en');
  const root = await tempDir(t);
  const home = await tempDir(t);
  const held = async (name: string, env: NodeJS.ProcessEnv = {}) => {
    await writeTree(root, { '.mcp.json': JSON.stringify({ mcpServers: { gh: { type: 'http', url: 'https://x.example/mcp', headers: { Authorization: `Bearer \${${name}:-d}` } } } }) });
    return provider.mcpServer(root, 'gh', { HOME: home, USERPROFILE: home, [name]: 'v', ...env })!.withheld;
  };
  for (const name of ['NPM_TOKEN', 'ANTHROPIC_API_KEY', 'HTTPS_PROXY']) assert.equal((await held(name))?.certain, true, name);
  for (const name of ['AWS_SECRET_ACCESS_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'HTTP_PROXY']) assert.equal((await held(name))?.certain, false, name);
  for (const name of ['GITHUB_MCP_TOKEN', 'API_KEY', 'ANTHROPIC_BASE_URL']) assert.equal(await held(name), undefined, name);

  const scrub = { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' };
  for (const name of ['GITHUB_MCP_TOKEN', 'ACME_MCP_KEY']) assert.match((await held(name, scrub))!.reason, new RegExp(`may send ${name} empty`));
  assert.equal((await held('PLAIN', { ...scrub, PLAIN: FAKE_GITHUB_TOKEN }))?.certain, false, 'the scrub also goes by the value');
  for (const name of ['GITHUB_TOKEN', 'PLAIN']) assert.equal(await held(name, scrub), undefined, name);
  assert.equal(await held('ACME_MCP_KEY', { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '0' }), undefined);
  await writeTree(root, { '.claude/settings.local.json': JSON.stringify({ env: scrub }) });
  assert.ok(await held('ACME_MCP_KEY'), 'the scrub may come from a settings file');
});

test('Claude Code: a variable set to an empty text does not take the default', async (t) => {
  const root = await tempDir(t);
  await writeTree(root, { '.mcp.json': JSON.stringify({ mcpServers: { gh: { type: 'http', url: 'https://${HOST:-d.example}/mcp' } } }) });
  const server = (env: NodeJS.ProcessEnv) => provider.mcpServer(root, 'gh', { HOME: root, USERPROFILE: root, ...env })!;
  assert.deepEqual([server({}).http!.url, server({}).missing], ['https://d.example/mcp', []]);
  assert.deepEqual(server({ HOST: '' }).missing, ['HOST']);
});
