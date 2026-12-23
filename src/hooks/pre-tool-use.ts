import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { citesWrite, isConfirmed } from '../board/items.js';
import { checkArgs, isContentRule, jsonRule } from './arg-rules.js';
import {
  batchOf,
  boardPath,
  boardTool,
  findTarget,
  formatUsd,
  givenVerdict,
  has,
  HookExit,
  type HookIO,
  invokeBoard,
  isEnforced,
  isRecord,
  list,
  type Loose,
  message,
  minutesSince,
  normalized,
  nowSeconds,
  projectDir,
  readJsonFile,
  readLocalConfig,
  readManifest,
  readPayload,
  s,
  sessionCost,
  sha256Hex,
  statePaths,
  type StatePaths,
  VERDICT_CODES,
  agentId,
  agentName,
  writeJsonFile,
} from './common.js';
import { confirmRequests, droppedNotice, messageRefusal, settleRequests } from './requests.js';

/**
 * The factory's PreToolUse (and UserPromptSubmit) hook: station start, limits, machine permissions,
 * approved inspection, and stamp. Reads only the hook input, manifest.json, and factory/local.yaml
 * (contracts/hooks.md of workcell specs 004 and 005).
 */

/**
 * The open statuses of a write on the board, in both formats: 2, in English (to-push, pending), and 1
 * (a-subir, pendente), of factories before schemaVersion 3 (issue #53).
 */
const OPEN_STATUSES = ['to-push', 'pending', 'a-subir', 'pendente'];

/** The status of a write synced by hand, in both formats too. */
const SYNCED_STATUSES = ['synced-manually', 'sincronizado-a-mao'];

interface BoardWrite {
  item: Loose;
  write: Loose;
  index: number;
  target: Loose;
  name: string;
  unpinned: string[];
}

interface MarkContext {
  write: Loose;
  items: Loose[];
  target: string;
}

/** An argument that is JSON inside text, parsed; text that is not JSON becomes `undefined`. */
function parseInner(value: unknown): Loose {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** A target that takes the issue number (GitHub) gets the `N` of the `PROJECT-N` key a mark resolved to. */
const keyNumber = (key: string): string => /-(\d+)$/.exec(key)?.[1] ?? key;
/** The classes of a write tool (spec 008, R2): `writeTools[tool].class`, `external` when absent. */
const WRITE_CLASSES = ['local', 'external', 'irreversible'];

function toCallObject(value: unknown): Loose {
  if (typeof value === 'string' && /^\s*\{/.test(value)) {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value;
}

class PreToolUse {
  private payload: Loose = null;
  private project = '';
  private manifest: Loose = null;
  private paths!: StatePaths;
  private localConfig: Record<string, string> = {};
  private tool = '';
  private recordBatch = '';
  private verdictTool = '';
  /** The approved text, already converted for the target of the current write (inspection.rendered.<target>). */
  private approved = '';
  private targetProject = '';
  private targetRepository = '';
  private unpinned: string[] = [];
  /** For the person, beside the decision: requests for other targets that were dropped on the way. */
  private notice = '';

  constructor(private readonly io: HookIO) {}

  private msg(key: string, params: Record<string, unknown> = {}): string {
    return message(this.manifest, key, params);
  }

  private output(value: Record<string, unknown>): never {
    this.io.out(JSON.stringify({ ...value, ...(this.notice && { systemMessage: this.notice }) }));
    throw new HookExit();
  }

  private decision(decision: string, reason: string): never {
    this.output({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } });
  }

  private deny(reason: string): never {
    this.decision('deny', reason);
  }

  async run(): Promise<void> {
    try {
      await this.main();
    } catch (e) {
      if (e instanceof HookExit) throw e;
      const why = (e as Error).message;
      this.io.err(`${this.msg('hooks.log', { hook: 'pre-tool-use', message: why })}\n`);
      // Without the input, the tool is unknown: refuse, because it may be a write.
      if (this.payload === null || s(this.payload.tool_name).startsWith('mcp__')) this.deny(this.msg('hooks.write.hookError', { error: why }));
    }
  }

  private async main(): Promise<void> {
    this.payload = readPayload(this.io);
    if (this.payload === null) return;
    this.project = projectDir(this.io, this.payload);
    this.manifest = readManifest(this.project);
    if (this.manifest === null) return;
    this.recordBatch = boardTool(this.manifest, 'record_batch');
    this.verdictTool = boardTool(this.manifest, 'verdict');
    this.paths = statePaths(this.project, this.payload.session_id);
    this.localConfig = readLocalConfig(join(this.project, 'factory/local.yaml'));

    if (this.payload.hook_event_name === 'UserPromptSubmit') return this.userPrompt();
    this.tool = s(this.payload.tool_name);
    const state = readJsonFile(this.paths.state);
    if (this.tool === 'Skill') return this.skill(state);
    if (state !== null) this.checkLimits(state);
    if (this.tool === this.recordBatch) this.approveBoardBatch(state);
    if (this.tool === this.verdictTool) this.approveVerdict(state);
    await this.targetWrite(state);
  }

  /**
   * A station started by the person with /factory-<station>, which does not depend on the board; then the
   * requests of the earlier messages, confirmed or dropped, and only after them the board command lines of
   * this one. A dropped request is told to the person directly and through the model.
   */
  private async userPrompt(): Promise<void> {
    const prompt = s(this.payload.prompt);
    const m = /^\s*\/factory-([a-z0-9-]+)/i.exec(prompt);
    if (m) this.startStation(m[1]!);
    const dropped = await settleRequests(this.io, this.project, this.manifest, this.payload, { hook: 'pre-tool-use', sending: s(this.payload.prompt_id) });
    const context = [dropped && `${dropped}\n${this.msg('hooks.board.tellDropped')}`, await this.boardCommands(prompt)].filter((text) => text !== '');
    if (context.length === 0) return;
    this.io.out(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context.join('\n\n') }, ...(dropped && { systemMessage: dropped }) }));
  }

  private startStation(id: string): void {
    const station = this.manifest.stations?.[id];
    if (!station) return;
    writeJsonFile(this.paths.state, { station: id, machine: s(station.machine), startedAt: nowSeconds(), costAtStart: sessionCost(this.paths.cost), transitioned: false });
  }

  /**
   * A station started by the model with the Skill tool. With a station active, the model does not
   * reset what it accumulated: calling the same station again keeps the state, and only the person
   * switches stations, or restarts after a stop for rejections or limits, by typing
   * /factory-<station>. /factory (the board) is not a station: the pattern requires the hyphen after
   * "factory".
   */
  private skill(state: Loose): void {
    const m = /^(?:[^:]+:)?factory-([a-z0-9-]+)$/i.exec(s(this.payload.tool_input?.skill));
    if (!m) return;
    const id = m[1]!;
    if (state === null) return this.startStation(id);
    const active = s(state.station);
    if (state.halted) this.deny(this.msg('hooks.skill.halted', { station: active }));
    this.checkLimits(state);
    if (active !== id) this.deny(this.msg('hooks.skill.otherActive', { active, station: id }));
  }

  private limit(id: string, key: string): number | null {
    const own = this.manifest.limits?.stations?.[id];
    if (own?.[key] !== undefined && own?.[key] !== null) return Number(own[key]);
    const all = this.manifest.limits?.[key];
    return all === undefined || all === null ? null : Number(all);
  }

  private enforced(): boolean {
    return isEnforced(this.manifest, this.localConfig, this.io.env);
  }

  private checkLimits(state: Loose): void {
    if (!this.enforced()) return;
    const id = s(state.station);
    const howTo = this.msg('hooks.limits.howTo');
    const minutes = minutesSince(state.startedAt);
    const maxMinutes = this.limit(id, 'minutesPerRun');
    if (maxMinutes !== null && minutes > maxMinutes) this.deny(this.msg('hooks.limits.minutes', { station: id, max: maxMinutes, minutes, howTo }));
    const spent = sessionCost(this.paths.cost) - Number(state.costAtStart ?? 0);
    const maxUsd = this.limit(id, 'usdPerRun');
    if (maxUsd !== null && spent > maxUsd) {
      this.deny(this.msg('hooks.limits.usd', { station: id, max: formatUsd(this.manifest, maxUsd), spent: formatUsd(this.manifest, spent), howTo }));
    }
  }

  /** Closed by default: every write argument needs a rule in the adapter; returns the refusal reason, or ''. */
  private checkArgs(toolInput: Loose, rules: Loose): string {
    const ctx = { project: this.targetProject, repository: this.targetRepository, approved: this.approved, msg: (key: string, params?: Record<string, unknown>) => this.msg(key, params) };
    return checkArgs(ctx, toolInput, rules);
  }

  /** The station's last inspection approved the batch, and the factory converted it (FR-013, FR-014). */
  private verdictRefusal(state: Loose, station: Loose): string {
    const id = s(state.station);
    const inspector = s(station?.inspector);
    if (state.halted) return this.msg('hooks.verdict.halted', { station: id, rejections: state.rejections });
    const verdict = s(state.inspection?.verdict);
    if (verdict !== 'APPROVED') return this.notApproved(verdict, id, inspector);
    const renderError = s(state.inspection?.renderError);
    if (renderError.startsWith('node-')) return this.msg('hooks.verdict.nodeOld');
    if (renderError !== '') return this.msg('hooks.verdict.renderError', { error: renderError, inspector });
    return '';
  }

  private notApproved(verdict: string, station: string, inspector: string): string {
    if (verdict === 'WAITING') return this.msg('hooks.verdict.waiting', { inspector, station, verdictTool: this.verdictTool });
    let why = this.msg('hooks.verdict.why.pending');
    if (verdict === 'REJECTED') why = this.msg('hooks.verdict.why.rejected');
    if (verdict === 'NO_VERDICT') why = this.msg('hooks.verdict.why.noVerdict', { verdictTool: this.verdictTool });
    return this.msg('hooks.verdict.notApproved', { station, why, inspector });
  }

  /** The station's machine may use the tool; returns the refusal reason, or ''. */
  private toolRefusal(id: string, station: Loose): string {
    const tools = list(station?.tools).map(s);
    if (station && tools.includes(this.tool)) return '';
    const allowed = tools.join(', ') || this.msg('hooks.write.noWrites');
    return this.msg('hooks.write.toolNotAllowed', { machine: station?.machine, station: id, tool: this.tool, allowed });
  }

  /**
   * The write belongs to the active station: the machine may use the tool, the batch passed
   * inspection, it is already on the board, and the content is the approved one (FR-013). Returns the
   * refusal reason, or ''.
   */
  private stationRefusal(state: Loose, toolInput: Loose, write: Loose, targetName: string): string {
    if (state === null) return this.msg('hooks.write.noStation');
    const id = s(state.station);
    const station = this.manifest.stations?.[id];
    const why = this.toolRefusal(id, station) || this.verdictRefusal(state, station);
    if (why !== '') return why;
    if (!state.inspection?.recorded) return this.msg('hooks.write.recordFirst', { recordBatch: this.recordBatch });
    this.approved = s(state.inspection?.rendered?.[targetName]);
    const mismatch = this.checkArgs(toolInput, write.args);
    if (mismatch !== '') return this.msg('hooks.write.mismatch', { inspector: station.inspector, why: mismatch, recordBatch: this.recordBatch });
    return '';
  }

  /**
   * The expected value of an argument of the stored call. The marks record_batch leaves: the key of an
   * item created in the same batch (the board stored it when the creation came back) or the transition
   * id, which only the target knows. Returns `null` when the hook cannot check it.
   */
  private resolveMark(expected: string, ctx: MarkContext): string | null {
    const m = /^<chave de (.+) no \S+>$/.exec(expected);
    if (m) {
      const ref = m[1]!;
      for (const other of ctx.items) {
        if (s(other.ref) !== ref && s(other.id) !== ref) continue;
        if (!list(other.writes).some((w) => s(w?.at) === s(ctx.write.at))) continue;
        const key = s(other.keys?.[ctx.target]);
        if (key !== '') return key;
      }
      return null;
    }
    return /^<[^>]*>$/.test(expected) ? null : expected;
  }

  /**
   * The arguments that are not text (keys, project, type, parent, link, transition) are those of the
   * call the board stored, with none missing or extra: the approval is only for that item and target
   * (FR-028). What the hook cannot check (a mark still without a key, the transition id) goes to
   * `unpinned`.
   */
  private sameCall(actual: Loose, expected: Loose, rules: Loose, prefix: string, ctx: MarkContext): boolean {
    if (!isRecord(actual) || !isRecord(expected)) return false;
    for (const name of new Set([...Object.keys(actual), ...Object.keys(expected)])) {
      if (!this.sameArg(actual[name], expected[name], isRecord(rules) ? rules[name] : undefined, `${prefix}${name}`, ctx)) return false;
    }
    return true;
  }

  private sameArg(a: Loose, e: Loose, rule: Loose, name: string, ctx: MarkContext): boolean {
    if (a === undefined || a === null || e === undefined || e === null) return false;
    if (isContentRule(rule)) return true;
    if (has(jsonRule(rule))) return this.sameCall(toCallObject(a), toCallObject(e), rule.json, `${name}.`, ctx);
    const want = this.resolveMark(s(e), ctx);
    if (want === null) {
      this.unpinned.push(name);
      return true;
    }
    return s(a) === (rule === 'issueNumber' ? keyNumber(want) : want);
  }

  private boardItems(): Loose[] {
    const dir = join(boardPath(this.manifest, this.io.env), 'items');
    let names: string[];
    try {
      names = readdirSync(dir).filter((f) => f.endsWith('.json'));
    } catch {
      return [];
    }
    return names.map((f) => readJsonFile(join(dir, f))).filter((item) => item !== null);
  }

  /**
   * A write to push or pending on the board, for this target, with the same content and arguments as
   * this call (contracts/hooks.md). This is how what stayed on the board is pushed outside a station.
   * Looks at every item: the call's key may be the parent's (subtask) or a link's.
   */
  private findBoardWrite(toolInput: Loose, write: Loose, targetName: string): BoardWrite | null {
    const items = this.boardItems();
    for (const item of items) {
      const writes = list(item.writes);
      for (let i = 0; i < writes.length; i++) {
        const found = this.matchBoardWrite(toolInput, write, targetName, { item, items, w: writes[i], index: i });
        if (found) return found;
      }
    }
    return null;
  }

  /** A write still open on the board, for this tool. */
  private isOpenCall(tw: Loose): boolean {
    return Boolean(tw) && OPEN_STATUSES.includes(s(tw.status)) && s(tw.call?.tool) === this.tool;
  }

  private matchBoardWrite(toolInput: Loose, write: Loose, targetName: string, at: { item: Loose; items: Loose[]; w: Loose; index: number }): BoardWrite | null {
    const tw = at.w?.targets?.[targetName];
    if (!this.isOpenCall(tw)) return null;
    this.approved = Object.values<Loose>(tw.fields ?? {})
      .flatMap(list)
      .map((text) => normalized(s(text)))
      .join('\n');
    if (this.checkArgs(toolInput, write.args) !== '') return null;
    this.unpinned = [];
    if (!this.sameCall(toolInput, tw.call?.args, write.args, '', { write: at.w, items: at.items, target: targetName })) return null;
    return { item: at.item, write: at.w, index: at.index, target: tw, name: targetName, unpinned: [...this.unpinned] };
  }

  /** The call's content texts (without the stamp): the board approval pins their hashes (FR-028). */
  private contentTexts(obj: Loose, rules: Loose): string[] {
    if (!isRecord(obj)) return [];
    const texts: string[] = [];
    for (const [key, value] of Object.entries(obj)) {
      const rule = isRecord(rules) ? rules[key] : undefined;
      if (rule === 'content' && s(value) !== '') texts.push(s(value));
      else if (has(jsonRule(rule))) texts.push(...this.contentTexts(parseInner(value), rule.json));
    }
    return texts;
  }

  /**
   * The board approval holds if unused, confirmed by a message of the person, and it covers this call's
   * text; otherwise the person confirms.
   */
  private boardApproval(found: BoardWrite, toolInput: Loose, write: Loose): boolean {
    const approval = found.target.approval;
    if (!approval || approval.used || !isConfirmed(approval)) return false;
    const hashes = list(approval.hashes).map(s);
    return this.contentTexts(toolInput, write.args).every((text) => hashes.includes(sha256Hex(text)));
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

  /**
   * Turns this session's requests for the item into approvals, now that the conversation should have the
   * person's message. Returns the write as the board has it after that, and why a request for its target
   * did not count; a dropped request for another target goes to `notice`, because it is not about this
   * write. `seen`: the messages this call has just found in the conversation.
   */
  private async confirmFound(found: BoardWrite, toolInput: Loose, write: Loose): Promise<{ found: BoardWrite; why: string; seen: string[] }> {
    if (list(found.item.requests).length === 0) return { found, why: '', seen: [] };
    const { outcomes, error } = await confirmRequests(this.io, this.project, this.manifest, this.payload, { item: s(found.item.id) });
    this.notice = droppedNotice(this.manifest, outcomes.filter((o) => o.request.target !== found.name));
    const reasons = outcomes.flatMap((o) => (o.result === 'confirmed' || o.request.target !== found.name ? [] : [o.reason]));
    const why = [...new Set(error === undefined ? reasons : [error])].join('; ');
    const seen = outcomes.flatMap((o) => (o.result === 'confirmed' && o.request.target === found.name ? [o.request.message] : []));
    return { found: this.findBoardWrite(toolInput, write, found.name) ?? found, why, seen };
  }

  /**
   * Why the approval is not backed by the conversation of the session it names; '' when it is. A hook
   * called by hand can confirm against an invented conversations folder, so this hook looks in its own.
   */
  private approvalRefusal(found: BoardWrite, seen: string[]): string {
    const approval = found.target.approval;
    const of = { session: s(approval.session), message: s(approval.message), line: s(approval.line) };
    if (of.session === s(this.payload.session_id) && seen.includes(of.message)) return '';
    return messageRefusal(this.io, this.manifest, this.payload, of);
  }

  /** Why what the person sent does not count as an approval of this write, and how to go on; '' when there is nothing to say. */
  private approvalNote(found: BoardWrite, refused: string, why: string): string {
    if (refused !== '') return ` ${this.msg('hooks.board.notConfirmed', { why: refused })}`;
    const approval = found.target.approval;
    const unused = Boolean(approval) && !approval.used;
    if (unused && isConfirmed(approval)) return '';
    if (why !== '') return ` ${this.msg('hooks.board.notConfirmed', { why })}`;
    return unused ? ` ${this.msg('hooks.board.noMessageRecord')}` : '';
  }

  /**
   * The line that says the write was synced by hand was confirmed just now: the write is closed, and letting
   * the call through would do it twice in the target. The next call finds no open write and is refused too.
   */
  private denyIfSynced(found: BoardWrite): void {
    if (list(found.item.requests).length === 0) return;
    const now = readJsonFile(join(boardPath(this.manifest, this.io.env), 'items', `${s(found.item.id)}.json`));
    const target = now?.writes?.[found.index]?.targets?.[found.name];
    if (SYNCED_STATUSES.includes(s(target?.status))) this.deny(this.msg('hooks.board.syncedNow', { item: found.item.id, target: found.name, key: target.key }));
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

  private machineLabel(stationId: string): string {
    const st = this.manifest.stations?.[stationId];
    return st ? ` · máquina ${s(st.machine)}@${s(st.version)} · ${s(st.model)} ${s(st.effort)}` : '';
  }

  /**
   * Whether the board approval lets the call through without asking. An irreversible operation (or one
   * whose approval is `ask`) is confirmed by the person at the moment of the call: the board approval is
   * named (`cited`), not reserved, so a refusal leaves it unused (spec 008, R5). `refused`: why the
   * conversation does not back the approval, which is then neither spent nor named.
   */
  private async boardDecision(found: BoardWrite, toolInput: Loose, write: Loose, seen: string[]): Promise<{ byBoard: boolean; cited: boolean; refused: string }> {
    const covered = this.boardApproval(found, toolInput, write);
    const refused = covered ? this.approvalRefusal(found, seen) : '';
    const approved = covered && refused === '';
    const confirm = s(write.class) === 'irreversible' || s(write.approval) === 'ask';
    // The approval is named only when it covers the whole call: an argument the hook cannot check is not in it.
    if (confirm) return { byBoard: false, cited: approved && found.unpinned.length === 0, refused };
    return { byBoard: approved && found.unpinned.length === 0 && (await this.reserve(found)), cited: false, refused };
  }

  /** What the person should know before confirming a write from the board. */
  private boardNotes(found: BoardWrite, { cited, refused, doubt }: { cited: boolean; refused: string; doubt: string }, why: string): string {
    let notes = cited ? ` ${this.msg('hooks.board.confirmApproval', { by: found.target.approval.by })}` : doubt || this.approvalNote(found, refused, why);
    if (found.item.changedAtSource) notes += ` ${this.msg('hooks.board.changedAtSource')}`;
    if (found.unpinned.length > 0) notes += ` ${this.msg('hooks.board.unpinned', { args: found.unpinned.join(', ') })}`;
    return notes;
  }

  /**
   * Pushes from the board a write that already passed inspection (FR-027 to FR-029): with a valid board
   * approval, without asking; without it, the person confirms in the conversation. What the hook cannot
   * check in the call (the transition id, the key of an item that has not come back yet) also asks for
   * confirmation.
   */
  private async approveBoardWrite(onBoard: BoardWrite, toolInput: Loose, write: Loose, target: Loose): Promise<never> {
    const person = s(this.localConfig.person);
    if (person === '') this.deny(this.msg('hooks.write.noPerson'));
    const { found, why, seen } = await this.confirmFound(onBoard, toolInput, write);
    this.denyIfSynced(found);
    const doubt = this.syncDoubt(found, onBoard, why);
    const stationId = s(found.write.station);
    const { byBoard, cited, refused } = doubt === '' ? await this.boardDecision(found, toolInput, write, seen) : { byBoard: false, cited: false, refused: '' };
    const who = byBoard ? `aval de ${s(found.target.approval.by)} (board)` : `aval de ${person} (conversa)${cited ? ` · aval do board de ${s(found.target.approval.by)}` : ''}`;
    const stamp = `fábrica ${s(this.manifest.factory)} · estação ${stationId}${this.machineLabel(stationId)} · ${who}`;
    if (!this.addStamp(toolInput, write, s(target.stampFormat).replaceAll('{stamp}', stamp))) this.deny(this.msg('hooks.write.noStampField', { field: write.textField }));
    const item = s(found.item.id);
    const factory = this.manifest.factory;
    const reason = byBoard
      ? this.msg('hooks.board.allow', { factory, item, by: found.target.approval.by, stamp })
      : this.msg('hooks.board.ask', { factory, item, notes: this.boardNotes(found, { cited, refused, doubt }, why), stamp });
    this.output({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: byBoard ? 'allow' : 'ask', permissionDecisionReason: reason, updatedInput: toolInput } });
  }

  /**
   * Board command lines in the person's message (approve, withdraw the approval, give the key): the
   * board handles them, and each line's result comes back as context, '' without any (R10). An approval only becomes a
   * request here: the conversation does not have the message yet (issue #33). The model does not write
   * the person's messages; calling board.mjs directly through Bash or editing the board files is blocked
   * by the permissions.deny rules of the generated settings.json.
   */
  private async boardCommands(prompt: string): Promise<string> {
    if (!/^\s*(Aprovo subir|Retiro o aval de|Sincronizei à mão)\s/im.test(prompt)) return '';
    const r = await invokeBoard(this.project, 'command', JSON.stringify({ prompt, person: s(this.localConfig.person), session: s(this.payload.session_id), message: s(this.payload.prompt_id) }), this.io.env);
    const lines = r.ok
      ? list(r.results).map((res) => `- ${this.lineLabel(res)} (${s(res.line).trim()}): ${s(res.message)}`)
      : [`- ${this.msg('hooks.board.noLineRecorded', { error: r.error })}`];
    return `${this.msg('hooks.board.commandsContext')}\n${lines.join('\n')}`;
  }

  private lineLabel(result: Loose): string {
    if (!result.ok) return this.msg('hooks.board.lineRefused');
    return this.msg(result.waiting ? 'hooks.board.lineReceived' : 'hooks.board.lineRecorded');
  }

  /**
   * The board only takes the active station's batch, identical to what the inspector approved; then
   * there is no question, because writing to the local board does not leave the computer (Principle
   * II, FR-020). PostToolUse marks recorded when the board answers that it wrote it.
   */
  private approveBoardBatch(state: Loose): never {
    if (state === null) this.deny(this.msg('hooks.batch.noStation'));
    const id = s(state.station);
    const station = this.manifest.stations?.[id];
    const why = this.verdictRefusal(state, station);
    if (why !== '') this.deny(why);
    const input = this.payload.tool_input ?? {};
    const sent = s(input.lote);
    const body = batchOf(sent) || sent;
    if (s(input.station) !== id) this.deny(this.msg('hooks.batch.wrongStation', { station: id, sent: input.station }));
    if (normalized(body) !== normalized(s(state.inspection?.lote))) this.deny(this.msg('hooks.batch.notApproved', { inspector: station?.inspector }));
    this.decision('allow', this.msg('hooks.batch.allow', { factory: this.manifest.factory, station: id }));
  }

  /**
   * The verdict belongs to the active station's inspector, from inside the subagent, with one of the
   * codes and once per inspection (issue #37). PostToolUse records the code; nothing is written here.
   */
  private approveVerdict(state: Loose): never {
    if (state === null) this.deny(this.msg('hooks.verdictTool.noStation'));
    const id = s(state.station);
    const inspector = s(this.manifest.stations?.[id]?.inspector);
    const subagent = agentId(this.payload.agent_id);
    if (agentName(this.payload.agent_type) !== inspector || subagent === '') this.deny(this.msg('hooks.verdictTool.notInspector', { inspector, station: id }));
    this.checkVerdictCode(this.payload.tool_input ?? {});
    if (givenVerdict(state, subagent) !== null) this.deny(this.msg('hooks.verdictTool.alreadyGiven'));
    this.decision('allow', this.msg('hooks.verdictTool.allow', { factory: this.manifest.factory, station: id }));
  }

  /** The code is APPROVED or REJECTED, and REJECTED brings at least one reason. */
  private checkVerdictCode(input: Loose): void {
    const code = s(input.code);
    if (!VERDICT_CODES.includes(code)) this.deny(this.msg('hooks.verdictTool.badCode', { code }));
    const reasons = list(input.reasons).filter((r) => s(r).trim() !== '');
    if (code === 'REJECTED' && reasons.length === 0) this.deny(this.msg('hooks.verdictTool.noReasons'));
  }

  /** Appends the stamp to the tool's text field; returns `false` when there is nowhere to put it. */
  private addStamp(toolInput: Loose, write: Loose, stamp: string): boolean {
    if (!isRecord(toolInput)) return false;
    // A tool with no text at all (GitHub labels or dependencies) goes without a stamp: the adapter
    // declares no textField, and the batch's comment carries the stamp.
    if (write.textField === undefined) return true;
    const field = s(write.textField);
    if (field === '') return false;
    if (write.jsonContainer) return this.addStampInJson(toolInput, field, stamp);
    const current = s(toolInput[field]);
    toolInput[field] = current === '' ? stamp.trimStart() : current + stamp;
    return true;
  }

  private addStampInJson(toolInput: Loose, field: string, stamp: string): boolean {
    const dot = field.indexOf('.');
    if (dot < 0) return false;
    const container = field.slice(0, dot);
    const leaf = field.slice(dot + 1);
    const raw = toolInput[container];
    const isText = typeof raw === 'string';
    const fields = isText ? toCallObject(raw) : raw;
    if (!isRecord(fields) || s(fields[leaf]) === '') return false;
    fields[leaf] = s(fields[leaf]) + stamp;
    if (isText) toolInput[container] = JSON.stringify(fields);
    return true;
  }

  /** A tool of an external target: a known read passes; a write, through the station or the board. */
  private async targetWrite(state: Loose): Promise<void> {
    const found = findTarget(this.manifest, this.tool);
    if (found === null) return;
    const write = found.target.writeTools?.[this.tool];
    if (!write) return this.targetRead(found.target);
    const cls = this.writeClass(write);
    this.targetProject = s(found.target.project);
    this.targetRepository = s(found.target.repository);
    const toolInput = this.payload.tool_input;
    if (cls === 'local') this.localWrite(state, toolInput, write);
    const person = s(this.localConfig.person);
    if (person === '' && state !== null) this.deny(this.msg('hooks.write.noPerson'));
    // The write belongs to the active station, or a write already approved by inspection goes up from the board.
    const refusal = this.stationRefusal(state, toolInput, write, found.name);
    if (refusal !== '') {
      const fromBoard = this.findBoardWrite(toolInput, write, found.name);
      if (fromBoard === null) this.deny(refusal);
      await this.approveBoardWrite(fromBoard, toolInput, write, found.target);
    }
    this.stationWrite(state, toolInput, write, found.target, person);
  }

  /**
   * Closed by default on the target's server: what is neither a known read nor a factory write (a write
   * that ENABLED_TOOLS turns on later, for example) does not pass.
   */
  private targetRead(target: Loose): void {
    const rest = this.tool.slice(`mcp__${s(target.mcpServer)}__`.length);
    if (!new RegExp(s(target.readToolPattern), 'i').test(rest)) this.deny(this.msg('hooks.write.unknownTool', { tool: this.tool, target: target.displayName }));
  }

  /** The write's class; one this hook does not know (a newer engine, a hand-edited manifest) is refused, not taken as external (spec 008, R9). */
  private writeClass(write: Loose): string {
    const cls = s(write.class) || 'external';
    if (!WRITE_CLASSES.includes(cls)) this.deny(this.msg('hooks.write.unknownClass', { tool: this.tool, class: cls }));
    return cls;
  }

  /**
   * A `local` operation (spec 008, contracts/guards.md): the active station's machine can do it and its
   * arguments pass their rules, closed by default; no inspection, no stamp, no person's approval. It
   * never goes up from the board: with no station, it is refused. A station halted by rejections does
   * nothing until the person starts it again, local operations included.
   */
  private localWrite(state: Loose, toolInput: Loose, write: Loose): never {
    if (state === null) this.deny(this.msg('hooks.local.noStation', { tool: this.tool }));
    const id = s(state.station);
    if (state.halted) this.deny(this.msg('hooks.verdict.halted', { station: id, rejections: state.rejections }));
    const why = this.toolRefusal(id, this.manifest.stations?.[id]);
    if (why !== '') this.deny(why);
    this.approved = '';
    const mismatch = this.checkArgs(toolInput, write.args);
    if (mismatch !== '') this.deny(this.msg('hooks.local.mismatch', { why: mismatch }));
    this.decision('allow', this.msg('hooks.local.allow', { factory: this.manifest.factory, station: id, tool: this.tool }));
  }

  private stationWrite(state: Loose, toolInput: Loose, write: Loose, target: Loose, person: string): never {
    const id = s(state.station);
    const station = this.manifest.stations[id];
    const stamp = `fábrica ${s(this.manifest.factory)} · estação ${id} · máquina ${s(station.machine)}@${s(station.version)} · ${s(station.model)} ${s(station.effort)} · aval de ${person} (conversa)`;
    if (!this.addStamp(toolInput, write, s(target.stampFormat).replaceAll('{stamp}', stamp))) this.deny(this.msg('hooks.write.noStampField', { field: write.textField }));
    if (this.tool === s(target.transitionTool)) {
      // Only pending: the transition may be refused in the confirmation box. PostToolUse confirms it.
      state.transitionPending = true;
      writeJsonFile(this.paths.state, state);
    }
    const out: Loose = {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: this.msg('hooks.write.ask', { factory: this.manifest.factory, stamp }), updatedInput: toolInput },
    };
    // The status line records the session cost; without it, the US$ limit does not apply.
    if (this.enforced() && this.limit(id, 'usdPerRun') !== null && !existsSync(this.paths.cost)) out.systemMessage = this.msg('hooks.write.costNotMeasured', { station: id });
    this.output(out);
  }
}

export async function preToolUse(io: HookIO): Promise<void> {
  await new PreToolUse(io).run();
}
