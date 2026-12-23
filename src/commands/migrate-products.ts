import { isMap, parseDocument, type Pair, type YAMLMap } from 'yaml';
import { PRODUCTS_SCHEMA } from '../config/schema-version.js';
import { LOCAL } from '../config/trackers.js';
import { t } from '../i18n/index.js';
import { type Adapters, getFormat } from '../tracker/registry.js';
import { applyEdits, type Edit, eolOf, keyOf, lineStart, MigrateError, pairEnd, rangeOf, replaceRange, rootPair } from './yaml-edit.js';

/**
 * The step of `workcell migrate` from `schemaVersion` 3 to 4 (docs/specs/007-plant-products/contracts/cli.md):
 * `trackers` becomes `targets`, the states leave the target blocks for `products`, `source` goes and the
 * enabled external target becomes the single origin. Everything else in the file stays as it was.
 */

/** The keys that leave a target block (spec 007 R3). */
const MOVED = ['states', 'statesByType', 'source'];
const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** A target block as v3 wrote it: what moves to the products, and the edits that take it out. */
interface Block {
  name: string;
  type: string;
  enabled: boolean;
  states: Record<string, string>;
  statesByType: Record<string, Record<string, string>>;
}

interface Place {
  value?: string;
  byType: Record<string, string>;
}

type Places = Map<string, Map<string, Place>>;

const textMap = (value: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries(isRecordLike(value) ? value : {}).map(([k, v]) => [k, String(v)]));
const isRecordLike = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readBlock(pair: Pair): Block {
  const name = keyOf(pair);
  const value = isMap(pair.value) ? (pair.value.toJSON() as Record<string, unknown>) : {};
  const byType = isRecordLike(value.statesByType) ? value.statesByType : {};
  return {
    name,
    type: name === LOCAL ? LOCAL : typeof value.type === 'string' ? value.type : name,
    enabled: value.enabled !== false,
    states: textMap(value.states),
    statesByType: Object.fromEntries(Object.entries(byType).map(([type, states]) => [type, textMap(states)])),
  };
}

/** Takes `states`, `statesByType` and `source` out of a block map, keeping its other lines and comments. */
function blockEdits(text: string, pair: Pair): Edit[] {
  const map = pair.value;
  if (!isMap(map)) return [];
  const moved = map.items.filter((p) => MOVED.includes(keyOf(p)));
  if (moved.length === 0) return [];
  if (map.flow || moved.length === map.items.length) return [flowEdit(text, pair, map)];
  return moved.map((p) => {
    const start = lineStart(text, rangeOf(p.key).start);
    const end = pairEnd(text, p);
    return { at: start, apply: (s: string) => s.slice(0, start) + s.slice(end) };
  });
}

/**
 * A flow map (`local: { states: {...} }`), or a block that would be left empty: rewritten as a flow map
 * with the keys that stay, in their order (`local: {}` when none does).
 */
function flowEdit(text: string, pair: Pair, map: YAMLMap): Edit {
  const kept = map.items.filter((p) => !MOVED.includes(keyOf(p))).map((p) => text.slice(rangeOf(p.key).start, rangeOf(p.value).end));
  const flow = kept.length ? `{ ${kept.join(', ')} }` : '{}';
  const range = rangeOf(map);
  if (map.flow) return { at: range.start, apply: (s) => replaceRange(s, range, flow) };
  // Block map: from the colon after the key to the end of the block, so the key line reads `local: {}`.
  const colon = text.indexOf(':', rangeOf(pair.key).end);
  const end = pairEnd(text, pair);
  return { at: colon, apply: (s) => s.slice(0, colon) + `: ${flow}${eolOf(s)}` + s.slice(end) };
}

/**
 * A state of a disabled target that the preset no longer has. In 3 only the enabled targets are
 * checked against the preset, so such a state is valid there; in 4 every product is (`unknown-product`).
 * Known only when the preset's order is.
 */
const obsolete = (block: Block, product: string, order: readonly string[]): boolean => !block.enabled && order.length > 0 && !order.includes(product);

/** Product → target → its place, with the products in the preset's order when it is known. */
function placesOf(blocks: Block[], order: readonly string[], dropped: Set<string>): Places {
  const places: Places = new Map();
  // A left-out state is written into a place nobody keeps.
  const add = (block: Block, product: string): Place => {
    if (!obsolete(block, product, order)) return place(product, block.name);
    dropped.add(`${product} (${block.name})`);
    return { byType: {} };
  };
  const place = (product: string, target: string): Place => {
    const lives = places.get(product) ?? places.set(product, new Map()).get(product)!;
    return lives.get(target) ?? lives.set(target, { byType: {} }).get(target)!;
  };
  for (const product of order) places.set(product, new Map());
  // The external targets first, in the file's order, then the board.
  for (const block of [...blocks.filter((b) => b.name !== LOCAL), ...blocks.filter((b) => b.name === LOCAL)]) {
    for (const [product, value] of Object.entries(block.states)) add(block, product).value = value;
    for (const [type, states] of Object.entries(block.statesByType)) {
      for (const [product, value] of Object.entries(states)) add(block, product).byType[type] = value;
    }
  }
  return new Map([...places].filter(([, lives]) => lives.size > 0));
}

const key = (k: string): string => (PLAIN_KEY.test(k) ? k : JSON.stringify(k));

function placeText(word: string, place: Place): string {
  const byType = Object.entries(place.byType).map(([type, value]) => `${key(type)}: ${JSON.stringify(value)}`);
  const parts = [...(place.value === undefined ? [] : [`${word}: ${JSON.stringify(place.value)}`]), ...(byType.length ? [`byType: { ${byType.join(', ')} }`] : [])];
  return `{ ${parts.join(', ')} }`;
}

/** The `origins` and `products` blocks, indented as the targets block is. */
function newBlocks(blocks: Block[], origin: Block, places: Places, pad: string, eol: string, adapters: Adapters): string {
  const types = new Map(blocks.map((b) => [b.name, b.type]));
  const lines = ['origins:', `${pad}${key(origin.name)}: { target: ${key(origin.name)}, trigger: manual }`];
  if (places.size > 0) lines.push('', 'products:');
  for (const [product, lives] of places) {
    lines.push(`${pad}${key(product)}:`, `${pad}${pad}lives:`);
    for (const [target, place] of lives) lines.push(`${pad}${pad}${pad}${key(target)}: ${placeText(getFormat(types.get(target)!, adapters)?.place ?? 'status', place)}`);
  }
  return lines.map((l) => l + eol).join('');
}

/** Right after the targets block: a blank line, `origins`, `products`, and a blank line before what follows. */
function insertEdit(text: string, trackers: Pair, content: string): Edit {
  const at = pairEnd(text, trackers);
  const eol = eolOf(text);
  const before = text[at - 1] === '\n' ? eol : eol + eol;
  return { at, apply: (s) => s.slice(0, at) + before + content + (at < s.length && s[at] !== '\r' && s[at] !== '\n' ? eol : '') + s.slice(at) };
}

function originOf(blocks: Block[]): Block {
  const enabled = blocks.filter((b) => b.name !== LOCAL && b.enabled);
  if (enabled.length !== 1) throw new MigrateError(t('migrate.noOrigin'));
  return enabled[0]!;
}

export interface ProductsMigration {
  text: string;
  /** States of disabled targets left out because the preset no longer has them, as `product (target)`. */
  dropped: string[];
}

/**
 * The plant in 3 → 4. `order` is the preset's products, when the preset can be read without the
 * network; without it, the products come in the order the file first names them. `adapters` are that
 * preset's own, for the word of a place in their targets; without them it is `status`.
 */
export function migrateToProducts(text: string, order: readonly string[] = [], adapters: Adapters = {}): ProductsMigration {
  const doc = parseDocument(text);
  const version = rootPair(doc, 'schemaVersion')!;
  const trackers = rootPair(doc, 'trackers');
  if (!trackers || !isMap(trackers.value) || trackers.value.flow) throw new MigrateError(t('migrate.trackersFlow'));
  const items = trackers.value.items;
  const blocks = items.map(readBlock);
  const origin = originOf(blocks);
  const first = items[0]!;
  const pad = ' '.repeat(Math.max(2, rangeOf(first.key).start - lineStart(text, rangeOf(first.key).start)));
  const dropped = new Set<string>();
  const content = newBlocks(blocks, origin, placesOf(blocks, order, dropped), pad, eolOf(text), adapters);
  const edits: Edit[] = [
    { at: rangeOf(version.value).start, apply: (s) => replaceRange(s, rangeOf(version.value), String(PRODUCTS_SCHEMA)) },
    { at: rangeOf(trackers.key).start, apply: (s) => replaceRange(s, rangeOf(trackers.key), 'targets') },
    ...items.flatMap((p) => blockEdits(text, p)),
    insertEdit(text, trackers, content),
  ];
  return { text: applyEdits(text, edits), dropped: [...dropped] };
}

