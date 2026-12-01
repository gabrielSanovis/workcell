import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { hashDir, listFiles, sha256Text } from './hash.js';

test('texto: CRLF e LF dão o mesmo hash, e string e bytes UTF-8 também', () => {
  assert.equal(sha256Text('a\r\nb\n'), sha256Text('a\nb\n'));
  assert.equal(sha256Text(Buffer.from('ação\r\n', 'utf8')), sha256Text('ação\n'));
});

test('binário entra byte a byte: bytes diferentes nunca dão o mesmo hash', () => {
  assert.notEqual(sha256Text(Buffer.from([0x80])), sha256Text(Buffer.from([0x81])));
  assert.notEqual(sha256Text(Buffer.from([0x89, 0x50, 0x0d, 0x0a])), sha256Text(Buffer.from([0x89, 0x50, 0x0a])));
  assert.notEqual(sha256Text(Buffer.from([0x61, 0x00, 0x0d, 0x0a])), sha256Text(Buffer.from([0x61, 0x00, 0x0a])));
});

test('pasta: ordem estável, sem ocultos nem node_modules, e o conteúdo binário conta', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hash-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'b'), { recursive: true });
  await mkdir(join(root, '.git'));
  await mkdir(join(root, 'node_modules'));
  await writeFile(join(root, 'b', 'z.txt'), 'z\r\n');
  await writeFile(join(root, 'a.png'), Buffer.from([0x89, 0x50, 0x0d, 0x0a]));
  await writeFile(join(root, '.git', 'HEAD'), 'x');
  await writeFile(join(root, 'node_modules', 'm.js'), 'x');
  assert.deepEqual(await listFiles(root), ['a.png', 'b/z.txt']);
  const before = await hashDir(root);
  await writeFile(join(root, 'b', 'z.txt'), 'z\n');
  assert.equal(await hashDir(root), before, 'só o fim de linha do texto mudou');
  await writeFile(join(root, 'a.png'), Buffer.from([0x89, 0x50, 0x0a]));
  assert.notEqual(await hashDir(root), before, 'o binário mudou');
});
