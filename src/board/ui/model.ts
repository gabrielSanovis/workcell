import { tBoardBoth } from '../../i18n/board-both.js';
import { tBoardUi } from '../../i18n/board-ui.js';
import type { TargetStatus } from '../items.js';
import { newestByKind, waitingNote, type WaitingLine } from '../approval-state.js';
import type { BoardData, Card } from '../view.js';

/**
 * A parte da tela que não depende do DOM: filtros, agrupamento por coluna e as mensagens que os
 * botões põem na caixa de entrada da pessoa (contracts/board.md#ações-da-tela).
 */

export interface ScreenFilter {
  target: string;
  status: TargetStatus | '';
}

export function visibleCards(data: BoardData, filter: ScreenFilter): Card[] {
  return data.items.filter((card) => {
    if (filter.target && card.keys[filter.target] === undefined && card.targets[filter.target] === undefined) return false;
    if (!filter.status) return true;
    const statuses = filter.target ? [card.targets[filter.target]] : Object.values(card.targets);
    return statuses.includes(filter.status);
  });
}

export function byColumn(data: BoardData, cards: Card[]): Map<string, Card[]> {
  const out = new Map<string, Card[]>(data.columns.map((c) => [c.state, []]));
  for (const card of cards) out.get(card.state)?.push(card);
  return out;
}

/** Pedido ao Claude: abrir de novo o board só com este item, que traz o texto de cada escrita. */
export function detailRequest(card: Card): string {
  return tBoardUi('boardUi.detailRequest', { id: card.id });
}

/** Os campos de texto do lote vão em HTML canônico; título e rótulos vão como texto. */
export function isHtml(value: string): boolean {
  return value.trimStart().startsWith('<');
}

export const shortSha = (sha: string): string => sha.slice(0, 7);

/** The pull request's state as one word: a draft is an open one that is not ready. */
export function pullRequestLabel({ number, state, draft }: NonNullable<NonNullable<Card['code']>['pullRequest']>): string {
  return `#${number} ${tBoardUi(state === 'open' && draft ? 'boardUi.pr.draft' : `boardUi.pr.${state}`)}`;
}

/** The checks, with the commit they are of when it is known. */
export function checksLabel({ state, sha }: NonNullable<NonNullable<Card['code']>['checks']>): string {
  return `${tBoardUi(`boardUi.checks.${state}`)}${sha === undefined ? '' : ` · ${shortSha(sha)}`}`;
}

/** Só endereço web vira link: o resto do texto aparece, mas não navega. */
export function safeHref(href: string): string | undefined {
  return /^https?:\/\//i.test(href) ? href : undefined;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const OPEN: ReadonlySet<TargetStatus> = new Set(['to-push', 'pending']);

/** As escritas daquele destino que ainda não chegaram lá. */
export function openTargets(card: Card, target: string): NonNullable<Card['writes'][number]['targets'][string]>[] {
  return card.writes.flatMap((w) => {
    const tw = w.targets[target];
    return tw && OPEN.has(tw.status) ? [tw] : [];
  });
}

/** The lines still to confirm for the target. */
export const waitingLines = (card: Card, target: string): WaitingLine[] => newestByKind(openTargets(card, target).flatMap((tw) => tw.waiting ?? []));

/** Whether the target shows as approved: not while any of its writes waits for a line to be confirmed. */
export const isApproved = (card: Card, target: string): boolean => waitingLines(card, target).length === 0 && openTargets(card, target).some((tw) => tw.approved);

export const canWithdraw = (card: Card, target: string): boolean => openTargets(card, target).some((tw) => tw.withdrawable);

/** What the person should know about the lines sent for the target. */
export function approvalNotes(card: Card, target: string): string[] {
  const old = openTargets(card, target).some((tw) => tw.noMessageRecord);
  return [...waitingLines(card, target).map((w) => waitingNote(w, formatDate(w.at))), ...(old ? [tBoardBoth('boardUi.noMessageRecordNote')] : [])];
}

/**
 * The text of the approve button. It stays while a line waits, because the conversation of that line may
 * not go on and another one can send it again; the text says it is again.
 */
export function approveLabel(card: Card, target: string, name: string): string {
  const again = waitingLines(card, target).some((w) => w.kind === 'approve');
  return tBoardUi(again ? 'boardUi.approveAgainFor' : 'boardUi.approveFor', { target: name });
}

/** Destinos com algo a subir neste item. */
export function openTargetNames(card: Card): string[] {
  return [...new Set(card.writes.flatMap((w) => Object.keys(w.targets)))].filter((t) => openTargets(card, t).length > 0).sort();
}

/**
 * A linha de aval do board (contracts/board.md#ações-da-tela): os hashes do texto que a tela mostra,
 * na ordem das escritas. Sem o detalhe do item, a tela não tem o texto e não oferece o aval.
 */
export function approveLine(card: Card, target: string): string | undefined {
  const open = openTargets(card, target);
  if (open.length === 0 || open.some((tw) => tw.hashes === undefined)) return undefined;
  return `Aprovo subir ${card.id} para ${target} (sha256 ${open.flatMap((tw) => tw.hashes!).join(',')})`;
}

export function revokeLine(card: Card, target: string): string {
  return `Retiro o aval de ${card.id} para ${target}`;
}

/** Pedido ao Claude: subir o que está pendente deste item para o destino. */
export function uploadRequest(card: Card, target: string): string {
  return tBoardUi('boardUi.uploadRequest', { id: card.id, target });
}

/**
 * A linha que a pessoa envia quando gravou à mão no destino (FR-033): o board confere o formato da
 * chave e, como no aval, os hashes do texto que a tela mostrou.
 */
export function syncedLine(card: Card, target: string, key: string): string | undefined {
  const k = key.trim();
  const open = openTargets(card, target);
  if (!k || /\s/.test(k) || open.length === 0 || open.some((tw) => tw.hashes === undefined)) return undefined;
  return `Sincronizei à mão ${card.id} no ${target} com a chave ${k} (sha256 ${open.flatMap((tw) => tw.hashes!).join(',')})`;
}

/** O texto de todas as escritas abertas daquele destino, pronto para colar à mão, na ordem. */
export function copyBlock(card: Card, target: string): string | undefined {
  const texts = openTargets(card, target).map((tw) => tw.copy);
  return texts.length && texts.every(Boolean) ? texts.join('\n\n---\n\n') : undefined;
}

/**
 * Pedido ao Claude: reler na origem os itens que a tela mostra (FR-006, FR-010). A tela não chama a
 * origem; quem lê é o Claude, e o hook registra cada leitura no board.
 */
export function rereadRequest(cards: Card[]): string | undefined {
  const keys = [...new Set(cards.flatMap((c) => (c.source && c.source.name !== 'local' ? [c.source.key] : [])))];
  return keys.length ? tBoardUi('boardUi.rereadRequest', { keys: keys.join(', ') }) : undefined;
}
