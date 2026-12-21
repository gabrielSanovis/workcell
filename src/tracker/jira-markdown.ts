import type { Block, Inline, ListBlock } from '../lote/html.js';
import type { Rendered } from './format.js';

/**
 * HTML do lote → Markdown no subconjunto que o `mcp-atlassian` (0.24.8 ou mais novo, com
 * `disable_jira_markup_translation` desligado) converte para wiki markup do Jira Server/DC sem perda
 * (docs/specs/005-board-local/research.md, R2). O que o servidor estragaria vira `notCovered`, e a
 * escrita fica pendente em vez de gravar texto diferente do aprovado.
 *
 * O que o servidor faz e o conversor leva em conta (preprocessing/jira.py, `markdown_to_jira`):
 * - separa os blocos de código e o código em linha antes de tudo, e os devolve intactos no fim;
 * - não conhece escape de Markdown: `\*` ainda forma par de ênfase, e o par vale na linha toda;
 * - troca `<...>` por link, mesmo com o `>` linhas depois, e `~~x~~` por tachado;
 * - faz título de `# x` e de uma linha só com `=` ou `-` embaixo de outra, e lista de `- x` e `1. x`.
 * O texto literal leva o escape do wiki do Jira (`\-`, `\{`, `\[`...), que o servidor não toca.
 */

class NotCovered extends Error {}

/** Marcadores provisórios dos caracteres que só podem ser decididos com a linha inteira montada. */
const STAR = '\u0001';
const UNDER = '\u0002';
const LT = '\u0003';
const GT = '\u0004';

const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/;
/** Efeitos de texto do wiki do Jira: `-tachado-`, `+sublinhado+`, `^sobrescrito^`. */
const EFFECT = new Set(['-', '+', '^']);
/** Caracteres que o wiki do Jira sempre interpreta: macro, link, tabela, imagem, subscrito. */
const ALWAYS_ESCAPED = new Set(['{', '}', '[', ']', '|', '!', '~']);

/**
 * O caractere de efeito só forma marcação quando pode abrir (borda antes, não espaço depois) ou fechar
 * (não espaço antes, borda depois). Hífen no meio da palavra (`pré-requisito`, `2025-01-01`) e o
 * travessão entre espaços passam sem escape. A borda do nó conta como borda: o vizinho é outra tag.
 */
function effectNeedsEscape(prev: string | undefined, next: string | undefined): boolean {
  const opens = (prev === undefined || !WORD.test(prev)) && (next === undefined || !SPACE.test(next));
  const closes = (prev === undefined || !SPACE.test(prev)) && (next === undefined || !WORD.test(next));
  return opens || closes;
}

const PROVISIONAL: Record<string, string> = { '*': STAR, _: UNDER, '<': LT, '>': GT };
const REFUSED: Record<string, string> = {
  '\\': 'texto com \\ fora de código (o Jira o leria como escape); use <code>',
  '`': 'texto com crase fora de código (o mcp-atlassian a leria como código); use <code>',
};

function escapeChar(text: string, i: number): string {
  const c = text[i]!;
  if (REFUSED[c]) throw new NotCovered(REFUSED[c]);
  if (PROVISIONAL[c]) return PROVISIONAL[c];
  if (ALWAYS_ESCAPED.has(c)) return `\\${c}`;
  if (c === '?' && text[i + 1] === '?') return '?\\';
  if (EFFECT.has(c) && effectNeedsEscape(text[i - 1], text[i + 1])) return `\\${c}`;
  return c;
}

/** Texto literal: escape do wiki do Jira e marcadores provisórios para `*`, `_`, `<` e `>`. */
function escapeText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) out += escapeChar(text, i);
  return out;
}

function code(text: string): string {
  if (!text) throw new NotCovered('código em linha vazio');
  if (text.includes('`')) throw new NotCovered('código em linha com crase');
  if (/[{}]/.test(text)) throw new NotCovered('código em linha com { ou } (o Jira o leria como macro); use <pre>');
  return `\`${text}\``;
}

const isEmphasis = (n: Inline | undefined) => n?.kind === 'strong' || n?.kind === 'em';

/**
 * Negrito sai como `**x**` e ênfase como `*x*`, que o servidor converte em `*x*` e `_x_`. Marcadores
 * colados (ênfase dentro de negrito na borda, ou vazia) e ênfase grudada numa palavra fogem disso.
 */
const lastChar = (n: Inline | undefined) => (n?.kind === 'text' ? n.text[n.text.length - 1] : undefined);
const firstChar = (n: Inline | undefined) => (n?.kind === 'text' ? n.text[0] : undefined);
const isWordChar = (c: string | undefined) => c !== undefined && WORD.test(c);
const isSpaceChar = (c: string | undefined) => c !== undefined && SPACE.test(c);

function checkEmphasis(children: Inline[], before: string | undefined, after: string | undefined): void {
  if (!children.length) throw new NotCovered('negrito ou ênfase vazio');
  if (isEmphasis(children[0]) || isEmphasis(children[children.length - 1])) throw new NotCovered('negrito e ênfase na mesma borda (os marcadores ficariam colados)');
  if (isWordChar(before) || isWordChar(after)) throw new NotCovered('negrito ou ênfase no meio de uma palavra (o Jira não o reconhece ali)');
}

function emphasis(n: Inline & { kind: 'strong' | 'em' }, prev: Inline | undefined, next: Inline | undefined): string {
  // O Jira só reconhece o marcador colado no texto: o espaço da borda de dentro vai para fora
  // (`<strong>Rótulo: </strong>valor` sai `**Rótulo:** valor`), sem mudar o texto. Com espaço já
  // do lado de fora, o de dentro some, em vez de virar dois.
  const moved = moveEdgeSpaces(n.children);
  const lead = isSpaceChar(lastChar(prev)) ? '' : moved.lead;
  const trail = isSpaceChar(firstChar(next)) ? '' : moved.trail;
  checkEmphasis(moved.children, lead ? ' ' : lastChar(prev), trail ? ' ' : firstChar(next));
  const mark = n.kind === 'strong' ? '**' : '*';
  return `${lead}${mark}${inline(moved.children)}${mark}${trail}`;
}

function moveEdgeSpaces(nodes: Inline[]): { children: Inline[]; lead: string; trail: string } {
  const children = [...nodes];
  let lead = '';
  let trail = '';
  const first = children[0];
  if (first?.kind === 'text' && /^\s/.test(first.text)) {
    lead = ' ';
    children[0] = { kind: 'text', text: first.text.trimStart() };
  }
  const last = children[children.length - 1];
  if (last?.kind === 'text' && /\s$/.test(last.text)) {
    trail = ' ';
    children[children.length - 1] = { kind: 'text', text: last.text.trimEnd() };
  }
  return { children: children.filter((c) => !(c.kind === 'text' && c.text === '')), lead, trail };
}

function link(n: Inline & { kind: 'a' }): string {
  if (/[()|[\]\s]/.test(n.href)) throw new NotCovered('link com ( ) | [ ] ou espaço no endereço (o mcp-atlassian cortaria o endereço)');
  const label = inline(n.children);
  if (/\\[[\]|]/.test(label)) throw new NotCovered('link com [ ] ou | no texto (o wiki do Jira os leria como parte do link)');
  return `[${label}](${n.href})`;
}

function inline(nodes: Inline[]): string {
  return nodes
    .map((n, i) => {
      switch (n.kind) {
        case 'text':
          return escapeText(n.text);
        case 'strong':
        case 'em':
          return emphasis(n, nodes[i - 1], nodes[i + 1]);
        case 'code':
          return code(n.text);
        case 'a':
          return link(n);
        case 'br':
          return '\n';
      }
    })
    .join('');
}

const count = (text: string, c: string) => text.split(c).length - 1;

/**
 * Decide os marcadores provisórios de uma linha. `*` literal só passa se for o único `*` da linha (o
 * servidor faria par com qualquer outro). `_` literal sempre sai como `\_`; com dois ou mais e algum
 * negrito ou ênfase na linha, o par deles engoliria a marcação do meio sem convertê-la.
 */
function settleLine(line: string): string {
  const stars = count(line, STAR);
  if (stars && stars + count(line, '*') > 1) throw new NotCovered('texto com * fora de código na mesma linha de outro * (o mcp-atlassian faria par de ênfase); use <code>');
  if (count(line, UNDER) > 1 && line.includes('*')) throw new NotCovered('texto com dois ou mais _ na mesma linha de um negrito ou ênfase (o par de _ engoliria a marcação)');
  return line.replaceAll(STAR, '\\*').replaceAll(UNDER, '\\_');
}

/** Começo de linha de texto: o que o servidor ou o Jira tornariam título, lista, citação ou régua. */
function lineStart(line: string): string {
  const raw = line.replace(/\\/g, '');
  if (/^\s*\d+\.\s/.test(raw)) throw new NotCovered('linha que começa por número e ponto (o mcp-atlassian a tornaria lista numerada)');
  if (/^\s*(h[1-6]|bq)\.\s/.test(raw)) throw new NotCovered('linha que começa por h1. a h6. ou bq. (o Jira a tornaria título ou citação)');
  if (/^\s*[=-]+\s*$/.test(raw)) throw new NotCovered('linha só com = ou - (o mcp-atlassian tornaria título a linha de cima)');
  if (/^\s*\*+\s/.test(line)) throw new NotCovered('linha que começa por negrito ou ênfase seguido de espaço (o mcp-atlassian a tornaria lista)');
  // Depois de um <br>, a linha guarda o espaço do começo: o escape de efeito não pega o " - " e o
  // servidor faria item de lista de "- x" ou "+ x".
  return line.replace(/^(\s*)#/, '$1\\#').replace(/^(\s*)([-+])(?=\s)/, '$1\\$2');
}

/** `<` e `>` ficam crus no Jira, mas o servidor faz link de qualquer `<` com um `>` depois. */
function settleAngles(text: string): string {
  const lt = text.indexOf(LT);
  if (lt !== -1 && text.indexOf(GT, lt) !== -1) throw new NotCovered('texto com < e depois > (o mcp-atlassian faria um link do trecho entre eles); use <code>');
  return text.replaceAll(LT, '<').replaceAll(GT, '>');
}

function textLines(nodes: Inline[]): string {
  return inline(nodes).split('\n').map(settleLine).map(lineStart).join('\n');
}

function list(b: ListBlock, depth: number): string[] {
  const pad = '  '.repeat(depth);
  return b.items.flatMap((it, i) => {
    if (it.lists.some((l) => l.ordered !== b.ordered)) throw new NotCovered('lista numerada dentro de lista com marcador, ou o contrário (o mcp-atlassian perderia o aninhamento)');
    const mark = b.ordered ? `${i + 1}.` : '-';
    const [first = '', ...rest] = inline(it.inline).split('\n').map(settleLine);
    const head = `${pad}${mark} ${first}`;
    const more = rest.map((l) => `${pad}  ${lineStart(l)}`);
    return [head, ...more, ...it.lists.flatMap((l) => list(l, depth + 1))];
  });
}

function pre(b: Block & { kind: 'pre' }): string {
  // O servidor separa o bloco antes de qualquer conversão: só três crases ou um {code} o quebram.
  if (b.text.includes('```')) throw new NotCovered('bloco de código com três crases');
  if (b.text.includes('{code')) throw new NotCovered('bloco de código com {code} (o Jira fecharia o bloco ali)');
  return `\`\`\`${b.lang ?? ''}\n${b.text}\n\`\`\``;
}

function cell(nodes: Inline[]): string {
  const text = inline(nodes);
  // O servidor divide a linha em todo `|`, com escape ou não.
  if (text.includes('|')) throw new NotCovered('tabela com | dentro de uma célula');
  if (text.includes('\n')) throw new NotCovered('tabela com quebra de linha dentro de uma célula');
  return text;
}

function table(b: Block & { kind: 'table' }): string {
  const [header, ...extraHead] = b.head;
  if (!header) throw new NotCovered('tabela sem linha de cabeçalho (<th>)');
  if (extraHead.length) throw new NotCovered('tabela com mais de uma linha de cabeçalho (o Jira só tem uma)');
  // O par de ênfase do servidor vale na linha inteira da tabela: a regra do * e do _ olha a linha montada.
  const row = (cells: Inline[][]) => settleLine(`| ${cells.map(cell).join(' | ')} |`);
  return [row(header), `|${header.map(() => '---').join('|')}|`, ...b.body.map(row)].join('\n');
}

function heading(b: Block & { kind: 'h' }): string {
  const text = settleLine(inline(b.children));
  if (text.includes('\n')) throw new NotCovered('título com quebra de linha');
  return `${'#'.repeat(b.level)} ${text}`;
}

function block(b: Block): string {
  switch (b.kind) {
    case 'p':
      return textLines(b.children);
    case 'h':
      return heading(b);
    case 'list':
      return list(b, 0).join('\n');
    case 'pre':
      return pre(b);
    case 'table':
      return table(b);
  }
}

function render(build: () => string): Rendered {
  try {
    const text = settleAngles(build());
    // Um `!` (já com escape) colado num link ainda forma `![`, que o servidor lê como imagem.
    if (text.includes('![')) throw new NotCovered('! logo antes de um link (o mcp-atlassian o leria como imagem)');
    if (text.includes('\\](') || /\]\(/.test(text.replace(/\[[^\]\n]*\]\([^)\s]*\)/g, ''))) throw new NotCovered('texto com ]( fora de um link (o mcp-atlassian o leria como link)');
    return { text };
  } catch (e) {
    if (e instanceof NotCovered) return { notCovered: e.message };
    throw e;
  }
}

export function jiraMarkdown(blocks: Block[]): Rendered {
  return render(() => blocks.map(block).join('\n\n'));
}

/**
 * Para campos que o `mcp-atlassian` grava sem converter (o `comment` de um link, que o adaptador do
 * Jira manda para o conversor `jira-wiki`): só parágrafos de texto, com o escape do wiki do Jira. Formatação ali sairia como Markdown literal.
 */
export function jiraPlainWiki(blocks: Block[]): Rendered {
  return render(() =>
    blocks
      .map((b) => {
        if (b.kind !== 'p' || b.children.some((c) => c.kind !== 'text' && c.kind !== 'br')) {
          throw new NotCovered('o comentário do link vai ao Jira sem conversão: use só parágrafos de texto, sem formatação');
        }
        return textLines(b.children);
      })
      .join('\n\n'),
  );
}
