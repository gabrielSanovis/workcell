import { tBoard } from '../i18n/board.js';
import { lineHashes, moveTarget, type Item, type TargetWrite } from './items.js';

/**
 * The command lines the person sends (docs/specs/005-board-local/contracts/board.md#ações-da-tela), and
 * what a line is checked against: the open writes of an item in a target.
 */

/** Any letter case, as in the hook: a line in another case is refused with the reason, not ignored. */
export const COMMAND_LINE = /^\s*(Aprovo subir|Retiro o aval de|Sincronizei à mão)\s/i;

export const APPROVE = /^\s*Aprovo subir (\S+) para (\S+) \(sha256 ([0-9a-f,\s]*)\)\s*\.?\s*$/;
export const REVOKE = /^\s*Retiro o aval de (\S+) para (\S+?)\.?\s*$/;
export const WITHDRAWAL = /^\s*Retiro o aval de\s/i;
export const SYNCED = /^\s*Sincronizei à mão (\S+) no (\S+) com a chave (\S+) \(sha256 ([0-9a-f,\s]*)\)\s*\.?\s*$/;

/** A line that does not hold, with the reason for the person. */
export class Refused extends Error {}

export const OPEN = new Set(['to-push', 'pending']);

/** As escritas daquele destino que ainda não chegaram lá, com a posição de cada uma no item. */
export function openWrites(item: Item, target: string): { index: number; tw: TargetWrite; line: string[] }[] {
  return item.writes.flatMap((w, index) => {
    const tw = w.targets[target];
    return tw && OPEN.has(tw.status) ? [{ index, tw, line: lineHashes(tw) }] : [];
  });
}

/** Changes every open write of the item in the target. */
export function setTarget(item: Item, target: string, change: (tw: TargetWrite) => TargetWrite): Item {
  const writes = item.writes.map((w) => {
    const tw = w.targets[target];
    return tw && OPEN.has(tw.status) ? { ...w, targets: { ...w.targets, [target]: change(tw) } } : w;
  });
  return { ...item, writes };
}

/** The item with its open writes in the target closed as synced by hand, and the key the person gave. */
export function closeByHand(item: Item, target: string, key: string, at: string): Item {
  const closed = setTarget(item, target, (tw) => moveTarget(tw, 'synced-manually', { key, sentAt: at }));
  return { ...closed, keys: { ...closed.keys, [target]: key } };
}

/**
 * A linha cita cada escrita aberta: os hashes do texto e a identidade dela (`lineHashes`), que existe
 * também para a escrita sem texto. Uma escrita que a tela não mostrou não está na linha e a recusa.
 * Roda de novo dentro da trava, sobre o item relido: o que outra sessão gravou no meio também conta.
 */
export function checkHashes(item: Item, target: string, list: string, what: 'approve' | 'inform'): void {
  const hashes = new Set(list.split(',').map((h) => h.trim()).filter(Boolean));
  const open = openWrites(item, target);
  if (open.length === 0) throw new Refused(tBoard('board.cmd.nothingOpen', { id: item.id, target }));
  // Escrita gravada antes da identidade e sem texto: nada na linha a prende a ela; só a conversa aprova.
  if (open.some(({ line }) => line.length === 0)) throw new Refused(tBoard('board.cmd.noIdentity', { id: item.id, target }));
  const stale = open.filter(({ line }) => !line.every((h) => hashes.has(h)));
  if (stale.length) throw new Refused(tBoard(what === 'approve' ? 'board.cmd.staleApprove' : 'board.cmd.staleInform', { id: item.id, target }));
}
