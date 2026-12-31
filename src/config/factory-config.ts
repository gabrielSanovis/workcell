import { type Locale, t } from '../i18n/index.js';
import { type Engine, lineStations, type Machine, type Preset, type Station } from '../preset/model.js';
import { parsePresetSource } from '../preset/resolve.js';
import { getFormat } from '../tracker/registry.js';
import { isSafeRelative } from '../util/paths.js';
import { isRecord, Reader, readLocale, rejectSecrets } from './check.js';
import { type Diagnostics, UNKNOWN_SCHEMA } from './diagnostics.js';
import { FileFormatError, parseYamlText } from './files.js';
import { checkChain } from './chain.js';
import { readEnvironment, type StationEnvironment } from './environment.js';
import { checkMachineFitsStation, readEngine, toolingField } from './machine.js';
import { LATEST_SCHEMA, PRODUCTS_SCHEMA, SCHEMA_VERSIONS, type SchemaVersion } from './schema-version.js';
import { type Origin, originOf, readOrigins, readProducts } from './products.js';
import { checkForgeAdapters, checkOperations, checkPlaceWrites, checkTargetAdapters } from './target-adapters.js';
import { adaptersOf } from '../preset/adapters.js';
import { type ForgeTarget, type PlantTargets as ReadTargets, readPlantTargets } from './forge.js';
import { type ExternalTarget, type LocalTarget, readTrackersV1, readTrackersV2 } from './trackers.js';

export const CONFIG_FILE = 'factory/factory.yaml';
/** Aviso das `schemaVersion` antigas: continuam aceitas até a próxima MAJOR, mas existe a 4 (`workcell migrate`). */
export const SCHEMA_OLD = 'old-schema';
export { LATEST_SCHEMA, PRODUCTS_SCHEMA, SCHEMA_VERSIONS, type SchemaVersion };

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
  /** The forges declared and the enabled one (spec 009); a plant without a forge has neither. */
  forges?: Record<string, ForgeTarget>;
  forge?: ForgeTarget;
  /** O board local, que recebe toda escrita antes dos destinos externos. */
  local: LocalTarget;
  /** Where raw material comes from: `origins` in 4; the enabled external target before it (spec 007 R7). */
  origin: Origin;
  /** The product names the plant gives a place, as written (`schemaVersion` 4 only). */
  products?: string[];
  /** Per station: the machine, its parameters and the project skills the plant adds on top (issue #84). */
  stations: Record<string, { machine?: string; with: Record<string, unknown>; projectSkills?: string[]; environment?: StationEnvironment }>;
  defaults: { engine?: Engine };
  limits?: Limits & { stations: Record<string, Limits>; enforce: { env?: string; default: boolean } };
}

const ROOT_KEYS = ['schemaVersion', 'name', 'locale', 'preset', 'stations', 'defaults', 'limits'];
/**
 * A chave dos destinos muda na schemaVersion 2: `tracker` (um só) vira `trackers` (um bloco por destino).
 * A 3 tem o mesmo formato da 2; muda só o que a fábrica gera, com os nomes em inglês (src/config/names.ts).
 */
const TARGETS_KEY: Record<SchemaVersion, string[]> = { 1: ['tracker'], 2: ['trackers'], 3: ['trackers'], 4: ['targets', 'origins', 'products'] };
/** Campos de estrutura: são do preset (blueprint), nunca do projeto (FR-002, FR-002a). */
const STRUCTURE_KEYS = new Set(['routes', 'lines', 'inspection', 'accepts', 'produces', 'receives', 'delivers', 'writes', 'issueTypes', 'states', 'params']);
const OLD_SCHEMA_MESSAGE = { 1: 'config.schemaOld', 2: 'config.schemaOldNames', 3: 'config.schemaOldProducts' } as const;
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
  if (schemaVersion !== PRODUCTS_SCHEMA) r.diag.warn(CONFIG_FILE, 'schemaVersion', SCHEMA_OLD, t(OLD_SCHEMA_MESSAGE[schemaVersion]));
  rejectStructure(r, root, '');
  const moved = movedKeys(r, root, schemaVersion);
  r.onlyKeys(withoutStructure(root), '', [...ROOT_KEYS, ...TARGETS_KEY[schemaVersion], ...moved]);
  rejectSecrets(r.diag, CONFIG_FILE, root);
}

/** The root keys of an older version, each with a message of its own; returns them, so they are not also unknown. */
function movedKeys(r: Reader, root: Record<string, unknown>, schemaVersion: SchemaVersion): string[] {
  if (schemaVersion === 1) return ['access'];
  const target = schemaVersion === PRODUCTS_SCHEMA ? 'targets' : 'trackers';
  if (root.tracker !== undefined) r.diag.error(CONFIG_FILE, 'tracker', 'use-trackers', t('config.useTrackers', { version: schemaVersion, key: target }));
  if (root.access !== undefined) r.diag.error(CONFIG_FILE, 'access', 'field-moved', t('config.accessMoved', { version: schemaVersion, key: target }));
  if (schemaVersion !== PRODUCTS_SCHEMA) return ['tracker', 'access'];
  if (root.trackers !== undefined) r.diag.error(CONFIG_FILE, 'trackers', 'field-moved', t('config.trackersRenamed'));
  return ['tracker', 'access', 'trackers'];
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
    targets: readTargets(r, root, schemaVersion),
    stations: readStations(r, root.stations),
    defaults: readDefaults(r, root.defaults),
    limits: readLimits(r, root.limits),
  };
  if (diag.errors.length !== before || !name || !locale || !complete(parts)) return undefined;
  const { limits, targets, ...required } = parts;
  return { schemaVersion, name, locale, ...required, ...targets, ...(limits ? { limits } : {}) };
}

type PlantTargets = ReadTargets & Pick<FactoryConfig, 'origin' | 'products'>;
type Parts = Omit<FactoryConfig, 'schemaVersion' | 'name' | 'locale' | keyof PlantTargets> & { targets: PlantTargets };

function complete(parts: { [K in keyof Parts]: Parts[K] | undefined }): parts is Parts {
  return [parts.preset, parts.targets, parts.stations, parts.defaults].every((p) => p !== undefined);
}

/** The targets, the origin and the products, read into one model from any version (spec 007 R8). */
function readTargets(r: Reader, root: Record<string, unknown>, schemaVersion: SchemaVersion): PlantTargets | undefined {
  if (schemaVersion === PRODUCTS_SCHEMA) return readTargetsWithProducts(r, root);
  const targets = schemaVersion === 1 ? readTrackersV1(r, root.tracker, readAccessV1(r, root.access)) : readTrackersV2(r, root.trackers);
  return targets && { ...targets, origin: originOf(targets.tracker) };
}

function readTargetsWithProducts(r: Reader, root: Record<string, unknown>): PlantTargets | undefined {
  const targets = readPlantTargets(r, root.targets);
  if (!targets) return undefined;
  const origin = readOrigins(r, root.origins, targets);
  const products = readProducts(r, root.products, targets);
  return origin && products ? { ...targets, origin, products } : undefined;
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
  if (general === undefined) return ownStatusText(config, state, types, own);
  return [`"${general}"`, ...own.map((o) => t('generated.status.byType', o, config.locale))].join('; ');
}

/** The status of a state that only has one by type. A product in the pull request may have none in some types (spec 009). */
function ownStatusText(config: FactoryConfig, state: string, types: readonly string[], own: { type: string; status: string }[]): string {
  const place = placeText(config, state);
  if (own.length === 0) return place ?? `"${state}"`;
  const others = place === undefined ? [] : types.filter((type) => statusName(config.tracker, state, type) === undefined);
  if (others.length === 0 && own.every((o) => o.status === own[0]!.status)) return `"${own[0]!.status}"`;
  const inPullRequest = others.length === 0 ? [] : [t('generated.status.othersInPullRequest', { types: others.map((type) => issueTypeName(config, type)).join(', '), place: place! }, config.locale)];
  return [...own.map((o) => t('generated.status.byType', o, config.locale)), ...inPullRequest].join('; ');
}

/** Where a product that has no status is: in the pull request of the forge, and the issue keeps the status it had. */
export function placeText(config: FactoryConfig, state: string): string | undefined {
  const place = config.forge?.places[state];
  return place && t('generated.status.inPullRequest', { place }, config.locale);
}

/** Com tradução de tipos, um roteiro cujo tipo não foi traduzido não tem issue no tracker. */
export function isRouteAvailable(config: Pick<FactoryConfig, 'tracker'>, type: string): boolean {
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
    r.onlyKeys(withoutStructure(s), field, ['machine', 'with', 'projectSkills', 'environment']);
    const machine = r.string(s.machine, `${field}.machine`, false);
    const params = r.record(s.with ?? {}, `${field}.with`);
    out[id] = { with: params ?? {}, ...(machine ? { machine } : {}), ...readProjectSkills(r, s.projectSkills, `${field}.projectSkills`), ...readEnvironment(r, s.environment, `${field}.environment`) };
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
  /** Where the station tests, when the plant says it (#92). */
  environment?: StationEnvironment;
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
  checkTargetAdapters(r, config.trackers, preset, presetLabel, config.schemaVersion === 1);
  checkForgeAdapters(r, config.forges ?? {}, preset, presetLabel);
  checkOperations(r, config, preset);
  checkStationIds(config, preset, presetLabel, diag);
  checkStates(config, preset, diag);
  checkPlaceWrites(r, config.forge, preset);
  if (config.schemaVersion === PRODUCTS_SCHEMA) checkChain(preset, config.origin, presetLabel, diag);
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
    for (const [i, tooling] of (m.tooling ?? []).entries()) {
      if ('pack' in tooling && !preset.packs[tooling.pack]) diag.error(m.file, `${toolingField(m.tooling!, i)}.pack`, 'unknown-pack', t('config.machinePackUnknown', { pack: tooling.pack }));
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

/** `schemaVersion` 4: a product of the plant that the preset does not have (`unknown-product`). */
function checkUnknownProducts(products: string[], preset: Preset, diag: Diagnostics): void {
  for (const product of products.filter((p) => !preset.states.includes(p))) {
    diag.error(CONFIG_FILE, `products.${product}`, 'unknown-product', t('config.productUnknown', { product, known: preset.states.join(', ') }));
  }
}

const hasProducts = (config: FactoryConfig): boolean => config.schemaVersion >= PRODUCTS_SCHEMA;

/**
 * Where a target's states by type are written: `trackers.<t>.statesByType.<type>` before 4, the
 * product's place in 4 (the first product with a status for that type, for what is about the type).
 */
function byTypeField(config: FactoryConfig, target: ExternalTarget, type: string, state?: string): string {
  if (!hasProducts(config)) return `${target.path}.statesByType.${type}${state === undefined ? '' : `.${state}`}`;
  const product = state ?? Object.keys(target.statesByType?.[type] ?? {})[0];
  return `products.${product}.lives.${target.name}.byType.${type}`;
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
function checkStatesByType(config: FactoryConfig, target: ExternalTarget, preset: Preset, diag: Diagnostics): void {
  const known = Object.keys(preset.routes);
  for (const [type, states] of Object.entries(target.statesByType ?? {})) {
    const field = byTypeField(config, target, type);
    if (!known.includes(type)) diag.error(CONFIG_FILE, field, 'unknown-type', t('config.issueTypeUnknown', { type, known: known.join(', ') }));
    // In 4 the states by type come from the products, which `unknown-product` already checks.
    for (const state of Object.keys(states).filter((s) => !hasProducts(config) && !preset.states.includes(s))) {
      diag.error(CONFIG_FILE, `${field}.${state}`, 'unknown-state', t('config.stateUnknown', { state, known: preset.states.join(', ') }));
    }
    checkSharedType(target, known, type, field, diag);
    if (known.includes(type) && isTypeAvailable(target, type)) checkMissingByType(config, target, preset, type, states, diag);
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
function checkMissingByType(config: FactoryConfig, target: ExternalTarget, preset: Preset, type: string, states: Record<string, string>, diag: Diagnostics): void {
  for (const state of routeStates(preset, type)) {
    const general = target.states[state];
    if (states[state] !== undefined || general === undefined) continue;
    const field = byTypeField(config, target, type, state);
    diag.warn(CONFIG_FILE, field, 'general-status-for-type', t('config.generalStatusForType', { type: realTypeName(target, type), general, state }));
  }
}

function isTypeAvailable(target: ExternalTarget, type: string): boolean {
  return target.issueTypes === undefined || target.issueTypes[type] !== undefined;
}

/** The products the stations of a type's line deliver, its routes included (issue #106). */
function routeStates(preset: Preset, type: string): string[] {
  const produces = new Map(preset.stations.map((s) => [s.id, s.produces]));
  const line = preset.lines.find((l) => l.type === type);
  const ids = line ? lineStations(line) : (preset.routes[type] ?? []);
  return [...new Set(ids.map((id) => produces.get(id)).filter((s): s is string => s !== undefined))];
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
  if (config.products) checkUnknownProducts(config.products, preset, diag);
  else checkUnknownStates(config.local.states, 'trackers.local', preset, diag);
  for (const target of Object.values(config.trackers).filter((t) => t.enabled)) {
    if (!config.products) checkUnknownStates(target.states, target.path, preset, diag);
    checkStatesByType(config, target, preset, diag);
    for (const state of produced.filter((s) => config.forge?.places[s] === undefined && !isMapped(target, preset, s))) reportUnmapped(config, target, preset, state, diag);
  }
}

/**
 * The state has a status in the target: a general one, or one by type for every available route that
 * produces it. A station outside every route runs with any type, so it needs the general one.
 */
function isMapped(target: ExternalTarget, preset: Preset, state: string): boolean {
  if (target.states[state] !== undefined) return true;
  const routed = typesProducing(target, preset, state, false).length > 0;
  // Só roteiros indisponíveis produzem o estado (o tipo deles não está em issueTypes): nada a traduzir.
  return routed && typesProducing(target, preset, state).every((t) => target.statesByType?.[t]?.[state] !== undefined);
}

/** `unmapped-state` before 4; `unmapped-product` in 4, at the product's place (spec 007 R5). */
function reportUnmapped(config: FactoryConfig, target: ExternalTarget, preset: Preset, state: string, diag: Diagnostics): void {
  if (!config.products) {
    diag.error(CONFIG_FILE, `${target.path}.states.${state}`, 'unmapped-state', t('config.stateUntranslated', { tracker: target.type, state }));
    return;
  }
  const word = getFormat(target.type, adaptersOf(preset))?.place ?? '';
  const params = { product: state, target: target.name, word };
  const message = config.forge ? t('config.forge.productUnmapped', { ...params, forge: config.forge.name }) : t('config.productUnmapped', params);
  diag.error(CONFIG_FILE, `products.${state}.lives${config.forge ? '' : `.${target.name}`}`, 'unmapped-product', message);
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
  return { station, machine, engine, params, ...ofPlant(chosen) };
}

/** What only the plant says of a station. */
const ofPlant = ({ projectSkills = [], environment }: Partial<FactoryConfig['stations'][string]> = {}): Pick<StationSetup, 'projectSkills' | 'environment'> => ({ projectSkills, ...(environment ? { environment } : {}) });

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
