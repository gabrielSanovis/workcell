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
  /** Estados em que a issue pode entrar; vazio = issue ainda sem estado da fábrica. */
  accepts: string[];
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

export interface Preset {
  dir: string;
  presetSchema: 1;
  name: string;
  version: string;
  motor: string;
  states: string[];
  routes: Record<string, string[]>;
  packs: Record<string, PackSource>;
  prices: Record<string, { input: number; output: number }>;
  stations: Station[];
  machines: Machine[];
}
