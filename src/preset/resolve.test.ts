import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { miniPreset, tempDir, writeTree } from '../testing/fixtures.js';
import { hashDir, listFiles, sha256Text } from '../util/hash.js';
import { ExternalError, LocalPresetMissing, parsePresetSource, resolvePreset } from './resolve.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

test('as três formas de preset.uses', () => {
  assert.deepEqual(parsePresetSource('./factory/preset'), { kind: 'local', path: './factory/preset' });
  assert.deepEqual(parsePresetSource('../presets/x'), { kind: 'local', path: '../presets/x' });
  assert.deepEqual(parsePresetSource('@acme/factory-preset@1.0.0'), {
    kind: 'feed',
    name: '@acme/factory-preset',
    version: '1.0.0',
  });
  assert.deepEqual(parsePresetSource('git+https://github.com/acme/repo#v1.0.0'), {
    kind: 'git',
    url: 'https://github.com/acme/repo',
    ref: 'v1.0.0',
  });
  for (const ruim of ['preset', '@acme/x@^1.0.0', 'git+http://x#v1', 'git+https://x', '/abs/path']) {
    assert.equal(parsePresetSource(ruim), undefined, ruim);
  }
});

test('pasta local resolve relativo à raiz do projeto, com sha256 do conteúdo', async (t) => {
  const root = await tempDir(t);
  await writeTree(join(root, 'factory/preset'), miniPreset());
  const r = await resolvePreset('./factory/preset', root);
  assert.equal(r.dir, join(root, 'factory/preset'));
  assert.equal(r.label, 'factory/preset');
  assert.equal(r.resolved, 'file:factory/preset');
  assert.match(r.sha256, /^[0-9a-f]{64}$/);
});

test('sha256 da pasta estável: fim de linha, ocultos e node_modules não contam; conteúdo conta', async (t) => {
  const a = await tempDir(t);
  const b = await tempDir(t);
  await writeTree(a, { 'z.md': 'linha\nfim\n', 'x/y.md': 'a\n' });
  await writeTree(b, { 'x/y.md': 'a\r\n', 'z.md': 'linha\r\nfim\r\n', '.npmrc': 'x', 'node_modules/p/i.js': '1' });
  assert.equal(await hashDir(a), await hashDir(b));
  assert.deepEqual(await listFiles(b), ['x/y.md', 'z.md']);
  await writeTree(b, { 'z.md': 'linha\nmudou\n' });
  assert.notEqual(await hashDir(a), await hashDir(b));
  assert.equal(sha256Text('a\r\n'), sha256Text(Buffer.from('a\n')));
});

test('pasta local ausente', async (t) => {
  const root = await tempDir(t);
  await assert.rejects(resolvePreset('./nao-existe', root), LocalPresetMissing);
});

test('feed e git sem buscador são dependência externa; com buscador, usam a pasta devolvida', async (t) => {
  const root = await tempDir(t);
  await assert.rejects(resolvePreset('@acme/factory-preset@1.0.0', root), ExternalError);
  await assert.rejects(resolvePreset('git+https://x/y#v1', root), ExternalError);
  await assert.rejects(resolvePreset('qualquer', root), /preset.uses inválido/);
  const dir = await tempDir(t);
  await writeTree(dir, miniPreset());
  const feed = await resolvePreset('@acme/p@1.0.0', root, { feed: async () => dir });
  assert.equal(feed.dir, dir);
  assert.equal(feed.label, '@acme/p@1.0.0');
  assert.equal(feed.resolved, '@acme/p@1.0.0');
  const git = await resolvePreset('git+https://x/y#v1', root, { git: async () => dir });
  assert.equal(git.sha256, feed.sha256);
});
