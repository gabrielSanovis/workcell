import type { Reader } from '../config/check.js';
import type { Diagnostics } from '../config/diagnostics.js';
import { t } from '../i18n/index.js';
import type { Line, Preset, Station } from './model.js';

/**
 * `presetSchema` 2 (docs/specs/007-plant-products/contracts/preset.md): `products` instead of
 * `states` and `lines` instead of `routes`. Both are read into the same model as `presetSchema` 1
 * (research R8), so nothing past the reader knows which one the preset was written in.
 */

const LINE_NAME = /^[a-z][a-z0-9-]*$/;
const LINE_KEYS = ['type', 'stations', 'delivers'];
/** Keys a later spec gives a meaning to (#78, #80): refused now, so no preset relies on them early. */
const RESERVED_LINE_KEYS = ['receives', 'when', 'origin'];

export interface ShapeV2 {
  states: string[];
  descriptions: Record<string, string>;
  routes: Record<string, string[]>;
  lines: Line[];
}

/** `products`: a map of name → `{ description }`; the key order is the order of the board columns. */
function readProducts(r: Reader, value: unknown): Pick<ShapeV2, 'states' | 'descriptions'> | undefined {
  const map = r.record(value, 'products');
  if (!map) return undefined;
  const descriptions: Record<string, string> = {};
  for (const [name, v] of Object.entries(map)) {
    const field = `products.${name}`;
    const product = r.record(v ?? {}, field);
    if (!product) continue;
    r.onlyKeys(product, field, ['description']);
    const description = r.string(product.description, `${field}.description`, false);
    if (description !== undefined) descriptions[name] = description;
  }
  return { states: Object.keys(map), descriptions };
}

function readLine(r: Reader, name: string, value: unknown): Line | undefined {
  const field = `lines.${name}`;
  if (!LINE_NAME.test(name)) r.diag.error(r.file, field, 'invalid-name', t('preset.lineNameInvalid'));
  const line = r.record(value, field);
  if (!line) return undefined;
  for (const key of RESERVED_LINE_KEYS.filter((k) => line[k] !== undefined)) {
    r.diag.error(r.file, `${field}.${key}`, 'unknown-field', t('preset.lineKeyReserved', { key }));
  }
  r.onlyKeys(line, field, [...LINE_KEYS, ...RESERVED_LINE_KEYS]);
  const type = r.string(line.type, `${field}.type`);
  const stations = r.stringList(line.stations, `${field}.stations`);
  const delivers = r.string(line.delivers, `${field}.delivers`);
  if (stations?.length === 0) r.diag.error(r.file, `${field}.stations`, 'empty-route', t('preset.routeEmpty'));
  if (!type || !stations?.length || !delivers) return undefined;
  return { name, type, stations, delivers };
}

/** `lines`: one per issue type (`duplicate-line`), each with its stations and final product. */
function readLines(r: Reader, value: unknown): Line[] | undefined {
  const map = r.record(value, 'lines');
  if (!map) return undefined;
  const lines: Line[] = [];
  for (const [name, v] of Object.entries(map)) {
    const line = readLine(r, name, v);
    if (!line) continue;
    const other = lines.find((l) => l.type === line.type);
    if (other) r.diag.error(r.file, `lines.${name}.type`, 'duplicate-line', t('preset.lineDuplicate', { type: line.type, other: other.name }));
    else lines.push(line);
  }
  return lines;
}

export function readShapeV2(r: Reader, root: Record<string, unknown>): ShapeV2 | undefined {
  const products = readProducts(r, root.products);
  const lines = readLines(r, root.lines);
  if (!products || !lines) return undefined;
  return { ...products, lines, routes: Object.fromEntries(lines.map((l) => [l.type, l.stations])) };
}

/** `presetSchema` 1: each route is a line named after its type in lower case, delivering what its last station does. */
export function linesFromRoutes(routes: Record<string, string[]>, stations: Station[]): Line[] {
  const produces = new Map(stations.map((s) => [s.id, s.produces]));
  return Object.entries(routes).map(([type, ids]) => ({ name: type.toLowerCase(), type, stations: ids, delivers: produces.get(ids[ids.length - 1]!) ?? '' }));
}

/** The line delivers what its last station delivers (`line-delivers-mismatch`). */
export function checkLineDelivers(line: Line, byId: Map<string, Station>, file: string, diag: Diagnostics): void {
  const last = byId.get(line.stations[line.stations.length - 1]!);
  if (!last || last.produces === line.delivers) return;
  diag.error(file, `lines.${line.name}.delivers`, 'line-delivers-mismatch', t('preset.lineDeliversMismatch', { line: line.name, delivers: line.delivers, station: last.id, produces: last.produces }));
}

/** A product no station delivers or receives: a warning, as it changes nothing in the factory. */
export function warnUnusedProducts(preset: Preset, file: string, diag: Diagnostics): void {
  const used = new Set(preset.stations.flatMap((s) => [s.produces, ...s.accepts]));
  for (const product of preset.states.filter((p) => !used.has(p))) {
    diag.warn(file, `products.${product}`, 'unused-product', t('preset.productUnused', { product }));
  }
}
