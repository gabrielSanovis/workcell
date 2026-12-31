import { remotePast } from './forge.js';
import type { Item, ItemWrite } from './items.js';
import { type Manifest, forgeTarget, trackerTargets } from './manifest.js';

/**
 * When a station that describes a pull request is done (#91). It writes two texts, the description and the brief
 * for QA, and delivers with both: in any order, and with the brief in the pull request or in the issue. Both are
 * about the same commit: a brief of an older one does not count.
 */

type Plant = Pick<Manifest, 'targets' | 'stations'>;

export const BRIEF_OPS = ['pull_request_comment', 'add_comment'];

/** The last one recorded: a write done again keeps its place in the list, with a new instant. */
const latest = (writes: ItemWrite[]): ItemWrite | undefined => writes.reduce<ItemWrite | undefined>((last, w) => (last === undefined || w.at >= last.at ? w : last), undefined);

const isOpen = (write: ItemWrite): boolean => Object.values(write.targets).some(({ status }) => status === 'to-push' || status === 'pending');

/** Whether the product of the station is a description in the pull request. */
export function isDescribing(manifest: Plant, station: string): boolean {
  const product = manifest.stations[station]?.produces;
  return product !== undefined && forgeTarget(manifest)?.target.places?.[product] === 'description';
}

/** Whether the product of the station is a report, in a comment of the pull request. */
export function isReporting(manifest: Plant, station: string): boolean {
  const product = manifest.stations[station]?.produces;
  return product !== undefined && forgeTarget(manifest)?.target.places?.[product] === 'comment';
}

/** Whether the station has a tool for the brief; one of another preset may only describe. */
function writesBrief(manifest: Plant, station: string): boolean {
  const ops = [forgeTarget(manifest)?.target.ops.pull_request_comment, ...Object.values(trackerTargets(manifest)).map((t) => t.ops.add_comment)];
  return ops.some((tool) => tool !== undefined && manifest.stations[station]!.tools.includes(tool));
}

const ownWrites = (item: Item, station: string): ItemWrite[] => item.writes.filter((w) => w.station === station);

/** The commit of the last description the station wrote, out or not. */
export const describedCommit = (item: Item, station: string): string | undefined => latest(ownWrites(item, station).filter((w) => w.op === 'update_pull_request'))?.attrs?.commit;

/** Whether QA has what it needs for this commit: the last brief of the station is about it, and went out. */
export function isBriefed(manifest: Plant, item: Item, station: string, commit: string | undefined): boolean {
  if (!writesBrief(manifest, station)) return true;
  const brief = latest(ownWrites(item, station).filter((w) => BRIEF_OPS.includes(w.op)));
  return brief !== undefined && !isOpen(brief) && (brief.attrs?.commit ?? brief.about) === commit;
}

/** The description of the station that went out, when it is the last one it wrote. */
function sentDescription(manifest: Plant, own: ItemWrite[]): ItemWrite | undefined {
  const last = latest(own.filter((w) => w.op === 'update_pull_request'));
  return last?.targets[forgeTarget(manifest)?.name ?? '']?.status === 'pushed' ? last : undefined;
}

/**
 * The description of what the branch has went out, and so did a brief about the same commit: the one of the batch,
 * or, when only the description was wrong, the one of a round before.
 */
export function isDescribed(manifest: Plant, item: Item, station: string): boolean {
  if (!item.code || !isDescribing(manifest, station)) return false;
  const commit = sentDescription(manifest, ownWrites(item, station))?.attrs?.commit;
  return commit !== undefined && isBriefed(manifest, item, station, commit) && !remotePast(item.code, commit);
}

/** The item in the column of the description once both texts are out, unless another station already went on from there. */
export function withDescription(manifest: Plant, item: Item): Item {
  const station = latest(item.writes)?.station;
  if (station === undefined || !isDescribed(manifest, item, station)) return item;
  return { ...item, state: manifest.stations[station]!.produces };
}
