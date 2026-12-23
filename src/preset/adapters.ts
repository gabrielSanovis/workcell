import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Diagnostics } from '../config/diagnostics.js';
import { normalizeEol, parseYamlText } from '../config/files.js';
import { t } from '../i18n/index.js';
import type { TrackerAdapter } from '../tracker/adapter.js';
import { declarativeAdapter } from '../tracker/declarative/adapter.js';
import { AdapterError, type AdapterSpec, freedReads, parseAdapter } from '../tracker/declarative/spec.js';
import { type Adapters, formatTypes } from '../tracker/registry.js';
import { hashDir } from '../util/hash.js';
import type { Preset } from './model.js';

/**
 * The adapters a preset brings (spec 008, contracts/preset.md): `adapters/<type>/adapter.yaml` and its
 * `doc.<locale>.md`. Reading them reports nothing: `validate` refuses the problems of the adapter the
 * plant uses, and `preset-check` the ones of every adapter.
 */

export const ADAPTERS_DIR = 'adapters';

/** The type is a folder of the preset and the name of a generated file: a plain word, never a path. */
export const ADAPTER_TYPE = /^[a-z][a-z0-9-]*$/;

interface Folder {
  /** The folder's name, which is the adapter's `type`. */
  type: string;
  /** The adapter's folder in the preset, as the lockfile records it. */
  path: string;
  /** `adapter.yaml`, as the messages show it. */
  file: string;
  /** Hash of the whole folder: the YAML and the document templates (008 R10). */
  sha256: string;
}

export type LoadedAdapter = Folder & { spec: AdapterSpec; adapter: TrackerAdapter };
export type BrokenAdapter = Folder & { error: { code: string; message: string } };
export type PresetAdapter = LoadedAdapter | BrokenAdapter;

async function docTemplates(dir: string): Promise<Record<string, string>> {
  const docs: Record<string, string> = {};
  for (const name of (await readdir(dir)).sort()) {
    const locale = /^doc\.(.+)\.md$/.exec(name)?.[1];
    if (locale) docs[locale] = normalizeEol(await readFile(join(dir, name), 'utf8'));
  }
  return docs;
}

async function readSpec(dir: string, type: string, file: string): Promise<AdapterSpec> {
  if (formatTypes().includes(type)) throw new AdapterError('adapter-shadows-builtin', t('preset.adapterShadows', { type }));
  if (!ADAPTER_TYPE.test(type)) throw new AdapterError('adapter-schema', t('preset.adapterFolder', { type }));
  let raw: unknown;
  try {
    raw = parseYamlText(await readFile(join(dir, 'adapter.yaml'), 'utf8'), file);
  } catch (e) {
    throw new AdapterError('adapter-schema', (e as Error).message);
  }
  const spec = parseAdapter(raw, await docTemplates(dir), 'preset');
  if (spec.type !== type) throw new AdapterError('adapter-schema', t('preset.adapterType', { type: spec.type, folder: type }));
  return spec;
}

async function readAdapter(dir: string, label: string, type: string): Promise<PresetAdapter> {
  const path = `${ADAPTERS_DIR}/${type}`;
  const file = `${label}/${path}/adapter.yaml`;
  const folder: Folder = { type, path, file, sha256: await hashDir(join(dir, path)) };
  try {
    const spec = await readSpec(join(dir, path), type, file);
    return { ...folder, spec, adapter: declarativeAdapter(spec) };
  } catch (e) {
    if (!(e instanceof AdapterError)) throw e;
    return { ...folder, error: { code: e.code, message: e.message } };
  }
}

/** Every folder of the preset's `adapters/`, read or with the problem found; none when there is no `adapters/`. */
export async function readPresetAdapters(dir: string, label: string): Promise<PresetAdapter[]> {
  const entries = await readdir(join(dir, ADAPTERS_DIR), { withFileTypes: true }).catch(() => []);
  const types = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name).sort();
  return Promise.all(types.map((type) => readAdapter(dir, label, type)));
}

/** The preset's adapters that can be used, by type. */
export function adaptersOf(preset: Pick<Preset, 'adapters'>): Adapters {
  return Object.fromEntries(preset.adapters.flatMap((a) => ('adapter' in a ? [[a.type, a.adapter]] : [])));
}

/** The preset's adapter of a type; `undefined` for a built-in type or one the preset does not have. */
export function presetAdapter(preset: Pick<Preset, 'adapters'>, type: string): LoadedAdapter | undefined {
  const found = preset.adapters.find((a) => a.type === type);
  return found && 'adapter' in found ? found : undefined;
}

export function reportBroken(adapter: BrokenAdapter, diag: Diagnostics): void {
  diag.error(adapter.file, '', adapter.error.code, adapter.error.message);
}

/**
 * The reads a preset adapter frees pass with no station, inspection or approval, and only a person can
 * tell whether one of them writes: they are listed for whoever adopts the preset (008 R7).
 */
export function warnReads(adapter: LoadedAdapter, file: string, field: string, diag: Diagnostics): void {
  diag.warn(file, field, 'preset-reads', t('preset.adapterReads', { type: adapter.type, tools: freedReads(adapter.spec.reads).join(', ') }));
}
