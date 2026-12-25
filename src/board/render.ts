import { tBoard } from '../i18n/board.js';
import { isForgeOp, parseLote, type Lote, type LoteField, type LoteWrite } from '../lote/envelope.js';
import { type Block, LoteError } from '../lote/html.js';
import { normalizeText, textHash } from '../lote/normalize.js';
import { toHtml } from '../lote/serialize.js';
import type { ForgeAdapter } from '../tracker/declarative/forge-adapter.js';
import { type Adapters, type FieldValue, getFormat, type Rendered, renderField } from '../tracker/registry.js';
import type { ManifestTarget } from './manifest.js';
import { findingsHtml, reviewOf } from './review-text.js';

/**
 * O lote convertido para cada destino externo, por código (FR-016). É o que o hook guarda na
 * aprovação do inspetor (`board.mjs render`) e o que `record_batch` grava e devolve.
 */

export type FieldText = string | string[];

export interface RenderedWrite {
  /** Cada campo já no formato do destino. */
  fields: Record<string, FieldText>;
  /** sha256 do texto normalizado de cada campo de texto (o que o aval do board guarda). */
  hashes: Record<string, string>;
  /** O motivo, quando algum campo usa marcação que o destino não cobre: a escrita fica pendente. */
  notCovered?: string;
}

export interface LoteRender {
  lote: Lote;
  /** Os campos como aprovados, no formato único (HTML canônico, texto ou lista). */
  html: Record<string, FieldText>[];
  /** Destino → uma entrada por escrita, na ordem do lote. */
  targets: Record<string, RenderedWrite[]>;
}

function canonical(field: LoteField): FieldText {
  if (field.kind === 'text') return field.text;
  if (field.kind === 'list') return field.items;
  return toHtml(field.blocks);
}

/** What turns the fields of a target's writes into its text: the format of a tracker, or the adapter of a forge. */
interface TextFormat {
  displayName: string;
  renderHtml(blocks: Block[], where?: { op: string; field: string }): Rendered;
}

function renderFields({ displayName, renderHtml }: TextFormat, op: string, fields: LoteField[]): RenderedWrite {
  const out: RenderedWrite = { fields: {}, hashes: {} };
  const missing: string[] = [];
  for (const field of fields) {
    const value: FieldValue = renderField({ renderHtml }, field, op);
    if ('notCovered' in value) missing.push(`${field.name}: ${value.notCovered}`);
    else if ('items' in value) out.fields[field.name] = value.items;
    else {
      out.fields[field.name] = value.text;
      out.hashes[field.name] = textHash(value.text);
    }
  }
  if (missing.length) out.notCovered = tBoard('board.render.notCovered', { target: displayName, missing: missing.join('; ') });
  return out;
}

/** The fields of a write, and each finding of a review as one more: the place of a finding in the diff comes later. */
function textsOf(write: LoteWrite): LoteField[] {
  const findings = write.findings?.length ? reviewOf(write, false, () => true).findings : [];
  const html = findingsHtml(findings);
  return [...write.fields, ...Object.keys(html).map((name, i): LoteField => ({ name, kind: 'html', blocks: findings[i]!.text }))];
}

/** A target of another kind does not get the write: there is nothing to convert. */
const NOTHING: RenderedWrite = { fields: {}, hashes: {} };

function renderTarget({ type, kind }: RenderManifest['targets'][string], writes: LoteWrite[], { adapters, forges }: RenderManifest): RenderedWrite[] {
  const isForge = kind === 'forge';
  const format: TextFormat | undefined = isForge ? forges?.[type] : getFormat(type, adapters);
  if (!format) throw new Error(tBoard('board.render.unknownType', { type }));
  return writes.map((w) => (isForgeOp(w.op) === isForge ? renderFields(format, w.op, textsOf(w)) : NOTHING));
}

/** What the conversion needs of the manifest: the type of each target, and the preset's adapters. */
export interface RenderManifest {
  targets: Record<string, Pick<ManifestTarget, 'type'> & { kind?: 'tracker' | 'forge' }>;
  adapters?: Adapters;
  forges?: Readonly<Record<string, ForgeAdapter>>;
}

/** Converte o lote para todos os destinos do manifest. Lote recusado pelo parser lança `LoteError`. */
export function renderLote(text: string, manifest: RenderManifest): LoteRender {
  const lote = parseLote(text, { forge: Object.values(manifest.targets).some((t) => t.kind === 'forge') });
  const targets = Object.fromEntries(Object.entries(manifest.targets).map(([name, t]) => [name, renderTarget(t, lote.writes, manifest)]));
  const html = lote.writes.map((w) => Object.fromEntries(w.fields.map((f) => [f.name, canonical(f)])));
  return { lote, html, targets };
}

/**
 * Por destino, o texto normalizado de todos os campos que ele cobre, um por linha: o hook confere
 * cada argumento de conteúdo com `Contains` nesse texto, sem iniciar o Node (R5).
 */
export function renderedText(render: LoteRender): Record<string, string> {
  return Object.fromEntries(
    Object.entries(render.targets).map(([name, writes]) => [
      name,
      writes
        .filter((w) => !w.notCovered)
        .flatMap((w) => Object.values(w.fields).flatMap((v) => (Array.isArray(v) ? v : [v])))
        .map(normalizeText)
        .join('\n'),
    ]),
  );
}

/** Saída do `board.mjs render` para o hook (contracts/hooks.md). */
export type RenderOutput = { ok: true; rendered: Record<string, string>; notCovered: Record<string, string[]> } | { ok: false; error: string };

export function renderForHook(text: string, manifest: RenderManifest): RenderOutput {
  try {
    const render = renderLote(text, manifest);
    const notCovered = Object.fromEntries(Object.entries(render.targets).map(([name, writes]) => [name, writes.flatMap((w, i) => (w.notCovered ? [tBoard('board.render.writeNotCovered', { n: i + 1, reason: w.notCovered })] : []))]));
    return { ok: true, rendered: renderedText(render), notCovered };
  } catch (e) {
    if (!(e instanceof LoteError)) throw e;
    return { ok: false, error: `markup-rejected: ${e.markup ? tBoard('board.render.refusedAtMarkup', { message: e.message, line: e.line, markup: e.markup }) : tBoard('board.render.refusedAt', { message: e.message, line: e.line })}` };
  }
}
