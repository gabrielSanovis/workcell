import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { ExternalError } from '../preset/resolve.js';
import { fakeGit, packFixture, tempDir, writeTree } from '../testing/fixtures.js';
import { sha256Text } from '../util/hash.js';
import { fetchPack, indexSkills, resolveClosure, vendorFiles } from './packs.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

const SOURCE = { source: 'https://example.invalid/skills', ref: 'v1.0.0', exclude: ['setup'] };

test('clona a tag no cache uma vez e reusa o cache depois', async (t) => {
  const cacheDir = await tempDir(t);
  const { git, calls } = fakeGit();
  const first = await fetchPack('exemplo', SOURCE, { git, cacheDir });
  assert.equal(first.commit, 'c0ffee0000000000000000000000000000000000');
  const origin = createHash('sha256').update(SOURCE.source).digest('hex').slice(0, 16);
  assert.equal(first.dir, join(cacheDir, 'exemplo', origin, 'v1.0.0'));
  assert.deepEqual(calls[0]?.args, ['clone', '--quiet', '--depth', '1', '--branch', 'v1.0.0', '--', 'https://example.invalid/skills', first.dir]);
  const again = await fetchPack('exemplo', SOURCE, { git, cacheDir });
  assert.deepEqual(again, first);
  assert.deepEqual(calls.map((c) => c.args[0]), ['clone', 'rev-parse', 'rev-parse']);
});

test('falha do git vira dependência externa', async (t) => {
  const cacheDir = await tempDir(t);
  const git = async () => {
    throw new Error('sem rede');
  };
  await assert.rejects(fetchPack('exemplo', SOURCE, { git, cacheDir }), (e: unknown) => e instanceof ExternalError && /sem rede/.test(e.message));
});

test('índice pelo nome do cabeçalho e dependências citadas no texto', async (t) => {
  const dir = await tempDir(t);
  await writeTree(dir, packFixture());
  const index = await indexSkills(dir);
  assert.equal(index.get('entrevista'), 'skills/produtividade/entrevista');
  assert.equal(index.size, 6);
  assert.deepEqual(await resolveClosure(dir, index, ['entrevista', 'fatiador'], ['setup']), {
    skills: ['entrevista', 'fatiador', 'perguntas', 'pesquisa'],
    missing: [],
  });
  assert.deepEqual(await resolveClosure(dir, index, ['fatiador'], []), { skills: ['fatiador', 'pesquisa', 'setup'], missing: [] });
});

test('skill renomeada ou removida aparece como faltando', async (t) => {
  const dir = await tempDir(t);
  await writeTree(dir, packFixture());
  const closure = await resolveClosure(dir, await indexSkills(dir), ['entrevista', 'sumiu'], []);
  assert.deepEqual(closure.missing, ['sumiu']);
  assert.deepEqual(closure.skills, ['entrevista', 'perguntas']);
});

test('sem name no cabeçalho, vale o nome da pasta; nome repetido é erro', async (t) => {
  const dir = await tempDir(t);
  await writeTree(dir, { 'skills/a/sem-nome/SKILL.md': 'Sem cabeçalho.\n', 'skills/a/outra/SKILL.md': '---\ndescription: x\n---\n' });
  assert.deepEqual([...(await indexSkills(dir)).keys()].sort(), ['outra', 'sem-nome']);
  await writeTree(dir, { 'skills/b/sem-nome/SKILL.md': 'Repetida.\n' });
  await assert.rejects(indexSkills(dir), ExternalError);
});

test('cópia sem alteração, com a licença do pacote e sha256 por arquivo', async (t) => {
  const dir = await tempDir(t);
  const pack = packFixture();
  await writeTree(dir, { ...pack, 'skills/produtividade/perguntas/LICENSE': 'Licença própria\n' });
  const files = await vendorFiles(dir, await indexSkills(dir), ['entrevista', 'perguntas']);
  assert.deepEqual(files.map((f) => f.path), ['entrevista/LICENSE', 'entrevista/SKILL.md', 'perguntas/FORMATO.md', 'perguntas/LICENSE', 'perguntas/SKILL.md']);
  const byPath = new Map(files.map((f) => [f.path, f.content.toString('utf8')]));
  assert.equal(byPath.get('entrevista/SKILL.md'), pack['skills/produtividade/entrevista/SKILL.md']);
  assert.equal(byPath.get('entrevista/LICENSE'), pack.LICENSE);
  assert.equal(byPath.get('perguntas/LICENSE'), 'Licença própria\n');
  assert.equal(sha256Text(files[1]!.content), sha256Text(pack['skills/produtividade/entrevista/SKILL.md']!));
});

test('pacote sem licença copia só as skills', async (t) => {
  const dir = await tempDir(t);
  const pack = packFixture();
  delete pack.LICENSE;
  await writeTree(dir, pack);
  const files = await vendorFiles(dir, await indexSkills(dir), ['pesquisa']);
  assert.deepEqual(files.map((f) => f.path), ['pesquisa/SKILL.md']);
});

test('mesmo apelido e mesma tag com origens diferentes: cada uma tem o seu clone no cache', async (t) => {
  const cacheDir = await tempDir(t);
  const { git, calls } = fakeGit();
  const a = await fetchPack('skills', { source: 'https://example.invalid/a/skills', ref: 'v1.0.0', exclude: [] }, { git, cacheDir });
  const b = await fetchPack('skills', { source: 'https://example.invalid/b/skills', ref: 'v1.0.0', exclude: [] }, { git, cacheDir });
  assert.notEqual(a.dir, b.dir);
  assert.equal(calls.filter((c) => c.args[0] === 'clone').length, 2);
});

test('skill com nome que vira caminho fora da pasta é recusada', async (t) => {
  for (const name of ['../../.git/hooks', '../fora', 'a/b', '..']) {
    const dir = await tempDir(t);
    await writeTree(dir, { 'skills/x/SKILL.md': `---
name: ${JSON.stringify(name)}
---
Texto.
` });
    await assert.rejects(indexSkills(dir), (e: unknown) => e instanceof ExternalError && /nome inválido/.test(e.message), name);
  }
});
