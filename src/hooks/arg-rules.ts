import { has, isRecord, list, type Loose, normalized, s } from './common.js';

/**
 * The check of a write's arguments against the rules of the target's adapter (FR-013, spec 008): what
 * the PreToolUse hook does on each call, and what the conformance suite runs an adapter's own call
 * templates through (src/tracker/conformance.ts).
 */

/** What the rules compare a call with. */
export interface ArgContext {
  project: string;
  /** The `owner/name` repository of a target that has one. */
  repository: string;
  /** The approved text, already converted for the target of the write. */
  approved: string;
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

/** Checks an argument against the adapter's rule; returns the refusal reason, or ''. */
function checkArg(ctx: ArgContext, value: unknown, rule: Loose, name: string): string {
  if (!has(value) || value === '') return '';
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

/** Closed by default: every write argument needs a rule in the adapter. Returns the refusal reason, or ''. */
export function checkArgs(ctx: ArgContext, obj: Loose, rules: Loose, prefix = ''): string {
  if (!has(obj)) return '';
  if (!isRecord(obj)) return ctx.msg('hooks.arg.invalidJson', { name: prefix.replace(/\.$/, '') || 'tool_input' });
  for (const [key, value] of Object.entries(obj)) {
    const name = `${prefix}${key}`;
    const rule = isRecord(rules) ? rules[key] : undefined;
    if (!has(rule)) return ctx.msg('hooks.arg.unexpected', { name });
    const why = checkArg(ctx, value, rule, name);
    if (why !== '') return why;
  }
  return '';
}
