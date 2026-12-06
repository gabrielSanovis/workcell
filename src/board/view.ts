import { tBoard } from '../i18n/board.js';
import { tBoardUi } from '../i18n/board-ui.js';
import { getLocale, type Locale } from '../i18n/locale.js';
import type { BoardConfig as FullConfig } from './config.js';
import { lineHashes, TARGET_STATUSES, type Item, type TargetStatus } from './items.js';

/** Do que a fábrica sabe, a vista do board só precisa do nome, das colunas e dos destinos. */
export type BoardConfig = Pick<FullConfig, 'factory' | 'columns' | 'targets'>;

/**
 * O que `open_board` devolve: o resumo em texto (o que o modelo lê, e o que aparece quando o Claude
 * Code não desenha a tela) e os itens compactos que a tela desenha (contracts/board.md, R10).
 */

export const MAX_ITEMS = 200;
/** Coluna dos itens lidos na origem que nenhuma estação gravou ainda (o nome sai no idioma do board). */
export const sourceColumn = (): { state: string; name: string } => ({ state: '', name: tBoard('board.view.sourceColumn') });

export interface BoardFilter {
  state?: string;
  target?: string;
  status?: TargetStatus;
  item?: string;
}

export interface CardWrite {
  at: string;
  station: string;
  stamp: string;
  op: string;
  targets: Record<string, CardTarget>;
  /** Os campos como aprovados (HTML canônico); só no detalhe de um item, para o resultado caber. */
  html?: Record<string, string | string[]>;
}

/** A escrita num destino, para a tela. No detalhe, o texto convertido e os hashes que o aval do board prende. */
export interface CardTarget {
  status: TargetStatus;
  key?: string;
  reason?: string;
  /** Há aval do board ainda não usado. */
  approved?: boolean;
  fields?: Record<string, string | string[]>;
  hashes?: string[];
  /** No detalhe, o texto pronto para colar à mão no destino, com o carimbo (FR-032). */
  copy?: string;
}

export interface Card {
  id: string;
  title: string;
  state: string;
  station?: string;
  parent?: string;
  source?: { name: string; key: string; type?: string; status?: string; updated?: string; readAt: string; description?: string };
  keys: Record<string, string>;
  /** A situação que pede atenção em cada destino, considerando todas as escritas do item. */
  targets: Record<string, TargetStatus>;
  changedAtSource?: boolean;
  missingAtSource?: boolean;
  updatedAt: string;
  writes: CardWrite[];
}

export interface BoardData {
  factory: string;
  columns: { state: string; name: string }[];
  targets: BoardConfig['targets'];
  filter: BoardFilter;
  total: number;
  items: Card[];
  readOnly: boolean;
  /** O idioma do board: a tela mostra os textos dela nele (issue #52). */
  locale: Locale;
}

/** Ordem de atenção: o que ainda precisa de alguém vem antes do que já terminou. */
const ATTENTION: TargetStatus[] = ['pendente', 'a-subir', 'sincronizado-a-mao', 'enviado'];

/** O nome da situação para a pessoa; o valor (`a-subir`...) é contrato e não muda com o idioma. */
export const statusLabel = (status: TargetStatus): string => tBoardUi(`boardUi.status.${status}`);

/** Escritas que ainda não chegaram ao destino. */
const OPEN: readonly TargetStatus[] = ['a-subir', 'pendente'];

function targetStatuses(item: Item): Record<string, TargetStatus> {
  const out: Record<string, TargetStatus> = {};
  for (const write of item.writes) {
    for (const [target, tw] of Object.entries(write.targets)) {
      const current = out[target];
      if (current === undefined || ATTENTION.indexOf(tw.status) < ATTENTION.indexOf(current)) out[target] = tw.status;
    }
  }
  return out;
}

function title(item: Item): string {
  if (item.source?.summary) return item.source.summary;
  const summary = item.writes.find((w) => typeof w.html.summary === 'string')?.html.summary;
  return typeof summary === 'string' && summary !== '' ? summary : item.id;
}

function updatedAt(item: Item): string {
  return [item.source?.readAt ?? '', ...item.writes.map((w) => w.at)].reduce((a, b) => (b > a ? b : a), '');
}

/** O que o texto para copiar precisa: o formato do carimbo de cada destino e quem copia. */
export interface CopyContext {
  stampFormats: Record<string, string>;
  person: string;
}

/**
 * O texto de uma escrita pronto para colar à mão no destino (FR-032): cada campo convertido e o
 * carimbo no formato do destino, com a origem "à mão", porque a gravação não passa pela fábrica.
 */
export function copyText(write: Item['writes'][number], tw: Item['writes'][number]['targets'][string], target: string, copy: CopyContext): string {
  const fields = Object.entries(tw.fields).map(([name, v]) => `${name}:\n${Array.isArray(v) ? v.join(', ') : v}`);
  const format = copy.stampFormats[target] ?? '\n\n{stamp}';
  const stamp = format.replace('{stamp}', `${write.stamp} · aval de ${copy.person || '<seu nome>'} (à mão)`);
  return `${fields.join('\n\n')}${stamp}`;
}

function cardTarget(write: Item['writes'][number], name: string, detail: boolean, copy?: CopyContext): CardTarget {
  const tw = write.targets[name]!;
  const out: CardTarget = { status: tw.status };
  if (tw.key) out.key = tw.key;
  if (tw.reason) out.reason = tw.reason;
  if (tw.approval && !tw.approval.used) out.approved = true;
  if (detail) Object.assign(out, { fields: tw.fields, hashes: lineHashes(tw) });
  if (detail && copy && OPEN.includes(tw.status)) out.copy = copyText(write, tw, name, copy);
  return out;
}

function cardWrite(write: Item['writes'][number], detail: boolean, copy?: CopyContext): CardWrite {
  const targets = Object.fromEntries(Object.keys(write.targets).map((name) => [name, cardTarget(write, name, detail, copy)]));
  return { at: write.at, station: write.station, stamp: write.stamp, op: write.op, targets, ...(detail ? { html: write.html } : {}) };
}

function cardSource(item: Item, detail: boolean): Card['source'] {
  if (!item.source) return undefined;
  const { name, key, type, status, updated, readAt, description } = item.source;
  return { name, key, readAt, ...(type ? { type } : {}), ...(status ? { status } : {}), ...(updated ? { updated } : {}), ...(detail && description ? { description } : {}) };
}

export function toCard(item: Item, detail = false, copy?: CopyContext): Card {
  const card: Card = {
    id: item.id,
    title: title(item),
    state: item.state ?? '',
    keys: item.keys,
    targets: targetStatuses(item),
    updatedAt: updatedAt(item),
    writes: item.writes.map((w) => cardWrite(w, detail, copy)),
  };
  const source = cardSource(item, detail);
  if (source) card.source = source;
  if (item.station) card.station = item.station;
  if (item.parent) card.parent = item.parent;
  if (item.changedAtSource) card.changedAtSource = true;
  if (item.missingAtSource) card.missingAtSource = true;
  return card;
}

const CHECKS: { [K in keyof BoardFilter]-?: (card: Card, value: NonNullable<BoardFilter[K]>) => boolean } = {
  item: (card, item) => card.id === item || Object.values(card.keys).includes(item),
  state: (card, state) => card.state === state,
  target: (card, target) => card.keys[target] !== undefined || card.targets[target] !== undefined,
  status: (card, status) => Object.values(card.targets).includes(status),
};

function matches(card: Card, filter: BoardFilter): boolean {
  return (Object.keys(CHECKS) as (keyof BoardFilter)[]).every((k) => filter[k] === undefined || (CHECKS[k] as (c: Card, v: string) => boolean)(card, filter[k]));
}

/** Colunas do preset, mais a dos itens só lidos na origem e a de estados que saíram do preset. */
function columns(config: BoardConfig, cards: Card[]): BoardData['columns'] {
  const known = new Set(config.columns.map((c) => c.state));
  const extra = [...new Set(cards.map((c) => c.state).filter((s) => s !== '' && !known.has(s)))].sort();
  return [sourceColumn(), ...config.columns, ...extra.map((state) => ({ state, name: state }))];
}

export function boardData(config: BoardConfig, items: Item[], filter: BoardFilter = {}, readOnly = false, copy?: CopyContext): BoardData {
  const detail = filter.item !== undefined;
  const all = items.map((i) => toCard(i, detail, copy)).filter((c) => matches(c, filter));
  all.sort((a, b) => (a.updatedAt === b.updatedAt ? (a.id < b.id ? -1 : 1) : a.updatedAt < b.updatedAt ? 1 : -1));
  return {
    factory: config.factory,
    columns: columns(config, all),
    targets: config.targets,
    filter,
    total: all.length,
    items: all.slice(0, MAX_ITEMS),
    readOnly,
    locale: getLocale(),
  };
}

function filterText(filter: BoardFilter): string {
  const parts = Object.entries(filter).map(([k, v]) => `${k} = ${String(v)}`);
  return parts.length ? tBoard('board.view.filter', { parts: parts.join(', ') }) : '';
}

function targetLine(data: BoardData, target: BoardConfig['targets'][number]): string {
  const counts = TARGET_STATUSES.map((s) => [s, data.items.filter((c) => c.targets[target.name] === s).length] as const).filter(([, n]) => n > 0);
  const text = counts.length ? counts.map(([s, n]) => `${statusLabel(s)}: ${n}`).join(', ') : tBoard('board.view.nothingWritten');
  return `- ${target.displayName} (${target.name}): ${text}`;
}

export function emptyText(factory: string): string {
  return tBoardUi('boardUi.empty', { factory });
}

/** O resumo em texto: o que o modelo lê do resultado (a tela recebe os itens à parte). */
export function summaryText(data: BoardData): string {
  if (data.total === 0 && Object.keys(data.filter).length === 0) return emptyText(data.factory);
  const head = { factory: data.factory, total: data.total, filter: filterText(data.filter) };
  const lines = [tBoard(data.total === 1 ? 'board.view.summaryOne' : 'board.view.summaryMany', head)];
  if (data.total > data.items.length) lines.push(tBoard('board.view.truncated', { shown: data.items.length }));
  if (data.readOnly) lines.push(tBoard('board.view.readOnly'));
  lines.push(tBoard('board.view.columns'), ...data.columns.map((c) => `- ${c.name}: ${data.items.filter((i) => i.state === c.state).length}`));
  if (data.targets.length) lines.push(tBoard('board.view.targets'), ...data.targets.map((t) => targetLine(data, t)));
  if (data.filter.item !== undefined && data.items[0]) lines.push(itemText(data.items[0]));
  lines.push(tBoard('board.view.dontRepeat'));
  return lines.join('\n');
}

function itemText(card: Card): string {
  const keys = Object.entries(card.keys).map(([t, k]) => `${t} ${k}`).join(', ');
  const writes = card.writes.map((w) => `- ${w.at} ${w.station} ${w.op}: ${Object.entries(w.targets).map(([t, s]) => `${t} ${statusLabel(s.status)}`).join(', ')}`);
  return [tBoard('board.view.itemLine', { id: card.id, keys: keys || tBoard('board.view.noKey'), title: card.title }), ...writes].join('\n');
}

export interface PendingWrite {
  item: string;
  title: string;
  target: string;
  status: TargetStatus;
  reason?: string;
  at: string;
  station: string;
  op: string;
  stamp: string;
  fields: Record<string, string | string[]>;
  /** A chamada pronta para o destino; sem ela, a escrita espera a chave de outro item. */
  call?: { tool: string; args: Record<string, unknown>; note?: string };
  /** Há aval do board ainda não usado: a gravação não pergunta de novo. */
  approved?: boolean;
  /** O texto pronto para colar à mão no destino, com o carimbo (FR-032). */
  copy?: string;
}

export interface PendingFilter {
  target?: string;
  item?: string;
  status?: TargetStatus;
}

function pendingEntry(item: Item, write: Item['writes'][number], name: string, copy?: CopyContext): PendingWrite {
  const tw = write.targets[name]!;
  return {
    item: item.id,
    title: title(item),
    target: name,
    status: tw.status,
    ...(tw.reason ? { reason: tw.reason } : {}),
    at: write.at,
    station: write.station,
    op: write.op,
    stamp: write.stamp,
    fields: tw.fields,
    ...(tw.call ? { call: tw.call } : {}),
    ...(tw.approval && !tw.approval.used ? { approved: true } : {}),
    ...(copy ? { copy: copyText(write, tw, name, copy) } : {}),
  };
}

function itemPending(item: Item, filter: PendingFilter, copy?: CopyContext): PendingWrite[] {
  const wanted = (name: string, status: TargetStatus) => (filter.target === undefined || name === filter.target) && OPEN.includes(status) && (filter.status === undefined || status === filter.status);
  return item.writes.flatMap((write) => Object.keys(write.targets).filter((name) => wanted(name, write.targets[name]!.status)).map((name) => pendingEntry(item, write, name, copy)));
}

export function pendingWrites(items: Item[], filter: PendingFilter = {}, copy?: CopyContext): PendingWrite[] {
  const out = items.filter((i) => filter.item === undefined || i.id === filter.item || Object.values(i.keys).includes(filter.item)).flatMap((i) => itemPending(i, filter, copy));
  return out.sort((a, b) => (a.at === b.at ? (a.item < b.item ? -1 : 1) : a.at < b.at ? -1 : 1));
}

export function pendingText(list: PendingWrite[]): string {
  if (list.length === 0) return tBoard('board.view.nothingPending');
  const json = JSON.stringify(list, null, 2);
  return list.length === 1 ? tBoard('board.view.pendingOne', { list: json }) : tBoard('board.view.pendingMany', { count: list.length, list: json });
}

/** O item inteiro em texto, para a estação ler um item do board como leria a issue na origem. */
function sourceLine(s: NonNullable<Card['source']>): string {
  const extra = [s.type && tBoard('board.view.sourceType', { type: s.type }), s.status && tBoard('board.view.sourceStatus', { status: s.status })].filter(Boolean).map((t) => ` · ${t}`).join('');
  return tBoard('board.view.sourceLine', { name: s.name, key: s.key, extra, readAt: s.readAt });
}

function writeLines(w: CardWrite): string[] {
  return [`- ${w.at} · ${w.station} · ${w.op} · ${w.stamp}`, ...Object.entries(w.html ?? {}).map(([f, v]) => `  ${f}: ${Array.isArray(v) ? v.join(', ') : v}`)];
}

/** O item inteiro em texto, para a estação ler um item do board como leria a issue na origem. */
export function itemDetailText(card: Card): string {
  const s = card.source;
  const lines = [
    tBoard('board.view.detailHead', { id: card.id, title: card.title }),
    tBoard('board.view.keys', { keys: Object.entries(card.keys).map(([t, k]) => `${t} ${k}`).join(', ') || tBoard('board.view.noKeys') }),
    ...(s ? [sourceLine(s)] : []),
    tBoard('board.view.state', { state: card.state || tBoard('board.view.noState'), station: card.station ? tBoard('board.view.lastStation', { station: card.station }) : '' }),
  ];
  if (s?.description) lines.push('', tBoard('board.view.text'), s.description);
  if (card.writes.length) lines.push('', tBoard('board.view.writes'), ...card.writes.flatMap(writeLines));
  return lines.join('\n');
}
