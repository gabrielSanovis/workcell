import { tBoard } from '../i18n/board.js';
import type { Locale } from '../i18n/locale.js';
import type { LoteFinding, LoteWrite } from '../lote/envelope.js';
import { type Block, type Inline, parseHtml } from '../lote/html.js';
import { toHtml } from '../lote/serialize.js';
import type { BatchFinding, WriteFinding } from './code.js';
import type { ItemWrite } from './items.js';

/**
 * The text of a review (spec 009, contracts/review.md): the station writes a short verdict and the
 * findings, and the engine writes the heading and the list. The route, when there is one, stays the last
 * line: the entry skill looks for it there.
 */

const text = (value: string): Inline => ({ kind: 'text', text: value });
const strong = (value: string): Inline => ({ kind: 'strong', children: [text(value)] });

/** The paragraph cut at each `<br>`. */
function paragraphLines(children: Inline[]): Inline[][] {
  const lines: Inline[][] = [[]];
  for (const node of children) {
    if (node.kind === 'br') lines.push([]);
    else lines.at(-1)!.push(node);
  }
  return lines;
}

const plainText = (nodes: Inline[]): string => nodes.map((n) => (n.kind === 'br' ? '\n' : 'children' in n ? plainText(n.children) : n.text)).join('');

const ROUTE = /^\s*route:\s*(\S+)\s*$/i;
const routeOfLine = (line: Inline[]): string | undefined => ROUTE.exec(plainText(line))?.[1];

export interface Routes {
  names: string[];
  /** The route of the last line of the text. */
  last?: string;
}

/** The `route: <name>` lines of a text; code blocks do not count, since they show and do not say. */
export function routesOf(blocks: Block[]): Routes {
  const lines = blocks.map((b) => {
    if (b.kind === 'p' || b.kind === 'h') return paragraphLines(b.children);
    return b.kind === 'list' ? b.items.map((item) => item.inline) : [];
  });
  const names = lines.flat().flatMap((line) => routeOfLine(line) ?? []);
  const last = blocks.at(-1)?.kind === 'p' ? routeOfLine(lines.at(-1)!.at(-1)!) : undefined;
  return { names, ...(last === undefined ? {} : { last }) };
}

/** The text without the route of its last line. */
function withoutRoute(blocks: Block[]): Block[] {
  const last = blocks.at(-1);
  if (last?.kind !== 'p' || routesOf(blocks).last === undefined) return blocks;
  const kept = paragraphLines(last.children).slice(0, -1);
  if (kept.length === 0) return blocks.slice(0, -1);
  return [...blocks.slice(0, -1), { kind: 'p', children: kept.flatMap((line, i): Inline[] => (i === 0 ? line : [{ kind: 'br' }, ...line])) }];
}

/** A finding as the review publishes it: `text` is the whole of it, with its title. */
export interface ReviewFinding extends WriteFinding {
  text: Block[];
}

export interface ReviewSource {
  comment: Block[];
  findings: ReviewFinding[];
  /** The review sends the change back. */
  changes: boolean;
}

/** The address a finding has in the approved text: its comment does not exist yet (RFC 2606 keeps the name free). */
export const findingLink = (id: string): string => `https://workcell.invalid/finding/${id}`;

const place = ({ path, line, startLine }: BatchFinding): string => `${path}${line === undefined ? '' : `:${startLine === undefined || startLine === line ? '' : `${startLine}-`}${line}`}`;

const RANK = { high: 0, medium: 1, low: 2 };

/** The summary; `link` gives the address of a finding's comment, or nothing. */
export function reviewSummary({ comment, findings, changes }: ReviewSource, locale: Locale, link: (id: string) => string | undefined): Block[] {
  const severity = (f: ReviewFinding): string => tBoard(`board.review.${f.severity}`, {}, locale);
  const sorted = [...findings].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  const where = (f: ReviewFinding): Inline => {
    const href = link(f.id);
    return href === undefined ? text(place(f)) : { kind: 'a', href, children: [text(place(f))] };
  };
  const placed = sorted.filter((f) => f.placed);
  const list: Block[] = placed.length === 0 ? [] : [{ kind: 'list', ordered: false, items: placed.map((f) => ({ inline: [strong(severity(f)), text(` · ${f.summary} · `), where(f)], lists: [] })) }];
  const whole = sorted.filter((f) => !f.placed).flatMap((f): Block[] => [
    { kind: 'p', children: [strong(severity(f)), text(f.path === undefined ? '' : ` · ${place(f)}`)] },
    ...f.text,
  ]);
  const { last } = routesOf(comment);
  return [
    { kind: 'h', level: 3, children: [text(tBoard(changes ? 'board.review.changes' : 'board.review.clean', {}, locale))] },
    ...withoutRoute(comment),
    ...list,
    ...whole,
    ...(last === undefined ? [] : [{ kind: 'p', children: [text(`route: ${last}`)] } satisfies Block]),
  ];
}

const FINDING = 'finding:';
export const findingField = (id: string): string => `${FINDING}${id}`;

function toFinding({ fields, ...at }: LoteFinding, placed: boolean): ReviewFinding {
  const summary = fields.find((f) => f.name === 'summary' && f.kind === 'text');
  const comment = fields.find((f) => f.name === 'comment' && f.kind === 'html');
  const title = summary?.kind === 'text' ? summary.text : '';
  return { ...at, summary: title, placed, text: [{ kind: 'p', children: [strong(title)] }, ...(comment?.kind === 'html' ? comment.blocks : [])] };
}

export const commentOf = (write: LoteWrite): Block[] => write.fields.flatMap((f) => (f.name === 'comment' && f.kind === 'html' ? f.blocks : []));

/** The review of a batch; `isPlaced` says which findings the diff has the line of. */
export function reviewOf(write: LoteWrite, changes: boolean, isPlaced: (finding: LoteFinding) => boolean): ReviewSource {
  return { comment: commentOf(write), findings: (write.findings ?? []).map((f) => toFinding(f, isPlaced(f))), changes };
}

/** The text of each finding as approved, next to the review's fields. */
export const findingsHtml = (findings: ReviewFinding[]): Record<string, string> => Object.fromEntries(findings.map((f) => [findingField(f.id), toHtml(f.text)]));

/** The review back from a write of the board, to write its links when its comments exist. */
export function reviewOfWrite(write: ItemWrite): Omit<ReviewSource, 'changes'> {
  const blocks = (field: string): Block[] => parseHtml(String(write.html[field] ?? ''));
  return { comment: blocks('comment'), findings: (write.findings ?? []).map((f) => ({ ...f, text: blocks(findingField(f.id)) })) };
}
