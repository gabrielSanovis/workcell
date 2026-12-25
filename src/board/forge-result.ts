import { tBoard } from '../i18n/board.js';
import { type ReadRole, type RoleSpec } from '../tracker/declarative/forge-spec.js';
import { type PullRequestRead, readChecks, readPullRequest, readReviews, readThreads, roleOfCall } from '../tracker/declarative/forge-reads.js';
import { ENGINE_OPERATIONS } from '../tracker/declarative/spec.js';
import { mcpToolName } from '../tracker/adapter.js';
import { isRecord } from '../tracker/read.js';
import type { ByStation, ItemCode, ItemPullRequest, ItemReview, StepCall } from './code.js';
import { addCommit, applyChecks, applyPullRequest, applyReviews, applyThreads, openedPullRequest, setRemote, startCode } from './code-state.js';
import { compareArg, type Match, stampTest } from './compare.js';
import type { ContainsCommit } from './diff.js';
import { bodyHash, branchName, type Forge, forgeOf, mapOpen, openCommits, placeOf, withOrder } from './forge.js';
import { submitWithLinks } from './forge-batch.js';
import { type Item, type ItemWrite, moveTarget, sourceItemId, type TargetWrite } from './items.js';
import { type Manifest, trackerTargets } from './manifest.js';
import { type HookPayload, responseText, type ResultOutcome, unwrapResult } from './result.js';
import { release, withHolds } from './holds.js';
import { openReviewOf, placedComments, reviewTurn } from './review-turn.js';
import { routesOf, reviewOfWrite } from './review-text.js';
import type { BoardStore } from './store.js';

/**
 * What the answers of the engine's git server and of the forge change on the board (spec 009,
 * contracts/board.md#the-item). Everything that came from the forge is kept as data.
 */

interface Call {
  store: BoardStore;
  manifest: Manifest;
  forge: Forge;
  tool: string;
  input: Record<string, unknown>;
  failed: boolean;
  payload: HookPayload;
  at: string;
  contains: ContainsCommit | undefined;
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const answerText = ({ payload }: Call): string => unwrapResult(responseText(payload.tool_response));

const ignored = (why: string): ResultOutcome => ({ action: 'ignored', why });

/** Changes the item under its lock and looks again at which of its writes may go out. */
function change({ store, forge, contains }: Call, id: string, next: (item: Item) => Item): Promise<Item> {
  return store.updateItem<Item>(id, async (current) => {
    const base = current ?? { id, keys: {}, writes: [] };
    const changed = next(base);
    if (changed === base) return base;
    const code = changed.code && (await withOrder(changed.code, openCommits(changed, forge.name), contains));
    return withHolds(code ? { ...changed, code } : changed, forge.name);
  });
}

const withCode = (item: Item, next: (code: ItemCode) => ItemCode): Item => (item.code ? { ...item, code: next(item.code) } : item);

// ---- git ----

const HASH = /^[0-9a-f]{40,64}$/;
const isHash = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** The item of a tracker's key; the branch may start before the board read the issue. */
async function itemOfKey({ store, manifest }: Call, key: string): Promise<string> {
  const trackers = Object.entries(trackerTargets(manifest));
  const known = await store.readKeys();
  const found = trackers.map(([name]) => known[`${name}:${key}`]).find((id) => id !== undefined);
  if (found !== undefined) return found;
  const [source] = trackers.find(([, t]) => t.source) ?? trackers[0]!;
  const id = sourceItemId(source, key);
  await store.updateItem<Item>(id, (item) => item ?? { id, keys: { [source]: key }, writes: [] });
  await store.addKeys({ [`${source}:${key}`]: id });
  return id;
}

/** `start_branch` and `branch_status` say where the branch and the base are. */
function onBranch({ forge, at }: Call, answer: Record<string, unknown>): ((item: Item) => Item) | undefined {
  const { branch, base, baseCommit, remote } = answer;
  if (!isText(branch) || !isText(base) || !isHash(baseCommit)) return undefined;
  return (item) => {
    const code = startCode(item.code, forge.name, { branch, base, baseCommit });
    return { ...item, code: isHash(remote) ? setRemote(code, remote, at) : code };
  };
}

function onCommit(call: Call, answer: Record<string, unknown>): ((item: Item) => Item) | undefined {
  const { commit, subject } = answer;
  if (!isHash(commit)) return undefined;
  const by: ByStation = { sha: commit, at: call.at, station: String(call.input.station ?? ''), session: call.payload.session_id ?? '' };
  return (item) => withCode(item, (code) => addCommit(code, by, isText(subject) ? subject : ''));
}

function onPush({ forge, at }: Call, answer: Record<string, unknown>): ((item: Item) => Item) | undefined {
  const { commit } = answer;
  if (!isHash(commit)) return undefined;
  return (item) => {
    const pushed = withCode(item, (code) => setRemote(code, commit, at));
    return mapOpen(pushed, forge.name, (tw) => (tw.hold === 'push-failed' ? release(tw) : tw));
  };
}

/** The writes that wait for this commit say why it is not on the remote. */
function onPushFailed({ forge, input }: Call, reason: string): (item: Item) => Item {
  return (item) => mapOpen(item, forge.name, (tw, write) => (write.attrs?.commit === input.commit && !tw.hold && (tw.call ?? tw.steps) ? { ...moveTarget(tw, 'pending', { reason }), hold: 'push-failed' } : tw));
}

const errorOf = ({ payload }: Call): string => String(payload.error ?? tBoard('board.result.toolFailed'));

type GitTool = 'start_branch' | 'branch_status' | 'commit' | 'push_branch';
const ON_GIT: Record<GitTool, typeof onBranch> = { start_branch: onBranch, branch_status: onBranch, commit: onCommit, push_branch: onPush };

function gitTool({ forge: { target }, tool }: Call): GitTool | undefined {
  const names = [...ENGINE_OPERATIONS, 'branch_status'] as const;
  return names.find((name) => (target.ops[name] ?? mcpToolName(target.gitServer, name)) === tool);
}

async function recordGit(call: Call, name: GitTool): Promise<ResultOutcome> {
  const key = call.input.issue;
  if (!isText(key)) return ignored(tBoard('board.result.noIssue'));
  if (call.failed) {
    if (name !== 'push_branch') return ignored(errorOf(call));
    const reason = errorOf(call);
    const item = await change(call, await itemOfKey(call, key), onPushFailed(call, reason));
    return { action: 'pending', item: item.id, target: call.forge.name, reason };
  }
  const answer = parse(answerText(call));
  const next = isRecord(answer) ? ON_GIT[name](call, answer) : undefined;
  if (!next) return ignored(tBoard('board.result.badAnswer', { tool: call.tool }));
  return { action: 'read', item: (await change(call, await itemOfKey(call, key), next)).id };
}

// ---- reads ----

const checkRoles = ({ adapter }: Forge): ('checks' | 'statuses')[] => (['checks', 'statuses'] as const).filter((role) => adapter.spec.reads.roles[role]);

/** The arguments that carry the number of the pull request, by the adapter's own rules. */
function numberArgs({ target }: Forge): string[] {
  return [...new Set(Object.values(target.writeTools).flatMap((w) => Object.entries(w.args).flatMap(([name, rule]) => (rule === 'pullNumber' ? [name] : []))))];
}

/**
 * The read was asked as the adapter says, and of the first page: when it does not have the whole list, there
 * is no better one to ask for.
 */
function askedWhole(forge: Forge, role: RoleSpec, input: Record<string, unknown>): boolean {
  const wanted = role.with ?? {};
  const known = new Set([...Object.keys(wanted), 'owner', 'repo', 'repository', ...(role.only ? [role.only.arg] : []), ...numberArgs(forge)]);
  return Object.entries(wanted).every(([name, value]) => String(input[name]) === String(value)) && Object.keys(input).every((name) => known.has(name) || Number(input[name]) === 1);
}

function readsPullRequest(forge: Forge, input: Record<string, unknown>, number: number | undefined): boolean {
  return number !== undefined && numberArgs(forge).some((name) => String(input[name]) === String(number));
}

/** The item of a branch: the one that has it, or the one whose key gives it, when another computer started it. */
function itemOfBranch({ manifest, forge }: Call, items: Item[], branch: string): Item | undefined {
  const trackers = Object.keys(trackerTargets(manifest));
  return items.find((i) => i.code?.branch === branch) ?? items.find((i) => !i.code && trackers.some((name) => i.keys[name] !== undefined && branchName(forge.target.branch, i.keys[name]) === branch));
}

async function recordPullRequest(call: Call, read: PullRequestRead): Promise<ResultOutcome> {
  const { store, forge, at } = call;
  const item = itemOfBranch(call, await store.listItems<Item>(), read.headBranch);
  if (!item) return ignored(tBoard('board.result.noItemOfBranch', { branch: read.headBranch }));
  const saved = await change(call, item.id, (current) => {
    const code = applyPullRequest(current.code ?? startCode(undefined, forge.name, { branch: read.headBranch, base: read.base, baseCommit: '' }), read, checkRoles(forge), at);
    return { ...current, code, keys: { ...current.keys, [forge.name]: keyOf(forge, code.pullRequest!) } };
  });
  await store.addKeys({ [`${forge.name}:${saved.keys[forge.name]!}`]: saved.id });
  return { action: 'read', item: saved.id };
}

const keyOf = ({ target }: Forge, { number }: Pick<ItemPullRequest, 'number'>): string => `${target.repository}#${number}`;

/** The last step of each review that has all its comments there, now with their addresses. */
function linkReviews({ manifest, forge }: Call, item: Item): Item {
  const { code } = item;
  if (!code) return item;
  return mapOpen(item, forge.name, (tw, write) => {
    const open = openReviewOf(code, tw);
    if (!open || !tw.steps || reviewTurn(code, write, { ...tw, hold: undefined }).left.length !== 1) return tw;
    const { found } = placedComments(code, open, write);
    return { ...tw, steps: submitWithLinks(manifest, forge, code, write, tw, new Map([...found].map(([id, t]) => [id, t.url]))) };
  });
}

/** What a list of the pull request changes; `undefined` when the answer is not one. */
function onList(call: Call, role: Exclude<ReadRole, 'pullRequest'>, answer: unknown): ((item: Item) => Item) | undefined {
  const { forge, input, at } = call;
  const { spec } = forge.adapter;
  const usable = askedWhole(forge, spec.reads.roles[role]!, input);
  if (role === 'reviews') {
    const read = readReviews(spec, input, answer);
    return read && ((item) => withCode(item, (code) => applyReviews(code, read, usable || read.complete, at)));
  }
  if (role === 'threads') {
    const read = readThreads(spec, input, answer);
    return read && ((item) => linkReviews(call, withCode(item, (code) => applyThreads(code, read, usable || read.complete, at))));
  }
  const read = readChecks(spec, role, input, answer);
  return read && ((item) => withCode(item, (code) => applyChecks(code, role, read, checkRoles(forge), at)));
}

async function recordRead(call: Call, role: ReadRole): Promise<ResultOutcome> {
  if (call.failed) return ignored(errorOf(call));
  const { store, forge, input } = call;
  const answer = parse(answerText(call));
  if (role === 'pullRequest') {
    const read = readPullRequest(forge.adapter.spec, input, answer, forge.target.repository);
    return read ? recordPullRequest(call, read) : ignored(tBoard('board.result.badAnswer', { tool: call.tool }));
  }
  const next = onList(call, role, answer);
  if (!next) return ignored(tBoard('board.result.badAnswer', { tool: call.tool }));
  const item = (await store.listItems<Item>()).find((i) => readsPullRequest(forge, input, i.code?.pullRequest?.number));
  if (!item) return ignored(tBoard('board.result.noPullRequest'));
  return { action: 'read', item: (await change(call, item.id, next)).id };
}

// ---- writes ----

interface Found {
  index: number;
  /** The step of a review the call is. */
  step?: StepCall;
}

/** The open write this call is, by its arguments; of a review by steps, the first step not done that is equal. */
function findWrite({ forge, tool, input }: Call, item: Item): Found | undefined {
  const isStamp = stampTest(forge.target.stampFormat);
  for (const [index, write] of item.writes.entries()) {
    const tw = write.targets[forge.name];
    if (!tw || (tw.status !== 'to-push' && tw.status !== 'pending')) continue;
    const match: Match = { keyOf: () => undefined, isStamp, station: write.station };
    const equal = (call: { tool: string; args: Record<string, unknown> }): boolean => call.tool === tool && (compareArg(call.args, input, match) ?? 0) > 0;
    if (tw.call && equal(tw.call)) return { index };
    const step = tw.steps && reviewTurn(item.code, write, tw).left.find(equal);
    if (step) return { index, step };
  }
  return undefined;
}

const byStation = (call: Call, write: ItemWrite): ByStation => ({ sha: write.attrs?.commit ?? '', at: call.at, station: write.station, session: call.payload.session_id ?? '' });

/** The value sent in the argument whose rule is this one. */
function sent({ forge, tool, input }: Call, rule: string): string {
  const arg = Object.entries(forge.target.writeTools[tool]?.args ?? {}).find(([, r]) => r === rule)?.[0];
  return arg === undefined ? '' : String(input[arg] ?? '');
}

const NUMBER = /#(\d+)$/;

/** The number and the address in the answer of who created it. */
function createdPullRequest(call: Call): Pick<ItemPullRequest, 'number' | 'url'> | undefined {
  const text = answerText(call);
  const number = Number(NUMBER.exec(call.forge.adapter.createdKey(text, call.forge.target.repository) ?? '')?.[1]);
  if (!Number.isSafeInteger(number) || number <= 0) return undefined;
  const addresses = [...text.matchAll(/https?:\/\/[^\s"'<>\\]+/g)].map((m) => m[0]);
  return { number, url: addresses.find((u) => u.endsWith(`/${number}`)) ?? '' };
}

/** The pull request just created, with what was sent: the next read brings what the forge has. */
function opened(call: Call, write: ItemWrite, code: ItemCode): ItemPullRequest | undefined {
  const created = createdPullRequest(call);
  return created && {
    ...created,
    state: 'open',
    draft: placeOf(call.manifest, write.station) === 'draft',
    headSha: code.remote?.sha ?? write.attrs?.commit ?? '',
    title: String(write.targets[call.forge.name]!.fields.summary ?? ''),
    body: sent(call, 'block'),
    readAt: call.at,
  };
}

/** The body the factory itself changed is not a change of someone else for the other writes. */
function rebase(item: Item, name: string, before: string, after: string): Item {
  const [from, to] = [bodyHash(before), bodyHash(after)];
  return mapOpen(item, name, (tw, write) => (write.op !== 'update_pull_request' && tw.basedOn?.body === from ? { ...tw, basedOn: { ...tw.basedOn, body: to } } : tw));
}

function published(call: Call, write: ItemWrite, tw: TargetWrite, code: ItemCode): ItemReview {
  const open = openReviewOf(code, tw);
  const comments = open && placedComments(code, open, write).found;
  const { last } = routesOf(reviewOfWrite(write).comment);
  return {
    ...byStation(call, write),
    ...(open?.id === undefined ? {} : { id: open.id }),
    ...(last === undefined ? {} : { route: last }),
    findings: (write.findings ?? []).map(({ id, severity, path, line }) => {
      const comment = comments?.get(id);
      return { id, severity, ...(path === undefined ? {} : { path }), ...(line === undefined ? {} : { line }), ...(comment ? { comment: comment.comment, url: comment.url } : {}) };
    }),
  };
}

/** What a review that was published leaves on the board. */
function reviewed(call: Call, write: ItemWrite, tw: TargetWrite, code: ItemCode): ItemCode {
  const next: ItemCode = { ...code, reviews: [...code.reviews, published(call, write, tw, code)] };
  delete next.openReview;
  // The pending review the board read was this one.
  if (next.reviewsRead) next.reviewsRead = { at: next.reviewsRead.at, complete: next.reviewsRead.complete, usable: next.reviewsRead.usable };
  return next;
}

/** What a write that went through changes in the item, besides its own status. */
function done(call: Call, item: Item, write: ItemWrite, tw: TargetWrite): Item {
  const { code } = item;
  if (!code) return item;
  const { name } = call.forge;
  const delivered = (next: ItemCode): ItemCode => ({ ...next, deliveries: [...next.deliveries, byStation(call, write)] });
  switch (write.op) {
    case 'open_pull_request': {
      const pullRequest = opened(call, write, code);
      if (!pullRequest) return { ...item, code: delivered(code) };
      return { ...item, code: delivered(openedPullRequest(code, pullRequest)), keys: { ...item.keys, [name]: keyOf(call.forge, pullRequest) } };
    }
    case 'update_pull_request': {
      const before = code.pullRequest;
      const body = sent(call, 'block');
      if (!before) return { ...item, code: delivered(code) };
      return rebase({ ...item, code: delivered({ ...code, pullRequest: { ...before, body } }) }, name, before.body, body);
    }
    case 'submit_review':
      return { ...item, code: reviewed(call, write, tw, code) };
    case 'reply_review_comment':
      return { ...item, code: { ...code, repliedAt: call.at } };
    case 'merge':
      return code.pullRequest ? { ...item, code: { ...code, pullRequest: { ...code.pullRequest, state: 'merged' } } } : item;
    default:
      return item;
  }
}

const MOVES: Record<string, readonly string[]> = { open_pull_request: ['draft', 'ready'], update_pull_request: ['draft', 'ready'], submit_review: ['review'] };

/** The column changes when the product is in the forge, and only for a product that lives there (R17). */
function moveState({ manifest }: Call, item: Item, write: ItemWrite): Item {
  const place = placeOf(manifest, write.station);
  return place !== undefined && MOVES[write.op]?.includes(place) ? { ...item, state: manifest.stations[write.station]!.produces } : item;
}

const setWrite = (item: Item, index: number, name: string, tw: TargetWrite): Item => ({ ...item, writes: item.writes.map((w, i) => (i === index ? { ...w, targets: { ...w.targets, [name]: tw } } : w)) });

function pushed(call: Call, item: Item, index: number): Item {
  const { name } = call.forge;
  const write = item.writes[index]!;
  const tw = write.targets[name]!;
  const next = moveState(call, done(call, item, write, tw), write);
  const key = next.keys[name];
  const sentTw = moveTarget(tw, 'pushed', { sentAt: call.at, ...(key === undefined ? {} : { key }) });
  return setWrite(next, index, name, sentTw.approval ? { ...sentTw, approval: { ...sentTw.approval, used: true } } : sentTw);
}

/** A step that is not the last one: the review stays open on the board, and the write goes on. */
function stepped(call: Call, item: Item, index: number, step: StepCall): Item {
  const { name } = call.forge;
  const write = item.writes[index]!;
  const tw = { ...write.targets[name]!, status: 'to-push' as const };
  delete tw.reason;
  delete tw.retryAt;
  const code = item.code!;
  const before = code.threadsRead?.complete ? { before: code.threads.map((t) => t.comment) } : {};
  const open = step.step === 'open' ? { write: tw.id!, sha: write.attrs?.commit ?? '', openedAt: call.at, done: [], ...before } : code.openReview!;
  return { ...setWrite(item, index, name, tw), code: { ...code, openReview: { ...open, done: [...open.done, step.key], at: call.at } } };
}

/** The review a step of this write adds to is open on the board. */
const isOpen = (call: Call, item: Item, index: number): boolean => item.code !== undefined && openReviewOf(item.code, item.writes[index]!.targets[call.forge.name]!) !== undefined;

function failed(call: Call, item: Item, index: number, reason: string, step: StepCall | undefined): Item {
  const { name } = call.forge;
  const write = item.writes[index]!;
  const tw = moveTarget(write.targets[name]!, 'pending', { reason });
  // Without an open review, the next step is the first one, which needs to know what is there now.
  if (step && !isOpen(call, item, index)) return setWrite(item, index, name, { ...tw, retryAt: call.at });
  const next = setWrite(item, index, name, tw);
  // The call may have gone through all the same: what depends on it waits for reads made after this.
  if (write.op === 'reply_review_comment') return withCode(next, (code) => ({ ...code, repliedAt: call.at }));
  return step ? withCode(next, (code) => ({ ...code, openReview: { ...code.openReview!, at: call.at } })) : next;
}

async function recordWrite(call: Call): Promise<ResultOutcome> {
  const { store, forge } = call;
  const items = (await store.listItems<Item>()).filter((i) => i.code).sort((a, b) => (a.id < b.id ? -1 : 1));
  const item = items.find((i) => findWrite(call, i));
  if (!item) return ignored(tBoard('board.result.noMatch', { tool: call.tool }));
  let reason = call.failed ? errorOf(call) : undefined;
  const saved = await change(call, item.id, (current) => {
    const found = findWrite(call, current);
    if (!found) return current;
    const { index, step } = found;
    // The result of `open` was not recorded. The comment went to a pending review that may be the person's.
    if (step?.step === 'comment' && !isOpen(call, current, index)) reason ??= tBoard('board.result.notOpened');
    if (reason !== undefined) return failed(call, current, index, reason, step);
    return step && step.step !== 'submit' ? stepped(call, current, index, step) : pushed(call, current, index);
  });
  const key = saved.keys[forge.name];
  if (key !== undefined && key !== item.keys[forge.name]) await store.addKeys({ [`${forge.name}:${key}`]: saved.id });
  return reason !== undefined ? { action: 'pending', item: saved.id, target: forge.name, reason } : { action: 'pushed', item: saved.id, target: forge.name, ...(key === undefined ? {} : { key }) };
}

/** The result of a tool of the git server or of the forge; `undefined` when the tool is of neither. */
export async function recordForgeResult(store: BoardStore, manifest: Manifest, payload: HookPayload, at: string, contains?: ContainsCommit): Promise<ResultOutcome | undefined> {
  const forge = forgeOf(manifest);
  if (!forge) return undefined;
  const { target, adapter } = forge;
  const tool = String(payload.tool_name ?? '');
  const call: Call = { store, manifest, forge, tool, input: isRecord(payload.tool_input) ? payload.tool_input : {}, failed: payload.hook_event_name === 'PostToolUseFailure', payload, at, contains };
  const git = gitTool(call);
  if (git) return recordGit(call, git);
  if (target.writeTools[tool]) return recordWrite(call);
  const prefix = `mcp__${target.mcpServer}__`;
  const role = tool.startsWith(prefix) ? roleOfCall(adapter.spec, tool.slice(prefix.length), call.input, target.repository) : undefined;
  return role && recordRead(call, role);
}

