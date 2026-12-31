import type { ForgePlace } from '../board/code.js';
import { type PlantForge, plantForge } from '../generate/repository.js';
import { issueTypeName, type StationSetup, statusName } from '../config/factory-config.js';
import type { FactoryModel } from '../factory.js';
import { type Locale, type MessageKey, t } from '../i18n/index.js';
import { type EngineOperation, type ForgeWrite, isEngineOperation, isForgeWrite, isTrackerWrite } from '../preset/model.js';
import { BRANCH_DIFF, BRANCH_STATUS, GIT_READS, GIT_WRITES, MERGE_CHECK, REPO_SERVER } from '../repository/names.js';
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
  const check = setup.machine.can.includes('merge') ? t('generated.git.mergeCheck', { mergeCheck: gitTool(MERGE_CHECK) }, locale) : '';
  return t('generated.repository', { repository: target.repository, base: target.base, branch: target.branch, forge: adapter.displayName, reads, branchStatus: gitTool(BRANCH_STATUS), branchDiff: gitTool(BRANCH_DIFF), calls: check + calls }, locale);
}

/** The batch the skill shows: the write that delivers in the forge when the machine has one, or the ones of an issue. */
export function exampleKey({ machine }: StationSetup): MessageKey {
  if (machine.can.includes('submit_review')) return 'generated.example.review';
  if (machine.can.includes('merge')) return 'generated.example.merge';
  if (machine.can.includes('open_pull_request')) return 'generated.example.pullRequest';
  if (machine.can.includes('update_pull_request')) return 'generated.example.description';
  return machine.can.includes('pull_request_comment') ? 'generated.example.report' : 'generated.example.issue';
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
  return forge ? [...GIT_READS.map((read) => mcpToolName(REPO_SERVER, read)), ...forge.adapter.readTools.map((tool) => mcpToolName(forge.target.mcpServer, tool))] : [];
}

/** The rule about the code and the merge: a machine that has `merge` sends it in the batch, and by no other way. */
export function codeRule(setup: StationSetup, locale: Locale): string {
  const merges = setup.machine.can.includes('merge');
  if (!changesCode(setup)) return t(merges ? 'generated.rule.noCodeButMerge' : 'generated.rule.noCode', {}, locale);
  return t('generated.rule.code', { merge: t(merges ? 'generated.rule.code.merge' : 'generated.rule.code.noMerge', {}, locale) }, locale);
}

const DELIVERY: Record<ForgePlace, MessageKey> = {
  draft: 'generated.delivery.pullRequest',
  ready: 'generated.delivery.pullRequest',
  description: 'generated.delivery.description',
  review: 'generated.delivery.review',
  comment: 'generated.delivery.report',
  merged: 'generated.delivery.merge',
};

/**
 * How the product the station delivers gets to the pull request; nothing when it lives only in the tracker.
 * The board refuses the transition of a type that has no status for it, so the text says in which `types` there is one.
 */
export function deliveryText({ config }: FactoryModel, { station: { produces } }: StationSetup, types: readonly string[]): string {
  const place = config.forge?.places[produces];
  if (place === undefined) return '';
  const { locale, tracker } = config;
  const hasStatus = (type: string): boolean => statusName(tracker, produces, type) !== undefined;
  const names = (list: string[]): string => list.map((type) => issueTypeName(config, type)).join(', ');
  const tracked = types.filter(hasStatus);
  const untracked = types.filter((type) => !hasStatus(type));
  const how = t(DELIVERY[place], { produces, place }, locale);
  if (tracked.length > 0 && untracked.length > 0) return how + t('generated.delivery.someStatus', { produces, tracked: names(tracked), untracked: names(untracked) }, locale);
  return how + t(untracked.length === 0 ? 'generated.delivery.andStatus' : 'generated.delivery.noStatus', { produces }, locale);
}
