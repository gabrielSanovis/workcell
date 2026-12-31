import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { allDefined, Reader, readMarkdownHead } from '../config/check.js';
import { Diagnostics, UNKNOWN_SCHEMA } from '../config/diagnostics.js';
import { FileFormatError, parseYamlText } from '../config/files.js';
import { checkMachineFitsStation, parseMachine, readVersion, readWrites, toolingField } from '../config/machine.js';
import { isValidRange, satisfies } from '../config/semver.js';
import { t } from '../i18n/index.js';
import { readPresetAdapters } from './adapters.js';
import { type Deprecation, type Line, lineStations, type Machine, type PackSource, type Param, type ParamType, type Preset, PRESET_SCHEMAS, type PresetSchema, type Station } from './model.js';
import { checkLineDelivers, checkLoops, checkRoutes, linesFromRoutes, readShapeV2, warnUnusedProducts } from './preset-v2.js';

const HEAD_KEYS = ['presetSchema', 'name', 'version', 'motor', 'packs', 'prices'];
/** The keys of the products and lines in each `presetSchema` (spec 007). */
const SHAPE_KEYS: Record<PresetSchema, string[]> = { 1: ['states', 'routes'], 2: ['products', 'lines'] };
const STATION_COMMON = ['id', 'title', 'issueTypes', 'writes', 'defaultMachine', 'params', 'inspection', 'deprecated'];
/** What the station receives and delivers: `accepts`/`produces` in 1, `receives`/`delivers` in 2. */
const FLOW_KEYS: Record<PresetSchema, { in: string; out: string }> = { 1: { in: 'accepts', out: 'produces' }, 2: { in: 'receives', out: 'delivers' } };
const PARAM_TYPES: readonly ParamType[] = ['string', 'number', 'boolean'];
export const STATION_ID = /^[a-z][a-z0-9-]*$/;

/**
 * Lê e valida um preset num diretório (pacote, fork ou pasta local têm o mesmo formato).
 * `label` is how the files show in messages (e.g. `presets/example`).
 */
export async function loadPreset(dir: string, label: string, motorVersion: string, diag: Diagnostics): Promise<Preset | undefined> {
  const file = `${label}/preset.yaml`;
  let raw: unknown;
  try {
    raw = parseYamlText(await readFile(join(dir, 'preset.yaml'), 'utf8'), file);
  } catch (e) {
    if (e instanceof FileFormatError) diag.error(file, '', 'syntax-error', e.message);
    else diag.error(file, '', 'missing-preset', t('preset.unreadable', { detail: (e as Error).message }));
    return undefined;
  }
  const before = diag.errors.length;
  const head = readHead(new Reader(diag, file), raw, motorVersion);
  if (!head) return undefined;
  const beforeParts = diag.errors.length;
  const stations = await readStations(dir, label, head.presetSchema, diag);
  const machines = await readMachines(join(dir, 'machines'), `${label}/machines`, 'preset', diag);
  await checkPresetSkills(dir, machines, diag);
  const preset: Preset = { dir, ...head, lines: head.lines ?? linesFromRoutes(head.routes, stations), stations, machines, adapters: await readPresetAdapters(dir, label) };
  // Com estação ou máquina ilegível, a coerência entre as partes só repetiria o mesmo erro.
  if (diag.errors.length === beforeParts) checkPreset(preset, file, diag);
  return diag.errors.length === before ? preset : undefined;
}

/** The preset's head; `lines` only when the preset declares them (`presetSchema` 2). */
type Head = Omit<Preset, 'dir' | 'stations' | 'machines' | 'lines' | 'adapters'> & { lines?: Line[] };
type Shape = Pick<Head, 'states' | 'descriptions' | 'routes' | 'lines'>;

function readSchema(r: Reader, value: unknown): PresetSchema | undefined {
  if ((PRESET_SCHEMAS as readonly unknown[]).includes(value)) return value as PresetSchema;
  r.diag.error(r.file, 'presetSchema', UNKNOWN_SCHEMA, t('preset.unknownSchema', { schema: String(value), known: PRESET_SCHEMAS.join(', ') }));
  return undefined;
}

function readShapeV1(r: Reader, root: Record<string, unknown>): Shape | undefined {
  const states = r.stringList(root.states, 'states');
  const routes = readRoutes(r, root.routes);
  return states && routes ? { states, routes, descriptions: {} } : undefined;
}

function readHead(r: Reader, raw: unknown, motorVersion: string): Head | undefined {
  const root = r.record(raw, '');
  if (!root) return undefined;
  const presetSchema = readSchema(r, root.presetSchema);
  if (!presetSchema) return undefined;
  r.onlyKeys(root, '', [...HEAD_KEYS, ...SHAPE_KEYS[presetSchema]]);
  const head = {
    name: r.string(root.name, 'name'),
    version: readVersion(r, root.version, 'version'),
    motor: readMotor(r, root.motor, motorVersion),
    packs: readPacks(r, root.packs),
    prices: readPrices(r, root.prices),
  };
  const shape = presetSchema === 1 ? readShapeV1(r, root) : readShapeV2(r, root);
  if (!allDefined(...Object.values(head)) || !shape) return undefined;
  return { presetSchema, ...(head as Omit<Head, 'presetSchema' | keyof Shape>), ...shape };
}

function readMotor(r: Reader, value: unknown, motorVersion: string): string | undefined {
  const motor = r.string(value, 'motor');
  if (motor === undefined) return undefined;
  if (!isValidRange(motor)) r.diag.error(r.file, 'motor', 'invalid-range', t('preset.motorRange'));
  else if (!satisfies(motorVersion, motor)) {
    r.diag.error(r.file, 'motor', 'incompatible-engine', t('preset.motorIncompatible', { motor, version: motorVersion }));
  }
  return motor;
}

function readRoutes(r: Reader, value: unknown): Record<string, string[]> | undefined {
  const routes = r.record(value, 'routes');
  if (!routes) return undefined;
  const out: Record<string, string[]> = {};
  for (const [type, list] of Object.entries(routes)) {
    const ids = r.stringList(list, `routes.${type}`);
    if (ids && ids.length === 0) r.diag.error(r.file, `routes.${type}`, 'empty-route', t('preset.routeEmpty'));
    else if (ids) out[type] = ids;
  }
  return out;
}

function readPacks(r: Reader, value: unknown): Record<string, PackSource> | undefined {
  const packs = r.record(value ?? {}, 'packs');
  if (!packs) return undefined;
  const out: Record<string, PackSource> = {};
  for (const [name, p] of Object.entries(packs)) {
    const field = `packs.${name}`;
    const pack = r.record(p, field);
    if (!pack) continue;
    r.onlyKeys(pack, field, ['source', 'ref', 'exclude']);
    const source = r.string(pack.source, `${field}.source`);
    const ref = r.string(pack.ref, `${field}.ref`);
    const exclude = r.stringList(pack.exclude ?? [], `${field}.exclude`) ?? [];
    if (source && ref) out[name] = { source, ref, exclude };
  }
  return out;
}

function readPrices(r: Reader, value: unknown): Preset['prices'] | undefined {
  const prices = r.record(value ?? {}, 'prices');
  if (!prices) return undefined;
  const out: Preset['prices'] = {};
  for (const [model, p] of Object.entries(prices)) {
    const price = r.record(p, `prices.${model}`);
    if (!price) continue;
    r.onlyKeys(price, `prices.${model}`, ['input', 'output']);
    const input = r.positive(price.input, `prices.${model}.input`);
    const output = r.positive(price.output, `prices.${model}.output`);
    if (input !== undefined && output !== undefined) out[model] = { input, output };
  }
  return out;
}

async function mdFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith('.md')).sort();
  } catch {
    return [];
  }
}

async function readStations(dir: string, label: string, schema: PresetSchema, diag: Diagnostics): Promise<Station[]> {
  const stations: Station[] = [];
  for (const name of await mdFiles(join(dir, 'stations'))) {
    const file = `${label}/stations/${name}`;
    const station = parseStation(name.slice(0, -3), await readFile(join(dir, 'stations', name), 'utf8'), file, diag, schema);
    if (station) stations.push(station);
  }
  return stations;
}

export async function readMachines(dir: string, label: string, origin: Machine['origin'], diag: Diagnostics): Promise<Machine[]> {
  const machines: Machine[] = [];
  for (const name of await mdFiles(dir)) {
    const machine = parseMachine(name.slice(0, -3), await readFile(join(dir, name), 'utf8'), `${label}/${name}`, origin, diag);
    if (machine) machines.push(machine);
  }
  return machines;
}

export function parseStation(fileId: string, text: string, file: string, diag: Diagnostics, schema: PresetSchema = 1): Station | undefined {
  const r = new Reader(diag, file);
  const parsed = readMarkdownHead(text, r);
  if (!parsed) return undefined;
  const { head } = parsed;
  const before = diag.errors.length;
  const flow = FLOW_KEYS[schema];
  r.onlyKeys(head, '', [...STATION_COMMON, flow.in, flow.out]);
  const id = readStationId(r, head.id, fileId);
  const fields = {
    id,
    title: r.string(head.title, 'title', false) ?? id,
    issueTypes: r.stringList(head.issueTypes, 'issueTypes'),
    accepts: r.stringList(head[flow.in] ?? [], flow.in),
    produces: r.string(head[flow.out], flow.out),
    writes: readWrites(r, head.writes, 'writes'),
    defaultMachine: r.string(head.defaultMachine, 'defaultMachine'),
    params: readParams(r, head.params),
    inspection: readInspection(r, head.inspection),
  };
  const deprecated = head.deprecated === undefined ? undefined : readDeprecation(r, head.deprecated);
  if (diag.errors.length !== before || !allDefined(...Object.values(fields))) return undefined;
  return { ...(fields as Omit<Station, 'deprecated' | 'body' | 'file'>), deprecated, body: parsed.body, file };
}

function readStationId(r: Reader, value: unknown, fileId: string): string | undefined {
  const id = r.string(value, 'id');
  if (id !== undefined && (id !== fileId || !STATION_ID.test(id))) {
    r.diag.error(r.file, 'id', 'invalid-id', t('preset.stationIdInvalid'));
  }
  return id;
}

function readParams(r: Reader, value: unknown): Record<string, Param> | undefined {
  const params = r.record(value ?? {}, 'params');
  if (!params) return undefined;
  const out: Record<string, Param> = {};
  for (const [name, p] of Object.entries(params)) {
    const field = `params.${name}`;
    const param = r.record(p, field);
    if (!param) continue;
    r.onlyKeys(param, field, ['type', 'default', 'description']);
    const type = param.type as ParamType;
    if (!PARAM_TYPES.includes(type)) {
      r.diag.error(r.file, `${field}.type`, 'invalid-value', t('preset.paramTypeInvalid', { types: PARAM_TYPES.join(', ') }));
      continue;
    }
    if (typeof param.default !== type) {
      r.diag.error(r.file, `${field}.default`, 'parameter-without-default', t('preset.paramNoDefault', { type }));
      continue;
    }
    const description = r.string(param.description, `${field}.description`, false);
    out[name] = { type, default: param.default as Param['default'], ...(description ? { description } : {}) };
  }
  return out;
}

function readInspection(r: Reader, value: unknown): Station['inspection'] | undefined {
  const inspection = r.record(value, 'inspection');
  if (!inspection) return undefined;
  r.onlyKeys(inspection, 'inspection', ['maxReturns', 'checks']);
  const maxReturns = r.positive(inspection.maxReturns, 'inspection.maxReturns');
  const checks = r.stringList(inspection.checks, 'inspection.checks');
  if (checks?.length === 0) r.diag.error(r.file, 'inspection.checks', 'empty-inspection', t('preset.inspectionEmpty'));
  if (maxReturns !== undefined && !Number.isInteger(maxReturns)) {
    r.diag.error(r.file, 'inspection.maxReturns', 'invalid-value', t('preset.integer'));
    return undefined;
  }
  return maxReturns !== undefined && checks?.length ? { maxReturns, checks } : undefined;
}

function readDeprecation(r: Reader, value: unknown): Deprecation | undefined {
  const d = r.record(value, 'deprecated');
  if (!d) return undefined;
  r.onlyKeys(d, 'deprecated', ['since', 'removedIn', 'replacedBy', 'reason']);
  const since = readVersion(r, d.since, 'deprecated.since');
  const removedIn = readVersion(r, d.removedIn, 'deprecated.removedIn');
  const replacedBy = r.string(d.replacedBy, 'deprecated.replacedBy', false);
  const reason = r.string(d.reason, 'deprecated.reason');
  if (!since || !removedIn || !reason) return undefined;
  return { since, removedIn, reason, ...(replacedBy ? { replacedBy } : {}) };
}

/** Coerência entre as partes: estados, roteiros, máquinas padrão e pacotes. */
function checkPreset(preset: Preset, file: string, diag: Diagnostics): void {
  const byId = new Map(preset.stations.map((s) => [s.id, s]));
  const machines = new Map(preset.machines.map((m) => [m.name, m]));
  for (const s of preset.stations) checkStation(s, preset, byId, machines, diag);
  for (const m of preset.machines) {
    if (!byId.has(m.station)) diag.error(m.file, 'station', 'unknown-station', t('preset.stationUnknown', { station: m.station }));
    checkTooling(m, preset, diag);
  }
  checkLines(preset, byId, file, diag);
  const routed = new Set(preset.lines.flatMap(lineStations));
  for (const s of preset.stations) {
    if (!routed.has(s.id)) diag.warn(s.file, '', 'station-outside-route', t('preset.stationUnrouted', { station: s.id }));
  }
  if (preset.presetSchema === 2) warnUnusedProducts(preset, file, diag);
}

/** Each line (route in `presetSchema` 1) is a valid chain; in 2 it also delivers what it declares. */
function checkLines(preset: Preset, byId: Map<string, Station>, file: string, diag: Diagnostics): void {
  for (const line of preset.lines) {
    const field = preset.presetSchema === 1 ? `routes.${line.type}` : `lines.${line.name}`;
    const before = diag.errors.length;
    checkRoute(line.type, line.stations, byId, file, field, diag);
    if (preset.presetSchema === 2) checkLineDelivers(line, byId, file, diag);
    // A line with an unknown station would repeat its errors in every route.
    if (diag.errors.length !== before) continue;
    checkRoutes(line, byId, file, diag, (ids, at) => checkRoute(line.type, ids, byId, file, at, diag));
    checkLoops(line, byId, file, diag);
  }
}

function checkStation(s: Station, preset: Preset, byId: Map<string, Station>, machines: Map<string, Machine>, diag: Diagnostics): void {
  const flow = FLOW_KEYS[preset.presetSchema];
  for (const state of [...s.accepts, s.produces]) {
    if (!preset.states.includes(state)) diag.error(s.file, `${flow.in}/${flow.out}`, 'unknown-state', t('preset.stateUnknown', { state }));
  }
  const machine = machines.get(s.defaultMachine);
  if (!machine) diag.error(s.file, 'defaultMachine', 'unknown-machine', t('preset.machineUnknown', { machine: s.defaultMachine }));
  else checkMachineFitsStation(machine, s, diag);
  if (s.deprecated?.replacedBy && !byId.has(s.deprecated.replacedBy)) {
    diag.error(s.file, 'deprecated.replacedBy', 'unknown-station', t('preset.stationUnknown', { station: s.deprecated.replacedBy }));
  }
}

export function checkTooling(m: Machine, preset: Pick<Preset, 'packs'>, diag: Diagnostics): void {
  for (const [i, tooling] of (m.tooling ?? []).entries()) {
    if ('pack' in tooling && !preset.packs[tooling.pack]) diag.error(m.file, `${toolingField(m.tooling!, i)}.pack`, 'unknown-pack', t('preset.packUnknown', { pack: tooling.pack }));
  }
}

/** The folder of a skill the preset brings, in the preset's own folder. */
export const presetSkillDir = (dir: string, name: string): string => join(dir, 'skills', name);

/** Every skill a machine takes from the preset is there. */
export async function checkPresetSkills(dir: string, machines: Machine[], diag: Diagnostics): Promise<void> {
  for (const m of machines) {
    for (const [i, tooling] of (m.tooling ?? []).entries()) {
      if (!('preset' in tooling)) continue;
      const skill = await stat(join(presetSkillDir(dir, tooling.preset), 'SKILL.md')).catch(() => undefined);
      if (!skill?.isFile()) diag.error(m.file, `${toolingField(m.tooling!, i)}.preset`, 'missing-skill', t('config.localSkillMissing', { path: `skills/${tooling.preset}` }));
    }
  }
}

function checkRoute(type: string, ids: string[], byId: Map<string, Station>, file: string, field: string, diag: Diagnostics): void {
  const stations = ids.map((id) => byId.get(id));
  ids.forEach((id, i) => {
    const s = stations[i];
    if (!s) diag.error(file, field, 'unknown-station', t('preset.routeStationMissing', { station: id }));
    else if (!s.issueTypes.includes(type)) diag.error(file, field, 'type-not-accepted', t('preset.routeTypeRejected', { station: id, type }));
  });
  for (let i = 0; i + 1 < stations.length; i++) {
    const [a, b] = [stations[i], stations[i + 1]];
    if (a && b && !b.accepts.includes(a.produces)) {
      const params = { from: a.id, produces: a.produces, to: b.id, accepts: b.accepts.join(', ') };
      diag.error(file, field, 'broken-route', b.accepts.length ? t('preset.routeBroken', params) : t('preset.routeBrokenNew', params));
    }
  }
}

