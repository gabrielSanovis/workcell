import type { FactoryModel } from '../factory.js';
import { inspectorAgent, inspectorName } from '../templates/station.js';
import type { TextFile } from './skills.js';

/** Um subagente inspetor por estação do preset (R13). */
export function generateAgents(model: FactoryModel): TextFile[] {
  return model.setups.map((setup) => ({
    path: `.claude/agents/${inspectorName(setup.station.id)}.md`,
    content: inspectorAgent(model, setup),
  }));
}
