import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { allDefined, Reader, readMarkdownHead } from '../config/check.js';
import { Diagnostics, UNKNOWN_SCHEMA } from '../config/diagnostics.js';
import { FileFormatError, parseYamlText } from '../config/files.js';
import { checkMachineFitsStation, parseMachine, readVersion, readWrites } from '../config/machine.js';
import { isValidRange, satisfies } from '../config/semver.js';
import type { Deprecation, Machine, PackSource, Param, ParamType, Preset, Station } from './model.js';

const PRESET_KEYS = ['presetSchema', 'name', 'version', 'motor', 'states', 'routes', 'packs', 'prices'];
const STATION_KEYS = ['id', 'title', 'issueTypes', 'accepts', 'produces', 'writes', 'defaultMachine', 'params', 'inspection', 'deprecated'];
const PARAM_TYPES: readonly ParamType[] = ['string', 'number', 'boolean'];
export const STATION_ID = /^[a-z][a-z0-9-]*$/;

/**
 * Lê e valida um preset num diretório (pacote, fork ou pasta local têm o mesmo formato).
 * `label` é como os arquivos aparecem nas mensagens (ex.: `presets/exemplo`).
 */
export async function loadPreset(dir: string, label: string, motorVersion: string, diag: Diagnostics): Promise<Preset | undefined> {
  const file = `${label}/preset.yaml`;
  let raw: unknown;
  try {
    raw = parseYamlText(await readFile(join(dir, 'preset.yaml'), 'utf8'), file);
  } catch (e) {
    if (e instanceof FileFormatError) diag.error(file, '', 'sintaxe', e.message);
    else diag.error(file, '', 'preset-ausente', `não foi possível ler o preset: ${(e as Error).message}`);
    return undefined;
  }
  const before = diag.errors.length;
  const head = readHead(new Reader(diag, file), raw, motorVersion);
  if (!head) return undefined;
  const beforeParts = diag.errors.length;
  const stations = await readStations(dir, label, diag);
  const machines = await readMachines(join(dir, 'machines'), `${label}/machines`, 'preset', diag);
  const preset: Preset = { dir, ...head, stations, machines };
  // Com estação ou máquina ilegível, a coerência entre as partes só repetiria o mesmo erro.
  if (diag.errors.length === beforeParts) checkPreset(preset, file, diag);
  return diag.errors.length === before ? preset : undefined;
}

type Head = Omit<Preset, 'dir' | 'stations' | 'machines'>;

function readHead(r: Reader, raw: unknown, motorVersion: string): Head | undefined {
  const root = r.record(raw, '');
  if (!root) return undefined;
  if (root.presetSchema !== 1) {
    r.diag.error(r.file, 'presetSchema', UNKNOWN_SCHEMA, `este CLI conhece só presetSchema 1 (o preset declara ${String(root.presetSchema)}); atualize o workcell`);
    return undefined;
  }
  r.onlyKeys(root, '', PRESET_KEYS);
  const head = {
    name: r.string(root.name, 'name'),
    version: readVersion(r, root.version, 'version'),
    motor: readMotor(r, root.motor, motorVersion),
    states: r.stringList(root.states, 'states'),
    routes: readRoutes(r, root.routes),
    packs: readPacks(r, root.packs),
    prices: readPrices(r, root.prices),
  };
  if (!allDefined(...Object.values(head))) return undefined;
  return { presetSchema: 1, ...(head as Omit<Head, 'presetSchema'>) };
}

function readMotor(r: Reader, value: unknown, motorVersion: string): string | undefined {
  const motor = r.string(value, 'motor');
  if (motor === undefined) return undefined;
  if (!isValidRange(motor)) r.diag.error(r.file, 'motor', 'faixa-invalida', 'use comparadores separados por espaço (ex.: ">=0.1.0 <1.0.0")');
  else if (!satisfies(motorVersion, motor)) {
    r.diag.error(r.file, 'motor', 'motor-incompativel', `o preset pede o motor ${motor} e este CLI é ${motorVersion}; atualize o workcell ou use outra versão do preset`);
  }
  return motor;
}

function readRoutes(r: Reader, value: unknown): Record<string, string[]> | undefined {
  const routes = r.record(value, 'routes');
  if (!routes) return undefined;
  const out: Record<string, string[]> = {};
  for (const [type, list] of Object.entries(routes)) {
    const ids = r.stringList(list, `routes.${type}`);
    if (ids && ids.length === 0) r.diag.error(r.file, `routes.${type}`, 'roteiro-vazio', 'o roteiro precisa de ao menos uma estação');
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

async function readStations(dir: string, label: string, diag: Diagnostics): Promise<Station[]> {
  const stations: Station[] = [];
  for (const name of await mdFiles(join(dir, 'stations'))) {
    const file = `${label}/stations/${name}`;
    const station = parseStation(name.slice(0, -3), await readFile(join(dir, 'stations', name), 'utf8'), file, diag);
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

export function parseStation(fileId: string, text: string, file: string, diag: Diagnostics): Station | undefined {
  const r = new Reader(diag, file);
  const parsed = readMarkdownHead(text, r);
  if (!parsed) return undefined;
  const { head } = parsed;
  const before = diag.errors.length;
  r.onlyKeys(head, '', STATION_KEYS);
  const id = readStationId(r, head.id, fileId);
  const fields = {
    id,
    title: r.string(head.title, 'title', false) ?? id,
    issueTypes: r.stringList(head.issueTypes, 'issueTypes'),
    accepts: r.stringList(head.accepts ?? [], 'accepts'),
    produces: r.string(head.produces, 'produces'),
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
    r.diag.error(r.file, 'id', 'id-invalido', 'o id usa letras minúsculas, números e hífen e é igual ao nome do arquivo');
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
      r.diag.error(r.file, `${field}.type`, 'valor-invalido', `deveria ser um destes: ${PARAM_TYPES.join(', ')}`);
      continue;
    }
    if (typeof param.default !== type) {
      r.diag.error(r.file, `${field}.default`, 'parametro-sem-padrao', `todo parâmetro tem valor padrão do tipo ${type}`);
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
  if (checks?.length === 0) r.diag.error(r.file, 'inspection.checks', 'inspecao-vazia', 'a inspeção precisa de ao menos uma checagem');
  if (maxReturns !== undefined && !Number.isInteger(maxReturns)) {
    r.diag.error(r.file, 'inspection.maxReturns', 'valor-invalido', 'deveria ser um número inteiro');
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
    if (!byId.has(m.station)) diag.error(m.file, 'station', 'estacao-desconhecida', `a estação ${m.station} não existe no preset`);
    checkTooling(m, preset, diag);
  }
  for (const [type, ids] of Object.entries(preset.routes)) checkRoute(type, ids, byId, file, diag);
  const routed = new Set(Object.values(preset.routes).flat());
  for (const s of preset.stations) {
    if (!routed.has(s.id)) diag.warn(s.file, '', 'estacao-fora-de-roteiro', `a estação ${s.id} não está em nenhum roteiro`);
  }
}

function checkStation(s: Station, preset: Preset, byId: Map<string, Station>, machines: Map<string, Machine>, diag: Diagnostics): void {
  for (const state of [...s.accepts, s.produces]) {
    if (!preset.states.includes(state)) diag.error(s.file, 'accepts/produces', 'estado-desconhecido', `o estado ${state} não está em states do preset`);
  }
  const machine = machines.get(s.defaultMachine);
  if (!machine) diag.error(s.file, 'defaultMachine', 'maquina-desconhecida', `a máquina ${s.defaultMachine} não está no catálogo do preset`);
  else checkMachineFitsStation(machine, s, diag);
  if (s.deprecated?.replacedBy && !byId.has(s.deprecated.replacedBy)) {
    diag.error(s.file, 'deprecated.replacedBy', 'estacao-desconhecida', `a estação ${s.deprecated.replacedBy} não existe no preset`);
  }
}

export function checkTooling(m: Machine, preset: Pick<Preset, 'packs'>, diag: Diagnostics): void {
  if ('pack' in m.tooling && !preset.packs[m.tooling.pack]) {
    diag.error(m.file, 'tooling.pack', 'pacote-desconhecido', `o pacote ${m.tooling.pack} não está em packs do preset`);
  }
}

function checkRoute(type: string, ids: string[], byId: Map<string, Station>, file: string, diag: Diagnostics): void {
  const field = `routes.${type}`;
  const stations = ids.map((id) => byId.get(id));
  ids.forEach((id, i) => {
    const s = stations[i];
    if (!s) diag.error(file, field, 'estacao-desconhecida', `a estação ${id} não existe em stations/`);
    else if (!s.issueTypes.includes(type)) diag.error(file, field, 'tipo-nao-aceito', `a estação ${id} não aceita issues do tipo ${type}`);
  });
  for (let i = 0; i + 1 < stations.length; i++) {
    const [a, b] = [stations[i], stations[i + 1]];
    if (a && b && !b.accepts.includes(a.produces)) {
      diag.error(file, field, 'roteiro-quebrado', `${a.id} entrega ${a.produces}, mas ${b.id} só aceita ${b.accepts.join(', ') || 'issue nova'}`);
    }
  }
}

