import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tempDir, writeTree } from '../testing/fixtures.js';
import { getProvider } from './registry.js';

const provider = getProvider();

test('Claude Code: o hook antes da ferramenta é o PreToolUse da fábrica no settings.json, com a pasta do projeto', async (t) => {
  const root = await tempDir(t);
  const settings = {
    hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'meu-hook', args: [] }] },
        { matcher: 'Skill', hooks: [{ type: 'command', command: 'powershell.exe', args: ['-File', '${CLAUDE_PROJECT_DIR}/.claude/factory/hooks/pre-tool-use.ps1'] }] },
      ],
    },
  };
  await writeTree(root, { '.claude/settings.json': JSON.stringify(settings) });
  assert.deepEqual(provider.hookCommand(root, 'antes-da-ferramenta'), { command: 'powershell.exe', args: ['-File', `${root}/.claude/factory/hooks/pre-tool-use.ps1`] });
});

test('Claude Code: sem settings.json ou sem o hook da fábrica, não há comando', async (t) => {
  const root = await tempDir(t);
  assert.equal(provider.hookCommand(root, 'antes-da-ferramenta'), null);
  await writeTree(root, { '.claude/settings.json': '{ "hooks": { "PreToolUse": [{ "hooks": [{ "type": "command", "command": "meu-hook", "args": [] }] }] } }' });
  assert.equal(provider.hookCommand(root, 'antes-da-ferramenta'), null);
});

test('Claude Code: os hooks gerados só rodam no Windows', () => {
  assert.equal(provider.platformGap('win32'), null);
  for (const platform of ['linux', 'darwin'] as const) assert.match(provider.platformGap(platform)!, /powershell\.exe .* só existe no Windows.*issue #48/);
});
