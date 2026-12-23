import { readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isMap, isScalar, parseDocument, type Pair } from 'yaml';
import { Diagnostics } from '../config/diagnostics.js';
import { CONFIG_FILE, type FactoryConfig, LATEST_SCHEMA, parseFactoryConfig } from '../config/factory-config.js';
import { ENGLISH_NAMES_SCHEMA, installerFile } from '../config/names.js';
import { t } from '../i18n/index.js';
import { adaptersOf } from '../preset/adapters.js';
import type { Preset } from '../preset/model.js';
import { loadPreset } from '../preset/preset.js';
import { parsePresetSource } from '../preset/resolve.js';
import type { Adapters } from '../tracker/registry.js';
import { VERSION } from '../version.js';
import type { CommandOptions } from './context.js';
import { migrateToProducts, type ProductsMigration } from './migrate-products.js';
import type { Outcome } from './run.js';
import { applyEdits, type Edit, eolOf, lineEnd, lineStart, MigrateError, rangeOf, replaceRange, rootPair } from './yaml-edit.js';

/**
 * `workcell migrate` (docs/specs/005-board-local/contracts/configuracao.md#migração-factory-migrate and
 * docs/specs/007-plant-products/contracts/cli.md): o `factory.yaml` da `schemaVersion` 1, 2 ou 3 para a 4,
 * em passos. Da 1 ou 2 primeiro para a 3 (da 2 muda só o número: os nomes em inglês, de
 * src/config/names.ts, vêm do `workcell apply` que segue) e, sem `locale`, com `locale: pt-BR`, para a
 * fábrica que já existia continuar em português (issue #52). Da 3 para a 4, `targets`, `origins` e
 * `products` (src/commands/migrate-products.ts); o `locale` de uma planta na 3 fica como está. É uma
 * edição no texto, nas posições que a biblioteca `yaml` informa: comentários, ordem das chaves e o resto
 * do arquivo ficam como estavam.
 */

/** O idioma que o migrate grava: o das fábricas de antes do `locale`. */
export const MIGRATED_LOCALE = 'pt-BR';

export { MigrateError };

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
  const eol = eolOf(text);
  const header = `${pad}${type}:${eol}${pad}  approval: ask${eol}${keyEnv ? `${pad}  keyEnv: ${keyEnv}${eol}` : ''}`;
  const keyLine = text.slice(key.start, lineEnd(text, key.end)).replace(/^tracker(\s*):/, 'trackers$1:');
  return text.slice(0, key.start) + keyLine + header + indented + text.slice(blockEnd);
}

/** O que falta no arquivo: a última `schemaVersion`, o `locale`, os dois ou nada. */
export interface Pending {
  schema: boolean;
  locale: boolean;
  /** A `schemaVersion` de antes da migração. */
  from: number;
}

export function pendingOf(text: string): Pending {
  const doc = parseDocument(text);
  const version = rootPair(doc, 'schemaVersion');
  if (!version || !isScalar(version.value)) throw new MigrateError(t('migrate.noSchema'));
  const from = Number(version.value.value);
  // `locale` came with 3 (0.41.0): only a plant written before it means pt-BR without it (spec 007 R10).
  return { schema: from !== LATEST_SCHEMA, locale: from < ENGLISH_NAMES_SCHEMA && !rootPair(doc, 'locale'), from };
}

/**
 * O texto migrado, ou `undefined` quando o arquivo já está na última `schemaVersion`. `order` são os
 * produtos do preset, quando ele pode ser lido sem rede, para `products` sair na ordem dele.
 */
export function migrateText(text: string, order: readonly string[] = []): string | undefined {
  return migrate(text, order)?.text;
}

/** The migrated text and the states of disabled targets it left out (src/commands/migrate-products.ts). */
export function migrate(text: string, order: readonly string[] = [], adapters: Adapters = {}): ProductsMigration | undefined {
  const pending = pendingOf(text);
  if (!pending.schema) return undefined;
  return migrateToProducts(pending.from < ENGLISH_NAMES_SCHEMA ? toEnglishNames(text, pending) : text, order, adapters);
}

/** Da 1 ou 2 para a 3, como antes da 4: o formato dos destinos, o número e o `locale`. */
function toEnglishNames(text: string, pending: Pending): string {
  const doc = parseDocument(text);
  return applyEdits(text, [...schemaEdits(doc), ...(pending.locale ? [localeEdit(text, doc)] : [])]);
}

function schemaEdits(doc: ReturnType<typeof parseDocument>): Edit[] {
  const version = rootPair(doc, 'schemaVersion')!;
  const latest = String(ENGLISH_NAMES_SCHEMA);
  const number = { at: rangeOf(version.value).start, apply: (text: string) => replaceRange(text, rangeOf(version.value), latest) };
  if (isScalar(version.value) && version.value.value === 2) return [number];
  const tracker = rootPair(doc, 'tracker');
  if (!tracker) throw new MigrateError(t('migrate.noTracker'));
  const access = rootPair(doc, 'access');
  const keyEnv = access ? accessKeyEnv(access) : undefined;
  return [
    number,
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
  const eol = eolOf(text);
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

export async function runMigrate(opts: CommandOptions): Promise<Outcome> {
  const diag = new Diagnostics();
  const file = join(opts.dir, CONFIG_FILE);
  const text = await readFile(file, 'utf8').catch(() => undefined);
  if (text === undefined) {
    diag.error(CONFIG_FILE, '', 'missing-config', t('migrate.noFactory'));
    return { diag };
  }
  const before = new Diagnostics();
  const config = parseFactoryConfig(text, before);
  if (!config || !before.ok) return { diag: before };
  const pending = pendingOf(text);
  let migrated: ProductsMigration | undefined;
  try {
    const preset = await localPreset(opts.dir, config);
    migrated = migrate(text, preset?.states, preset && adaptersOf(preset));
  } catch (e) {
    if (!(e instanceof MigrateError)) throw e;
    return cannotMigrate(opts, pending, 'manual-migration', t('migrate.manual', { reason: e.message }), diag);
  }
  if (migrated === undefined) return { diag, summary: t('migrate.upToDate') };
  return finish(opts, file, { ...migrated, pending }, diag);
}

/**
 * A plant the engine cannot migrate by itself. With `--check` on 2 or 3 it is still a warning, as
 * every pending migration of those versions: they stay accepted, so the CI of a project that only
 * updated the engine stays green (spec 007 R10). Otherwise an error, at the targets block.
 */
function cannotMigrate(opts: CommandOptions, pending: Pending, code: string, reason: string, diag: Diagnostics): Outcome {
  if (opts.check && pending.from >= 2) {
    diag.warn(CONFIG_FILE, 'schemaVersion', 'pending-migration', t('migrate.pendingManual', { from: pending.from, reason }));
    // A 2 sem `locale` continua sendo erro, como no `pendingMigration`, qualquer que seja a forma do bloco.
    pendingLocale(diag, pending);
  } else {
    diag.error(CONFIG_FILE, pending.from === 1 ? 'tracker' : 'trackers', code, reason);
  }
  return { diag };
}

/**
 * The preset, to write `products` in its order and in the words of its adapters: only one in a local
 * folder, read without the network. Any problem reading it leaves the order of the file, which `validate` does not mind.
 */
async function localPreset(dir: string, config: FactoryConfig): Promise<Preset | undefined> {
  const source = parsePresetSource(config.preset.uses);
  if (source?.kind !== 'local') return undefined;
  return loadPreset(resolve(dir, source.path), source.path, VERSION, new Diagnostics()).catch(() => undefined);
}

const DONE = { both: 'migrate.doneBoth', schema: 'migrate.doneSchema', locale: 'migrate.doneLocale' } as const;

/** Confere o texto migrado e grava (ou, com --check, só aponta o que falta). */
async function finish(opts: CommandOptions, file: string, { text, dropped, pending }: ProductsMigration & { pending: Pending }, diag: Diagnostics): Promise<Outcome> {
  const after = new Diagnostics();
  const config = parseFactoryConfig(text, after);
  if (!config || !after.ok) {
    return cannotMigrate(opts, pending, 'invalid-migration', t('migrate.invalid', { errors: after.errors.map((e) => e.message).join('; ') }), diag);
  }
  const kind = pending.schema && pending.locale ? 'both' : pending.schema ? 'schema' : 'locale';
  if (opts.check) {
    pendingMigration(diag, pending);
    return { diag };
  }
  await writeFile(file, text);
  const names = pending.schema ? await namesSummary(opts.dir, config, pending.from) : '';
  const left = dropped.length ? t('migrate.droppedProducts', { products: dropped.join(', ') }) : '';
  return { diag, file, summary: t(DONE[kind], { locale: MIGRATED_LOCALE }) + left + names };
}

/**
 * O `--check` com migração pendente. A 1 é erro (o formato muda); a 2 segue aceita e só os nomes
 * gerados mudam na 3, então é aviso: o CI de quem atualizou só o motor não quebra.
 */
function pendingMigration(diag: Diagnostics, pending: Pending): void {
  if (pending.schema && pending.from >= ENGLISH_NAMES_SCHEMA) diag.warn(CONFIG_FILE, 'schemaVersion', 'pending-migration', t('migrate.pendingProducts', { from: pending.from }));
  else if (pending.schema && pending.from >= 2) diag.warn(CONFIG_FILE, 'schemaVersion', 'pending-migration', t('migrate.pendingNames', { from: pending.from }));
  else if (pending.schema) diag.error(CONFIG_FILE, 'schemaVersion', 'pending-migration', t('migrate.pendingSchema'));
  pendingLocale(diag, pending);
}

/** Sem `locale` numa planta na 1 ou na 2: erro no `--check`, porque o `apply` mudaria o idioma da fábrica. */
function pendingLocale(diag: Diagnostics, pending: Pending): void {
  if (pending.locale) diag.error(CONFIG_FILE, 'locale', 'pending-migration', t('migrate.pendingLocale', { locale: MIGRATED_LOCALE }));
}

/** Depois de chegar à 3: o instalador renomeado e o que o apply e o board fazem com os nomes novos. */
async function namesSummary(dir: string, config: FactoryConfig, from: number): Promise<string> {
  if (from >= ENGLISH_NAMES_SCHEMA) return t('migrate.productsNext');
  return (await renameInstaller(dir, config, from)) + t('migrate.namesNext');
}

/**
 * O instalador gerado antes da schemaVersion 3, na raiz do projeto (`instalar-<fábrica>.ps1` numa
 * fábrica em pt-BR), passa a `install-<fábrica>.ps1`, com o nome novo também na linha de uso. Com os
 * dois lá (alguém já rodou o `workcell installer` na 3), o antigo fica e o resumo pede para apagá-lo.
 */
async function renameInstaller(dir: string, config: FactoryConfig, from: number): Promise<string> {
  const before = installerFile(from, config.name, config.locale);
  const after = installerFile(LATEST_SCHEMA, config.name, config.locale);
  if (before === after) return '';
  const text = await readFile(join(dir, before), 'utf8').catch(() => undefined);
  if (text === undefined) return '';
  if (await readFile(join(dir, after)).then(() => true, () => false)) return t('migrate.installerBoth', { before, after });
  await writeFile(join(dir, before), text.replaceAll(before, after));
  await rename(join(dir, before), join(dir, after));
  return t('migrate.installerRenamed', { before, after });
}
