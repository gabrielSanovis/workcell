import { readFileSync } from 'node:fs';
import type { TrackerAdapter } from './adapter.js';
import { tGenerated } from '../i18n/generated.js';
import { declarativeAdapter } from './declarative/adapter.js';
import { type ForgeAdapter, forgeAdapter } from './declarative/forge-adapter.js';
import { parseForgeAdapter } from './declarative/forge-spec.js';
import { AdapterError, adapterKind, type Kind, parseAdapter, unmappedWrites } from './declarative/spec.js';

/**
 * The built-in adapters (spec 008, R1): `src/tracker/adapters/<type>/adapter.yaml` and its document
 * templates. The build reads them once (scripts/adapters.mjs): esbuild puts them in every bundle, and
 * the tests read the copy the build writes next to this module, so no YAML parser runs here.
 */

/** One adapter folder: the parsed `adapter.yaml` and the `doc.<locale>.md` templates. */
export interface AdapterSource {
  adapter: unknown;
  docs: Record<string, string>;
}

/** In the bundles, esbuild replaces this with the built-in adapters (scripts/bundle.mjs). */
declare const FACTORY_BUILTIN_ADAPTERS: Record<string, AdapterSource> | undefined;

function sources(): Record<string, AdapterSource> {
  if (typeof FACTORY_BUILTIN_ADAPTERS === 'object') return FACTORY_BUILTIN_ADAPTERS;
  return JSON.parse(readFileSync(new URL('./adapters.json', import.meta.url), 'utf8')) as Record<string, AdapterSource>;
}

/** A broken built-in adapter is an engine bug: the error says which one. */
function reading<T extends { type: string }>(type: string, read: () => T): T {
  try {
    const spec = read();
    if (spec.type !== type) throw new AdapterError('adapter-schema', tGenerated('generated.adapter.problem', { where: 'type', problem: tGenerated('generated.adapter.wrongType', { type }) }));
    return spec;
  } catch (e) {
    if (e instanceof AdapterError) throw new AdapterError(e.code, tGenerated('generated.adapter.builtinBroken', { type, detail: e.message }));
    throw e;
  }
}

/** A built-in adapter maps every write a station can do: the board and the generator call each one (`unmapped-operation`). */
export function load(type: string, source: AdapterSource): TrackerAdapter {
  const spec = reading(type, () => {
    const parsed = parseAdapter(source.adapter, source.docs);
    const unmapped = unmappedWrites(parsed);
    if (unmapped.length > 0) throw new AdapterError('unmapped-operation', tGenerated('generated.adapter.problem', { where: 'operations', problem: tGenerated('generated.adapter.unmapped', { operations: unmapped.join(', ') }) }));
    return parsed;
  });
  return declarativeAdapter(spec);
}

export function loadForge(type: string, source: AdapterSource): ForgeAdapter {
  return forgeAdapter(reading(type, () => parseForgeAdapter(source.adapter, source.docs)));
}

function ofKind(kind: Kind): [string, AdapterSource][] {
  return Object.entries(sources()).filter(([, { adapter }]) => adapterKind(adapter) === kind);
}

let cache: Record<string, TrackerAdapter> | undefined;

/** The built-in tracker adapters by type, in the order of their folders. A broken one is an engine bug: it throws. */
export function builtinAdapters(): Record<string, TrackerAdapter> {
  cache ??= Object.fromEntries(ofKind('tracker').map(([type, source]) => [type, load(type, source)]));
  return cache;
}

let forgeCache: Record<string, ForgeAdapter> | undefined;

/** The built-in forges by type (spec 009). */
export function builtinForges(): Record<string, ForgeAdapter> {
  forgeCache ??= Object.fromEntries(ofKind('forge').map(([type, source]) => [type, loadForge(type, source)]));
  return forgeCache;
}

export function builtinAdapter(type: string): TrackerAdapter {
  const adapter = builtinAdapters()[type];
  if (!adapter) throw new Error(tGenerated('generated.adapter.noBuiltin', { type }));
  return adapter;
}
