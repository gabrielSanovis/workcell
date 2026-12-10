import type { FactoryModel } from '../factory.js';
import { inspectorName } from '../config/names.js';
import { getProvider } from '../provider/registry.js';
import { inspectorAgent } from '../templates/station.js';
import type { TextFile } from './skills.js';

/** Um subagente inspetor por estação do preset (R13). */
export function generateAgents(model: FactoryModel): TextFile[] {
  return model.setups.map((setup) => ({
    path: getProvider().agentFile(inspectorName(model.config.schemaVersion, setup.station.id)),
    content: inspectorAgent(model, setup),
  }));
}
