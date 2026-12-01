import { type Block, LoteError, lineIndex, parseHtml } from './html.js';

/**
 * Envelope do lote (docs/specs/005-board-local/contracts/lote.md): as escritas da estação entre
 * `<<<LOTE` e `LOTE>>>`, cada uma com os campos de texto. O envelope não é HTML do conteúdo: `write`
 * e `field` só existem aqui.
 */

export const LOTE_OPS = ['update_issue', 'create_issue', 'create_subtask', 'link_issues', 'add_comment', 'transition_issue'] as const;
export type LoteOp = (typeof LOTE_OPS)[number];

export type LoteField = { name: string; kind: 'text'; text: string } | { name: string; kind: 'list'; items: string[] } | { name: string; kind: 'html'; blocks: Block[] };

export interface LoteWrite {
  op: LoteOp;
  /** Atributos do `<write>`: `issue`, `parent`, `from`, `to`, `type`, `state`, `ref`. */
  attrs: Record<string, string>;
  fields: LoteField[];
  line: number;
}

export interface Lote {
  writes: LoteWrite[];
}

interface OpRule {
  attrs: { required: string[]; optional: string[] };
  fields: { required: string[]; optional: string[] };
}

/** O que cada escrita aceita. Campo ou atributo fora daqui é recusado (fechado por padrão). */
const OPS: Record<LoteOp, OpRule> = {
  update_issue: { attrs: { required: ['issue'], optional: [] }, fields: { required: [], optional: ['summary', 'description', 'labels'] } },
  create_issue: { attrs: { required: ['type'], optional: ['ref'] }, fields: { required: ['summary'], optional: ['description', 'labels'] } },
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
    if (name in attrs) throw new LoteError(`atributo repetido em <write>: ${name}`, line, raw);
    attrs[name] = value;
    return '';
  });
  if (rest.trim()) throw new LoteError(`atributo malformado em <write>: ${rest.trim()}; use nome="valor"`, line, raw);
  return attrs;
}

function readField(name: string, body: string, line: number): LoteField {
  const kind = FIELD_KIND[name];
  if (kind === 'html') return { name, kind, blocks: parseHtml(body, line) };
  if (/[<>]/.test(body)) throw new LoteError(`o campo ${name} é texto puro, sem marcação`, line, name);
  const text = body.replace(/\s+/g, ' ').trim();
  if (kind === 'list') return { name, kind, items: text.split(',').map((s) => s.trim()).filter(Boolean) };
  return { name, kind: 'text', text };
}

const FIELD = /<field\s+name="([a-z]+)"\s*>([\s\S]*?)<\/field>/g;

function readFields(body: string, bodyLine: number, op: LoteOp, line: number, raw: string): LoteField[] {
  const rule = OPS[op].fields;
  const fields: LoteField[] = [];
  const rest = body.replace(FIELD, (m, name: string, content: string, offset: number) => {
    const fieldLine = lineOf(body, offset, bodyLine);
    if (![...rule.required, ...rule.optional].includes(name)) throw new LoteError(`campo ${name} não é aceito em ${op}`, fieldLine, m.slice(0, 30));
    if (fields.some((f) => f.name === name)) throw new LoteError(`campo ${name} repetido em ${op}`, fieldLine, name);
    const contentLine = lineOf(body, offset + m.indexOf('>') + 1, bodyLine);
    fields.push(readField(name, content, contentLine));
    return '';
  });
  if (rest.trim()) throw new LoteError(`dentro de <write> só cabem <field name="...">; sobrou "${rest.trim().slice(0, 40)}"`, line, raw);
  for (const name of rule.required) if (!fields.some((f) => f.name === name)) throw new LoteError(`${op} precisa do campo ${name}`, line, raw);
  return fields;
}

function checkTarget(name: string, value: string | undefined, refs: Set<string>, line: number, raw: string): void {
  if (value === undefined || KEY.test(value) || LOCAL_KEY.test(value)) return;
  if (!REF.test(value)) throw new LoteError(`${name}="${value}" não é chave de issue nem ref`, line, raw);
  if (!refs.has(value)) throw new LoteError(`a ref ${value} é usada antes de ser criada no lote`, line, raw);
}

function checkNewRef(ref: string | undefined, refs: Set<string>, line: number, raw: string): void {
  if (ref === undefined) return;
  if (!REF.test(ref)) throw new LoteError(`ref="${ref}" precisa ser minúsculas, números e hífen`, line, raw);
  if (LOCAL_KEY.test(ref)) throw new LoteError(`ref="${ref}" tem a forma de uma chave do board (local-<n>); escolha outro nome`, line, raw);
  if (refs.has(ref)) throw new LoteError(`a ref ${ref} já foi criada no lote`, line, raw);
}

function checkAttrs(op: LoteOp, attrs: Record<string, string>, refs: Set<string>, line: number, raw: string): void {
  const rule = OPS[op].attrs;
  for (const name of Object.keys(attrs)) {
    if (![...rule.required, ...rule.optional].includes(name)) throw new LoteError(`atributo ${name} não é aceito em ${op}`, line, raw);
  }
  for (const name of rule.required) if (!attrs[name]) throw new LoteError(`${op} precisa do atributo ${name}`, line, raw);
  for (const name of TARGET_ATTRS) checkTarget(name, attrs[name], refs, line, raw);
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
  if (end === -1) throw new LoteError('falta a linha LOTE>>> que fecha o lote', lineOf(text, text.length, 1));
  const second = text.indexOf('<<<LOTE', start + 1);
  if (second !== -1) throw new LoteError('o texto tem mais de um <<<LOTE; mande um lote só, com todas as escritas', lineOf(text, second, 1), '<<<LOTE');
  const bodyStart = start + '<<<LOTE'.length;
  return { body: text.slice(bodyStart, end), firstLine: lineOf(text, bodyStart, 1) };
}

const WRITE = /<write\b([^>]*?)(?:\/>|>([\s\S]*?)<\/write>)/g;

/** Lê o lote e devolve as escritas, em ordem, ou lança `LoteError` com a linha. */
export function parseLote(text: string): Lote {
  const { body, firstLine } = loteBody(text);
  const writes: LoteWrite[] = [];
  const refs = new Set<string>();
  let last = 0;
  for (const m of body.matchAll(WRITE)) {
    const between = body.slice(last, m.index);
    const line = lineOf(body, m.index, firstLine);
    if (between.trim()) throw new LoteError(`fora de <write> não cabe texto; sobrou "${between.trim().slice(0, 40)}"`, lineOf(body, last, firstLine), between.trim().slice(0, 40));
    const raw = m[0].slice(0, m[0].indexOf('>') + 1);
    const attrs = readAttrs(m[1] ?? '', line, raw);
    const op = attrs.op as LoteOp;
    if (!LOTE_OPS.includes(op)) throw new LoteError(`op="${attrs.op ?? ''}" não existe; as escritas são ${LOTE_OPS.join(', ')}`, line, raw);
    delete attrs.op;
    checkAttrs(op, attrs, refs, line, raw);
    const bodyOffset = m.index + m[0].indexOf('>') + 1;
    const fields = readFields(m[2] ?? '', lineOf(body, bodyOffset, firstLine), op, line, raw);
    if (attrs.ref) refs.add(attrs.ref);
    writes.push({ op, attrs, fields, line });
    last = m.index + m[0].length;
  }
  if (body.slice(last).trim()) throw new LoteError(`fora de <write> não cabe texto; sobrou "${body.slice(last).trim().slice(0, 40)}"`, lineOf(body, last, firstLine));
  if (!writes.length) throw new LoteError('o lote não tem nenhuma escrita <write>', firstLine);
  return { writes };
}
