import type { Block, Inline, ListBlock } from './html.js';

/**
 * HTML canônico de um campo: o que o board local guarda e mostra. Sai sempre igual para a mesma
 * árvore, então dois lotes com o mesmo conteúdo e indentação diferente gravam o mesmo texto.
 */

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttr(text: string): string {
  return escapeText(text).replace(/"/g, '&quot;');
}

function inline(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.kind) {
        case 'text':
          return escapeText(n.text);
        case 'strong':
        case 'em':
          return `<${n.kind}>${inline(n.children)}</${n.kind}>`;
        case 'code':
          return `<code>${escapeText(n.text)}</code>`;
        case 'a':
          return `<a href="${escapeAttr(n.href)}">${inline(n.children)}</a>`;
        case 'br':
          return '<br>';
      }
    })
    .join('');
}

function list(b: ListBlock): string {
  const tag = b.ordered ? 'ol' : 'ul';
  const items = b.items.map((it) => `<li>${inline(it.inline)}${it.lists.map(list).join('')}</li>`).join('');
  return `<${tag}>${items}</${tag}>`;
}

function rows(cells: Inline[][][], tag: 'th' | 'td'): string {
  return cells.map((r) => `<tr>${r.map((c) => `<${tag}>${inline(c)}</${tag}>`).join('')}</tr>`).join('');
}

function block(b: Block): string {
  switch (b.kind) {
    case 'p':
      return `<p>${inline(b.children)}</p>`;
    case 'h':
      return `<h${b.level}>${inline(b.children)}</h${b.level}>`;
    case 'list':
      return list(b);
    case 'pre':
      return `<pre><code${b.lang ? ` class="language-${b.lang}"` : ''}>${escapeText(b.text)}</code></pre>`;
    case 'table': {
      const head = b.head.length ? `<thead>${rows(b.head, 'th')}</thead>` : '';
      return `<table>${head}<tbody>${rows(b.body, 'td')}</tbody></table>`;
    }
  }
}

export function toHtml(blocks: Block[]): string {
  return blocks.map(block).join('\n');
}
