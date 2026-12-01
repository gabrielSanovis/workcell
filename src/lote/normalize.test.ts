import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { powershell, powershellSkip } from '../testing/powershell.js';
import { normalizeText, textHash } from './normalize.js';

const CASES = ['  a\n\n b\tc  ', 'linha\r\ncom nbsp em', 'sem mudança', '\u0085próximo linha', ''];

test('normaliza como o Get-Normalized: espaços viram um e somem nas bordas', () => {
  assert.equal(normalizeText('  a\n\n b\tc  '), 'a b c');
  assert.equal(normalizeText('x  y'), 'x y');
  assert.equal(normalizeText('\u0085a '), 'a');
});

test('hash é o sha256 do texto normalizado em UTF-8, hexadecimal minúsculo', () => {
  assert.equal(textHash(' Ação\n'), createHash('sha256').update('Ação', 'utf8').digest('hex'));
  assert.match(textHash('x'), /^[0-9a-f]{64}$/);
});

test('mesmo resultado que o Get-Normalized do common.ps1', { skip: powershellSkip() }, () => {
  const script = `$ErrorActionPreference='Stop'; [Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false); [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
function Get-Normalized([string]$text) { return ($text -replace '\\s+', ' ').Trim() }
$items = [Console]::In.ReadToEnd() | ConvertFrom-Json
foreach ($i in $items) { [Console]::Out.WriteLine((ConvertTo-Json -Compress (Get-Normalized $i))) }`;
  const run = spawnSync(powershell()!, ['-NoProfile', '-NonInteractive', '-Command', script], { input: JSON.stringify(CASES), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const lines = run.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l) as string);
  assert.deepEqual(lines, CASES.map(normalizeText));
});
