import { tBoard } from '../i18n/board.js';
import { tBoardBoth } from '../i18n/board-both.js';
import { getLocale, type Locale } from '../i18n/locale.js';
import { approvalState, newestByKind, waitingLabel, waitingNote, type ApprovalState, type WaitingLine } from './approval-state.js';
import type { ItemChecks, ItemCode, ItemPullRequest, StepCall } from './code.js';
import type { BoardConfig as FullConfig } from './config.js';
import { lineHashes, TARGET_STATUSES, type Item, type TargetStatus } from './items.js';

import { afterText, comesAfter, reviewTurn, writeTurn } from './review-turn.js';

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
export interface CardTarget extends ApprovalState {
  status: TargetStatus;
  key?: string;
  reason?: string;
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
  /** The branch and the pull request, in a plant with a forge. What came from the forge is data. */
  code?: CardCode;
}

export interface CardCode {
  branch: string;
  pullRequest?: Pick<ItemPullRequest, 'number' | 'url' | 'state' | 'draft' | 'headSha'> & Partial<Pick<ItemPullRequest, 'title' | 'body'>>;
  checks?: Omit<ItemChecks, 'readAt'>;
  /** Only in the detail. */
  base?: string;
  remote?: string;
  commits?: ItemCode['commits'];
  reviews?: ItemCode['reviews'];
  reports?: ItemCode['reports'];
  threads?: ItemCode['threads'];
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
const ATTENTION: TargetStatus[] = ['pending', 'to-push', 'synced-manually', 'pushed'];

/** O nome da situação para a pessoa; o valor (`to-push`...) é contrato e não muda com o idioma. */
export const statusLabel = (status: TargetStatus): string => tBoardBoth(`boardUi.status.${status}`);

/** Escritas que ainda não chegaram ao destino. */
const OPEN: readonly TargetStatus[] = ['to-push', 'pending'];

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
  /** The argument with the text of each tool of a forge. */
  textFields?: Record<string, string>;
  person: string;
}

/**
 * O texto de uma escrita pronto para colar à mão no destino (FR-032): cada campo convertido e o
 * carimbo no formato do destino, com a origem "à mão", porque a gravação não passa pela fábrica.
 */
export function copyText(write: Item['writes'][number], tw: Item['writes'][number]['targets'][string], target: string, copy: CopyContext): string {
  // The approved summary of a review by steps has marks where the links go; its last step has the text without them.
  const last = tw.steps?.find((s) => s.step === 'submit');
  const summary = last?.args[copy.textFields?.[last.tool] ?? ''];
  const fields = Object.entries({ ...tw.fields, ...(typeof summary === 'string' ? { comment: summary } : {}) }).map(([name, v]) => `${name}:\n${Array.isArray(v) ? v.join(', ') : v}`);
  const format = copy.stampFormats[target] ?? '\n\n{stamp}';
  const stamp = format.replace('{stamp}', `${write.stamp} · aval de ${copy.person || '<seu nome>'} (à mão)`);
  return `${fields.join('\n\n')}${stamp}`;
}

/** Only an open write waits for something or can use an approval. */
const openState = (item: Item, name: string, tw: Item['writes'][number]['targets'][string]): ApprovalState => (OPEN.includes(tw.status) ? approvalState(item, name, tw) : {});

function cardTarget(item: Item, write: Item['writes'][number], name: string, detail: boolean, copy?: CopyContext): CardTarget {
  const tw = write.targets[name]!;
  const out: CardTarget = { status: tw.status };
  if (tw.key) out.key = tw.key;
  if (tw.reason) out.reason = tw.reason;
  Object.assign(out, openState(item, name, tw));
  if (detail) Object.assign(out, { fields: tw.fields, hashes: lineHashes(tw) });
  if (detail && copy && OPEN.includes(tw.status)) out.copy = copyText(write, tw, name, copy);
  return out;
}

function cardWrite(item: Item, write: Item['writes'][number], detail: boolean, copy?: CopyContext): CardWrite {
  const targets = Object.fromEntries(Object.keys(write.targets).map((name) => [name, cardTarget(item, write, name, detail, copy)]));
  return { at: write.at, station: write.station, stamp: write.stamp, op: write.op, targets, ...(detail ? { html: write.html } : {}) };
}

function cardSource(item: Item, detail: boolean): Card['source'] {
  if (!item.source) return undefined;
  const { name, key, type, status, updated, readAt, description } = item.source;
  return { name, key, readAt, ...(type ? { type } : {}), ...(status ? { status } : {}), ...(updated ? { updated } : {}), ...(detail && description ? { description } : {}) };
}

function cardCode(code: ItemCode, detail: boolean): CardCode {
  const { branch, base, remote, commits, reviews, reports, threads, pullRequest: pr, checks } = code;
  const { title, body } = pr ?? {};
  return {
    branch,
    ...(pr ? { pullRequest: { number: pr.number, url: pr.url, state: pr.state, draft: pr.draft, headSha: pr.headSha, ...(detail ? { title: title!, body: body! } : {}) } } : {}),
    ...(checks ? { checks: { ...(checks.sha === undefined ? {} : { sha: checks.sha }), state: checks.state, failing: checks.failing } } : {}),
    ...(detail ? { base, ...(remote ? { remote: remote.sha } : {}), commits, reviews, ...(reports ? { reports } : {}), threads } : {}),
  };
}

export function toCard(item: Item, detail = false, copy?: CopyContext): Card {
  const card: Card = {
    id: item.id,
    title: title(item),
    state: item.state ?? '',
    keys: item.keys,
    targets: targetStatuses(item),
    updatedAt: updatedAt(item),
    writes: item.writes.map((w) => cardWrite(item, w, detail, copy)),
  };
  const source = cardSource(item, detail);
  if (source) card.source = source;
  if (item.code) card.code = cardCode(item.code, detail);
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

/** The lines still to confirm of an item in a target. */
const cardWaiting = (card: Card, target: string): WaitingLine[] => newestByKind(card.writes.flatMap((w) => w.targets[target]?.waiting ?? []));

/** How many items have each kind of line to confirm in the target. */
function waitingCounts(data: BoardData, target: string): [string, number][] {
  const counts = new Map<string, number>();
  for (const label of data.items.flatMap((c) => cardWaiting(c, target)).map(waitingLabel)) counts.set(label, (counts.get(label) ?? 0) + 1);
  return [...counts];
}

/** What the model must not do about the lines shown: it does not approve or confirm in the person's place. */
function lineRules(states: Pick<ApprovalState, 'waiting' | 'noMessageRecord'>[]): string[] {
  const waiting = states.flatMap((s) => s.waiting ?? []);
  return [
    ...(waiting.length > 0 || states.some((s) => s.noMessageRecord) ? [tBoard('board.view.lineRule')] : []),
    ...(waiting.some((w) => w.kind !== 'approve') ? [tBoard('board.view.syncedRule')] : []),
  ];
}

function targetLine(data: BoardData, target: BoardConfig['targets'][number]): string {
  const statuses = TARGET_STATUSES.map((s): [string, number] => [statusLabel(s), data.items.filter((c) => c.targets[target.name] === s).length]).filter(([, n]) => n > 0);
  const counts = [...statuses, ...waitingCounts(data, target.name)];
  const text = counts.length ? counts.map(([label, n]) => `${label}: ${n}`).join(', ') : tBoard('board.view.nothingWritten');
  return `- ${target.displayName} (${target.name}): ${text}`;
}

export function emptyText(factory: string): string {
  return tBoardBoth('boardUi.empty', { factory });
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
  lines.push(...lineRules(data.items.flatMap((c) => c.writes.flatMap((w) => Object.values(w.targets)))));
  lines.push(tBoard('board.view.dontRepeat'));
  return lines.join('\n');
}

/** The status of a write in a target and, when it has one, the state of its approval. */
function writeStatus(tw: CardTarget): string {
  const state = [
    ...(tw.approved ? [tBoardBoth('boardUi.approved')] : []),
    ...(tw.waiting ?? []).map(waitingLabel),
    ...(tw.noMessageRecord ? [tBoardBoth('boardUi.noMessageRecord')] : []),
  ];
  return `${statusLabel(tw.status)}${state.length ? ` (${state.join(', ')})` : ''}`;
}

const stateNotes = (state: ApprovalState): string[] => [...(state.waiting ?? []).map((w) => waitingNote(w, w.at)), ...(state.noMessageRecord ? [tBoardBoth('boardUi.noMessageRecordNote')] : [])];

/** What the lines of the item still depend on, once for each target. */
function itemNotes(card: Card): string[] {
  const targets = card.writes.flatMap((w) => Object.entries(w.targets));
  return [...new Set(targets.flatMap(([name, tw]) => stateNotes(tw).map((note) => `- ${name}: ${note}`)))];
}

function itemText(card: Card): string {
  const keys = Object.entries(card.keys).map(([t, k]) => `${t} ${k}`).join(', ');
  const writes = card.writes.map((w) => `- ${w.at} ${w.station} ${w.op}: ${Object.entries(w.targets).map(([t, s]) => `${t} ${writeStatus(s)}`).join(', ')}`);
  return [tBoard('board.view.itemLine', { id: card.id, keys: keys || tBoard('board.view.noKey'), title: card.title }), ...writes, ...itemNotes(card)].join('\n');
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
  /** In a forge: why there is no call to make now, and what to do. */
  waitsFor?: string;
  /** The steps of a review that are not done, in order. */
  steps?: string[];
  /** Há aval do board confirmado e ainda não usado: a gravação não pergunta de novo. */
  approved?: boolean;
  /** The lines received and not confirmed yet, which are not approvals. */
  waiting?: (WaitingLine & { note: string })[];
  /** Why the board approval of this write does not count. */
  approvalNote?: string;
  /** O texto pronto para colar à mão no destino, com o carimbo (FR-032). */
  copy?: string;
}

export interface PendingFilter {
  target?: string;
  item?: string;
  status?: TargetStatus;
}

/** The approval state as the model reads it, with what each part means. */
function pendingState({ approved, waiting, noMessageRecord }: ApprovalState): Pick<PendingWrite, 'approved' | 'waiting' | 'approvalNote'> {
  return {
    ...(approved !== undefined && { approved }),
    ...(waiting && { waiting: waiting.map((w) => ({ ...w, note: waitingNote(w, w.at) })) }),
    ...(noMessageRecord && { approvalNote: tBoardBoth('boardUi.noMessageRecordNote') }),
  };
}

const stepName = ({ step, finding }: StepCall): string => (finding === undefined ? step : `${step} ${finding}`);

/** The call to make now. A write of the forge may have one that must not go out yet, or be a review by steps. */
function pendingCall(item: Item, write: Item['writes'][number], tw: Item['writes'][number]['targets'][string]): Pick<PendingWrite, 'call' | 'waitsFor' | 'steps'> {
  if (!tw.hold && !tw.steps) return tw.call ? { call: tw.call } : {};
  const { call, waits } = writeTurn(item, write, tw);
  const steps = tw.steps ? { steps: reviewTurn(item.code, write, tw).left.map(stepName) } : {};
  return { ...(call ? { call } : { waitsFor: waits ?? '' }), ...steps };
}

function pendingEntry(items: Item[], item: Item, write: Item['writes'][number], name: string, copy?: CopyContext): PendingWrite {
  const tw = write.targets[name]!;
  const first = comesAfter(items, write);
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
    ...(first ? { waitsFor: afterText(first) } : pendingCall(item, write, tw)),
    ...pendingState(openState(item, name, tw)),
    ...(copy ? { copy: copyText(write, tw, name, copy) } : {}),
  };
}

function itemPending(items: Item[], item: Item, filter: PendingFilter, copy?: CopyContext): PendingWrite[] {
  const wanted = (name: string, status: TargetStatus) => (filter.target === undefined || name === filter.target) && OPEN.includes(status) && (filter.status === undefined || status === filter.status);
  return item.writes.flatMap((write) => Object.keys(write.targets).filter((name) => wanted(name, write.targets[name]!.status)).map((name) => pendingEntry(items, item, write, name, copy)));
}

export function pendingWrites(items: Item[], filter: PendingFilter = {}, copy?: CopyContext): PendingWrite[] {
  const out = items.filter((i) => filter.item === undefined || i.id === filter.item || Object.values(i.keys).includes(filter.item)).flatMap((i) => itemPending(items, i, filter, copy));
  const order = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1);
  return out.sort((a, b) => order(a.at, b.at) || order(a.item, b.item));
}

export function pendingText(list: PendingWrite[]): string {
  if (list.length === 0) return tBoard('board.view.nothingPending');
  const json = JSON.stringify(list, null, 2);
  const text = list.length === 1 ? tBoard('board.view.pendingOne', { list: json }) : tBoard('board.view.pendingMany', { count: list.length, list: json });
  return [...lineRules(list.map((p) => ({ waiting: p.waiting ?? [], ...(p.approvalNote && { noMessageRecord: true }) }))), text].join('\n');
}

/** O item inteiro em texto, para a estação ler um item do board como leria a issue na origem. */
function sourceLine(s: NonNullable<Card['source']>): string {
  const extra = [s.type && tBoard('board.view.sourceType', { type: s.type }), s.status && tBoard('board.view.sourceStatus', { status: s.status })].filter(Boolean).map((t) => ` · ${t}`).join('');
  return tBoard('board.view.sourceLine', { name: s.name, key: s.key, extra, readAt: s.readAt });
}

function writeLines(w: CardWrite): string[] {
  return [`- ${w.at} · ${w.station} · ${w.op} · ${w.stamp}`, ...Object.entries(w.html ?? {}).map(([f, v]) => `  ${f}: ${Array.isArray(v) ? v.join(', ') : v}`)];
}

const checksText = ({ state, sha, failing }: NonNullable<CardCode['checks']>): string => `${state}${sha === undefined ? '' : ` (${sha})`}${failing.length ? `: ${failing.join(', ')}` : ''}`;

const pullRequestLine = ({ number, state, draft, headSha, url, title }: NonNullable<CardCode['pullRequest']>): string => `- pull request: #${number} · ${state}${draft ? ' (draft)' : ''} · ${headSha} · ${url} · ${title ?? ''}`;

const threadLine = ({ comment, author, path, line, resolved, url }: ItemCode['threads'][number]): string => `- comment: ${comment} · ${author ?? ''} · ${path ?? ''}:${line ?? ''}${resolved ? ' (resolved)' : ''} · ${url}`;

/** The branch, the pull request and the reviews. The titles, the names and the body came from the forge. */
function codeLines({ branch, base, remote, commits = [], pullRequest: pr, checks, reviews, reports, threads = [] }: CardCode): string[] {
  return [
    tBoard('board.view.code'),
    `- branch: ${branch} · base: ${base ?? ''}${remote === undefined ? '' : ` · remote: ${remote}`}`,
    ...commits.map((c) => `- commit: ${c.sha} · ${c.station} · ${c.at} · ${c.subject}`),
    ...(pr ? [pullRequestLine(pr)] : []),
    ...(checks ? [`- checks: ${checksText(checks)}`] : []),
    ...reviewLines(reviews ?? []),
    ...reportLines(reports),
    ...threads.map(threadLine),
    ...(pr?.body ? ['', pr.body] : []),
  ];
}

const reportLines = (reports: ItemCode['reports'] = []): string[] => reports.map((r) => `- report: ${r.sha} · ${r.station} · ${r.at}${r.route === undefined ? '' : ` · route: ${r.route}`}`);

function reviewLines(reviews: ItemCode['reviews']): string[] {
  const findings = (r: ItemCode['reviews'][number]): string[] => r.findings.map((f) => `  ${f.id} · ${f.severity}${f.path === undefined ? '' : ` · ${f.path}:${f.line ?? ''}`}${f.comment === undefined ? '' : ` · ${f.comment}`}`);
  return reviews.flatMap((r) => [`- review: ${r.sha} · ${r.station} · ${r.at}${r.route === undefined ? '' : ` · route: ${r.route}`}${r.url === undefined ? '' : ` · ${r.url}`}`, ...findings(r)]);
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
  if (card.code) lines.push('', ...codeLines(card.code));
  if (s?.description) lines.push('', tBoard('board.view.text'), s.description);
  if (card.writes.length) lines.push('', tBoard('board.view.writes'), ...card.writes.flatMap(writeLines));
  return lines.join('\n');
}
