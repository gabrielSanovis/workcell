import { t } from '../i18n/index.js';
import { adaptersOf, forgeOf, reportBroken } from '../preset/adapters.js';
import { isForgeWrite, isTrackerWrite, type Operation, type Preset, type Station } from '../preset/model.js';
import { adapterTypes, forgeTypes, getAdapter, type TrackerAdapter } from '../tracker/registry.js';
import type { Reader } from './check.js';
import { type ForgeTarget, REPOSITORY } from './forge.js';
import type { ExternalTarget, PendingPlace, Wiring } from './trackers.js';

/**
 * What a target needs from its adapter, checked once the preset is loaded (spec 008, contracts/adapter.md,
 * "Load order"): the type may be of an adapter the preset brings, so the plant alone cannot tell.
 */

/** `repository`: required by the trackers that need it (GitHub), refused by the others. */
function checkRepository(r: Reader, target: ExternalTarget, adapter: TrackerAdapter): void {
  const field = `${target.path}.repository`;
  const needs = (adapter.requiredKeys ?? []).includes('repository');
  if (target.repository === undefined) {
    if (needs) r.missing(field);
  } else if (!needs) r.diag.error(r.file, field, 'unknown-field', t('config.trackers.repositoryNotUsed', { type: target.type }));
  else if (!REPOSITORY.test(target.repository)) r.diag.error(r.file, field, 'invalid-value', t('config.trackers.repositoryInvalid'));
}

/** What the adapter needs in the MCP address (the GitHub features). */
function checkUrl(r: Reader, target: Wiring, adapter: Pick<TrackerAdapter, 'mcpUrlProblem'>): void {
  const problem = target.mcpUrl ? adapter.mcpUrlProblem?.(new URL(target.mcpUrl)) : undefined;
  if (problem) r.diag.error(r.file, `${target.path}.mcpUrl`, 'invalid-url', problem);
}

/** The place of a product in the word the adapter offers, for a target whose adapter the plant alone could not tell. */
function checkPlace(r: Reader, target: ExternalTarget, adapter: TrackerAdapter, { product, field, keys, empty }: PendingPlace): void {
  const unsupported = keys.filter((k) => k !== adapter.place);
  for (const key of unsupported) {
    r.diag.error(r.file, `${field}.${key}`, 'unsupported-place', t('config.placeUnsupported', { key, target: target.name, places: `${adapter.place}, byType` }));
  }
  if (empty && unsupported.length === 0) r.diag.error(r.file, field, 'unmapped-product', t('config.placeEmpty', { product, target: target.name, word: adapter.place }));
}

/**
 * Every target has an adapter, of the engine or of the preset, and what that adapter asks for. A plant
 * on `schemaVersion` 1 has no `repository` key and never had the address checked against the adapter:
 * it is read as before (spec 008, User Story 4), and `workcell migrate` brings both.
 */
export function checkTargetAdapters(r: Reader, trackers: Record<string, ExternalTarget>, preset: Preset, label: string, legacy = false): void {
  const adapters = adaptersOf(preset);
  for (const target of adaptedTargets(r, trackers, preset)) {
    const adapter = getAdapter(target.type, adapters);
    if (!adapter) reportNoAdapter(r, target, preset, label, 'tracker');
    else if (!legacy) checkNeeds(r, target, adapter);
  }
}

/** The targets whose adapter is not a broken one of the preset, which is reported once. */
function adaptedTargets<T extends { type: string }>(r: Reader, targets: Record<string, T>, preset: Preset): T[] {
  const broken = new Map(preset.adapters.flatMap((a) => ('error' in a ? [[a.type, a] as const] : [])));
  for (const type of new Set(Object.values(targets).map((target) => target.type))) {
    const own = broken.get(type);
    if (own) reportBroken(own, r.diag);
  }
  return Object.values(targets).filter((target) => !broken.has(target.type));
}

function reportNoAdapter(r: Reader, { type, path }: Wiring & { type: string }, preset: Preset, label: string, kind: 'tracker' | 'forge'): void {
  const known = (kind === 'forge' ? forgeTypes() : adapterTypes()).join(', ');
  // The preset has it, of the other kind: the block has the keys of one and the type of the other.
  const message = preset.adapters.some((a) => a.type === type)
    ? t('config.adapterOtherKind', { type, kind: kind === 'forge' ? 'tracker' : 'forge', block: kind })
    : t('config.adapterUnknown', { type, known, preset: label, own: preset.adapters.map((a) => a.type).join(', ') || t('config.adapterNone') });
  r.diag.error(r.file, `${path}.type`, 'unknown-tracker', message);
}

/** The same for the forges of the plant (spec 009): the repository was already read, being of every forge. */
export function checkForgeAdapters(r: Reader, forges: Record<string, ForgeTarget>, preset: Preset, label: string): void {
  for (const target of adaptedTargets(r, forges, preset)) {
    const adapter = forgeOf(preset, target.type);
    if (adapter) checkUrl(r, target, adapter);
    else reportNoAdapter(r, target, preset, label, 'forge');
  }
}

/** What the adapter asks of the target: the repository, the address and the word of each place. */
function checkNeeds(r: Reader, target: ExternalTarget, adapter: TrackerAdapter): void {
  checkRepository(r, target, adapter);
  checkUrl(r, target, adapter);
  for (const place of target.places ?? []) checkPlace(r, target, adapter, place);
}

/**
 * Every write of a station has a target of its kind (`operation-without-target`) and an operation in that
 * target's adapter (`unmapped-operation`). The git operations are the engine's, so no adapter maps them. A
 * machine only does what its station writes, so the station covers both.
 */
export function checkOperations(r: Reader, { tracker, forge }: { tracker: ExternalTarget; forge?: ForgeTarget }, preset: Preset): void {
  const adapter = getAdapter(tracker.type, adaptersOf(preset));
  const forgeAdapter = forge && forgeOf(preset, forge.type);
  for (const station of preset.stations) {
    if (adapter) reportUnmapped(r, station, tracker.type, station.writes.filter(isTrackerWrite).filter((w) => !adapter.writes.includes(w)));
    if (forgeAdapter) reportUnmapped(r, station, forgeAdapter.type, station.writes.filter(isForgeWrite).filter((w) => !forgeAdapter.writes.includes(w)));
    const orphans = forge ? [] : station.writes.filter((w) => !isTrackerWrite(w));
    if (orphans.length > 0) r.diag.error(station.file, 'writes', 'operation-without-target', t('config.forge.operationWithoutTarget', { operations: orphans.join(', ') }));
  }
}

function reportUnmapped(r: Reader, station: Station, type: string, operations: Operation[]): void {
  if (operations.length > 0) r.diag.error(station.file, 'writes', 'unmapped-operation', t('config.operationUnmapped', { type, operations: operations.join(', ') }));
}

/** The operation that puts a product in each place of a forge. */
const PLACED_BY = { draft: 'open_pull_request', ready: 'open_pull_request', description: 'update_pull_request', review: 'submit_review', comment: 'pull_request_comment', merged: 'merge' } as const;

/** A product that lives in the pull request needs the station that delivers it to put it there. */
export function checkPlaceWrites(r: Reader, forge: ForgeTarget | undefined, preset: Preset): void {
  for (const station of forge ? preset.stations : []) {
    const place = forge!.places[station.produces];
    if (place === undefined || station.writes.includes(PLACED_BY[place])) continue;
    const params = { product: station.produces, station: station.id, operation: PLACED_BY[place], place };
    r.diag.error(r.file, `products.${station.produces}.lives.${forge!.name}`, 'place-without-write', t('config.forge.placeWithoutWrite', params));
  }
}
