import { tBoard } from '../i18n/board.js';
import { normalizeText } from '../lote/normalize.js';
import { moveTarget, recordSourceRead, type Item, type SourceRead, type TargetWrite } from './items.js';
import type { Manifest, ManifestTarget } from './manifest.js';
import type { BoardStore } from './store.js';

/**
 * `board.mjs result`: o hook depois de uma ferramenta de um destino externo manda a entrada e a
 * resposta, e o board registra (contracts/hooks.md): a leitura de uma issue na origem vira item; uma
 * escrita da fábrica vira `enviado` (com a chave, se criou a issue) ou `pendente` com o erro.
 */

export interface HookPayload {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: unknown;
  tool_response?: unknown;
  error?: unknown;
}

export type ResultOutcome =
  | { action: 'ignorado'; why: string }
  | { action: 'lido'; item: string }
  | { action: 'enviado'; item: string; target: string; key?: string }
  | { action: 'pendente'; item: string; target: string; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** O texto da resposta de uma ferramenta MCP: texto puro, blocos `{ type, text }` ou `{ content }`. */
export function responseText(response: unknown): string {
  if (typeof response === 'string') return response;
  const blocks = Array.isArray(response) ? response : isRecord(response) && Array.isArray(response.content) ? response.content : undefined;
  if (blocks) return blocks.map((b) => (isRecord(b) && typeof b.text === 'string' ? b.text : '')).join('\n');
  return response === undefined ? '' : JSON.stringify(response);
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * O `mcp-atlassian` 0.24.x devolve o JSON da issue em texto dentro de `{ "result": "..." }`. Sem tirar
 * esse envelope, a leitura da origem fica sem tipo e sem status, e a chave criada vem escapada. O
 * envelope sai mesmo com outros campos ao lado (`_meta`, `isError`) e com o `result` já em objeto;
 * o texto de dentro sai mesmo quando não é JSON, porque a chave criada é procurada no texto.
 */
function unwrapResult(text: string): string {
  const inner = parseObject(text)?.result;
  if (isRecord(inner)) return JSON.stringify(inner);
  return typeof inner === 'string' ? inner : text;
}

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
type Checked = number | undefined;

/**
 * O texto da entrada é o da escrita, ou o da escrita mais o carimbo que o hook acrescentou no fim
 * (o carimbo do Jira começa pela régua `----`).
 */
function sameText(expected: string, actual: string): boolean {
  const e = normalizeText(expected);
  const a = normalizeText(actual);
  return a === e || (a.startsWith(e) && a.slice(e.length).trimStart().startsWith('----'));
}

type KeyOf = (marker: string) => string | undefined;

/** Marcador de chave de um item criado no mesmo lote: confere quando a chave já é conhecida. */
function comparePlaceholder(marker: string, actual: unknown, keyOf: KeyOf): Checked {
  const key = keyOf(marker);
  if (key === undefined) return 0;
  return actual === key ? 1 : undefined;
}

function compareList(expected: unknown[], actual: unknown, keyOf: KeyOf): Checked {
  if (!Array.isArray(actual) || actual.length !== expected.length) return undefined;
  return sumChecked(expected.map((v, i) => compareArg(v, actual[i], keyOf)));
}

/** Argumento que o hook acrescentou só com o carimbo (transição ou link sem comentário ganham um). */
const onlyStamp = (value: unknown) => typeof value === 'string' && normalizeText(value).startsWith('----');

function compareRecord(expected: Record<string, unknown>, actual: unknown, keyOf: KeyOf): Checked {
  if (!isRecord(actual) || Object.keys(actual).some((k) => !(k in expected) && !onlyStamp(actual[k]))) return undefined;
  return sumChecked(Object.keys(expected).map((k) => compareArg(expected[k], actual[k], keyOf)));
}

function compareScalar(expected: unknown, actual: unknown): Checked {
  const absent = (v: unknown) => v === undefined || v === null;
  if (absent(expected)) return absent(actual) ? 0 : undefined;
  if (absent(actual) || typeof actual === 'object') return undefined;
  return sameText(String(expected), String(actual)) ? 1 : undefined;
}

function compareArg(expected: unknown, actual: unknown, keyOf: KeyOf): Checked {
  const exp = openJson(expected);
  const act = openJson(actual);
  if (typeof exp === 'string' && PLACEHOLDER.test(exp.trim())) return comparePlaceholder(exp.trim(), act, keyOf);
  if (Array.isArray(exp)) return compareList(exp, act, keyOf);
  if (isRecord(exp)) return compareRecord(exp, act, keyOf);
  return compareScalar(exp, act);
}

function sumChecked(values: Checked[]): Checked {
  return values.some((v) => v === undefined) ? undefined : values.reduce<number>((a, v) => a + v!, 0);
}

/**
 * A chamada feita é a da escrita: cada argumento, pelo nome, igual ao da escrita depois de normalizar.
 * Uma escrita sem nenhum argumento conferido (só marcadores ainda sem chave) não casa com nada: a
 * comparação por trecho de texto casava `DEMO-1` com `DEMO-12` e "Nova" com "Nova tela".
 */
function matchesCall(tw: TargetWrite, tool: string, input: unknown, keyOf: (marker: string) => string | undefined): boolean {
  if (!tw.call || tw.call.tool !== tool || (tw.status !== 'a-subir' && tw.status !== 'pendente')) return false;
  const checked = compareArg(tw.call.args, input, keyOf);
  return checked !== undefined && checked > 0;
}

function targetOf(manifest: Manifest, tool: string): [string, ManifestTarget] | undefined {
  return Object.entries(manifest.targets).find(([, t]) => tool.startsWith(`mcp__${t.mcpServer}__`));
}

function pick(obj: Record<string, unknown>, ...paths: string[][]): string | undefined {
  for (const path of paths) {
    const value = path.reduce<unknown>((cur, p) => (isRecord(cur) ? cur[p] : undefined), obj);
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

/** A issue lida no `mcp-atlassian`: o objeto simplificado dele ou o formato da API do Jira. */
function sourceRead(name: string, target: ManifestTarget, payload: HookPayload, at: string): SourceRead | undefined {
  const input = isRecord(payload.tool_input) ? payload.tool_input : {};
  const asked = typeof input.issue_key === 'string' ? input.issue_key : undefined;
  if (payload.hook_event_name === 'PostToolUseFailure') return missingRead(name, asked, payload, at);
  const issue = parseObject(unwrapResult(responseText(payload.tool_response)));
  const key = (issue && pick(issue, ['key'])) ?? asked;
  return issue && key ? readFields(issue, { name, key, readAt: at }, target.issueUpdatedField) : undefined;
}

/** A leitura falhou porque a issue não existe mais: o item fica, marcado (edge case da spec). */
function missingRead(name: string, asked: string | undefined, payload: HookPayload, at: string): SourceRead | undefined {
  const error = String(payload.error ?? '');
  return asked && /not found|não encontrad|does not exist|404/i.test(error) ? { name, key: asked, readAt: at, missing: true } : undefined;
}

function readFields(issue: Record<string, unknown>, read: SourceRead, updated: string): SourceRead {
  const fields: [string, string | undefined][] = [
    ['summary', pick(issue, ['summary'], ['fields', 'summary'])],
    ['status', pick(issue, ['status', 'name'], ['status'], ['fields', 'status', 'name'])],
    ['type', pick(issue, ['issue_type', 'name'], ['issuetype', 'name'], ['fields', 'issuetype', 'name'])],
    ['description', pick(issue, ['description'], ['fields', 'description'])],
    ['updated', pick(issue, [updated], ['fields', updated])],
  ];
  for (const [field, value] of fields) if (value !== undefined) (read as Record<string, unknown>)[field] = value;
  return read;
}

/** A chave que a criação devolveu, do projeto do destino. */
function createdKey(target: ManifestTarget, payload: HookPayload): string | undefined {
  const text = unwrapResult(responseText(payload.tool_response));
  const project = target.project.replace(/[^A-Za-z0-9_]/g, '');
  const m = new RegExp(`"key"\\s*:\\s*"(${project}-\\d+)"`).exec(text) ?? new RegExp(`\\b(${project}-\\d+)\\b`).exec(text);
  return m?.[1];
}

/**
 * O resultado de uma escrita. O hook já gastou o aval do board antes da chamada (`reserve`); aqui ele
 * fica usado também quando a pessoa confirmou na conversa, para não liberar outra chamada (FR-028).
 */
function settle(tw: TargetWrite, failed: boolean, reason: string, at: string, key: string | undefined): TargetWrite {
  if (failed) return moveTarget(tw, 'pendente', { reason });
  const sent = moveTarget(tw, 'enviado', { sentAt: at, ...(key ? { key } : {}) });
  return sent.approval ? { ...sent, approval: { ...sent.approval, used: true } } : sent;
}

async function recordWrite(store: BoardStore, name: string, target: ManifestTarget, payload: HookPayload, at: string): Promise<ResultOutcome> {
  const tool = payload.tool_name!;
  const items = await store.listItems<Item>();
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const item of items.sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const index = item.writes.findIndex((w) => {
      const tw = w.targets[name];
      const keyOf = (marker: string) => {
        const id = tw?.call?.placeholders?.[marker];
        return id === undefined ? undefined : byId.get(id)?.keys[name];
      };
      return tw !== undefined && matchesCall(tw, tool, payload.tool_input, keyOf);
    });
    if (index === -1) continue;
    const failed = payload.hook_event_name === 'PostToolUseFailure';
    const key = !failed && item.writes[index]!.op.startsWith('create_') ? createdKey(target, payload) : undefined;
    const reason = failed ? String(payload.error ?? tBoard('board.result.toolFailed')) : '';
    await store.updateItem<Item>(item.id, (current) => {
      const base = current ?? item;
      const writes = base.writes.map((w, i) => (i !== index ? w : { ...w, targets: { ...w.targets, [name]: settle(w.targets[name]!, failed, reason, at, key) } }));
      return { ...base, writes, keys: key ? { ...base.keys, [name]: key } : base.keys };
    });
    if (key) await store.addKeys({ [`${name}:${key}`]: item.id });
    return failed ? { action: 'pendente', item: item.id, target: name, reason } : { action: 'enviado', item: item.id, target: name, ...(key ? { key } : {}) };
  }
  return { action: 'ignorado', why: tBoard('board.result.noMatch', { tool }) };
}

/** Registra no board o resultado de uma ferramenta de destino externo. */
export async function recordResult(store: BoardStore, manifest: Manifest, payload: HookPayload, at = new Date().toISOString()): Promise<ResultOutcome> {
  const tool = String(payload.tool_name ?? '');
  const found = targetOf(manifest, tool);
  if (!found) return { action: 'ignorado', why: tBoard('board.result.notFactoryTarget', { tool }) };
  const [name, target] = found;
  if (tool === target.getIssueTool) {
    if (!target.source) return { action: 'ignorado', why: tBoard('board.result.notSource', { name }) };
    const read = sourceRead(name, target, payload, at);
    if (!read) return { action: 'ignorado', why: tBoard('board.result.noIssue') };
    return { action: 'lido', item: (await recordSourceRead(store, read)).id };
  }
  if (!target.writeTools[tool]) return { action: 'ignorado', why: tBoard('board.result.notWrite', { tool }) };
  return recordWrite(store, name, target, payload, at);
}
