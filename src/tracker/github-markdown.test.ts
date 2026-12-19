import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseHtml } from '../lote/html.js';
import { githubMarkdown } from './github-markdown.js';
import { setLocale } from '../i18n/locale.js';

setLocale('en');

const md = (html: string) => githubMarkdown(parseHtml(html));
const text = (html: string) => {
  const r = md(html);
  assert.ok('text' in r, JSON.stringify(r));
  return r.text;
};

test('paragraphs, emphasis, code and links', () => {
  assert.equal(
    text('<p>A <strong>bold</strong> and <em>italic</em> word, <code>npm test</code> and <a href="https://x.dev/a_(b)">a link</a>.</p><p>Second.</p>'),
    'A **bold** and *italic* word, `npm test` and [a link](https://x.dev/a_%28b%29).\n\nSecond.',
  );
});

test('literal text stays literal: markup characters are escaped', () => {
  assert.equal(text('<p>a*b*c _d_ [e](f) &lt;g&gt; #1 | ~h~ `i` \\ &amp;</p>'), 'a\\*b\\*c \\_d\\_ \\[e\\](f) \\<g\\> \\#1 \\| \\~h\\~ \\`i\\` \\\\ \\&');
});

test('a line that would start a block is escaped, after a hard break too', () => {
  assert.equal(text('<p># not a heading<br/>- not a list<br/>1. not numbered<br/>&gt; not a quote</p>'), '\\# not a heading\\\n\\- not a list\\\n1\\. not numbered\\\n\\> not a quote');
});

test('headings and nested lists', () => {
  assert.equal(text('<h2>Goal</h2><ul><li>one<ol><li>a</li><li>b</li></ol></li><li>two</li></ul>'), '## Goal\n\n- one\n  1. a\n  2. b\n- two');
});

test('code blocks keep the text and use a fence longer than any inside', () => {
  assert.equal(text('<pre><code class="language-ts">const a = 1;</code></pre>'), '```ts\nconst a = 1;\n```');
  assert.equal(text('<pre><code>```\nx\n```</code></pre>'), '````\n```\nx\n```\n````');
  assert.equal(text('<p><code>a`b</code></p>'), '``a`b``');
});

test('tables: one header row; a line break in a cell is not covered', () => {
  assert.equal(text('<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>x|y</td></tr></tbody></table>'), '| A | B |\n|---|---|\n| 1 | x\\|y |');
  assert.ok('notCovered' in md('<table><tr><th>A</th></tr><tr><td>1<br/>2</td></tr></table>'));
});

test('the same tree always gives the same text', () => {
  const html = '<h1>T</h1><p>a <strong>b</strong></p><ol><li>x</li></ol>';
  assert.equal(text(html), text(html));
});

test('a space at the edge of bold or italic goes outside the marks, so the emphasis closes', () => {
  assert.equal(text('<p><strong>Note: </strong>value and <em> soft</em>.</p>'), '**Note:** value and  *soft*.');
  assert.ok('notCovered' in md('<p><strong></strong> x</p>'));
  assert.ok('notCovered' in md('<p>a <em> </em> b</p>'));
});

test('a pipe inside code or a link in a table cell does not split the cell', () => {
  assert.equal(
    text('<table><tr><th>Cmd</th><th>Link</th></tr><tr><td><code>a|b</code></td><td><a href="https://x.dev/a|b">l</a></td></tr></table>'),
    '| Cmd | Link |\n|---|---|\n| `a\\|b` | [l](https://x.dev/a%7Cb) |',
  );
  assert.equal(text('<p><code>a|b</code></p>'), '`a|b`');
});

test('the reason a markup is not covered comes in the factory language', () => {
  setLocale('pt-BR');
  try {
    const r = md('<table><tr><th>A</th></tr><tr><td>1<br/>2</td></tr></table>');
    assert.deepEqual(r, { notCovered: 'tabela com quebra de linha dentro de uma célula' });
  } finally {
    setLocale('en');
  }
});
