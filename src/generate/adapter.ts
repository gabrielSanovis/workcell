import { adapterFile } from '../board/config.js';
import type { FactoryModel } from '../factory.js';
import { presetAdapter, presetForge } from '../preset/adapters.js';
import { runtimeForgeAdapter } from '../tracker/declarative/forge-spec.js';
import { runtimeAdapter } from '../tracker/declarative/spec.js';
import type { TextFile } from './skills.js';
import { stableJson } from './text.js';
import { generatedNote } from './types.js';

/**
 * The run-time copy of the target's adapter when it comes from the preset (spec 008, R12): the board and
 * the hooks run from their bundles, which carry only the built-in adapters and never read the preset.
 */
export function generateAdapter(model: FactoryModel): TextFile[] {
  const { config, preset } = model;
  const file = (type: string, raw: Record<string, unknown>): TextFile => ({ path: adapterFile(type), content: stableJson({ $generated: generatedNote(config.locale), ...raw }) });
  const own = presetAdapter(preset, config.tracker.type);
  const forge = config.forge && presetForge(preset, config.forge.type);
  return [...(own ? [file(own.type, runtimeAdapter(own.spec))] : []), ...(forge ? [file(forge.type, runtimeForgeAdapter(forge.forge.spec))] : [])];
}
