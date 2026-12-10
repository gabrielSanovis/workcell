import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LoteError, parseHtml } from './html.js';
import { toHtml } from './serialize.js';
import { setLocale } from '../i18n/locale.js';

setLocale('pt-BR');

function rejects(source: string, markup: string | RegExp, line?: number) {
  assert.throws(
    () => parseHtml(source),
    (e: unknown) => {
      assert.ok(e instanceof LoteError, String(e));
      if (typeof markup === 'string') assert.equal(e.markup, markup, e.message);
      else assert.match(e.message, markup);
      if (line !== undefined) assert.equal(e.line, line);
      return true;
    },
  );
}

test('aceita cada elemento da tabela do contrato e volta ao mesmo HTML', () => {
  const source = [
    '<h1>Título</h1>',
    '<h2>Sub</h2>',
    '<h3>Menor</h3>',
    '<p>Texto com <strong>forte</strong>, <em>ênfase</em>, <code>x &lt; y</code>, <a href="https://exemplo.com/a?b=1&amp;c=2">link</a><br>e quebra.</p>',
    '<ul><li>um<ul><li>aninhado</li></ul></li><li>dois</li></ul>',
    '<ol><li>primeiro</li><li>segundo<ol><li>sub</li></ol></li></ol>',
    '<pre><code class="language-ts">const a = 1;\n  if (a) {}</code></pre>',
    '<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td><strong>2</strong></td></tr></tbody></table>',
  ].join('\n');
  const blocks = parseHtml(source);
  assert.equal(blocks.length, 8);
  assert.equal(toHtml(blocks), source);
});

test('espaços e quebras fora de pre viram um espaço, e somem nas bordas dos blocos', () => {
  const blocks = parseHtml('<p>\n   texto   com\n\nquebras  </p>\n\n<pre><code>  a\n    b</code></pre>');
  assert.equal(toHtml(blocks), '<p>texto com quebras</p>\n<pre><code>  a\n    b</code></pre>');
});

test('tabela sem thead: a primeira linha só com th vira cabeçalho', () => {
  const blocks = parseHtml('<table><tr><th>A</th></tr><tr><td>1</td></tr></table>');
  assert.equal(toHtml(blocks), '<table><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>');
});

test('recusa tag fora da tabela, com a marcação e a linha', () => {
  rejects('<p>ok</p>\n<div>x</div>', '<div>', 2);
  rejects('<p><span>x</span></p>', '<span>', 1);
  rejects('<p>a</p><img src="https://x">', '<img src="https://x">');
});

test('recusa atributo fora da tabela', () => {
  rejects('<p class="x">a</p>', /atributo não aceito em <p>: class/);
  rejects('<p><a href="https://x" target="_blank">a</a></p>', /atributo não aceito em <a>: target/);
  rejects('<pre><code class="js">a</code></pre>', /language-<nome>/);
});

test('recusa href sem http(s)', () => {
  rejects('<p><a href="javascript:alert(1)">a</a></p>', /href com http/);
  rejects('<p><a href="/relativo">a</a></p>', /href com http/);
  rejects('<p><a>a</a></p>', /href com http/);
});

test('recusa entidade fora das cinco aceitas', () => {
  rejects('<p>a &nbsp; b</p>', '&nbsp;');
  rejects('<p>a &copy; b</p>', '&copy;');
  rejects('<p>R&D</p>', '&D');
});

test('recusa comentário HTML e script', () => {
  rejects('<p>a</p><!-- oculto -->', '<!--');
  rejects('<script>alert(1)</script>', '<script>');
});

test('recusa texto solto fora de bloco', () => {
  rejects('texto solto', /texto solto fora de bloco/);
  rejects('<p>a</p> e mais', /texto solto fora de bloco/);
  rejects('<strong>a</strong>', /não pode ficar direto no campo/);
});

test('recusa estrutura errada', () => {
  rejects('<ul><p>a</p></ul>', /aceita só <li>/);
  rejects('<p>a', /terminou antes de fechar/);
  rejects('<p>a</em></p>', /esperava <\/p>/);
  rejects('<p><a href="https://a"><a href="https://b">x</a></a></p>', /<a> não pode ficar dentro de <a>|link dentro de link/);
  rejects('<p><code><em>x</em></code></p>', /aceita só texto/);
  rejects('<pre>sem code</pre>', /só um <code>/);
  rejects('<p>a < b</p>', /fora de uma tag/);
});

test('espaço na borda de dentro de strong, em e a separa palavras e fica', () => {
  const html = (s: string) => toHtml(parseHtml(s));
  assert.equal(html('<p>Texto <strong>forte </strong>depois</p>'), '<p>Texto <strong>forte </strong>depois</p>');
  assert.equal(html('<p>Veja<a href="https://x.com"> o link</a></p>'), '<p>Veja<a href="https://x.com"> o link</a></p>');
  assert.equal(html('<p><strong>Rótulo: </strong>valor</p>'), '<p><strong>Rótulo: </strong>valor</p>');
  assert.equal(html('<p>  <em>  borda do bloco  </em>  </p>'), '<p><em>borda do bloco</em></p>');
});

test('tabela: célula do tipo errado ou linha mista é recusada, não trocada', () => {
  rejects('<table><tr><th>Campo</th><td>valor</td></tr><tr><th>Outro</th><td>v2</td></tr></table>', /<th> só cabe na linha de cabeçalho/);
  rejects('<table><thead><tr><td>A</td></tr></thead></table>', /cabeçalho da tabela aceita só <th>/);
  rejects('<table><tbody><tr><th>A</th></tr></tbody></table>', /<th> só cabe na linha de cabeçalho/);
  rejects('<table><tr><th>A</th></tr><tr><th>B</th></tr></table>', /<th> só cabe na linha de cabeçalho/);
});

test('campo grande é lido em tempo linear', () => {
  const cell = '<p>linha <strong>com</strong> marcação &amp; texto</p>\n';
  const source = cell.repeat(Math.ceil(200_000 / cell.length));
  const started = performance.now();
  const blocks = parseHtml(source);
  assert.equal(blocks.length, Math.ceil(200_000 / cell.length));
  assert.ok(performance.now() - started < 2000, `levou ${Math.round(performance.now() - started)} ms`);
  rejects(`${source}<div>x</div>`, '<div>', blocks.length + 1);
});
