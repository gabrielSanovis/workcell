import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isMap, isScalar, parseDocument, type Pair, type YAMLMap } from 'yaml';
import { Diagnostics } from '../config/diagnostics.js';
import { CONFIG_FILE, LATEST_SCHEMA, parseFactoryConfig } from '../config/factory-config.js';
import { installerFile } from '../config/names.js';
import type { CommandOptions } from './context.js';
import type { Outcome } from './run.js';

/**
 * `workcell migrate` (docs/specs/005-board-local/contracts/configuracao.md#migração-factory-migrate): o
 * `factory.yaml` da `schemaVersion` 1 ou 2 para a 3. É uma edição no texto, nas posições que a biblioteca
 * `yaml` informa: comentários, ordem das chaves e o resto do arquivo ficam como estavam.
 */

export class MigrateError extends Error {}

interface Range {
  start: number;
  end: number;
}

function rangeOf(node: unknown): Range {
  const r = (node as { range?: [number, number, number] }).range;
  if (!r) throw new MigrateError('o YAML não informou a posição do nó');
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
  if (!isMap(map) || map.flow) throw new MigrateError('o bloco tracker precisa estar no estilo de bloco (uma chave por linha) para a migração automática');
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

/**
 * O texto migrado, ou `undefined` quando o arquivo já está na última `schemaVersion`. Da 2 para a 3
 * muda só o número: o formato é o mesmo, e os nomes em inglês (src/config/names.ts) vêm do
 * `workcell apply` que segue.
 */
export function migrateText(text: string): string | undefined {
  const doc = parseDocument(text);
  const version = rootPair(doc, 'schemaVersion');
  if (!version || !isScalar(version.value)) throw new MigrateError('o factory.yaml não tem schemaVersion');
  if (version.value.value === LATEST_SCHEMA) return undefined;
  const latest = String(LATEST_SCHEMA);
  if (version.value.value === 2) return replaceRange(text, rangeOf(version.value), latest);
  const tracker = rootPair(doc, 'tracker');
  if (!tracker) throw new MigrateError('o factory.yaml na schemaVersion 1 não tem o bloco tracker');
  const access = rootPair(doc, 'access');
  const keyEnv = access ? accessKeyEnv(access) : undefined;
  // Primeiro o que vem depois no arquivo, para as posições do que vem antes continuarem valendo.
  const edits = [
    { at: rangeOf(version.value).start, apply: (t: string) => replaceRange(t, rangeOf(version.value), latest) },
    { at: rangeOf(tracker.key).start, apply: (t: string) => migrateTracker(t, tracker, keyEnv) },
    ...(access ? [{ at: rangeOf(access.key).start, apply: (t: string) => removeBlock(t, access) }] : []),
  ].sort((a, b) => b.at - a.at);
  return edits.reduce((t, e) => e.apply(t), text);
}

/** Na schemaVersion 1, o `access` só tem `apimKeyEnv`; ele vira `trackers.<tipo>.keyEnv`. */
function accessKeyEnv(access: Pair): string | undefined {
  const map = access.value;
  if (!isMap(map)) throw new MigrateError('o bloco access precisa estar no estilo de bloco para a migração automática');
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

/**
 * O instalador gerado antes da schemaVersion 3 (`instalar-<fábrica>.ps1`), na raiz do projeto, passa a
 * `install-<fábrica>.ps1`, com o nome novo também na linha de uso. Com os dois lá (alguém já rodou o
 * `workcell installer` na 3), o antigo fica e o resumo pede para apagá-lo. Devolve a frase do resumo.
 */
async function renameInstaller(dir: string, factory: string, from: number): Promise<string> {
  const before = installerFile(from, factory);
  const after = installerFile(LATEST_SCHEMA, factory);
  if (before === after) return '';
  const text = await readFile(join(dir, before), 'utf8').catch(() => undefined);
  if (text === undefined) return '';
  if (await readFile(join(dir, after)).then(() => true, () => false)) {
    return ` O ${before} ficou ao lado do ${after}: apague o antigo (e um gerado com --out, se houver).`;
  }
  await writeFile(join(dir, before), text.replaceAll(before, after));
  await rename(join(dir, before), join(dir, after));
  return ` Instalador renomeado: ${before} → ${after}.`;
}

export async function runMigrate(opts: CommandOptions): Promise<Outcome> {
  const diag = new Diagnostics();
  const file = join(opts.dir, CONFIG_FILE);
  const text = await readFile(file, 'utf8').catch(() => undefined);
  if (text === undefined) {
    diag.error(CONFIG_FILE, '', 'missing-config', 'o projeto não tem fábrica; crie o factory/factory.yaml (https://github.com/gabrielSanovis/workcell/blob/main/docs/guide.pt-BR.md)');
    return { diag };
  }
  const before = new Diagnostics();
  const config = parseFactoryConfig(text, before);
  if (!config || !before.ok) return { diag: before };
  let migrated: string | undefined;
  try {
    migrated = migrateText(text);
  } catch (e) {
    if (!(e instanceof MigrateError)) throw e;
    diag.error(CONFIG_FILE, 'tracker', 'manual-migration', `${e.message}; migre à mão seguindo https://github.com/gabrielSanovis/workcell/blob/main/docs/guide.pt-BR.md`);
    return { diag };
  }
  if (migrated === undefined) return { diag, summary: `workcell migrate: o factory.yaml já está na schemaVersion ${LATEST_SCHEMA}
` };
  const after = new Diagnostics();
  if (!parseFactoryConfig(migrated, after) || !after.ok) {
    diag.error(CONFIG_FILE, '', 'invalid-migration', `a migração gerou uma configuração inválida (${after.errors.map((e) => e.message).join('; ')}); migre à mão`);
    return { diag };
  }
  if (opts.check) {
    pendingMigration(diag, config.schemaVersion);
    return { diag };
  }
  await writeFile(file, migrated);
  return { diag, file, summary: await finish(opts.dir, config.name, config.schemaVersion) };
}

/**
 * O `--check` com migração pendente. A 1 é erro (o formato muda); a 2 segue aceita e só os nomes
 * gerados mudam na 3, então é aviso: o CI de quem atualizou só o motor não quebra.
 */
function pendingMigration(diag: Diagnostics, from: number): void {
  if (from >= 2) {
    diag.warn(CONFIG_FILE, 'schemaVersion', 'pending-migration', `o factory.yaml está na schemaVersion ${from}; a ${LATEST_SCHEMA} gera os nomes em inglês: rode workcell migrate e workcell apply quando quiser e commite os dois juntos`);
    return;
  }
  diag.error(CONFIG_FILE, 'schemaVersion', 'pending-migration', `o factory.yaml está na schemaVersion ${from}; rode workcell migrate e workcell apply e commite os dois juntos`);
}

/** Depois de gravar o factory.yaml: o instalador e o resumo. */
async function finish(dir: string, factory: string, from: number): Promise<string> {
  const installer = await renameInstaller(dir, factory, from);
  return (
    `workcell migrate: factory.yaml na schemaVersion ${LATEST_SCHEMA}.${installer} Rode workcell apply (o plano mostra os inspetores factory-inspetor-* renomeados para factory-inspector-*) e commite tudo junto.\n` +
    'O board local deste computador passa para o formato 2 na primeira vez que a fábrica migrada o abrir; numa branch com um workcell anterior ao 0.5.0 ele abre só para leitura até a migração chegar nela.\n'
  );
}
