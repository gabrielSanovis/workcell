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

/** What goes in the block: the approved text, and the commit it delivers. */
export function blockText(text: string, commit: string): string {
  return `${text}\n\nCommit: ${commit}`;
}
