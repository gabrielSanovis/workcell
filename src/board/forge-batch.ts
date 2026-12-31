import { tBoard } from '../i18n/board.js';
import type { Locale } from '../i18n/locale.js';
import { BrokenBlock } from '../lote/blocks.js';
import { isForgeOp, type LoteWrite } from '../lote/envelope.js';
import type { Block } from '../lote/html.js';
import { textHash } from '../lote/normalize.js';
import { UnsupportedWrite } from '../tracker/adapter.js';
import type { ForgeAdapter, ForgeCallInput, ReviewCall } from '../tracker/declarative/forge-adapter.js';
import type { ForgeWrite } from '../tracker/declarative/spec.js';
import { type BasedOn, type ItemCode, type ItemPullRequest, stepDone, type StepCall, type WriteFinding } from './code.js';
import { LEGACY_LOCALE } from './config.js';
import { BRIEF_OPS, isBriefed, isDescribing, isReporting } from './delivery.js';
import { type DiffLines, type DiffReader, inDiff, parseDiff } from './diff.js';
import { bodyHash, type Forge, forgeOf, forgeTool, placeOf, remotePast } from './forge.js';
import type { Item, ItemWrite, TargetWrite } from './items.js';
import type { Manifest } from './manifest.js';
import type { RenderedWrite } from './render.js';
import { findingField, findingLink, findingsHtml, type ReviewFinding, reviewOf, reviewOfWrite, type ReviewSource, reviewSummary, routesOf } from './review-text.js';

/**
 * The writes of a batch that go to the forge (spec 009, contracts/board.md#recording). The branch and the
 * pull request of a call come from `item.code`, never from the batch, and a write that could not go out as
 * the person would approve it is refused before anything is recorded.
 */

export class BatchError extends Error {}

/** What a write of the forge puts in the item's history, besides the call. */
export interface ForgeEntry {
  tw: TargetWrite;
  html?: Record<string, string>;
  findings?: WriteFinding[];
}

export interface ForgeBatch {
  forge: Forge;
  manifest: Manifest;
  station: string;
  /** The item of the station: a write of the forge is only about it. */
  item: Item;
  issue: string;
  /** The lines of the change, read only when a finding points at one. */
  lines?: DiffLines;
}

// ---- routes ----

const blocksOf = (write: LoteWrite, field: string): Block[] => write.fields.flatMap((f) => (f.name === field && f.kind === 'html' ? f.blocks : []));

/** The route of a review, of a report or of a comment on the issue, which is its last line and the only one. */
function routeOf(write: LoteWrite, routed: readonly string[]): string | undefined {
  const inside = [...(write.findings ?? []).flatMap((f) => f.fields.flatMap((x) => (x.kind === 'html' ? routesOf(x.blocks).names : []))), ...routesOf(blocksOf(write, 'description')).names];
  if (isForgeOp(write.op) && inside.length > 0) throw new BatchError(tBoard('board.batch.routeOutside', { route: inside[0]!, line: write.line }));
  if (!routed.includes(write.op)) return undefined;
  const { names, last } = routesOf(blocksOf(write, 'comment'));
  if (names.length > 1) throw new BatchError(tBoard('board.batch.twoRoutes', { routes: names.join(', ') }));
  if (names.length === 1 && last === undefined) throw new BatchError(tBoard('board.batch.routeNotLast', { route: names[0]!, line: write.line }));
  return last;
}

/** One route per batch; one that leaves before the delivery comes in a comment, with nothing else. */
function checkRoutes(manifest: Manifest, station: string, writes: LoteWrite[]): void {
  // A comment of the pull request only has a route when it is the report of its station: a brief has none.
  const routed = ['submit_review', 'add_comment', ...(isReporting(manifest, station) ? ['pull_request_comment'] : [])];
  const routes = writes.flatMap((w) => routeOf(w, routed) ?? []);
  if (routes.length > 1) throw new BatchError(tBoard('board.batch.twoRoutes', { routes: routes.join(', ') }));
  const early = manifest.stations[station]!.loops?.some((l) => l.early && l.name === routes[0]);
  const other = early ? writes.find((w) => w.op !== 'add_comment') : undefined;
  if (other) throw new BatchError(tBoard('board.batch.earlyRoute', { route: routes[0]!, op: other.op, line: other.line }));
}

/** A description goes with a brief for QA about the same commit: one of the batch, whose writes name one commit, or one that is already out (#91). */
function checkBrief(manifest: Manifest, { station, issue }: { station: string; issue: string }, writes: LoteWrite[], item: Item): void {
  const description = writes.find((w) => w.op === 'update_pull_request');
  if (!description || !isDescribing(manifest, station)) return;
  const { commit } = description.attrs;
  const names = [issue, item.id, ...Object.values(item.keys)];
  const isBrief = (w: LoteWrite): boolean => BRIEF_OPS.includes(w.op) && names.includes(w.attrs.issue ?? '');
  if (writes.some(isBrief) || isBriefed(manifest, item, station, commit)) return;
  throw new BatchError(tBoard('board.batch.noBrief', { commit: commit ?? '', line: description.line }));
}

/**
 * A report is about the head of the pull request, and about a commit the last review of the factory did not send
 * back (#92). A plant whose reviews do not live in the forge has none to compare with.
 */
function checkReport(manifest: Manifest, station: string, writes: LoteWrite[], item: Item): void {
  const report = isReporting(manifest, station) ? writes.find((w) => w.op === 'pull_request_comment') : undefined;
  if (!report) return;
  // A route of another station would be read as no way back, and let the merge go on.
  const { last } = routesOf(blocksOf(report, 'comment'));
  if (last !== undefined && !isWayBack(manifest, station, last)) {
    const routes = manifest.stations[station]!.loops!.map((l) => l.name).join(', ');
    throw new BatchError(tBoard('board.batch.otherRoute', { route: last, station, routes, line: report.line }));
  }
  // Without a pull request the report waits, like every write about one.
  if (item.code?.pullRequest) checkReported(manifest, report, item.code, item.code.pullRequest);
}

function checkReported(manifest: Manifest, report: LoteWrite, code: ItemCode, { headSha: head }: ItemPullRequest): void {
  const commit = report.attrs.commit!;
  if (head !== commit) throw new BatchError(tBoard('board.batch.notHead', { commit, head }));
  if (Object.values(forgeOf(manifest)!.target.places ?? {}).includes('review')) checkReviewed(manifest, code, commit, report.line);
}

function checkReviewed(manifest: Manifest, { reviews }: ItemCode, commit: string, line: number): void {
  const review = reviews.filter((r) => r.sha === commit).at(-1);
  if (!review) throw new BatchError(tBoard('board.batch.notReviewed', { commit, line }));
  if (isWayBack(manifest, review.station, review.route)) throw new BatchError(tBoard('board.batch.sentBack', { commit, route: review.route!, line }));
}

/** Whether a route goes back from the station; without its ways back in the manifest, any does. */
function isWayBack(manifest: Manifest, station: string, route: string | undefined): boolean {
  const loops = manifest.stations[station]?.loops;
  return route !== undefined && (loops === undefined || loops.some((l) => l.name === route));
}

/** The review sends the change back: its route is a way back from the station, not a way out of it. */
function isBack(manifest: Manifest, station: string, comment: Block[]): boolean {
  return isWayBack(manifest, station, routesOf(comment).last);
}

// ---- preparing ----

async function readLines(code: ItemCode, commit: string, diff: DiffReader | undefined): Promise<DiffLines> {
  try {
    if (!diff) throw new Error(tBoard('board.batch.noGit'));
    return parseDiff(await diff(code.baseCommit, commit));
  } catch (e) {
    throw new BatchError(tBoard('board.batch.noDiff', { commit, error: (e as Error).message }));
  }
}

/**
 * What all the forge's writes of a batch share; `undefined` in a plant without a forge, where nothing is
 * checked. `isSent` says which writes an earlier try already sent: they are not looked at again.
 */
export async function prepareForge(manifest: Manifest, input: { station: string; issue: string }, writes: LoteWrite[], item: Item, isSent: (index: number) => boolean, diff?: DiffReader): Promise<ForgeBatch | undefined> {
  const forge = forgeOf(manifest);
  if (!forge) return undefined;
  checkRoutes(manifest, input.station, writes);
  checkBrief(manifest, input, writes, item);
  checkReport(manifest, input.station, writes.filter((_w, i) => !isSent(i)), item);
  const batch: ForgeBatch = { forge, manifest, ...input, item };
  const review = writes.find((w, i) => !isSent(i) && w.findings?.some((f) => f.line !== undefined));
  // Without a pull request the review waits, and the station prepares it again.
  if (review && item.code?.pullRequest) {
    checkWrite(batch, review, item);
    batch.lines = await readLines(item.code, review.attrs.commit!, diff);
  }
  return batch;
}

// ---- checking ----

type Refusal = [Parameters<typeof tBoard>[0], Record<string, string | number>?];

function commitRefusal(code: ItemCode, write: LoteWrite): Refusal | undefined {
  const { commit } = write.attrs;
  const { pullRequest: pr } = code;
  if (commit === undefined) return undefined;
  if (pr?.headSha !== commit && !code.commits.some((c) => c.sha === commit)) return ['board.batch.unknownCommit', { commit }];
  if (remotePast(code, commit)) return ['board.batch.remotePast', { commit, head: code.remote!.sha }];
  if (write.op === 'open_pull_request') return pr?.state === 'open' ? ['board.batch.alreadyOpen', { number: pr.number }] : undefined;
  return pr ? pullRequestRefusal(pr, write) : undefined;
}

function pullRequestRefusal(pr: NonNullable<ItemCode['pullRequest']>, write: LoteWrite): Refusal | undefined {
  if (pr.state !== 'open') return ['board.batch.pullRequestEnded', { number: pr.number, state: pr.state }];
  const atHead = write.op === 'submit_review' || write.op === 'merge';
  return atHead && pr.headSha !== write.attrs.commit ? ['board.batch.notHead', { commit: write.attrs.commit!, head: pr.headSha }] : undefined;
}

function answerRefusal(code: ItemCode, write: LoteWrite): Refusal | undefined {
  const { to } = write.attrs;
  if (to === undefined || !code.pullRequest || code.threads.some((t) => t.comment === to)) return undefined;
  return ['board.batch.unknownComment', { to, number: code.pullRequest.number }];
}

/** The situations of contracts/board.md in which nothing of the batch is recorded. */
function checkWrite(batch: ForgeBatch, write: LoteWrite, item: Item): ItemCode {
  const { code } = item;
  if (item.id !== batch.item.id) throw new BatchError(tBoard('board.batch.otherItem', { op: write.op, issue: batch.issue, line: write.line }));
  if (!code) throw new BatchError(tBoard('board.batch.noBranch', { issue: batch.issue }));
  const [key, params] = commitRefusal(code, write) ?? answerRefusal(code, write) ?? [];
  if (key) throw new BatchError(tBoard(key, params));
  return code;
}

// ---- building ----

/** The language of what goes to the forge: the factory's, whoever is working. */
const localeOf = (manifest: Manifest): Locale => manifest.locale ?? LEGACY_LOCALE;

function callContext({ manifest, target }: { manifest: Manifest; target: Forge['target'] }, station: string, op: ForgeWrite, code: ItemCode): ForgeCallInput['ctx'] {
  const { pullRequest: pr } = code;
  return {
    repository: target.repository,
    base: target.base,
    branch: code.branch,
    station,
    draft: placeOf(manifest, station) === 'draft',
    // A new pull request starts from no body, even when the item had another one that ended.
    ...(pr && op !== 'open_pull_request' ? { pullRequest: { number: pr.number, body: pr.body } } : {}),
  };
}

function basedOn({ pullRequest: pr }: ItemCode): BasedOn | undefined {
  return pr && { number: pr.number, readAt: pr.readAt, headSha: pr.headSha, state: pr.state, body: bodyHash(pr.body) };
}

function stepCalls(forge: Forge, calls: ReviewCall[], placed: string[]): StepCall[] {
  return calls.map(({ step, finding, tool, args }) => {
    const id = finding === undefined ? undefined : placed[finding];
    return { key: stepDone(step, id), step, ...(id === undefined ? {} : { finding: id }), tool: forgeTool(forge.target, 'submit_review', step) ?? tool, args };
  });
}

/** The converted text, or the reason the target does not cover it. */
type Texts = { fields: Record<string, string> } | { notCovered: string };

function render(adapter: ForgeAdapter, texts: Record<string, Block[]>): Texts {
  const fields: Record<string, string> = {};
  for (const [name, blocks] of Object.entries(texts)) {
    const out = adapter.renderHtml(blocks);
    if ('notCovered' in out) return { notCovered: tBoard('board.render.notCovered', { target: adapter.displayName, missing: `${name}: ${out.notCovered}` }) };
    fields[name] = out.text;
  }
  return { fields };
}

/** The calls that publish a review, with the summary whose links `link` gives. */
function reviewCalls(manifest: Manifest, forge: Forge, write: { station: string; attrs: Record<string, string> }, code: ItemCode, source: ReviewSource, link: (id: string) => string | undefined): ReviewCall[] {
  const placed = source.findings.filter((f) => f.placed);
  const texts = render(forge.adapter, { comment: reviewSummary(source, localeOf(manifest), link), ...Object.fromEntries(placed.map((f) => [f.id, f.text])) });
  if ('notCovered' in texts) throw new UnsupportedWrite(texts.notCovered);
  const findings = placed.map(({ id, path, line, startLine, side }) => ({ path: path!, line: line!, ...(startLine === undefined ? {} : { startLine }), ...(side === undefined ? {} : { side }), text: texts.fields[id]! }));
  return forge.adapter.buildReview({ attrs: write.attrs, fields: { comment: texts.fields.comment! }, review: texts.fields.comment!, findings, ctx: callContext({ manifest, target: forge.target }, write.station, 'submit_review', code) });
}

/** The text of a finding is in the write's `html`, with the review's. */
function storedFinding(finding: ReviewFinding): WriteFinding {
  const { text, ...rest } = finding;
  void text;
  return rest;
}

function reviewEntry(batch: ForgeBatch, write: LoteWrite, code: ItemCode): ForgeEntry {
  const { forge, manifest, station, lines } = batch;
  const source = reviewOf(write, isBack(manifest, station, blocksOf(write, 'comment')), (f) => lines !== undefined && inDiff(lines, f));
  const placed = source.findings.filter((f) => f.placed);
  const stepped = forge.adapter.writeTools('submit_review').call === undefined;
  // By steps, the approved text has where each link goes; in one call, the comments have no address yet.
  const approved = render(forge.adapter, { comment: reviewSummary(source, localeOf(manifest), stepped ? findingLink : () => undefined), ...Object.fromEntries(placed.map((f) => [findingField(f.id), f.text])) });
  const kept = { html: findingsHtml(source.findings), findings: source.findings.map(storedFinding) };
  if ('notCovered' in approved) return { tw: { status: 'pending', reason: approved.notCovered, fields: {}, hashes: {} }, ...kept };
  const { fields } = approved;
  const base = { fields, hashes: Object.fromEntries(Object.entries(fields).map(([name, text]) => [name, textHash(text)])) };
  const based = basedOn(code);
  if (!based) return { tw: { status: 'to-push', reason: tBoard('board.batch.waitingPullRequest'), ...base }, ...kept };
  const calls = stepCalls(forge, reviewCalls(manifest, forge, { station, attrs: write.attrs }, code, source, () => undefined), placed.map((f) => f.id));
  const call = stepped ? { steps: calls } : { call: { tool: calls[0]!.tool, args: calls[0]!.args } };
  return { tw: { status: 'to-push', ...base, basedOn: based, ...call }, ...kept };
}

function callEntry(batch: ForgeBatch, write: LoteWrite & { op: ForgeWrite }, rendered: RenderedWrite, code: ItemCode): TargetWrite {
  const { forge, manifest, station } = batch;
  const op = write.op as Exclude<ForgeWrite, 'submit_review'>;
  const base = { fields: rendered.fields, hashes: rendered.hashes };
  const based = basedOn(code);
  if (!based && op !== 'open_pull_request') return { status: 'to-push', reason: tBoard('board.batch.waitingPullRequest'), ...base };
  const built = forge.adapter.buildCall(op, { attrs: write.attrs, fields: rendered.fields, ctx: callContext({ manifest, target: forge.target }, station, op, code) });
  const call = { tool: forgeTool(forge.target, op) ?? built.tool, args: built.args, ...(built.note === undefined ? {} : { note: built.note }) };
  return { status: 'to-push', ...base, ...(based ? { basedOn: based } : {}), call };
}

/** One write of the batch for the forge: its call, or the steps of a review, or why it waits. */
export function forgeWrite(batch: ForgeBatch, write: LoteWrite & { op: ForgeWrite }, rendered: RenderedWrite, item: Item): ForgeEntry {
  const code = checkWrite(batch, write, item);
  try {
    if (write.op === 'submit_review') return reviewEntry(batch, write, code);
    if (rendered.notCovered) return { tw: { status: 'pending', reason: rendered.notCovered, fields: rendered.fields, hashes: rendered.hashes } };
    return { tw: callEntry(batch, write, rendered, code) };
  } catch (e) {
    if (e instanceof BrokenBlock) throw new BatchError(tBoard('board.batch.brokenBlock', { station: e.message, number: code.pullRequest?.number ?? '' }));
    if (e instanceof UnsupportedWrite) return { tw: { status: 'pending', reason: e.message, fields: rendered.fields, hashes: rendered.hashes } };
    throw e;
  }
}

/** The last step of a review, with the links of the comments the forge has now. */
export function submitWithLinks(manifest: Manifest, forge: Forge, code: ItemCode, write: ItemWrite, tw: TargetWrite, urls: ReadonlyMap<string, string>): StepCall[] {
  const written = reviewOfWrite(write);
  const source = { ...written, changes: isBack(manifest, write.station, written.comment) };
  const submit = reviewCalls(manifest, forge, { station: write.station, attrs: write.attrs ?? {} }, code, source, (id) => urls.get(id)).at(-1)!;
  return tw.steps!.map((s) => (s.step === 'submit' ? { ...s, args: submit.args } : s));
}
