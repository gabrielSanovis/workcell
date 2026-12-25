import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '../config/check.js';
import type { Diagnostics } from '../config/diagnostics.js';
import { PRODUCTS_SCHEMA } from '../config/schema-version.js';
import type { FactoryModel } from '../factory.js';
import { presetAdapter, presetForge } from '../preset/adapters.js';
import { stableJson } from './text.js';
import { isSafeRelative } from '../util/paths.js';
import { CLAUDE_MD, GITIGNORE, MCP_JSON, SETTINGS } from './managed.js';
import { LOCK_FILE, type Lock, type PackLock } from './types.js';
import { hashDir, listFiles } from '../util/hash.js';
import type { GitRunner } from '../packs/packs.js';
import { isLocale, type Locale, LOCALES, t } from '../i18n/index.js';

/** O idioma de um lockfile sem `locale`: antes do campo, a fábrica só gerava em pt-BR. */
const LEGACY_LOCALE: Locale = 'pt-BR';

/** As pastas que o motor gera: um caminho do lockfile fora delas não é do motor. */
export const OWNED_ROOTS = ['.claude/skills/', '.claude/agents/', '.claude/factory/', 'docs/agents/'];
const MANAGED_FILES = [SETTINGS, MCP_JSON, CLAUDE_MD, GITIGNORE];

export async function readLock(root: string, diag: Diagnostics): Promise<Lock | undefined> {
  const text = await readFile(join(root, LOCK_FILE), 'utf8').catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    const lock = JSON.parse(text) as unknown;
    if (isRecord(lock) && lock.lockVersion === 1) return checkLocale(lock, diag) ? checkPaths(lock as unknown as Lock, diag) : undefined;
    diag.error(LOCK_FILE, 'lockVersion', 'invalid-lockfile', t('generate.lockUnknownVersion'));
  } catch (e) {
    diag.error(LOCK_FILE, '', 'invalid-lockfile', t('generate.lockInvalidJson', { detail: (e as Error).message }));
  }
  return undefined;
}

/**
 * O idioma dos gerados (issue #52). Um lockfile de antes do campo foi gerado em pt-BR, o único idioma
 * de então: lido assim, o `plan --check` de uma fábrica em pt-BR continua sem diferença.
 */
function checkLocale(lock: Record<string, unknown>, diag: Diagnostics): boolean {
  // Só a ausência vale como pt-BR: `null` é um valor e cai na validação, como qualquer outro.
  if (lock.locale === undefined) lock.locale = LEGACY_LOCALE;
  if (isLocale(lock.locale)) return true;
  diag.error(LOCK_FILE, 'locale', 'invalid-lockfile', t('generate.lockInvalidLocale', { locale: String(lock.locale), allowed: LOCALES.join(', ') }));
  return false;
}

/**
 * O `apply` apaga o que o lockfile diz ser do motor e saiu da configuração. O lockfile vai versionado
 * e quase ninguém lê o diff dele: um caminho com `..`, absoluto ou fora das pastas do motor recusa o
 * lockfile inteiro, em vez de virar uma remoção fora do lugar.
 */
function checkPaths(lock: Lock, diag: Diagnostics): Lock | undefined {
  const owned = [...Object.keys(lock.generated ?? {}), ...Object.keys(lock.adopted ?? {})];
  const packs = Object.values(lock.packs ?? {}).flatMap((p) => Object.keys(p.files ?? {}));
  const bad = [
    ...owned.filter((p) => !isSafeRelative(p) || !OWNED_ROOTS.some((r) => p.startsWith(r))),
    ...packs.filter((p) => !isSafeRelative(p)),
    // O plano tira as chaves antigas de cada arquivo de managed: só os compartilhados que o motor gerencia.
    ...Object.keys(lock.managed ?? {}).filter((p) => !MANAGED_FILES.includes(p)),
  ];
  if (bad.length === 0) return lock;
  diag.error(LOCK_FILE, '', 'invalid-lockfile', t('generate.lockOutsidePaths', { paths: bad.join(', ') }));
  return undefined;
}

export interface LockParts {
  packs: Record<string, PackLock>;
  generated: Record<string, string>;
  managed: Record<string, string[]>;
  adopted: Record<string, string>;
  projectSkills?: Record<string, string>;
}

export function buildLock(model: FactoryModel, { projectSkills, ...parts }: LockParts): Lock {
  const { presetRef, preset } = model;
  const { tracker, forge } = model.config;
  const own = [presetAdapter(preset, tracker.type), forge && presetForge(preset, forge.type)].filter((a) => a !== undefined);
  return {
    ...(own.length > 0 ? { adapters: Object.fromEntries(own.map(({ type, path, sha256 }) => [type, { path, sha256 }])) } : {}),
    ...(projectSkills && Object.keys(projectSkills).length > 0 ? { projectSkills } : {}),
    ...(model.config.schemaVersion >= PRODUCTS_SCHEMA ? { schemaVersion: model.config.schemaVersion, presetSchema: preset.presetSchema } : {}),
    lockVersion: 1,
    motor: model.motorVersion,
    locale: model.config.locale,
    preset: { uses: presetRef.uses, resolved: presetRef.resolved, version: preset.version, sha256: presetRef.sha256 },
    ...parts,
  };
}

export function lockText(lock: Lock): string {
  return stableJson(lock);
}

/** Todos os caminhos que o lockfile diz serem do motor (gerados, cópias de pacote e adotados). */
export function ownedPaths(lock: Lock | undefined, skillsDir: string): Set<string> {
  if (!lock) return new Set();
  const packFiles = Object.values(lock.packs ?? {}).flatMap((p) => Object.keys(p.files ?? {}).map((f) => `${skillsDir}/${f}`));
  return new Set([...Object.keys(lock.generated ?? {}), ...Object.keys(lock.adopted ?? {}), ...packFiles]);
}

/**
 * One hash per project skill folder the plant attaches to a station (issue #84), with `hashDir`: an
 * edit, a new file or a removed one changes it, and `plan --check` reports the lockfile as out of date.
 * Only files git tracks or does not ignore count: a `__pycache__` or a build output that exists on one
 * computer would give a hash that a clean clone (the CI) cannot reproduce.
 */
export async function projectSkillHashes(model: FactoryModel, git?: GitRunner): Promise<Record<string, string>> {
  const dirs = [...new Set(model.setups.flatMap((s) => s.projectSkills))].sort();
  const out: Record<string, string> = {};
  for (const dir of dirs) {
    const full = join(model.root, dir);
    const visible = git && (await notIgnored(git, model.root, dir));
    const files = (await listFiles(full)).filter((rel) => !visible || visible.has(rel));
    out[dir] = await hashDir(full, files);
  }
  return out;
}

/**
 * The files of `dir` (relative to it) that git tracks or does not ignore. Outside a git repository, or
 * without git, `undefined`: then every file counts, since nothing tells which ones are local.
 */
async function notIgnored(git: GitRunner, root: string, dir: string): Promise<Set<string> | undefined> {
  const listed = await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', dir], root).catch(() => undefined);
  if (listed === undefined) return undefined;
  const prefix = `${dir}/`;
  return new Set(listed.split('\0').filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length)));
}
