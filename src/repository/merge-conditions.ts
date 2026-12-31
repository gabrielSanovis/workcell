import type { ItemChecks, ItemCode, ItemPullRequest, ItemReview, ManifestForgeTarget, ReviewOrigin } from '../board/code.js';
import { MANIFEST_FILE } from '../board/config.js';
import { HASH } from '../board/diff.js';
import type { ItemWrite } from '../board/items.js';
import type { ManifestStation } from '../board/manifest.js';
import type { Params } from '../i18n/locale.js';
import { type RepoMessageKey, tRepo } from '../i18n/repository.js';
import { resolveAddress } from './address.js';
import { changedPaths, mergeBase } from './changes.js';
import { isForgeTarget } from './context.js';
import { RepoError } from './error.js';
import type { Git } from './git.js';
import { pathMatcher } from './guard-files.js';
import { fetchHeads, hasCommit } from './remote.js';

/**
 * When the factory may merge (spec 009, contracts/merge.md): the hook refuses the call unless every
 * condition holds, and `merge_check` shows the same ones before it. What is not known does not hold.
 */

/** `report` only in a plant with a report in the pull request, such as the one of `qa` (#92). */
export const MERGE_CONDITIONS = ['pullRequest', 'review', 'session', 'report', 'checks', 'impact', 'commits'] as const;

export interface MergeCondition {
  condition: (typeof MERGE_CONDITIONS)[number];
  holds: boolean;
  /** What was found, for the person and the agent to read. */
  found: string;
}

const LEVELS = ['low', 'medium', 'high'] as const;
type Level = (typeof LEVELS)[number];
export type PathsByLevel = Record<Level, string[]>;

export interface MergeReport {
  commit: string;
  /** The commit the base has on the remote now; null when it is not known. */
  baseCommit: string | null;
  /** Every condition holds. A person still confirms the merge. */
  ready: boolean;
  conditions: MergeCondition[];
  /** Null when git could not tell the change. */
  paths: PathsByLevel | null;
}

export interface MergeInput {
  git: Git;
  target: ManifestForgeTarget;
  stations: Record<string, Pick<ManifestStation, 'loops' | 'produces'>>;
  /** The project's folder in the repository, ending in `/`, or ''. */
  prefix: string;
  isGuardFile: (path: string) => boolean;
  branch: string;
  code: ItemCode | undefined;
  commit: string;
  /** When the batch of this merge was recorded: the reads have to come after it. Absent before there is one. */
  recordedAt?: string | undefined;
}

type Answer = Omit<MergeCondition, 'condition'>;
const yes = (key: RepoMessageKey, params: Params = {}): Answer => ({ holds: true, found: tRepo(key, params) });
const no = (key: RepoMessageKey, params: Params = {}): Answer => ({ holds: false, found: tRepo(key, params) });
const short = (sha: string): string => sha.slice(0, 12) || '-';

/** When the merge of this commit that waits on the board was recorded, the last one if there are more. */
export function mergeRecordedAt(writes: ItemWrite[], commit: string): string | undefined {
  const isWaiting = ({ op, attrs, targets }: ItemWrite): boolean => op === 'merge' && attrs?.commit === commit && Object.values(targets).some((tw) => tw.status === 'to-push' || tw.status === 'pending');
  return writes.filter(isWaiting).map((write) => write.at).sort().at(-1);
}

// ---- what the board has ----

/** The last review of the commit: a second one may take back what the first one said. */
const reviewOf = (code: ItemCode | undefined, commit: string): ItemReview | undefined => code?.reviews.filter((review) => review.sha === commit).at(-1);

function mismatch(pr: ItemPullRequest, base: string, commit: string): Answer | undefined {
  const { number } = pr;
  if (pr.state === 'merged') return pr.base === base ? no('merge.pullRequest.merged', { number, base }) : no('merge.pullRequest.mergedElsewhere', { number, base: pr.base ?? '-', expected: base });
  if (pr.state === 'closed') return no('merge.pullRequest.closed', { number });
  if (pr.draft) return no('merge.pullRequest.draft', { number });
  if (pr.base !== base) return no('merge.pullRequest.base', { number, base: pr.base ?? '-', expected: base });
  return pr.headSha === commit ? undefined : no('merge.pullRequest.head', { number, head: short(pr.headSha) });
}

function pullRequestAnswer({ code, target, commit, recordedAt }: MergeInput): Answer {
  const pr = code?.pullRequest;
  if (!pr) return no('merge.pullRequest.none');
  const review = reviewOf(code, commit);
  const wrong = mismatch(pr, target.base, commit);
  if (wrong) return wrong;
  if (review && pr.readAt <= review.at) return no('merge.pullRequest.old', { number: pr.number });
  // The base may change with no new commit, and the person has to see the one of now.
  if (recordedAt !== undefined && pr.readAt <= recordedAt) return no('merge.pullRequest.beforeBatch', { number: pr.number });
  return yes('merge.pullRequest.ok', { number: pr.number, base: target.base });
}

/** The way back a review or a report ends with. Without the ways back of its station, any route counts as one. */
function wayBack({ stations }: MergeInput, { route, station }: { route?: string; station: string }): string | undefined {
  const loops = stations[station]?.loops;
  return loops === undefined || loops.some((loop) => loop.name === route) ? route : undefined;
}

function reviewAnswer(input: MergeInput): Answer {
  const review = reviewOf(input.code, input.commit);
  if (!review) return no('merge.review.none');
  const { station } = review;
  const route = wayBack(input, review);
  if (route !== undefined) return no('merge.review.back', { route });
  // A report may have left the way back out: what it found still counts.
  const serious = review.findings.filter(({ severity }) => severity !== 'low').map(({ id, severity }) => `${id} (${severity})`);
  return serious.length > 0 ? no('merge.review.findings', { findings: serious.join(', ') }) : yes('merge.review.ok', { station, at: review.at });
}

/** The stations whose product is a report in the pull request. */
const reporters = ({ stations, target }: MergeInput): string[] => Object.keys(stations).filter((id) => target.places?.[stations[id]!.produces] === 'comment');

/** Every report the plant has in the pull request is about this commit, came after its review and sends nothing back. */
function reportAnswer(input: MergeInput): Answer {
  const { code, commit } = input;
  const review = reviewOf(code, commit);
  const names = reporters(input);
  for (const station of names) {
    const report = code?.reports?.filter((one) => one.station === station && one.sha === commit).at(-1);
    if (!report) return no('merge.report.none', { station });
    const route = wayBack(input, report);
    if (route !== undefined) return no('merge.report.back', { station, route });
    if (review && report.at <= review.at) return no('merge.report.old', { station });
  }
  return yes('merge.report.ok', { stations: names.join(', ') });
}

/** Whether a part of the checks was read before the batch of the merge: the state is of all of them. */
function isBeforeBatch({ code, recordedAt }: MergeInput, { readAt }: ItemChecks): boolean {
  const reads = [readAt, ...Object.values(code?.checksRead ?? {}).map(({ at }) => at)];
  return recordedAt !== undefined && reads.some((at) => at <= recordedAt);
}

function checksAnswer(input: MergeInput): Answer {
  const { code, commit } = input;
  const checks = code?.checks;
  if (!checks || (checks.sha !== undefined && checks.sha !== commit)) return no('merge.checks.none');
  if (isBeforeBatch(input, checks)) return no('merge.checks.beforeBatch');
  if (checks.state === 'failing') return no('merge.checks.failing', { names: checks.failing.join(', ') });
  // Pending is also what the board has when a part of the checks could not be read.
  return checks.state === 'passing' && checks.sha === commit ? yes('merge.checks.ok') : no('merge.checks.pending');
}

const UNCOUNTED: Record<Exclude<ReviewOrigin, 'station'>, RepoMessageKey> = {
  fork: 'merge.session.fork',
  subagent: 'merge.session.subagent',
  'other-batch': 'merge.session.otherBatch',
};

/** The session of the review, when it counts as one that is not the author's. */
function reviewSession(review: ItemReview): Answer | undefined {
  if (review.origin === undefined || review.session === '') return no('merge.session.unknownReview');
  return review.origin === 'station' ? undefined : no(UNCOUNTED[review.origin]);
}

function sessionAnswer({ code, commit }: MergeInput, change: Change | undefined): Answer {
  const review = reviewOf(code, commit);
  if (!code || !review) return no('merge.review.none');
  const refused = reviewSession(review);
  if (refused) return refused;
  if (!change) return no('merge.unknownChange');
  const sessions = new Map(code.commits.map((c) => [c.sha, c.session]));
  const unknown = change.commits.filter((sha) => !sessions.get(sha));
  if (unknown.length > 0) return no('merge.session.unknownCommits', { commits: unknown.map(short).join(', ') });
  const authors = [...change.commits.map((sha) => sessions.get(sha)!), ...code.deliveries.map((d) => d.session)];
  if (authors.includes('')) return no('merge.session.unknownDelivery');
  return authors.includes(review.session) ? no('merge.session.same') : yes('merge.session.ok');
}

// ---- what git has ----

interface Change {
  base: string;
  /** What the pull request adds to the base. */
  commits: string[];
  paths: string[];
}

interface ReadChange {
  /** The base on the remote, even when the change is not known. */
  base?: string;
  change?: Change;
  answer: Answer;
}

/** The base is a hash asked of the remote now: a local ref on the commit of the pull request would give an empty diff. */
async function readChange({ git, target, branch, commit }: MergeInput): Promise<ReadChange> {
  let base: string | undefined;
  try {
    ({ base } = await fetchHeads(git, await resolveAddress(git, target, 'fetch'), target.base, branch));
    if (!HASH.test(commit) || !(await hasCommit(git, commit))) return { base, answer: no('merge.commits.missing', { commit }) };
    const paths = await changedPaths(git, await mergeBase(git, base, commit), commit);
    if (paths.length === 0) return { base, answer: no('merge.commits.empty', { base: short(base) }) };
    const commits = (await git.run(['rev-list', `${base}..${commit}`])).split(/\r?\n/).filter((line) => line !== '');
    return { base, change: { base, commits, paths }, answer: yes('merge.commits.ok', { commits: commits.length, files: paths.length, base: short(base) }) };
  } catch (e) {
    if (!(e instanceof RepoError)) throw e;
    return { ...(base === undefined ? {} : { base }), answer: no('merge.commits.unknown', { why: e.message }) };
  }
}

type Rules = Pick<ManifestForgeTarget, 'impact' | 'pipelines' | 'ci'>;

const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string');

/** The rules a manifest has; `undefined` when a part of them has another shape, and then nobody can tell. */
function rulesOf(text: string): Rules | undefined {
  try {
    const manifest = JSON.parse(text) as { targets?: Record<string, unknown> };
    const target = Object.values(manifest.targets ?? {}).find(isForgeTarget);
    const lists = target && [target.pipelines, target.ci, ...LEVELS.map((level) => target.impact?.[level] ?? [])];
    return lists?.every(isTexts) ? target : undefined;
  } catch {
    return undefined;
  }
}

/** The levels as the base has them: this pull request cannot lower the ones of the files it changes. */
async function rulesAt({ git, prefix }: MergeInput, base: string): Promise<Rules | undefined> {
  const { code, stdout } = await git.try(['cat-file', 'blob', `${base}:${prefix}${MANIFEST_FILE}`]);
  return code === 0 ? rulesOf(stdout) : undefined;
}

/** The level of each path: the highest it has, and high when no pattern matches it or when it holds a guard. */
function byLevel(paths: string[], rules: Rules | undefined, { target, isGuardFile }: MergeInput): PathsByLevel {
  const always = pathMatcher([...target.pipelines, ...target.ci, ...(rules?.pipelines ?? []), ...(rules?.ci ?? [])]);
  const [low, medium, high] = LEVELS.map((level) => pathMatcher(rules?.impact?.[level] ?? []));
  const levelOf = (path: string): Level => {
    if (isGuardFile(path) || always(path) || high!(path)) return 'high';
    if (medium!(path)) return 'medium';
    return low!(path) ? 'low' : 'high';
  };
  const found: PathsByLevel = { low: [], medium: [], high: [] };
  for (const path of paths) found[levelOf(path)].push(path);
  return found;
}

const SHOWN = 10;

function listed(paths: string[]): string {
  const shown = paths.slice(0, SHOWN).join(', ');
  return paths.length > SHOWN ? tRepo('merge.impact.more', { shown, count: paths.length - SHOWN }) : shown;
}

function impactAnswer(paths: PathsByLevel | undefined, rules: Rules | undefined): Answer {
  if (!paths) return no('merge.unknownChange');
  if (paths.high.length + paths.medium.length === 0) return yes('merge.impact.ok', { count: paths.low.length });
  if (!rules?.impact) return no('merge.impact.noLevels');
  const parts = (['high', 'medium'] as const).filter((level) => paths[level].length > 0).map((level) => `${level}: ${listed(paths[level])}`);
  return no('merge.impact.above', { paths: parts.join('; ') });
}

// ---- all of them ----

export async function mergeReport(input: MergeInput): Promise<MergeReport> {
  const { base, change, answer: commits } = await readChange(input);
  const rules = change && (await rulesAt(input, change.base));
  const paths = change && byLevel(change.paths, rules, input);
  const answers: Record<MergeCondition['condition'], Answer> = {
    pullRequest: pullRequestAnswer(input),
    review: reviewAnswer(input),
    session: sessionAnswer(input, change),
    report: reportAnswer(input),
    checks: checksAnswer(input),
    impact: impactAnswer(paths, rules),
    commits,
  };
  const conditions = MERGE_CONDITIONS.filter((condition) => condition !== 'report' || reporters(input).length > 0).map((condition) => ({ condition, ...answers[condition] }));
  return { commit: input.commit, baseCommit: base ?? null, ready: conditions.every(({ holds }) => holds), conditions, paths: paths ?? null };
}

const NAMES: Record<MergeCondition['condition'], RepoMessageKey> = {
  pullRequest: 'merge.name.pullRequest',
  review: 'merge.name.review',
  session: 'merge.name.session',
  report: 'merge.name.report',
  checks: 'merge.name.checks',
  impact: 'merge.name.impact',
  commits: 'merge.name.commits',
};

/** A line for each condition, for a refusal or for the question to the person. */
export const conditionLines = (conditions: MergeCondition[]): string => conditions.map(({ condition, found }) => `- ${tRepo(NAMES[condition])}: ${found}`).join('\n');
