import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Diagnostics } from '../config/diagnostics.js';
import { normalizeEol, parseYamlText } from '../config/files.js';
import { t } from '../i18n/index.js';
import type { TrackerAdapter } from '../tracker/adapter.js';
import { declarativeAdapter } from '../tracker/declarative/adapter.js';
import { type ForgeAdapter, fixedReviewArguments, forgeAdapter } from '../tracker/declarative/forge-adapter.js';
import { callsOf, freedForgeReads, isStepped, parseForgeAdapter } from '../tracker/declarative/forge-spec.js';
import { AdapterError, adapterKind, type AdapterSpec, type Approval, defaultApproval, freedReads, type OperationClass, parseAdapter } from '../tracker/declarative/spec.js';
import type { ForgeExamples } from '../tracker/forge-conformance.js';
import { type Adapters, forgeTypes, formatTypes, getForge } from '../tracker/registry.js';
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
/** An adapter of a forge (spec 009), with the recorded answers the conformance suite reads. */
export type LoadedForge = Folder & { forge: ForgeAdapter; examples: ForgeExamples };
export type BrokenAdapter = Folder & { error: { code: string; message: string } };
export type PresetAdapter = LoadedAdapter | LoadedForge | BrokenAdapter;

async function docTemplates(dir: string): Promise<Record<string, string>> {
  const docs: Record<string, string> = {};
  for (const name of (await readdir(dir)).sort()) {
    const locale = /^doc\.(.+)\.md$/.exec(name)?.[1];
    if (locale) docs[locale] = normalizeEol(await readFile(join(dir, name), 'utf8'));
  }
  return docs;
}

/** `examples/<role>.json`: the recorded answers of a forge's reads (009, forge-adapter.md, "Conformance"). */
async function forgeExamples(dir: string): Promise<ForgeExamples> {
  const examples: ForgeExamples = {};
  for (const name of (await readdir(join(dir, 'examples')).catch(() => [])).sort()) {
    const role = /^(.+)\.json$/.exec(name)?.[1];
    if (!role) continue;
    try {
      examples[role] = JSON.parse(await readFile(join(dir, 'examples', name), 'utf8'));
    } catch (e) {
      throw new AdapterError('adapter-schema', t('preset.adapterExample', { name, detail: (e as Error).message }));
    }
  }
  return examples;
}

type Read = Pick<LoadedAdapter, 'spec' | 'adapter'> | Pick<LoadedForge, 'forge' | 'examples'>;

async function readKind(dir: string, type: string, file: string): Promise<Read> {
  if ([...formatTypes(), ...forgeTypes()].includes(type)) throw new AdapterError('adapter-shadows-builtin', t('preset.adapterShadows', { type }));
  if (!ADAPTER_TYPE.test(type)) throw new AdapterError('adapter-schema', t('preset.adapterFolder', { type }));
  let raw: unknown;
  try {
    raw = parseYamlText(await readFile(join(dir, 'adapter.yaml'), 'utf8'), file);
  } catch (e) {
    throw new AdapterError('adapter-schema', (e as Error).message);
  }
  const isForge = adapterKind(raw) === 'forge';
  const docs = await docTemplates(dir);
  const read: Read = isForge ? { forge: forgeAdapter(parseForgeAdapter(raw, docs, 'preset')), examples: await forgeExamples(dir) } : trackerOf(parseAdapter(raw, docs, 'preset'));
  const own = 'forge' in read ? read.forge.type : read.spec.type;
  if (own !== type) throw new AdapterError('adapter-schema', t('preset.adapterType', { type: own, folder: type }));
  return read;
}

const trackerOf = (spec: AdapterSpec): Pick<LoadedAdapter, 'spec' | 'adapter'> => ({ spec, adapter: declarativeAdapter(spec) });

async function readAdapter(dir: string, label: string, type: string): Promise<PresetAdapter> {
  const path = `${ADAPTERS_DIR}/${type}`;
  const file = `${label}/${path}/adapter.yaml`;
  const folder: Folder = { type, path, file, sha256: await hashDir(join(dir, path)) };
  try {
    return { ...folder, ...(await readKind(join(dir, path), type, file)) };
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

/** The preset's tracker adapters that can be used, by type. */
export function adaptersOf(preset: Pick<Preset, 'adapters'>): Adapters {
  return Object.fromEntries(preset.adapters.flatMap((a) => ('adapter' in a ? [[a.type, a.adapter]] : [])));
}

/** The adapter of a forge, by type: the engine's, then the preset's (spec 009). */
export function forgeOf(preset: Pick<Preset, 'adapters'>, type: string): ForgeAdapter | undefined {
  return getForge(type) ?? presetForge(preset, type)?.forge;
}

/** The preset's forge of a type; `undefined` for a built-in type or one the preset does not have. */
export function presetForge(preset: Pick<Preset, 'adapters'>, type: string): LoadedForge | undefined {
  const found = preset.adapters.find((a) => a.type === type);
  return found && 'forge' in found ? found : undefined;
}

/** The preset's tracker adapter of a type; `undefined` for a built-in type or one the preset does not have. */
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
export function warnReads(adapter: LoadedAdapter | LoadedForge, file: string, field: string, diag: Diagnostics): void {
  diag.warn(file, field, 'preset-reads', t('preset.adapterReads', { type: adapter.type, tools: guardsOf(adapter).reads.join(', ') }));
}

/**
 * What only a person can tell about a preset's forge: whether the files of `ci` are all the ones that say
 * what the CI runs (a push of any other asks nobody), and what the fixed arguments of a review do.
 */
export function warnForge(adapter: LoadedForge, diag: Diagnostics): void {
  const { ci, spec } = adapter.forge;
  const none = t('config.adapterNone');
  diag.warn(adapter.file, '', 'preset-forge', t('preset.adapterForge', { type: adapter.type, ci: ci.join(', ') || none, fixed: fixedReviewArguments(spec).join(', ') || none }));
}

/** The reads an adapter frees and the class and approval of each operation: what a new version may not weaken. */
export interface Guards {
  reads: string[];
  operations: Record<string, { class: OperationClass; approval?: Approval }>;
}

export function guardsOf(adapter: LoadedAdapter | LoadedForge): Guards {
  const isForge = 'forge' in adapter;
  const spec = isForge ? adapter.forge.spec : undefined;
  const review = spec && isStepped(spec.review) ? { submit_review: spec.review } : {};
  const operations = spec ? { ...Object.fromEntries(Object.entries(callsOf(spec)).filter(([name]) => !name.includes('.'))), ...review } : (adapter as LoadedAdapter).spec.operations;
  return {
    reads: spec ? freedForgeReads(spec.reads) : freedReads((adapter as LoadedAdapter).spec.reads),
    operations: Object.fromEntries(Object.entries(operations).map(([name, op]) => [name, { class: op.class, approval: op.approval ?? defaultApproval(op.class) }])),
  };
}
