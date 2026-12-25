import type { LoteField } from '../lote/envelope.js';
import type { Block } from '../lote/html.js';

/** Conversão de um campo HTML para o destino: o texto, ou o motivo de não cobrir aquela marcação. */
export type Rendered = { text: string } | { notCovered: string };

/**
 * O padrão de texto de um destino (spec 005, Princípio IV): como o lote em HTML vira o formato dele,
 * como é uma chave de item e como o carimbo entra. Todo destino tem um, inclusive o board local.
 */
export interface TargetFormat {
  type: string;
  displayName: string;
  /**
   * Converte os blocos de um campo HTML, sempre com o mesmo resultado para a mesma árvore (FR-016).
   * `where` diz a escrita e o campo: um destino pode converter um campo de um jeito diferente.
   */
  renderHtml(blocks: Block[], where?: { op: string; field: string }): Rendered;
  /** Expressão regular de uma chave de item no destino (FR-033). */
  keyPattern: string;
  formatStamp(stamp: string): string;
  /**
   * How a factory product lives in this target, the word of `products.<p>.lives.<target>` in
   * `schemaVersion` 4 (spec 007 R4): a status, a label, a board column.
   */
  place: string;
}

/** Valor de um campo do lote no destino: texto, lista (rótulos) ou o motivo de não cobrir. */
export type FieldValue = { text: string } | { items: string[] } | { notCovered: string };

export function renderField(format: Pick<TargetFormat, 'renderHtml'>, field: LoteField, op?: string): FieldValue {
  if (field.kind === 'text') return { text: field.text };
  if (field.kind === 'list') return { items: field.items };
  return format.renderHtml(field.blocks, op === undefined ? undefined : { op, field: field.name });
}
