import { tBoard } from '../i18n/board.js';
import type { BasedOn, HoldCode, ItemCode, StepCall, WriteFinding } from './code.js';
import type { BoardStore } from './store.js';

/**
 * O item do board e as regras dele (docs/specs/005-board-local/data-model.md#item). Funções puras sobre o
 * item, mais as gravações no `BoardStore`.
 */

export const TARGET_STATUSES = ['to-push', 'pushed', 'pending', 'synced-manually'] as const;
export type TargetStatus = (typeof TARGET_STATUSES)[number];

/** Situação por destino: para onde cada uma pode ir. `pushed` e `synced-manually` são finais. */
const NEXT: Record<TargetStatus, readonly TargetStatus[]> = {
  'to-push': ['pushed', 'pending', 'synced-manually'],
  pending: ['pushed', 'pending', 'synced-manually'],
  pushed: [],
  'synced-manually': [],
};

export interface Approval {
  by: string;
  at: string;
  /** sha256 de cada campo de texto convertido, na ordem da escrita (R10). */
  hashes: string[];
  /** Gasto pelo hook antes da chamada sair (comando `reserve`): o aval libera uma chamada só. */
  used: boolean;
  usedAt?: string;
  /** The session and the message that confirmed it; without them, it does not release a write. */
  session?: string;
  message?: string;
  /** The line of the message, so that the hook can look for it again before using the approval. */
  line?: string;
}

/** Whether the approval says which line of which message gave it; one given before issue #135 does not. */
export const isConfirmed = (approval: Partial<Approval>): boolean => Boolean(approval.session && approval.message && approval.line);

/** A line the person sent that waits for its message to be found in the conversation (requests.ts). */
export interface LineRequest {
  kind: 'approve' | 'synced';
  target: string;
  /** The line as sent, without the spaces around it. */
  line: string;
  session: string;
  /** The message's identifier, as the provider gives it to the hook. */
  message: string;
  by: string;
  at: string;
}

/**
 * What a line of a message asked of the item, kept after it was confirmed, used, withdrawn or dropped: the
 * same message does not ask for it again (requests.ts). The session is left out on purpose: a replay that
 * claims another session is still a replay. So is the key of a 'synced' line: a message gives one key only.
 */
export type HandledLine = Pick<LineRequest, 'kind' | 'target' | 'message'>;

/** Uma escrita da fábrica num destino. */
export interface TargetWrite {
  status: TargetStatus;
  /** Cada campo já convertido para o destino (texto ou lista). */
  fields: Record<string, string | string[]>;
  /** sha256 do texto normalizado de cada campo de texto. */
  hashes: Record<string, string>;
  /** Identidade da escrita neste destino (sha256 do item, da escrita e da chamada), gravada com o lote. */
  id?: string;
  reason?: string;
  key?: string;
  sentAt?: string;
  approval?: Approval;
  /**
   * A chamada pronta para o servidor MCP do destino (nome completo da ferramenta), com os marcadores
   * de chave que a estação completa. Sem ela, a escrita espera a chave de outro item no destino.
   */
  call?: {
    tool: string;
    args: Record<string, unknown>;
    note?: string;
    /** Marcador de chave na chamada → item criado no mesmo lote: o resultado confere a chave dele. */
    placeholders?: Record<string, string>;
  };
  /** The calls of a review published by steps, in order, in the place of `call` (spec 009). */
  steps?: StepCall[];
  /** In a forge: why the call may not go out now; the status is `pending`. */
  hold?: HoldCode;
  /** In a forge: the pull request the call was built on. */
  basedOn?: BasedOn;
  /** The first step of a review failed at this instant: the next try needs reads after it. */
  retryAt?: string;
}

export interface ItemWrite {
  at: string;
  station: string;
  stamp: string;
  op: string;
  /** Os campos como foram aprovados, no formato único (HTML canônico ou texto). */
  html: Record<string, string | string[]>;
  targets: Record<string, TargetWrite>;
  /** sha256 da estação, da issue e do texto do lote: uma nova tentativa do mesmo lote não duplica a escrita. */
  batch?: string;
  /** Posição da escrita no lote, a partir de 0. */
  batchIndex?: number;
  /** The attributes of a write of a forge (`commit`, `to`), which a tracker's call has in it. */
  attrs?: Record<string, string>;
  /** The commit a comment on the issue is about, when it is the brief for QA of a description (delivery.ts). */
  about?: string;
  /** The findings of a review; the text of each one is in `html`, as `finding:<id>`. */
  findings?: WriteFinding[];
}

/**
 * O que a linha de aval da tela cita de uma escrita: os hashes do texto e a identidade dela (`id`), que
 * existe também para a escrita sem campo de texto (transição ou link sem comentário). Sem isso, uma
 * escrita sem texto passava com qualquer linha.
 */
export function lineHashes(tw: TargetWrite): string[] {
  return [...Object.values(tw.hashes), ...(tw.id ? [tw.id] : [])];
}

/**
 * Whether a line of the person is about this write: it cites all of the write's hashes. A line left by a
 * conversation that ended says nothing about the writes recorded after it, even for the same item and target.
 */
export function citesWrite(line: string, tw: Pick<TargetWrite, 'hashes' | 'id'>): boolean {
  const cited = new Set((/\(sha256 ([0-9a-f,\s]*)\)/.exec(line)?.[1] ?? '').split(',').map((h) => h.trim()));
  return [...Object.values(tw.hashes ?? {}), ...(tw.id ? [tw.id] : [])].every((h) => cited.has(h));
}

export interface SourceInfo {
  name: string;
  key: string;
  type?: string;
  status?: string;
  summary?: string;
  /** Texto da origem guardado como dado, nunca como instrução (FR-011). */
  description?: string;
  updated?: string;
  readAt: string;
}

export interface Item {
  id: string;
  source?: SourceInfo;
  parent?: string;
  ref?: string;
  state?: string;
  station?: string;
  keys: Record<string, string>;
  writes: ItemWrite[];
  /** Lines still to confirm, which are not approvals; absent when there is none. */
  requests?: LineRequest[];
  /** The lines already handled, never pruned: an old message can be sent to the hook again at any time. */
  handledLines?: HandledLine[];
  /** The branch, the pull request and the reviews of the item, in a plant with a forge (spec 009). */
  code?: ItemCode;
  changedAtSource?: boolean;
  missingAtSource?: boolean;
}

export type SourceRead = Omit<SourceInfo, 'readAt'> & { readAt: string; missing?: false } | { name: string; key: string; readAt: string; missing: true };

export function sourceItemId(source: string, key: string): string {
  return `${source}-${key}`;
}

function pick(read: Omit<SourceInfo, 'readAt'>): Partial<SourceInfo> {
  const out: Partial<SourceInfo> = {};
  for (const k of ['type', 'status', 'summary', 'description', 'updated'] as const) if (read[k] !== undefined) out[k] = read[k];
  return out;
}

/** Houve escrita da fábrica enviada a este destino desde o instante dado? */
function sentSince(item: Item, target: string, since: string): boolean {
  return item.writes.some((w) => {
    const sentAt = w.targets[target]?.sentAt;
    return sentAt !== undefined && sentAt >= since;
  });
}

/**
 * Registra uma leitura da origem. A mudança na origem é vista pela data de atualização (R2): se ela
 * mudou e nenhuma escrita da fábrica foi enviada desde a leitura anterior, alguém mexeu lá.
 */
export function applySourceRead(item: Item | undefined, read: SourceRead): Item {
  const base: Item = item ?? { id: sourceItemId(read.name, read.key), keys: { [read.name]: read.key }, writes: [] };
  if (read.missing) return { ...base, missingAtSource: true, ...(base.source ? { source: { ...base.source, readAt: read.readAt } } : {}) };
  const previous = base.source;
  // Uma leitura com menos campos (ex.: `fields` sem `issuetype`) não apaga o que a anterior trouxe.
  const info: SourceInfo = { ...(previous ? pick(previous) : {}), name: read.name, key: read.key, readAt: read.readAt, ...pick(read) };
  let changed = base.changedAtSource ?? false;
  if (previous?.updated && info.updated && info.updated !== previous.updated) changed = !sentSince(base, read.name, previous.readAt);
  return { ...base, source: info, keys: { ...base.keys, [read.name]: read.key }, changedAtSource: changed, missingAtSource: false };
}

export class TransitionError extends Error {}

/** Muda a situação de uma escrita num destino, conferindo a transição do data-model. */
export function moveTarget(current: TargetWrite, next: TargetStatus, extra: Partial<Pick<TargetWrite, 'reason' | 'key' | 'sentAt'>> = {}): TargetWrite {
  if (!NEXT[current.status].includes(next)) throw new TransitionError(tBoard('board.items.badTransition', { from: current.status, to: next }));
  const rest = { ...current };
  delete rest.reason;
  delete rest.hold;
  return { ...rest, ...extra, status: next, ...(next === 'pending' ? { reason: extra.reason ?? current.reason ?? tBoard('board.items.noReason') } : {}) };
}

/** Grava no board a leitura de uma issue na origem e liga a chave ao item. */
export async function recordSourceRead(store: BoardStore, read: SourceRead): Promise<Item> {
  const id = sourceItemId(read.name, read.key);
  const item = await store.updateItem<Item>(id, (current) => applySourceRead(current, read));
  await store.addKeys({ [`${read.name}:${read.key}`]: id });
  return item;
}

/** Origem dos itens criados no próprio board, a partir de um texto colado na conversa. */
export const LOCAL_SOURCE = 'local';
/** Chave local: minúscula, para nunca ser confundida com uma chave do Jira (`PROJETO-123`). */
export const LOCAL_KEY = /^local-\d+$/;

export interface LocalItemInput {
  title: string;
  /** Tipo de issue inferido pelo `/factory` (ex.: História), que escolhe o roteiro. */
  type: string;
  /** O texto colado, guardado como veio: é dado, nunca instrução (FR-011). */
  text: string;
  at: string;
}

/**
 * Cria no board o item de uma tarefa colada sem chave (FR-002a). A chave é do board (`local-<n>`)
 * e o item nasce sem chave em destino externo: ele sobe para lá como uma issue nova.
 */
export async function createLocalItem(store: BoardStore, input: LocalItemInput): Promise<Item> {
  const key = `${LOCAL_SOURCE}-${await store.nextSequence(LOCAL_SOURCE)}`;
  const item: Item = {
    id: key,
    keys: { [LOCAL_SOURCE]: key },
    writes: [],
    source: { name: LOCAL_SOURCE, key, type: input.type, summary: input.title, description: input.text, readAt: input.at },
  };
  await store.updateItem<Item>(key, () => item);
  await store.addKeys({ [`${LOCAL_SOURCE}:${key}`]: key });
  return item;
}

/** The target statuses of board format 1 (factories before `schemaVersion` 3), by the current name. */
const FORMAT_1_STATUS: Record<TargetStatus, string> = {
  'to-push': 'a-subir',
  pushed: 'enviado',
  pending: 'pendente',
  'synced-manually': 'sincronizado-a-mao',
};
const FROM_FORMAT_1: Record<string, TargetStatus> = Object.fromEntries(Object.entries(FORMAT_1_STATUS).map(([now, before]) => [before, now as TargetStatus]));

/** Every status of an item as read from disk, changed by `rename`; anything else is kept as it is. */
function mapStatuses<T>(raw: T, rename: (status: string) => string | undefined): T {
  const item = raw as { writes?: unknown };
  if (typeof raw !== 'object' || raw === null || !Array.isArray(item.writes)) return raw;
  const writes = (item.writes as unknown[]).map((w) => {
    const targets = (w as { targets?: unknown } | null)?.targets;
    if (typeof targets !== 'object' || targets === null) return w;
    const mapped = Object.fromEntries(
      Object.entries(targets).map(([name, tw]) => {
        const status = (tw as { status?: unknown } | null)?.status;
        const next = typeof status === 'string' ? rename(status) : undefined;
        return [name, next === undefined ? tw : { ...(tw as object), status: next }];
      }),
    );
    return { ...(w as object), targets: mapped };
  });
  return { ...raw, writes };
}

/** An item as the board handles it: the statuses of format 1 read as the current ones (issue #53). */
export function itemFromDisk<T>(raw: T): T {
  return mapStatuses(raw, (s) => (Object.hasOwn(FROM_FORMAT_1, s) ? FROM_FORMAT_1[s] : undefined));
}

/** An item as the board writes it in the given storage format. */
export function itemToDisk<T>(item: T, format: number): T {
  if (format >= 2) return item;
  return mapStatuses(item, (s) => (Object.hasOwn(FORMAT_1_STATUS, s) ? FORMAT_1_STATUS[s as TargetStatus] : undefined));
}
