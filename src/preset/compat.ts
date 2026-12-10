import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkAgainstPreset, CONFIG_FILE, parseFactoryConfig, SCHEMA_OLD } from '../config/factory-config.js';
import { Diagnostics } from '../config/diagnostics.js';
import { compareVersions, parseVersion } from '../config/semver.js';
import { t, type MessageKey } from '../i18n/index.js';
import type { Preset, Station } from './model.js';

export const COMPAT_DIR = 'compat';

/**
 * As configurações de exemplo das versões anteriores (`compat/*.yaml`) continuam válidas nesta
 * versão do preset (FR-002g). Estação depreciada só avisa (FR-002f).
 */
export async function checkCompatConfigs(preset: Preset, label: string, diag: Diagnostics): Promise<number> {
  const names = (await readdir(join(preset.dir, COMPAT_DIR)).catch(() => [])).filter((f) => f.endsWith('.yaml')).sort();
  if (names.length === 0) diag.error(`${label}/${COMPAT_DIR}`, '', 'compat-vazio', t('preset.compatEmpty'));
  for (const name of names) {
    const file = `${label}/${COMPAT_DIR}/${name}`;
    const own = new Diagnostics();
    const config = parseFactoryConfig(await readFile(join(preset.dir, COMPAT_DIR, name), 'utf8'), own);
    if (config) checkAgainstPreset(config, preset, label, [], own);
    // Os erros da configuração de exemplo apontam o arquivo de compat, não o factory.yaml de um projeto.
    const swap = (f: string) => (f === CONFIG_FILE ? file : f);
    for (const d of own.errors) diag.error(swap(d.file), d.field, d.code, d.message);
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
    diag.error(file, 'version', 'versao-nao-subiu', t('preset.versionNotBumped', { version: current.version, previous: previous.version }));
    return;
  }
  const major = now[0] > before[0];
  const byId = new Map(current.stations.map((s) => [s.id, s]));
  for (const old of previous.stations) {
    const next = byId.get(old.id);
    if (!next) removed(old, current.version, major, label, diag);
    else if (!major) checkContract(old, next, label, current.version, diag);
  }
  if (major) return;
  checkCatalog(current, previous, label, diag);
  for (const state of previous.states.filter((s) => !current.states.includes(s))) {
    diag.error(file, 'states', 'estado-removido', t('preset.stateRemoved', { state, kind: kind(current.version) }));
  }
  for (const [type, ids] of Object.entries(previous.routes)) {
    const lost = ids.filter((id) => !(current.routes[type] ?? []).includes(id));
    if (lost.length) diag.error(file, `routes.${type}`, 'roteiro-perdeu-estacao', t('preset.routeLostStation', { route: type, stations: lost.join(', '), kind: kind(current.version) }));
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
    if (!next) diag.error(file, '', 'maquina-removida', t('preset.machineRemoved', { machine: old.name, kind: kind(current.version) }));
    else if (next.station !== old.station) diag.error(file, 'station', 'maquina-mudou-de-estacao', t('preset.machineMovedStation', { machine: old.name, from: old.station, to: next.station, kind: kind(current.version) }));
  }
}

function kind(version: string): string {
  return version.endsWith('.0') ? 'MINOR' : 'PATCH';
}

/** Estação removida: só numa MAJOR, e só se estava depreciada na versão anterior. */
function removed(old: Station, version: string, major: boolean, label: string, diag: Diagnostics): void {
  const file = `${label}/stations/${old.id}.md`;
  if (!major) diag.error(file, '', 'estacao-removida', t('preset.stationRemoved', { station: old.id, kind: kind(version) }));
  else if (!old.deprecated) diag.error(file, '', 'remocao-sem-depreciacao', t('preset.removedWithoutDeprecation', { station: old.id, version }));
}

type ContractKey = Extract<MessageKey, `preset.contract${string}`>;

/** Numa MINOR/PATCH, o contrato da estação não pode recusar o que uma configuração antiga fazia. */
function checkContract(old: Station, next: Station, label: string, version: string, diag: Diagnostics): void {
  const file = `${label}/stations/${next.id}.md`;
  const base = { station: next.id, kind: kind(version) };
  const breaking = (field: string, key: ContractKey, params: Record<string, string>) =>
    diag.error(file, field, 'contrato-incompativel', t(key, { ...base, ...params }));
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
