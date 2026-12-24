import { t } from '../i18n/index.js';
import { type Line, type LinePath, linePaths, lineStations, type Preset, type Station } from '../preset/model.js';
import type { Diagnostics } from './diagnostics.js';
import type { Origin } from './products.js';

/**
 * The chain of the plant (issue #105, spec 007 R12): each line starts with the raw material its origin
 * brings, each station takes what the one before it delivers, the line ends in its final product, and
 * nothing goes back or crosses to another line without a declaration. The preset already checks each
 * pair of stations (`broken-route`) and the line's `delivers` (`line-delivers-mismatch`); these are the
 * rules that look at a line as a whole. Only a plant on `schemaVersion` 4 gets them, so a factory that
 * did not migrate keeps the `validate` it had.
 */

interface Ctx {
  preset: Preset;
  origin: Origin;
  file: string;
  diag: Diagnostics;
  byId: Map<string, Station>;
}

export function checkChain(preset: Preset, origin: Origin, presetLabel: string, diag: Diagnostics): void {
  const ctx: Ctx = { preset, origin, file: `${presetLabel}/preset.yaml`, diag, byId: new Map(preset.stations.map((s) => [s.id, s])) };
  for (const line of preset.lines) {
    if (lineStations(line).some((id) => !ctx.byId.has(id))) continue;
    checkStart(ctx, line, ctx.byId.get(line.stations[0]!)!);
    checkBackEdges(ctx, line);
  }
}

/** Where the line shows in the preset: `routes.<Type>` in `presetSchema` 1, `lines.<name>` in 2. */
function lineField(preset: Preset, line: Line): string {
  return preset.presetSchema === 1 ? `routes.${line.type}` : `lines.${line.name}`;
}

/**
 * The first station takes the origin's raw material (an issue with no product yet, `receives: []`).
 * One that receives products needs them from outside the line: from a station outside every line,
 * which a person runs on any issue, or from another line, which is a dependency between lines that
 * this version cannot declare (`implicit-line-dependency`). With neither, nothing starts the line
 * (`product-without-origin`).
 *
 * A product that only a declared loop brings back to the first station needs no source: the issue
 * enters new, and comes in that product on the way back (spec 009 R14, `implement` receiving
 * `review-report`). An `early` loop brings no product, so it does not count.
 */
function checkStart(ctx: Ctx, line: Line, first: Station): void {
  if (first.accepts.length === 0) return;
  const looped = new Set((line.loops ?? []).filter((l) => l.to === first.id && !l.early).map((l) => ctx.byId.get(l.from)!.produces));
  const needed = first.accepts.filter((p) => !looped.has(p));
  const inLine = new Set(lineStations(line));
  const outside = ctx.preset.stations.filter((s) => !inLine.has(s.id) && first.accepts.includes(s.produces));
  const field = lineField(ctx.preset, line);
  if (outside.length === 0) {
    if (needed.length === 0) return;
    const params = { line: line.name, station: first.id, products: needed.join(', '), origin: ctx.origin.name };
    ctx.diag.error(ctx.file, field, 'product-without-origin', t('preset.chainNoOrigin', params));
    return;
  }
  for (const other of ctx.preset.lines.filter((l) => l !== line)) {
    const from = outside.find((s) => lineStations(other).includes(s.id));
    if (!from) continue;
    const params = { line: line.name, station: first.id, product: from.produces, other: other.name };
    ctx.diag.error(ctx.file, field, 'implicit-line-dependency', t('preset.chainLineDependency', params));
  }
}

/**
 * Both stations keep the same product: each receives and delivers it (`decide`, then `approve`, both
 * `ready → ready`). A later station that makes the product out of another one (`tickets`,
 * `specified → ready`) does not: an earlier station that keeps it would take the issue again.
 */
function keeps(earlier: Station, later: Station): boolean {
  const own = (s: Station) => s.accepts.includes(s.produces);
  return earlier.produces === later.produces && own(earlier) && own(later);
}

/**
 * A station that receives what a later station of the same path delivers takes the issue back. When
 * that product is the path's final one, the line (`line-without-final-product`) or the route
 * (`route-without-final-product`) never ends in it; otherwise it is a loop nobody declared
 * (`undeclared-cycle`). Not a way back:
 * - a station that receives what it delivers itself (the bug line's `decide`) keeps the product, and
 *   two such stations in a row with the same product (`decide`, then `approve`) only keep it;
 * - a loop declared under `loops` (R17), unless it is `early`: that one leaves before the delivery, so
 *   it does not explain why the earlier station receives the product (spec 009 R16).
 * A route's first station enters through the route (R16), so it needs no product of the line in
 * `receives`; one that lists the split product could take the issue again once the route delivers
 * it, and is reported. A back edge shared by two routes is reported once.
 */
function checkBackEdges(ctx: Ctx, line: Line): void {
  const field = lineField(ctx.preset, line);
  const reported = new Set<string>();
  for (const path of linePaths(line)) {
    const stations = path.stations.map((id) => ctx.byId.get(id)!);
    stations.forEach((later, i) => {
      for (const earlier of stations.slice(0, i).filter((s) => isBackEdge(line, s, later) && !reported.has(`${s.id}>${later.id}`))) {
        reported.add(`${earlier.id}>${later.id}`);
        reportBackEdge(ctx, field, line, path, earlier, later);
      }
    });
  }
  checkOtherRoutes(ctx, line, reported);
}

/**
 * A route ends in its final product only if no station of another route of the line takes that
 * product on: one that does would pick up an issue that already ended (R18). The first station of
 * `full` receiving `refined` takes an issue the route `quick` ended in `refined`.
 */
function checkOtherRoutes(ctx: Ctx, line: Line, reported: Set<string>): void {
  const field = lineField(ctx.preset, line);
  for (const path of linePaths(line).filter((p) => p.route !== undefined)) {
    const later = ctx.byId.get(path.stations[path.stations.length - 1]!)!;
    const others = lineStations(line).filter((id) => !path.stations.includes(id)).map((id) => ctx.byId.get(id)!);
    for (const earlier of others.filter((s) => s.accepts.includes(path.delivers) && s.produces !== path.delivers && !reported.has(`${s.id}>${later.id}`))) {
      reported.add(`${earlier.id}>${later.id}`);
      reportBackEdge(ctx, field, line, path, earlier, later);
    }
  }
}

function isBackEdge(line: Line, earlier: Station, later: Station): boolean {
  if (!earlier.accepts.includes(later.produces) || earlier.id === later.id || keeps(earlier, later)) return false;
  return !line.loops?.some((l) => !l.early && l.from === later.id && l.to === earlier.id);
}

function reportBackEdge(ctx: Ctx, field: string, line: Line, path: LinePath, earlier: Station, later: Station): void {
  const params = { line: line.name, route: path.route ?? '', product: later.produces, earlier: earlier.id, later: later.id };
  if (later.produces !== path.delivers) ctx.diag.error(ctx.file, field, 'undeclared-cycle', t('preset.chainCycle', params));
  else if (path.route === undefined) ctx.diag.error(ctx.file, field, 'line-without-final-product', t('preset.chainNoFinalProduct', params));
  else ctx.diag.error(ctx.file, `${field}.routes.${path.route}`, 'route-without-final-product', t('preset.chainRouteNoFinalProduct', params));
}
