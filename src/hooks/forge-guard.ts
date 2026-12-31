import type { ItemCode, ManifestForgeTarget, StepCall } from '../board/code.js';
import { isDescribed } from '../board/delivery.js';
import type { Item, ItemWrite, TargetWrite } from '../board/items.js';
import { openReviewOf, writeTurn } from '../board/review-turn.js';
import { normalizeText } from '../lote/normalize.js';
import { mcpToolName } from '../tracker/adapter.js';
import type { ForgeArgContext } from './arg-rules.js';
import { isRecord, type Loose, s } from './common.js';

/**
 * What the hook looks at in a call to the forge, or to the engine's git server (spec 009,
 * contracts/guards.md): the item of the station, and the write of the board the call has to be. No
 * question and no output here: `pre-tool-use.ts` decides.
 */

const PUSH = 'push_branch';

/** The forge of the plant, by its name in the manifest; `null` in a plant without one. */
export function forgeOf(manifest: Loose): { name: string; target: ManifestForgeTarget } | null {
  for (const [name, target] of Object.entries<Loose>(manifest?.targets ?? {})) if (target?.kind === 'forge') return { name, target };
  return null;
}

/** The trackers, by name: every target that is not the forge. */
const trackers = (manifest: Loose): [string, Loose][] => Object.entries<Loose>(manifest?.targets ?? {}).filter(([, target]) => target?.kind !== 'forge');

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The key of the item a station starts with (research.md, R7): the first one of the tracker's project in the
 * text after `/factory-<station>`, or in the arguments of the Skill call. '' without one, or without a forge.
 */
export function itemKey(manifest: Loose, text: string): string {
  if (forgeOf(manifest) === null) return '';
  const projects = trackers(manifest).map(([, target]) => s(target.project)).filter((project) => project !== '');
  const found = projects.flatMap((project) => {
    const m = new RegExp(`(?<![\\w-])${escapeRegex(project)}-(\\d+)(?![\\w-])`, 'i').exec(text);
    return m ? [{ at: m.index, key: `${project}-${m[1]}` }] : [];
  });
  return found.sort((a, b) => a.at - b.at)[0]?.key ?? '';
}

export const hasKey = (manifest: Loose, item: Loose, key: string): boolean => trackers(manifest).some(([name]) => s(item?.keys?.[name]) === key);

/** What the rules of a git operation compare its arguments with. */
export function gitContext(manifest: Loose, items: Loose[], target: ManifestForgeTarget, state: Loose): ForgeArgContext {
  const code: ItemCode | undefined = items.find((item) => hasKey(manifest, item, s(state.item)))?.code;
  return { branch: code?.branch ?? '', base: target.base, item: s(state.item), station: s(state.station), commits: (code?.commits ?? []).map((c) => c.sha) };
}

export const isPush = (target: ManifestForgeTarget, tool: string): boolean => tool === mcpToolName(target.gitServer, PUSH);

// ---- the write on the board ----

/** A write of the board that is the call, with the arguments the board stored. */
export interface ForgeMatch {
  item: Item;
  write: ItemWrite;
  index: number;
  target: TargetWrite;
  args: Record<string, unknown>;
  /** In a review by steps. */
  step?: StepCall;
}

/**
 * The value sent is the one stored; spaces do not count in a text, since what goes out is the stored one. A
 * number may come as text.
 */
function sameValue(stored: unknown, sent: unknown): boolean {
  if (Array.isArray(stored)) return Array.isArray(sent) && sent.length === stored.length && stored.every((v, i) => sameValue(v, sent[i]));
  if (isRecord(stored)) {
    if (!isRecord(sent)) return false;
    const names = new Set([...Object.keys(stored), ...Object.keys(sent)]);
    return [...names].every((name) => Object.hasOwn(stored, name) && Object.hasOwn(sent, name) && sameValue(stored[name], sent[name]));
  }
  if (typeof sent === 'object' || sent === undefined) return false;
  return normalizeText(String(stored)) === normalizeText(String(sent));
}

const isOpen = (tw: TargetWrite | undefined): tw is TargetWrite => tw !== undefined && ['to-push', 'pending'].includes(tw.status);

/** The open writes of the forge this call is, argument by argument (FR-010). */
export function forgeMatches(items: Item[], name: string, tool: string, input: unknown): ForgeMatch[] {
  return items.flatMap((item) =>
    (item.writes ?? []).flatMap((write, index) => {
      const target = write.targets[name];
      if (!isOpen(target)) return [];
      const calls: (StepCall | NonNullable<TargetWrite['call']>)[] = target.steps ?? (target.call ? [target.call] : []);
      return calls.flatMap((call): ForgeMatch[] => (call.tool === tool && sameValue(call.args, input) ? [{ item, write, index, target, args: call.args, ...('step' in call ? { step: call } : {}) }] : []));
    }),
  );
}

/** A refusal: the message and its values. */
export interface Refusal {
  key: string;
  params: Record<string, unknown>;
}

const short = (sha: string | undefined): string => sha?.slice(0, 12) ?? '-';

type Check = (match: ForgeMatch) => Refusal | undefined;

/** The pull request is closed, or changed after the call was built. */
const pullRequestRefusal: Check = ({ item, write, target }) => {
  const pr = item.code?.pullRequest;
  if (pr && pr.state !== 'open' && write.op !== 'open_pull_request') return { key: 'hooks.forge.closed', params: { number: pr.number, state: pr.state } };
  return target.hold === 'stale-pull-request' ? { key: 'hooks.forge.stale', params: { why: target.reason ?? target.hold } } : undefined;
};

/** The branch on the remote is not at the commit of the write. */
const commitRefusal: Check = ({ item, write, target }) => {
  const commit = write.attrs?.commit;
  const remote = item.code?.remote?.sha;
  if (commit === undefined || remote === commit) return undefined;
  const why = target.hold === 'push-failed' && target.reason ? ` ${target.reason}` : '';
  return { key: 'hooks.forge.otherCommit', params: { commit: short(commit), remote: short(remote), why } };
};

/** The board releases one call at a time, and this is not it. */
const turnRefusal: Check = ({ item, write, target, args, step }) => {
  const { call, waits } = writeTurn(item, write, target);
  if (call?.args === args) return undefined;
  const why = waits ?? (call ? `${call.tool} ${JSON.stringify(call.args)}` : '-');
  return { key: 'hooks.forge.reviewStep', params: { step: step?.key ?? write.op, why } };
};

/**
 * Why a write the board has does not go out now; `undefined` when it may. The board already looked at most of
 * it, in `hold`: here is what only matters at the moment of the call.
 */
export const matchRefusal: Check = (match) => pullRequestRefusal(match) ?? commitRefusal(match) ?? turnRefusal(match);

/** The first match that may go out, or the first one and why it may not. */
export function chooseMatch(matches: ForgeMatch[]): { match?: ForgeMatch; refusal?: Refusal } {
  const checked = matches.map((match) => ({ match, refusal: matchRefusal(match) }));
  const ready = checked.find(({ refusal }) => refusal === undefined);
  if (ready) return { match: ready.match };
  const [first] = checked;
  return first?.refusal ? { refusal: first.refusal } : {};
}

/** A step of a review after `open` went through: the person already approved the write with everything in it. */
export const isUnderWay = ({ item, target, step }: ForgeMatch): boolean => step !== undefined && step.step !== 'open' && item.code !== undefined && openReviewOf(item.code, target) !== undefined;

/** Whether the session that starts a review also made the change: the review is still useful, but does not count for a merge. */
export function reviewsOwn(manifest: Loose, items: Loose[], state: { station: string; item: string }, session: string): boolean {
  const place = forgeOf(manifest)?.target.places?.[s(manifest?.stations?.[state.station]?.produces)];
  const code: ItemCode | undefined = place === 'review' ? items.find((item) => hasKey(manifest, item, state.item))?.code : undefined;
  return code !== undefined && [...code.commits, ...code.deliveries].some((by) => by.session === session);
}

// ---- after the call ----

const hasStatus = (manifest: Loose, station: string): boolean => trackers(manifest).some(([, t]) => t?.states?.[s(manifest?.stations?.[station]?.produces)] !== undefined);

/**
 * Whether this tool, once it goes through, delivers what the station produces and so ends it (research.md,
 * R17). A product that also has a status in a tracker ends with the transition, as in a plant without a forge.
 */
export function endsStation(manifest: Loose, tool: string, station: string): boolean {
  const target = forgeOf(manifest)?.target;
  const product = s(manifest?.stations?.[station]?.produces);
  return target !== undefined && !hasStatus(manifest, station) && deliveries(target, target.places?.[product]).includes(tool);
}

/** The same for a station that describes the pull request: it ends with both texts out, whichever goes last (#91). */
export function endsDescribed(manifest: Loose, item: Loose, station: string): boolean {
  return item !== null && !hasStatus(manifest, station) && isDescribed(manifest, item as Item, station);
}

/** The tools that finish the delivery of a product, by where it lives. */
function deliveries({ ops }: ManifestForgeTarget, place: string | undefined): (string | undefined)[] {
  if (place === undefined) return [];
  if (place === 'merged') return [ops.merge];
  if (place === 'comment') return [ops.pull_request_comment];
  // Two texts, and neither ends it alone: `endsDescribed` looks at the item.
  if (place === 'description') return [];
  return place === 'review' ? [ops['submit_review.submit'] ?? ops.submit_review] : [ops.open_pull_request, ops.update_pull_request];
}
