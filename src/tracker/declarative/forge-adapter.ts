import type { FindingPlace } from '../../hooks/arg-rules.js';
import { generatedMd } from '../../generate/types.js';
import { tGenerated } from '../../i18n/generated.js';
import type { Locale } from '../../i18n/locale.js';
import { blockText, LIKE_A_MARKER, withBlock } from '../../lote/blocks.js';
import type { Block } from '../../lote/html.js';
import { type BuiltCall, type CallFields, mcpToolName, UnsupportedWrite, type WriteTool } from '../adapter.js';
import type { Rendered } from '../format.js';
import { matches, mcpUrlHeaders, mcpUrlProblem, messageText, writeTool } from './adapter.js';
import { CONVERTERS } from './converters.js';
import { callsOf, type ForgeSpec, freedForgeReads, isStepped, REVIEW_STEPS, type ReviewStep, type SingleCall } from './forge-spec.js';
import { type AdapterSpec, FORGE_WRITES, type ForgeWrite, type OperationSpec } from './spec.js';
import { type Expression, fillTemplate, fillText, sub } from './template.js';

/**
 * A forge made from data (spec 009, contracts/forge-adapter.md): what the engine asks of the place where
 * the branches, the pull requests and the reviews of the project are. The git side is the engine's own.
 */

/** A finding of a review, with its text already converted; without `path`, it is only in the summary. */
export interface ForgeFinding extends FindingPlace {
  side?: 'new' | 'old';
  text: string;
}

/** What building a call needs to know of the target, the station and the item. */
export interface ForgeCallContext {
  repository: string;
  base: string;
  /** The item's branch. */
  branch: string;
  station: string;
  /** The product the station delivers lives in `pullRequest: draft`. */
  draft: boolean;
  /** The item's pull request, as the board last read it. */
  pullRequest?: { number: number; body: string };
}

export interface ForgeCallInput {
  attrs: Record<string, string>;
  fields: CallFields;
  ctx: ForgeCallContext;
  /** The summary of a review as it is published: heading, text and list of findings. */
  review?: string;
  findings?: ForgeFinding[];
}

/** The write needs the item's pull request, which the board does not have yet: it waits. */
export class NoPullRequest extends Error {}

export interface ForgeDocContext {
  repository: string;
  base: string;
  branch: string;
  mcpServer: string;
  gitServer: string;
  locale: Locale;
}

export interface ReviewCall extends BuiltCall {
  step: ReviewStep;
  /** The position of the finding this call publishes. */
  finding?: number;
}

export interface ForgeAdapter {
  kind: 'forge';
  type: string;
  displayName: string;
  place: 'pullRequest';
  spec: ForgeSpec;
  textFormat: string;
  formatStamp(stamp: string): string;
  /** The converted text; one with a mark of a block is not covered, whatever the markup it was in. */
  renderHtml(blocks: Block[]): Rendered;
  /** The operations it maps. */
  writes: readonly ForgeWrite[];
  /** The tools of an operation: one, or one per step of a review. */
  writeTools(write: ForgeWrite): Partial<Record<ReviewStep | 'call', WriteTool>>;
  buildCall(write: Exclude<ForgeWrite, 'submit_review'>, input: ForgeCallInput): BuiltCall;
  /** The calls that publish a review, in order. */
  buildReview(input: ForgeCallInput): ReviewCall[];
  readTools: readonly string[];
  readToolPattern: string;
  /** `owner/name` of a git remote's address; `undefined` when it is not of this forge. */
  repositoryOf(address: string): string | undefined;
  /** The files the forge runs or obeys, the ones of `ci` among them. */
  pipelines: readonly string[];
  ci: readonly string[];
  createdKey(responseText: string, repository: string): string | undefined;
  forgeDoc(ctx: ForgeDocContext): string;
  keyScheme?: string;
  keyHeader?: string;
  otherServerPattern?: string;
  requiredKeys: readonly string[];
  mcpUrlProblem(url: URL): string | undefined;
  mcpUrlHeaders(url: URL): Record<string, string>;
}

function pullRequest({ ctx }: ForgeCallInput): NonNullable<ForgeCallContext['pullRequest']> {
  if (!ctx.pullRequest) throw new NoPullRequest();
  return ctx.pullRequest;
}

/** A comment's number goes as a number, which is what a tool with numbers takes; any other id, as it is. */
function commentId(to: string | undefined): string | number | undefined {
  return to !== undefined && /^[1-9]\d*$/.test(to) && Number.isSafeInteger(Number(to)) ? Number(to) : to;
}

/** The value of an expression that is about the place of a finding. */
function placeValue(spec: ForgeSpec, name: string, finding: ForgeFinding | undefined): unknown {
  const side = finding?.path === undefined ? undefined : spec.sides[finding.side ?? 'new'];
  const values: Record<string, unknown> = {
    path: finding?.path,
    line: finding?.line,
    startLine: finding?.startLine,
    side,
    // Only with a range: the first line is on the same side as the last one.
    startSide: finding?.startLine === undefined ? undefined : side,
    finding: finding?.text,
  };
  return values[name];
}

/** The expressions with no argument whose value is of the target, the item or the write. */
const PLAIN: Record<string, (input: ForgeCallInput) => unknown> = {
  repository: ({ ctx }) => ctx.repository,
  'repository.owner': ({ ctx }) => ctx.repository.split('/')[0],
  'repository.name': ({ ctx }) => ctx.repository.split('/')[1],
  branch: ({ ctx }) => ctx.branch,
  base: ({ ctx }) => ctx.base,
  draft: ({ ctx }) => ctx.draft,
  pullRequest: (input) => pullRequest(input).number,
  commit: ({ attrs }) => attrs.commit,
  to: ({ attrs }) => commentId(attrs.to),
  review: ({ review }) => review,
};

/** The ones with an argument: a batch field, an attribute, or the body with the station's block changed. */
const WITH_ARG: Record<string, (arg: string, input: ForgeCallInput) => unknown> = {
  attr: (arg, { attrs }) => attrs[arg],
  field: (arg, { fields }) => fields[arg as keyof CallFields],
  block: (arg, { attrs, fields, ctx }) => withBlock(ctx.pullRequest?.body ?? '', ctx.station, blockText(String(fields[arg as keyof CallFields] ?? ''), attrs.commit ?? '')),
};

function valueOf(spec: ForgeSpec, e: Expression, input: ForgeCallInput, finding: ForgeFinding | undefined): unknown {
  if (Object.hasOwn(PLAIN, e.name)) return PLAIN[e.name]!(input);
  if (Object.hasOwn(WITH_ARG, e.name)) return WITH_ARG[e.name]!(e.arg!, input);
  if (e.name !== 'findings') return placeValue(spec, e.name, finding);
  const { finding: template = {} } = spec.review as SingleCall;
  return (input.findings ?? []).filter((f) => f.path !== undefined).map((f) => fillTemplate(template, (inner) => valueOf(spec, inner, input, f)));
}

function callOf(spec: ForgeSpec, op: OperationSpec, input: ForgeCallInput, finding?: ForgeFinding): BuiltCall {
  const text = (key: string): string => fillText(messageText(spec.messages[key]!), (e) => valueOf(spec, e, input, finding));
  const refusal = op.refuse.find((r) => matches(r.when, input.attrs, input.fields));
  if (refusal) throw new UnsupportedWrite(text(refusal.message));
  return { tool: op.tool, args: fillTemplate(op.call, (e) => valueOf(spec, e, input, finding)), ...(op.note === undefined ? {} : { note: text(op.note) }) };
}

function buildReview(spec: ForgeSpec, input: ForgeCallInput): ReviewCall[] {
  const { review } = spec;
  if (!isStepped(review)) return [{ step: 'submit', ...callOf(spec, review, input) }];
  const comments = (input.findings ?? []).flatMap((f, i): ReviewCall[] => (f.path === undefined ? [] : [{ step: 'comment', finding: i, ...callOf(spec, review.steps.comment, input, f) }]));
  return [{ step: 'open', ...callOf(spec, review.steps.open, input) }, ...comments, { step: 'submit', ...callOf(spec, review.steps.submit, input) }];
}

function operationOf(spec: ForgeSpec, write: Exclude<ForgeWrite, 'submit_review'>): OperationSpec {
  const op = spec.operations[write];
  if (!op) throw new UnsupportedWrite(tGenerated('generated.adapter.unmapped', { operations: write }));
  return op;
}

function writeToolsOf(spec: ForgeSpec, write: ForgeWrite): Partial<Record<ReviewStep | 'call', WriteTool>> {
  if (write !== 'submit_review') return { call: writeTool(operationOf(spec, write), 'forge', write) };
  const { review } = spec;
  if (!isStepped(review)) return { call: writeTool(review, 'forge', write) };
  return Object.fromEntries(REVIEW_STEPS.map((step) => [step, writeTool(review.steps[step], 'forge', write)]));
}

function renderHtml(spec: ForgeSpec, blocks: Block[]): Rendered {
  const rendered = CONVERTERS[spec.text.converter]!(blocks);
  // A code span keeps its text as it is, so escaping in the converter would not be enough.
  return 'text' in rendered && LIKE_A_MARKER.test(rendered.text) ? { notCovered: tGenerated('generated.adapter.bodyMarker') } : rendered;
}

/** The whole address must match: a pattern found in the middle of another address says nothing. */
function repositoryOf(spec: ForgeSpec, address: string): string | undefined {
  for (const source of spec.remotes) {
    const found = new RegExp(`^(?:${source})$`).exec(address)?.[1];
    if (found) return found;
  }
  return undefined;
}

function createdKey({ createdKey: key }: Pick<AdapterSpec, 'createdKey'>, text: string, repository: string): string | undefined {
  for (const source of key.patterns) {
    const m = new RegExp(source).exec(text);
    if (m) return sub(sub(key.format ?? '{1}', '{repository}', repository), '{1}', m[1]!);
  }
  return undefined;
}

function forgeDoc(spec: ForgeSpec, ctx: ForgeDocContext): string {
  const params: Record<string, string> = { ...ctx, generatedMd: generatedMd(ctx.locale) };
  return fillText(spec.doc[ctx.locale] ?? spec.doc.en!, (e) => (e.name === 'tool' ? `\`${mcpToolName(ctx.mcpServer, e.arg ?? '')}\`` : params[e.name]));
}

export function forgeAdapter(spec: ForgeSpec): ForgeAdapter {
  const { server } = spec;
  return {
    kind: 'forge',
    type: spec.type,
    displayName: spec.displayName,
    place: spec.place,
    spec,
    textFormat: spec.text.format,
    formatStamp: (stamp) => sub(spec.text.stamp, '{stamp}', stamp),
    renderHtml: (blocks) => renderHtml(spec, blocks),
    writes: FORGE_WRITES.filter((w) => w === 'submit_review' || w in spec.operations),
    writeTools: (write) => writeToolsOf(spec, write),
    buildCall: (write, input) => callOf(spec, operationOf(spec, write), input),
    buildReview: (input) => buildReview(spec, input),
    readTools: freedForgeReads(spec.reads),
    readToolPattern: spec.reads.pattern,
    repositoryOf: (address) => repositoryOf(spec, address),
    pipelines: [...new Set([...spec.pipelines, ...spec.ci])],
    ci: spec.ci,
    createdKey: (text, repository) => createdKey(spec, text, repository),
    forgeDoc: (ctx) => forgeDoc(spec, ctx),
    ...(server.keyScheme ? { keyScheme: server.keyScheme } : {}),
    ...(server.keyHeader ? { keyHeader: server.keyHeader } : {}),
    ...(server.otherServers ? { otherServerPattern: server.otherServers } : {}),
    requiredKeys: server.requiredKeys ?? [],
    mcpUrlProblem: (url) => mcpUrlProblem(spec, url),
    mcpUrlHeaders: (url) => mcpUrlHeaders(server.urlQueryHeaders ?? {}, url),
  };
}

/** The arguments of a review's calls that the adapter fixes, for the person who reviews a preset's one. */
export function fixedReviewArguments(spec: ForgeSpec): string[] {
  return Object.entries(callsOf(spec))
    .filter(([name]) => name.startsWith('submit_review'))
    .flatMap(([, op]) => Object.entries(op.call).filter(([, value]) => typeof value !== 'string' || !value.includes('{')).map(([arg, value]) => `${op.tool}.${arg}=${String(value)}`));
}
