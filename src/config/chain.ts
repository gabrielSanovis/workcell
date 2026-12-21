import { t } from '../i18n/index.js';
import type { Line, Preset, Station } from '../preset/model.js';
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
    const stations = line.stations.map((id) => ctx.byId.get(id));
    if (stations.some((s) => s === undefined)) continue;
    checkStart(ctx, line, stations as Station[]);
    checkBackEdges(ctx, line, stations as Station[]);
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
 */
function checkStart(ctx: Ctx, line: Line, stations: Station[]): void {
  const first = stations[0]!;
  if (first.accepts.length === 0) return;
  const inLine = new Set(line.stations);
  const outside = ctx.preset.stations.filter((s) => !inLine.has(s.id) && first.accepts.includes(s.produces));
  const field = lineField(ctx.preset, line);
  if (outside.length === 0) {
    const params = { line: line.name, station: first.id, products: first.accepts.join(', '), origin: ctx.origin.name };
    ctx.diag.error(ctx.file, field, 'product-without-origin', t('preset.chainNoOrigin', params));
    return;
  }
  for (const other of ctx.preset.lines.filter((l) => l !== line)) {
    const from = outside.find((s) => other.stations.includes(s.id));
    if (!from) continue;
    const params = { line: line.name, station: first.id, product: from.produces, other: other.name };
    ctx.diag.error(ctx.file, field, 'implicit-line-dependency', t('preset.chainLineDependency', params));
  }
}

/** `earlier` keeps the product `later` delivers: it receives and delivers that same product. */
function keeps(earlier: Station, later: Station): boolean {
  return earlier.produces === later.produces && earlier.accepts.includes(earlier.produces);
}

/**
 * A station that receives what a later station of the same line delivers takes the issue back. When
 * that product is the line's own, the line never ends in it (`line-without-final-product`); otherwise
 * it is a loop nobody declared (`undeclared-cycle`). A station that receives what it delivers itself
 * (the bug line's `decide`) keeps the product and is not a loop, and neither is a later station that
 * delivers that same product: two checks in a row (`decide`, then `approve`, both `ready → ready`)
 * only keep it.
 */
function checkBackEdges(ctx: Ctx, line: Line, stations: Station[]): void {
  const field = lineField(ctx.preset, line);
  stations.forEach((later, i) => {
    for (const earlier of stations.slice(0, i).filter((s) => s.accepts.includes(later.produces) && s.id !== later.id && !keeps(s, later))) {
      const params = { line: line.name, product: later.produces, earlier: earlier.id, later: later.id };
      if (later.produces === line.delivers) ctx.diag.error(ctx.file, field, 'line-without-final-product', t('preset.chainNoFinalProduct', params));
      else ctx.diag.error(ctx.file, field, 'undeclared-cycle', t('preset.chainCycle', params));
    }
  });
}
