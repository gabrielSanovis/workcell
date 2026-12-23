import { tBoard } from '../i18n/board.js';
import { getFormat } from '../tracker/registry.js';
import { isConfirmed, moveTarget, type HandledLine, type Item, type LineRequest, type TargetWrite } from './items.js';
import { APPROVE, checkHashes, COMMAND_LINE, OPEN, openWrites, Refused, REVOKE, setTarget, SYNCED, WITHDRAWAL } from './lines.js';
import type { Manifest } from './manifest.js';
import { addRequest, isHandled, sameHandled, withdraw } from './requests.js';
import { BoardBusyError, BoardReadOnlyError, type BoardStore } from './store.js';

/**
 * As linhas que a pessoa envia na conversa, vindas da tela (docs/specs/005-board-local/contracts/
 * board.md#ações-da-tela). O hook `UserPromptSubmit` as manda para o comando `command`: aprovar,
 * retirar o aval e informar a chave não passam pelo modelo, que não escreve mensagens da pessoa (R10).
 */

export interface CommandResult {
  line: string;
  ok: boolean;
  message: string;
  /** The line was received but has no effect yet: it waits for its message to be confirmed. */
  waiting?: boolean;
}

/** What a line that was not refused did. */
type Done = Omit<CommandResult, 'line' | 'ok'>;

export interface CommandContext {
  store: BoardStore;
  manifest: Manifest;
  /** Quem enviou as linhas (`person` do `factory/local.yaml`). */
  person: string;
  at: string;
  /** The session and the message the lines came in, from the hook input. */
  session?: string;
  message?: string;
  /** The board's command line: only withdrawals run. Set by the code path, never from the input. */
  withdrawOnly?: boolean;
}

/**
 * The lines this run turned into requests, in memory only. They tell a line repeated in the message, or
 * sent after a withdrawal in it, from a message that comes again: the item alone cannot.
 */
type Taken = { item: string; line: HandledLine; withdrawn: boolean }[];

async function find(ctx: CommandContext, id: string, target: string): Promise<Item> {
  if (!ctx.manifest.targets[target]) throw new Refused(tBoard('board.cmd.noTarget', { target, targets: Object.keys(ctx.manifest.targets).join(', ') }));
  const item = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) ? await ctx.store.readItem<Item>(id) : undefined;
  if (!item) throw new Refused(tBoard('board.cmd.noItem', { id }));
  return item;
}

async function load(ctx: CommandContext, id: string, target: string): Promise<Item> {
  const item = await find(ctx, id, target);
  if (openWrites(item, target).length === 0) throw new Refused(tBoard('board.cmd.nothingOpen', { id, target }));
  return item;
}

/** Which message the lines came in: without it, there is nothing to look for in the conversation. */
function sentIn(ctx: CommandContext): { session: string; message: string } {
  if (!ctx.session || !ctx.message) throw new Refused(tBoard('board.cmd.noMessage'));
  return { session: ctx.session, message: ctx.message };
}

/**
 * Aval do board (FR-028): vale para as escritas abertas daquele item e destino, e só se os hashes da
 * linha forem os do texto atual de cada uma. Hash velho não grava nada. The line only leaves a request:
 * it becomes an approval when the message is found in the conversation (requests.ts). Each message asks for
 * it once, checked again under the lock; only a withdrawal between two lines of the message allows another.
 */
async function requestApproval(ctx: CommandContext, taken: Taken, line: string, id: string, target: string, list: string): Promise<Done> {
  const item = await find(ctx, id, target);
  const request: LineRequest = { kind: 'approve', target, line: line.trim(), ...sentIn(ctx), by: ctx.person, at: ctx.at };
  const mine = taken.find((t) => t.item === id && sameHandled(t.line, request));
  const check = (base: Item): void => {
    if (!mine && isHandled(base, request)) throw new Refused(tBoard('board.cmd.lineHandled', { id, target }));
    checkHashes(base, target, list, 'approve');
  };
  check(item);
  if (mine && !mine.withdrawn) return { message: tBoard('board.cmd.lineRepeated', { id, target }), waiting: true };
  await ctx.store.updateItem<Item>(id, (current) => {
    const base = current ?? item;
    check(base);
    return addRequest(base, request);
  });
  if (mine) mine.withdrawn = false;
  else taken.push({ item: id, line: request, withdrawn: false });
  return { message: tBoard('board.cmd.received', { id, target }), waiting: true };
}

/** Removes at once the approval and the requests of the item and target, from whatever session. */
async function revoke(ctx: CommandContext, taken: Taken, id: string, target: string): Promise<string> {
  const item = await find(ctx, id, target);
  await ctx.store.updateItem<Item>(id, (current) => {
    const next = withdraw(current ?? item, target);
    if (!next) throw new Refused(tBoard('board.cmd.noApproval', { id, target }));
    return next;
  });
  for (const t of taken) if (t.item === id && t.line.target === target) t.withdrawn = true;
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

async function runLine(ctx: CommandContext, taken: Taken, line: string): Promise<Done> {
  const a = APPROVE.exec(line);
  if (a) return requestApproval(ctx, taken, line, a[1]!, a[2]!, a[3]!);
  const r = REVOKE.exec(line);
  if (r) return { message: await revoke(ctx, taken, r[1]!, r[2]!) };
  const s = SYNCED.exec(line);
  if (s) return { message: await markSynced(ctx, s[1]!, s[2]!, s[3]!, s[4]!) };
  throw new Refused(tBoard('board.cmd.badLine'));
}

/**
 * Recusa, board ocupado e board só leitura valem para a linha: as linhas anteriores da mesma mensagem
 * já foram gravadas, e o resultado delas precisa chegar à pessoa.
 */
async function settled(work: () => Promise<Done>): Promise<Omit<CommandResult, 'line'>> {
  try {
    return { ok: true, ...(await work()) };
  } catch (e) {
    if (!(e instanceof Refused) && !(e instanceof BoardBusyError) && !(e instanceof BoardReadOnlyError)) throw e;
    return { ok: false, message: e.message };
  }
}

/** `mark_synced` do servidor: o modelo, a pedido da pessoa; a fábrica pergunta antes (permissions.ask). */
export function markSyncedByTool(ctx: CommandContext, id: string, target: string, key: string): Promise<{ ok: boolean; message: string }> {
  return settled(async () => ({ message: await markSynced(ctx, id, target, key) }));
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
 * uma chamada só, mesmo se o registro do resultado falhar depois; sem aval válido, nada muda. An approval
 * without the message that confirmed it is not valid.
 */
export async function reserveApproval(store: BoardStore, input: ReserveInput, at: string): Promise<{ reserved: boolean; why?: string }> {
  const valid = (item: Item | undefined): TargetWrite | undefined => {
    const tw = item?.writes[input.write]?.targets[input.target];
    const approval = tw && OPEN.has(tw.status) ? tw.approval : undefined;
    if (!approval || approval.used || !isConfirmed(approval)) return undefined;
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

/** Cada linha de comando da mensagem: gravada, recebida (a confirmar), ou recusada com o motivo. */
export async function runCommands(ctx: CommandContext, lines: string[]): Promise<CommandResult[]> {
  const results: CommandResult[] = [];
  const taken: Taken = [];
  for (const line of lines.filter((l) => COMMAND_LINE.test(l))) {
    if (ctx.withdrawOnly && !WITHDRAWAL.test(line)) {
      results.push({ line, ok: false, message: tBoard('board.terminal.lineRefused') });
      continue;
    }
    // A withdrawal does not record who sent it: a missing name never keeps an approval.
    if (!ctx.person && !WITHDRAWAL.test(line)) {
      results.push({ line, ok: false, message: tBoard('board.cmd.noPerson') });
      continue;
    }
    results.push({ line, ...(await settled(() => runLine(ctx, taken, line))) });
  }
  return results;
}
