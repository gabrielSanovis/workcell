import { type FactoryConfig, isRouteAvailable, PRODUCTS_SCHEMA } from '../config/factory-config.js';
import type { FactoryModel } from '../factory.js';
import { tGenerated } from '../i18n/generated.js';
import { type Line, linePaths, type Preset, type Station } from '../preset/model.js';
import type { TextFile } from './skills.js';
import { generatedMd } from './types.js';

/**
 * The plant graph (issue #105, spec 007 R13 to R15): origins → lines → stations → products, built from
 * the plant and the preset. `workcell plan` prints it in Mermaid and gives it in `--json`; from
 * `schemaVersion` 4, `apply` also writes it to `docs/agents/factory-graph.md`.
 */

export const GRAPH_DOC = 'docs/agents/factory-graph.md';

export type GraphNode =
  | { id: string; kind: 'origin'; name: string; target: string; trigger: string }
  | { id: string; kind: 'line'; name: string; type: string; delivers: string; available: boolean }
  | { id: string; kind: 'station'; name: string; line: string }
  | { id: string; kind: 'product'; name: string; final: boolean };

/**
 * `feeds`: the origin brings raw material to the line; `starts`: the line's first station; `delivers`:
 * a station delivers a product; `receives`: the next station of the line takes it; `ends`: the line's
 * final product. With routes (issue #106, spec 007 R18): `route` goes from the station where the line
 * splits to the first station of a route (or to its final product, for a route with no stations), and
 * `loop` from a station back to an earlier one; both, and the `ends` of each route, carry `route`, the
 * value of the product's `route` field that chooses them. A loop that leaves its station before the
 * delivery has `early` (spec 009 R16).
 */
export interface GraphEdge {
  from: string;
  to: string;
  kind: 'feeds' | 'starts' | 'delivers' | 'receives' | 'ends' | 'route' | 'loop';
  route?: string;
  early?: true;
}

export interface PlantGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

const originId = (name: string) => `origin:${name}`;
const lineId = (name: string) => `line:${name}`;
const stationId = (line: string, station: string) => `station:${line}/${station}`;
const productId = (name: string) => `product:${name}`;

/** The graph of the plant: every line of the preset, the products its stations deliver, in the preset's order. */
export function buildGraph(config: Pick<FactoryConfig, 'origin' | 'tracker'>, preset: Pick<Preset, 'lines' | 'stations' | 'states'>): PlantGraph {
  const byId = new Map(preset.stations.map((s) => [s.id, s]));
  const { origin } = config;
  const nodes: GraphNode[] = [{ id: originId(origin.name), kind: 'origin', name: origin.name, target: origin.target, trigger: origin.trigger }];
  const edges: GraphEdge[] = [];
  for (const line of preset.lines) {
    const available = isRouteAvailable(config, line.type);
    nodes.push({ id: lineId(line.name), kind: 'line', name: line.name, type: line.type, delivers: line.delivers, available });
    if (available) edges.push({ from: originId(origin.name), to: lineId(line.name), kind: 'feeds' });
    lineGraph(line, byId, nodes, edges);
  }
  const used = new Set(edges.filter((e) => e.kind === 'delivers').map((e) => e.to));
  const finals = new Set(preset.lines.flatMap((l) => linePaths(l).map((p) => p.delivers)));
  for (const product of preset.states.filter((p) => used.has(productId(p)))) {
    nodes.push({ id: productId(product), kind: 'product', name: product, final: finals.has(product) });
  }
  return { nodes, edges };
}

/** One line: its stations, then each route after the split and each loop back. A station two routes share is one node. */
function lineGraph(line: Line, byId: Map<string, Station>, nodes: GraphNode[], edges: GraphEdge[]): void {
  const seen = new Set(edges.map(edgeKey));
  const add = (e: GraphEdge) => {
    if (!seen.has(edgeKey(e))) edges.push(e);
    seen.add(edgeKey(e));
  };
  const station = (id: string) => stationId(line.name, id);
  chain(line, line.stations, byId, nodes, add, { from: lineId(line.name), kind: 'starts' });
  const split = station(line.stations[line.stations.length - 1]!);
  for (const route of line.routes ?? []) {
    const [first] = route.stations;
    add({ from: split, to: first === undefined ? productId(route.delivers) : station(first), kind: 'route', route: route.name });
    chain(line, route.stations, byId, nodes, add);
    add({ from: lineId(line.name), to: productId(route.delivers), kind: 'ends', route: route.name });
  }
  if (!line.routes?.length) add({ from: lineId(line.name), to: productId(line.delivers), kind: 'ends' });
  for (const loop of line.loops ?? []) add({ from: station(loop.from), to: station(loop.to), kind: 'loop', route: loop.name, ...(loop.early ? { early: true } : {}) });
}

const edgeKey = (e: GraphEdge) => `${e.from} ${e.kind} ${e.to} ${e.route ?? ''}`;

/**
 * Stations in a row, each delivering its product to the next one. The first one comes from `start`
 * (the line's `starts`), or, for a route, from the `route` edge already drawn.
 */
function chain(line: Line, ids: string[], byId: Map<string, Station>, nodes: GraphNode[], add: (e: GraphEdge) => void, start?: Pick<GraphEdge, 'from' | 'kind'>): void {
  let previous: string | undefined;
  ids.forEach((id, i) => {
    const node = stationId(line.name, id);
    const product = byId.get(id)?.produces ?? '';
    if (!nodes.some((n) => n.id === node)) nodes.push({ id: node, kind: 'station', name: id, line: line.name });
    if (i > 0) add({ from: productId(previous!), to: node, kind: 'receives' });
    else if (start) add({ ...start, to: node });
    add({ from: node, to: productId(product), kind: 'delivers' });
    previous = product;
  });
}

const PREFIX: Record<string, string> = { origin: 'o', line: 'l', station: 's', product: 'p' };

/**
 * A Mermaid id: a letter for the kind, then the names, with every character outside [A-Za-z0-9]
 * written as `_` and its code point in six hex digits, and `__` between the line and the station.
 * The escape has a fixed width and never gives `__`, so two nodes never get the same id.
 */
function mermaidId(id: string): string {
  const at = id.indexOf(':');
  const escape = (c: string) => `_${c.codePointAt(0)!.toString(16).padStart(6, '0')}`;
  const names = id.slice(at + 1).split('/').map((n) => n.replace(/[^A-Za-z0-9]/gu, escape));
  return `${PREFIX[id.slice(0, at)]}_${names.join('__')}`;
}

/** An edge label: the route's name, which the preset keeps to `[a-z0-9-]`. */
const routeLabel = (name: string) => name.replace(/[^a-z0-9-]/g, '');
const label = (text: string) => `"${text.replace(/"/g, '#quot;')}"`;
/** An `early` loop says so after its name; the quotes let the label have parentheses. */
const loopLabel = (e: GraphEdge) => (e.early ? label(`${routeLabel(e.route!)} (early)`) : routeLabel(e.route!));

function nodeLine(node: GraphNode): string {
  const id = mermaidId(node.id);
  if (node.kind === 'origin') return `  ${id}([${label(`${node.name} · ${node.trigger}`)}])`;
  if (node.kind === 'product') return `  ${id}[/${label(node.name)}/]`;
  return `  ${id}[${label(node.name)}]`;
}

/** Each line is a subgraph with its stations; the products sit between the lines, shared by them. */
function lineBlocks(graph: PlantGraph): string[] {
  return graph.nodes.flatMap((line) => {
    if (line.kind !== 'line') return [];
    const stations = graph.nodes.filter((n) => n.kind === 'station' && n.line === line.name);
    return [`  subgraph ${mermaidId(line.id)} [${label(`${line.name} · ${line.type}`)}]`, ...stations.map((s) => `  ${nodeLine(s)}`), '  end'];
  });
}

/**
 * The edges Mermaid draws: the origin goes straight to the first station of each line it feeds (an
 * edge into a subgraph's own node is not drawn well), then each station's product and the station
 * that takes it; a route is an arrow labelled with its name, a loop a dotted one. `starts` and `ends`
 * stay in the `--json`.
 */
function mermaidEdges(graph: PlantGraph): string[] {
  const first = new Map(graph.edges.filter((e) => e.kind === 'starts').map((e) => [e.from, e.to]));
  return graph.edges.flatMap((e) => {
    if (e.kind === 'feeds') return [`  ${mermaidId(e.from)} --> ${mermaidId(first.get(e.to)!)}`];
    if (e.kind === 'delivers' || e.kind === 'receives') return [`  ${mermaidId(e.from)} --> ${mermaidId(e.to)}`];
    if (e.kind === 'route') return [`  ${mermaidId(e.from)} -->|${routeLabel(e.route!)}| ${mermaidId(e.to)}`];
    if (e.kind === 'loop') return [`  ${mermaidId(e.from)} -.->|${loopLabel(e)}| ${mermaidId(e.to)}`];
    return [];
  });
}

/** Final products in a thick border; lines no issue type of the target can take, dashed. */
function classes(graph: PlantGraph): string[] {
  const finals = graph.nodes.filter((n) => n.kind === 'product' && n.final).map((n) => mermaidId(n.id));
  const unavailable = graph.nodes.filter((n) => n.kind === 'line' && !n.available).map((n) => mermaidId(n.id));
  return [
    ...(finals.length ? ['  classDef final stroke-width:3px', `  class ${finals.join(',')} final`] : []),
    ...(unavailable.length ? ['  classDef unavailable stroke-dasharray:5 5', `  class ${unavailable.join(',')} unavailable`] : []),
  ];
}

/** The graph in Mermaid (`flowchart LR`), with a final newline. */
export function graphMermaid(graph: PlantGraph): string {
  const outside = graph.nodes.filter((n) => n.kind === 'origin' || n.kind === 'product').map(nodeLine);
  return [`flowchart LR`, ...outside, ...lineBlocks(graph), ...mermaidEdges(graph), ...classes(graph)].join('\n') + '\n';
}

/** `docs/agents/factory-graph.md`, only for a plant on `schemaVersion` 4 (R14): the older ones keep their files. */
export function generateGraphDoc(model: FactoryModel): TextFile[] {
  const { config, preset } = model;
  if (config.schemaVersion !== PRODUCTS_SCHEMA) return [];
  const mermaid = graphMermaid(buildGraph(config, preset));
  return [{ path: GRAPH_DOC, content: tGenerated('generated.graph.doc', { generatedMd: generatedMd(config.locale), factory: config.name, mermaid }, config.locale) }];
}
