import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isMap, isScalar, parseDocument, type Pair, type YAMLMap } from 'yaml';
import { Diagnostics } from '../config/diagnostics.js';
import { CONFIG_FILE, parseFactoryConfig } from '../config/factory-config.js';
import { t } from '../i18n/index.js';
import type { CommandOptions } from './context.js';
import type { Outcome } from './run.js';

/**
 * `workcell migrate` (docs/specs/005-board-local/contracts/configuracao.md#migração-factory-migrate): o
 * `factory.yaml` da `schemaVersion` 1 para a 2 e, sem `locale`, com `locale: pt-BR`, para a fábrica que
 * já existia continuar em português (issue #52). É uma edição no texto, nas posições que a biblioteca
 * `yaml` informa: comentários, ordem das chaves e o resto do arquivo ficam como estavam.
 */

/** O idioma que o migrate grava: o das fábricas de antes do `locale`. */
export const MIGRATED_LOCALE = 'pt-BR';

export class MigrateError extends Error {}

interface Range {
  start: number;
  end: number;
}

function rangeOf(node: unknown): Range {
  const r = (node as { range?: [number, number, number] }).range;
  if (!r) throw new MigrateError(t('migrate.nodeRange'));
  return { start: r[0], end: r[1] };
}

const lineStart = (text: string, index: number): number => text.lastIndexOf('\n', index - 1) + 1;
const lineEnd = (text: string, index: number): number => {
  const end = text.indexOf('\n', index);
  return end === -1 ? text.length : end + 1;
};

function rootPair(doc: ReturnType<typeof parseDocument>, key: string): Pair | undefined {
  if (!isMap(doc.contents)) return undefined;
  return (doc.contents as YAMLMap).items.find((p) => isScalar(p.key) && p.key.value === key);
}

/**
 * O bloco `tracker:` vira `trackers:` com um bloco `<tipo>:` dentro, sem `type`, com `approval: ask` e,
 * se havia `access.apimKeyEnv`, com a `keyEnv` dele.
 */
function migrateTracker(text: string, pair: Pair, keyEnv: string | undefined): string {
  const map = pair.value;
  if (!isMap(map) || map.flow) throw new MigrateError(t('migrate.trackerFlow'));
  const typePair = map.items.find((p) => isScalar(p.key) && p.key.value === 'type');
  const type = typePair && isScalar(typePair.value) ? String(typePair.value.value) : 'jira';
  const body = rangeOf(map);
  const first = map.items[0]!;
  const indent = rangeOf(first.key).start - lineStart(text, rangeOf(first.key).start);
  const key = rangeOf(pair.key);
  // Do fim da linha `tracker:` ao fim do bloco: comentários entre os dois vão junto.
  const blockStart = lineEnd(text, key.end);
  const blockEnd = body.end;
  let block = text.slice(blockStart, blockEnd);
  if (typePair) {
    const typeStart = lineStart(text, rangeOf(typePair.key).start) - blockStart;
    const typeEnd = lineEnd(text, rangeOf(typePair.value).end) - blockStart;
    block = block.slice(0, typeStart) + block.slice(typeEnd);
  }
  const pad = ' '.repeat(indent);
  const indented = block.replace(/^(?=.)/gm, '  ');
  // Num clone do Windows com core.autocrlf o arquivo vem em CRLF: as linhas novas seguem o arquivo.
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const header = `${pad}${type}:${eol}${pad}  approval: ask${eol}${keyEnv ? `${pad}  keyEnv: ${keyEnv}${eol}` : ''}`;
  const keyLine = text.slice(key.start, lineEnd(text, key.end)).replace(/^tracker(\s*):/, 'trackers$1:');
  return text.slice(0, key.start) + keyLine + header + indented + text.slice(blockEnd);
}

interface Edit {
  at: number;
  apply: (text: string) => string;
}

/** O que falta no arquivo: a `schemaVersion` 2, o `locale`, os dois ou nada. */
export interface Pending {
  schema: boolean;
  locale: boolean;
}

export function pendingOf(text: string): Pending {
  const doc = parseDocument(text);
  const version = rootPair(doc, 'schemaVersion');
  if (!version || !isScalar(version.value)) throw new MigrateError(t('migrate.noSchema'));
  return { schema: version.value.value !== 2, locale: !rootPair(doc, 'locale') };
}

/** O texto migrado, ou `undefined` quando o arquivo já está na `schemaVersion` 2 e tem `locale`. */
export function migrateText(text: string): string | undefined {
  const pending = pendingOf(text);
  const doc = parseDocument(text);
  const edits = [...(pending.schema ? schemaEdits(doc) : []), ...(pending.locale ? [localeEdit(text, doc)] : [])];
  if (edits.length === 0) return undefined;
  // Primeiro o que vem depois no arquivo, para as posições do que vem antes continuarem valendo.
  return edits.sort((a, b) => b.at - a.at).reduce((acc, e) => e.apply(acc), text);
}

function schemaEdits(doc: ReturnType<typeof parseDocument>): Edit[] {
  const version = rootPair(doc, 'schemaVersion')!;
  const tracker = rootPair(doc, 'tracker');
  if (!tracker) throw new MigrateError(t('migrate.noTracker'));
  const access = rootPair(doc, 'access');
  const keyEnv = access ? accessKeyEnv(access) : undefined;
  return [
    { at: rangeOf(version.value).start, apply: (text) => replaceRange(text, rangeOf(version.value), '2') },
    { at: rangeOf(tracker.key).start, apply: (text) => migrateTracker(text, tracker, keyEnv) },
    ...(access ? [{ at: rangeOf(access.key).start, apply: (text: string) => removeBlock(text, access) }] : []),
  ];
}

/**
 * `locale: pt-BR` na linha depois do `name` (ou da `schemaVersion`). Numa posição que outra edição
 * também usa, ela vai por último: o que vem antes dela no arquivo não muda.
 */
function localeEdit(text: string, doc: ReturnType<typeof parseDocument>): Edit {
  const after = rootPair(doc, 'name') ?? rootPair(doc, 'schemaVersion')!;
  const at = lineEnd(text, rangeOf(after.value).end - 1);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const line = `locale: ${MIGRATED_LOCALE}${eol}`;
  return { at: at - 0.5, apply: (t2) => t2.slice(0, at) + (at > 0 && t2[at - 1] !== '\n' ? eol : '') + line + t2.slice(at) };
}

/** Na schemaVersion 1, o `access` só tem `apimKeyEnv`; ele vira `trackers.<tipo>.keyEnv`. */
function accessKeyEnv(access: Pair): string | undefined {
  const map = access.value;
  if (!isMap(map)) throw new MigrateError(t('migrate.accessFlow'));
  const key = map.items.find((p) => isScalar(p.key) && p.key.value === 'apimKeyEnv');
  return key && isScalar(key.value) ? String(key.value.value) : undefined;
}

/** Tira o bloco da raiz, da linha da chave ao fim do valor, com os comentários de dentro. */
function removeBlock(text: string, pair: Pair): string {
  const start = lineStart(text, rangeOf(pair.key).start);
  const valueEnd = rangeOf(pair.value).end;
  const end = text[valueEnd - 1] === '\n' ? valueEnd : lineEnd(text, valueEnd);
  // A linha em branco que separava o bloco do anterior também sai, para não sobrar no fim.
  const before = text.slice(0, start).replace(/(\r?\n)\r?\n$/, '$1');
  return before + text.slice(end);
}

function replaceRange(text: string, range: Range, value: string): string {
  return text.slice(0, range.start) + value + text.slice(range.end);
}

export async function runMigrate(opts: CommandOptions): Promise<Outcome> {
  const diag = new Diagnostics();
  const file = join(opts.dir, CONFIG_FILE);
  const text = await readFile(file, 'utf8').catch(() => undefined);
  if (text === undefined) {
    diag.error(CONFIG_FILE, '', 'configuracao-ausente', t('migrate.noFactory'));
    return { diag };
  }
  const before = new Diagnostics();
  if (!parseFactoryConfig(text, before) || !before.ok) return { diag: before };
  let migrated: { text: string; pending: Pending } | undefined;
  try {
    const result = migrateText(text);
    migrated = result === undefined ? undefined : { text: result, pending: pendingOf(text) };
  } catch (e) {
    if (!(e instanceof MigrateError)) throw e;
    diag.error(CONFIG_FILE, 'tracker', 'migracao-manual', t('migrate.manual', { reason: e.message }));
    return { diag };
  }
  if (migrated === undefined) return { diag, summary: t('migrate.upToDate') };
  return finish(opts, file, migrated, diag);
}

const DONE = { both: 'migrate.doneBoth', schema: 'migrate.doneSchema', locale: 'migrate.doneLocale' } as const;
const PENDING = { both: 'migrate.pendingSchema', schema: 'migrate.pendingSchema', locale: 'migrate.pendingLocale' } as const;

/** Confere o texto migrado e grava (ou, com --check, só aponta o que falta). */
async function finish(opts: CommandOptions, file: string, { text, pending }: { text: string; pending: Pending }, diag: Diagnostics): Promise<Outcome> {
  const after = new Diagnostics();
  if (!parseFactoryConfig(text, after) || !after.ok) {
    diag.error(CONFIG_FILE, '', 'migracao-invalida', t('migrate.invalid', { errors: after.errors.map((e) => e.message).join('; ') }));
    return { diag };
  }
  const kind = pending.schema && pending.locale ? 'both' : pending.schema ? 'schema' : 'locale';
  if (opts.check) {
    diag.error(CONFIG_FILE, pending.schema ? 'schemaVersion' : 'locale', 'migracao-pendente', t(PENDING[kind], { locale: MIGRATED_LOCALE }));
    return { diag };
  }
  await writeFile(file, text);
  return { diag, file, summary: t(DONE[kind], { locale: MIGRATED_LOCALE }) };
}
