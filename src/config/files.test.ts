import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FileFormatError, normalizeEol, parseFrontmatter, parseYamlText } from './files.js';
import { setLocale } from '../i18n/index.js';

// Estes testes conferem o texto em português (o das fábricas que já existiam).
setLocale('pt-BR');

test('lê YAML', () => {
  assert.deepEqual(parseYamlText('a: 1\nb: [x, y]\n', 'f.yaml'), { a: 1, b: ['x', 'y'] });
});

test('erro de sintaxe aponta a linha', () => {
  assert.throws(
    () => parseYamlText('a: 1\nb: [x\nc: 2\n', 'f.yaml'),
    (e: unknown) => e instanceof FileFormatError && e.file === 'f.yaml' && typeof e.line === 'number' && /linha/.test(e.message),
  );
});

test('chave repetida é erro', () => {
  assert.throws(() => parseYamlText('a: 1\na: 2\n', 'f.yaml'), FileFormatError);
});

test('Markdown com cabeçalho: dados e corpo preservado', () => {
  const md = parseFrontmatter('---\nid: refinar\nwrites: [add_comment]\n---\n\nCorpo\n\n- item\n', 's.md');
  assert.deepEqual(md.data, { id: 'refinar', writes: ['add_comment'] });
  assert.equal(md.body, 'Corpo\n\n- item\n');
});

test('fim de linha \\r\\n e \\n dão o mesmo resultado', () => {
  const lf = parseFrontmatter('---\nid: a\n---\nCorpo\nlinha\n', 's.md');
  const crlf = parseFrontmatter('---\r\nid: a\r\n---\r\nCorpo\r\nlinha\r\n', 's.md');
  assert.deepEqual(crlf, lf);
  assert.equal(normalizeEol('a\r\nb\rc\n'), 'a\nb\nc\n');
});

test('cabeçalho que fecha no fim do arquivo tem corpo vazio', () => {
  assert.deepEqual(parseFrontmatter('---\nid: a\n---', 's.md'), { data: { id: 'a' }, body: '' });
});

test('sem cabeçalho ou sem fechamento é erro', () => {
  assert.throws(() => parseFrontmatter('id: a\n', 's.md'), FileFormatError);
  assert.throws(() => parseFrontmatter('---\nid: a\n', 's.md'), FileFormatError);
  assert.throws(() => parseFrontmatter('---\nid: a\n---x\n', 's.md'), FileFormatError);
});

test('erro de sintaxe no cabeçalho conta a linha do arquivo', () => {
  assert.throws(
    () => parseFrontmatter('---\nid: a\nb: [x\n---\n', 's.md'),
    (e: unknown) => e instanceof FileFormatError && (e.line ?? 0) >= 2,
  );
});
