import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tBoard } from '../i18n/board.js';
import { isLocale, type Locale } from '../i18n/locale.js';
import type { TrackerAdapter } from '../tracker/adapter.js';
import { declarativeAdapter } from '../tracker/declarative/adapter.js';
import { type ForgeAdapter, forgeAdapter } from '../tracker/declarative/forge-adapter.js';
import { parseForgeAdapter } from '../tracker/declarative/forge-spec.js';
import { parseAdapter } from '../tracker/declarative/spec.js';
import { builtinForges } from '../tracker/builtin.js';
import { type Adapters, getAdapter } from '../tracker/registry.js';
import { forgeTarget, MANIFEST_VERSION, type Manifest } from './manifest.js';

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
const ADAPTER_TYPE = /^[a-z][a-z0-9-]*$/;

/** The run-time copy of a preset's adapter, which `apply` writes: this bundle never reads the preset (spec 008, R12). */
export const adapterFile = (type: string): string => `.claude/factory/adapters/${type}.json`;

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

/**
 * The adapter of a target's type: the built-in one, or the preset's from its run-time copy, with the
 * checks the preset's file went through. A copy that is missing or edited throws `BoardConfigError`.
 */
export async function readTargetAdapter(root: string, type: string): Promise<TrackerAdapter> {
  return getAdapter(type) ?? declarativeAdapter(await readCopy(root, type, (raw) => parseAdapter(raw, undefined, 'preset')));
}

async function readForgeAdapter(root: string, type: string): Promise<ForgeAdapter> {
  return builtinForges()[type] ?? forgeAdapter(await readCopy(root, type, (raw) => parseForgeAdapter(raw, undefined, 'preset')));
}

async function readCopy<T extends { type: string }>(root: string, type: string, parse: (raw: unknown) => T): Promise<T> {
  const file = adapterFile(type);
  const text = ADAPTER_TYPE.test(type) ? await readFile(join(root, file), 'utf8').catch(() => undefined) : undefined;
  if (text === undefined) throw new BoardConfigError(tBoard('board.config.noAdapter', { file, type }));
  let spec;
  try {
    spec = parse(JSON.parse(text));
  } catch (e) {
    throw new BoardConfigError(tBoard('board.config.badAdapter', { file, error: (e as Error).message }));
  }
  if (spec.type !== type) throw new BoardConfigError(tBoard('board.config.noAdapter', { file, type }));
  return spec;
}

/** The adapters of the targets whose type is not built-in: one that does not read stops the board, as the manifest does. */
async function readAdapters(root: string, targets: BoardConfig['targets']): Promise<Adapters> {
  const out: Record<string, TrackerAdapter> = {};
  for (const { type } of targets.filter((target) => !getAdapter(target.type))) out[type] = await readTargetAdapter(root, type);
  return out;
}

export interface BoardConfigOptions {
  /**
   * Takes a manifest with a forge (spec 009). No command and no hook passes it: until the guards of a forge
   * exist (part 7), the board of such a plant does not open, as `validate` refuses it.
   */
  forge?: boolean;
}

export async function readBoardConfig(root: string, { forge = false }: BoardConfigOptions = {}): Promise<BoardConfig> {
  const text = await readFile(join(root, MANIFEST_FILE), 'utf8').catch(() => undefined);
  if (text === undefined) throw new BoardConfigError(tBoard('board.config.noManifest', { file: MANIFEST_FILE }));
  const config = parseBoardConfig(text);
  // Always set here: the file has no `adapters`, and one written into it by hand must not count.
  const found = forge ? forgeTarget(config.manifest) : undefined;
  config.manifest.adapters = await readAdapters(root, config.targets.filter((target) => target.name !== found?.name));
  delete config.manifest.forges;
  if (found) config.manifest.forges = { [found.target.type]: await readForgeAdapter(root, found.target.type) };
  return config;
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
