import { tBoard } from '../i18n/board.js';
import { isRecord } from '../tracker/read.js';
import { compareArg, type Match, stampTest } from './compare.js';
import { withDescription } from './delivery.js';
import type { ContainsCommit } from './diff.js';
import { recordForgeResult } from './forge-result.js';
import { moveTarget, recordSourceRead, type Item, type SourceRead, type TargetWrite } from './items.js';
import { type Manifest, type ManifestTarget, trackerTargets } from './manifest.js';
import type { BoardStore } from './store.js';
import { getAdapter } from '../tracker/registry.js';
import type { IssueRead } from '../tracker/adapter.js';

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
  /** The session the call was made in, as the provider gives it to the hook. */
  session_id?: string;
  /** What the factory's hook knows of the session: a copy of another one, a call of a subagent, and the id of the batch it recorded, or ''. */
  factory?: { forked: boolean; subagent: boolean; batch: string };
}

export type ResultOutcome =
  | { action: 'ignored'; why: string }
  | { action: 'read'; item: string }
  /** `review`: the step of a review that went through, with the `id` of its write. */
  | { action: 'pushed'; item: string; target: string; key?: string; review?: { write: string; step: string } }
  | { action: 'pending'; item: string; target: string; reason: string };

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
export function unwrapResult(text: string): string {
  const inner = parseObject(text)?.result;
  if (isRecord(inner)) return JSON.stringify(inner);
  return typeof inner === 'string' ? inner : text;
}

/**
 * A chamada feita é a da escrita: cada argumento, pelo nome, igual ao da escrita depois de normalizar.
 * Uma escrita sem nenhum argumento conferido (só marcadores ainda sem chave) não casa com nada: a
 * comparação por trecho de texto casava `DEMO-1` com `DEMO-12` e "Nova" com "Nova tela".
 */
function matchesCall(tw: TargetWrite, tool: string, input: unknown, match: Match): boolean {
  if (!tw.call || tw.call.tool !== tool || (tw.status !== 'to-push' && tw.status !== 'pending')) return false;
  const checked = compareArg(tw.call.args, input, match);
  return checked !== undefined && checked > 0;
}

function targetOf(manifest: Manifest, tool: string): [string, ManifestTarget] | undefined {
  return Object.entries(trackerTargets(manifest)).find(([, t]) => tool.startsWith(`mcp__${t.mcpServer}__`));
}

/** The issue read at the source, as the target's adapter reads it. */
function sourceRead(manifest: Manifest, name: string, target: ManifestTarget, payload: HookPayload, at: string): SourceRead | undefined {
  const adapter = getAdapter(target.type, manifest.adapters);
  if (!adapter) return undefined;
  const input = isRecord(payload.tool_input) ? payload.tool_input : {};
  const asked = adapter.askedKey(input, target.project, target.repository);
  if (payload.hook_event_name === 'PostToolUseFailure') return missingRead(name, asked, payload, at);
  const issue = parseObject(unwrapResult(responseText(payload.tool_response)));
  const read = issue && adapter.readIssue(input, issue, { project: target.project, states: target.states, issueTypes: target.issueTypes, updatedField: target.issueUpdatedField, ...(target.repository ? { repository: target.repository } : {}) });
  return read ? toSourceRead(name, read, asked, at) : undefined;
}

function toSourceRead(name: string, read: IssueRead, asked: string | undefined, at: string): SourceRead | undefined {
  const key = read.key ?? asked;
  if (!key) return undefined;
  const out: Record<string, unknown> = { name, key, readAt: at };
  for (const field of ['summary', 'status', 'type', 'description', 'updated'] as const) if (read[field] !== undefined) out[field] = read[field];
  return out as SourceRead;
}

/** A leitura falhou porque a issue não existe mais: o item fica, marcado (edge case da spec). */
function missingRead(name: string, asked: string | undefined, payload: HookPayload, at: string): SourceRead | undefined {
  const error = String(payload.error ?? '');
  return asked && /not found|não encontrad|does not exist|404/i.test(error) ? { name, key: asked, readAt: at, missing: true } : undefined;
}

/** A chave que a criação devolveu, do projeto do destino. */
function createdKey(manifest: Manifest, target: ManifestTarget, payload: HookPayload): string | undefined {
  return getAdapter(target.type, manifest.adapters)?.createdKey(unwrapResult(responseText(payload.tool_response)), target.project);
}

/**
 * O resultado de uma escrita. O hook já gastou o aval do board antes da chamada (`reserve`); aqui ele
 * fica usado também quando a pessoa confirmou na conversa, para não liberar outra chamada (FR-028).
 */
function settle(tw: TargetWrite, failed: boolean, reason: string, at: string, key: string | undefined): TargetWrite {
  if (failed) return moveTarget(tw, 'pending', { reason });
  const sent = moveTarget(tw, 'pushed', { sentAt: at, ...(key ? { key } : {}) });
  return sent.approval ? { ...sent, approval: { ...sent.approval, used: true } } : sent;
}

async function recordWrite(store: BoardStore, manifest: Manifest, name: string, target: ManifestTarget, payload: HookPayload, at: string): Promise<ResultOutcome> {
  const tool = payload.tool_name!;
  const items = await store.listItems<Item>();
  const byId = new Map(items.map((i) => [i.id, i]));
  const isStamp = stampTest(target.stampFormat);
  for (const item of items.sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const index = item.writes.findIndex((w) => {
      const tw = w.targets[name];
      const keyOf = (marker: string) => {
        const id = tw?.call?.placeholders?.[marker];
        return id === undefined ? undefined : byId.get(id)?.keys[name];
      };
      return tw !== undefined && matchesCall(tw, tool, payload.tool_input, { keyOf, isStamp });
    });
    if (index === -1) continue;
    const failed = payload.hook_event_name === 'PostToolUseFailure';
    const key = !failed && item.writes[index]!.op.startsWith('create_') ? createdKey(manifest, target, payload) : undefined;
    const reason = failed ? String(payload.error ?? tBoard('board.result.toolFailed')) : '';
    await store.updateItem<Item>(item.id, (current) => {
      const base = current ?? item;
      const writes = base.writes.map((w, i) => (i !== index ? w : { ...w, targets: { ...w.targets, [name]: settle(w.targets[name]!, failed, reason, at, key) } }));
      return withDescription(manifest, { ...base, writes, keys: key ? { ...base.keys, [name]: key } : base.keys });
    });
    if (key) await store.addKeys({ [`${name}:${key}`]: item.id });
    return failed ? { action: 'pending', item: item.id, target: name, reason } : { action: 'pushed', item: item.id, target: name, ...(key ? { key } : {}) };
  }
  return { action: 'ignored', why: tBoard('board.result.noMatch', { tool }) };
}

/** Registra no board o resultado de uma ferramenta de destino externo. */
export async function recordResult(store: BoardStore, manifest: Manifest, payload: HookPayload, at = new Date().toISOString(), contains?: ContainsCommit): Promise<ResultOutcome> {
  const tool = String(payload.tool_name ?? '');
  const forge = await recordForgeResult(store, manifest, payload, at, contains);
  if (forge) return forge;
  const found = targetOf(manifest, tool);
  if (!found) return { action: 'ignored', why: tBoard('board.result.notFactoryTarget', { tool }) };
  const [name, target] = found;
  if (tool === target.getIssueTool) {
    if (!target.source) return { action: 'ignored', why: tBoard('board.result.notSource', { name }) };
    const read = sourceRead(manifest, name, target, payload, at);
    if (!read) return { action: 'ignored', why: tBoard('board.result.noIssue') };
    return { action: 'read', item: (await recordSourceRead(store, read)).id };
  }
  if (!target.writeTools[tool]) return { action: 'ignored', why: tBoard('board.result.notWrite', { tool }) };
  return recordWrite(store, manifest, name, target, payload, at);
}
