import { tLoteHtml } from '../i18n/lote-html.js';

/**
 * HTML restrito do lote (docs/specs/005-board-local/contracts/lote.md): um tokenizador estrito que só
 * conhece as tags, os atributos e as entidades da tabela do contrato. Qualquer outra coisa é erro com
 * a marcação e a linha, porque um parser tolerante mudaria a saída de jeitos que o hook não confere
 * (FR-014, R4).
 */

export class LoteError extends Error {
  constructor(
    message: string,
    readonly line: number,
    readonly markup?: string,
  ) {
    super(message);
  }
}

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'strong' | 'em'; children: Inline[] }
  | { kind: 'code'; text: string }
  | { kind: 'a'; href: string; children: Inline[] }
  | { kind: 'br' };

export interface ListItem {
  inline: Inline[];
  lists: ListBlock[];
}

export interface ListBlock {
  kind: 'list';
  ordered: boolean;
  items: ListItem[];
}

export type Block =
  | { kind: 'p'; children: Inline[] }
  | { kind: 'h'; level: 1 | 2 | 3; children: Inline[] }
  | ListBlock
  | { kind: 'pre'; lang?: string; text: string }
  | { kind: 'table'; head: Inline[][][]; body: Inline[][][] };

export const ACCEPTED_TAGS = ['p', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'code', 'pre', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'br'] as const;
const TAGS = new Set<string>(ACCEPTED_TAGS);
export const ACCEPTED_ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
/** O que o HTML do lote aceita, para a mensagem de recusa dizer o que usar no lugar. */
const accepted = (): string => tLoteHtml('lote.html.accepted', { tags: ACCEPTED_TAGS.join(', '), entities: Object.keys(ACCEPTED_ENTITIES).join(' ') });

type Token =
  | { type: 'text'; text: string; line: number }
  | { type: 'open'; name: string; attrs: Record<string, string>; selfClosing: boolean; raw: string; line: number }
  | { type: 'close'; name: string; raw: string; line: number };

/**
 * Linha (a partir de `firstLine`) de cada posição do texto. As quebras são indexadas uma vez e cada
 * consulta é uma busca binária: contar do começo a cada token deixava um campo grande quadrático.
 */
export function lineIndex(source: string, firstLine = 1): (index: number) => number {
  const breaks: number[] = [];
  for (let i = source.indexOf('\n'); i !== -1; i = source.indexOf('\n', i + 1)) breaks.push(i);
  return (index) => {
    let lo = 0;
    let hi = breaks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (breaks[mid]! < index) lo = mid + 1;
      else hi = mid;
    }
    return firstLine + lo;
  };
}

function decodeText(raw: string, line: number): string {
  return raw.replace(/&[^;\s<>]*;?/g, (entity) => {
    const value = ACCEPTED_ENTITIES[entity];
    if (value === undefined) throw new LoteError(tLoteHtml('lote.html.entity', { entity, accepted: accepted() }), line, entity);
    return value;
  });
}

const ATTR = /\s*([a-z][a-z-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;

function parseAttrs(text: string, raw: string, line: number): Record<string, string> {
  const attrs: Record<string, string> = {};
  let pos = 0;
  ATTR.lastIndex = 0;
  while (pos < text.length) {
    if (/^\s*$/.test(text.slice(pos))) break;
    ATTR.lastIndex = pos;
    const m = ATTR.exec(text);
    if (!m) throw new LoteError(tLoteHtml('lote.html.attrMalformed', { raw, accepted: accepted() }), line, raw);
    attrs[m[1]!] = decodeText(m[2] ?? m[3] ?? '', line);
    pos = ATTR.lastIndex;
  }
  return attrs;
}

const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^<>]*?)(\/?)>/y;

function readTag(source: string, at: number, line: number): { token: Token; end: number } {
  if (source.startsWith('<!--', at)) throw new LoteError(tLoteHtml('lote.html.comment', { accepted: accepted() }), line, '<!--');
  TAG.lastIndex = at;
  const m = TAG.exec(source);
  if (!m) throw new LoteError(tLoteHtml('lote.html.looseLt', { accepted: accepted() }), line, source.slice(at, at + 12));
  const [raw, slash, rawName, attrText, selfClose] = m as unknown as [string, string, string, string, string];
  const name = rawName.toLowerCase();
  if (!TAGS.has(name)) throw new LoteError(tLoteHtml('lote.html.tag', { tag: slash + rawName, accepted: accepted() }), line, raw);
  if (slash) {
    if (attrText.trim()) throw new LoteError(tLoteHtml('lote.html.closeAttrs', { raw }), line, raw);
    return { token: { type: 'close', name, raw, line }, end: TAG.lastIndex };
  }
  const attrs = parseAttrs(attrText, raw, line);
  return { token: { type: 'open', name, attrs, selfClosing: selfClose === '/', raw, line }, end: TAG.lastIndex };
}

function tokenize(source: string, lineAt: (index: number) => number): Token[] {
  const tokens: Token[] = [];
  let pos = 0;
  while (pos < source.length) {
    const lt = source.indexOf('<', pos);
    const textEnd = lt === -1 ? source.length : lt;
    if (textEnd > pos) {
      const line = lineAt(pos);
      tokens.push({ type: 'text', text: decodeText(source.slice(pos, textEnd), line), line });
    }
    if (lt === -1) break;
    const { token, end } = readTag(source, lt, lineAt(lt));
    tokens.push(token);
    pos = end;
  }
  return tokens;
}

/** Leitor da lista de tokens com as regras de quem pode estar dentro de quem. */
class Parser {
  private i = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly lastLine: number,
  ) {}

  private peek(): Token | undefined {
    return this.tokens[this.i];
  }

  private next(): Token {
    const t = this.tokens[this.i++];
    if (!t) throw new LoteError(tLoteHtml('lote.html.unclosed'), this.lastLine);
    return t;
  }

  private noAttrs(t: Token & { type: 'open' }): void {
    const names = Object.keys(t.attrs);
    if (names.length) throw new LoteError(tLoteHtml('lote.html.attrOn', { tag: t.name, names: names.join(', '), accepted: accepted() }), t.line, t.raw);
  }

  private expectClose(name: string, opened: Token): void {
    const t = this.next();
    if (t.type !== 'close' || t.name !== name) {
      const found = t.type === 'text' ? tLoteHtml('lote.html.textWord') : t.raw;
      throw new LoteError(tLoteHtml('lote.html.expectedClose', { tag: name, line: opened.line, found }), t.line, found);
    }
  }

  private skipSpace(): void {
    for (let t = this.peek(); t?.type === 'text' && /^\s*$/.test(t.text); t = this.peek()) this.i++;
  }

  atEnd(): boolean {
    this.skipSpace();
    return this.i >= this.tokens.length;
  }

  blocks(): Block[] {
    const out: Block[] = [];
    while (!this.atEnd()) {
      const t = this.next();
      if (t.type === 'text') throw new LoteError(tLoteHtml('lote.html.looseText', { text: t.text.trim().slice(0, 40) }), t.line, t.text.trim().slice(0, 40));
      if (t.type === 'close') throw new LoteError(tLoteHtml('lote.html.closeWithoutOpen', { raw: t.raw }), t.line, t.raw);
      out.push(this.block(t));
    }
    return out;
  }

  private block(t: Token & { type: 'open' }): Block {
    if (t.name !== 'pre') this.noAttrs(t);
    switch (t.name) {
      case 'p':
        return { kind: 'p', children: this.inlineUntil('p', t) };
      case 'h1':
      case 'h2':
      case 'h3':
        return { kind: 'h', level: Number(t.name[1]) as 1 | 2 | 3, children: this.inlineUntil(t.name, t) };
      case 'ul':
      case 'ol':
        return this.list(t);
      case 'pre':
        return this.pre(t);
      case 'table':
        return this.table();
      default:
        throw new LoteError(tLoteHtml('lote.html.notDirect', { tag: t.name }), t.line, t.raw);
    }
  }

  private inlineUntil(name: string, opened: Token): Inline[] {
    const out: Inline[] = [];
    for (;;) {
      const t = this.next();
      if (t.type === 'close' && t.name === name) return out;
      out.push(this.inline(t, opened, name));
    }
  }

  private inline(t: Token, opened: Token, parent: string): Inline {
    if (t.type === 'text') return { kind: 'text', text: t.text };
    if (t.type === 'close') throw new LoteError(tLoteHtml('lote.html.expectedClose', { tag: parent, line: opened.line, found: t.raw }), t.line, t.raw);
    if (t.name === 'a') return this.link(t);
    this.noAttrs(t);
    switch (t.name) {
      case 'br':
        return this.lineBreak(t);
      case 'strong':
      case 'em':
        return { kind: t.name, children: this.inlineUntil(t.name, t) };
      case 'code':
        return { kind: 'code', text: this.plainText('code') };
      default:
        throw new LoteError(tLoteHtml('lote.html.notInside', { tag: t.name, parent }), t.line, t.raw);
    }
  }

  /** `<br>`, `<br/>` e `<br></br>` valem igual. */
  private lineBreak(t: Token & { type: 'open' }): Inline {
    const n = this.peek();
    if (!t.selfClosing && n?.type === 'close' && n.name === 'br') this.i++;
    return { kind: 'br' };
  }

  private link(t: Token & { type: 'open' }): Inline {
    const { href, ...rest } = t.attrs;
    if (Object.keys(rest).length) throw new LoteError(tLoteHtml('lote.html.attrOn', { tag: 'a', names: Object.keys(rest).join(', '), accepted: accepted() }), t.line, t.raw);
    if (!href || !/^https?:\/\/\S+$/.test(href)) throw new LoteError(tLoteHtml('lote.html.href'), t.line, t.raw);
    const children = this.inlineUntil('a', t);
    if (children.some((c) => c.kind === 'a')) throw new LoteError(tLoteHtml('lote.html.nestedLink'), t.line, t.raw);
    return { kind: 'a', href, children };
  }

  private plainText(name: string): string {
    let text = '';
    for (;;) {
      const t = this.next();
      if (t.type === 'close' && t.name === name) return text;
      if (t.type !== 'text') throw new LoteError(tLoteHtml('lote.html.onlyText', { tag: name, raw: t.raw }), t.line, t.raw);
      text += t.text;
    }
  }

  private list(t: Token & { type: 'open' }): ListBlock {
    const items: ListItem[] = [];
    for (;;) {
      this.skipSpace();
      const n = this.next();
      if (n.type === 'close' && n.name === t.name) return { kind: 'list', ordered: t.name === 'ol', items };
      if (n.type !== 'open' || n.name !== 'li') {
        const found = n.type === 'text' ? tLoteHtml('lote.html.textWord') : n.raw;
        throw new LoteError(tLoteHtml('lote.html.onlyLi', { tag: t.name, found }), n.line, found);
      }
      this.noAttrs(n);
      items.push(this.listItem(n));
    }
  }

  private listItem(opened: Token & { type: 'open' }): ListItem {
    const item: ListItem = { inline: [], lists: [] };
    for (;;) {
      const t = this.next();
      if (t.type === 'close' && t.name === 'li') return item;
      if (t.type === 'open' && (t.name === 'ul' || t.name === 'ol')) {
        this.noAttrs(t);
        item.lists.push(this.list(t));
      } else if (!item.lists.length) {
        item.inline.push(this.inline(t, opened, 'li'));
      } else if (!isBlank(t)) {
        throw new LoteError(tLoteHtml('lote.html.afterSublist'), t.line, describe(t));
      }
    }
  }

  private pre(t: Token & { type: 'open' }): Block {
    this.noAttrs(t);
    this.skipSpace();
    const code = this.next();
    if (code.type !== 'open' || code.name !== 'code') throw new LoteError(tLoteHtml('lote.html.preCode'), code.line, code.type === 'text' ? code.text.trim() : code.raw);
    const { class: cls, ...rest } = code.attrs;
    if (Object.keys(rest).length) throw new LoteError(tLoteHtml('lote.html.codeAttr', { names: Object.keys(rest).join(', ') }), code.line, code.raw);
    let lang: string | undefined;
    if (cls !== undefined) {
      const m = /^language-([a-z0-9+#-]+)$/.exec(cls);
      if (!m) throw new LoteError(tLoteHtml('lote.html.codeClass', { cls }), code.line, code.raw);
      lang = m[1];
    }
    const text = this.plainText('code');
    this.skipSpace();
    this.expectClose('pre', t);
    return { kind: 'pre', text: text.replace(/^\n/, '').replace(/\n$/, ''), ...(lang ? { lang } : {}) };
  }

  private table(): Block {
    const head: Inline[][][] = [];
    const body: Inline[][][] = [];
    for (;;) {
      this.skipSpace();
      const n = this.next();
      if (n.type === 'close' && n.name === 'table') return { kind: 'table', head, body };
      this.tablePart(n, head, body);
    }
  }

  private tablePart(n: Token, head: Inline[][][], body: Inline[][][]): void {
    if (n.type !== 'open' || !['thead', 'tbody', 'tr'].includes(n.name)) throw new LoteError(tLoteHtml('lote.html.tableChildren', { found: describe(n) }), n.line, describe(n));
    this.noAttrs(n);
    if (n.name === 'tr') {
      const isHead = body.length === 0 && head.length === 0 && this.isHeaderRow();
      (isHead ? head : body).push(this.row(isHead ? 'th' : 'td'));
    } else {
      this.rows(n, n.name === 'thead' ? head : body);
    }
  }

  /** Linha solta no começo da tabela vira cabeçalho só se todas as células forem <th>. */
  private isHeaderRow(): boolean {
    let cells = 0;
    for (let j = this.i; j < this.tokens.length; j++) {
      const t = this.tokens[j]!;
      if (t.type === 'close' && t.name === 'tr') break;
      if (t.type !== 'open') continue;
      if (t.name === 'td') return false;
      if (t.name === 'th') cells++;
    }
    return cells > 0;
  }

  private rows(group: Token & { type: 'open' }, into: Inline[][][]): void {
    for (;;) {
      this.skipSpace();
      const n = this.next();
      if (n.type === 'close' && n.name === group.name) return;
      if (n.type !== 'open' || n.name !== 'tr') throw new LoteError(tLoteHtml('lote.html.onlyTr', { tag: group.name }), n.line, n.type === 'text' ? n.text.trim() : n.raw);
      this.noAttrs(n);
      into.push(this.row(group.name === 'thead' ? 'th' : 'td'));
    }
  }

  /**
   * A árvore não guarda o tipo de cada célula: o cabeçalho é todo <th> e o corpo todo <td>. O que não
   * cabe nisso (célula do tipo errado, linha mista) é recusado em vez de trocado em silêncio.
   */
  private row(cell: 'th' | 'td'): Inline[][] {
    const cells: Inline[][] = [];
    for (;;) {
      this.skipSpace();
      const n = this.next();
      if (n.type === 'close' && n.name === 'tr') return cells;
      if (n.type !== 'open' || (n.name !== 'td' && n.name !== 'th')) throw new LoteError(tLoteHtml('lote.html.trCells'), n.line, n.type === 'text' ? n.text.trim() : n.raw);
      if (n.name !== cell) {
        const why = cell === 'th' ? tLoteHtml('lote.html.headOnlyTh') : tLoteHtml('lote.html.thInBody');
        throw new LoteError(why, n.line, n.raw);
      }
      this.noAttrs(n);
      cells.push(this.inlineUntil(n.name, n));
    }
  }
}

/**
 * Espaço e quebra de linha fora de `pre` viram um espaço. Só nas bordas do bloco eles somem: dentro
 * de `strong`, `em` e `a` o espaço da borda separa palavras (`<strong>Rótulo: </strong>valor`).
 */
function tidyInline(nodes: Inline[]): Inline[] {
  return trimEdge(trimEdge(collapse(nodes), 'start'), 'end');
}

function collapse(nodes: Inline[]): Inline[] {
  return nodes.map((n) => {
    if (n.kind === 'text' || n.kind === 'code') return { ...n, text: n.text.replace(/\s+/g, ' ') };
    if (n.kind === 'strong' || n.kind === 'em' || n.kind === 'a') return { ...n, children: collapse(n.children) };
    return n;
  });
}

/** Apara o primeiro (ou o último) texto do bloco, descendo pelas tags inline até achá-lo. */
function trimEdge(nodes: Inline[], side: 'start' | 'end'): Inline[] {
  const out = nodes.filter((n) => !(n.kind === 'text' && n.text === ''));
  const at = side === 'start' ? 0 : out.length - 1;
  const n = out[at];
  if (n?.kind === 'text') {
    const text = side === 'start' ? n.text.trimStart() : n.text.trimEnd();
    if (text) out[at] = { kind: 'text', text };
    else return trimEdge(out.filter((_, i) => i !== at), side);
  } else if (n && (n.kind === 'strong' || n.kind === 'em' || n.kind === 'a')) {
    out[at] = { ...n, children: trimEdge(n.children, side) };
  }
  return out;
}

function tidyList(list: ListBlock): ListBlock {
  return { ...list, items: list.items.map((it) => ({ inline: tidyInline(it.inline), lists: it.lists.map(tidyList) })) };
}

function tidyBlock(b: Block): Block {
  switch (b.kind) {
    case 'p':
    case 'h':
      return { ...b, children: tidyInline(b.children) };
    case 'list':
      return tidyList(b);
    case 'table':
      return { kind: 'table', head: b.head.map((r) => r.map(tidyInline)), body: b.body.map((r) => r.map(tidyInline)) };
    default:
      return b;
  }
}

/** Lê o HTML de um campo (`description`, `comment`) e devolve os blocos ou lança `LoteError`. */
export function parseHtml(source: string, firstLine = 1): Block[] {
  const lineAt = lineIndex(source, firstLine);
  return new Parser(tokenize(source, lineAt), lineAt(source.length)).blocks().map(tidyBlock);
}

function isBlank(t: Token): boolean {
  return t.type === 'text' && /^\s*$/.test(t.text);
}

function describe(t: Token): string {
  return t.type === 'text' ? t.text.trim().slice(0, 40) : t.raw;
}
