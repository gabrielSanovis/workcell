import { type Locale, t } from '../i18n/index.js';
import type { Engine, Machine, Preset, Station } from '../preset/model.js';
import { parsePresetSource } from '../preset/resolve.js';
import { isSafeRelative } from '../util/paths.js';
import { isRecord, Reader, readLocale, rejectSecrets } from './check.js';
import { type Diagnostics, UNKNOWN_SCHEMA } from './diagnostics.js';
import { FileFormatError, parseYamlText } from './files.js';
import { checkMachineFitsStation, readEngine } from './machine.js';
import { type ExternalTarget, type LocalTarget, readTrackersV1, readTrackersV2, type Targets } from './trackers.js';

export const CONFIG_FILE = 'factory/factory.yaml';
/** Aviso das `schemaVersion` antigas: continuam aceitas até a próxima MAJOR, mas existe a 3 (`workcell migrate`). */
export const SCHEMA_OLD = 'old-schema';
export const SCHEMA_VERSIONS: readonly number[] = [1, 2, 3];
export type SchemaVersion = 1 | 2 | 3;
export const LATEST_SCHEMA: SchemaVersion = 3;

export interface Limits {
  usdPerRun?: number;
  minutesPerRun?: number;
}

export interface FactoryConfig {
  schemaVersion: SchemaVersion;
  name: string;
  /** Idioma das mensagens e dos gerados (`en` quando o arquivo não declara; issue #52). */
  locale: Locale;
  preset: { uses: string };
  /** O destino externo habilitado (nesta versão, um só), que também é a origem das issues. */
  tracker: ExternalTarget;
  /** Todos os destinos externos declarados, habilitados ou não (spec 005). */
  trackers: Record<string, ExternalTarget>;
  /** O board local, que recebe toda escrita antes dos destinos externos. */
  local: LocalTarget;
  /** Per station: the machine, its parameters and the project skills the plant adds on top (issue #84). */
  stations: Record<string, { machine?: string; with: Record<string, unknown>; projectSkills?: string[] }>;
  defaults: { engine?: Engine };
  limits?: Limits & { stations: Record<string, Limits>; enforce: { env?: string; default: boolean } };
}

const ROOT_KEYS = ['schemaVersion', 'name', 'locale', 'preset', 'stations', 'defaults', 'limits'];
/**
 * A chave dos destinos muda na schemaVersion 2: `tracker` (um só) vira `trackers` (um bloco por destino).
 * A 3 tem o mesmo formato da 2; muda só o que a fábrica gera, com os nomes em inglês (src/config/names.ts).
 */
const TARGETS_KEY: Record<number, string> = { 1: 'tracker', 2: 'trackers', 3: 'trackers' };
/** Campos de estrutura: são do preset (blueprint), nunca do projeto (FR-002, FR-002a). */
const STRUCTURE_KEYS = new Set(['routes', 'inspection', 'accepts', 'produces', 'writes', 'issueTypes', 'states', 'params']);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Como mudar as estações, no idioma do processo (função: o idioma só é escolhido em tempo de execução). */
export function changeStructure(): string {
  return t('config.changeStructure');
}

/** Primeira etapa: o formato do arquivo, sem olhar o preset. */
function readRoot(text: string, diag: Diagnostics): { value: unknown } | undefined {
  try {
    return { value: parseYamlText(text, CONFIG_FILE) };
  } catch (e) {
    if (!(e instanceof FileFormatError)) throw e;
    diag.error(CONFIG_FILE, '', 'syntax-error', e.message);
    return undefined;
  }
}

/** Chaves da raiz: a dos destinos depende da versão; `tracker` na 2 ganha uma mensagem própria. */
function checkRootKeys(r: Reader, root: Record<string, unknown>, schemaVersion: SchemaVersion): void {
  if (schemaVersion < LATEST_SCHEMA) r.diag.warn(CONFIG_FILE, 'schemaVersion', SCHEMA_OLD, t(schemaVersion === 1 ? 'config.schemaOld' : 'config.schemaOldNames'));
  rejectStructure(r, root, '');
  if (schemaVersion >= 2 && root.tracker !== undefined) {
    r.diag.error(CONFIG_FILE, 'tracker', 'use-trackers', t('config.useTrackers', { version: schemaVersion }));
  }
  if (schemaVersion >= 2 && root.access !== undefined) {
    r.diag.error(CONFIG_FILE, 'access', 'field-moved', t('config.accessMoved', { version: schemaVersion }));
  }
  const extra = schemaVersion >= 2 ? ['tracker', 'access'] : ['access'];
  r.onlyKeys(withoutStructure(root), '', [...ROOT_KEYS, TARGETS_KEY[schemaVersion]!, ...extra]);
  rejectSecrets(r.diag, CONFIG_FILE, root);
}

export function parseFactoryConfig(text: string, diag: Diagnostics): FactoryConfig | undefined {
  const raw = readRoot(text, diag);
  if (!raw) return undefined;
  const r = new Reader(diag, CONFIG_FILE);
  const root = r.record(raw.value, '');
  if (!root || !readSchema(r, root.schemaVersion)) return undefined;
  const schemaVersion = root.schemaVersion as SchemaVersion;
  const before = diag.errors.length;
  checkRootKeys(r, root, schemaVersion);
  const name = readName(r, root.name);
  const locale = readLocale(r, root.locale);
  const parts = {
    preset: readPresetRef(r, root.preset),
    targets: schemaVersion === 1 ? readTrackersV1(r, root.tracker, readAccessV1(r, root.access)) : readTrackersV2(r, root.trackers),
    stations: readStations(r, root.stations),
    defaults: readDefaults(r, root.defaults),
    limits: readLimits(r, root.limits),
  };
  if (diag.errors.length !== before || !name || !locale || !complete(parts)) return undefined;
  const { limits, targets, ...required } = parts;
  return { schemaVersion, name, locale, ...required, ...targets, ...(limits ? { limits } : {}) };
}

type Parts = Omit<FactoryConfig, 'schemaVersion' | 'name' | 'locale' | keyof Targets> & { targets: Targets };

function complete(parts: { [K in keyof Parts]: Parts[K] | undefined }): parts is Parts {
  return [parts.preset, parts.targets, parts.stations, parts.defaults].every((p) => p !== undefined);
}

function readName(r: Reader, value: unknown): string | undefined {
  const name = r.string(value, 'name');
  if (name === undefined || NAME.test(name)) return name;
  r.diag.error(r.file, 'name', 'invalid-name', t('config.nameInvalid'));
  return undefined;
}

function readSchema(r: Reader, value: unknown): boolean {
  if (value === undefined) {
    r.missing('schemaVersion');
    return false;
  }
  // Só um número inteiro fora da lista é versão desconhecida (saída 4, "atualize"); "2" entre aspas é erro de tipo.
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    r.diag.error(r.file, 'schemaVersion', 'invalid-type', t('config.schemaType', { value: JSON.stringify(value) }));
    return false;
  }
  if (!SCHEMA_VERSIONS.includes(value)) {
    r.diag.error(r.file, 'schemaVersion', UNKNOWN_SCHEMA, t('config.schemaUnknown', { known: SCHEMA_VERSIONS.join(', '), value }));
    return false;
  }
  return true;
}

function rejectStructure(r: Reader, obj: Record<string, unknown>, prefix: string): void {
  for (const key of Object.keys(obj)) {
    if (!STRUCTURE_KEYS.has(key)) continue;
    r.diag.error(r.file, prefix ? `${prefix}.${key}` : key, 'preset-structure', t('config.structureInPreset', { change: changeStructure() }));
  }
}

function withoutStructure(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => !STRUCTURE_KEYS.has(k)));
}

function readPresetRef(r: Reader, value: unknown): FactoryConfig['preset'] | undefined {
  const preset = r.record(value, 'preset');
  if (!preset) return undefined;
  r.onlyKeys(preset, 'preset', ['uses']);
  const uses = r.string(preset.uses, 'preset.uses');
  if (uses !== undefined && !parsePresetSource(uses)) {
    r.diag.error(r.file, 'preset.uses', 'invalid-source', t('config.presetSourceInvalid'));
    return undefined;
  }
  return uses === undefined ? undefined : { uses };
}

/** Tipo de subtarefa: o adaptador usa este nome quando o projeto não traduz `Subtask`. */
export const SUBTASK_TYPE = 'Subtask';
/** Tipo das issues de decisão que a estação mapear cria; sem tradução, `Task`. */
export const DECISION_TYPE = 'Decision';
const DECISION_DEFAULT = 'Task';

/** Nome real do tipo das issues de decisão. */
export function decisionTypeName(config: FactoryConfig): string {
  return config.tracker.issueTypes?.[DECISION_TYPE] ?? DECISION_DEFAULT;
}

/** Nome real do tipo de issue no tracker; sem tradução, vale o nome do preset. */
export function issueTypeName(config: FactoryConfig, type: string): string {
  return config.tracker.issueTypes?.[type] ?? type;
}

/**
 * Status real de um estado da fábrica para as issues de um tipo do preset: o do tipo em
 * `statesByType` ou, sem ele, o geral em `states`. Sem tradução nenhuma, `undefined`.
 */
export function statusName(target: Pick<ExternalTarget, 'states' | 'statesByType'>, state: string, type?: string): string | undefined {
  return (type === undefined ? undefined : target.statesByType?.[type]?.[state]) ?? target.states[state];
}

/**
 * O status de um estado para quem lê a skill: `"Backlog"` e, quando algum dos tipos tem status
 * próprio, `"Backlog"; em Incidente, "Triaged"` (com o nome real do tipo). Um estado que só tem
 * status próprio, e o mesmo em todos os tipos que o traduzem, sai só com ele.
 */
export function statusText(config: FactoryConfig, state: string, types: readonly string[]): string {
  const general = config.tracker.states[state];
  const own = types.flatMap((t) => {
    const status = config.tracker.statesByType?.[t]?.[state];
    return status === undefined || status === general ? [] : [{ type: issueTypeName(config, t), status }];
  });
  if (general === undefined && own.length === 0) return `"${state}"`;
  if (general === undefined && own.every((o) => o.status === own[0]!.status)) return `"${own[0]!.status}"`;
  return [...(general === undefined ? [] : [`"${general}"`]), ...own.map((o) => t('generated.status.byType', { type: o.type, status: o.status }, config.locale))].join('; ');
}

/** Com tradução de tipos, um roteiro cujo tipo não foi traduzido não tem issue no tracker. */
export function isRouteAvailable(config: FactoryConfig, type: string): boolean {
  return config.tracker.issueTypes === undefined || config.tracker.issueTypes[type] !== undefined;
}

function readStations(r: Reader, value: unknown): FactoryConfig['stations'] | undefined {
  const stations = r.record(value ?? {}, 'stations');
  if (!stations) return undefined;
  const out: FactoryConfig['stations'] = {};
  for (const [id, v] of Object.entries(stations)) {
    const field = `stations.${id}`;
    const s = r.record(v ?? {}, field);
    if (!s) continue;
    rejectStructure(r, s, field);
    r.onlyKeys(withoutStructure(s), field, ['machine', 'with', 'projectSkills']);
    const machine = r.string(s.machine, `${field}.machine`, false);
    const params = r.record(s.with ?? {}, `${field}.with`);
    out[id] = { with: params ?? {}, ...(machine ? { machine } : {}), ...readProjectSkills(r, s.projectSkills, `${field}.projectSkills`) };
  }
  return out;
}

/**
 * `projectSkills`: folders of the project's own skills, relative to the project root. The plant owns
 * them, never the preset. Read as written, with a leading `./` and trailing slashes dropped, so the
 * same skill always has the same key in the lockfile; repeated paths count once.
 */
function readProjectSkills(r: Reader, value: unknown, field: string): { projectSkills?: string[] } {
  const list = r.stringList(value, field, false) ?? [];
  const out: string[] = [];
  for (const [i, raw] of list.entries()) {
    const path = normalizeSkillPath(raw);
    if (!isSafeRelative(path)) {
      r.diag.error(r.file, `${field}[${i}]`, 'invalid-path', t('config.projectSkillPath'));
      continue;
    }
    if (!out.includes(path)) out.push(path);
  }
  return out.length ? { projectSkills: out } : {};
}

export function normalizeSkillPath(path: string): string {
  return path.trim().replace(/^(\.\/)+/, '').replace(/\/+$/, '');
}

function readDefaults(r: Reader, value: unknown): FactoryConfig['defaults'] | undefined {
  const d = r.record(value ?? {}, 'defaults');
  if (!d) return undefined;
  r.onlyKeys(d, 'defaults', ['engine']);
  if (d.engine === undefined) return {};
  const engine = readEngine(r, d.engine, 'defaults.engine');
  return engine ? { engine } : undefined;
}

function readLimitPair(r: Reader, obj: Record<string, unknown>, field: string): Limits {
  const usdPerRun = r.positive(obj.usdPerRun, `${field}usdPerRun`, false);
  const minutesPerRun = r.positive(obj.minutesPerRun, `${field}minutesPerRun`, false);
  return { ...(usdPerRun ? { usdPerRun } : {}), ...(minutesPerRun ? { minutesPerRun } : {}) };
}

function readLimits(r: Reader, value: unknown): FactoryConfig['limits'] {
  const l = r.record(value, 'limits', false);
  if (!l) return undefined;
  r.onlyKeys(l, 'limits', ['usdPerRun', 'minutesPerRun', 'stations', 'enforce']);
  const stations: Record<string, Limits> = {};
  for (const [id, v] of Object.entries(r.record(l.stations ?? {}, 'limits.stations') ?? {})) {
    const s = r.record(v, `limits.stations.${id}`);
    if (!s) continue;
    r.onlyKeys(s, `limits.stations.${id}`, ['usdPerRun', 'minutesPerRun']);
    stations[id] = readLimitPair(r, s, `limits.stations.${id}.`);
  }
  return { ...readLimitPair(r, l, 'limits.'), stations, enforce: readEnforce(r, l.enforce) };
}

function readEnforce(r: Reader, value: unknown): { env?: string; default: boolean } {
  const e = r.record(value ?? {}, 'limits.enforce');
  if (!e) return { default: true };
  r.onlyKeys(e, 'limits.enforce', ['env', 'default']);
  const env = r.envName(e.env, 'limits.enforce.env', false);
  const def = r.boolean(e.default, 'limits.enforce.default', false) ?? true;
  return { default: def, ...(env ? { env } : {}) };
}

/** `access.apimKeyEnv` da `schemaVersion` 1: a variável da chave do destino único. */
function readAccessV1(r: Reader, value: unknown): string | undefined {
  const a = r.record(value ?? {}, 'access');
  if (!a) return undefined;
  r.onlyKeys(a, 'access', ['apimKeyEnv']);
  return r.envName(a.apimKeyEnv, 'access.apimKeyEnv', false);
}

/** Estação do preset com a máquina escolhida e os parâmetros já resolvidos. */
export interface StationSetup {
  station: Station;
  machine: Machine;
  engine: Engine;
  params: Record<string, string | number | boolean>;
  /** The plant's project skills for this station, in the order given; loaded after the machine's. */
  projectSkills: string[];
}

/**
 * Segunda etapa: a configuração contra o preset e as máquinas do projeto. Devolve a montagem de
 * cada estação do preset, na ordem do preset.
 */
export function checkAgainstPreset(
  config: FactoryConfig,
  preset: Preset,
  presetLabel: string,
  projectMachines: Machine[],
  diag: Diagnostics,
): StationSetup[] {
  const r = new Reader(diag, CONFIG_FILE);
  const catalog = machineCatalog(preset, projectMachines, diag);
  checkStationIds(config, preset, presetLabel, diag);
  checkStates(config, preset, diag);
  for (const target of Object.values(config.trackers).filter((t) => t.enabled)) checkIssueTypes(target, preset, diag);
  const setups: StationSetup[] = [];
  for (const station of preset.stations) {
    const setup = stationSetup(r, config, station, catalog);
    if (setup) setups.push(setup);
    if (station.deprecated) warnDeprecated(diag, station, config.stations[station.id] !== undefined);
  }
  return setups;
}

function checkStationIds(config: FactoryConfig, preset: Preset, presetLabel: string, diag: Diagnostics): void {
  const byId = new Set(preset.stations.map((s) => s.id));
  for (const id of Object.keys(config.stations)) {
    if (!byId.has(id)) diag.error(CONFIG_FILE, `stations.${id}`, 'unknown-station', t('config.stationNotInPreset', { preset: presetLabel, version: preset.version, change: changeStructure() }));
  }
  for (const id of Object.keys(config.limits?.stations ?? {})) {
    if (!byId.has(id)) diag.error(CONFIG_FILE, `limits.stations.${id}`, 'unknown-station', t('config.limitStationNotInPreset', { preset: presetLabel, version: preset.version }));
  }
}

function machineCatalog(preset: Preset, projectMachines: Machine[], diag: Diagnostics): Map<string, Machine> {
  const catalog = new Map(preset.machines.map((m) => [m.name, m]));
  const stations = new Set(preset.stations.map((s) => s.id));
  for (const m of projectMachines) {
    if (catalog.has(m.name)) {
      diag.error(m.file, '', 'duplicate-machine', t('config.machineDuplicate', { name: m.name }));
      continue;
    }
    if (!stations.has(m.station)) diag.error(m.file, 'station', 'unknown-station', t('config.machineStationUnknown', { station: m.station }));
    if ('pack' in m.tooling && !preset.packs[m.tooling.pack]) {
      diag.error(m.file, 'tooling.pack', 'unknown-pack', t('config.machinePackUnknown', { pack: m.tooling.pack }));
    }
    catalog.set(m.name, m);
  }
  return catalog;
}

function checkIssueTypes(target: ExternalTarget, preset: Preset, diag: Diagnostics): void {
  const map = target.issueTypes;
  if (!map) return;
  const known = [...Object.keys(preset.routes), SUBTASK_TYPE, DECISION_TYPE];
  for (const key of Object.keys(map)) {
    if (!known.includes(key)) {
      diag.error(CONFIG_FILE, `${target.path}.issueTypes.${key}`, 'unknown-type', t('config.issueTypeUnknown', { type: key, known: known.join(', ') }));
    }
  }
  for (const type of Object.keys(preset.routes)) {
    if (map[type] === undefined) {
      diag.warn(CONFIG_FILE, `${target.path}.issueTypes`, 'route-without-type', t('config.routeWithoutType', { type, path: target.path }));
    }
  }
}

function checkUnknownStates(states: Record<string, string>, path: string, preset: Preset, diag: Diagnostics): void {
  for (const key of Object.keys(states)) {
    if (!preset.states.includes(key)) {
      diag.error(CONFIG_FILE, `${path}.states.${key}`, 'unknown-state', t('config.stateUnknown', { state: key, known: preset.states.join(', ') }));
    }
  }
}

/**
 * `statesByType`: só tipos com roteiro no preset, só estados do preset e só tipos com nome real
 * próprio (o board acha o status pelo nome real: dois tipos com o mesmo nome dividiriam o mapa).
 * Um estado que o roteiro do tipo produz e que falta no mapa dele usa o status geral: avisa.
 */
function checkStatesByType(target: ExternalTarget, preset: Preset, diag: Diagnostics): void {
  const known = Object.keys(preset.routes);
  for (const [type, states] of Object.entries(target.statesByType ?? {})) {
    const field = `${target.path}.statesByType.${type}`;
    if (!known.includes(type)) diag.error(CONFIG_FILE, field, 'unknown-type', t('config.issueTypeUnknown', { type, known: known.join(', ') }));
    for (const state of Object.keys(states).filter((s) => !preset.states.includes(s))) {
      diag.error(CONFIG_FILE, `${field}.${state}`, 'unknown-state', t('config.stateUnknown', { state, known: preset.states.join(', ') }));
    }
    checkSharedType(target, known, type, field, diag);
    if (known.includes(type) && isTypeAvailable(target, type)) checkMissingByType(target, preset, type, states, diag);
  }
}

const realTypeName = (target: ExternalTarget, type: string) => target.issueTypes?.[type] ?? type;

/** O board acha o status pelo nome real: o tipo com `statesByType` não pode dividi-lo com outro. */
function checkSharedType(target: ExternalTarget, known: string[], type: string, field: string, diag: Diagnostics): void {
  const all = [...new Set([...known, SUBTASK_TYPE, ...Object.keys(target.issueTypes ?? {})])];
  const name = realTypeName(target, type);
  const shared = all.filter((t) => t !== type && realTypeName(target, t) === name);
  if (shared.length === 0) return;
  diag.error(CONFIG_FILE, field, 'shared-type', t('config.typeShared', { type, name, shared: shared.join(', ') }));
}

/** Estado do roteiro do tipo que falta no mapa dele: usa o status geral, com aviso. */
function checkMissingByType(target: ExternalTarget, preset: Preset, type: string, states: Record<string, string>, diag: Diagnostics): void {
  for (const state of routeStates(preset, type)) {
    const general = target.states[state];
    if (states[state] !== undefined || general === undefined) continue;
    const field = `${target.path}.statesByType.${type}.${state}`;
    diag.warn(CONFIG_FILE, field, 'general-status-for-type', t('config.generalStatusForType', { type: realTypeName(target, type), general, state }));
  }
}

function isTypeAvailable(target: ExternalTarget, type: string): boolean {
  return target.issueTypes === undefined || target.issueTypes[type] !== undefined;
}

/** Os estados que as estações do roteiro de um tipo produzem. */
function routeStates(preset: Preset, type: string): string[] {
  const produces = new Map(preset.stations.map((s) => [s.id, s.produces]));
  return [...new Set((preset.routes[type] ?? []).map((id) => produces.get(id)).filter((s): s is string => s !== undefined))];
}

/** Os tipos cujo roteiro tem uma estação que produz o estado; com `available`, só os de roteiro disponível no destino. */
function typesProducing(target: ExternalTarget, preset: Preset, state: string, available = true): string[] {
  return Object.keys(preset.routes).filter((type) => (!available || isTypeAvailable(target, type)) && routeStates(preset, type).includes(state));
}

/**
 * Todo destino habilitado traduz todo estado que uma estação de roteiro disponível produz: em
 * `states` ou, quando todos esses roteiros têm status próprio, só em `statesByType`. O local tem padrão.
 */
function checkStates(config: FactoryConfig, preset: Preset, diag: Diagnostics): void {
  const produced = [...new Set(preset.stations.map((s) => s.produces))];
  checkUnknownStates(config.local.states, 'trackers.local', preset, diag);
  for (const target of Object.values(config.trackers).filter((t) => t.enabled)) {
    checkUnknownStates(target.states, target.path, preset, diag);
    checkStatesByType(target, preset, diag);
    for (const state of produced) {
      if (target.states[state] !== undefined) continue;
      // Estação fora de roteiro: roda com qualquer tipo, então precisa do status geral.
      const routed = typesProducing(target, preset, state, false).length > 0;
      const types = typesProducing(target, preset, state);
      // Só roteiros indisponíveis produzem o estado (o tipo deles não está em issueTypes): nada a traduzir.
      if (routed && types.every((t) => target.statesByType?.[t]?.[state] !== undefined)) continue;
      diag.error(CONFIG_FILE, `${target.path}.states.${state}`, 'unmapped-state', t('config.stateUntranslated', { tracker: target.type, state }));
    }
  }
}

function stationSetup(r: Reader, config: FactoryConfig, station: Station, catalog: Map<string, Machine>): StationSetup | undefined {
  const field = `stations.${station.id}`;
  const chosen = config.stations[station.id];
  const name = chosen?.machine ?? station.defaultMachine;
  const machine = catalog.get(name);
  if (!machine) {
    r.diag.error(r.file, `${field}.machine`, 'unknown-machine', t('config.machineUnknown', { name }));
    return undefined;
  }
  const before = r.diag.errors.length;
  const choice = machine.origin === 'projeto' ? undefined : { file: CONFIG_FILE, stationField: `${field}.machine`, canField: `${field}.machine` };
  checkMachineFitsStation(machine, station, r.diag, choice);
  const params = readParamValues(r, station, chosen?.with ?? {}, `${field}.with`);
  const engine = engineFor(r, machine, config, field);
  if (r.diag.errors.length !== before || !engine) return undefined;
  return { station, machine, engine, params, projectSkills: projectSkillsOf(config, station.id) };
}

const projectSkillsOf = (config: FactoryConfig, id: string): string[] => config.stations[id]?.projectSkills ?? [];

function engineFor(r: Reader, machine: Machine, config: FactoryConfig, field: string): Engine | undefined {
  const engine = machine.engine ?? config.defaults.engine;
  if (!engine) r.diag.error(r.file, `${field}.machine`, 'missing-engine', t('config.engineMissing', { name: machine.name }));
  return engine;
}

function readParamValues(r: Reader, station: Station, values: Record<string, unknown>, field: string): StationSetup['params'] {
  const out: StationSetup['params'] = Object.fromEntries(Object.entries(station.params).map(([k, p]) => [k, p.default]));
  for (const [key, value] of Object.entries(values)) {
    const param = station.params[key];
    if (!param) {
      const known = Object.keys(station.params);
      const message = known.length ? t('config.paramUnknown', { station: station.id, known: known.join(', ') }) : t('config.paramUnknownNone', { station: station.id });
      r.diag.error(r.file, `${field}.${key}`, 'unknown-parameter', message);
    } else if (typeof value !== param.type || isRecord(value)) {
      r.diag.error(r.file, `${field}.${key}`, 'invalid-type', t('config.paramType', { type: param.type }));
    } else {
      out[key] = value as string | number | boolean;
    }
  }
  return out;
}

function warnDeprecated(diag: Diagnostics, station: Station, configured: boolean): void {
  const d = station.deprecated!;
  const params = { station: station.id, since: d.since, removedIn: d.removedIn, reason: d.reason };
  const message = d.replacedBy ? t('config.stationDeprecatedReplaced', { ...params, replacedBy: d.replacedBy }) : t('config.stationDeprecated', params);
  diag.warn(configured ? CONFIG_FILE : station.file, configured ? `stations.${station.id}` : '', 'deprecated-station', message);
}
