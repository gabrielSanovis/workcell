import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Diagnostics } from '../config/diagnostics.js';
import type { FactoryModel } from '../factory.js';
import { skillOf, toolingSkills } from '../factory.js';
import { toolingField } from '../config/machine.js';
import { presetSkillDir } from '../preset/preset.js';
import type { Machine } from '../preset/model.js';
import { fetchPack, indexSkills, resolveClosure, vendorFiles, type PackDeps } from '../packs/packs.js';
import { listFiles, sha256Text } from '../util/hash.js';
import { LOCK_FILE, type Lock, type OwnedFile, type PackLock } from './types.js';
import { t } from '../i18n/index.js';

export const SKILLS_DIR = '.claude/skills';

export interface Vendored {
  files: OwnedFile[];
  packs: Record<string, PackLock>;
  /** Skills que a configuração cita pelo nome (as das máquinas): podem ser adotadas (FR-008a). */
  roots: string[];
}

/** Máquinas em uso agrupadas por pacote, com as skills pedidas. */
function rootsByPack(model: FactoryModel): Map<string, { skill: string; machine: Machine; field: string }[]> {
  const byPack = new Map<string, { skill: string; machine: Machine; field: string }[]>();
  for (const { machine } of model.setups) {
    for (const [i, tooling] of (machine.tooling ?? []).entries()) {
      if (!('pack' in tooling)) continue;
      const list = byPack.get(tooling.pack) ?? [];
      list.push({ skill: tooling.skill, machine, field: `${toolingField(machine.tooling!, i)}.skill` });
      byPack.set(tooling.pack, list);
    }
  }
  return new Map([...byPack.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function rootSkills(model: FactoryModel): string[] {
  return [...new Set(model.setups.flatMap((s) => toolingSkills(s.machine)))].sort();
}

/**
 * Cópia das skills externas (clone no cache) e das skills locais das máquinas (R5). Com o pacote já
 * no lockfile na mesma tag, o commit e os hashes têm de bater: skill de terceiro entra sem alteração,
 * fixada por tag e hash. Tag movida no upstream ou cache alterado é erro, e a troca só entra por
 * `workcell update` (que passa o pacote em `deps.refresh`).
 */
export async function vendorOnline(model: FactoryModel, deps: PackDeps, diag: Diagnostics, lock?: Lock): Promise<Vendored> {
  const files: OwnedFile[] = [];
  const packs: Record<string, PackLock> = {};
  for (const [name, roots] of rootsByPack(model)) {
    const source = model.preset.packs[name]!;
    const pack = await fetchPack(name, source, deps);
    const index = await indexSkills(pack.dir);
    const closure = await resolveClosure(pack.dir, index, roots.map((r) => r.skill), source.exclude);
    for (const r of roots.filter((r) => closure.missing.includes(r.skill))) {
      diag.error(r.machine.file, r.field, 'skill-missing-from-pack', t('generate.skillMissingInPack', { pack: name, ref: source.ref, skill: r.skill }));
    }
    const copied = await vendorFiles(pack.dir, index, closure.skills);
    packs[name] = { source: pack.source, ref: pack.ref, commit: pack.commit, files: Object.fromEntries(copied.map((f) => [f.path, sha256Text(f.content)])) };
    if (!deps.refresh?.has(name)) checkPinned(name, packs[name], lock?.packs[name], diag);
    files.push(...copied.map((f) => ({ path: `${SKILLS_DIR}/${f.path}`, content: f.content, sha256: sha256Text(f.content), origin: 'pacote' as const })));
  }
  files.push(...(await localSkills(model)));
  return { files, packs, roots: rootSkills(model) };
}

/** O pacote baixado agora é o mesmo que o lockfile travou (mesma origem e tag). */
function checkPinned(name: string, now: PackLock, locked: PackLock | undefined, diag: Diagnostics): void {
  if (!locked || locked.source !== now.source || locked.ref !== now.ref) return;
  if (locked.commit !== now.commit) {
    diag.error(LOCK_FILE, `packs.${name}.commit`, 'pack-changed', t('generate.packCommitMoved', { ref: now.ref, pack: name, commit: now.commit.slice(0, 12), locked: locked.commit.slice(0, 12) }));
    return;
  }
  const differ = filesThatDiffer(now.files, locked.files);
  if (differ.length > 0) {
    diag.error(LOCK_FILE, `packs.${name}.files`, 'pack-changed', t('generate.packFilesChanged', { files: differ.slice(0, 3).join(', '), pack: name, ref: now.ref }));
  }
}

/**
 * Arquivos que mudaram, entraram ou saíram numa skill que está no lockfile e no download. Skill
 * inteira nova ou que saiu não conta: ela entra ou sai quando uma máquina passa a usar outra skill
 * do mesmo pacote, sem o pacote mudar.
 */
function filesThatDiffer(now: Record<string, string>, locked: Record<string, string>): string[] {
  const skillOf = (path: string) => path.split('/')[0]!;
  const lockedSkills = new Set(Object.keys(locked).map(skillOf));
  const shared = new Set(Object.keys(now).map(skillOf).filter((s) => lockedSkills.has(s)));
  const paths = new Set([...Object.keys(now), ...Object.keys(locked)].filter((p) => shared.has(skillOf(p))));
  return [...paths].filter((p) => now[p] !== locked[p]).sort();
}

/** The skills of the project's folders and of the preset's, which are on this computer already. */
async function localSkills(model: FactoryModel): Promise<OwnedFile[]> {
  const dirs = new Map<string, string>();
  for (const tooling of model.setups.flatMap(({ machine }) => machine.tooling ?? [])) {
    if ('pack' in tooling) continue;
    dirs.set('preset' in tooling ? presetSkillDir(model.preset.dir, tooling.preset) : join(model.root, tooling.local), skillOf(tooling));
  }
  const out: OwnedFile[] = [];
  for (const [dir, skill] of dirs) {
    for (const rel of await listFiles(dir)) {
      const content = await readFile(join(dir, rel));
      out.push({ path: `${SKILLS_DIR}/${skill}/${rel}`, content, sha256: sha256Text(content), origin: 'local' });
    }
  }
  return out;
}

/**
 * `plan --check` sem rede: as cópias vêm do lockfile (só o hash). Confere se o lockfile ainda
 * atende a configuração: mesmo pacote e tag, e toda skill pedida está copiada.
 */
export async function vendorFromLock(model: FactoryModel, lock: Lock, diag: Diagnostics): Promise<Vendored> {
  const files: OwnedFile[] = [];
  for (const [name, roots] of rootsByPack(model)) {
    const source = model.preset.packs[name]!;
    const locked = lock.packs[name];
    if (!locked || locked.source !== source.source || locked.ref !== source.ref) {
      diag.error('factory/factory.lock.json', `packs.${name}`, 'outdated-lockfile', t('generate.lockMissingPack', { pack: name, ref: source.ref }));
      continue;
    }
    const copied = new Set(Object.keys(locked.files).map((p) => p.split('/')[0]));
    for (const r of roots.filter((r) => !copied.has(r.skill))) {
      diag.error('factory/factory.lock.json', `packs.${name}`, 'outdated-lockfile', t('generate.lockMissingSkill', { skill: r.skill, machine: r.machine.name }));
    }
    for (const [path, sha256] of Object.entries(locked.files)) files.push({ path: `${SKILLS_DIR}/${path}`, sha256, origin: 'pacote' });
  }
  files.push(...(await localSkills(model)));
  const packs = Object.fromEntries(Object.entries(lock.packs).filter(([name]) => rootsByPack(model).has(name)));
  return { files, packs, roots: rootSkills(model) };
}
