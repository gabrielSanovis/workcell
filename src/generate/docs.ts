import { decisionTypeName, isRouteAvailable, issueTypeName, SUBTASK_TYPE } from '../config/factory-config.js';
import type { FactoryModel } from '../factory.js';
import type { TextFile } from './skills.js';
import { t } from '../i18n/index.js';

export const ISSUE_TRACKER_DOC = 'docs/agents/issue-tracker.md';

/** Regras do tracker que as skills externas leem no lugar do setup delas (FR-011). */
export function generateDocs(model: FactoryModel): TextFile[] {
  const { config, preset } = model;
  // Com status próprio de um tipo, a linha diz os dois: Backlog; em Incidente, Triaged.
  const types = Object.keys(preset.routes).filter((t) => isRouteAvailable(config, t));
  const states = preset.states.flatMap((state) => {
    const general = config.tracker.states[state];
    const own = types.flatMap((type) => {
      const status = config.tracker.statesByType?.[type]?.[state];
      return status === undefined || status === general ? [] : [t('generated.doc.statusByType', { type: issueTypeName(config, type), status }, config.locale)];
    });
    if (general === undefined && own.length === 0) return [];
    return [{ state, status: [...(general === undefined ? [] : [general]), ...own].join('; ') }];
  });
  const content = model.adapter.issueTrackerDoc({
    factory: config.name,
    project: config.tracker.project,
    ...(config.tracker.repository ? { repository: config.tracker.repository } : {}),
    mcpServer: config.tracker.mcpServer,
    issueTypes: Object.keys(preset.routes)
      .filter((t) => isRouteAvailable(config, t))
      .map((t) => issueTypeName(config, t)),
    subtaskType: issueTypeName(config, SUBTASK_TYPE),
    decisionType: decisionTypeName(config),
    states,
    locale: config.locale,
  });
  return [{ path: ISSUE_TRACKER_DOC, content }];
}
