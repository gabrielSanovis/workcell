import { EFFORTS, OPERATIONS, type Effort, type Engine, type Machine, type Station, type Tooling, type Operation } from '../preset/model.js';
import { t } from '../i18n/index.js';
import { allDefined, Reader, readMarkdownHead } from './check.js';
import type { Diagnostics } from './diagnostics.js';
import { parseVersion } from './semver.js';

const MACHINE_KEYS = ['station', 'version', 'tooling', 'engine', 'operator', 'can'] as const;
export const MACHINE_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Lê `machines/<nome>.md` (do preset ou do projeto). O nome da máquina é o do arquivo. */
export function parseMachine(
  name: string,
  text: string,
  file: string,
  origin: Machine['origin'],
  diag: Diagnostics,
): Machine | undefined {
  const r = new Reader(diag, file);
  const parsed = readMarkdownHead(text, r);
  if (!parsed) return undefined;
  const { head } = parsed;
  const before = diag.errors.length;
  if (!MACHINE_NAME.test(name)) diag.error(file, '', 'invalid-name', t('config.machine.nameInvalid'));
  r.onlyKeys(head, '', MACHINE_KEYS);
  const station = r.string(head.station, 'station');
  const version = readVersion(r, head.version, 'version');
  // Without a skill, the text of the machine is all the agent has.
  const isText = head.tooling === undefined && parsed.body.trim() !== '';
  const tooling = isText ? undefined : readTooling(r, head.tooling);
  const engine = head.engine === undefined ? undefined : readEngine(r, head.engine, 'engine');
  if (head.operator !== 'claude-code') diag.error(file, 'operator', 'invalid-operator', t('config.machine.operatorInvalid'));
  const can = readWrites(r, head.can, 'can');
  if (diag.errors.length !== before || !allDefined(station, version, can)) return undefined;
  return { name, station: station!, version: version!, ...(tooling ? { tooling } : {}), engine, operator: 'claude-code', can: can!, body: parsed.body, origin, file };
}

/** A máquina ocupa a estação certa e só pede escritas que a estação permite (FR-005, FR-011). */
/**
 * Onde o erro aponta: no arquivo da máquina (`station` e `can`), ou, quando a máquina do preset foi
 * escolhida no `factory.yaml`, no campo que fez a escolha, que é o que a pessoa tem de trocar.
 */
export interface MachineChoice {
  file: string;
  stationField: string;
  canField: string;
}

export function checkMachineFitsStation(machine: Machine, station: Station, diag: Diagnostics, where?: MachineChoice): void {
  const at = where ?? { file: machine.file, stationField: 'station', canField: 'can' };
  if (machine.station !== station.id) {
    diag.error(at.file, at.stationField, 'machine-of-other-station', t('config.machine.otherStation', { name: machine.name, machineStation: machine.station, station: station.id }));
  }
  const extra = machine.can.filter((w) => !station.writes.includes(w));
  if (extra.length > 0) diag.error(at.file, at.canField, 'permission-outside-station', writesNotAllowed(station, extra));
}

function writesNotAllowed(station: Station, extra: Operation[]): string {
  const params = { station: station.id, extra: extra.join(', ') };
  if (station.writes.length === 0) return t('config.machine.writesNotAllowedNone', params);
  return t('config.machine.writesNotAllowed', { ...params, allowed: station.writes.join(', ') });
}

function readTooling(r: Reader, value: unknown): Tooling | undefined {
  const tooling = r.record(value, 'tooling');
  if (!tooling) return undefined;
  if ('local' in tooling) {
    r.onlyKeys(tooling, 'tooling', ['local']);
    const local = r.string(tooling.local, 'tooling.local');
    if (local !== undefined && !/^\.\.?\//.test(local)) {
      r.diag.error(r.file, 'tooling.local', 'invalid-path', t('config.machine.toolingPath'));
      return undefined;
    }
    return local === undefined ? undefined : { local };
  }
  r.onlyKeys(tooling, 'tooling', ['pack', 'skill']);
  const pack = r.string(tooling.pack, 'tooling.pack');
  const skill = r.string(tooling.skill, 'tooling.skill');
  return pack && skill ? { pack, skill } : undefined;
}

export function readEngine(r: Reader, value: unknown, field: string): Engine | undefined {
  const e = r.record(value, field);
  if (!e) return undefined;
  r.onlyKeys(e, field, ['model', 'effort']);
  const model = r.string(e.model, `${field}.model`);
  const effort = r.string(e.effort, `${field}.effort`);
  if (effort !== undefined && !(EFFORTS as readonly string[]).includes(effort)) {
    r.diag.error(r.file, `${field}.effort`, 'invalid-value', t('config.machine.effortInvalid', { known: EFFORTS.join(', ') }));
    return undefined;
  }
  return model && effort ? { model, effort: effort as Effort } : undefined;
}

export function readWrites(r: Reader, value: unknown, field: string): Operation[] | undefined {
  const list = r.stringList(value ?? [], field);
  if (!list) return undefined;
  const unknown = list.filter((w) => !(OPERATIONS as readonly string[]).includes(w));
  if (unknown.length > 0) {
    r.diag.error(r.file, field, 'unknown-write', t('config.machine.writeUnknown', { unknown: unknown.join(', '), known: OPERATIONS.join(', ') }));
    return undefined;
  }
  return [...new Set(list)] as Operation[];
}

/** YAML lê `1.0` como número; os dois casos viram o mesmo erro, com o formato esperado. */
export function readVersion(r: Reader, value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) {
    r.missing(field);
    return undefined;
  }
  if (typeof value !== 'string' || !parseVersion(value)) {
    r.diag.error(r.file, field, 'invalid-version', t('config.machine.versionInvalid'));
    return undefined;
  }
  return value;
}
