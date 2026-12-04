import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Diagnostics } from './config/diagnostics.js';
import { CONFIG_FILE, checkAgainstPreset, parseFactoryConfig, type FactoryConfig, type StationSetup } from './config/factory-config.js';
import type { Machine, Preset } from './preset/model.js';
import { readMachines } from './preset/preset.js';
import { loadPreset } from './preset/preset.js';
import { LocalPresetMissing, resolvePreset, type RemoteFetcher, type ResolvedPreset } from './preset/resolve.js';
import { adapterTypes, getAdapter, type TrackerAdapter } from './tracker/registry.js';

/** Tudo que a geração precisa, já validado. */
export interface FactoryModel {
  root: string;
  motorVersion: string;
  config: FactoryConfig;
  preset: Preset;
  presetRef: ResolvedPreset;
  setups: StationSetup[];
  adapter: TrackerAdapter;
}

export interface LoadDeps {
  motorVersion: string;
  remote?: RemoteFetcher;
  /** Outra máquina numa estação, só nesta leitura (workcell bench --machine). */
  machineFor?: { station: string; machine: string };
}

/** Lê e valida a fábrica do projeto. Erros vão para `diag`; falha de origem externa lança. */
export async function loadFactory(root: string, deps: LoadDeps, diag: Diagnostics): Promise<FactoryModel | undefined> {
  const text = await readFile(join(root, CONFIG_FILE), 'utf8').catch(() => undefined);
  if (text === undefined) {
    diag.error(CONFIG_FILE, '', 'configuracao-ausente', 'o projeto não tem fábrica; crie o factory/factory.yaml (https://github.com/gabrielSanovis/workcell/blob/main/docs/guide.pt-BR.md)');
    return undefined;
  }
  const config = parseFactoryConfig(text, diag);
  if (!config) return undefined;
  if (deps.machineFor) useMachine(config, deps.machineFor);
  const adapter = getAdapter(config.tracker.type);
  if (!adapter) {
    diag.error(CONFIG_FILE, `${config.tracker.path}.type`, 'tracker-desconhecido', `o motor não tem adaptador para ${config.tracker.type}; os adaptadores são ${adapterTypes().join(', ')}`);
  }
  const presetRef = await resolveOrReport(config, root, deps, diag);
  if (!presetRef || !adapter) return undefined;
  const preset = await loadPreset(presetRef.dir, presetRef.label, deps.motorVersion, diag);
  if (!preset) return undefined;
  const projectMachines = await readMachines(join(root, 'factory', 'machines'), 'factory/machines', 'projeto', diag);
  const setups = checkAgainstPreset(config, preset, presetRef.label, projectMachines, diag);
  await checkLocalTooling(root, setups.map((s) => s.machine), diag);
  if (!diag.ok) return undefined;
  return { root, motorVersion: deps.motorVersion, config, preset, presetRef, setups, adapter };
}

function useMachine(config: FactoryConfig, { station, machine }: { station: string; machine: string }): void {
  config.stations[station] = { with: config.stations[station]?.with ?? {}, machine };
}

async function resolveOrReport(config: FactoryConfig, root: string, deps: LoadDeps, diag: Diagnostics): Promise<ResolvedPreset | undefined> {
  try {
    return await resolvePreset(config.preset.uses, root, deps.remote);
  } catch (e) {
    if (!(e instanceof LocalPresetMissing)) throw e;
    diag.error(CONFIG_FILE, 'preset.uses', 'preset-ausente', e.message);
    return undefined;
  }
}

async function checkLocalTooling(root: string, machines: Machine[], diag: Diagnostics): Promise<void> {
  for (const m of machines) {
    if (!('local' in m.tooling)) continue;
    const skill = await stat(join(root, m.tooling.local, 'SKILL.md')).catch(() => undefined);
    if (!skill?.isFile()) diag.error(m.file, 'tooling.local', 'skill-ausente', `não há SKILL.md em ${m.tooling.local}`);
  }
}

/** Nome da skill que a máquina usa: a do pacote ou o nome da pasta local. */
export function toolingSkill(machine: Machine): string {
  return 'pack' in machine.tooling ? machine.tooling.skill : machine.tooling.local.replace(/\/+$/, '').split('/').pop()!;
}
