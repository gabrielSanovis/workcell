import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Diagnostics } from './config/diagnostics.js';
import { toolingField } from './config/machine.js';
import { CONFIG_FILE, checkAgainstPreset, parseFactoryConfig, type FactoryConfig, type StationSetup } from './config/factory-config.js';
import type { Machine, Preset, Tooling } from './preset/model.js';
import { adaptersOf, forgeOf } from './preset/adapters.js';
import { checkPresetSkills, loadPreset, readMachines } from './preset/preset.js';
import { LocalPresetMissing, resolvePreset, type RemoteFetcher, type ResolvedPreset } from './preset/resolve.js';
import { t } from './i18n/index.js';
import { insideRoot } from './util/paths.js';
import { SKILLS_DIR } from './generate/vendor.js';
import { OWNED_ROOTS } from './generate/lock.js';
import { LOCK_FILE } from './generate/types.js';
import type { ForgeAdapter } from './tracker/declarative/forge-adapter.js';
import { getAdapter, type TrackerAdapter } from './tracker/registry.js';

/** Tudo que a geração precisa, já validado. */
export interface FactoryModel {
  root: string;
  motorVersion: string;
  config: FactoryConfig;
  preset: Preset;
  presetRef: ResolvedPreset;
  setups: StationSetup[];
  adapter: TrackerAdapter;
  /** The adapter of `config.forge` (spec 009); absent in a plant without a forge. */
  forgeAdapter?: ForgeAdapter;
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
    diag.error(CONFIG_FILE, '', 'missing-config', t('config.factoryMissing'));
    return undefined;
  }
  const config = parseFactoryConfig(text, diag);
  if (!config) return undefined;
  if (deps.machineFor) useMachine(config, deps.machineFor);
  const presetRef = await resolveOrReport(config, root, deps, diag);
  if (!presetRef) return undefined;
  const preset = await loadPreset(presetRef.dir, presetRef.label, deps.motorVersion, diag);
  if (!preset) return undefined;
  const projectMachines = await readMachines(join(root, 'factory', 'machines'), 'factory/machines', 'projeto', diag);
  const setups = checkAgainstPreset(config, preset, presetRef.label, projectMachines, diag);
  await checkLocalTooling(root, setups.map((s) => s.machine), diag);
  await checkPresetSkills(preset.dir, projectMachines, diag);
  await checkProjectSkills(root, config, setups.map((s) => s.machine), diag);
  // The target's type is known only now: the adapter may be one of the preset's (spec 008, "Load order").
  const adapter = getAdapter(config.tracker.type, adaptersOf(preset));
  const forge = config.forge && forgeOf(preset, config.forge.type);
  if (!diag.ok || !adapter) return undefined;
  return { root, motorVersion: deps.motorVersion, config, preset, presetRef, setups, adapter, ...(forge ? { forgeAdapter: forge } : {}) };
}

function useMachine(config: FactoryConfig, { station, machine }: { station: string; machine: string }): void {
  config.stations[station] = { ...config.stations[station], with: config.stations[station]?.with ?? {}, machine };
}

async function resolveOrReport(config: FactoryConfig, root: string, deps: LoadDeps, diag: Diagnostics): Promise<ResolvedPreset | undefined> {
  try {
    return await resolvePreset(config.preset.uses, root, deps.remote);
  } catch (e) {
    if (!(e instanceof LocalPresetMissing)) throw e;
    diag.error(CONFIG_FILE, 'preset.uses', 'missing-preset', e.message);
    return undefined;
  }
}

async function checkLocalTooling(root: string, machines: Machine[], diag: Diagnostics): Promise<void> {
  for (const m of machines) {
    for (const [i, tooling] of (m.tooling ?? []).entries()) {
      if (!('local' in tooling)) continue;
      const skill = await stat(join(root, tooling.local, 'SKILL.md')).catch(() => undefined);
      if (!skill?.isFile()) diag.error(m.file, `${toolingField(m.tooling!, i)}.local`, 'missing-skill', t('config.localSkillMissing', { path: tooling.local }));
    }
  }
}

/**
 * Every project skill the plant attaches to a station has a `SKILL.md`, like `tooling.local`, and lives
 * outside the folders the engine writes (issue #84).
 */
async function checkProjectSkills(root: string, config: FactoryConfig, machines: Machine[], diag: Diagnostics): Promise<void> {
  for (const [id, station] of Object.entries(config.stations)) {
    for (const path of station.projectSkills ?? []) {
      if (isEngineSkill(path, machines)) {
        diag.error(CONFIG_FILE, `stations.${id}.projectSkills`, 'reserved-name', t('config.projectSkillOwned', { path }));
        continue;
      }
      const full = insideRoot(root, path);
      const skill = full ? await stat(join(full, 'SKILL.md')).catch(() => undefined) : undefined;
      if (!skill?.isFile()) diag.error(CONFIG_FILE, `stations.${id}.projectSkills`, 'missing-skill', t('config.localSkillMissing', { path }));
    }
  }
}

/**
 * What the engine writes outside the skills folder: whole folders, and the lockfile. A function, not a
 * constant: the imports of `generate/lock.ts` (through `managed.ts`) load this module before
 * `OWNED_ROOTS` is set, so it is read only when called.
 */
const engineDirs = (): string[] => OWNED_ROOTS.map((r) => r.replace(/\/$/, '')).filter((r) => r !== SKILLS_DIR);

/**
 * A folder the engine writes, or one that holds something it writes: hashing it would never settle,
 * since every apply changes what is inside (the lockfile itself, for a folder that holds it).
 * In the skills folder the engine writes one level down: the generated `factory` and
 * `factory-<station>` skills and each machine's skill (copied from its pack, from the preset or from `tooling.local`).
 * Skills a pack only pulls in as dependencies are known after vendoring, and the plan checks them.
 */
function isEngineSkill(path: string, machines: Machine[]): boolean {
  const holds = (written: string) => written === path || written.startsWith(`${path}/`);
  if ([SKILLS_DIR, LOCK_FILE].some(holds) || engineDirs().some((dir) => holds(dir) || path.startsWith(`${dir}/`))) return true;
  if (!path.startsWith(`${SKILLS_DIR}/`)) return false;
  const name = path.slice(SKILLS_DIR.length + 1).split('/')[0]!;
  return /^factory(-.*)?$/.test(name) || machines.some((m) => toolingSkills(m).includes(name));
}

/** The name of a skill where the factory copies it: the one of the pack or of the preset, or the local folder's. */
export function skillOf(tooling: Tooling): string {
  if ('pack' in tooling) return tooling.skill;
  return 'preset' in tooling ? tooling.preset : tooling.local.replace(/\/+$/, '').split('/').pop()!;
}

/** The skills the machine uses, in order; none in the one that only has its own text. */
export const toolingSkills = ({ tooling = [] }: Machine): string[] => tooling.map(skillOf);
