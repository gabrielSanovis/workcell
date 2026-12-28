import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { citesWrite, isConfirmed } from '../board/items.js';
import { boardPath, type HookIO, invokeBoard, list, type Loose, message, readJsonFile, s } from './common.js';
import { confirmRequests, droppedNotice, messageRefusal } from './requests.js';

/**
 * Whether the person's approval on the board lets a write through without asking (spec 005, FR-027 to
 * FR-029; spec 008, R5): the same for a write of the tracker and for one of the forge.
 */

/** The status of a write synced by hand, in formats 2 and 1 of the board (issue #53). */
const SYNCED_STATUSES = ['synced-manually', 'sincronizado-a-mao'];

/** A write on the board that is the call being made. */
export interface BoardWrite {
  item: Loose;
  write: Loose;
  index: number;
  target: Loose;
  name: string;
  /** The arguments of the call the hook cannot check. */
  unpinned: string[];
}

/** What depends on the target, for the call being made. */
export interface BoardCall {
  /** The same write, read again: the board changed when the requests were confirmed. */
  again: () => BoardWrite | null;
  /** Whether the approval is of everything the call sends. */
  covers: (hashes: string[], found: BoardWrite) => boolean;
  /** The operation asks the person at the moment of the call, whatever the board has. */
  confirms: boolean;
}

export interface BoardAnswer {
  found: BoardWrite;
  /** Why the call does not go out at all; '' when it may. */
  refusal: string;
  /** The board approval lets the call through, and was spent. */
  byBoard: boolean;
  /** The approval is named in the question, and not spent. */
  cited: boolean;
  /** What the person should know before confirming. */
  notes: string;
}

/** Every item of this computer's board. */
export function boardItems(manifest: Loose, env: NodeJS.ProcessEnv): Loose[] {
  const dir = join(boardPath(manifest, env), 'items');
  let names: string[];
  try {
    names = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  return names.map((f) => readJsonFile(join(dir, f))).filter((item) => item !== null);
}

/** Whether the approval of a write can still release it: given by a message of the person, and not used. */
const isUsable = (approval: Loose): boolean => Boolean(approval) && !approval.used && isConfirmed(approval);

export class BoardApproval {
  /** For the person, beside the decision: requests for other targets that were dropped on the way. */
  notice = '';

  constructor(
    private readonly io: HookIO,
    private readonly project: string,
    private readonly manifest: Loose,
    private readonly payload: Loose,
  ) {}

  private msg(key: string, params: Record<string, unknown> = {}): string {
    return message(this.manifest, key, params);
  }

  /**
   * Decides on a write that already passed inspection: with a valid board approval, without asking; without
   * it, the person confirms in the conversation. What the hook cannot check in the call (the transition id,
   * the key of an item that has not come back yet) also asks for confirmation.
   */
  async decide(onBoard: BoardWrite, call: BoardCall): Promise<BoardAnswer> {
    const { found, why, seen } = await this.confirmFound(onBoard, call);
    const refusal = this.syncedNow(found);
    if (refusal !== '') return { found, refusal, byBoard: false, cited: false, notes: '' };
    const doubt = this.syncDoubt(found, onBoard, why);
    const { byBoard, cited, refused } = doubt === '' ? await this.byApproval(found, call, seen) : { byBoard: false, cited: false, refused: '' };
    return { found, refusal: '', byBoard, cited, notes: this.notes(found, { cited, refused, doubt }, why) };
  }

  /**
   * Turns this session's requests for the item into approvals, now that the conversation should have the
   * person's message. Returns the write as the board has it after that, and why a request for its target
   * did not count; a dropped request for another target goes to `notice`, because it is not about this
   * write. `seen`: the messages this call has just found in the conversation.
   */
  private async confirmFound(found: BoardWrite, call: BoardCall): Promise<{ found: BoardWrite; why: string; seen: string[] }> {
    if (list(found.item.requests).length === 0) return { found, why: '', seen: [] };
    const { outcomes, error } = await confirmRequests(this.io, this.project, this.manifest, this.payload, { item: s(found.item.id) });
    this.notice = droppedNotice(this.manifest, outcomes.filter((o) => o.request.target !== found.name));
    const reasons = outcomes.flatMap((o) => (o.result === 'confirmed' || o.request.target !== found.name ? [] : [o.reason]));
    const why = [...new Set(error === undefined ? reasons : [error])].join('; ');
    const seen = outcomes.flatMap((o) => (o.result === 'confirmed' && o.request.target === found.name ? [o.request.message] : []));
    return { found: call.again() ?? found, why, seen };
  }

  /**
   * Whether the board approval lets the call through without asking. An irreversible operation (or one
   * whose approval is `ask`) is confirmed by the person at the moment of the call: the board approval is
   * named (`cited`), not reserved, so a refusal leaves it unused (spec 008, R5). `refused`: why the
   * conversation does not back the approval, which is then neither spent nor named.
   */
  private async byApproval(found: BoardWrite, call: BoardCall, seen: string[]): Promise<{ byBoard: boolean; cited: boolean; refused: string }> {
    const { approval } = found.target;
    const covered = isUsable(approval) && call.covers(list(approval.hashes).map(s), found);
    const refused = covered ? this.backingRefusal(approval, seen) : '';
    // The approval counts only when it covers the whole call: an argument the hook cannot check is not in it.
    const approved = covered && refused === '' && found.unpinned.length === 0;
    if (call.confirms) return { byBoard: false, cited: approved, refused };
    return { byBoard: approved && (await this.reserve(found)), cited: false, refused };
  }

  /**
   * Why the approval is not backed by the conversation of the session it names; '' when it is. A hook
   * called by hand can confirm against an invented conversations folder, so this hook looks in its own.
   */
  backingRefusal(approval: Loose, seen: string[] = []): string {
    const of = { session: s(approval.session), message: s(approval.message), line: s(approval.line) };
    if (of.session === s(this.payload.session_id) && seen.includes(of.message)) return '';
    return messageRefusal(this.io, this.manifest, this.payload, of);
  }

  /**
   * Spends the board approval before allowing the call: it allows a single call, even if recording the
   * result fails later. If it cannot be spent (board busy, approval already used), the person confirms.
   */
  private async reserve(found: BoardWrite): Promise<boolean> {
    const json = JSON.stringify({ item: s(found.item.id), target: found.name, write: found.index, hashes: list(found.target.approval?.hashes) });
    const r = await invokeBoard(this.project, 'reserve', json, this.io.env);
    return Boolean(r.ok && r.reserved);
  }

  /** Why what the person sent does not count as an approval of this write, and how to go on; '' when there is nothing to say. */
  private approvalNote(found: BoardWrite, refused: string, why: string): string {
    if (refused !== '') return ` ${this.msg('hooks.board.notConfirmed', { why: refused })}`;
    const approval = found.target.approval;
    if (isUsable(approval)) return '';
    if (why !== '') return ` ${this.msg('hooks.board.notConfirmed', { why })}`;
    return approval && !approval.used ? ` ${this.msg('hooks.board.noMessageRecord')}` : '';
  }

  /**
   * The line that says the write was synced by hand was confirmed just now: the write is closed, and letting
   * the call through would do it twice in the target. The next call finds no open write and is refused too.
   */
  private syncedNow(found: BoardWrite): string {
    if (list(found.item.requests).length === 0) return '';
    const now = readJsonFile(join(boardPath(this.manifest, this.io.env), 'items', `${s(found.item.id)}.json`));
    const target = now?.writes?.[found.index]?.targets?.[found.name];
    return SYNCED_STATUSES.includes(s(target?.status)) ? this.msg('hooks.board.syncedNow', { item: found.item.id, target: found.name, key: target.key }) : '';
  }

  /**
   * Why a line that says this write was synced by hand did not count (still to confirm, or dropped just now),
   * from whatever session; '' without such a line. The write may be in the target already, so no approval
   * lets it through: the person decides. A line about an earlier write does not count. `before`: the write as it was before the requests were confirmed.
   */
  private syncDoubt(found: BoardWrite, before: BoardWrite, why: string): string {
    const { requests } = found.item.id === before.item.id ? before.item : found.item;
    const lines = list(requests).filter((r) => s(r?.kind) === 'synced' && s(r.target) === found.name && citesWrite(s(r.line), found.target));
    if (lines.length === 0) return '';
    const mine = lines.some((r) => s(r.session) === s(this.payload.session_id));
    return ` ${this.msg('hooks.board.syncNotConfirmed', { why: (mine && why) || this.msg('hooks.board.syncWaiting') })}`;
  }

  /** What the person should know before confirming a write from the board. */
  private notes(found: BoardWrite, { cited, refused, doubt }: { cited: boolean; refused: string; doubt: string }, why: string): string {
    let notes = cited ? ` ${this.msg('hooks.board.confirmApproval', { by: found.target.approval.by })}` : doubt || this.approvalNote(found, refused, why);
    if (found.item.changedAtSource) notes += ` ${this.msg('hooks.board.changedAtSource')}`;
    if (found.unpinned.length > 0) notes += ` ${this.msg('hooks.board.unpinned', { args: found.unpinned.join(', ') })}`;
    return notes;
  }
}
