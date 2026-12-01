import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { insideRoot, isSafeRelative } from './paths.js';

test('caminho relativo seguro: com /, sem .., barra invertida, unidade ou barra no começo', () => {
  for (const ok of ['.claude/skills/a/SKILL.md', 'docs/agents/x.md', 'a']) assert.equal(isSafeRelative(ok), true, ok);
  for (const bad of ['', '../x', 'a/../../x', 'a/./b', 'a//b', '/etc/x', 'C:/x', 'D:x', 'a\\b']) assert.equal(isSafeRelative(bad), false, bad);
});

test('dentro da raiz: confere o caminho resolvido, inclusive D:x no Windows', () => {
  const root = resolve('/tmp', 'raiz');
  assert.equal(insideRoot(root, 'a/b.txt'), join(root, 'a', 'b.txt'));
  for (const bad of ['../fora.txt', 'a/../../fora', '/etc/passwd', '.']) assert.equal(insideRoot(root, bad), undefined, bad);
  if (process.platform === 'win32') assert.equal(insideRoot('C:\\raiz', 'D:foo'), undefined);
});
