import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseHtml } from '../lote/html.js';
import { jiraMarkdown } from './jira-markdown.js';
import { jira } from './jira.js';

/** Casos de ouro: cada `<caso>.html` com o Markdown esperado em `<caso>.md` (contracts/lote.md). */
const DIR = new URL('../../src/tracker/testdata/jira/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, DIR), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '');
const CASES = readdirSync(DIR)
  .filter((f) => f.endsWith('.html'))
  .map((f) => f.replace(/\.html$/, ''));

test('há um caso de ouro para cada linha do mapeamento', () => {
  assert.deepEqual(CASES.sort(), ['codigo', 'enfase', 'escape', 'link', 'listas', 'tabela', 'titulos']);
});

for (const name of CASES) {
  test(`caso de ouro: ${name}`, () => {
    const rendered = jiraMarkdown(parseHtml(read(`${name}.html`)));
    assert.deepEqual(rendered, { text: read(`${name}.md`) });
  });
}

test('determinismo: duas conversões do mesmo HTML dão o mesmo texto', () => {
  for (const name of CASES) {
    const source = read(`${name}.html`);
    assert.deepEqual(jiraMarkdown(parseHtml(source)), jiraMarkdown(parseHtml(source)));
  }
});

test('o que o mcp-atlassian estragaria não é coberto, com o motivo', () => {
  const cases: [string, RegExp][] = [
    ['<table><tr><th>a</th></tr><tr><td>x | y</td></tr></table>', /\| dentro de uma célula/],
    ['<table><tr><td>sem cabeçalho</td></tr></table>', /sem linha de cabeçalho/],
    ['<table><tr><th>a</th></tr><tr><td>um<br>dois</td></tr></table>', /quebra de linha dentro de uma célula/],
    ['<pre><code># comentário\nx = 1</code></pre>', /começa por #/],
    ['<pre><code>a\n  - item</code></pre>', /começa por -/],
    ['<pre><code>a\n* b</code></pre>', /começa por \*/],
    ['<p><code>a`b</code></p>', /crase/],
  ];
  for (const [html, reason] of cases) {
    const rendered = jiraMarkdown(parseHtml(html));
    assert.ok('notCovered' in rendered, html);
    assert.match(rendered.notCovered, reason);
  }
});

test('o adaptador do Jira usa o conversor e reconhece chaves de issue', () => {
  assert.deepEqual(jira.renderHtml(parseHtml('<p><strong>x</strong></p>')), { text: '**x**' });
  assert.match('DEMO-130', new RegExp(jira.keyPattern));
  assert.doesNotMatch('demo-130', new RegExp(jira.keyPattern));
  assert.equal(jira.issueUpdatedField, 'updated');
});
