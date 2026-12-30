import { tBoard } from '../i18n/board.js';
import { withDescription } from './delivery.js';
import { getFormat } from '../tracker/registry.js';
import { isConfirmed, type Item, type LineRequest, type TargetWrite } from './items.js';
import { APPROVE, checkHashes, closeByHand, COMMAND_LINE, OPEN, openWrites, Refused, REVOKE, SYNCED, WITHDRAWAL } from './lines.js';
import type { Manifest } from './manifest.js';
import { addRequest, dropRequest, isHandled, sameHandled, syncWaits, withdraw } from './requests.js';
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
 * sent after a withdrawal in it, from a message that comes again: the item alone cannot. `key` is the one a
 * sync line gave, '' for an approval; `refused`, why the lines of that kind do not count after all.
 */
type Taken = { item: string; line: LineRequest; withdrawn: boolean; key: string; refused?: string }[];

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

/** What the person reads about a line of each kind. */
const ANSWERS = {
  approve: { received: 'board.cmd.received', repeated: 'board.cmd.lineRepeated', handled: 'board.cmd.lineHandled', noMessage: 'board.cmd.noMessage' },
  synced: { received: 'board.cmd.syncReceived', repeated: 'board.cmd.syncRepeated', handled: 'board.cmd.syncHandled', noMessage: 'board.cmd.syncNoMessage' },
} as const;

/** A line to receive; `check` throws when it does not hold for the item. */
interface Received {
  kind: LineRequest['kind'];
  id: string;
  target: string;
  line: string;
  key?: string;
  check: (item: Item) => void;
}

/** The request of the line. Without the message it came in, there is nothing to look for in the conversation. */
function requestOf(ctx: CommandContext, { kind, target, line }: Received): LineRequest {
  if (!ctx.session || !ctx.message) throw new Refused(tBoard(ANSWERS[kind].noMessage));
  return { kind, target, line: line.trim(), session: ctx.session, message: ctx.message, by: ctx.person, at: ctx.at };
}

/**
 * The line only leaves a request: it takes effect when the message is found in the conversation
 * (requests.ts). Each message asks for the same thing once, checked again under the lock; only a withdrawal
 * between two lines of the message allows another approval.
 */
async function receive(ctx: CommandContext, taken: Taken, received: Received): Promise<Done> {
  const { id, target, key = '' } = received;
  const answers = ANSWERS[received.kind];
  const item = await find(ctx, id, target);
  const request = requestOf(ctx, received);
  const mine = taken.find((t) => t.item === id && sameHandled(t.line, request));
  const check = (base: Item): void => {
    if (!mine && isHandled(base, request)) throw new Refused(tBoard(answers.handled, { id, target }));
    received.check(base);
  };
  check(item);
  if (mine) await refuseTwoKeys(ctx, mine, key);
  if (mine && !mine.withdrawn) return { message: tBoard(answers.repeated, { id, target, key }), waiting: true };
  await ctx.store.updateItem<Item>(id, (current) => {
    const base = current ?? item;
    check(base);
    return addRequest(base, request);
  });
  if (mine) mine.withdrawn = false;
  else taken.push({ item: id, line: request, withdrawn: false, key });
  return { message: tBoard(answers.received, { id, target, key }), waiting: true };
}

/**
 * One message with two keys for the same item and target: the board cannot tell which one is right, and
 * closing a write is final, so neither counts. The message stays handled.
 */
async function refuseTwoKeys(ctx: CommandContext, mine: Taken[number], key: string): Promise<void> {
  if (mine.refused === undefined && mine.key !== key) {
    await ctx.store.updateItem<Item>(mine.item, (current) => dropRequest(current!, mine.line));
    mine.refused = tBoard('board.cmd.syncTwoKeys', { id: mine.item, target: mine.line.target });
  }
  if (mine.refused !== undefined) throw new Refused(mine.refused);
}

/**
 * Aval do board (FR-028): vale para as escritas abertas daquele item e destino, e só se os hashes da
 * linha forem os do texto atual de cada uma. Hash velho não grava nada.
 */
function requestApproval(ctx: CommandContext, taken: Taken, line: string, id: string, target: string, list: string): Promise<Done> {
  return receive(ctx, taken, { kind: 'approve', id, target, line, check: (item) => checkHashes(item, target, list, 'approve') });
}

/**
 * A pessoa gravou à mão no destino (FR-033): os hashes do texto são conferidos, como no aval, para que
 * uma linha colada de outro lugar não feche a escrita, e a chave precisa ter o formato do destino.
 */
function requestSync(ctx: CommandContext, taken: Taken, line: string, id: string, target: string, key: string, list: string): Promise<Done> {
  const check = (item: Item): void => {
    checkHashes(item, target, list, 'inform');
    checkKey(ctx, target, key);
  };
  return receive(ctx, taken, { kind: 'synced', id, target, line, key, check });
}

/**
 * Removes at once the approval and the approval requests of the item and target, from whatever session. A
 * sync line that waits is not an approval: it stays, and the answer says so.
 */
async function revoke(ctx: CommandContext, taken: Taken, id: string, target: string): Promise<string> {
  const item = await find(ctx, id, target);
  let stays = '';
  await ctx.store.updateItem<Item>(id, (current) => {
    const base = current ?? item;
    stays = syncWaits(base, target) ? tBoard('board.cmd.syncStays', { id, target }) : '';
    const next = withdraw(base, target);
    if (!next) throw new Refused(tBoard('board.cmd.noApproval', { id, target }) + stays);
    return next;
  });
  for (const t of taken) if (t.line.kind === 'approve' && t.item === id && t.line.target === target) t.withdrawn = true;
  return tBoard('board.cmd.revoked', { id, target }) + stays;
}

function checkKey(ctx: CommandContext, target: string, key: string): void {
  const known = ctx.manifest.targets[target]!;
  if (known.kind === 'forge') {
    const [repository, number = ''] = key.split('#');
    if (repository?.toLowerCase() !== known.repository.toLowerCase() || !/^[1-9]\d*$/.test(number)) throw new Refused(tBoard('board.cmd.badKey', { key, target: known.displayName }));
    return;
  }
  const format = getFormat(known.type, ctx.manifest.adapters);
  if (format && !new RegExp(format.keyPattern).test(key)) throw new Refused(tBoard('board.cmd.badKey', { key, target: format.displayName }));
}

/** Closes the writes at once, for the tool: Claude Code has already asked the person. */
async function markSynced(ctx: CommandContext, id: string, target: string, key: string): Promise<string> {
  const item = await load(ctx, id, target);
  checkKey(ctx, target, key);
  await ctx.store.updateItem<Item>(id, (current) => withDescription(ctx.manifest, closeByHand(current ?? item, target, key, ctx.at)));
  await ctx.store.addKeys({ [`${target}:${key}`]: id });
  return tBoard('board.cmd.synced', { id, target, key });
}

async function runLine(ctx: CommandContext, taken: Taken, line: string): Promise<Done> {
  const a = APPROVE.exec(line);
  if (a) return requestApproval(ctx, taken, line, a[1]!, a[2]!, a[3]!);
  const r = REVOKE.exec(line);
  if (r) return { message: await revoke(ctx, taken, r[1]!, r[2]!) };
  const s = SYNCED.exec(line);
  if (s) return requestSync(ctx, taken, line, s[1]!, s[2]!, s[3]!, s[4]!);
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

/** The write waits, and its approval is confirmed, not used and of these texts. */
function canReserve(tw: TargetWrite | undefined, hashes: string[]): boolean {
  // A write the board holds does not go out, approved or not: the approval stays for when it does.
  if (!tw || tw.hold || !OPEN.has(tw.status)) return false;
  const { approval } = tw;
  if (!approval || approval.used || !isConfirmed(approval)) return false;
  return approval.hashes.length === hashes.length && approval.hashes.every((h, i) => h === hashes[i]);
}

/**
 * O comando `reserve`: o hook gasta o aval do board antes de liberar a chamada (FR-028). Um aval libera
 * uma chamada só, mesmo se o registro do resultado falhar depois; sem aval válido, nada muda. An approval
 * without the message that confirmed it is not valid.
 */
export async function reserveApproval(store: BoardStore, input: ReserveInput, at: string): Promise<{ reserved: boolean; why?: string }> {
  const valid = (item: Item | undefined): boolean => canReserve(item?.writes[input.write]?.targets[input.target], input.hashes);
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

/** The answer to a line, or the refusal when a later line of the message made it not count. */
function finalResult(result: CommandResult, taken: Taken): CommandResult {
  const [, id, target] = (result.waiting && SYNCED.exec(result.line)) || [];
  const refused = taken.find((t) => t.refused !== undefined && t.item === id && t.line.target === target)?.refused;
  return refused === undefined ? result : { line: result.line, ok: false, message: refused };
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
  return results.map((result) => finalResult(result, taken));
}
