import type { PresetAdapter } from './adapters.js';

/** Escritas abstratas que uma estação pode fazer no tracker; o adaptador traduz cada uma. */
export const WRITES = ['update_issue', 'create_issue', 'create_subtask', 'link_issues', 'transition_issue', 'add_comment'] as const;
export type Write = (typeof WRITES)[number];

/** The operations of a forge that an adapter maps (spec 009, data-model.md, "Kind `forge`"). */
export const FORGE_WRITES = ['open_pull_request', 'update_pull_request', 'submit_review', 'reply_review_comment', 'pull_request_comment', 'merge'] as const;
export type ForgeWrite = (typeof FORGE_WRITES)[number];

/** The git operations of a forge: the engine's, the same for every forge (`engine-operation`, 009 FR-004). */
export const ENGINE_OPERATIONS = ['start_branch', 'commit', 'push_branch'] as const;
export type EngineOperation = (typeof ENGINE_OPERATIONS)[number];

/** Everything a station can write: an operation belongs to one kind of target only, so the list is flat. */
export const OPERATIONS = [...WRITES, ...ENGINE_OPERATIONS, ...FORGE_WRITES] as const;
export type Operation = (typeof OPERATIONS)[number];

const among =
  <T extends string>(names: readonly T[]) =>
  (op: string): op is T =>
    (names as readonly string[]).includes(op);
export const isTrackerWrite = among(WRITES);
export const isForgeWrite = among(FORGE_WRITES);
export const isEngineOperation = among(ENGINE_OPERATIONS);

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export interface Engine {
  model: string;
  effort: Effort;
}

/** A skill of a pack, one of the project (`local`), or one the preset brings in its `skills/` folder (`preset`). */
export type Tooling = { pack: string; skill: string } | { local: string } | { preset: string };

export interface Machine {
  name: string;
  station: string;
  version: string;
  /** The skills the machine follows, in order; absent in a machine that is only its own text. */
  tooling?: Tooling[];
  engine?: Engine;
  operator: 'claude-code';
  can: Operation[];
  body: string;
  /** De onde veio: o catálogo do preset ou `factory/machines/` do projeto. */
  origin: 'preset' | 'projeto';
  file: string;
}

export type ParamType = 'string' | 'number' | 'boolean';

export interface Param {
  type: ParamType;
  default: string | number | boolean;
  description?: string;
}

export interface Deprecation {
  since: string;
  removedIn: string;
  replacedBy?: string;
  reason: string;
}

export interface Station {
  id: string;
  title: string;
  issueTypes: string[];
  /**
   * Products the issue can be in when the station takes it (`receives` in `presetSchema` 2, `accepts`
   * in 1); empty = an issue with no factory product yet.
   */
  accepts: string[];
  /** The product the station delivers (`delivers` in `presetSchema` 2, `produces` in 1). */
  produces: string;
  writes: Operation[];
  defaultMachine: string;
  params: Record<string, Param>;
  inspection: { maxReturns: number; checks: string[] };
  deprecated?: Deprecation;
  body: string;
  file: string;
}

export interface PackSource {
  source: string;
  ref: string;
  /** Skills citadas no texto que não devem ser copiadas (ex.: a de setup, que o adaptador substitui). */
  exclude: string[];
}

/**
 * A line (spec 007): the chain of stations that takes one issue type to a final product. In
 * `presetSchema` 1 each route is a line named after its type in lower case (`Story` → `story`).
 */
export interface Line {
  name: string;
  /** The issue type the line takes. */
  type: string;
  stations: string[];
  /** The product of the last station (with `routes`, the product where the line splits). */
  delivers: string;
  /**
   * Where the line goes after its last station, chosen by the `route` field of the product that
   * station delivers (issue #106, spec 007 R16). Absent: the line ends at its last station.
   */
  routes?: Route[];
  /** Declared ways back to an earlier station, chosen by the same field (R17). */
  loops?: Loop[];
}

/** A route of a line: the stations it adds after the split (none: the line ends there) and its final product. */
export interface Route {
  name: string;
  stations: string[];
  delivers: string;
}

/** A declared way back: after `from`, the issue can go back to `to`, an earlier station of the line. */
export interface Loop {
  name: string;
  from: string;
  to: string;
  /**
   * `from` leaves without delivering (spec 009 R16): its batch has only comments, the issue keeps the
   * product it had, and `to` takes it because of that comment. Absent: the loop starts after the delivery.
   */
  early?: true;
}

/** One way an issue can go through a line, from its first station to a final product. */
export interface LinePath {
  /** The route taken after the split; absent on a line without routes. */
  route?: string;
  stations: string[];
  delivers: string;
}

/** Every path of a line: the line itself, or the line followed by each of its routes. */
export function linePaths(line: Line): LinePath[] {
  if (!line.routes?.length) return [{ stations: line.stations, delivers: line.delivers }];
  return line.routes.map((r) => ({ route: r.name, stations: [...line.stations, ...r.stations], delivers: r.delivers }));
}

/** Every station of a line, its routes included, once, in order. */
export function lineStations(line: Line): string[] {
  return [...new Set(linePaths(line).flatMap((p) => p.stations))];
}

export const PRESET_SCHEMAS = [1, 2] as const;
export type PresetSchema = (typeof PRESET_SCHEMAS)[number];

/**
 * The preset, read into one model whatever its `presetSchema` (spec 007 R8): `states` are the
 * products in board order and `routes` the lines by issue type, as the generators read them.
 */
export interface Preset {
  dir: string;
  presetSchema: PresetSchema;
  name: string;
  version: string;
  motor: string;
  /** The products, in the order of the board columns (`products` in 2, `states` in 1). */
  states: string[];
  /** Product → its description (`presetSchema` 2 only). */
  descriptions: Record<string, string>;
  /** Issue type → the stations of its line. */
  routes: Record<string, string[]>;
  lines: Line[];
  packs: Record<string, PackSource>;
  prices: Record<string, { input: number; output: number }>;
  stations: Station[];
  machines: Machine[];
  /** The preset's own adapters (spec 008): each one read, or with the problem found in it. */
  adapters: PresetAdapter[];
}
