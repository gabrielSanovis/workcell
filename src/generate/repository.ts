import { readFileSync } from 'node:fs';
import type { ManifestForgeTarget } from '../board/code.js';
import { type ManifestWriteTool, manifestWriteTool } from '../board/manifest.js';
import type { ForgeTarget } from '../config/forge.js';
import type { FactoryModel } from '../factory.js';
import { t } from '../i18n/index.js';
import { ENGINE_OPERATIONS } from '../preset/model.js';
import { getProvider } from '../provider/registry.js';
import { GIT_READS, GIT_WRITES, REPO_BUNDLE, REPO_SERVER } from '../repository/names.js';
import type { ForgeAdapter } from '../tracker/declarative/forge-adapter.js';
import { mcpToolName } from '../tracker/registry.js';
import type { TextFile } from './skills.js';
import type { ManagedJsonItem } from './types.js';

/**
 * What only a plant with a forge generates (docs/specs/009-repository-forge/data-model.md, "Where the
 * generators and the hooks read"). A plant without one gets none of it, and its files do not change.
 */

export const FORGE_DOC = 'docs/agents/forge.md';

/** In the published package, esbuild replaces this with the bundle of `factory-repo` (scripts/bundle.mjs). */
declare const FACTORY_REPO_SOURCE: string | undefined;

/** The enabled forge with its adapter. */
export interface PlantForge {
  target: ForgeTarget;
  adapter: ForgeAdapter;
}

export function plantForge({ config, forgeAdapter }: Pick<FactoryModel, 'config' | 'forgeAdapter'>): PlantForge | undefined {
  return config.forge && forgeAdapter ? { target: config.forge, adapter: forgeAdapter } : undefined;
}

/** The variables with the key of a target, each once: `factory-repo` and the shells of the agent go without them. */
export function keyVariables({ tracker, forge }: FactoryModel['config']): string[] {
  return [...new Set([tracker.keyEnv, forge?.keyEnv].filter((name) => name !== undefined))];
}

/** Outside the package (tests, `dist/`), the bundle comes from the `bin/repo.mjs` the build generated. */
function repoSource(): string {
  if (typeof FACTORY_REPO_SOURCE === 'string') return FACTORY_REPO_SOURCE;
  try {
    return readFileSync(new URL('../../bin/repo.mjs', import.meta.url), 'utf8');
  } catch {
    throw new Error(t('generate.repoBundleMissing'));
  }
}

export function generateRepository(model: FactoryModel): TextFile[] {
  const forge = plantForge(model);
  if (!forge) return [];
  const { target, adapter } = forge;
  const { repository, base, branch, mcpServer } = target;
  return [
    { path: REPO_BUNDLE, content: repoSource() },
    { path: FORGE_DOC, content: adapter.forgeDoc({ repository, base, branch, mcpServer, gitServer: REPO_SERVER, locale: model.config.locale }) },
  ];
}

/** What the hook looks for in a shell command: the forge's program, and the commands that write to the tracker. */
function shellRules({ spec }: PlantForge['adapter'], denied: readonly string[] = []): Pick<ManifestForgeTarget, 'shell' | 'shellDenied'> {
  return { ...(spec.shell ? { shell: spec.shell } : {}), ...(denied.length > 0 ? { shellDenied: [...denied] } : {}) };
}

/** The forge in the manifest: what the board, the hooks and `factory-repo` know of it. */
export function forgeManifest(model: FactoryModel, { target, adapter }: PlantForge): ManifestForgeTarget {
  const { pipelines, ci, spec, otherServerPattern } = adapter;
  const git = (tool: string): string => mcpToolName(REPO_SERVER, tool);
  const ops: Record<string, string> = Object.fromEntries(ENGINE_OPERATIONS.map((op) => [op, git(op)]));
  const writeTools: Record<string, ManifestWriteTool> = Object.fromEntries(ENGINE_OPERATIONS.map((op) => [git(op), manifestWriteTool(GIT_WRITES[op])]));
  for (const write of adapter.writes) {
    for (const [step, tool] of Object.entries(adapter.writeTools(write))) {
      const name = mcpToolName(target.mcpServer, tool.tool);
      ops[step === 'call' ? write : `${write}.${step}`] = name;
      writeTools[name] = manifestWriteTool(tool);
    }
  }
  return {
    kind: 'forge',
    type: target.type,
    displayName: adapter.displayName,
    mcpServer: target.mcpServer,
    ...(target.mcpUrl ? { mcpUrl: target.mcpUrl } : {}),
    gitServer: REPO_SERVER,
    repository: target.repository,
    base: target.base,
    branch: target.branch,
    ...(target.keyEnv ? { keyEnv: target.keyEnv } : {}),
    keyVariables: keyVariables(model.config),
    ...(target.hideKeys ? {} : { hideKeys: false as const }),
    remotes: spec.remotes,
    ...(target.impact ? { impact: target.impact } : {}),
    pipelines: [...pipelines],
    ci: [...ci],
    ...shellRules(adapter, model.adapter.shellDenied),
    ...(otherServerPattern ? { otherServerPattern } : {}),
    readToolPattern: adapter.readToolPattern,
    ops,
    writeTools,
    stampFormat: adapter.formatStamp('{stamp}'),
    places: target.places,
  };
}

/** The ways back that leave a station, for the board to read in a review or in a comment which one was taken. */
export function stationLoops({ preset }: FactoryModel, station: string): { name: string; early?: boolean }[] {
  const found = preset.lines.flatMap((line) => line.loops ?? []).filter((loop) => loop.from === station);
  const byName = new Map(found.map((loop) => [`${loop.name} ${loop.early === true}`, { name: loop.name, ...(loop.early ? { early: true } : {}) }]));
  return [...byName.values()];
}

const item = (path: string[], value: string): ManagedJsonItem => ({ key: `${path.join('.')}[${value}]`, path, kind: 'arrayItem', value });

/**
 * What the shell cannot do in this plant, as text rules under the hook: a push and a merge ask, and nobody
 * starts `factory-repo` by hand nor reads a key. They are patterns over the command's text, not a boundary.
 */
export function repositorySettings(model: FactoryModel, { target, adapter }: PlantForge): ManagedJsonItem[] {
  const provider = getProvider();
  const variables = provider.variableRules(keyVariables(model.config));
  // Without `hideKeys` the hook adds no line, so there is none to allow.
  const allowed = target.hideKeys ? variables.allow : [];
  const program = adapter.spec.shell?.program;
  const asked = ['git push', 'git push *', ...(program ? [`${program} * merge`, `${program} * merge *`] : [])];
  return [
    item(['enabledMcpjsonServers'], REPO_SERVER),
    ...[...GIT_READS.map((read) => mcpToolName(REPO_SERVER, read)), ...allowed].map((rule) => item(['permissions', 'allow'], rule)),
    ...provider.shellTextRules(asked).map((rule) => item(['permissions', 'ask'], rule)),
    ...[...provider.shellTextRules([`*${REPO_BUNDLE.split('/').at(-1)!}*serve*`]), ...variables.deny].map((rule) => item(['permissions', 'deny'], rule)),
  ];
}

export function repositoryMcpServer(): ManagedJsonItem {
  return { key: `mcpServers.${REPO_SERVER}`, path: ['mcpServers', REPO_SERVER], kind: 'set', value: { command: 'node', args: [REPO_BUNDLE, 'serve'] } };
}
