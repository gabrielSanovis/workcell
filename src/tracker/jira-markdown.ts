import type { Block, Inline, ListBlock } from '../lote/html.js';
import type { Rendered } from './format.js';

/**
 * HTML do lote → Markdown no subconjunto que o `mcp-atlassian` 0.24.8 converte para wiki markup do
 * Jira Server/DC sem perda (specs/005-board-local/research.md, R2). Wiki markup pronto não serve: o
 * servidor converteria de novo (`*negrito*` viraria itálico). O que o servidor estragaria vira
 * `notCovered`, e a escrita fica pendente em vez de gravar texto diferente do aprovado.
 */

class NotCovered extends Error {}

/** Caracteres que o Markdown interpretaria no meio do texto. */
function escapeInline(text: string): string {
  return text.replace(/([\\*_`[\]])/g, '\\$1');
}

/** No começo de linha, também título, lista e citação. */
function escapeLineStart(line: string): string {
  return line.replace(/^(\s*)(#|>|[-+](?=\s)|\d+\.(?=\s))/, (_m, sp: string, mark: string) => `${sp}${mark.replace(/^(\d+)\./, '$1\\.').replace(/^([#>+-])/, '\\$1')}`);
}

function code(text: string): string {
  if (text.includes('`')) throw new NotCovered('código em linha com crase');
  return `\`${text}\``;
}

function emphasis(n: { children: Inline[] }): string {
  const only = n.children.length === 1 ? n.children[0] : undefined;
  if (only?.kind === 'strong') return inline([only]);
  return `_${inline(n.children)}_`;
}

function inline(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.kind) {
        case 'text':
          return escapeInline(n.text);
        case 'strong':
          return `**${inline(n.children)}**`;
        case 'em':
          return emphasis(n);
        case 'code':
          return code(n.text);
        case 'a':
          return `[${inline(n.children)}](${n.href})`;
        case 'br':
          return '\n';
      }
    })
    .join('');
}

function textBlock(nodes: Inline[]): string {
  return inline(nodes).split('\n').map(escapeLineStart).join('\n');
}

function list(b: ListBlock, depth: number): string[] {
  const pad = '  '.repeat(depth);
  return b.items.flatMap((it, i) => {
    const mark = b.ordered ? `${i + 1}.` : '-';
    const [first = '', ...rest] = inline(it.inline).split('\n');
    const head = `${pad}${mark} ${escapeLineStart(first)}`;
    const more = rest.map((l) => `${pad}  ${escapeLineStart(l)}`);
    return [head, ...more, ...it.lists.flatMap((l) => list(l, depth + 1))];
  });
}

function pre(b: Block & { kind: 'pre' }): string {
  // O mcp-atlassian converte também dentro do bloco de código: `# x` viraria título.
  const risky = b.text.split('\n').find((l) => /^\s*([#*-])/.test(l));
  if (risky !== undefined) throw new NotCovered(`bloco de código com linha que começa por ${risky.trim()[0]} (o mcp-atlassian a converteria)`);
  if (b.text.includes('```')) throw new NotCovered('bloco de código com três crases');
  return `\`\`\`${b.lang ?? ''}\n${b.text}\n\`\`\``;
}

function cell(nodes: Inline[]): string {
  const text = inline(nodes);
  if (text.includes('|')) throw new NotCovered('tabela com | dentro de uma célula');
  if (text.includes('\n')) throw new NotCovered('tabela com quebra de linha dentro de uma célula');
  return text;
}

function table(b: Block & { kind: 'table' }): string {
  const [header, ...extraHead] = b.head;
  if (!header) throw new NotCovered('tabela sem linha de cabeçalho (<th>)');
  const row = (cells: Inline[][]) => `| ${cells.map(cell).join(' | ')} |`;
  const lines = [row(header), `|${header.map(() => '---').join('|')}|`, ...[...extraHead, ...b.body].map(row)];
  return lines.join('\n');
}

function block(b: Block): string {
  switch (b.kind) {
    case 'p':
      return textBlock(b.children);
    case 'h':
      return `${'#'.repeat(b.level)} ${inline(b.children)}`;
    case 'list':
      return list(b, 0).join('\n');
    case 'pre':
      return pre(b);
    case 'table':
      return table(b);
  }
}

export function jiraMarkdown(blocks: Block[]): Rendered {
  try {
    return { text: blocks.map(block).join('\n\n') };
  } catch (e) {
    if (e instanceof NotCovered) return { notCovered: e.message };
    throw e;
  }
}
