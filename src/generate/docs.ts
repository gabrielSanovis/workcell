import { decisionTypeName, isRouteAvailable, issueTypeName, SUBTASK_TYPE } from '../config/factory-config.js';
import type { FactoryModel } from '../factory.js';
import type { TextFile } from './skills.js';

export const ISSUE_TRACKER_DOC = 'docs/agents/issue-tracker.md';

/** Regras do tracker que as skills externas leem no lugar do setup delas (FR-011). */
export function generateDocs(model: FactoryModel): TextFile[] {
  const { config, preset } = model;
  const states = preset.states.flatMap((state) => {
    const status = config.tracker.states[state];
    return status === undefined ? [] : [{ state, status }];
  });
  const content = model.adapter.issueTrackerDoc({
    factory: config.name,
    project: config.tracker.project,
    mcpServer: config.tracker.mcpServer,
    issueTypes: Object.keys(preset.routes)
      .filter((t) => isRouteAvailable(config, t))
      .map((t) => issueTypeName(config, t)),
    subtaskType: issueTypeName(config, SUBTASK_TYPE),
    decisionType: decisionTypeName(config),
    states,
  });
  return [{ path: ISSUE_TRACKER_DOC, content }];
}
