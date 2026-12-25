import { t } from '../i18n/index.js';
import { getFormat } from '../tracker/registry.js';
import type { Reader } from './check.js';
import { type PlantTargets, readForgePlace } from './forge.js';
import { type ExternalTarget, LOCAL, readTextMap, type Targets } from './trackers.js';

/**
 * `schemaVersion` 4 (docs/specs/007-plant-products/contracts/configuration.md): `origins` say where
 * raw material comes from and `products` where each product lives in each target. Both are read into
 * the model the older versions give (research R8): a product's place becomes the target's state, its
 * `byType` the target's states by type and its local column the board column. So the generators and
 * the hooks see the same factory whichever version the plant is written in.
 */

export const ORIGIN_TRIGGERS = ['manual'] as const;

/** Where raw material comes from and what wakes the factory (spec 007 R7). */
export interface Origin {
  name: string;
  /** The target the raw material is read from: in this version, the enabled external target. */
  target: string;
  trigger: (typeof ORIGIN_TRIGGERS)[number];
}

const ORIGIN_NAME = /^[a-z][a-z0-9-]*$/;
const BY_TYPE = 'byType';
/** Origin keys that #78 gives a meaning to: refused now, so no plant relies on them early. */
const RESERVED_ORIGIN_KEYS = ['filter'];

/** The origin of a plant before `schemaVersion` 4: the enabled external target, whatever its `source` (R7). */
export function originOf(tracker: ExternalTarget): Origin {
  return { name: tracker.name, target: tracker.name, trigger: 'manual' };
}

function readOne(r: Reader, name: string, value: unknown, targets: Targets): Origin | undefined {
  const field = `origins.${name}`;
  if (!ORIGIN_NAME.test(name)) r.diag.error(r.file, field, 'invalid-name', t('config.trackers.nameInvalid'));
  const origin = r.record(value, field);
  if (!origin) return undefined;
  for (const key of RESERVED_ORIGIN_KEYS.filter((k) => origin[k] !== undefined)) {
    r.diag.error(r.file, `${field}.${key}`, 'unknown-field', t('config.originKeyReserved', { key }));
  }
  r.onlyKeys(origin, field, ['target', 'trigger', ...RESERVED_ORIGIN_KEYS]);
  const target = r.string(origin.target, `${field}.target`);
  const trigger = r.string(origin.trigger, `${field}.trigger`);
  const enabled = targets.tracker.name;
  if (target !== undefined && target !== enabled) r.diag.error(r.file, `${field}.target`, 'single-origin', t('config.originTarget', { target, enabled }));
  if (trigger !== undefined && trigger !== 'manual') r.diag.error(r.file, `${field}.trigger`, 'single-origin', t('config.originTrigger', { trigger, triggers: ORIGIN_TRIGGERS.join(', ') }));
  return target === enabled && trigger === 'manual' ? { name, target, trigger } : undefined;
}

/**
 * `origins`: exactly one, on the enabled external target, with `trigger: manual` (`single-origin`).
 * The target it names is the one the board reads issues from (`source` in the manifest).
 */
export function readOrigins(r: Reader, value: unknown, targets: Targets): Origin | undefined {
  const map = r.record(value, 'origins');
  if (!map) return undefined;
  const origins = Object.entries(map).map(([name, v]) => readOne(r, name, v, targets));
  if (origins.length !== 1) {
    r.diag.error(r.file, 'origins', 'single-origin', t('config.originCount', { count: origins.length, enabled: targets.tracker.name }));
    return undefined;
  }
  const origin = origins[0];
  if (origin) for (const target of Object.values(targets.trackers)) target.source = target.name === origin.target;
  return origin;
}

/**
 * The word of the place a target offers (`status`, `label`, `column`), as its format declares it; no
 * word for a type that is not built-in, since the preset's adapter is not loaded yet.
 */
function placeWord(targets: Targets, name: string): { word?: string; target?: ExternalTarget } | undefined {
  if (name === LOCAL) return { word: getFormat(LOCAL)!.place };
  const target = targets.trackers[name];
  return target && { word: getFormat(target.type)?.place, target };
}

/** Keys of a place that are not the target's word (or `byType`, outside the board): `unsupported-place`. */
function checkPlaceKeys(r: Reader, place: Record<string, unknown>, field: string, name: string, word: string, external: boolean): boolean {
  const allowed = external ? [word, BY_TYPE] : [word];
  const unsupported = Object.keys(place).filter((k) => !allowed.includes(k));
  for (const key of unsupported) {
    r.diag.error(r.file, `${field}.${key}`, 'unsupported-place', t('config.placeUnsupported', { key, target: name, places: allowed.join(', ') }));
  }
  return unsupported.length === 0;
}

interface Place {
  value?: string;
  byType?: Record<string, string>;
}

function readPlace(r: Reader, product: string, name: string, value: unknown, targets: PlantTargets): void {
  const field = `products.${product}.lives.${name}`;
  const forge = targets.forges && Object.hasOwn(targets.forges, name) ? targets.forges[name] : undefined;
  if (forge) return readForgePlace(r, product, field, value, forge);
  const known = placeWord(targets, name);
  if (!known) {
    const names = [LOCAL, ...Object.keys(targets.trackers), ...Object.keys(targets.forges ?? {})].join(', ');
    r.diag.error(r.file, field, 'unknown-field', t('config.productTargetUnknown', { target: name, targets: names }));
    return;
  }
  const place = r.record(value, field);
  if (!place) return;
  if (known.word === undefined) return readPending(r, targets, known.target!, product, field, place);
  // A place in a word the adapter does not offer is refused as that, not also as an empty place.
  if (!checkPlaceKeys(r, place, field, name, known.word, known.target !== undefined)) return;
  const read = placeValues(r, place, field, known.word, known.target !== undefined);
  if (isEmpty(read)) {
    r.diag.error(r.file, field, 'unmapped-product', t('config.placeEmpty', { product, target: name, word: known.word }));
    return;
  }
  store(targets, known.target, product, read);
}

function placeValues(r: Reader, place: Record<string, unknown>, field: string, word: string | undefined, external: boolean): Place {
  return {
    ...(word === undefined ? {} : { value: r.string(place[word], `${field}.${word}`, false) }),
    ...(external && place.byType !== undefined ? { byType: readTextMap(r, place.byType, `${field}.${BY_TYPE}`) } : {}),
  };
}

const isEmpty = (place: Place): boolean => place.value === undefined && Object.keys(place.byType ?? {}).length === 0;

/**
 * A place in a target whose adapter comes from the preset: the word the plant used is taken as the
 * target's, and src/config/target-adapters.ts checks it once the preset is loaded.
 */
function readPending(r: Reader, targets: Targets, target: ExternalTarget, product: string, field: string, place: Record<string, unknown>): void {
  const keys = Object.keys(place).filter((k) => k !== BY_TYPE);
  const read = placeValues(r, place, field, keys[0], true);
  (target.places ??= []).push({ product, field, keys, empty: isEmpty(read) });
  store(targets, target, product, read);
}

/** The place in the model of the older versions: the target's state, its states by type, the board column. */
function store(targets: Targets, target: ExternalTarget | undefined, product: string, place: Place): void {
  if (!target) {
    if (place.value !== undefined) targets.local.states[product] = place.value;
    return;
  }
  if (place.value !== undefined) target.states[product] = place.value;
  for (const [type, status] of Object.entries(place.byType ?? {})) {
    target.statesByType ??= {};
    (target.statesByType[type] ??= {})[product] = status;
  }
}

/**
 * `products.<name>.lives.<target>`: the product's place in each target. Returns the product names as
 * written, so the check against the preset can name the ones it does not have (`unknown-product`).
 */
export function readProducts(r: Reader, value: unknown, targets: PlantTargets): string[] | undefined {
  const map = r.record(value ?? {}, 'products');
  if (!map) return undefined;
  for (const [product, v] of Object.entries(map)) {
    const field = `products.${product}`;
    const entry = r.record(v, field);
    if (!entry) continue;
    r.onlyKeys(entry, field, ['lives']);
    const lives = r.record(entry.lives, `${field}.lives`);
    for (const [name, place] of Object.entries(lives ?? {})) readPlace(r, product, name, place, targets);
  }
  return Object.keys(map);
}
