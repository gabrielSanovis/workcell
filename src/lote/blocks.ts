/**
 * The blocks of a pull request's body (spec 009, R8): each station writes only between its own two
 * markers, next to the text of people and of other stations. The forge replaces the body as a whole, so
 * the factory sends everything it read with one block changed.
 */

const MARKER = /<!-- workcell:([a-z0-9-]+):(begin|end) -->/g;

/** Anything a reader could take for a marker, even written another way. */
export const LIKE_A_MARKER = /<!--\s*workcell:/i;

const marker = (station: string, edge: 'begin' | 'end'): string => `<!-- workcell:${station}:${edge} -->`;

/** The body has a marker without its pair, twice, or inside another block: nobody can tell what to replace. */
export class BrokenBlock extends Error {}

/** Where each station's block is, by station: `[start, end)` with the markers. */
export function blocksOf(body: string): Map<string, [number, number]> {
  const found = new Map<string, [number, number]>();
  let open: { station: string; at: number } | undefined;
  for (const m of body.matchAll(MARKER)) {
    const [whole, station = '', edge] = m;
    if (edge === 'begin') {
      if (open || found.has(station)) throw new BrokenBlock(station);
      open = { station, at: m.index };
    } else {
      if (open?.station !== station) throw new BrokenBlock(station);
      found.set(station, [open.at, m.index + whole.length]);
      open = undefined;
    }
  }
  if (open) throw new BrokenBlock(open.station);
  return found;
}

/** The body with the station's block replaced, or added at the end; the rest stays byte for byte. */
export function withBlock(body: string, station: string, text: string): string {
  const block = `${marker(station, 'begin')}\n${text}\n${marker(station, 'end')}`;
  const at = blocksOf(body).get(station);
  if (at) return body.slice(0, at[0]) + block + body.slice(at[1]);
  return body.trim() === '' ? block : `${body}\n\n${block}`;
}

/** The body around the station's block and the text inside it; `undefined` when it has no whole block of the station. */
export function splitBlock(body: string, station: string): { before: string; inside: string; after: string } | undefined {
  let at: [number, number] | undefined;
  try {
    at = blocksOf(body).get(station);
  } catch (e) {
    if (e instanceof BrokenBlock) return undefined;
    throw e;
  }
  const [begin, end] = [marker(station, 'begin'), marker(station, 'end')];
  return at && { before: body.slice(0, at[0]), inside: body.slice(at[0] + begin.length, at[1] - end.length), after: body.slice(at[1]) };
}

/** The stamp of a pull request's body goes in the station's block, before its end; `stamp` is in the target's format. */
export function stampBlock(body: string, station: string, stamp: string): string {
  const block = splitBlock(body, station);
  if (!block) throw new BrokenBlock(station);
  return withBlock(body, station, `${block.inside.trim()}${stamp}`);
}

/** What goes in the block: the approved text, and the commit it delivers. */
export function blockText(text: string, commit: string): string {
  return `${text}\n\nCommit: ${commit}`;
}
