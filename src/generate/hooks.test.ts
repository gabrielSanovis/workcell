import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateHooks, hookSettings, preToolUseMatcher, statusLineCommand } from './hooks.js';

test('um bundle só dos hooks, em Node, com o cabeçalho de gerado e sem o servidor MCP', () => {
  const files = generateHooks();
  assert.deepEqual(files.map((f) => f.path), ['.claude/factory/hooks.mjs']);
  const content = files[0]!.content;
  assert.ok(content.startsWith('// gerado pelo workcell apply; não edite\n'));
  assert.doesNotMatch(content, /McpServer|modelcontextprotocol/, 'o SDK do MCP fica no board.mjs');
});

test('hooks em forma exec com node, nos três sistemas; só o PreToolUse recusa quando o hook não começa', () => {
  const items = hookSettings('mcp-atlassian', 'factory-inspector-');
  const hooks = Object.fromEntries(items.filter((i) => i.kind === 'factoryHook').map((i) => [i.path[1], (i.value as { hooks: Record<string, unknown>[] }).hooks[0]!]));
  for (const [event, hook] of Object.entries(hooks)) {
    assert.equal(hook.command, 'node', event);
    assert.equal((hook.args as string[])[0], '${CLAUDE_PROJECT_DIR}/.claude/factory/hooks.mjs', event);
  }
  assert.deepEqual(hooks.PreToolUse!.args, ['${CLAUDE_PROJECT_DIR}/.claude/factory/hooks.mjs', 'pre-tool-use']);
  assert.equal(hooks.PreToolUse!.onFailure, 'block');
  assert.deepEqual(Object.entries(hooks).filter(([, h]) => h.onFailure).map(([e]) => e), ['PreToolUse'], 'sem Node, o resto do Claude Code segue');
  assert.deepEqual(hooks.SessionStart!.args, ['${CLAUDE_PROJECT_DIR}/.claude/factory/hooks.mjs', 'session-start']);
});

test('linha de status pelo node, com a raiz do repositório do mesmo jeito em sh, Git Bash e PowerShell', () => {
  assert.equal(statusLineCommand(), 'node "$(git rev-parse --show-toplevel)/.claude/factory/hooks.mjs" statusline');
});

test('matcher do PreToolUse limpa o nome do servidor', () => {
  assert.equal(preToolUseMatcher('mcp-atlassian'), 'Skill|Agent|Task|mcp__mcp-atlassian__.*|mcp__factory-board__record_batch|mcp__factory-board__verdict');
  assert.equal(preToolUseMatcher('a.b|c'), 'Skill|Agent|Task|mcp__abc__.*|mcp__factory-board__record_batch|mcp__factory-board__verdict');
});
