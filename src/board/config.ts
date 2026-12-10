import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tBoard } from '../i18n/board.js';
import { isLocale, type Locale } from '../i18n/locale.js';
import { MANIFEST_VERSION, type Manifest } from './manifest.js';

/**
 * O que o servidor do board sabe da fábrica. Vem do manifest gerado pelo `apply`: o servidor roda no
 * projeto sem o CLI e sem ler o `factory.yaml` (docs/specs/005-board-local/data-model.md).
 */
export interface BoardConfig {
  /** Nome da fábrica; é também o nome da pasta do board. */
  factory: string;
  /** Colunas, na ordem dos estados do preset, com o nome do bloco `local`. */
  columns: { state: string; name: string }[];
  /** Destinos externos habilitados. */
  targets: { name: string; type: string; displayName: string }[];
  manifest: Manifest;
}

export const BOARD_SERVER = 'factory-board';
export const BOARD_BUNDLE = '.claude/factory/board.mjs';
export const MANIFEST_FILE = '.claude/factory/manifest.json';

export class BoardConfigError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

function readColumns(value: unknown): BoardConfig['columns'] | undefined {
  if (!Array.isArray(value)) return undefined;
  const columns = value.filter((c): c is { state: string; name: string } => isRecord(c) && isText(c.state) && isText(c.name));
  return columns.length === value.length ? columns : undefined;
}

function readTargets(value: unknown): BoardConfig['targets'] | undefined {
  if (!isRecord(value)) return undefined;
  const targets = Object.entries(value).map(([name, t]) => (isRecord(t) && isText(t.type) && isText(t.displayName) ? { name, type: t.type, displayName: t.displayName } : undefined));
  return targets.every(Boolean) ? (targets as BoardConfig['targets']) : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new BoardConfigError(tBoard('board.config.badJson', { file: MANIFEST_FILE, error: (e as Error).message }));
  }
}

/** Lê o manifest; versão velha ou sem a seção `board` pede um novo `workcell apply`. */
export function parseBoardConfig(text: string): BoardConfig {
  const manifest = parseJson(text);
  if (!isRecord(manifest) || manifest.manifestVersion !== MANIFEST_VERSION || !isRecord(manifest.board)) {
    throw new BoardConfigError(tBoard('board.config.oldManifest', { file: MANIFEST_FILE, version: MANIFEST_VERSION }));
  }
  const columns = readColumns(manifest.board.columns);
  const targets = readTargets(manifest.targets);
  if (!isText(manifest.board.dir) || !columns || !targets || !isRecord(manifest.stations)) {
    throw new BoardConfigError(tBoard('board.config.incomplete', { file: MANIFEST_FILE }));
  }
  return { factory: manifest.board.dir, columns, targets, manifest: manifest as unknown as Manifest };
}

/** A raiz do projeto: o Claude Code inicia o servidor nela e também passa `CLAUDE_PROJECT_DIR` (R6). */
export function projectRoot(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): string {
  return env.CLAUDE_PROJECT_DIR || cwd;
}

export async function readBoardConfig(root: string): Promise<BoardConfig> {
  const text = await readFile(join(root, MANIFEST_FILE), 'utf8').catch(() => undefined);
  if (text === undefined) throw new BoardConfigError(tBoard('board.config.noManifest', { file: MANIFEST_FILE }));
  return parseBoardConfig(text);
}

/**
 * O nome da pessoa (`person` do `factory/local.yaml`): vai no carimbo do texto para copiar e no aval.
 * Leitura de uma linha, como o hook faz, para o servidor não depender do parser de YAML.
 */
export async function readPerson(root: string): Promise<string> {
  const text = await readFile(join(root, 'factory/local.yaml'), 'utf8').catch(() => '');
  // [ \t]* e não \s*: com `person:` vazio, \s* atravessaria a quebra e leria a linha seguinte.
  const m = /^person:[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^#\r\n]*?))[ \t]*(?:#.*)?$/m.exec(text);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
}

/**
 * Idioma do manifest que não traz `locale` (gerado antes da issue #52): o português, porque as
 * fábricas daquela época falam português e o manifest vai commitado. O próximo `apply` grava o idioma.
 */
export const LEGACY_LOCALE: Locale = 'pt-BR';

/** O `locale` de uma linha do `factory/local.yaml`, como em `readPerson`: sem o parser de YAML. */
export function localLocale(text: string): Locale | undefined {
  const m = /^locale:[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^#\r\n]*?))[ \t]*(?:#.*)?$/m.exec(text);
  const value = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
  return isLocale(value) ? value : undefined;
}

/** O `locale` do manifest; sem ele (ou ilegível), o das fábricas antigas. */
export function manifestLocale(text: string): Locale {
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    return isRecord(value) && isLocale(value.locale) ? value.locale : LEGACY_LOCALE;
  } catch {
    return LEGACY_LOCALE;
  }
}

const readText = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

/**
 * O idioma das mensagens do board, como o CLI escolhe o dele: o `locale` do `factory/local.yaml` vale
 * sobre o do manifest, que o `apply` copia do `factory.yaml`. Síncrono e sem erro: o servidor precisa
 * dele para as descrições das ferramentas, antes de qualquer chamada, e o erro de manifest ausente ou
 * velho sai depois, já no idioma escolhido.
 */
export function readBoardLocale(root: string): Locale {
  const local = localLocale(readText(join(root, 'factory/local.yaml')) ?? '');
  if (local) return local;
  const manifest = readText(join(root, MANIFEST_FILE));
  return manifest === undefined ? LEGACY_LOCALE : manifestLocale(manifest);
}
