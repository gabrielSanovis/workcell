import { createHash } from 'node:crypto';
import type { ForgeWrite } from '../tracker/declarative/spec.js';
import type { ForgeAdapter } from '../tracker/declarative/forge-adapter.js';
import type { ForgePlace, ItemCode, ManifestForgeTarget } from './code.js';
import type { Item, ItemWrite, TargetWrite } from './items.js';
import { forgeTarget, type Manifest } from './manifest.js';

/** What the board knows of the plant's forge, for the parts that write and read it (spec 009). */

export interface Forge {
  name: string;
  target: ManifestForgeTarget;
  adapter: ForgeAdapter;
}

/** The plant's forge with its adapter; `undefined` in a plant without one. */
export function forgeOf(manifest: Pick<Manifest, 'targets' | 'forges'>): Forge | undefined {
  const found = forgeTarget(manifest);
  const adapter = found && manifest.forges?.[found.target.type];
  return adapter && { ...found, adapter };
}

/** `SHOP-12` → `factory/shop-12` (contracts/configuration.md): the same name `start_branch` gives. */
export const branchName = (template: string, key: string): string => template.replace('{key}', () => key.toLowerCase().replace(/[^a-z0-9-]/g, '-'));

/** Forges give back a body with other line ends than the ones sent. */
export const bodyHash = (body: string): string => createHash('sha256').update(body.replace(/\r\n?/g, '\n').trimEnd(), 'utf8').digest('hex');

/** How the product a station delivers lives in the forge; `undefined` when it lives only in the tracker. */
export function placeOf(manifest: Manifest, station: string): ForgePlace | undefined {
  const product = manifest.stations[station]?.produces;
  return product === undefined ? undefined : forgeTarget(manifest)?.target.places?.[product];
}

/** The full name of the tool of a write, or of a step of it. */
export function forgeTool(target: ManifestForgeTarget, write: ForgeWrite, step?: string): string | undefined {
  return (step === undefined ? undefined : target.ops[`${write}.${step}`]) ?? target.ops[write];
}

/** The tools a station needs to have for a write: one, or one per step. */
export function forgeTools(target: ManifestForgeTarget, write: ForgeWrite): string[] {
  return Object.entries(target.ops).flatMap(([name, tool]) => (name === write || name.startsWith(`${write}.`) ? [tool] : []));
}

/**
 * What the remote has of the item's branch went past a commit: with one the factory made after it, or with
 * one the board does not know and saw after the commit was made.
 */
export function remotePast(code: ItemCode, commit: string): boolean {
  const { remote, commits } = code;
  if (!remote || remote.sha === commit) return false;
  const at = commits.findIndex((c) => c.sha === commit);
  const head = commits.findIndex((c) => c.sha === remote.sha);
  if (at === -1) return true;
  return head === -1 ? remote.at > commits[at]!.at : head > at;
}

/** Changes the open writes of the item in the forge. */
export function mapOpen(item: Item, name: string, change: (tw: TargetWrite, write: ItemWrite) => TargetWrite): Item {
  const writes = item.writes.map((w) => {
    const tw = w.targets[name];
    if (!tw || (tw.status !== 'to-push' && tw.status !== 'pending')) return w;
    const next = change(tw, w);
    return next === tw ? w : { ...w, targets: { ...w.targets, [name]: next } };
  });
  return { ...item, writes };
}
