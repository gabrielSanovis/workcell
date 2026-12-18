import type { Block, Inline, ListBlock } from '../lote/html.js';
import type { Rendered } from './format.js';

/**
 * Batch HTML → GitHub Flavored Markdown, for issue bodies and comments. GitHub stores the text as it is
 * sent and renders it on display, so the conversion only has to be deterministic (FR-016) and keep the
 * literal text literal: every character Markdown could read as markup is escaped. What GFM cannot
 * express (a line break inside a table cell) becomes `notCovered`, and the write stays pending.
 */

class NotCovered extends Error {}

/** ASCII punctuation that forms markup anywhere in a line; CommonMark accepts a backslash before any of them. */
const ESCAPED = /[\\`*_[\]<>|~&#]/g;

/** A line that would start a block (heading, quote, list, setext underline, thematic break). */
const BLOCK_START = /^([#>+=-]|\d+[.)])/;

function escapeText(text: string): string {
  return text.replace(ESCAPED, (c) => `\\${c}`);
}

/** Leading spaces would make an indented code block; a block marker at the line start would make a block. */
function lineStart(line: string): string {
  const trimmed = line.trimStart();
  const m = BLOCK_START.exec(trimmed);
  if (!m) return trimmed;
  const mark = m[1]!;
  // `1.` → `1\.`: the escape goes before the punctuation, not before the digits.
  const at = /^\d/.test(mark) ? mark.length - 1 : 0;
  return `${trimmed.slice(0, at)}\\${trimmed.slice(at)}`;
}

function codeSpan(text: string): string {
  if (text.includes('\n')) throw new NotCovered('inline code with a line break');
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  // A space on each side keeps a backtick at the edge apart from the fence; GFM strips one space each side.
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

function href(url: string): string {
  return url.replace(/[ ()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

function inline(nodes: Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.kind) {
        case 'text':
          return escapeText(n.text);
        case 'strong':
          return `**${inline(n.children)}**`;
        case 'em':
          return `*${inline(n.children)}*`;
        case 'code':
          return codeSpan(n.text);
        case 'a':
          return `[${inline(n.children)}](${href(n.href)})`;
        case 'br':
          // A backslash at the end of the line is a hard line break in CommonMark.
          return '\\\n';
      }
    })
    .join('');
}

function lines(nodes: Inline[]): string[] {
  return inline(nodes).split('\n').map(lineStart);
}

function list(b: ListBlock, indent: string): string[] {
  return b.items.flatMap((item, i) => {
    const mark = b.ordered ? `${i + 1}.` : '-';
    const pad = `${indent}${' '.repeat(mark.length + 1)}`;
    const [first = '', ...rest] = lines(item.inline);
    return [`${indent}${mark} ${first}`, ...rest.map((l) => `${pad}${l}`), ...item.lists.flatMap((l) => list(l, pad))];
  });
}

function pre(b: Block & { kind: 'pre' }): string {
  const longest = Math.max(0, ...(b.text.match(/^ {0,3}`{3,}/gm) ?? []).map((run) => run.trim().length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${b.lang ?? ''}\n${b.text}\n${fence}`;
}

function cell(nodes: Inline[]): string {
  const text = inline(nodes);
  if (text.includes('\n')) throw new NotCovered('table with a line break inside a cell');
  return text.trim();
}

function table(b: Block & { kind: 'table' }): string {
  const [header, ...extraHead] = b.head;
  if (!header) throw new NotCovered('table without a header row (<th>)');
  if (extraHead.length) throw new NotCovered('table with more than one header row (GitHub has one)');
  const row = (cells: Inline[][]) => `| ${cells.map(cell).join(' | ')} |`;
  return [row(header), `|${header.map(() => '---').join('|')}|`, ...b.body.map(row)].join('\n');
}

function heading(b: Block & { kind: 'h' }): string {
  const text = inline(b.children).trim();
  if (text.includes('\n')) throw new NotCovered('heading with a line break');
  return `${'#'.repeat(b.level)} ${text}`;
}

function block(b: Block): string {
  switch (b.kind) {
    case 'p':
      return lines(b.children).join('\n');
    case 'h':
      return heading(b);
    case 'list':
      return list(b, '').join('\n');
    case 'pre':
      return pre(b);
    case 'table':
      return table(b);
  }
}

export function githubMarkdown(blocks: Block[]): Rendered {
  try {
    return { text: blocks.map(block).join('\n\n') };
  } catch (e) {
    if (e instanceof NotCovered) return { notCovered: e.message };
    throw e;
  }
}
