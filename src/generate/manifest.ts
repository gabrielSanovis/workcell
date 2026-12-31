import { MANIFEST_VERSION, type Manifest, type ManifestStation, type ManifestTarget, type ManifestWriteTool, manifestWriteTool } from '../board/manifest.js';
import { issueTypeName, type StationSetup, SUBTASK_TYPE } from '../config/factory-config.js';
import type { FactoryModel } from '../factory.js';
import { hookMessages } from '../i18n/index.js';
import { inspectorName } from '../config/names.js';
import { allowedWriteTools } from '../templates/station.js';
import { mcpToolName } from '../tracker/registry.js';
import { boardManifest } from './board.js';
import { forgeManifest, plantForge, stationLoops } from './repository.js';
import { stationScope } from './scopes.js';
import type { TextFile } from './skills.js';
import { stableJson } from './text.js';
import { generatedNote } from './types.js';

export const MANIFEST = '.claude/factory/manifest.json';

/** Um destino externo habilitado: o servidor MCP, as ferramentas e as traduções dele (spec 005). */
function targetManifest(model: FactoryModel): ManifestTarget {
  const { config, adapter, preset } = model;
  const target = config.tracker;
  const tool = (t: string) => mcpToolName(target.mcpServer, t);
  const writeTools: Record<string, ManifestWriteTool> = {};
  const ops: Record<string, string> = {};
  for (const w of adapter.writes) {
    const write = adapter.writeTool(w);
    ops[w] = tool(write.tool);
    writeTools[tool(write.tool)] = manifestWriteTool(write);
  }
  const types = [...Object.keys(preset.routes), SUBTASK_TYPE];
  return {
    type: target.type,
    displayName: adapter.displayName,
    mcpServer: target.mcpServer,
    ...(target.mcpUrl ? { mcpUrl: target.mcpUrl } : {}),
    project: target.project,
    ...(target.repository ? { repository: target.repository } : {}),
    ...(adapter.otherServerPattern ? { otherServerPattern: adapter.otherServerPattern } : {}),
    source: target.source,
    readToolPattern: adapter.readToolPattern,
    getIssueTool: tool(adapter.getIssueTool),
    issueUpdatedField: adapter.issueUpdatedField,
    ops,
    writeTools,
    ...(ops.transition_issue ? { transitionTool: ops.transition_issue } : {}),
    stampFormat: adapter.formatStamp('{stamp}'),
    states: target.states,
    // Pelo nome real do tipo: o board resolve o status pelo tipo da issue lida na origem.
    ...(target.statesByType
      ? { statesByType: Object.fromEntries(Object.entries(target.statesByType).map(([t, states]) => [issueTypeName(config, t), states])) }
      : {}),
    issueTypes: Object.fromEntries(types.map((t) => [t, issueTypeName(config, t)])),
    subtaskType: issueTypeName(config, SUBTASK_TYPE),
  };
}

/** O que os hooks em PowerShell e o servidor do board leem: eles não leem YAML nem conhecem o preset (contracts/hooks.md). */
export function generateManifest(model: FactoryModel): TextFile[] {
  const { config, preset } = model;
  const forge = plantForge(model);
  const loopsOf = (id: string): Pick<ManifestStation, 'loops'> => {
    const loops = forge ? stationLoops(model, id) : [];
    return loops.length > 0 ? { loops } : {};
  };
  const scopeOf = (setup: StationSetup): Pick<ManifestStation, 'scope'> => {
    const scope = stationScope(setup);
    return scope ? { scope } : {};
  };
  const stations = Object.fromEntries(
    model.setups.map((s) => [
      s.station.id,
      {
        machine: s.machine.name,
        version: s.machine.version,
        model: s.engine.model,
        effort: s.engine.effort,
        produces: s.station.produces,
        tools: allowedWriteTools(model, s),
        inspector: inspectorName(config.schemaVersion, s.station.id),
        maxReturns: s.station.inspection.maxReturns,
        ...loopsOf(s.station.id),
        ...scopeOf(s),
      },
    ]),
  );
  const { stations: stationLimits = {}, enforce = { default: true }, ...limits } = config.limits ?? {};
  const manifest: Manifest & Record<string, unknown> = {
    $generated: generatedNote(config.locale),
    manifestVersion: MANIFEST_VERSION,
    factory: config.name,
    locale: config.locale,
    preset: { name: preset.name, version: preset.version },
    board: boardManifest(model),
    targets: { [config.tracker.name]: targetManifest(model), ...(forge ? { [forge.target.name]: forgeManifest(model, forge) } : {}) },
    stations,
    limits: { ...limits, stations: stationLimits },
    enforce,
    prices: preset.prices,
    keyEnv: config.tracker.keyEnv ?? null,
    deprecated: model.setups
      .filter((s) => s.station.deprecated)
      .map((s) => ({ station: s.station.id, ...s.station.deprecated })),
    // Os textos dos hooks no idioma da fábrica (issue #52): o manifest é commitado e vale para todos,
    // então o locale do factory/local.yaml de cada pessoa não entra aqui.
    messages: hookMessages(config.locale),
  };
  return [{ path: MANIFEST, content: stableJson(manifest) }];
}
