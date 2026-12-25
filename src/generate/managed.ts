import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '../config/check.js';
import { generatedNames } from '../config/names.js';
import { DEFAULT_KEY_HEADER, type Wiring } from '../config/trackers.js';
import type { FactoryModel } from '../factory.js';
import { claudeBlock } from '../templates/station.js';
import { boardMcpServer, boardSettings } from './board.js';
import { FACTORY_PATH_MARK, hookSettings } from './hooks.js';
import { REPO_SERVER } from '../repository/names.js';
import { mcpToolName, type TrackerAdapter, type WriteTool } from '../tracker/registry.js';
import { plantForge, repositoryMcpServer, repositorySettings } from './repository.js';
import { presetAdapter } from '../preset/adapters.js';
import { freedReads } from '../tracker/declarative/spec.js';
import type { ManagedJsonItem, ManagedOutput } from './types.js';
import { LOCALES, t } from '../i18n/index.js';
import { getProvider } from '../provider/registry.js';

import { SETTINGS } from './settings-path.js';

export { SETTINGS };
export const MCP_JSON = '.mcp.json';
export const CLAUDE_MD = 'CLAUDE.md';
export const GITIGNORE = '.gitignore';
export const BLOCK_KEY = 'factory:block';
export const BLOCK_BEGIN = '<!-- factory:begin -->';
export const BLOCK_END = '<!-- factory:end -->';
export const IGNORED = ['factory/local.yaml', '.claude/factory/state/'];

const arrayItem = (path: string[], value: string): ManagedJsonItem => ({ key: `${path.join('.')}[${value}]`, path, kind: 'arrayItem', value });

/** What a target's adapter says of its MCP server; the same for a tracker and a forge. */
type ServerAdapter = Pick<TrackerAdapter, 'keyHeader' | 'keyScheme' | 'mcpUrlHeaders'>;

/** The target's MCP server in `.mcp.json`, with the headers of the address and of the key. */
function targetMcpServer(target: Wiring, adapter: ServerAdapter): ManagedJsonItem[] {
  const { mcpUrl } = target;
  if (!mcpUrl) return [];
  // Só a referência à variável vai no .mcp.json; o Claude Code troca pelo valor ao iniciar o servidor.
  const { mcpServer: server, keyEnv, keyHeader = adapter.keyHeader ?? DEFAULT_KEY_HEADER } = target;
  // A server that wants a scheme before the key (`Authorization: Bearer <token>` on GitHub) gets it from the adapter.
  const scheme = adapter.keyScheme ? `${adapter.keyScheme} ` : '';
  const url = URL.parse(mcpUrl);
  const headers = {
    ...(url ? adapter.mcpUrlHeaders?.(url) : {}),
    ...(keyEnv ? { [keyHeader]: `${scheme}\${${keyEnv}}` } : {}),
  };
  const value = { type: 'http', url: mcpUrl, ...(Object.keys(headers).length > 0 ? { headers } : {}) };
  return [{ key: `mcpServers.${server}`, path: ['mcpServers', server], kind: 'set', value }];
}

/** Chaves, bloco e linhas que o motor gerencia em arquivos que também têm conteúdo à mão (R11). */
export function managedOutput(model: FactoryModel): ManagedOutput {
  const { config, adapter } = model;
  const server = config.tracker.mcpServer;
  // As escritas no destino não vão em permissions.ask: o hook decide sempre (ask, ou allow com o aval
  // do board), e uma regra ask passaria por cima do allow dele (spec 005, R5). Erro no hook recusa.
  // An irreversible operation does go there: the hook never allows it, and the ask rule still holds if
  // it ever did (spec 008, R5).
  // A preset adapter's hook frees exactly its listed reads and role tools (008 R7): `allow` says the
  // same, or the provider would ask at every listed read. A built-in keeps its `reads.tools` (FR-014).
  const own = presetAdapter(model.preset, config.tracker.type);
  const forge = plantForge(model);
  const forgeWrites = forge ? forge.adapter.writes.flatMap((w) => Object.values(forge.adapter.writeTools(w))) : [];
  const reads = [
    ...(own ? freedReads(own.spec.reads) : adapter.readTools).map((t) => mcpToolName(server, t)),
    ...(forge ? forge.adapter.readTools.map((t) => mcpToolName(forge.target.mcpServer, t)) : []),
  ].sort();
  const isIrreversible = (w: WriteTool): boolean => w.class === 'irreversible';
  const irreversible = [
    ...new Set([
      ...adapter.writes.map((w) => adapter.writeTool(w)).filter(isIrreversible).map((w) => mcpToolName(server, w.tool)),
      ...forgeWrites.filter(isIrreversible).map((w) => mcpToolName(forge!.target.mcpServer, w.tool)),
    ]),
  ].sort();
  const settings = [
    ...reads.map((t) => arrayItem(['permissions', 'allow'], t)),
    ...irreversible.map((t) => arrayItem(['permissions', 'ask'], t)),
    ...hookSettings(server, generatedNames(config.schemaVersion).inspectorPrefix, forge ? [forge.target.mcpServer, REPO_SERVER] : []),
    ...boardSettings(),
    ...(forge ? repositorySettings(model, forge) : []),
    // Writes to the tracker by another path (the `gh` CLI on GitHub) would skip station, inspection and stamp.
    ...getProvider()
      .shellDenyRules(adapter.shellDenied ?? [])
      .map((rule) => arrayItem(['permissions', 'deny'], rule)),
  ];
  const servers = [boardMcpServer(), ...targetMcpServer(config.tracker, adapter), ...(forge ? [repositoryMcpServer(), ...targetMcpServer(forge.target, forge.adapter)] : [])];
  const json = [
    { file: SETTINGS, items: settings },
    { file: MCP_JSON, items: servers },
  ];
  return {
    json,
    block: { file: CLAUDE_MD, content: claudeBlock(model) },
    lines: { file: GITIGNORE, lines: IGNORED, header: t('generated.gitignoreHeader', {}, config.locale) },
  };
}

/** Arquivo JSON compartilhado inválido: o motor não reescreve o que não consegue ler. */
export class SharedFileError extends Error {
  constructor(
    readonly file: string,
    message: string,
  ) {
    super(message);
    this.name = 'SharedFileError';
  }
}

/**
 * Aplica as chaves num JSON compartilhado e tira as que o motor gerenciava e saíram (`stale`).
 * Devolve o texto original quando nada muda, para não reformatar o arquivo de ninguém.
 */
export function applyJson(file: string, text: string | undefined, items: ManagedJsonItem[], stale: string[]): string | undefined {
  let original: unknown = {};
  if (text !== undefined) {
    try {
      original = JSON.parse(text);
    } catch (e) {
      throw new SharedFileError(file, t('generate.sharedJsonInvalid', { file, detail: (e as Error).message }));
    }
    if (!isRecord(original)) throw new SharedFileError(file, t('generate.sharedJsonNotObject', { file }));
  }
  const obj = structuredClone(original) as Record<string, unknown>;
  for (const key of stale) removeKey(obj, key);
  for (const item of items) applyItem(obj, item);
  if (text !== undefined && isDeepStrictEqual(obj, original)) return text;
  if (text === undefined && Object.keys(obj).length === 0) return undefined;
  return `${JSON.stringify(obj, null, 2)}\n`;
}

function parent(obj: Record<string, unknown>, path: string[], create: boolean): Record<string, unknown> | undefined {
  let cur = obj;
  for (const p of path.slice(0, -1)) {
    if (!isRecord(cur[p])) {
      if (!create) return undefined;
      cur[p] = {};
    }
    cur = cur[p] as Record<string, unknown>;
  }
  return cur;
}

function applyItem(obj: Record<string, unknown>, item: ManagedJsonItem): void {
  const host = parent(obj, item.path, true)!;
  const last = item.path[item.path.length - 1]!;
  if (item.kind === 'set') host[last] = item.value;
  else if (item.kind === 'setIfAbsent') host[last] ??= item.value;
  else if (item.kind === 'factoryHook') host[last] = [...withoutFactoryHooks(host[last]), item.value];
  else {
    const list = Array.isArray(host[last]) ? (host[last] as unknown[]) : [];
    if (!list.some((v) => isDeepStrictEqual(v, item.value))) list.push(item.value);
    host[last] = list;
  }
}

/** Entradas de hook que não são da fábrica (as da fábrica apontam para .claude/factory/). */
function withoutFactoryHooks(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => !JSON.stringify(entry).includes(FACTORY_PATH_MARK));
}

const ARRAY_KEY = /^(.*)\[(.*)\]$/;

function removeKey(obj: Record<string, unknown>, key: string): void {
  const m = ARRAY_KEY.exec(key);
  const path = (m ? m[1]! : key).split('.');
  const host = parent(obj, path, false);
  const last = path[path.length - 1]!;
  if (!host || !(last in host)) return;
  if (!m || !Array.isArray(host[last])) {
    delete host[last];
    return;
  }
  const kept = m[2] === 'factory' ? withoutFactoryHooks(host[last]) : (host[last] as unknown[]).filter((v) => v !== m[2]);
  if (kept.length > 0) host[last] = kept;
  else delete host[last];
  if (Object.keys(host).length === 0 && path.length > 1) removeKey(obj, path.slice(0, -1).join('.'));
}

/**
 * Chaves que ficam com a fábrica depois de aplicar: uma chave "só se ausente" (a linha de status)
 * só é da fábrica quando o valor no arquivo é o dela; a do projeto nunca entra no lockfile.
 */
export function ownedKeys(text: string | undefined, items: ManagedJsonItem[]): string[] {
  const obj: unknown = text === undefined ? {} : JSON.parse(text);
  return items
    .filter((i) => i.kind !== 'setIfAbsent' || isDeepStrictEqual(valueAt(obj, i.path), i.value))
    .map((i) => i.key)
    .sort();
}

function valueAt(obj: unknown, path: string[]): unknown {
  return path.reduce<unknown>((cur, p) => (isRecord(cur) ? cur[p] : undefined), obj);
}

const count = (text: string, mark: string) => text.split(mark).length - 1;

/**
 * Troca o bloco entre os marcadores, ou acrescenta o bloco no fim; o resto do Markdown fica igual. O
 * bloco segue o fim de linha do arquivo (CRLF num clone do Windows com core.autocrlf), e um arquivo
 * igual a menos do fim de linha volta como está. Marcadores desbalanceados (um só, fora de ordem,
 * dois blocos) são recusados: trocar o trecho entre eles apagaria o que a pessoa escreveu ali.
 */
export function applyBlock(text: string | undefined, content: string): string {
  const lf = `${BLOCK_BEGIN}\n${content.trim()}\n${BLOCK_END}`;
  if (text === undefined || text.trim() === '') return `${lf}\n`;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const block = lf.replace(/\n/g, eol);
  const begins = count(text, BLOCK_BEGIN);
  const ends = count(text, BLOCK_END);
  const start = text.indexOf(BLOCK_BEGIN);
  const end = text.indexOf(BLOCK_END);
  if (begins === 0 && ends === 0) return `${text.replace(/(\r?\n)*$/, '')}${eol}${eol}${block}${eol}`;
  if (begins !== 1 || ends !== 1 || end < start) {
    throw new SharedFileError(CLAUDE_MD, t('generate.markersUnbalanced', { begin: BLOCK_BEGIN, end: BLOCK_END, begins, ends }));
  }
  const next = text.slice(0, start) + block + text.slice(end + BLOCK_END.length);
  return next.replace(/\r\n/g, '\n') === text.replace(/\r\n/g, '\n') ? text : next;
}

/**
 * Garante as linhas no arquivo, acrescentando as que faltam no fim, depois do comentário `header`.
 * O comentário que a fábrica escreveu em outro idioma vira o atual, mesmo sem linha faltando: trocar
 * o `locale` muda o `.gitignore` também. O resto do arquivo fica como está.
 */
export function applyLines(text: string | undefined, lines: string[], header: string): string {
  const current = retitle(text ?? '', header);
  const present = new Set(current.split(/\r?\n/).map((l) => l.trim()));
  const missing = lines.filter((l) => !present.has(l));
  if (missing.length === 0) return current;
  const head = current === '' ? '' : `${current.replace(/\n*$/, '')}\n\n`;
  return `${head}${header}\n${missing.join('\n')}\n`;
}

/** Troca, linha a linha, o comentário da fábrica em outro idioma do catálogo pelo `header`. */
function retitle(text: string, header: string): string {
  const others = LOCALES.map((locale) => t('generated.gitignoreHeader', {}, locale)).filter((h) => h !== header);
  return text
    .split(/(\r?\n)/)
    .map((part) => (others.includes(part.trim()) ? header : part))
    .join('');
}
