import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '../config/check.js';
import type { Diagnostics } from '../config/diagnostics.js';
import type { FactoryModel } from '../factory.js';
import { stableJson } from './text.js';
import { isSafeRelative } from '../util/paths.js';
import { CLAUDE_MD, GITIGNORE, MCP_JSON, SETTINGS } from './managed.js';
import { LOCK_FILE, type Lock, type PackLock } from './types.js';

/** As pastas que o motor gera: um caminho do lockfile fora delas não é do motor. */
export const OWNED_ROOTS = ['.claude/skills/', '.claude/agents/', '.claude/factory/', 'docs/agents/'];
const MANAGED_FILES = [SETTINGS, MCP_JSON, CLAUDE_MD, GITIGNORE];

export async function readLock(root: string, diag: Diagnostics): Promise<Lock | undefined> {
  const text = await readFile(join(root, LOCK_FILE), 'utf8').catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    const lock = JSON.parse(text) as unknown;
    if (isRecord(lock) && lock.lockVersion === 1) return checkPaths(lock as unknown as Lock, diag);
    diag.error(LOCK_FILE, 'lockVersion', 'lockfile-invalido', 'versão de lockfile desconhecida; atualize o workcell');
  } catch (e) {
    diag.error(LOCK_FILE, '', 'lockfile-invalido', `o lockfile não é um JSON válido (${(e as Error).message}); rode workcell apply`);
  }
  return undefined;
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
  diag.error(LOCK_FILE, '', 'lockfile-invalido', `o lockfile cita caminhos fora das pastas da fábrica: ${bad.join(', ')}. Confira o histórico do arquivo (alguém o editou?) e rode workcell apply a partir de um lockfile válido`);
  return undefined;
}

export interface LockParts {
  packs: Record<string, PackLock>;
  generated: Record<string, string>;
  managed: Record<string, string[]>;
  adopted: Record<string, string>;
}

export function buildLock(model: FactoryModel, parts: LockParts): Lock {
  const { presetRef, preset } = model;
  return {
    lockVersion: 1,
    motor: model.motorVersion,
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
