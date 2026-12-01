import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Diagnostics } from '../config/diagnostics.js';
import type { FactoryModel } from '../factory.js';
import { toolingSkill } from '../factory.js';
import type { Machine } from '../preset/model.js';
import { fetchPack, indexSkills, resolveClosure, vendorFiles, type PackDeps } from '../packs/packs.js';
import { listFiles, sha256Text } from '../util/hash.js';
import { LOCK_FILE, type Lock, type OwnedFile, type PackLock } from './types.js';

export const SKILLS_DIR = '.claude/skills';

export interface Vendored {
  files: OwnedFile[];
  packs: Record<string, PackLock>;
  /** Skills que a configuração cita pelo nome (as das máquinas): podem ser adotadas (FR-008a). */
  roots: string[];
}

/** Máquinas em uso agrupadas por pacote, com as skills pedidas. */
function rootsByPack(model: FactoryModel): Map<string, { skill: string; machine: Machine }[]> {
  const byPack = new Map<string, { skill: string; machine: Machine }[]>();
  for (const { machine } of model.setups) {
    if (!('pack' in machine.tooling)) continue;
    const list = byPack.get(machine.tooling.pack) ?? [];
    list.push({ skill: machine.tooling.skill, machine });
    byPack.set(machine.tooling.pack, list);
  }
  return new Map([...byPack.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function rootSkills(model: FactoryModel): string[] {
  return [...new Set(model.setups.map((s) => toolingSkill(s.machine)))].sort();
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
      diag.error(r.machine.file, 'tooling.skill', 'skill-ausente-no-pacote', `o pacote ${name} ${source.ref} não tem a skill ${r.skill}; ela foi renomeada ou removida`);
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
  const update = `Se a troca é esperada, rode workcell update ${name} --to ${now.ref}; senão, apague o cache do pacote e rode de novo.`;
  if (locked.commit !== now.commit) {
    diag.error(LOCK_FILE, `packs.${name}.commit`, 'pacote-mudou', `a tag ${now.ref} do pacote ${name} aponta para ${now.commit.slice(0, 12)}, mas o lockfile travou ${locked.commit.slice(0, 12)}: a tag foi movida ou o cache foi alterado. ${update}`);
    return;
  }
  const differ = filesThatDiffer(now.files, locked.files);
  if (differ.length > 0) {
    diag.error(LOCK_FILE, `packs.${name}.files`, 'pacote-mudou', `${differ.slice(0, 3).join(', ')} do pacote ${name} não batem com o lockfile, no mesmo commit: o cache foi alterado. ${update}`);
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

async function localSkills(model: FactoryModel): Promise<OwnedFile[]> {
  const out: OwnedFile[] = [];
  for (const { machine } of model.setups) {
    if (!('local' in machine.tooling)) continue;
    const dir = join(model.root, machine.tooling.local);
    for (const rel of await listFiles(dir)) {
      const content = await readFile(join(dir, rel));
      out.push({ path: `${SKILLS_DIR}/${toolingSkill(machine)}/${rel}`, content, sha256: sha256Text(content), origin: 'local' });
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
      diag.error('factory/factory.lock.json', `packs.${name}`, 'lockfile-desatualizado', `o lockfile não tem o pacote ${name} em ${source.ref}; rode workcell apply`);
      continue;
    }
    const copied = new Set(Object.keys(locked.files).map((p) => p.split('/')[0]));
    for (const r of roots.filter((r) => !copied.has(r.skill))) {
      diag.error('factory/factory.lock.json', `packs.${name}`, 'lockfile-desatualizado', `a skill ${r.skill} da máquina ${r.machine.name} não está no lockfile; rode workcell apply`);
    }
    for (const [path, sha256] of Object.entries(locked.files)) files.push({ path: `${SKILLS_DIR}/${path}`, sha256, origin: 'pacote' });
  }
  files.push(...(await localSkills(model)));
  const packs = Object.fromEntries(Object.entries(lock.packs).filter(([name]) => rootsByPack(model).has(name)));
  return { files, packs, roots: rootSkills(model) };
}
