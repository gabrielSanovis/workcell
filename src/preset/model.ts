/** Escritas abstratas que uma estação pode fazer no tracker; o adaptador traduz cada uma. */
export const WRITES = ['update_issue', 'create_issue', 'create_subtask', 'link_issues', 'transition_issue', 'add_comment'] as const;
export type Write = (typeof WRITES)[number];

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export interface Engine {
  model: string;
  effort: Effort;
}

export type Tooling = { pack: string; skill: string } | { local: string };

export interface Machine {
  name: string;
  station: string;
  version: string;
  tooling: Tooling;
  engine?: Engine;
  operator: 'claude-code';
  can: Write[];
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
  writes: Write[];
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
  /** The product of the last station. */
  delivers: string;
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
}
