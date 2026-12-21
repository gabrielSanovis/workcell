import type { TrackerAdapter } from './adapter.js';
import type { TargetFormat } from './format.js';
import { builtinAdapters } from './builtin.js';
import { local } from './local.js';

/** The external targets' adapters: the built-in declarative ones (spec 008, R1). */
export function getAdapter(type: string): TrackerAdapter | undefined {
  return Object.hasOwn(builtinAdapters(), type) ? builtinAdapters()[type] : undefined;
}

export function adapterTypes(): string[] {
  return Object.keys(builtinAdapters());
}

/** Todo tipo de destino tem um padrão de texto; só os externos têm adaptador de tracker. */
export function getFormat(type: string): TargetFormat | undefined {
  return type === local.type ? local : getAdapter(type);
}

export function formatTypes(): string[] {
  return [local.type, ...adapterTypes()];
}

export { mcpToolName, UnsupportedWrite, type BuiltCall, type CallContext, type CallFields, type TrackerAdapter, type TrackerDocContext, type WriteTool } from './adapter.js';
export { renderField, type FieldValue, type Rendered, type TargetFormat } from './format.js';
