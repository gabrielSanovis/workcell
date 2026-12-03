import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateHooks, preToolUseMatcher, statusLineCommand } from './hooks.js';

test('cinco scripts com BOM, cabeçalho de gerado e as funções comuns', () => {
  const files = generateHooks();
  assert.deepEqual(files.map((f) => f.path), [
    '.claude/factory/hooks/pre-tool-use.ps1',
    '.claude/factory/hooks/post-tool-use.ps1',
    '.claude/factory/hooks/session-start.ps1',
    '.claude/factory/hooks/stop.ps1',
    '.claude/factory/statusline.ps1',
  ]);
  for (const f of files) {
    assert.ok(f.content.startsWith('﻿# gerado pelo workcell apply a partir de factory/factory.yaml; não edite\n'), f.path);
    assert.match(f.content, /function Read-HookInput/);
    assert.ok(!f.content.includes('\r'), f.path);
    assert.equal(f.content.indexOf('﻿', 1), -1, f.path);
  }
  assert.match(files[0]!.content, /permissionDecision = 'ask'/);
});

test('linha de status acha a raiz do repositório, sem $ nem aspas duplas por dentro', () => {
  const command = statusLineCommand();
  assert.equal(command, `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& (Join-Path (git rev-parse --show-toplevel) '.claude/factory/statusline.ps1')"`);
  const inner = command.slice(command.indexOf('"') + 1, -1);
  assert.ok(!inner.includes('$') && !inner.includes('"'), 'Git Bash e PowerShell passam o comando igual');
});

test('matcher do PreToolUse limpa o nome do servidor', () => {
  assert.equal(preToolUseMatcher('mcp-atlassian'), 'Skill|Agent|Task|mcp__mcp-atlassian__.*|mcp__factory-board__record_batch|mcp__factory-board__verdict');
  assert.equal(preToolUseMatcher('a.b|c'), 'Skill|Agent|Task|mcp__abc__.*|mcp__factory-board__record_batch|mcp__factory-board__verdict');
});
