import type { Reader } from '../config/check.js';
import type { Diagnostics } from '../config/diagnostics.js';
import { t } from '../i18n/index.js';
import { type Line, linePaths, type Loop, type Preset, type Route, type Station } from './model.js';

/**
 * `presetSchema` 2 (docs/specs/007-plant-products/contracts/preset.md): `products` instead of
 * `states` and `lines` instead of `routes`. Both are read into the same model as `presetSchema` 1
 * (research R8), so nothing past the reader knows which one the preset was written in.
 */

const LINE_NAME = /^[a-z][a-z0-9-]*$/;
const LINE_KEYS = ['type', 'stations', 'delivers', 'routes', 'loops'];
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
  return { name, type, stations, delivers, ...readSplit(r, line, field) };
}

/** The routes and loops of a line, only the keys it declares (R16, R17). */
function readSplit(r: Reader, line: Record<string, unknown>, field: string): Pick<Line, 'routes' | 'loops'> {
  const routes = line.routes === undefined ? undefined : readRoutes(r, line.routes, field);
  const loops = line.loops === undefined ? undefined : readLoops(r, line.loops, field);
  checkNames(r, field, routes ?? [], loops ?? []);
  return { ...(routes ? { routes } : {}), ...(loops ? { loops } : {}) };
}

/** `lines.<name>.routes`: route name → `{ stations, delivers }` (issue #106, spec 007 R16). */
function readRoutes(r: Reader, value: unknown, line: string): Route[] {
  const map = r.record(value, `${line}.routes`);
  return Object.entries(map ?? {}).flatMap(([name, v]) => {
    const field = `${line}.routes.${name}`;
    const route = r.record(v, field);
    if (!route) return [];
    r.onlyKeys(route, field, ['stations', 'delivers']);
    const stations = r.stringList(route.stations ?? [], `${field}.stations`);
    const delivers = r.string(route.delivers, `${field}.delivers`);
    return stations && delivers ? [{ name, stations, delivers }] : [];
  });
}

/** `lines.<name>.loops`: loop name → `{ from, to, early? }`, a declared way back (R17; `early`, spec 009 R16). */
function readLoops(r: Reader, value: unknown, line: string): Loop[] {
  const map = r.record(value, `${line}.loops`);
  return Object.entries(map ?? {}).flatMap(([name, v]) => {
    const field = `${line}.loops.${name}`;
    const loop = r.record(v, field);
    if (!loop) return [];
    r.onlyKeys(loop, field, ['from', 'to', 'early']);
    const from = r.string(loop.from, `${field}.from`);
    const to = r.string(loop.to, `${field}.to`);
    const early = r.boolean(loop.early, `${field}.early`, false);
    return from && to ? [{ name, from, to, ...(early ? { early } : {}) }] : [];
  });
}

/** Route and loop names are values of the product's `route` field: one name, one meaning (`duplicate-route`). */
function checkNames(r: Reader, line: string, routes: Route[], loops: Loop[]): void {
  const seen = new Set<string>();
  for (const [kind, name] of [...routes.map((x) => ['routes', x.name] as const), ...loops.map((x) => ['loops', x.name] as const)]) {
    if (!LINE_NAME.test(name)) r.diag.error(r.file, `${line}.${kind}.${name}`, 'invalid-name', t('preset.lineNameInvalid'));
    if (seen.has(name)) r.diag.error(r.file, `${line}.${kind}.${name}`, 'duplicate-route', t('preset.routeDuplicate', { name }));
    seen.add(name);
  }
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

/**
 * Each route adds stations the line does not have, in a chain of their own (`broken-route`,
 * `type-not-accepted`), and delivers what its last station delivers (`route-delivers-mismatch`). Its
 * first station enters through the route, chosen by the `route` field (R16): it does not have to
 * receive the product the line splits on, and listing it in `receives` would let the station take
 * any issue in that product.
 */
export function checkRoutes(line: Line, byId: Map<string, Station>, file: string, diag: Diagnostics, checkChain: (ids: string[], field: string) => void): void {
  const last = byId.get(line.stations[line.stations.length - 1]!);
  for (const route of line.routes ?? []) {
    const field = `lines.${line.name}.routes.${route.name}`;
    const twice = route.stations.filter((id) => line.stations.includes(id));
    if (twice.length) diag.error(file, `${field}.stations`, 'broken-route', t('preset.routeStationInLine', { stations: twice.join(', '), line: line.name }));
    if (route.stations.length) checkChain(route.stations, field);
    const end = route.stations.length ? byId.get(route.stations[route.stations.length - 1]!) : last;
    if (end && end.produces !== route.delivers) {
      diag.error(file, `${field}.delivers`, 'route-delivers-mismatch', t('preset.routeDeliversMismatch', { route: route.name, line: line.name, delivers: route.delivers, station: end.id, produces: end.produces }));
    }
  }
}

/**
 * A loop goes from a station of the line back to an earlier one on the same path, which takes what
 * the later one delivers (`broken-loop`). An `early` loop leaves before that delivery, so `to` does not
 * have to receive it, and `from` has to write the comment that carries the route (spec 009 R16).
 */
export function checkLoops(line: Line, byId: Map<string, Station>, file: string, diag: Diagnostics): void {
  for (const loop of line.loops ?? []) {
    const field = `lines.${line.name}.loops.${loop.name}`;
    const [from, to] = [byId.get(loop.from), byId.get(loop.to)];
    const back = linePaths(line).some((p) => p.stations.indexOf(loop.to) >= 0 && p.stations.indexOf(loop.to) < p.stations.indexOf(loop.from));
    if (!back) diag.error(file, field, 'broken-loop', t('preset.loopNotBack', { loop: loop.name, from: loop.from, to: loop.to, line: line.name }));
    else if (loop.early) {
      if (from && !from.writes.includes('add_comment')) diag.error(file, field, 'broken-loop', t('preset.loopEarlyNoComment', { loop: loop.name, from: from.id }));
    } else if (from && to && !to.accepts.includes(from.produces)) {
      diag.error(file, field, 'broken-loop', t('preset.loopNotReceived', { loop: loop.name, from: from.id, produces: from.produces, to: to.id }));
    }
  }
}

/** A product no station delivers or receives: a warning, as it changes nothing in the factory. */
export function warnUnusedProducts(preset: Preset, file: string, diag: Diagnostics): void {
  const used = new Set(preset.stations.flatMap((s) => [s.produces, ...s.accepts]));
  for (const product of preset.states.filter((p) => !used.has(p))) {
    diag.warn(file, `products.${product}`, 'unused-product', t('preset.productUnused', { product }));
  }
}
