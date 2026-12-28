import { BrokenBlock, withBlock } from '../lote/blocks.js';
import type { EngineArgRule, ForgeArgRule } from '../tracker/adapter.js';
import { has, isRecord, list, type Loose, normalized, s } from './common.js';

/**
 * The check of a write's arguments against the rules of the target's adapter (FR-013, spec 008): what
 * the PreToolUse hook does on each call, and what the conformance suite runs an adapter's own call
 * templates through (src/tracker/conformance.ts).
 */

/** The place of a finding of a review in the diff. */
export interface FindingPlace {
  path?: string;
  line?: number;
  startLine?: number;
}

/**
 * What the rules of a forge compare a call with: the item's branch and pull request as the board has
 * them, and the write the call belongs to (spec 009, contracts/forge-adapter.md, "Argument rules").
 */
export interface ForgeArgContext {
  branch: string;
  base: string;
  pullNumber?: number;
  /** The commit of the approved write. */
  commit?: string;
  /** The body as the board read it, the station's block, and the text that goes in it. */
  block?: { body: string; station: string; text: string };
  /** The finding of this step, or of this item of the list. */
  finding?: FindingPlace;
  findings?: FindingPlace[];
  /** The comments the board read on the item's pull request. */
  reviewComments?: readonly string[];
  /** The key of the item the station is bound to, the station, and the commits the factory made for the item. */
  item?: string;
  station?: string;
  commits?: readonly string[];
}

/** What the rules compare a call with. */
export interface ArgContext {
  project: string;
  /** The `owner/name` repository of a target that has one. */
  repository: string;
  /** The approved text, already converted for the target of the write. */
  approved: string;
  /** Only in a call to a forge; without it, the rules of a forge refuse. */
  forge?: ForgeArgContext;
  msg: (key: string, params?: Record<string, unknown>) => string;
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const isContentRule = (rule: unknown): boolean => rule === 'content' || rule === 'contentList';
export const jsonRule = (rule: Loose): Loose => (isRecord(rule) ? rule.json : undefined);

/** The text is in the batch the inspector approved, converted for this target (whitespace does not count). */
function inBatch(ctx: ArgContext, text: string): boolean {
  const n = normalized(text);
  return n === '' || ctx.approved.includes(n);
}

function checkContent(ctx: ArgContext, value: unknown, name: string): string {
  for (const item of list(value)) {
    if (inBatch(ctx, s(item))) continue;
    return ctx.msg(ctx.approved === '' ? 'hooks.arg.noBatchText' : 'hooks.arg.notInBatch', { name });
  }
  return '';
}

function checkKeyRule(ctx: ArgContext, value: unknown, rule: string, name: string): string {
  const { project } = ctx;
  if (rule === 'issueKey') {
    if (new RegExp(`^${escapeRegex(project)}-\\d+$`).test(s(value))) return '';
    return ctx.msg('hooks.arg.notIssue', { name, value: s(value), project });
  }
  if (rule === 'projectKey') return s(value) === project ? '' : ctx.msg('hooks.arg.notProject', { name, value: s(value), project });
  return checkRepoRule(ctx, value, rule, name);
}

/** GitHub: the number of an issue, and the owner and name of the configured repository. */
function checkRepoRule(ctx: ArgContext, value: unknown, rule: string, name: string): string {
  if (rule === 'issueNumber') return /^[1-9]\d*$/.test(s(value)) ? '' : ctx.msg('hooks.arg.notIssueNumber', { name, value: s(value) });
  if (rule !== 'repoOwner' && rule !== 'repoName') return ctx.msg('hooks.arg.noRule', { name });
  const [owner = '', repo = ''] = ctx.repository.split('/');
  const want = rule === 'repoOwner' ? owner : repo;
  if (want !== '' && s(value).toLowerCase() === want.toLowerCase()) return '';
  return ctx.msg('hooks.arg.notRepository', { name, value: s(value), repository: ctx.repository });
}

const sameText = (a: unknown, b: string): boolean => typeof a === 'string' && a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');

/** Nothing outside the station's block changed, and inside there is the approved text and its commit. */
function sameBlock(block: ForgeArgContext['block'], value: unknown): boolean {
  if (!block) return false;
  try {
    return sameText(value, withBlock(block.body, block.station, block.text));
  } catch (e) {
    if (e instanceof BrokenBlock) return false;
    throw e;
  }
}

type ForgeCheck = (forge: ForgeArgContext, value: unknown) => boolean;

/** The rules of a forge: each one is true only for the value the item and the write have. The text says what it is not. */
const FORGE_RULES: Record<ForgeArgRule | EngineArgRule, [ForgeCheck, string]> = {
  itemBranch: [(forge, value) => forge.branch !== '' && value === forge.branch, 'hooks.arg.notItemBranch'],
  baseBranch: [(forge, value) => forge.base !== '' && value === forge.base, 'hooks.arg.notBaseBranch'],
  pullNumber: [(forge, value) => forge.pullNumber !== undefined && s(value) === String(forge.pullNumber), 'hooks.arg.notPullRequest'],
  commit: [(forge, value) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s(value)) && value === forge.commit, 'hooks.arg.notCommit'],
  block: [(forge, value) => sameBlock(forge.block, value), 'hooks.arg.notBlock'],
  diffPath: [(forge, value) => forge.finding?.path !== undefined && value === forge.finding.path, 'hooks.arg.notDiffPath'],
  diffLine: [(forge, value) => [forge.finding?.line, forge.finding?.startLine].some((line) => line !== undefined && s(value) === String(line)), 'hooks.arg.notDiffLine'],
  reviewComment: [(forge, value) => (forge.reviewComments ?? []).includes(s(value)), 'hooks.arg.notReviewComment'],
  stationItem: [(forge, value) => Boolean(forge.item) && value === forge.item, 'hooks.arg.notStationItem'],
  activeStation: [(forge, value) => Boolean(forge.station) && value === forge.station, 'hooks.arg.notActiveStation'],
  itemCommit: [(forge, value) => (forge.commits ?? []).some((sha) => sha === value), 'hooks.arg.notItemCommit'],
};

const isForgeRule = (rule: unknown): rule is ForgeArgRule | EngineArgRule => typeof rule === 'string' && Object.hasOwn(FORGE_RULES, rule);

/** One item per finding of the write, in order, each with the rules of the list. */
function checkListArg(ctx: ArgContext, value: unknown, rules: Loose, name: string): string {
  const findings = ctx.forge?.findings ?? [];
  if (!Array.isArray(value) || value.length !== findings.length) return ctx.msg('hooks.arg.notFindings', { name });
  for (const [i, item] of value.entries()) {
    const why = checkArgs({ ...ctx, forge: { ...ctx.forge!, finding: findings[i]! } }, item, rules, `${name}[${i}].`);
    if (why !== '') return why;
  }
  return '';
}

function checkForgeRule(ctx: ArgContext, value: unknown, rule: ForgeArgRule | EngineArgRule, name: string): string {
  const [holds, message] = FORGE_RULES[rule];
  return ctx.forge && holds(ctx.forge, value) ? '' : ctx.msg(message, { name });
}

/** Checks an argument against the adapter's rule; returns the refusal reason, or ''. */
function checkArg(ctx: ArgContext, value: unknown, rule: Loose, name: string): string {
  // Before the empty value, which the other rules let pass: a merge with an empty head would merge anything.
  if (isForgeRule(rule)) return checkForgeRule(ctx, value, rule, name);
  if (isRecord(rule) && has(rule.list)) return checkListArg(ctx, value, rule.list, name);
  return !has(value) || value === '' ? '' : checkPresent(ctx, value, rule, name);
}

function checkPresent(ctx: ArgContext, value: unknown, rule: Loose, name: string): string {
  if (typeof rule === 'string') return checkTextRule(ctx, value, rule, name);
  if (has(rule?.oneOf)) {
    const options = list(rule.oneOf).map(s);
    return options.includes(s(value)) ? '' : ctx.msg('hooks.arg.oneOf', { name, value: s(value), options: options.join(', ') });
  }
  if (has(jsonRule(rule))) return checkJsonArg(ctx, value, rule.json, name);
  return ctx.msg('hooks.arg.noRule', { name });
}

function checkTextRule(ctx: ArgContext, value: unknown, rule: string, name: string): string {
  if (rule === 'free') return '';
  if (isContentRule(rule)) return checkContent(ctx, value, name);
  return checkKeyRule(ctx, value, rule, name);
}

/** An argument that is a JSON object (or JSON inside text), checked field by field. */
function checkJsonArg(ctx: ArgContext, value: unknown, rules: Loose, name: string): string {
  if (typeof value !== 'string') return checkArgs(ctx, value, rules, `${name}.`);
  try {
    return checkArgs(ctx, JSON.parse(value), rules, `${name}.`);
  } catch {
    return ctx.msg('hooks.arg.invalidJson', { name });
  }
}

const isEmpty = (value: unknown): boolean => !has(value) || value === '';

/** The rules that tie a call to the item or fix a value: in a forge, the call cannot leave their argument out. */
function isMandatory(rule: Loose): boolean {
  if (isForgeRule(rule)) return rule !== 'diffLine';
  if (isRecord(rule)) return has(rule.list) || (has(rule.oneOf) && list(rule.oneOf).length === 1);
  return rule === 'repoOwner' || rule === 'repoName';
}

/**
 * The argument a call to a forge left out, or ''. A forge does something else without it: a merge with no
 * expected head takes whatever is in the branch.
 */
function missingArg(forge: ForgeArgContext, obj: Loose, rules: Loose): string {
  const names = Object.keys(rules);
  const missing = names.find((name) => isMandatory(rules[name]) && isEmpty(obj[name]));
  if (missing !== undefined) return missing;
  // A finding of one line has no first line: each line it does have must be in the call.
  const lines = names.filter((name) => rules[name] === 'diffLine');
  const sent = lines.map((name) => s(obj[name]));
  const wanted = [forge.finding?.line, forge.finding?.startLine].filter((line) => line !== undefined);
  return wanted.every((line) => sent.includes(String(line))) ? '' : (lines.find((name) => isEmpty(obj[name])) ?? lines[0] ?? '');
}

function checkMissing(ctx: ArgContext, obj: Loose, rules: Loose, prefix: string): string {
  const name = ctx.forge && isRecord(rules) ? missingArg(ctx.forge, obj, rules) : '';
  return name === '' ? '' : ctx.msg('hooks.arg.missing', { name: `${prefix}${name}` });
}

/** Closed by default: every write argument needs a rule in the adapter. Returns the refusal reason, or ''. */
export function checkArgs(ctx: ArgContext, obj: Loose, rules: Loose, prefix = ''): string {
  if (!has(obj)) return checkMissing(ctx, {}, rules, prefix);
  if (!isRecord(obj)) return ctx.msg('hooks.arg.invalidJson', { name: prefix.replace(/\.$/, '') || 'tool_input' });
  for (const [key, value] of Object.entries(obj)) {
    const name = `${prefix}${key}`;
    const rule = isRecord(rules) ? rules[key] : undefined;
    if (!has(rule)) return ctx.msg('hooks.arg.unexpected', { name });
    const why = checkArg(ctx, value, rule, name);
    if (why !== '') return why;
  }
  return checkMissing(ctx, obj, rules, prefix);
}
