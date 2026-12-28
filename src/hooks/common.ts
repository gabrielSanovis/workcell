import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { boardCommand, type HookCommand } from '../board/hook-commands.js';
import { boardDir } from '../board/store.js';
import { normalizeText, textHash } from '../lote/normalize.js';

/**
 * What the factory hooks share (formerly `common.ps1`). The hooks run on Node, called by the provider
 * with `node .claude/factory/hooks.mjs <hook>` in exec form, the same on Windows, macOS, and Linux
 * (docs/specs/006-multiplataforma/research.md, R1). The contracts cited here (contracts/hooks.md,
 * FR-*, R*) are in the workcell specs.
 *
 * TODO(provedor): the hooks still read their input and write their output in Claude Code's format
 * (`tool_name`, `agent_id`, `hookSpecificOutput`, `permissionDecision`...). With a second provider,
 * that format moves to an adapter in `src/provider/`, and the hook bodies speak in factory terms.
 *
 * The hook input, the manifest, and the state are free-form JSON, read with `?.` the way PowerShell
 * read them: a missing field is empty, never an error. Hence the loose type, only here.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Loose = any;

/** The end of the hook: the output is already written, and the process exits with 0. */
export class HookExit extends Error {}

/** A hook's input and output: the real process in `main.ts`; tests can swap it. */
export interface HookIO {
  stdin: string;
  env: NodeJS.ProcessEnv;
  cwd: string;
  out(text: string): void;
  err(text: string): void;
}

/** A JSON value as text, like PowerShell's `[string]`: missing is empty. */
export const s = (value: unknown): string => (value === undefined || value === null ? '' : Array.isArray(value) ? value.map(s).join(' ') : String(value));

/** Whether the value is present in the JSON (neither missing nor `null`). */
export const has = (value: unknown): boolean => value !== undefined && value !== null;

/** The items of a value that may be a list or a single one (PowerShell's `@(...)`). */
export const list = (value: unknown): Loose[] => (value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]);

export const isRecord = (value: unknown): value is Record<string, Loose> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Fallback for when the manifest lacks the text: unreadable (a bad merge, for example), missing, or
 * old. Only what the person must see anyway, in both languages, because without the manifest the
 * factory's language is unknown: the refusal that says to run workcell doctor, the error log line, and
 * the US$ amount.
 */
const FALLBACK_MESSAGES: Record<string, string> = {
  'hooks.write.hookError':
    'The factory could not check this call (hook error: {error}). Nothing was written. Run workcell doctor. / A fábrica não conseguiu conferir esta chamada (erro no hook: {error}). Nada foi gravado. Rode workcell doctor.',
  'hooks.log': 'workcell, {hook}: {message}',
  'hooks.usd': 'US$ {value}',
};

/**
 * A hook message by key, in the factory's language: workcell apply writes the texts to
 * `manifest.messages`, and here each `{name}` is only replaced by the value of the same name. Without
 * the text or a fallback, returns the key with the values; never throws, because it also runs while
 * refusing on an error.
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

/** The hook input, or `null` when it came empty. */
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

/** This computer's board (outside the repository, FR-001), in the same folder board.mjs opens. */
export const boardPath = (manifest: Loose, env: NodeJS.ProcessEnv): string => boardDir(s(manifest?.board?.dir), env);

/** The external target of an MCP tool, by the `mcp__<server>__` prefix (manifest v2); the engine's git server is of the forge. */
export function findTarget(manifest: Loose, tool: string): { name: string; target: Loose } | null {
  for (const [name, target] of Object.entries<Loose>(manifest?.targets ?? {})) {
    if ([target?.mcpServer, target?.gitServer].some((server) => has(server) && tool.startsWith(`mcp__${s(server)}__`))) return { name, target };
  }
  return null;
}

/** A board command in the same process; the answer is always an object with `ok`. */
export async function invokeBoard(project: string, command: HookCommand, json: string, env: NodeJS.ProcessEnv): Promise<Loose> {
  return boardCommand(command, json, project, { ...env, CLAUDE_PROJECT_DIR: project });
}

/** `factory/local.yaml` read line by line: "key: value" and one indentation level ("limits:" and "  enforce:"). */
export function readLocalConfig(path: string): Record<string, string> {
  const result: Record<string, string> = {};
  if (!existsSync(path)) return result;
  let parent = '';
  for (const line of readFileSync(path, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const m = /^(\s*)([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    const [, indent, key, raw] = m as unknown as [string, string, string, string];
    // Inside quotes, # is part of the value; without quotes, it starts a comment.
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

/** Whether the limits apply: factory/local.yaml > the variable named in enforce.env > the default (R4). */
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
  /** What the person answered in this session about the reviews by steps (spec 009, `review-answers.ts`). */
  reviews: string;
  /** There when the session is a copy of another conversation (spec 009, contracts/merge.md#another-session). */
  forked: string;
}

export function statePaths(project: string, sessionId: unknown): StatePaths {
  const session = s(sessionId).replace(/[^A-Za-z0-9_-]/g, '_') || 'no-session';
  const dir = join(project, '.claude/factory/state');
  return { state: join(dir, `${session}.json`), cost: join(dir, `${session}.cost.json`), reviews: join(dir, `${session}.reviews.json`), forked: join(dir, `${session}.forked.json`) };
}

export function sessionCost(costPath: string): number {
  const cost = readJsonFile(costPath);
  return cost === null || cost?.usd === undefined || cost?.usd === null ? 0 : Number(cost.usd);
}

export const formatUsd = (manifest: Loose, value: number): string => message(manifest, 'hooks.usd', { value: value.toFixed(2) });

export const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export const minutesSince = (startedAt: unknown): number => Math.floor((nowSeconds() - Number(startedAt ?? 0)) / 60);

/** sha256 of the normalized text: what the board approval stores (contracts/lote.md#identidade-do-texto). */
export const sha256Hex = textHash;

/** Text to compare what was written with what the inspector saw: whitespace and line breaks do not count. */
export const normalized = (text: string): string => normalizeText(text);

/** The codes the inspector passes to the board's verdict tool (issue #37). */
export const VERDICT_CODES = ['APPROVED', 'REJECTED'];

/** The subagent type without the plugin prefix ("plugin:factory-inspector-x"). */
export const agentName = (name: unknown): string => s(name).replace(/^[^:]+:/, '');

/** The subagent id: the "agent-" prefix (the subagent transcript name) does not count. */
export const agentId = (value: unknown): string => s(value).replace(/^agent-/, '');

/** A board tool by the server name in the manifest, never hand-written in the hook. */
export const boardTool = (manifest: Loose, name: string): string => `mcp__${s(manifest?.board?.server)}__${name}`;

/**
 * The verdict the subagent gave in this run of the station, or `null`. Every accepted verdict stays in
 * `state.verdicts`, by subagent id (`{ code, at, used }`), until the station starts again.
 */
export function givenVerdict(state: Loose, id: string): Loose {
  if (!state || id === '' || !isRecord(state.verdicts)) return null;
  return state.verdicts[id] ?? null;
}

/**
 * The batch: only what comes between <<<LOTE and LOTE>>>. The rest (the original issue, in the
 * inspector's prompt) is context. Two batches in one text: returns the whole text, which the board
 * refuses, as the parser does.
 */
export function batchOf(text: string): string {
  const found = [...text.matchAll(/<<<LOTE\s*([\s\S]*?)\s*LOTE>>>/g)];
  if (found.length > 1) return text;
  return found.map((m) => m[1]!).join('\n');
}
