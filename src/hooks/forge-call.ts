import type { ItemCode, ManifestForgeTarget } from '../board/code.js';
import { readBoardLocale } from '../board/config.js';
import { citesWrite, isConfirmed, type Item, type TargetWrite } from '../board/items.js';
import { setLocale } from '../i18n/locale.js';
import { openRepository } from '../repository/context.js';
import { guardMatcher } from '../repository/guard-files.js';
import { conditionLines, mergeReport } from '../repository/merge-conditions.js';
import { GIT_READS } from '../repository/names.js';
import { mcpToolName } from '../tracker/adapter.js';
import { checkArgs } from './arg-rules.js';
import { BoardApproval, type BoardAnswer, boardItems, type BoardWrite } from './board-approval.js';
import { changeSize, ciFilesOfPush } from './change.js';
import { type HookIO, type Loose, message, s, type StatePaths } from './common.js';
import { chooseMatch, forgeMatches, type ForgeMatch, gitContext, hasKey, isPush, isUnderWay } from './forge-guard.js';
import { questionAsked, questionDropped, wasAccepted } from './review-answers.js';
import { addForgeStamp } from './stamp.js';

/** The decision on a call to the forge, or to the engine's git server (spec 009, contracts/guards.md#tools). */

export interface Outcome {
  decision: 'allow' | 'ask' | 'deny';
  reason: string;
  /** What the tool gets in place of what the agent sent. */
  input?: Loose;
  /** For the person, beside the decision. */
  notice?: string;
}

export interface ForgeCallContext {
  io: HookIO;
  project: string;
  manifest: Loose;
  payload: Loose;
  tool: string;
  /** The session's station; `null` without one. */
  state: Loose;
  paths: StatePaths;
  person: string;
  forge: { name: string; target: ManifestForgeTarget };
  /** Why the station's machine may not use the tool, or ''. */
  toolRefusal: () => string;
  /** Why the station's batch is not approved and recorded yet, or ''. */
  batchRefusal: () => string;
  machineLabel: (station: string) => string;
}

const boardWriteOf = ({ item, write, index, target }: ForgeMatch, name: string): BoardWrite => ({ item, write, index, target, name, unpinned: [] });

/**
 * The approval says the whole write: its texts by the hashes, and its identity by the person's line, which is
 * where the board keeps it. The call is one of the stored ones, so nothing else is left to compare.
 */
const coversWrite = (hashes: string[], tw: TargetWrite): boolean =>
  Object.values(tw.hashes).every((hash) => hashes.includes(hash)) && citesWrite(s(tw.approval?.line), tw);

export class ForgeCall {
  private readonly target: ManifestForgeTarget;
  private readonly name: string;
  private readonly approval: BoardApproval;
  /** What a merge found in each condition, for the question. */
  private conditions = '';

  constructor(private readonly ctx: ForgeCallContext) {
    this.target = ctx.forge.target;
    this.name = ctx.forge.name;
    this.approval = new BoardApproval(ctx.io, ctx.project, ctx.manifest, ctx.payload);
  }

  private msg(key: string, params: Record<string, unknown> = {}): string {
    return message(this.ctx.manifest, key, params);
  }

  private deny(key: string, params: Record<string, unknown> = {}): Outcome {
    return this.refuse(this.msg(key, params));
  }

  private refuse(reason: string): Outcome {
    return { decision: 'deny', reason };
  }

  /** `undefined` for a read: the provider's permissions decide. */
  async decide(): Promise<Outcome | undefined> {
    // What the board and git say in a refusal comes in the project's language.
    setLocale(readBoardLocale(this.ctx.project));
    const { tool } = this.ctx;
    const write = this.target.writeTools[tool];
    if (!write) return this.isRead() ? undefined : this.deny('hooks.write.unknownTool', { tool, target: this.target.displayName });
    const isGit = tool.startsWith(mcpToolName(this.target.gitServer, ''));
    const cls: string = write.class ?? 'external';
    if (!(isGit ? ['local'] : ['external', 'irreversible']).includes(cls)) return this.deny('hooks.write.unknownClass', { tool, class: cls });
    return isGit ? this.git(write.args) : this.publish(write);
  }

  private isRead(): boolean {
    const { tool } = this.ctx;
    if (GIT_READS.some((read) => tool === mcpToolName(this.target.gitServer, read))) return true;
    const prefix = mcpToolName(this.target.mcpServer, '');
    return tool.startsWith(prefix) && new RegExp(this.target.readToolPattern, 'i').test(tool.slice(prefix.length));
  }

  // ---- git ----

  private async git(rules: Record<string, unknown>): Promise<Outcome> {
    const { state, manifest, payload, tool, io } = this.ctx;
    const refusal = this.gitRefusal();
    if (refusal) return refusal;
    const input = payload.tool_input;
    const forge = gitContext(manifest, boardItems(manifest, io.env), this.target, state);
    const why = checkArgs({ project: '', repository: '', approved: '', forge, msg: (key, params) => this.msg(key, params) }, input, rules);
    if (why !== '') return this.deny('hooks.local.mismatch', { why });
    if (isPush(this.target, tool)) {
      const asked = await this.ciQuestion(forge.branch, s(input.commit));
      if (asked) return asked;
    }
    return { decision: 'allow', reason: this.msg('hooks.local.allow', { factory: manifest.factory, station: state.station, tool }) };
  }

  /** A station halted by rejections does nothing until the person starts it again. */
  private gitRefusal(): Outcome | undefined {
    const { state, payload, tool } = this.ctx;
    if (state === null) return this.deny('hooks.local.noStation', { tool });
    if (state.halted) return this.deny('hooks.verdict.halted', { station: state.station, rejections: state.rejections });
    const why = this.ctx.toolRefusal();
    if (why !== '') return this.refuse(why);
    if (s(state.item) === '') return this.noItem();
    const sent = s(payload.tool_input?.issue);
    return sent === '' || sent === s(state.item) ? undefined : this.otherItem(sent);
  }

  private noItem(): Outcome {
    return this.deny('hooks.forge.noItem', { station: this.ctx.state.station });
  }

  private otherItem(sent: string): Outcome {
    return this.deny('hooks.forge.otherItem', { station: this.ctx.state.station, item: this.ctx.state.item, sent });
  }

  /** A push that changes what the CI runs asks the person; when nobody can tell, it does not go. */
  private async ciQuestion(branch: string, commit: string): Promise<Outcome | undefined> {
    const { io, project, manifest } = this.ctx;
    let files: string[];
    try {
      files = await ciFilesOfPush(project, io.env, this.target, branch, commit);
    } catch (e) {
      return this.deny('hooks.forge.ciUnknown', { why: (e as Error).message });
    }
    if (files.length === 0) return undefined;
    return { decision: 'ask', reason: this.msg('hooks.forge.ciPush', { factory: manifest.factory, commit: commit.slice(0, 12), branch, files: files.map((file) => `- ${file}`).join('\n') }) };
  }

  // ---- writes ----

  private matches(): ForgeMatch[] {
    const { manifest, io, tool, payload } = this.ctx;
    return forgeMatches(boardItems(manifest, io.env) as Item[], this.name, tool, payload.tool_input);
  }

  /** The matches of the station's item; any, without a station. */
  private own(matches: ForgeMatch[]): ForgeMatch[] {
    const { state, manifest } = this.ctx;
    return state === null ? matches : matches.filter(({ item }) => hasKey(manifest, item, s(state.item)));
  }

  /** What refuses any write to the forge, before looking for it on the board. */
  private publishRefusal(): Outcome | undefined {
    const { state, person } = this.ctx;
    if (person === '') return this.deny('hooks.write.noPerson');
    if (state === null) return undefined;
    if (s(state.item) === '') return this.noItem();
    const why = this.ctx.toolRefusal();
    return why === '' ? undefined : this.refuse(why);
  }

  private async publish(write: Loose): Promise<Outcome> {
    const refused = this.publishRefusal();
    if (refused) return refused;
    const all = this.matches();
    const { match, refusal } = chooseMatch(this.own(all));
    if (refusal) return this.deny(refusal.key, refusal.params);
    if (!match) return this.notFound(all);
    const unmet = this.isMerge() ? await this.unmet(match) : undefined;
    if (unmet) return unmet;
    return this.wasApproved(match, write) ? this.next(match, write) : this.confirm(match, write);
  }

  private isMerge(): boolean {
    return this.ctx.tool === this.target.ops.merge;
  }

  /** The conditions of a merge (contracts/merge.md), checked at the moment of the call: nobody approves around one that does not hold. */
  private async unmet({ item, write }: ForgeMatch): Promise<Outcome | undefined> {
    const { project, io, manifest } = this.ctx;
    const commit = s(write.attrs?.commit);
    const { git, prefix } = await openRepository(project, io.env, this.target.keyVariables);
    const report = await mergeReport({ git, prefix, target: this.target, stations: manifest.stations, isGuardFile: guardMatcher(prefix), branch: s(item.code?.branch), code: item.code, commit, recordedAt: write.at });
    if (!report.ready) return this.deny('hooks.forge.merge', { commit: commit.slice(0, 12), conditions: conditionLines(report.conditions.filter(({ holds }) => !holds)) });
    this.conditions = conditionLines(report.conditions);
    return undefined;
  }

  private notFound(all: ForgeMatch[]): Outcome {
    const { state } = this.ctx;
    if (all.length > 0) return this.otherItem(s(all[0]!.item.id));
    const why = state === null ? '' : this.ctx.batchRefusal();
    return why === '' ? this.deny('hooks.forge.notRecorded') : this.refuse(why);
  }

  /** The first step of a review, or a write of one call: the board's approval, or a question. */
  private async confirm(match: ForgeMatch, write: Loose): Promise<Outcome> {
    const answer = await this.approval.decide(boardWriteOf(match, this.name), {
      again: () => {
        const { match: now } = chooseMatch(this.own(this.matches()));
        return now ? boardWriteOf(now, this.name) : null;
      },
      covers: (hashes, now) => coversWrite(hashes, now.target as TargetWrite),
      confirms: this.isMerge() || s(write.class) === 'irreversible' || s(write.approval) === 'ask',
    });
    const { notice } = this.approval;
    return { ...(await this.answered(match, write, answer)), ...(notice ? { notice } : {}) };
  }

  private async answered(match: ForgeMatch, write: Loose, { refusal, byBoard, cited, found, notes }: BoardAnswer): Promise<Outcome> {
    if (refusal !== '') return this.refuse(refusal);
    const by = s(found.target.approval?.by);
    const who = byBoard ? `aval de ${by} (board)` : `aval de ${this.ctx.person} (conversa)${cited ? ` · aval do board de ${by}` : ''}`;
    const params = { factory: this.ctx.manifest.factory, item: match.item.id };
    if (byBoard) {
      questionDropped(this.ctx.paths.reviews);
      return this.stamped('allow', match, write, who, (stamp) => this.msg('hooks.board.allow', { ...params, by, stamp }));
    }
    const details = await this.details(match);
    this.remember(match);
    return this.stamped('ask', match, write, who, (stamp) => this.msg('hooks.forge.ask', { ...params, op: match.write.op, repository: this.target.repository, notes, details, stamp }));
  }

  /** The call as the board stored it, with the stamp: what the agent sent only said which one it is. */
  private stamped(decision: 'allow' | 'ask', { args, write: { station } }: ForgeMatch, write: Loose, who: string, reason: (stamp: string) => string): Outcome {
    const stamp = `fábrica ${s(this.ctx.manifest.factory)} · estação ${station}${this.ctx.machineLabel(station)} · ${who}`;
    const input = structuredClone(args);
    if (!addForgeStamp(input, write, station, this.target.stampFormat.replaceAll('{stamp}', stamp))) return this.deny('hooks.forge.brokenBlock', { station });
    return { decision, reason: reason(stamp), input };
  }

  // ---- the steps of a review ----

  /** The person is asked about the whole review now. Only the step running says they accepted (`post-tool-use.ts`). */
  private remember({ target: { id }, step }: ForgeMatch): void {
    if (step && id !== undefined) questionAsked(this.ctx.paths.reviews, { write: id, step: step.key });
  }

  /** The board's approval was spent at `open`, and the person's message still backs it. */
  private spentApproval({ target }: ForgeMatch): boolean {
    const { approval } = target;
    return approval?.used === true && isConfirmed(approval) && coversWrite(approval.hashes, target) && this.approval.backingRefusal(approval) === '';
  }

  /** One approval for the whole review: `open` went through with it, and this is the next step (contracts/review.md#publishing). */
  private wasApproved(match: ForgeMatch, write: Loose): boolean {
    if (!isUnderWay(match) || s(write.class) === 'irreversible') return false;
    return wasAccepted(this.ctx.paths.reviews, match.target.id) || this.spentApproval(match);
  }

  private next(match: ForgeMatch, write: Loose): Outcome {
    questionDropped(this.ctx.paths.reviews);
    const who = this.spentApproval(match) ? `aval de ${s(match.target.approval?.by)} (board)` : `aval de ${this.ctx.person} (conversa)`;
    return this.stamped('allow', match, write, who, (stamp) => this.msg('hooks.forge.step', { factory: this.ctx.manifest.factory, item: match.item.id, step: match.step!.key, stamp }));
  }

  // ---- what the person sees ----

  private async details(match: ForgeMatch): Promise<string> {
    const { item, write } = match;
    const { code } = item;
    if (!code) return '';
    const { pullRequest: pr } = code;
    const lines = pr && write.op !== 'open_pull_request' ? [this.msg('hooks.forge.pullRequest', { number: pr.number, url: pr.url })] : [];
    const commit = write.attrs?.commit;
    if (commit !== undefined) lines.push(await this.changeText(code, commit));
    if (this.conditions !== '') lines.push(this.msg('hooks.forge.conditions', { conditions: this.conditions }));
    return ['', ...lines, ...this.reviewTexts(match)].join('\n');
  }

  private async changeText(code: ItemCode, commit: string): Promise<string> {
    const size = await changeSize(this.ctx.project, this.ctx.io.env, this.target, code, commit);
    return this.msg('hooks.forge.change', { branch: code.branch, commit: commit.slice(0, 12), commits: size?.commits ?? '?', files: size?.files ?? '?', checks: this.checksText(code, commit) });
  }

  private checksText({ checks }: ItemCode, commit: string): string {
    if (checks?.sha !== commit) return this.msg('hooks.forge.checks.none');
    if (checks.state === 'passing') return this.msg('hooks.forge.checks.passing');
    if (checks.state === 'pending') return this.msg('hooks.forge.checks.pending');
    return this.msg('hooks.forge.checks.failing', { names: checks.failing.join(', ') });
  }

  /** The whole review, which the call of its first step does not have: the summary, then each comment at its place. */
  private reviewTexts({ target, write, step }: ForgeMatch): string[] {
    if (!step) return [];
    const text = ({ tool, args }: NonNullable<typeof target.steps>[number]): string => s(args[this.target.writeTools[tool]?.textField ?? '']);
    const steps = target.steps ?? [];
    const place = (id: string | undefined): string => {
      const finding = write.findings?.find((f) => f.id === id);
      return finding ? `${finding.path}:${finding.line}` : s(id);
    };
    return [
      ...steps.filter((one) => one.step === 'submit').map((one) => `\n${text(one)}`),
      ...steps.filter((one) => one.step === 'comment').map((one) => `\n[${place(one.finding)}]\n${text(one)}`),
    ];
  }
}
