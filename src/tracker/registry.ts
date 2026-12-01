import type { TrackerAdapter } from './adapter.js';
import type { TargetFormat } from './format.js';
import { jira } from './jira.js';
import { local } from './local.js';

const ADAPTERS: Record<string, TrackerAdapter> = { jira };
/** Todo tipo de destino tem um padrão de texto; só os externos têm adaptador de tracker. */
const FORMATS: Record<string, TargetFormat> = { local, jira };

export function getAdapter(type: string): TrackerAdapter | undefined {
  return ADAPTERS[type];
}

export function adapterTypes(): string[] {
  return Object.keys(ADAPTERS);
}

export function getFormat(type: string): TargetFormat | undefined {
  return FORMATS[type];
}

export function formatTypes(): string[] {
  return Object.keys(FORMATS);
}

export { mcpToolName, type BuiltCall, type CallContext, type CallFields, type TrackerAdapter, type TrackerDocContext, type WriteTool } from './adapter.js';
export { renderField, type FieldValue, type Rendered, type TargetFormat } from './format.js';
