import type { FactoryModel } from '../factory.js';
import { entrySkill, entrySkillName } from '../templates/station.js';

export interface TextFile {
  path: string;
  content: string;
}

/** Uma skill de entrada por estação do preset. */
export function generateSkills(model: FactoryModel): TextFile[] {
  return model.setups.map((setup) => ({
    path: `.claude/skills/${entrySkillName(setup.station.id)}/SKILL.md`,
    content: entrySkill(model, setup),
  }));
}
