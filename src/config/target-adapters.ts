import { t } from '../i18n/index.js';
import { adaptersOf, reportBroken } from '../preset/adapters.js';
import type { Preset, Station } from '../preset/model.js';
import { adapterTypes, getAdapter, type TrackerAdapter } from '../tracker/registry.js';
import type { Reader } from './check.js';
import type { ExternalTarget, PendingPlace } from './trackers.js';

/**
 * What a target needs from its adapter, checked once the preset is loaded (spec 008, contracts/adapter.md,
 * "Load order"): the type may be of an adapter the preset brings, so the plant alone cannot tell.
 */

/** GitHub `owner/name`: the owner has letters, digits and hyphens; the name also dots and underscores. */
const REPOSITORY = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+$/;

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
function checkUrl(r: Reader, target: ExternalTarget, adapter: TrackerAdapter): void {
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
  const reported = new Set<string>();
  for (const target of Object.values(trackers)) {
    const own = preset.adapters.find((a) => a.type === target.type);
    if (own && 'error' in own) {
      if (!reported.has(own.type)) reportBroken(own, r.diag);
      reported.add(own.type);
      continue;
    }
    const adapter = getAdapter(target.type, adapters);
    if (!adapter) {
      const params = { type: target.type, known: adapterTypes().join(', '), preset: label, own: preset.adapters.map((a) => a.type).join(', ') || t('config.adapterNone') };
      r.diag.error(r.file, `${target.path}.type`, 'unknown-tracker', t('config.adapterUnknown', params));
      continue;
    }
    if (!legacy) checkNeeds(r, target, adapter);
  }
}

/** What the adapter asks of the target: the repository, the address and the word of each place. */
function checkNeeds(r: Reader, target: ExternalTarget, adapter: TrackerAdapter): void {
  checkRepository(r, target, adapter);
  checkUrl(r, target, adapter);
  for (const place of target.places ?? []) checkPlace(r, target, adapter, place);
}

/**
 * Every write of a station has an operation in the target's adapter (`unmapped-operation`). A machine
 * only does what its station writes, so the station covers both.
 */
export function checkOperations(r: Reader, target: ExternalTarget, preset: Preset, stations: Station[]): void {
  const adapter = getAdapter(target.type, adaptersOf(preset));
  if (!adapter) return;
  for (const station of stations) {
    const unmapped = station.writes.filter((w) => !adapter.writes.includes(w));
    if (unmapped.length > 0) r.diag.error(station.file, 'writes', 'unmapped-operation', t('config.operationUnmapped', { type: target.type, operations: unmapped.join(', ') }));
  }
}
