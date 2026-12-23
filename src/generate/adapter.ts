import { adapterFile } from '../board/config.js';
import type { FactoryModel } from '../factory.js';
import { presetAdapter } from '../preset/adapters.js';
import { runtimeAdapter } from '../tracker/declarative/spec.js';
import type { TextFile } from './skills.js';
import { stableJson } from './text.js';
import { generatedNote } from './types.js';

/**
 * The run-time copy of the target's adapter when it comes from the preset (spec 008, R12): the board and
 * the hooks run from their bundles, which carry only the built-in adapters and never read the preset.
 */
export function generateAdapter(model: FactoryModel): TextFile[] {
  const own = presetAdapter(model.preset, model.config.tracker.type);
  if (!own) return [];
  return [{ path: adapterFile(own.type), content: stableJson({ $generated: generatedNote(model.config.locale), ...runtimeAdapter(own.spec) }) }];
}
