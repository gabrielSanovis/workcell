import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openBefore } from '../board/review-turn.js';
import type { Item, ItemWrite } from '../board/items.js';
import { getHooksProvider } from '../provider/hooks-registry.js';
import { checkArgs, isContentRule, jsonRule } from './arg-rules.js';
import { BoardApproval, boardItems, type BoardWrite } from './board-approval.js';
import {
  agentId,
  agentName,
  batchOf,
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
  writeJsonFile,
} from './common.js';
import { ForgeCall } from './forge-call.js';
import { forgeOf, itemKey, reviewsOwn } from './forge-guard.js';
import { isGuarded } from './guarded-paths.js';
import { settleRequests } from './requests.js';
import { shellVerdict, withoutKeys } from './shell.js';
import { addStamp, toCallObject } from './stamp.js';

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
      this.failed(this.msg('hooks.write.hookError', { error: why }));
    }
  }

  /**
   * Without the input, the tool is unknown: refuse, because it may be a write. A command or an edit gets here
   * only in a plant with a forge: refused in a station, and outside the person decides on the command.
   */
  private failed(why: string): void {
    const tool = s(this.payload?.tool_name);
    if (this.payload === null || tool.startsWith('mcp__')) this.deny(why);
    const { shellTools, editTools } = getHooksProvider();
    if (![...shellTools, ...editTools].includes(tool)) return;
    if (existsSync(statePaths(projectDir(this.io, this.payload), this.payload.session_id).state)) this.deny(why);
    if (shellTools.includes(tool)) this.decision('ask', why);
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
    if (this.tool !== 'Skill') this.checkScope(state);
    if (await this.computerTool(state)) return;
    if (this.tool === 'Skill') return this.skill(state);
    if (state !== null) this.checkLimits(state);
    if (this.tool === this.recordBatch) this.approveBoardBatch(state);
    if (this.tool === this.verdictTool) this.approveVerdict(state);
    await this.targetWrite(state);
  }

  /**
   * A command of the shell, or an edit of a file (spec 009, contracts/guards.md): only in a plant with a forge,
   * and the limits of the station do not apply, since neither writes to a target. Returns whether the tool is one of them.
   */
  private async computerTool(state: Loose): Promise<boolean> {
    const { shellTools, editTools } = getHooksProvider();
    const isShell = shellTools.includes(this.tool);
    if (!isShell && !editTools.includes(this.tool)) return false;
    const target = forgeOf(this.manifest)?.target;
    if (target === undefined) return true;
    if (isShell) this.shell(s(state?.station), target);
    else if (state !== null) await this.edit(state);
    return true;
  }

  /** The guard reads the command as the agent wrote it; the line that takes the keys out comes after, with no opinion of its own. */
  private shell(station: string, target: NonNullable<ReturnType<typeof forgeOf>>['target']): void {
    const provider = getHooksProvider();
    const input = this.payload.tool_input;
    const command = provider.shellCommand(this.tool, input);
    if (command === undefined) return;
    const verdict = shellVerdict(this.manifest, target, station, command);
    const reason = verdict && this.msg(verdict.key, verdict.params);
    if (verdict?.decision === 'deny') this.deny(reason!);
    const text = withoutKeys(this.tool, command.text, target.hideKeys === false ? [] : target.keyVariables);
    if (text === undefined && !verdict) return;
    this.output({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        ...(verdict ? { permissionDecision: 'ask', permissionDecisionReason: reason } : {}),
        ...(text === undefined ? {} : { updatedInput: provider.withShellCommand(input, text) }),
      },
    });
  }

  private async edit(state: Loose): Promise<void> {
    const file = getHooksProvider().editedFile(this.tool, this.payload.tool_input);
    if (file !== undefined && (await isGuarded(this.project, this.manifest, this.io.env, file))) this.deny(this.msg('hooks.guardFile', { file, station: state.station }));
  }

  /**
   * A station started by the person with /factory-<station>, which does not depend on the board; then the
   * requests of the earlier messages, confirmed or dropped, and only after them the board command lines of
   * this one. A dropped request is told to the person directly and through the model.
   */
  private async userPrompt(): Promise<void> {
    const prompt = s(this.payload.prompt);
    const m = /^\s*\/factory-([a-z0-9-]+)([^]*)$/i.exec(prompt);
    const outside = m ? this.outsideScope(m[1]!) : '';
    const own = m && outside === '' ? this.startStation(m[1]!, m[2]!) : '';
    const dropped = await settleRequests(this.io, this.project, this.manifest, this.payload, { hook: 'pre-tool-use', sending: s(this.payload.prompt_id) });
    if (outside !== '') {
      // The prompt goes no further, so the station does not start; the requests above are settled all the same.
      this.io.out(JSON.stringify({ decision: 'block', reason: [outside, dropped].filter((text) => text !== '').join('\n\n') }));
      return;
    }
    const context = [own, dropped && `${dropped}\n${this.msg('hooks.board.tellDropped')}`, await this.boardCommands(prompt)].filter((text) => text !== '');
    if (context.length === 0) return;
    this.io.out(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context.join('\n\n') }, ...this.toPerson(own, dropped) }));
  }

  private toPerson(...texts: string[]): { systemMessage?: string } {
    const said = texts.filter((text) => text !== '').join('\n\n');
    return said === '' ? {} : { systemMessage: said };
  }

  /**
   * `text`: what came with the station's name; in a plant with a forge, it says the item the station is bound to
   * (spec 009, R7). Gives the warning of a review that will not count for a merge, or ''.
   */
  private startStation(id: string, text: string): string {
    const station = this.manifest.stations?.[id];
    if (!station) return '';
    const item = itemKey(this.manifest, text);
    writeJsonFile(this.paths.state, { station: id, ...(item === '' ? {} : { item }), machine: s(station.machine), startedAt: nowSeconds(), costAtStart: sessionCost(this.paths.cost), transitioned: false });
    if (forgeOf(this.manifest) === null) return '';
    const own = existsSync(this.paths.forked) || reviewsOwn(this.manifest, boardItems(this.manifest, this.io.env), { station: id, item }, s(this.payload.session_id));
    return own && this.isReview(station) ? this.msg('hooks.forge.ownReview', { station: id }) : '';
  }

  /** Why a station with hosts in the plant does not run in this session (#92), or ''. */
  private outsideScope(id: string): string {
    const scope = this.manifest.stations?.[id]?.scope;
    if (!scope) return '';
    const found = getHooksProvider().scopeGap(this.project, this.io.env, s(scope.mark));
    if (!found) return '';
    const params = { station: id, environment: s(scope.environment), command: s(scope.command) };
    return found.gap === 'widened' ? this.msg('hooks.scope.widened', { ...params, file: found.file }) : this.msg('hooks.scope.notStarted', params);
  }

  /** A station that began in its scope may go on in a session without it, when the person resumes the conversation. */
  private checkScope(state: Loose): void {
    const outside = state === null ? '' : this.outsideScope(s(state.station));
    if (outside !== '') this.deny(outside);
  }

  private isReview(station: Loose): boolean {
    return forgeOf(this.manifest)?.target.places?.[s(station.produces)] === 'review';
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
    const outside = this.outsideScope(id);
    if (outside !== '') this.deny(outside);
    if (state === null) {
      const said = this.toPerson(this.startStation(id, s(this.payload.tool_input?.args)));
      if (said.systemMessage) this.io.out(JSON.stringify(said));
      return;
    }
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

  /** The station's batch passed inspection and is on the board; otherwise what is missing. */
  private batchRefusal(state: Loose, station: Loose): string {
    return this.verdictRefusal(state, station) || (state.inspection?.recorded ? '' : this.msg('hooks.write.recordFirst', { recordBatch: this.recordBatch }));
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
    const why = this.toolRefusal(id, station) || this.batchRefusal(state, station);
    if (why !== '') return why;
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

  /**
   * A write to push or pending on the board, for this target, with the same content and arguments as
   * this call (contracts/hooks.md). This is how what stayed on the board is pushed outside a station.
   * Looks at every item: the call's key may be the parent's (subtask) or a link's.
   */
  private findBoardWrite(toolInput: Loose, write: Loose, targetName: string): BoardWrite | null {
    return this.boardWrites(toolInput, write, targetName).next().value ?? null;
  }

  /** Every write of the board that is this call: a batch recorded again leaves the same one of the earlier batch open. */
  private *boardWrites(toolInput: Loose, write: Loose, targetName: string): Generator<BoardWrite, undefined> {
    const items = boardItems(this.manifest, this.io.env);
    for (const item of items) {
      for (const [index, w] of list(item.writes).entries()) {
        const found = this.matchBoardWrite(toolInput, write, targetName, { item, items, w, index });
        if (found) yield found;
      }
    }
    return undefined;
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

  private machineLabel(stationId: string): string {
    const st = this.manifest.stations?.[stationId];
    return st ? ` · máquina ${s(st.machine)}@${s(st.version)} · ${s(st.model)} ${s(st.effort)}` : '';
  }

  /** Pushes from the board a write that already passed inspection (FR-027 to FR-029). */
  private async approveBoardWrite(onBoard: BoardWrite, toolInput: Loose, write: Loose, target: Loose): Promise<never> {
    const person = s(this.localConfig.person);
    if (person === '') this.deny(this.msg('hooks.write.noPerson'));
    const approval = new BoardApproval(this.io, this.project, this.manifest, this.payload);
    const { found, refusal, byBoard, cited, notes } = await approval.decide(onBoard, {
      again: () => this.findBoardWrite(toolInput, write, onBoard.name),
      covers: (hashes) => this.contentTexts(toolInput, write.args).every((text) => hashes.includes(sha256Hex(text))),
      confirms: s(write.class) === 'irreversible' || s(write.approval) === 'ask',
    });
    this.notice = approval.notice;
    if (refusal !== '') this.deny(refusal);
    const stationId = s(found.write.station);
    const who = byBoard ? `aval de ${s(found.target.approval.by)} (board)` : `aval de ${person} (conversa)${cited ? ` · aval do board de ${s(found.target.approval.by)}` : ''}`;
    const stamp = `fábrica ${s(this.manifest.factory)} · estação ${stationId}${this.machineLabel(stationId)} · ${who}`;
    if (!addStamp(toolInput, write, s(target.stampFormat).replaceAll('{stamp}', stamp))) this.deny(this.msg('hooks.write.noStampField', { field: write.textField }));
    const item = s(found.item.id);
    const factory = this.manifest.factory;
    const reason = byBoard ? this.msg('hooks.board.allow', { factory, item, by: found.target.approval.by, stamp }) : this.msg('hooks.board.ask', { factory, item, notes, stamp });
    this.output({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: byBoard ? 'allow' : 'ask', permissionDecisionReason: reason, updatedInput: toolInput } });
  }

  /** In a plant with a forge, a write of the tracker waits until the ones of its batch before it in the forge went through, ready to be called or not. */
  private denyIfEarly(toolInput: Loose, write: Loose, targetName: string): void {
    if (forgeOf(this.manifest) === null) return;
    const items = boardItems(this.manifest, this.io.env) as Item[];
    for (const found of this.boardWrites(toolInput, write, targetName)) {
      const first = openBefore(items, found.write as ItemWrite);
      if (first) this.deny(this.msg('hooks.forge.comesAfter', { n: Number(first.batchIndex) + 1, op: first.op }));
    }
  }

  /** A call to the forge, or to the engine's git server: decided apart, by the board (spec 009). */
  private async forgeCall(state: Loose, forge: NonNullable<ReturnType<typeof forgeOf>>): Promise<void> {
    const station = state === null ? null : this.manifest.stations?.[s(state.station)];
    const outcome = await new ForgeCall({
      io: this.io,
      project: this.project,
      manifest: this.manifest,
      payload: this.payload,
      tool: this.tool,
      state,
      paths: this.paths,
      person: s(this.localConfig.person),
      forge,
      toolRefusal: () => this.toolRefusal(s(state?.station), station),
      batchRefusal: () => this.batchRefusal(state, station),
      machineLabel: (id) => this.machineLabel(id),
    }).decide();
    if (outcome === undefined) return;
    const { decision, reason, input, notice = '' } = outcome;
    this.notice = notice;
    this.output({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason, ...(input === undefined ? {} : { updatedInput: input }) } });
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

  /** A tool of an external target: a known read passes; a write, through the station or the board. */
  private async targetWrite(state: Loose): Promise<void> {
    const found = findTarget(this.manifest, this.tool);
    if (found === null) return;
    if (found.target.kind === 'forge') return this.forgeCall(state, found as NonNullable<ReturnType<typeof forgeOf>>);
    const write = found.target.writeTools?.[this.tool];
    if (!write) return this.targetRead(found.target);
    return this.trackerWrite(state, found, write);
  }

  private async trackerWrite(state: Loose, { name, target }: { name: string; target: Loose }, write: Loose): Promise<void> {
    const cls = this.writeClass(write);
    this.targetProject = s(target.project);
    this.targetRepository = s(target.repository);
    const toolInput = this.payload.tool_input;
    if (cls === 'local') this.localWrite(state, toolInput, write);
    const person = s(this.localConfig.person);
    if (person === '' && state !== null) this.deny(this.msg('hooks.write.noPerson'));
    // The write belongs to the active station, or a write already approved by inspection goes up from the board.
    const refusal = this.stationRefusal(state, toolInput, write, name);
    if (refusal !== '') {
      const fromBoard = this.findBoardWrite(toolInput, write, name);
      if (fromBoard === null) this.deny(refusal);
      this.denyIfEarly(toolInput, write, name);
      await this.approveBoardWrite(fromBoard, toolInput, write, target);
    }
    this.denyIfEarly(toolInput, write, name);
    this.stationWrite(state, toolInput, write, target, person);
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
    if (!addStamp(toolInput, write, s(target.stampFormat).replaceAll('{stamp}', stamp))) this.deny(this.msg('hooks.write.noStampField', { field: write.textField }));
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
