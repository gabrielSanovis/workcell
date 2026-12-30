import type { BatchFinding, Severity } from '../board/code.js';
import { tLote } from '../i18n/lote.js';
import type { ForgeWrite } from '../tracker/declarative/spec.js';
import { type Block, LoteError, lineIndex, parseHtml } from './html.js';

/**
 * Envelope do lote (docs/specs/005-board-local/contracts/lote.md): as escritas da estação entre
 * `<<<LOTE` e `LOTE>>>`, cada uma com os campos de texto. O envelope não é HTML do conteúdo: `write`
 * e `field` só existem aqui.
 */

export const LOTE_OPS = ['update_issue', 'create_issue', 'create_subtask', 'link_issues', 'add_comment', 'transition_issue'] as const;
export type LoteOp = (typeof LOTE_OPS)[number];

export type LoteField = { name: string; kind: 'text'; text: string } | { name: string; kind: 'list'; items: string[] } | { name: string; kind: 'html'; blocks: Block[] };

/** The writes of a batch: the tracker's, and the forge's (spec 009). An operation belongs to one kind only. */
export type BatchOp = LoteOp | ForgeWrite;

/** A finding of a review (spec 009, contracts/review.md): its place, and its `summary` and `comment`. */
export interface LoteFinding extends BatchFinding {
  fields: LoteField[];
}

export interface LoteWrite {
  op: BatchOp;
  /** Atributos do `<write>`: `issue`, `parent`, `from`, `to`, `type`, `state`, `ref`, `commit`. */
  attrs: Record<string, string>;
  fields: LoteField[];
  /** Only in a `submit_review`. */
  findings?: LoteFinding[];
  line: number;
}

export interface Lote {
  writes: LoteWrite[];
}

interface OpRule {
  attrs: { required: string[]; optional: string[] };
  fields: { required: string[]; optional: string[] };
}

/** What each write of a forge takes (spec 009, data-model.md#kind-forge). */
const FORGE_OPS: Record<ForgeWrite, OpRule> = {
  open_pull_request: { attrs: { required: ['issue', 'commit'], optional: [] }, fields: { required: ['summary', 'description'], optional: [] } },
  update_pull_request: { attrs: { required: ['issue', 'commit'], optional: [] }, fields: { required: ['description'], optional: [] } },
  submit_review: { attrs: { required: ['issue', 'commit'], optional: [] }, fields: { required: ['comment'], optional: [] } },
  reply_review_comment: { attrs: { required: ['issue', 'to'], optional: [] }, fields: { required: ['comment'], optional: [] } },
  pull_request_comment: { attrs: { required: ['issue', 'commit'], optional: [] }, fields: { required: ['comment'], optional: [] } },
  merge: { attrs: { required: ['issue', 'commit'], optional: [] }, fields: { required: [], optional: [] } },
};
const FINDING_FIELDS: OpRule['fields'] = { required: ['summary', 'comment'], optional: [] };
/** The engine's git operations: the station calls their tools, and no batch has them. */
const GIT_OPS = ['start_branch', 'commit', 'push_branch'];

export const isForgeOp = (op: string): op is ForgeWrite => Object.hasOwn(FORGE_OPS, op);

/** O que cada escrita aceita. Campo ou atributo fora daqui é recusado (fechado por padrão). */
const OPS: Record<BatchOp, OpRule> = {
  ...FORGE_OPS,
  update_issue: { attrs: { required: ['issue'], optional: [] }, fields: { required: [], optional: ['summary', 'description', 'labels'] } },
  create_issue: { attrs: { required: ['type'], optional: ['ref', 'parent'] }, fields: { required: ['summary'], optional: ['description', 'labels'] } },
  create_subtask: { attrs: { required: ['parent'], optional: ['ref'] }, fields: { required: ['summary'], optional: ['description', 'labels'] } },
  link_issues: { attrs: { required: ['type', 'from', 'to'], optional: [] }, fields: { required: [], optional: ['comment'] } },
  add_comment: { attrs: { required: ['issue'], optional: [] }, fields: { required: ['comment'], optional: [] } },
  transition_issue: { attrs: { required: ['issue', 'state'], optional: [] }, fields: { required: [], optional: ['comment'] } },
};

const FIELD_KIND: Record<string, LoteField['kind']> = { summary: 'text', labels: 'list', description: 'html', comment: 'html' };
/** Atributos que apontam para um item: chave na origem ou `ref` criado antes no mesmo lote. */
const TARGET_ATTRS = ['issue', 'parent', 'from', 'to'];
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
/** Item criado no board a partir de um texto colado (`/factory`): ainda sem chave em destino externo. */
export const LOCAL_KEY = /^local-\d+$/;
const REF = /^[a-z][a-z0-9-]*$/;

let lastIndex: { text: string; firstLine: number; at: (index: number) => number } | undefined;

/** Linha de uma posição; o índice das quebras do último texto consultado fica guardado. */
function lineOf(text: string, index: number, firstLine: number): number {
  if (lastIndex?.text !== text || lastIndex.firstLine !== firstLine) lastIndex = { text, firstLine, at: lineIndex(text, firstLine) };
  return lastIndex.at(index);
}

const ATTR = /([a-z]+)="([^"]*)"/g;

function readAttrs(text: string, line: number, raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const rest = text.replace(ATTR, (_m, name: string, value: string) => {
    if (name in attrs) throw new LoteError(tLote('lote.attrRepeated', { name }), line, raw);
    attrs[name] = value;
    return '';
  });
  if (rest.trim()) throw new LoteError(tLote('lote.attrMalformed', { rest: rest.trim() }), line, raw);
  return attrs;
}

function readField(name: string, body: string, line: number): LoteField {
  const kind = FIELD_KIND[name];
  if (kind === 'html') return { name, kind, blocks: parseHtml(body, line) };
  if (/[<>]/.test(body)) throw new LoteError(tLote('lote.plainField', { name }), line, name);
  const text = body.replace(/\s+/g, ' ').trim();
  if (kind === 'list') return { name, kind, items: text.split(',').map((s) => s.trim()).filter(Boolean) };
  return { name, kind: 'text', text };
}

const FIELD = /<field\s+name="([a-z]+)"\s*>([\s\S]*?)<\/field>/g;

function readFields(body: string, bodyLine: number, op: string, rule: OpRule['fields'], line: number, raw: string): LoteField[] {
  const fields: LoteField[] = [];
  const rest = body.replace(FIELD, (m, name: string, content: string, offset: number) => {
    const fieldLine = lineOf(body, offset, bodyLine);
    if (![...rule.required, ...rule.optional].includes(name)) throw new LoteError(tLote('lote.fieldNotAccepted', { name, op }), fieldLine, m.slice(0, 30));
    if (fields.some((f) => f.name === name)) throw new LoteError(tLote('lote.fieldRepeated', { name, op }), fieldLine, name);
    const contentLine = lineOf(body, offset + m.indexOf('>') + 1, bodyLine);
    fields.push(readField(name, content, contentLine));
    return '';
  });
  if (rest.trim()) throw new LoteError(tLote('lote.onlyFields', { rest: rest.trim().slice(0, 40) }), line, raw);
  for (const name of rule.required) if (!fields.some((f) => f.name === name)) throw new LoteError(tLote('lote.fieldRequired', { op, name }), line, raw);
  return fields;
}

function checkTarget(name: string, value: string | undefined, refs: Set<string>, line: number, raw: string): void {
  if (value === undefined || KEY.test(value) || LOCAL_KEY.test(value)) return;
  if (!REF.test(value)) throw new LoteError(tLote('lote.notRef', { name, value }), line, raw);
  if (!refs.has(value)) throw new LoteError(tLote('lote.refBeforeCreated', { value }), line, raw);
}

function checkNewRef(ref: string | undefined, refs: Set<string>, line: number, raw: string): void {
  if (ref === undefined) return;
  if (!REF.test(ref)) throw new LoteError(tLote('lote.refFormat', { ref }), line, raw);
  if (LOCAL_KEY.test(ref)) throw new LoteError(tLote('lote.refLocal', { ref }), line, raw);
  if (refs.has(ref)) throw new LoteError(tLote('lote.refRepeated', { ref }), line, raw);
}

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const COMMENT_ID = /^[A-Za-z0-9_.:-]{1,100}$/;

/** The attributes only a write of a forge has: neither names an item. */
function checkForgeAttrs(attrs: Record<string, string>, line: number, raw: string): void {
  const { commit, to } = attrs;
  if (commit !== undefined && !COMMIT.test(commit)) throw new LoteError(tLote('lote.commit', { commit }), line, raw);
  if (to !== undefined && !COMMENT_ID.test(to)) throw new LoteError(tLote('lote.commentId', { to }), line, raw);
}

function checkAttrs(op: BatchOp, attrs: Record<string, string>, refs: Set<string>, line: number, raw: string): void {
  const rule = OPS[op].attrs;
  for (const name of Object.keys(attrs)) {
    if (![...rule.required, ...rule.optional].includes(name)) throw new LoteError(tLote('lote.attrNotAccepted', { name, op }), line, raw);
  }
  for (const name of rule.required) if (!attrs[name]) throw new LoteError(tLote('lote.attrRequired', { op, name }), line, raw);
  // The `to` of an answer in a review is a comment, not an item.
  const forge = isForgeOp(op);
  for (const name of TARGET_ATTRS) if (!forge || name !== 'to') checkTarget(name, attrs[name], refs, line, raw);
  if (forge) checkForgeAttrs(attrs, line, raw);
  checkNewRef(attrs.ref, refs, line, raw);
}

/**
 * Texto entre `<<<LOTE` e `LOTE>>>`, ou o texto todo se não houver marcadores. Um segundo lote no
 * mesmo texto (rascunho e "lote corrigido") é recusado: o hook e o board precisam aprovar o mesmo.
 */
export function loteBody(text: string): { body: string; firstLine: number } {
  const start = text.indexOf('<<<LOTE');
  if (start === -1) return { body: text, firstLine: 1 };
  const end = text.indexOf('LOTE>>>', start);
  if (end === -1) throw new LoteError(tLote('lote.missingEnd'), lineOf(text, text.length, 1));
  const second = text.indexOf('<<<LOTE', start + 1);
  if (second !== -1) throw new LoteError(tLote('lote.twoBatches'), lineOf(text, second, 1), '<<<LOTE');
  const bodyStart = start + '<<<LOTE'.length;
  return { body: text.slice(bodyStart, end), firstLine: lineOf(text, bodyStart, 1) };
}

const FINDING_ATTR = /([a-z]+(?:-[a-z]+)*)="([^"]*)"/g;
const FINDING_ATTRS = ['id', 'severity', 'path', 'line', 'start-line', 'side'];
const SEVERITIES: readonly string[] = ['high', 'medium', 'low'] satisfies Severity[];
const FINDING_ID = /^[a-z][a-z0-9-]{0,39}$/;

const isPositive = (value: string): boolean => /^[1-9]\d{0,8}$/.test(value);

/** Relative to the repository, with `/`, and never out of it. */
function isRepositoryPath(path: string): boolean {
  return !/[\\\p{Cc}]|^[A-Za-z]:/u.test(path) && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** What the attributes of a finding have to be; the first one that does not hold is the error. */
const FINDING_CHECKS: ['id' | 'severity' | 'path' | 'line' | 'start-line' | 'side', (a: Record<string, string>) => boolean][] = [
  ['id', (a) => FINDING_ID.test(a.id ?? '')],
  ['severity', (a) => SEVERITIES.includes(a.severity ?? '')],
  ['path', (a) => a.path === undefined || isRepositoryPath(a.path)],
  ['line', (a) => a.line === undefined || (isPositive(a.line) && a.path !== undefined)],
  ['start-line', (a) => a['start-line'] === undefined || (isPositive(a['start-line']) && Number(a['start-line']) <= Number(a.line))],
  ['side', (a) => a.side === undefined || (['new', 'old'].includes(a.side) && a.line !== undefined)],
];

function findingAttrs(text: string, line: number, raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const rest = text.replace(FINDING_ATTR, (whole, name: string, value: string) => {
    if (name in attrs || !FINDING_ATTRS.includes(name)) return whole;
    attrs[name] = value;
    return '';
  });
  if (rest.trim()) throw new LoteError(tLote('lote.findingAttrs', { rest: rest.trim(), names: FINDING_ATTRS.join(', ') }), line, raw);
  const bad = FINDING_CHECKS.find(([, holds]) => !holds(attrs))?.[0];
  if (bad) throw new LoteError(tLote(`lote.finding.${bad}`, { value: attrs[bad] ?? '' }), line, raw);
  return attrs;
}

function readFinding(attrText: string, content: string, line: number, contentLine: number, raw: string): LoteFinding {
  const { id, severity, path, line: at, 'start-line': start, side } = findingAttrs(attrText, line, raw);
  return {
    id: id!,
    severity: severity as Severity,
    ...(path === undefined ? {} : { path }),
    ...(at === undefined ? {} : { line: Number(at) }),
    // One that starts on its own line is no range.
    ...(start === undefined || Number(start) === Number(at) ? {} : { startLine: Number(start) }),
    ...(side === undefined ? {} : { side: side as 'new' | 'old' }),
    fields: readFields(content, contentLine, 'finding', FINDING_FIELDS, line, raw),
  };
}

/** A field of the review comes first, so that a `<finding>` inside one is the error the HTML gives. */
const FIELD_OR_FINDING = /<field\s+name="[a-z]+"\s*>[\s\S]*?<\/field>|<finding\b([^>]*)>([\s\S]*?)<\/finding>/g;

/** The findings of a review, and its body without them: blank, so that the lines of the rest stay. */
function takeFindings(body: string, bodyLine: number): { findings: LoteFinding[]; rest: string } {
  const findings: LoteFinding[] = [];
  const rest = body.replace(FIELD_OR_FINDING, (whole, attrs: string | undefined, content: string, offset: number) => {
    if (attrs === undefined) return whole;
    const line = lineOf(body, offset, bodyLine);
    const open = whole.indexOf('>') + 1;
    const raw = whole.slice(0, open);
    const finding = readFinding(attrs, content, line, lineOf(body, offset + open, bodyLine), raw);
    if (findings.some((f) => f.id === finding.id)) throw new LoteError(tLote('lote.findingRepeated', { id: finding.id }), line, raw);
    findings.push(finding);
    return whole.replace(/[^\n]/g, ' ');
  });
  return { findings, rest };
}

function readBody(op: BatchOp, body: string, bodyLine: number, line: number, raw: string): Pick<LoteWrite, 'fields' | 'findings'> {
  if (op !== 'submit_review') return { fields: readFields(body, bodyLine, op, OPS[op].fields, line, raw) };
  const { findings, rest } = takeFindings(body, bodyLine);
  return { fields: readFields(rest, bodyLine, op, OPS[op].fields, line, raw), findings };
}

export interface LoteOptions {
  /** The plant has a forge: without one, its writes are refused as any unknown one. */
  forge?: boolean;
}

function opOf(name: string | undefined, forge: boolean, line: number, raw: string): BatchOp {
  const op = name ?? '';
  const known: string[] = forge ? [...LOTE_OPS, ...Object.keys(FORGE_OPS)] : [...LOTE_OPS];
  if (known.includes(op)) return op as BatchOp;
  const key = forge && GIT_OPS.includes(op) ? 'lote.gitOp' : 'lote.unknownOp';
  throw new LoteError(tLote(key, { op, ops: known.join(', ') }), line, raw);
}

/** A batch delivers, reviews or merges one commit: two of them would be two batches. */
function checkOneCommit(writes: LoteWrite[]): void {
  const [first, ...others] = writes.filter((w) => w.attrs.commit !== undefined);
  const other = others.find((w) => w.attrs.commit !== first!.attrs.commit);
  if (other) throw new LoteError(tLote('lote.twoCommits', { one: first!.attrs.commit!, other: other.attrs.commit! }), other.line);
}

const WRITE = /<write\b([^>]*?)(?:\/>|>([\s\S]*?)<\/write>)/g;

/** Lê o lote e devolve as escritas, em ordem, ou lança `LoteError` com a linha. */
export function parseLote(text: string, { forge = false }: LoteOptions = {}): Lote {
  const { body, firstLine } = loteBody(text);
  const writes: LoteWrite[] = [];
  const refs = new Set<string>();
  let last = 0;
  for (const m of body.matchAll(WRITE)) {
    const between = body.slice(last, m.index);
    const line = lineOf(body, m.index, firstLine);
    if (between.trim()) throw new LoteError(tLote('lote.textOutside', { rest: between.trim().slice(0, 40) }), lineOf(body, last, firstLine), between.trim().slice(0, 40));
    const raw = m[0].slice(0, m[0].indexOf('>') + 1);
    const attrs = readAttrs(m[1] ?? '', line, raw);
    const op = opOf(attrs.op, forge, line, raw);
    delete attrs.op;
    checkAttrs(op, attrs, refs, line, raw);
    const bodyOffset = m.index + m[0].indexOf('>') + 1;
    const content = readBody(op, m[2] ?? '', lineOf(body, bodyOffset, firstLine), line, raw);
    if (attrs.ref) refs.add(attrs.ref);
    writes.push({ op, attrs, ...content, line });
    last = m.index + m[0].length;
  }
  if (body.slice(last).trim()) throw new LoteError(tLote('lote.textOutside', { rest: body.slice(last).trim().slice(0, 40) }), lineOf(body, last, firstLine));
  if (!writes.length) throw new LoteError(tLote('lote.noWrites'), firstLine);
  checkOneCommit(writes);
  return { writes };
}
