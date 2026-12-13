import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { boardCommand, type HookCommand } from '../board/hook-commands.js';
import { boardDir } from '../board/store.js';
import { normalizeText, textHash } from '../lote/normalize.js';

/**
 * O que os hooks da fábrica têm em comum (o antigo `common.ps1`). Os hooks rodam no Node, chamados
 * pelo provedor com `node .claude/factory/hooks.mjs <hook>` em forma exec, igual no Windows, no macOS
 * e no Linux (docs/specs/006-multiplataforma/research.md, R1). Os contratos citados (contracts/hooks.md,
 * FR-*, R*) estão nas specs do workcell.
 *
 * TODO(provedor): os hooks ainda leem a entrada e escrevem a saída no formato do Claude Code
 * (`tool_name`, `agent_id`, `hookSpecificOutput`, `permissionDecision`...). Com um segundo provedor,
 * esse formato vai para um adaptador em `src/provider/`, e o corpo dos hooks fala em termos da fábrica.
 *
 * A entrada do hook, o manifest e o estado são JSON livre, lido com `?.` como o PowerShell lia: um
 * campo que falta é vazio, nunca erro. Por isso o tipo frouxo, só aqui.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = any;

/** O fim do hook: a saída já foi escrita, e o processo termina com 0. */
export class HookExit extends Error {}

/** A entrada e a saída de um hook: o processo de verdade em `main.ts`, e os testes podem trocar. */
export interface HookIO {
  stdin: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  out(text: string): void;
  err(text: string): void;
}

/** Texto de um valor do JSON como o `[string]` do PowerShell: ausente é vazio. */
export const s = (value: unknown): string => (value === undefined || value === null ? '' : Array.isArray(value) ? value.map(s).join(' ') : String(value));

/** Se o valor existe no JSON (nem ausente nem `null`). */
export const has = (value: unknown): boolean => value !== undefined && value !== null;

/** Os itens de um valor que pode ser lista ou um só (o `@(...)` do PowerShell). */
export const list = (value: unknown): Loose[] => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);

export const isRecord = (value: unknown): value is Record<string, Loose> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reserva para quando o manifest não tem o texto: ilegível (um merge ruim, por exemplo), ausente ou
 * antigo. Só o que a pessoa precisa ver mesmo assim, nos dois idiomas, porque sem o manifest não se
 * sabe o da fábrica: a recusa que manda rodar o workcell doctor, o registro de erro e o valor em US$.
 */
const FALLBACK_MESSAGES: Record<string, string> = {
  'hooks.write.hookError':
    'The factory could not check this call (hook error: {error}). Nothing was written. Run workcell doctor. / A fábrica não conseguiu conferir esta chamada (erro no hook: {error}). Nada foi gravado. Rode workcell doctor.',
  'hooks.log': 'workcell, {hook}: {message}',
  'hooks.usd': 'US$ {value}',
};

/**
 * Uma mensagem do hook pela chave, no idioma da fábrica: o workcell apply grava os textos em
 * `manifest.messages`, e aqui só se troca cada `{nome}` pelo valor de mesmo nome. Sem o texto nem
 * reserva, devolve a chave com os valores; nunca falha, porque roda também ao recusar por erro.
 */
export function message(manifest: Loose, key: string, params: Record<string, unknown> = {}): string {
  const own = isRecord(manifest) && isRecord(manifest.messages) ? manifest.messages[key] : undefined;
  const template = typeof own === 'string' ? own : FALLBACK_MESSAGES[key];
  if (template === undefined) {
    const values = Object.keys(params)
      .sort()
      .map((k) => `${k}=${s(params[k])}`);
    return values.length === 0 ? key : `${key} (${values.join(', ')})`;
  }
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(params, name) ? s(params[name]) : whole));
}

export function readJsonFile(path: string): Loose {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8').replace(/^﻿/, ''));
}

export function writeJsonFile(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value), 'utf8');
}

/** A entrada do hook, ou `null` quando veio vazia. */
export function readPayload(io: HookIO): Loose {
  const raw = io.stdin.replace(/^﻿/, '');
  return raw.trim() === '' ? null : JSON.parse(raw);
}

export function projectDir(io: HookIO, payload: Loose): string {
  if (io.env.CLAUDE_PROJECT_DIR) return io.env.CLAUDE_PROJECT_DIR;
  if (payload?.workspace?.project_dir) return s(payload.workspace.project_dir);
  if (payload?.cwd) return s(payload.cwd);
  return io.cwd;
}

export const MANIFEST_PATH = '.claude/factory/manifest.json';
export const readManifest = (project: string): Loose => readJsonFile(join(project, MANIFEST_PATH));

/** O board deste computador (fora do repositório, FR-001), na mesma pasta que o board.mjs abre. */
export const boardPath = (manifest: Loose, env: NodeJS.ProcessEnv): string => boardDir(s(manifest?.board?.dir), env);

/** O destino externo de uma ferramenta MCP, pelo prefixo `mcp__<servidor>__` (manifest v2). */
export function findTarget(manifest: Loose, tool: string): { name: string; target: Loose } | null {
  for (const [name, target] of Object.entries<Loose>(manifest?.targets ?? {})) {
    if (tool.startsWith(`mcp__${s(target?.mcpServer)}__`)) return { name, target };
  }
  return null;
}

/** Um comando do board no mesmo processo; a resposta é sempre um objeto com `ok`. */
export async function invokeBoard(project: string, command: HookCommand, json: string, env: NodeJS.ProcessEnv): Promise<Loose> {
  return boardCommand(command, json, project, { ...env, CLAUDE_PROJECT_DIR: project });
}

/** `factory/local.yaml` lido por linha: "chave: valor" e um nível de recuo ("limits:" e "  enforce:"). */
export function readLocalConfig(path: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!existsSync(path)) return result;
  let parent = '';
  for (const line of readFileSync(path, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const m = /^(\s*)([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const [, indent, key, raw] = m as unknown as [string, string, string, string];
    // Entre aspas, # é parte do valor; sem aspas, começa um comentário.
    const quoted = /^"([^"]*)"/.exec(raw) ?? /^'([^']*)'/.exec(raw);
    const value = quoted ? quoted[1]! : raw.replace(/\s+#.*$/, '');
    if (indent.length === 0) {
      parent = key;
      if (value !== '') result[key] = value;
    } else {
      result[`${parent}.${key}`] = value;
    }
  }
  return result;
}

/** Aplicação dos limites: factory/local.yaml > variável citada em enforce.env > padrão (R4). */
export function isEnforced(manifest: Loose, localConfig: Record<string, string>, env: NodeJS.ProcessEnv): boolean {
  const local = localConfig['limits.enforce'];
  if (local === 'true') return true;
  if (local === 'false') return false;
  const envName = s(manifest?.enforce?.env);
  if (envName) {
    const value = env[envName];
    if (value === 'true') return true;
    if (value === 'false') return false;
  }
  return Boolean(manifest?.enforce?.default);
}

export interface StatePaths {
  state: string;
  cost: string;
}

export function statePaths(project: string, sessionId: unknown): StatePaths {
  const session = s(sessionId).replace(/[^A-Za-z0-9_-]/g, '_') || 'sem-sessao';
  const dir = join(project, '.claude/factory/state');
  return { state: join(dir, `${session}.json`), cost: join(dir, `${session}.cost.json`) };
}

export function sessionCost(costPath: string): number {
  const cost = readJsonFile(costPath);
  return cost === null || cost?.usd === undefined || cost?.usd === null ? 0 : Number(cost.usd);
}

export const formatUsd = (manifest: Loose, value: number): string => message(manifest, 'hooks.usd', { value: value.toFixed(2) });

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export const minutesSince = (startedAt: unknown): number => Math.floor((nowSeconds() - Number(startedAt ?? 0)) / 60);

/** sha256 do texto normalizado: o mesmo que o aval do board guarda (contracts/lote.md#identidade-do-texto). */
export const sha256Hex = textHash;

/** Texto para comparar o que foi gravado com o que o inspetor viu: espaços e quebras não contam. */
export const normalized = (text: string): string => normalizeText(text);

/** Os códigos que o inspetor passa à ferramenta de veredito do board (issue #37). */
export const VERDICT_CODES = ['APPROVED', 'REJECTED'];

/** O tipo do subagente sem o prefixo do plugin ("plugin:factory-inspector-x"). */
export const agentName = (name: unknown): string => s(name).replace(/^[^:]+:/, '');

/** O id do subagente: o prefixo "agent-" (o nome do transcript do subagente) não conta. */
export const agentId = (value: unknown): string => s(value).replace(/^agent-/, '');

/** Uma ferramenta do board pelo nome do servidor no manifest, nunca escrito à mão no hook. */
export const boardTool = (manifest: Loose, name: string): string => `mcp__${s(manifest?.board?.server)}__${name}`;

/**
 * O veredito que o subagente deu nesta corrida da estação, ou `null`. Todo veredito aceito fica em
 * `state.verdicts`, pelo id do subagente (`{ code, at, used }`), até a estação começar de novo.
 */
export function givenVerdict(state: Loose, id: string): Loose {
  if (!state || id === '' || !isRecord(state.verdicts)) return null;
  return state.verdicts[id] ?? null;
}

/**
 * O lote: só o que vem entre <<<LOTE e LOTE>>>. O resto (a issue original, no prompt do inspetor) é
 * contexto. Dois lotes no mesmo texto: devolve o texto todo, que o board recusa, como o parser faz.
 */
export function batchOf(text: string): string {
  const found = [...text.matchAll(/<<<LOTE\s*([\s\S]*?)\s*LOTE>>>/g)];
  if (found.length > 1) return text;
  return found.map((m) => m[1]!).join('\n');
}
