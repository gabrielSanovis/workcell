import { tBoard } from '../i18n/board.js';
import { getFormat } from '../tracker/registry.js';
import { lineHashes, moveTarget, type Item, type TargetWrite } from './items.js';
import type { Manifest } from './manifest.js';
import { BoardBusyError, BoardReadOnlyError, type BoardStore } from './store.js';

/**
 * As linhas que a pessoa envia na conversa, vindas da tela (docs/specs/005-board-local/contracts/
 * board.md#ações-da-tela). O hook `UserPromptSubmit` as manda para o comando `command`: aprovar,
 * retirar o aval e informar a chave não passam pelo modelo, que não escreve mensagens da pessoa (R10).
 */

export const COMMAND_LINE = /^\s*(Aprovo subir|Retiro o aval de|Sincronizei à mão)\s/;

const APPROVE = /^\s*Aprovo subir (\S+) para (\S+) \(sha256 ([0-9a-f,\s]*)\)\s*\.?\s*$/;
const REVOKE = /^\s*Retiro o aval de (\S+) para (\S+?)\.?\s*$/;
const WITHDRAWAL = /^\s*Retiro o aval de\s/;
const SYNCED = /^\s*Sincronizei à mão (\S+) no (\S+) com a chave (\S+) \(sha256 ([0-9a-f,\s]*)\)\s*\.?\s*$/;

export interface CommandResult {
  line: string;
  ok: boolean;
  message: string;
}

export interface CommandContext {
  store: BoardStore;
  manifest: Manifest;
  /** Quem enviou as linhas (`person` do `factory/local.yaml`). */
  person: string;
  at: string;
  /** The board's command line: only withdrawals run. Set by the code path, never from the input. */
  withdrawOnly?: boolean;
}

class Refused extends Error {}

const OPEN = new Set(['to-push', 'pending']);

/** As escritas daquele destino que ainda não chegaram lá, com a posição de cada uma no item. */
function openWrites(item: Item, target: string): { index: number; tw: TargetWrite; line: string[] }[] {
  return item.writes.flatMap((w, index) => {
    const tw = w.targets[target];
    return tw && OPEN.has(tw.status) ? [{ index, tw, line: lineHashes(tw) }] : [];
  });
}

async function load(ctx: CommandContext, id: string, target: string): Promise<Item> {
  if (!ctx.manifest.targets[target]) throw new Refused(tBoard('board.cmd.noTarget', { target, targets: Object.keys(ctx.manifest.targets).join(', ') }));
  const item = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) ? await ctx.store.readItem<Item>(id) : undefined;
  if (!item) throw new Refused(tBoard('board.cmd.noItem', { id }));
  if (openWrites(item, target).length === 0) throw new Refused(tBoard('board.cmd.nothingOpen', { id, target }));
  return item;
}

function setTarget(item: Item, target: string, change: (tw: TargetWrite) => TargetWrite): Item {
  const writes = item.writes.map((w) => {
    const tw = w.targets[target];
    return tw && OPEN.has(tw.status) ? { ...w, targets: { ...w.targets, [target]: change(tw) } } : w;
  });
  return { ...item, writes };
}

/**
 * A linha cita cada escrita aberta: os hashes do texto e a identidade dela (`lineHashes`), que existe
 * também para a escrita sem texto. Uma escrita que a tela não mostrou não está na linha e a recusa.
 * Roda de novo dentro da trava, sobre o item relido: o que outra sessão gravou no meio também conta.
 */
function checkHashes(item: Item, target: string, list: string, what: 'approve' | 'inform'): void {
  const hashes = new Set(list.split(',').map((h) => h.trim()).filter(Boolean));
  const open = openWrites(item, target);
  if (open.length === 0) throw new Refused(tBoard('board.cmd.nothingOpen', { id: item.id, target }));
  // Escrita gravada antes da identidade e sem texto: nada na linha a prende a ela; só a conversa aprova.
  if (open.some(({ line }) => line.length === 0)) throw new Refused(tBoard('board.cmd.noIdentity', { id: item.id, target }));
  const stale = open.filter(({ line }) => !line.every((h) => hashes.has(h)));
  if (stale.length) throw new Refused(tBoard(what === 'approve' ? 'board.cmd.staleApprove' : 'board.cmd.staleInform', { id: item.id, target }));
}

/**
 * Aval do board (FR-028): vale para as escritas abertas daquele item e destino, e só se os hashes da
 * linha forem os do texto atual de cada uma. Hash velho não grava nada.
 */
async function approve(ctx: CommandContext, id: string, target: string, list: string): Promise<string> {
  const item = await load(ctx, id, target);
  checkHashes(item, target, list, 'approve');
  await ctx.store.updateItem<Item>(id, (current) => {
    const base = current ?? item;
    checkHashes(base, target, list, 'approve');
    return setTarget(base, target, (tw) => ({ ...tw, approval: { by: ctx.person, at: ctx.at, hashes: Object.values(tw.hashes), used: false } }));
  });
  return tBoard('board.cmd.approved', { id, target });
}

async function revoke(ctx: CommandContext, id: string, target: string): Promise<string> {
  const item = await load(ctx, id, target);
  if (!openWrites(item, target).some(({ tw }) => tw.approval)) throw new Refused(tBoard('board.cmd.noApproval', { id, target }));
  await ctx.store.updateItem<Item>(id, (current) =>
    setTarget(current ?? item, target, (tw) => {
      const rest = { ...tw };
      delete rest.approval;
      return rest;
    }),
  );
  return tBoard('board.cmd.revoked', { id, target });
}

/**
 * A pessoa gravou à mão no destino (FR-033): a chave precisa ter o formato do destino. Pela linha da
 * tela, os hashes do texto também, como no aval: uma linha colada de outro lugar não fecha a escrita.
 */
async function markSynced(ctx: CommandContext, id: string, target: string, key: string, list?: string): Promise<string> {
  const item = await load(ctx, id, target);
  if (list !== undefined) checkHashes(item, target, list, 'inform');
  const format = getFormat(ctx.manifest.targets[target]!.type, ctx.manifest.adapters);
  if (format && !new RegExp(format.keyPattern).test(key)) throw new Refused(tBoard('board.cmd.badKey', { key, target: format.displayName }));
  await ctx.store.updateItem<Item>(id, (current) => {
    if (list !== undefined) checkHashes(current ?? item, target, list, 'inform');
    const base = setTarget(current ?? item, target, (tw) => moveTarget(tw, 'synced-manually', { key, sentAt: ctx.at }));
    return { ...base, keys: { ...base.keys, [target]: key } };
  });
  await ctx.store.addKeys({ [`${target}:${key}`]: id });
  return tBoard('board.cmd.synced', { id, target, key });
}

async function runLine(ctx: CommandContext, line: string): Promise<string> {
  const a = APPROVE.exec(line);
  if (a) return approve(ctx, a[1]!, a[2]!, a[3]!);
  const r = REVOKE.exec(line);
  if (r) return revoke(ctx, r[1]!, r[2]!);
  const s = SYNCED.exec(line);
  if (s) return markSynced(ctx, s[1]!, s[2]!, s[3]!, s[4]!);
  throw new Refused(tBoard('board.cmd.badLine'));
}

/**
 * Recusa, board ocupado e board só leitura valem para a linha: as linhas anteriores da mesma mensagem
 * já foram gravadas, e o resultado delas precisa chegar à pessoa.
 */
async function settled(work: () => Promise<string>): Promise<{ ok: boolean; message: string }> {
  try {
    return { ok: true, message: await work() };
  } catch (e) {
    if (!(e instanceof Refused) && !(e instanceof BoardBusyError) && !(e instanceof BoardReadOnlyError)) throw e;
    return { ok: false, message: e.message };
  }
}

/** `mark_synced` do servidor: o modelo, a pedido da pessoa; a fábrica pergunta antes (permissions.ask). */
export function markSyncedByTool(ctx: CommandContext, id: string, target: string, key: string): Promise<{ ok: boolean; message: string }> {
  return settled(() => markSynced(ctx, id, target, key));
}

export interface ReserveInput {
  item: string;
  target: string;
  /** Posição da escrita no item. */
  write: number;
  /** Os hashes do aval que o hook conferiu. */
  hashes: string[];
}

/**
 * O comando `reserve`: o hook gasta o aval do board antes de liberar a chamada (FR-028). Um aval libera
 * uma chamada só, mesmo se o registro do resultado falhar depois; sem aval válido, nada muda.
 */
export async function reserveApproval(store: BoardStore, input: ReserveInput, at: string): Promise<{ reserved: boolean; why?: string }> {
  const valid = (item: Item | undefined): TargetWrite | undefined => {
    const tw = item?.writes[input.write]?.targets[input.target];
    const approval = tw && OPEN.has(tw.status) ? tw.approval : undefined;
    if (!approval || approval.used) return undefined;
    const same = approval.hashes.length === input.hashes.length && approval.hashes.every((h, i) => h === input.hashes[i]);
    return same ? tw : undefined;
  };
  const item = await store.readItem<Item>(input.item);
  if (!valid(item)) return { reserved: false, why: tBoard('board.cmd.noApprovalToUse', { item: input.item, target: input.target }) };
  let reserved = false;
  await store.updateItem<Item>(input.item, (current) => {
    const base = current ?? item!;
    if (!valid(base)) return base;
    reserved = true;
    const writes = base.writes.map((w, i) => {
      const tw = w.targets[input.target]!;
      return i !== input.write ? w : { ...w, targets: { ...w.targets, [input.target]: { ...tw, approval: { ...tw.approval!, used: true, usedAt: at } } } };
    });
    return { ...base, writes };
  });
  return reserved ? { reserved } : { reserved, why: tBoard('board.cmd.approvalUsed') };
}

/** Cada linha de comando da mensagem: gravada, ou recusada com o motivo. */
export async function runCommands(ctx: CommandContext, lines: string[]): Promise<CommandResult[]> {
  const results: CommandResult[] = [];
  for (const line of lines.filter((l) => COMMAND_LINE.test(l))) {
    if (ctx.withdrawOnly && !WITHDRAWAL.test(line)) {
      results.push({ line, ok: false, message: tBoard('board.terminal.lineRefused') });
      continue;
    }
    if (!ctx.person) {
      results.push({ line, ok: false, message: tBoard('board.cmd.noPerson') });
      continue;
    }
    results.push({ line, ...(await settled(() => runLine(ctx, line))) });
  }
  return results;
}
