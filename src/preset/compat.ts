import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkAgainstPreset, CONFIG_FILE, parseFactoryConfig, SCHEMA_OLD } from '../config/factory-config.js';
import { Diagnostics } from '../config/diagnostics.js';
import { compareVersions, parseVersion } from '../config/semver.js';
import { t, type MessageKey } from '../i18n/index.js';
import { CLASSES, defaultApproval, freedReads, type OperationSpec } from '../tracker/declarative/spec.js';
import type { LoadedAdapter, PresetAdapter } from './adapters.js';
import type { Preset, Station } from './model.js';

export const COMPAT_DIR = 'compat';

/**
 * As configurações de exemplo das versões anteriores (`compat/*.yaml`) continuam válidas nesta
 * versão do preset (FR-002g). Estação depreciada só avisa (FR-002f).
 */
export async function checkCompatConfigs(preset: Preset, label: string, diag: Diagnostics): Promise<number> {
  const names = (await readdir(join(preset.dir, COMPAT_DIR)).catch(() => [])).filter((f) => f.endsWith('.yaml')).sort();
  if (names.length === 0) diag.error(`${label}/${COMPAT_DIR}`, '', 'empty-compat', t('preset.compatEmpty'));
  for (const name of names) {
    const file = `${label}/${COMPAT_DIR}/${name}`;
    const own = new Diagnostics();
    const config = parseFactoryConfig(await readFile(join(preset.dir, COMPAT_DIR, name), 'utf8'), own);
    if (config) checkAgainstPreset(config, preset, label, [], own);
    // preset-check reports every adapter's own problems, whether or not an example uses it.
    const inAdapter = (f: string) => preset.adapters.some((a) => a.file === f);
    // Os erros da configuração de exemplo apontam o arquivo de compat, não o factory.yaml de um projeto.
    const swap = (f: string) => (f === CONFIG_FILE ? file : f);
    for (const d of own.errors.filter((e) => !inAdapter(e.file))) diag.error(swap(d.file), d.field, d.code, d.message);
    // compat/ guarda de propósito as versões antigas da configuração: pedir a migração aqui é ruído.
    for (const d of own.warnings) if (d.code !== SCHEMA_OLD) diag.warn(swap(d.file), d.field, d.code, d.message);
  }
  return names.length;
}

/** Regras de versão semântica do preset contra a versão anterior publicada (FR-002e, contracts/preset.md). */
export function checkAgainstPrevious(current: Preset, previous: Preset, label: string, diag: Diagnostics): void {
  const now = parseVersion(current.version)!;
  const before = parseVersion(previous.version)!;
  const file = `${label}/preset.yaml`;
  if (compareVersions(now, before) <= 0) {
    diag.error(file, 'version', 'version-not-bumped', t('preset.versionNotBumped', { version: current.version, previous: previous.version }));
    return;
  }
  const major = now[0] > before[0];
  for (const old of previous.adapters) checkAdapter(old, current, previous.version, major, label, diag);
  const byId = new Map(current.stations.map((s) => [s.id, s]));
  for (const old of previous.stations) {
    const next = byId.get(old.id);
    if (!next) removed(old, current.version, major, label, diag);
    else if (!major) checkContract(old, next, label, current.version, diag);
  }
  if (major) return;
  checkCatalog(current, previous, label, diag);
  for (const state of previous.states.filter((s) => !current.states.includes(s))) {
    diag.error(file, 'states', 'state-removed', t('preset.stateRemoved', { state, kind: kind(current.version) }));
  }
  for (const [type, ids] of Object.entries(previous.routes)) {
    const lost = ids.filter((id) => !(current.routes[type] ?? []).includes(id));
    if (lost.length) diag.error(file, `routes.${type}`, 'route-lost-station', t('preset.routeLostStation', { route: type, stations: lost.join(', '), kind: kind(current.version) }));
  }
}

/**
 * Máquina do catálogo que sumiu ou mudou de estação quebra quem a escolheu pelo nome em
 * `stations.<id>.machine`: isso só numa MAJOR.
 */
function checkCatalog(current: Preset, previous: Preset, label: string, diag: Diagnostics): void {
  const now = new Map(current.machines.map((m) => [m.name, m]));
  for (const old of previous.machines) {
    const next = now.get(old.name);
    const file = `${label}/machines/${old.name}.md`;
    if (!next) diag.error(file, '', 'machine-removed', t('preset.machineRemoved', { machine: old.name, kind: kind(current.version) }));
    else if (next.station !== old.station) diag.error(file, 'station', 'machine-changed-station', t('preset.machineMovedStation', { machine: old.name, from: old.station, to: next.station, kind: kind(current.version) }));
  }
}

/**
 * An adapter, an operation or a stronger guard that is gone breaks or weakens the plants that use it:
 * only in a MAJOR. A read added is listed in any version, for the preset's reviewer.
 */
function checkAdapter(old: PresetAdapter, current: Preset, previous: string, major: boolean, label: string, diag: Diagnostics): void {
  const next = current.adapters.find((a) => a.type === old.type);
  const version = kind(current.version);
  if (!next) {
    if (!major) diag.error(`${label}/${old.path}`, '', 'adapter-removed', t('preset.adapterRemoved', { type: old.type, kind: version }));
    return;
  }
  // A broken one has its own error, and nothing to compare.
  if (!('spec' in next) || !('spec' in old)) return;
  const added = freedReads(next.spec.reads).filter((tool) => !freedReads(old.spec.reads).includes(tool));
  if (added.length > 0) diag.warn(next.file, 'reads', 'adapter-reads-added', t('preset.readsAdded', { type: old.type, previous, tools: added.join(', ') }));
  if (!major) checkOperations(old, next, version, diag);
}

function checkOperations(old: LoadedAdapter, next: LoadedAdapter, version: string, diag: Diagnostics): void {
  const lost = Object.keys(old.spec.operations).filter((op) => !(op in next.spec.operations));
  if (lost.length > 0) diag.error(next.file, 'operations', 'operation-removed', t('preset.operationRemoved', { type: old.type, operations: lost.join(', '), kind: version }));
  for (const [operation, before] of Object.entries(old.spec.operations)) {
    const after = next.spec.operations[operation];
    if (after === undefined) continue;
    const [from, to] = [before.class, after.class];
    if (CLASSES.indexOf(to) < CLASSES.indexOf(from)) {
      diag.error(next.file, `operations.${operation}.class`, 'class-lowered', t('preset.classLowered', { operation, type: old.type, from, to, kind: version }));
      continue;
    }
    // Same class, and the person no longer confirms each call: as weak a guard as a lower class (008 R6).
    const [was, now] = [approvalOf(before), approvalOf(after)];
    if (to === from && was === 'ask' && now !== 'ask') {
      diag.error(next.file, `operations.${operation}.approval`, 'class-lowered', t('preset.classLowered', { operation, type: old.type, from: `approval: ${was}`, to: `approval: ${now}`, kind: version }));
    }
  }
}

const approvalOf = (op: OperationSpec): string | undefined => op.approval ?? defaultApproval(op.class);

function kind(version: string): string {
  return version.endsWith('.0') ? 'MINOR' : 'PATCH';
}

/** Estação removida: só numa MAJOR, e só se estava depreciada na versão anterior. */
function removed(old: Station, version: string, major: boolean, label: string, diag: Diagnostics): void {
  const file = `${label}/stations/${old.id}.md`;
  if (!major) diag.error(file, '', 'station-removed', t('preset.stationRemoved', { station: old.id, kind: kind(version) }));
  else if (!old.deprecated) diag.error(file, '', 'removal-without-deprecation', t('preset.removedWithoutDeprecation', { station: old.id, version }));
}

type ContractKey = Extract<MessageKey, `preset.contract${string}`>;

/** Numa MINOR/PATCH, o contrato da estação não pode recusar o que uma configuração antiga fazia. */
function checkContract(old: Station, next: Station, label: string, version: string, diag: Diagnostics): void {
  const file = `${label}/stations/${next.id}.md`;
  const base = { station: next.id, kind: kind(version) };
  const breaking = (field: string, key: ContractKey, params: Record<string, string>) =>
    diag.error(file, field, 'incompatible-contract', t(key, { ...base, ...params }));
  if (next.produces !== old.produces) breaking('produces', 'preset.contractProduces', { produces: next.produces, previous: old.produces });
  const lostWrites = old.writes.filter((w) => !next.writes.includes(w));
  if (lostWrites.length) breaking('writes', 'preset.contractWrites', { writes: lostWrites.join(', ') });
  const lostAccepts = old.accepts.filter((a) => !next.accepts.includes(a));
  if (lostAccepts.length) breaking('accepts', 'preset.contractAccepts', { accepts: lostAccepts.join(', ') });
  const lostParams = Object.keys(old.params).filter((p) => !(p in next.params));
  if (lostParams.length) breaking('params', 'preset.contractParamsLost', { params: lostParams.join(', ') });
  // Um with: { x: "..." } antigo passa a ser recusado se o tipo do parâmetro muda.
  const retyped = Object.keys(old.params).filter((p) => p in next.params && next.params[p]!.type !== old.params[p]!.type);
  if (retyped.length) breaking('params', 'preset.contractParamsRetyped', { params: retyped.map((p) => `${p} (${old.params[p]!.type} → ${next.params[p]!.type})`).join(', ') });
}
