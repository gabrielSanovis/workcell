import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Diagnostics } from '../config/diagnostics.js';
import { CONFIG_FILE } from '../config/factory-config.js';
import type { GitRunner } from '../packs/packs.js';
import { legacyPath } from '../config/names.js';
import type { FactoryModel } from '../factory.js';
import { sha256Text } from '../util/hash.js';
import { insideRoot } from '../util/paths.js';
import { generateAgents } from './agents.js';
import { generateBoard } from './board.js';
import { generateDocs } from './docs.js';
import { generateGraphDoc } from './graph.js';
import { buildLock, lockText, ownedPaths, projectSkillHashes } from './lock.js';
import { generateHooks } from './hooks.js';
import { applyBlock, applyJson, applyLines, BLOCK_KEY, managedOutput, ownedKeys, SharedFileError } from './managed.js';
import { generateAdapter } from './adapter.js';
import { generateRepository } from './repository.js';
import { generateManifest } from './manifest.js';
import { generateScopes } from './scopes.js';
import { generateSkills } from './skills.js';
import { lineDiff } from './text.js';
import { LOCK_FILE, type Lock, type ManagedOutput, type OwnedFile } from './types.js';
import { SKILLS_DIR, type Vendored } from './vendor.js';
import { t } from '../i18n/index.js';

export type ChangeKind = 'criar' | 'alterar' | 'adotar' | 'remover' | 'renomear';

export interface Change {
  kind: ChangeKind;
  path: string;
  /** In a `renomear`, the path the file had: the apply removes it and writes `path`. */
  from?: string;
  detail?: string;
  diff?: string;
}

export interface Plan {
  changes: Change[];
  /** O que o `apply` grava (`null` apaga), na ordem; o lockfile por último. */
  writes: { path: string; content: Buffer | string | null }[];
  lock: Lock;
}

export interface PlanInput {
  model: FactoryModel;
  vendored: Vendored;
  oldLock: Lock | undefined;
  mode: 'apply' | 'check';
  /** Lists the files git does not ignore in the project skills; without it, every file counts. */
  git?: GitRunner;
}

async function readText(root: string, path: string): Promise<string | undefined> {
  return readFile(join(root, path), 'utf8').catch(() => undefined);
}

function generatedFiles(model: FactoryModel): OwnedFile[] {
  return [...generateSkills(model), ...generateAgents(model), ...generateDocs(model), ...generateGraphDoc(model), ...generateManifest(model), ...generateScopes(model), ...generateAdapter(model), ...generateHooks(), ...generateRepository(model), ...generateBoard(model)].map((f) => {
    const content = Buffer.from(f.content, 'utf8');
    return { path: f.path, content, sha256: sha256Text(content), origin: 'gerado' as const };
  });
}

/** Compara o que a configuração gera com o disco e o lockfile anterior (FR-006 a FR-009). */
export async function computePlan(input: PlanInput, diag: Diagnostics): Promise<Plan> {
  const { model, vendored, oldLock } = input;
  const owned = uniqueOwned([...generatedFiles(model), ...vendored.files], diag);
  checkProjectSkillsNotOwned(model, owned, diag);
  const ctx: Ctx = { input, diag, before: ownedPaths(oldLock, SKILLS_DIR), changes: [], writes: [], adopted: {} };
  for (const f of owned) await planOwned(ctx, f);
  await planRemovals(ctx, new Set(owned.map((f) => f.path)));
  joinRenames(ctx.changes);
  const managed = await planManaged(ctx, managedOutput(model));
  const keep = new Set(owned.map((f) => f.path));
  const adopted = { ...Object.fromEntries(Object.entries(oldLock?.adopted ?? {}).filter(([p]) => keep.has(p))), ...ctx.adopted };
  const generated = Object.fromEntries(owned.filter((f) => f.origin !== 'pacote').map((f) => [f.path, f.sha256]));
  const lock = buildLock(model, { packs: vendored.packs, generated, managed, adopted, projectSkills: await projectSkillHashes(model, input.git) });
  await planLock(ctx, lock);
  return { changes: ctx.changes, writes: guardWrites(ctx), lock };
}

/** Pastas de skill que o motor gera: um pacote ou uma máquina local não pode trazer uma com esse nome. */
const RESERVED_SKILL = new RegExp(`^${SKILLS_DIR}/factory(-[^/]*)?/`);

/**
 * Um caminho, um conteúdo. Dois pacotes com a mesma skill de dependência, ou uma skill com o nome de
 * uma que o motor gera, davam duas escritas no mesmo caminho e um lockfile que nunca batia com o disco.
 */
function uniqueOwned(files: OwnedFile[], diag: Diagnostics): OwnedFile[] {
  const byPath = new Map<string, OwnedFile>();
  for (const f of files) {
    if (f.origin !== 'gerado' && RESERVED_SKILL.test(f.path)) {
      diag.error(f.path, '', 'reserved-name', t('generate.reservedName', { skill: f.path.split('/')[2] ?? '' }));
      continue;
    }
    const other = byPath.get(f.path);
    if (other && other.sha256 !== f.sha256) diag.error(f.path, '', 'duplicate-file', t('generate.duplicatePath', { first: other.origin, second: f.origin }));
    if (!other) byPath.set(f.path, f);
  }
  return [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * A project skill in a folder the engine writes (a pack skill, even one only pulled in as a
 * dependency, or a `tooling.local` copy) would be hashed before the apply writes it, so the lockfile
 * would never settle. `loadFactory` refuses the folders it can tell; the pack dependencies are only
 * known here.
 */
function checkProjectSkillsNotOwned(model: FactoryModel, owned: OwnedFile[], diag: Diagnostics): void {
  for (const { station, projectSkills } of model.setups) {
    for (const dir of projectSkills.filter((d) => owned.some((f) => f.path.startsWith(`${d}/`)))) {
      diag.error(CONFIG_FILE, `stations.${station.id}.projectSkills`, 'reserved-name', t('config.projectSkillOwned', { path: dir }));
    }
  }
}

/** Última barreira antes do disco: nada é gravado nem apagado fora da raiz do projeto. */
function guardWrites(ctx: Ctx): Plan['writes'] {
  return ctx.writes.filter((w) => {
    if (insideRoot(ctx.input.model.root, w.path)) return true;
    ctx.diag.error(w.path, '', 'path-outside-project', t('generate.outsideProject'));
    return false;
  });
}

interface Ctx {
  input: PlanInput;
  diag: Diagnostics;
  before: Set<string>;
  changes: Change[];
  writes: Plan['writes'];
  adopted: Record<string, string>;
}

function isAdoptable(path: string, roots: string[]): boolean {
  return roots.some((r) => path.startsWith(`${SKILLS_DIR}/${r}/`));
}

function textDiff(before: Buffer | undefined, after: Buffer | undefined): string | undefined {
  return before && after ? lineDiff(before.toString('utf8').replace(/\r\n/g, '\n'), after.toString('utf8')) : undefined;
}

async function planOwned(ctx: Ctx, f: OwnedFile): Promise<void> {
  const disk = await readFile(join(ctx.input.model.root, f.path)).catch(() => undefined);
  const write = () => f.content && ctx.writes.push({ path: f.path, content: f.content });
  if (!disk) {
    ctx.changes.push({ kind: 'criar', path: f.path });
    write();
    return;
  }
  const diskSha = sha256Text(disk);
  const ownedBefore = ctx.before.has(f.path);
  if (diskSha === f.sha256 && ownedBefore) return;
  if (!ownedBefore && !isAdoptable(f.path, ctx.input.vendored.roots) && diskSha !== f.sha256) {
    ctx.diag.error(
      f.path,
      '',
      'conflicts-with-manual-file',
      t('generate.manualConflict'),
    );
    return;
  }
  if (!ownedBefore) {
    ctx.adopted[f.path] = diskSha;
    ctx.changes.push({ kind: 'adotar', path: f.path, detail: diskSha === f.sha256 ? t('generate.detail.unchanged') : undefined, diff: textDiff(disk, f.content) });
  } else {
    ctx.changes.push({ kind: 'alterar', path: f.path, detail: f.content ? undefined : t('generate.detail.differsFromLock'), diff: textDiff(disk, f.content) });
  }
  write();
}

async function planRemovals(ctx: Ctx, keep: Set<string>): Promise<void> {
  for (const path of [...ctx.before].sort()) {
    if (keep.has(path)) continue;
    const disk = await readText(ctx.input.model.root, path);
    if (disk === undefined) continue;
    ctx.changes.push({ kind: 'remover', path });
    ctx.writes.push({ path, content: null });
  }
}

/**
 * A generated file whose name changed (the inspectors with `schemaVersion` 3, src/config/names.ts)
 * shows as one rename instead of a creation and a removal. Only the listing changes: the writes still
 * remove the old path and write the new one.
 */
function joinRenames(changes: Change[]): void {
  for (const created of changes.filter((c) => c.kind === 'criar')) {
    const from = legacyPath(created.path);
    const removed = from === undefined ? -1 : changes.findIndex((c) => c.kind === 'remover' && c.path === from);
    if (removed === -1) continue;
    changes.splice(removed, 1);
    Object.assign(created, { kind: 'renomear', from, detail: `era ${from}` });
  }
}

/** Planeja a mudança num arquivo compartilhado e devolve como ele fica (o atual, se nada muda). */
async function planShared(ctx: Ctx, file: string, next: (text: string | undefined) => string | undefined): Promise<string | undefined> {
  const text = await readText(ctx.input.model.root, file);
  let after: string | undefined;
  try {
    after = next(text);
  } catch (e) {
    if (!(e instanceof SharedFileError)) throw e;
    ctx.diag.error(e.file, '', 'invalid-shared-file', e.message);
    return undefined;
  }
  if (after === undefined || after === text) return text;
  const diff = lineDiff((text ?? '').replace(/\r\n/g, '\n'), after);
  ctx.changes.push({ kind: text === undefined ? 'criar' : 'alterar', path: file, detail: t('generate.detail.factoryKeys'), diff });
  ctx.writes.push({ path: file, content: after });
  return after;
}

/** Planeja os arquivos compartilhados e devolve as chaves que ficam com a fábrica, para o lockfile. */
async function planManaged(ctx: Ctx, out: ManagedOutput): Promise<Record<string, string[]>> {
  const owned = await planManagedJson(ctx, out);
  if (out.block) {
    await planShared(ctx, out.block.file, (text) => applyBlock(text, out.block!.content));
    owned[out.block.file] = [BLOCK_KEY];
  }
  if (out.lines) {
    await planShared(ctx, out.lines.file, (text) => applyLines(text, out.lines!.lines, out.lines!.header));
    owned[out.lines.file] = [...out.lines.lines];
  }
  return owned;
}

/** JSONs compartilhados: aplica as chaves atuais, tira as que saíram e solta arquivos que deixaram de ter chave. */
async function planManagedJson(ctx: Ctx, out: ManagedOutput): Promise<Record<string, string[]>> {
  const oldManaged = ctx.input.oldLock?.managed ?? {};
  const owned: Record<string, string[]> = {};
  for (const { file, items } of out.json) {
    const keys = new Set(items.map((i) => i.key));
    // Uma chave "só se ausente" que já era da fábrica volta a ser escrita: assim o valor dela muda
    // quando o motor muda (ex.: o comando da linha de status), sem pisar no valor de quem configura.
    const refreshed = new Set(items.filter((i) => i.kind === 'setIfAbsent').map((i) => i.key));
    const stale = (oldManaged[file] ?? []).filter((k) => !keys.has(k) || refreshed.has(k));
    const final = await planShared(ctx, file, (text) => applyJson(file, text, items, stale));
    if (final !== undefined) owned[file] = ownedKeys(final, items);
  }
  const dropped = Object.entries(oldManaged).filter(([file]) => file.endsWith('.json') && !out.json.some((j) => j.file === file));
  for (const [file, keys] of dropped) await planShared(ctx, file, (text) => (text === undefined ? undefined : applyJson(file, text, [], keys)));
  return owned;
}

async function planLock(ctx: Ctx, lock: Lock): Promise<void> {
  const text = lockText(lock);
  const disk = await readText(ctx.input.model.root, LOCK_FILE);
  // No --check, a versão do motor que gerou não é diferença: só o conteúdo conta.
  const comparable = ctx.input.mode === 'check' && ctx.input.oldLock ? lockText({ ...ctx.input.oldLock, motor: lock.motor }) : disk?.replace(/\r\n/g, '\n');
  if (comparable === text) return;
  ctx.changes.push({ kind: disk === undefined ? 'criar' : 'alterar', path: LOCK_FILE, diff: disk === undefined ? undefined : lineDiff(comparable ?? '', text) });
  ctx.writes.push({ path: LOCK_FILE, content: text });
}
