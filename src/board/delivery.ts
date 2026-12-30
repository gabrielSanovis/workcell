import { remotePast } from './forge.js';
import type { Item, ItemWrite } from './items.js';
import { type Manifest, forgeTarget } from './manifest.js';

/**
 * When a station that describes a pull request is done (#91). It writes two texts, the description and the brief
 * for QA, and delivers with both: in any order, and with the brief in the pull request or in the issue.
 */

const BRIEF_OPS = ['pull_request_comment', 'add_comment'];

/** The last one recorded: a write done again keeps its place in the list, with a new instant. */
const latest = (writes: ItemWrite[]): ItemWrite | undefined => writes.reduce<ItemWrite | undefined>((last, w) => (last === undefined || w.at >= last.at ? w : last), undefined);

const isOpen = (write: ItemWrite): boolean => Object.values(write.targets).some(({ status }) => status === 'to-push' || status === 'pending');

/** Whether the product of the station is a description in the pull request. */
function isDescribing(manifest: Pick<Manifest, 'targets' | 'stations'>, station: string): boolean {
  const product = manifest.stations[station]?.produces;
  return product !== undefined && forgeTarget(manifest)?.target.places?.[product] === 'description';
}

/** The description of the station that went out, when it is the last one it wrote. */
function sentDescription(manifest: Pick<Manifest, 'targets' | 'stations'>, own: ItemWrite[]): ItemWrite | undefined {
  const last = latest(own.filter((w) => w.op === 'update_pull_request'));
  return last?.targets[forgeTarget(manifest)?.name ?? '']?.status === 'pushed' ? last : undefined;
}

/**
 * The description of what the branch has went out, and no brief waits. Without a brief in the batch, the one that
 * went out before is the one that holds; one that never went out still counts as missing.
 */
export function isDescribed(manifest: Pick<Manifest, 'targets' | 'stations'>, item: Item, station: string): boolean {
  if (!item.code || !isDescribing(manifest, station)) return false;
  const own = item.writes.filter((w) => w.station === station);
  const description = sentDescription(manifest, own);
  const brief = latest(own.filter((w) => BRIEF_OPS.includes(w.op)));
  if (!description || (brief && isOpen(brief))) return false;
  return !remotePast(item.code, description.attrs?.commit ?? '');
}

/** The item in the column of the description once both texts are out, unless another station already went on from there. */
export function withDescription(manifest: Pick<Manifest, 'targets' | 'stations'>, item: Item): Item {
  const station = latest(item.writes)?.station;
  if (station === undefined || !isDescribed(manifest, item, station)) return item;
  return { ...item, state: manifest.stations[station]!.produces };
}
