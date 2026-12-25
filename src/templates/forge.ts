import { type PlantForge, plantForge } from '../generate/repository.js';
import type { StationSetup } from '../config/factory-config.js';
import type { FactoryModel } from '../factory.js';
import { type MessageKey, t } from '../i18n/index.js';
import { type EngineOperation, type ForgeWrite, isEngineOperation, isForgeWrite, isTrackerWrite } from '../preset/model.js';
import { BRANCH_STATUS, GIT_WRITES, REPO_SERVER } from '../repository/names.js';
import { mcpToolName } from '../tracker/registry.js';

/** What a station that works with the forge has in its skill and in its inspector (spec 009); nothing for the others. */

const code = (text: string): string => `\`${text}\``;
const gitTool = (name: string): string => code(mcpToolName(REPO_SERVER, name));

/** The forge, when the station has an operation that is not the tracker's. */
export function stationForge(model: FactoryModel, { station }: StationSetup): PlantForge | undefined {
  return station.writes.every(isTrackerWrite) ? undefined : plantForge(model);
}

/** The attributes and fields of each write of the forge in the batch (contracts/board.md). */
export const FORGE_OP_HELP: Record<ForgeWrite, MessageKey> = {
  open_pull_request: 'generated.op.open_pull_request',
  update_pull_request: 'generated.op.update_pull_request',
  submit_review: 'generated.op.submit_review',
  reply_review_comment: 'generated.op.reply_review_comment',
  pull_request_comment: 'generated.op.pull_request_comment',
  merge: 'generated.op.merge',
};

const GIT_HELP: Record<EngineOperation, MessageKey> = {
  start_branch: 'generated.git.start_branch',
  commit: 'generated.git.commit',
  push_branch: 'generated.git.push_branch',
};

/** The call of a git operation, with every argument in place. */
function gitCall(op: EngineOperation, station: string): string {
  const values: Record<string, unknown> = { issue: '<key>', station, message: '<message>', paths: ['<path>'], commit: '<hash>' };
  return JSON.stringify(Object.fromEntries(Object.keys(GIT_WRITES[op].args).map((arg) => [arg, values[arg]])));
}

/** The section on the repository: what is read, with what, and the calls of the git operations the machine can do. */
export function repositorySection(model: FactoryModel, setup: StationSetup): string {
  const forge = stationForge(model, setup);
  if (!forge) return '';
  const { locale } = model.config;
  const { target, adapter } = forge;
  const reads = adapter.readTools.map((tool) => code(mcpToolName(target.mcpServer, tool))).join(', ');
  const git = setup.machine.can.filter(isEngineOperation).map((op) => t('generated.git.call', { tool: gitTool(op), call: gitCall(op, setup.station.id), help: t(GIT_HELP[op], {}, locale) }, locale));
  const calls = git.length > 0 ? t('generated.git.calls', { calls: git.join('\n') }, locale) : '';
  return t('generated.repository', { repository: target.repository, base: target.base, branch: target.branch, forge: adapter.displayName, reads, branchStatus: gitTool(BRANCH_STATUS), calls }, locale);
}

/** The batch the skill shows: the write that delivers in the forge when the machine has one, or the ones of an issue. */
export function exampleKey({ machine }: StationSetup): MessageKey {
  if (machine.can.includes('submit_review')) return 'generated.example.review';
  return machine.can.includes('open_pull_request') ? 'generated.example.pullRequest' : 'generated.example.issue';
}

/** Whether the machine changes code, which decides the rule about it. */
export const changesCode = ({ machine }: StationSetup): boolean => machine.can.some(isEngineOperation);

/** Where the approved batch goes: the tracker, the forge, or both. */
export function destinations(model: FactoryModel, { machine }: StationSetup): string {
  const names = [...(machine.can.some(isTrackerWrite) ? [model.adapter.displayName] : []), ...(machine.can.some(isForgeWrite) && model.forgeAdapter ? [model.forgeAdapter.displayName] : [])];
  return names.length > 0 ? names.join(' / ') : model.adapter.displayName;
}

/** The reads of an inspector that has a change to check: the branch, and the pull request. */
export function inspectorReads(model: FactoryModel, setup: StationSetup): string[] {
  const forge = stationForge(model, setup);
  return forge ? [mcpToolName(REPO_SERVER, BRANCH_STATUS), ...forge.adapter.readTools.map((tool) => mcpToolName(forge.target.mcpServer, tool))] : [];
}

/** How the product the station delivers gets to the pull request; nothing when it lives only in the tracker. */
export function deliveryText(model: FactoryModel, { station }: StationSetup): string {
  const place = model.config.forge?.places[station.produces];
  if (place === undefined) return '';
  const { locale } = model.config;
  const isTracked = model.config.tracker.states[station.produces] !== undefined || Object.values(model.config.tracker.statesByType ?? {}).some((states) => states[station.produces] !== undefined);
  const how = t(place === 'review' ? 'generated.delivery.review' : 'generated.delivery.pullRequest', { produces: station.produces, place }, locale);
  return how + t(isTracked ? 'generated.delivery.andStatus' : 'generated.delivery.noStatus', { produces: station.produces }, locale);
}
