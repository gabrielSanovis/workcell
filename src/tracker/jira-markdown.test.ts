import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseHtml } from '../lote/html.js';
import { jiraMarkdown, jiraPlainWiki } from './jira-markdown.js';
import { jira } from './jira.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

/** Casos de ouro: cada `<caso>.html` com o Markdown esperado em `<caso>.md` (contracts/lote.md). */
const DIR = new URL('../../src/tracker/testdata/jira/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, DIR), 'utf8').replace(/\r\n/g, '\n').replace(/\n$/, '');
const CASES = readdirSync(DIR)
  .filter((f) => f.endsWith('.html'))
  .map((f) => f.replace(/\.html$/, ''));

test('há um caso de ouro para cada linha do mapeamento', () => {
  assert.deepEqual(CASES.sort(), ['codigo', 'enfase', 'escape', 'link', 'listas', 'tabela', 'titulos', 'wiki']);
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
    ['<table><thead><tr><th>a</th></tr><tr><th>b</th></tr></thead><tbody><tr><td>x</td></tr></tbody></table>', /mais de uma linha de cabeçalho/],
    ['<p><code>a`b</code></p>', /crase/],
    ['<p><code></code></p>', /vazio/],
    ['<p><code>{x}</code></p>', /macro/],
    ['<pre><code>```\nx</code></pre>', /três crases/],
    // O servidor faz par de ênfase com qualquer * ou _ da linha, sem respeitar escape.
    ['<p>arquivos *.log e *.tmp</p>', /\* fora de código/],
    ['<p>**x**</p>', /\* fora de código/],
    ['<p>um * e <strong>forte</strong></p>', /\* fora de código/],
    ['<p>a_b c_d e <em>ênfase</em></p>', /dois ou mais _/],
    // <...> vira link, mesmo com o > longe.
    ['<p>Rode com &lt;arquivo&gt;</p>', /< e depois >/],
    ['<p>a &lt; b</p><p>c &gt; d</p>', /< e depois >/],
    ['<p>veja](https://x.com)</p>', /\]\(/],
    ['<p>caminho C:\\pasta</p>', /\\ fora de código/],
    ['<p>use `npm`</p>', /crase fora de código/],
    // Começos de linha que viram título ou lista no servidor ou no Jira.
    ['<p>Resumo<br>===</p>', /só com = ou -/],
    ['<p>Resumo<br>---</p>', /só com = ou -/],
    ['<p>a<br>1. b</p>', /número e ponto/],
    ['<p>h1. Grande</p>', /h1\. a h6\./],
    ['<h2>a<br># b</h2>', /título com quebra de linha/],
    // Link: o servidor corta o endereço no primeiro ), e | é separador do wiki.
    ['<p><a href="https://pt.wikipedia.org/wiki/Jira_(software)">Jira</a></p>', /endereço/],
    ['<p><a href="https://x.com/a">a|b</a></p>', /no texto/],
    ['<p>Atenção!<a href="https://x.com">x</a></p>', /imagem/],
    ['<ul><li>a<ol><li>b</li></ol></li></ul>', /lista numerada dentro de lista com marcador/],
    ['<p>pre<em>fixo</em></p>', /meio de uma palavra/],
    ['<p><em><strong>x</strong></em></p>', /mesma borda/],
  ];
  for (const [html, reason] of cases) {
    const rendered = jiraMarkdown(parseHtml(html));
    assert.ok('notCovered' in rendered, `${html} → ${JSON.stringify(rendered)}`);
    assert.match(rendered.notCovered, reason, html);
  }
});

test('o espaço da borda de dentro do negrito vai para fora, sem dobrar', () => {
  assert.deepEqual(jiraMarkdown(parseHtml('<p><strong>Rótulo: </strong>valor</p>')), { text: '**Rótulo:** valor' });
  assert.deepEqual(jiraMarkdown(parseHtml('<p>a <strong> b </strong> c</p>')), { text: 'a **b** c' });
});

test('- ou + depois de <br> não vira item de lista: o começo da linha leva escape', () => {
  assert.deepEqual(jiraMarkdown(parseHtml('<p>Passos:<br>\n- abrir<br>\n- fechar</p>')), { text: 'Passos:\n \\- abrir\n \\- fechar' });
  assert.deepEqual(jiraMarkdown(parseHtml('<p>Total:<br>\n+ 10</p>')), { text: 'Total:\n \\+ 10' });
  assert.deepEqual(jiraMarkdown(parseHtml('<ul><li>x<br> - y</li></ul>')), { text: '- x\n   \\- y' });
});

test('tabela: o par de * e _ vale na linha inteira, como no servidor', () => {
  for (const html of [
    '<table><tr><th>a</th><th>b</th></tr><tr><td>1 * 2</td><td>3 * 4</td></tr></table>',
    '<table><tr><th>a</th><th>b</th></tr><tr><td>1 * 2</td><td><strong>x</strong></td></tr></table>',
    '<table><tr><th>x * y</th><th>z * w</th></tr><tr><td>1</td><td>2</td></tr></table>',
  ]) {
    const rendered = jiraMarkdown(parseHtml(html));
    assert.ok('notCovered' in rendered && /\* fora de código/.test(rendered.notCovered), html);
  }
  assert.deepEqual(jiraMarkdown(parseHtml('<table><tr><th>a</th><th>b</th></tr><tr><td>1 * 2</td><td>3</td></tr></table>')), { text: '| a | b |\n|---|---|\n| 1 \\* 2 | 3 |' });
});

test('bloco de código com #, - ou * no começo da linha passa: o servidor o separa antes de converter', () => {
  assert.deepEqual(jiraMarkdown(parseHtml('<pre><code># comentário\n- item\n* b</code></pre>')), { text: '```\n# comentário\n- item\n* b\n```' });
});

test('comentário de link vai em wiki markup puro: texto com escape, formatação não é coberta', () => {
  assert.deepEqual(jiraPlainWiki(parseHtml('<p>bloqueia -legado- e {x}</p><p>a<br>b</p>')), { text: 'bloqueia \\-legado\\- e \\{x\\}\n\na\nb' });
  const formatted = jiraPlainWiki(parseHtml('<p><strong>x</strong></p>'));
  assert.ok('notCovered' in formatted && /sem conversão/.test(formatted.notCovered));
  assert.deepEqual(jira.renderHtml(parseHtml('<p><strong>x</strong></p>'), { op: 'add_comment', field: 'comment' }), { text: '**x**' });
  assert.ok('notCovered' in jira.renderHtml(parseHtml('<p><strong>x</strong></p>'), { op: 'link_issues', field: 'comment' }));
});

test('o adaptador do Jira usa o conversor e reconhece chaves de issue', () => {
  assert.deepEqual(jira.renderHtml(parseHtml('<p><strong>x</strong></p>')), { text: '**x**' });
  assert.match('DEMO-130', new RegExp(jira.keyPattern));
  assert.doesNotMatch('demo-130', new RegExp(jira.keyPattern));
  assert.equal(jira.issueUpdatedField, 'updated');
});
