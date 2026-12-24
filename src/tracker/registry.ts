import type { TrackerAdapter } from './adapter.js';
import type { TargetFormat } from './format.js';
import { builtinAdapters, builtinForges } from './builtin.js';
import { local } from './local.js';

/** The adapters of a preset, by type (spec 008). The engine has no list of them: each caller passes the ones of its factory. */
export type Adapters = Readonly<Record<string, TrackerAdapter>>;

/** The external targets' adapters: the built-in declarative ones (spec 008, R1), then the preset's. */
export function getAdapter(type: string, preset: Adapters = {}): TrackerAdapter | undefined {
  return [builtinAdapters(), preset].find((adapters) => Object.hasOwn(adapters, type))?.[type];
}

export function adapterTypes(): string[] {
  return Object.keys(builtinAdapters());
}

/**
 * The types of the forges the engine ships (spec 009). They are no trackers: `getAdapter` does not find
 * them, so a plant with one is still refused until the guards of a forge exist (009, "Gate").
 */
export function forgeTypes(): string[] {
  return Object.keys(builtinForges());
}

/** Todo tipo de destino tem um padrão de texto; só os externos têm adaptador de tracker. */
export function getFormat(type: string, preset: Adapters = {}): TargetFormat | undefined {
  return type === local.type ? local : getAdapter(type, preset);
}

export function formatTypes(): string[] {
  return [local.type, ...adapterTypes()];
}

export { mcpToolName, UnsupportedWrite, type BuiltCall, type CallContext, type CallFields, type TrackerAdapter, type TrackerDocContext, type WriteTool } from './adapter.js';
export { renderField, type FieldValue, type Rendered, type TargetFormat } from './format.js';
