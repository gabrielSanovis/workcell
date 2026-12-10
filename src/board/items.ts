import { tBoard } from '../i18n/board.js';
import type { BoardStore } from './store.js';

/**
 * O item do board e as regras dele (docs/specs/005-board-local/data-model.md#item). Funções puras sobre o
 * item, mais as gravações no `BoardStore`.
 */

export const TARGET_STATUSES = ['a-subir', 'enviado', 'pendente', 'sincronizado-a-mao'] as const;
export type TargetStatus = (typeof TARGET_STATUSES)[number];

/** Situação por destino: para onde cada uma pode ir. `enviado` e `sincronizado-a-mao` são finais. */
const NEXT: Record<TargetStatus, readonly TargetStatus[]> = {
  'a-subir': ['enviado', 'pendente', 'sincronizado-a-mao'],
  pendente: ['enviado', 'pendente', 'sincronizado-a-mao'],
  enviado: [],
  'sincronizado-a-mao': [],
};

export interface Approval {
  by: string;
  at: string;
  /** sha256 de cada campo de texto convertido, na ordem da escrita (R10). */
  hashes: string[];
  /** Gasto pelo hook antes da chamada sair (`board.mjs reserve`): o aval libera uma chamada só. */
  used: boolean;
  usedAt?: string;
}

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
}

/**
 * O que a linha de aval da tela cita de uma escrita: os hashes do texto e a identidade dela (`id`), que
 * existe também para a escrita sem campo de texto (transição ou link sem comentário). Sem isso, uma
 * escrita sem texto passava com qualquer linha.
 */
export function lineHashes(tw: TargetWrite): string[] {
  return [...Object.values(tw.hashes), ...(tw.id ? [tw.id] : [])];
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
  return { ...rest, ...extra, status: next, ...(next === 'pendente' ? { reason: extra.reason ?? current.reason ?? tBoard('board.items.noReason') } : {}) };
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
