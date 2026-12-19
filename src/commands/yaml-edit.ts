import { isMap, isScalar, type parseDocument, type Pair, type YAMLMap } from 'yaml';
import { t } from '../i18n/index.js';

/**
 * Text edits on a YAML document, at the positions the `yaml` library reports: what is not edited
 * (comments, key order, the rest of the file) stays as it was. Shared by the steps of `workcell migrate`.
 */

export class MigrateError extends Error {}

export interface Range {
  start: number;
  end: number;
  /** Where the node ends with the comments that follow it on the next lines (the library's third offset). */
  nodeEnd: number;
}

export interface Edit {
  at: number;
  apply: (text: string) => string;
}

export type YamlDoc = ReturnType<typeof parseDocument>;

export function rangeOf(node: unknown): Range {
  const r = (node as { range?: [number, number, number] }).range;
  if (!r) throw new MigrateError(t('migrate.nodeRange'));
  return { start: r[0], end: r[1], nodeEnd: r[2] };
}

export const lineStart = (text: string, index: number): number => text.lastIndexOf('\n', index - 1) + 1;
export const lineEnd = (text: string, index: number): number => {
  const end = text.indexOf('\n', index);
  return end === -1 ? text.length : end + 1;
};

/** Num clone do Windows com core.autocrlf o arquivo vem em CRLF: as linhas novas seguem o arquivo. */
export const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

export function rootPair(doc: YamlDoc, key: string): Pair | undefined {
  if (!isMap(doc.contents)) return undefined;
  return (doc.contents as YAMLMap).items.find((p) => isScalar(p.key) && p.key.value === key);
}

export function keyOf(pair: Pair): string {
  return isScalar(pair.key) ? String(pair.key.value) : '';
}

export function replaceRange(text: string, range: Pick<Range, 'start' | 'end'>, value: string): string {
  return text.slice(0, range.start) + value + text.slice(range.end);
}

/** Primeiro o que vem depois no arquivo, para as posições do que vem antes continuarem valendo. */
export function applyEdits(text: string, edits: Edit[]): string {
  return [...edits].sort((a, b) => b.at - a.at).reduce((acc, e) => e.apply(acc), text);
}

/** Where a pair ends: the end of its last line, with the comments the library counts as its own. */
export function pairEnd(text: string, pair: Pair): number {
  const end = pair.value ? rangeOf(pair.value).nodeEnd : rangeOf(pair.key).nodeEnd;
  return text[end - 1] === '\n' ? end : lineEnd(text, end);
}
