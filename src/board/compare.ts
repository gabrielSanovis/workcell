import { splitBlock } from '../lote/blocks.js';
import { normalizeText } from '../lote/normalize.js';
import { isRecord } from '../tracker/read.js';

/**
 * The call made is the one of the write: each argument, by its name, equal to the stored one after the
 * spaces are normalized and the stamp the hook added is taken out.
 */

/** Argumento que chega como texto JSON (`fields`, `additional_fields`) é comparado aberto. */
function openJson(value: unknown): unknown {
  if (typeof value !== 'string' || !/^\s*[[{]/.test(value)) return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

const PLACEHOLDER = /^<[^>]*>$/;

/** Quantos argumentos foram conferidos de fato; `undefined` quando algum não bate. */
export type Checked = number | undefined;

/** What comparing a call needs besides the two sides. */
export interface Match {
  /** The key of an item created in the same batch, by its marker. */
  keyOf: (marker: string) => string | undefined;
  /** The text is the stamp the hook adds, in the target's format. */
  isStamp: (text: string) => boolean;
  /** The station whose block has the stamp inside, in the body of a pull request (spec 009). */
  station?: string;
}

/** Every stamp starts with the factory's name (`stationStamp`), after what the target's format puts before it. */
export function stampTest(stampFormat: string): Match['isStamp'] {
  const start = normalizeText(`${stampFormat.split('{stamp}')[0]}fábrica `);
  return (text) => [start, '----'].some((mark) => normalizeText(text).startsWith(mark));
}

/**
 * O texto da entrada é o da escrita, ou o da escrita mais o carimbo que o hook acrescentou no fim
 * (o do Jira e o do GitHub começam pela régua `----`; o do adaptador de um preset, como o `text.stamp` dele diz).
 */
function sameText(expected: string, actual: string, isStamp: Match['isStamp']): boolean {
  const e = normalizeText(expected);
  const a = normalizeText(actual);
  return a === e || (a.startsWith(e) && isStamp(a.slice(e.length)));
}

/** The body of a pull request: the station's block is the approved one plus the stamp, and nothing else changed. */
function sameBlock(expected: string, actual: string, { station, isStamp }: Match): boolean {
  if (station === undefined) return false;
  const [exp, act] = [splitBlock(expected, station), splitBlock(actual, station)];
  if (!exp || !act) return false;
  const same = (a: string, b: string): boolean => normalizeText(a) === normalizeText(b);
  return same(exp.before, act.before) && same(exp.after, act.after) && sameText(exp.inside, act.inside, isStamp);
}

/** Marcador de chave de um item criado no mesmo lote: confere quando a chave já é conhecida. */
function comparePlaceholder(marker: string, actual: unknown, { keyOf }: Match): Checked {
  const key = keyOf(marker);
  if (key === undefined) return 0;
  // A target that takes the issue number (GitHub) gets the `N` of the `PROJECT-N` key.
  return actual === key || String(actual) === /-(\d+)$/.exec(key)?.[1] ? 1 : undefined;
}

function compareList(expected: unknown[], actual: unknown, match: Match): Checked {
  if (!Array.isArray(actual) || actual.length !== expected.length) return undefined;
  return sumChecked(expected.map((v, i) => compareArg(v, actual[i], match)));
}

function compareRecord(expected: Record<string, unknown>, actual: unknown, match: Match): Checked {
  // Argumento que o hook acrescentou só com o carimbo (transição ou link sem comentário ganham um).
  const onlyStamp = (value: unknown) => typeof value === 'string' && match.isStamp(value);
  if (!isRecord(actual) || Object.keys(actual).some((k) => !(k in expected) && !onlyStamp(actual[k]))) return undefined;
  return sumChecked(Object.keys(expected).map((k) => compareArg(expected[k], actual[k], match)));
}

function compareScalar(expected: unknown, actual: unknown, match: Match): Checked {
  const absent = (v: unknown) => v === undefined || v === null;
  if (absent(expected)) return absent(actual) ? 0 : undefined;
  if (absent(actual) || typeof actual === 'object') return undefined;
  const [exp, act] = [String(expected), String(actual)];
  return sameText(exp, act, match.isStamp) || sameBlock(exp, act, match) ? 1 : undefined;
}

export function compareArg(expected: unknown, actual: unknown, match: Match): Checked {
  const exp = openJson(expected);
  const act = openJson(actual);
  if (typeof exp === 'string' && PLACEHOLDER.test(exp.trim())) return comparePlaceholder(exp.trim(), act, match);
  if (Array.isArray(exp)) return compareList(exp, act, match);
  if (isRecord(exp)) return compareRecord(exp, act, match);
  return compareScalar(exp, act, match);
}

function sumChecked(values: Checked[]): Checked {
  return values.some((v) => v === undefined) ? undefined : values.reduce<number>((a, v) => a + v!, 0);
}
