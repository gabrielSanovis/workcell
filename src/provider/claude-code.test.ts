import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tempDir, writeTree } from '../testing/fixtures.js';
import { setLocale } from '../i18n/index.js';
import { getProvider } from './registry.js';

const provider = getProvider();
const TOOL = 'mcp__jira__create_issue';
const FACTORY = { type: 'command', command: 'powershell.exe', args: ['-File', '${CLAUDE_PROJECT_DIR}/.claude/factory/hooks/pre-tool-use.ps1'] };
const MINE = { type: 'command', command: 'meu-hook', args: [] };

async function project(t: Parameters<typeof tempDir>[0], settings: unknown) {
  const root = await tempDir(t);
  await writeTree(root, { '.claude/settings.json': typeof settings === 'string' ? settings : JSON.stringify(settings) });
  return root;
}

test('Claude Code: o hook da fábrica do PreToolUse que cobre a ferramenta, com a pasta do projeto e a entrada do evento', async (t) => {
  const root = await project(t, { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [MINE] }, { matcher: 'Skill|mcp__jira__.*', hooks: [MINE, FACTORY] }] } });
  const probe = provider.toolHookProbe(root, TOOL, 'sessao-x')!;
  assert.equal(probe.command, 'powershell.exe', 'o hook da fábrica, não o primeiro da entrada');
  assert.deepEqual(probe.args, ['-File', `${root}/.claude/factory/hooks/pre-tool-use.ps1`]);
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

test('Claude Code: os hooks gerados só rodam no Windows', () => {
  assert.equal(provider.platformGap('win32'), null);
  for (const platform of ['linux', 'darwin'] as const) assert.match(provider.platformGap(platform)!, /powershell\.exe .* only exists on Windows.*issue #48/);
  setLocale('pt-BR');
  try {
    assert.match(provider.platformGap('linux')!, /powershell\.exe .* só existe no Windows.*issue #48/);
  } finally {
    setLocale('en');
  }
});
