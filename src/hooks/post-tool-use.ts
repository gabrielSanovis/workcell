import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BATCH_RECORDED, batchId } from '../board/batch.js';
import {
  agentId,
  agentName,
  batchOf,
  boardPath,
  boardTool,
  findTarget,
  givenVerdict,
  type HookIO,
  invokeBoard,
  isRecord,
  type Loose,
  message,
  nowSeconds,
  projectDir,
  readJsonFile,
  readManifest,
  readPayload,
  s,
  statePaths,
  type StatePaths,
  VERDICT_CODES,
  writeJsonFile,
} from './common.js';
import { endsDescribed, endsStation, hasKey } from './forge-guard.js';
import { stepReturned } from './review-answers.js';

/**
 * The inspector hook (PostToolUse of Agent and of the board's verdict tool, and the inspector's
 * SubagentStop): records the verdict of the active station's inspector and the batch it saw, already
 * converted for each target. PreToolUse only allows writing with the last verdict APPROVED and the same
 * text; after maxReturns rejections, one more stops the station (FR-013, contracts/hooks.md).
 *
 * It also runs after the external targets' tools (PostToolUse and PostToolUseFailure): reading an issue
 * and the result of each write go to the board (spec 005).
 *
 * The verdict is a code (APPROVED or REJECTED) the inspector passes to the board's verdict tool, from
 * inside the subagent: the hook reads the call's code field, never the text (issue #37). The batch comes
 * from the Agent prompt, tied to the verdict by the subagent id. In the foreground the verdict arrives
 * first and waits for the Agent's PostToolUse; in the background the Agent returns first, with the batch
 * and the id, and the inspection stays WAITING until the verdict of that same id.
 */

/** A tool's final text: a string or `{ type, text }` blocks. */
function responseText(response: Loose): string {
  if (typeof response === 'string') return response;
  if (response === undefined || response === null) return '';
  // MCP tool: the response may be the block list itself, without { content }.
  const source = Array.isArray(response) ? response : response.content;
  return (Array.isArray(source) ? source : [source])
    .filter((b) => b && b.text)
    .map((b) => s(b.text))
    .join('\n');
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * The Agent, verdict, and subagent-stop hooks run in separate processes, in no guaranteed order, and
 * each reads and writes the whole state.json. The inspection part runs under a per-session lock (a
 * `.lock` file created only if it does not exist), so one does not erase what the other wrote. A lock
 * older than 30 s belongs to a process that died.
 */
function lockState(statePath: string, warn: () => void): () => void {
  const lock = `${statePath}.lock`;
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      writeFileSync(lock, String(process.pid), { flag: 'wx' });
      return () => rmSync(lock, { force: true });
    } catch {
      if (staleLock(lock)) continue;
      if (Date.now() > deadline) {
        warn();
        return () => undefined;
      }
      sleep(25);
    }
  }
}

function staleLock(lock: string): boolean {
  try {
    if (Date.now() - statSync(lock).mtimeMs <= 30_000) return false;
    rmSync(lock, { force: true });
    return true;
  } catch {
    return !existsSync(lock);
  }
}

class PostToolUse {
  private payload: Loose = null;
  private project = '';
  private manifest: Loose = null;
  private paths!: StatePaths;
  private state: Loose = null;
  private station: Loose = null;
  private stationId = '';
  private inspector = '';
  private tool = '';

  constructor(private readonly io: HookIO) {}

  private msg(key: string, params: Record<string, unknown> = {}): string {
    return message(this.manifest, key, params);
  }

  private log(text: string): void {
    this.io.err(`${this.msg('hooks.log', { hook: 'post-tool-use', message: text })}\n`);
  }

  private saveState(): void {
    writeJsonFile(this.paths.state, this.state);
  }

  async run(): Promise<void> {
    this.payload = readPayload(this.io);
    if (this.payload === null) return;
    this.project = projectDir(this.io, this.payload);
    this.manifest = readManifest(this.project);
    if (this.manifest === null) return;
    this.tool = s(this.payload.tool_name);
    if (this.tool === boardTool(this.manifest, 'record_batch')) return this.recordedBatch();
    const target = findTarget(this.manifest, this.tool);
    if (target !== null) return target.target.kind === 'forge' ? this.forgeResult() : this.targetResult(target.target);
    if (this.payload.hook_event_name === 'PostToolUseFailure') return;
    this.paths = statePaths(this.project, this.payload.session_id);
    if (!existsSync(this.paths.state)) return;
    const unlock = lockState(this.paths.state, () => this.log(this.msg('hooks.log.lockTimeout')));
    try {
      await this.inspection();
    } finally {
      unlock();
    }
  }

  /**
   * What PreToolUse only marks as pending is confirmed here, after the tool succeeded: the batch on the
   * board (record_batch) and the station's final transition. If the board refuses the batch, or the
   * person refuses the transition in the confirmation box, nothing is marked.
   */
  private confirmPending(apply: (state: Loose) => void): void {
    if (this.payload.hook_event_name !== 'PostToolUse') return;
    const paths = statePaths(this.project, this.payload.session_id);
    const state = readJsonFile(paths.state);
    if (state === null) return;
    apply(state);
    writeJsonFile(paths.state, state);
  }

  /**
   * The board answers with the batch-recorded marker only when it wrote it; refusals and errors mark nothing.
   * The id of the batch stays: another session may record another one for the same item.
   */
  private recordedBatch(): void {
    if (!responseText(this.payload.tool_response).includes(BATCH_RECORDED)) return;
    const { station, issue, lote } = this.payload.tool_input ?? {};
    this.confirmPending((state) => {
      if (state.inspection) Object.assign(state.inspection, { recorded: true, batch: batchId({ station: s(station), issue: s(issue), lote: s(lote) }) });
    });
  }

  /**
   * A call to the forge or to the engine's git server: the board takes what it knows (the reads, the branch, the
   * steps of a review) and leaves the rest. A step that ran is the person's answer to its
   * question. The write that delivers what the station produces ends it.
   */
  private async forgeResult(): Promise<void> {
    const r = await this.recorded(JSON.stringify({ ...this.payload, factory: this.maker() }));
    const { reviews } = statePaths(this.project, this.payload.session_id);
    if (r.action === 'pushed' || r.action === 'pending') stepReturned(reviews, r.action === 'pushed' ? r.review : undefined);
    this.endIfDelivered(r);
  }

  /** The write that went through may be the last one of what the station delivers in the forge. */
  private endIfDelivered(r: Loose): void {
    if (r.action !== 'pushed') return;
    const item = readJsonFile(join(boardPath(this.manifest, this.io.env), 'items', `${s(r.item)}.json`));
    this.confirmPending((state) => {
      const station = s(state.station);
      if (!hasKey(this.manifest, item, s(state.item))) return;
      if (endsStation(this.manifest, this.tool, station) || endsDescribed(this.manifest, item, station)) state.transitioned = true;
    });
  }

  /** Who made the call: what decides whether a review counts for a merge (spec 009, contracts/merge.md#another-session). */
  private maker(): Loose {
    const paths = statePaths(this.project, this.payload.session_id);
    const state = readJsonFile(paths.state);
    return { forked: existsSync(paths.forked), subagent: agentId(this.payload.agent_id) !== '', batch: state?.inspection?.recorded ? s(state.inspection.batch) : '' };
  }

  private async recorded(input = this.io.stdin): Promise<Loose> {
    const r = await invokeBoard(this.project, 'result', input, this.io.env);
    if (!r.ok) this.log(this.msg('hooks.log.boardNotRecorded', { tool: this.payload.tool_name, error: r.error }));
    return r;
  }

  /** An issue read or a write to an external target (successful or failed): the board records it. */
  private async targetResult(target: Loose): Promise<void> {
    if (this.tool === s(target.transitionTool)) {
      this.confirmPending((state) => {
        if (state.transitionPending) state.transitioned = true;
      });
    }
    // The other reads (search, transitions) do not change the board.
    const isRead = this.tool === s(target.getIssueTool) && Boolean(target.source);
    if (!isRead && !target.writeTools?.[this.tool]) return;
    this.endIfDelivered(await this.recorded());
  }

  private async inspection(): Promise<void> {
    this.state = readJsonFile(this.paths.state);
    if (this.state === null) return;
    this.stationId = s(this.state.station);
    this.station = this.manifest.stations?.[this.stationId];
    if (!this.station) return;
    this.inspector = s(this.station.inspector);
    if (this.tool === boardTool(this.manifest, 'verdict')) return this.verdict();
    if (this.payload.hook_event_name === 'SubagentStop') return this.subagentStop();
    if (agentName(this.payload.tool_input?.subagent_type) !== this.inspector) return;
    await this.agentReturned(batchOf(s(this.payload.tool_input?.prompt)));
  }

  /** Stores an entry in a state map (state.<map>.<key>), by subagent id. */
  private setEntry(map: string, key: string, value: unknown): void {
    if (!isRecord(this.state[map])) this.state[map] = {};
    this.state[map][key] = value;
  }

  /**
   * Records the inspection result, with the batch the inspector saw and its id: counts the rejection,
   * stops the station after maxReturns rejections, and converts the approved batch for each target. The
   * verdict used is marked, so it does not count for another inspection.
   */
  private async complete(verdict: string, batch: string, id: string): Promise<void> {
    const rejections = Number(this.state.rejections ?? 0) + (verdict === 'REJECTED' ? 1 : 0);
    const halted = rejections > Number(this.station.maxReturns ?? 0);
    const inspection: Loose = { verdict, at: nowSeconds(), lote: batch, agentId: id, recorded: false };
    if (verdict === 'APPROVED') Object.assign(inspection, await this.rendered(batch));
    const given = givenVerdict(this.state, id);
    if (given !== null) given.used = true;
    Object.assign(this.state, { rejections, halted, inspection });
    this.saveState();
    if (halted) this.io.out(JSON.stringify({ systemMessage: this.msg('hooks.inspection.halted', { station: this.stationId, rejections }) }));
  }

  /** The approved batch converted for each target, by code. With rejected markup, nothing is allowed. */
  private async rendered(batch: string): Promise<Loose> {
    if (batch.trim() === '') return { renderError: `missing-batch: ${this.msg('hooks.noBatchInPrompt')}` };
    const r = await invokeBoard(this.project, 'render', JSON.stringify({ lote: batch }), this.io.env);
    return r.ok ? { rendered: r.rendered, notCovered: r.notCovered } : { renderError: s(r.error) };
  }

  /** The verdict: the code the station's inspector passed to the board tool, from inside the subagent. */
  private async verdict(): Promise<void> {
    if (agentName(this.payload.agent_type) !== this.inspector) return;
    const code = s(this.payload.tool_input?.code);
    const id = agentId(this.payload.agent_id);
    // One verdict per inspection: the first counts (PreToolUse already refuses the second).
    if (!VERDICT_CODES.includes(code) || id === '' || givenVerdict(this.state, id) !== null) return;
    this.setEntry('verdicts', id, { code, at: nowSeconds(), used: false });
    const current = this.state.inspection;
    // Background: the Agent already returned with the batch and this subagent's id.
    if (current && s(current.agentId) === id && ['WAITING', 'NO_VERDICT'].includes(s(current.verdict))) return this.complete(code, s(current.lote), id);
    // Foreground, or the verdict arrived before the background launch was recorded: it stays in
    // state.verdicts until the Agent's PostToolUse, which brings the batch.
    this.saveState();
  }

  /**
   * The inspector finished. Without having called the tool, the background inspection has no verdict.
   * If the stop arrives before the launch is recorded, it is stored, and the Agent hook closes the
   * inspection without a verdict.
   */
  private async subagentStop(): Promise<void> {
    if (agentName(this.payload.agent_type) !== this.inspector) return;
    const id = agentId(this.payload.agent_id);
    if (id === '' || givenVerdict(this.state, id) !== null) return;
    const current = this.state.inspection;
    if (current && s(current.agentId) === id && s(current.verdict) === 'WAITING') return this.complete('NO_VERDICT', s(current.lote), id);
    this.setEntry('stoppedAgents', id, nowSeconds());
    this.saveState();
  }

  private async agentReturned(batch: string): Promise<void> {
    const response = this.payload.tool_response;
    if (s(response?.status) === 'async_launched') return this.agentLaunched(batch, agentId(response?.agentId));
    // Foreground: the verdict of this call's subagent counts. Without the id in the response (Claude
    // Code versions that do not send it), the most recent unused one, up to 120 s old, counts; an older
    // one belongs to another call. Without a verdict, the inspection has none: it allows nothing and
    // does not count as a rejection.
    let id = agentId(response?.agentId);
    let given = givenVerdict(this.state, id);
    if (id === '' && isRecord(this.state.verdicts)) [id, given] = this.latestVerdict();
    await this.complete(given !== null && !given.used ? s(given.code) : 'NO_VERDICT', batch, id);
  }

  private latestVerdict(): [string, Loose] {
    const now = nowSeconds();
    let id = '';
    let given: Loose = null;
    for (const [key, v] of Object.entries<Loose>(this.state.verdicts)) {
      if (v?.used || now - Number(v?.at ?? 0) > 120) continue;
      if (given === null || Number(v.at) >= Number(given.at)) [id, given] = [key, v];
    }
    return [id, given];
  }

  /**
   * In the background the Agent returns right away, without the verdict: stores the batch and the
   * subagent id, and the verdict comes through the tool, called by it. Until then, nothing is written.
   */
  private async agentLaunched(batch: string, id: string): Promise<void> {
    if (id === '') {
      await this.complete('NO_VERDICT', batch, '');
      this.log(this.msg('hooks.log.noAgentId'));
      return;
    }
    // This subagent's verdict arrived before this hook: complete now.
    const given = givenVerdict(this.state, id);
    if (given !== null) return this.complete(s(given.code), batch, id);
    // It already finished, without a verdict, before this hook.
    if (isRecord(this.state.stoppedAgents) && this.state.stoppedAgents[id] !== undefined) return this.complete('NO_VERDICT', batch, id);
    this.state.inspection = { verdict: 'WAITING', at: nowSeconds(), lote: batch, agentId: id, recorded: false };
    this.saveState();
  }
}

export async function postToolUse(io: HookIO): Promise<void> {
  await new PostToolUse(io).run();
}
