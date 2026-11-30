import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '../config/check.js';
import type { FactoryModel } from '../factory.js';
import { claudeBlock } from '../templates/station.js';
import { boardMcpServer, boardSettings } from './board.js';
import { FACTORY_PATH_MARK, hookSettings } from './hooks.js';
import { mcpToolName } from '../tracker/registry.js';
import type { ManagedJsonItem, ManagedOutput } from './types.js';

export const SETTINGS = '.claude/settings.json';
export const MCP_JSON = '.mcp.json';
export const CLAUDE_MD = 'CLAUDE.md';
export const GITIGNORE = '.gitignore';
export const BLOCK_KEY = 'factory:block';
export const BLOCK_BEGIN = '<!-- factory:begin -->';
export const BLOCK_END = '<!-- factory:end -->';
export const IGNORED = ['factory/local.yaml', '.claude/factory/state/'];

const arrayItem = (path: string[], value: string): ManagedJsonItem => ({ key: `${path.join('.')}[${value}]`, path, kind: 'arrayItem', value });

/** Chaves, bloco e linhas que o motor gerencia em arquivos que também têm conteúdo à mão (R11). */
export function managedOutput(model: FactoryModel): ManagedOutput {
  const { config, adapter } = model;
  const server = config.tracker.mcpServer;
  // As escritas no destino não vão em permissions.ask: o hook decide sempre (ask, ou allow com o aval
  // do board), e uma regra ask passaria por cima do allow dele (spec 005, R5). Erro no hook recusa.
  const reads = adapter.readTools.map((t) => mcpToolName(server, t)).sort();
  const settings = [
    ...reads.map((t) => arrayItem(['permissions', 'allow'], t)),
    ...hookSettings(server),
    ...boardSettings(),
  ];
  const servers: ManagedJsonItem[] = [boardMcpServer()];
  if (config.tracker.mcpUrl) {
    const headers = config.access.apimKeyEnv ? { headers: { 'Ocp-Apim-Subscription-Key': `\${${config.access.apimKeyEnv}}` } } : {};
    const value = { type: 'http', url: config.tracker.mcpUrl, ...headers };
    servers.push({ key: `mcpServers.${server}`, path: ['mcpServers', server], kind: 'set', value });
  }
  const json = [
    { file: SETTINGS, items: settings },
    { file: MCP_JSON, items: servers },
  ];
  return {
    json,
    block: { file: CLAUDE_MD, content: claudeBlock(model) },
    lines: { file: GITIGNORE, lines: IGNORED },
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
      throw new SharedFileError(file, `${file} não é um JSON válido (${(e as Error).message}); corrija à mão e rode de novo`);
    }
    if (!isRecord(original)) throw new SharedFileError(file, `${file} deveria ser um objeto JSON`);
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

/** Troca o bloco entre os marcadores, ou acrescenta o bloco no fim; o resto do Markdown fica igual. */
export function applyBlock(text: string | undefined, content: string): string {
  const block = `${BLOCK_BEGIN}\n${content.trim()}\n${BLOCK_END}`;
  if (text === undefined || text.trim() === '') return `${block}\n`;
  const start = text.indexOf(BLOCK_BEGIN);
  const end = text.indexOf(BLOCK_END);
  if (start !== -1 && end > start) return text.slice(0, start) + block + text.slice(end + BLOCK_END.length);
  return `${text.replace(/\n*$/, '')}\n\n${block}\n`;
}

/** Garante as linhas no arquivo, acrescentando as que faltam no fim. */
export function applyLines(text: string | undefined, lines: string[]): string {
  const current = text ?? '';
  const present = new Set(current.split(/\r?\n/).map((l) => l.trim()));
  const missing = lines.filter((l) => !present.has(l));
  if (missing.length === 0) return current;
  const head = current === '' ? '' : `${current.replace(/\n*$/, '')}\n\n`;
  return `${head}# fábrica de software (workcell apply)\n${missing.join('\n')}\n`;
}
