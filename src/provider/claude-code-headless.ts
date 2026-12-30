/**
 * Claude Code without a person: the call that starts it and what its output says (spec 010, research R5).
 * Flags and fields: https://code.claude.com/docs/en/cli-reference, /headless and /agent-sdk/typescript
 * (SDKResultMessage), read on 2026-12-30.
 */
import { resolve } from 'node:path';
import { isRecord } from '../config/check.js';
import { t } from '../i18n/index.js';
import type { HeadlessCommand, HeadlessRefusal, HeadlessRequest, HeadlessResult, UnattendedRequest } from './adapter.js';
import { SHELL_TOOLS } from './claude-code-shell.js';

const COMMAND = 'claude';

/** The bench: a throwaway folder with no server and no factory hook, whose file edits need no approval. */
function benchArgs({ allow, deny }: HeadlessRequest): string[] {
  return ['--strict-mcp-config', '--permission-mode', 'acceptEdits', ...(allow.length ? ['--allowedTools', allow.join(',')] : []), '--disallowedTools', deny.join(',')];
}

/** Characters a rule or the sandbox would read as a pattern: a path with one could end up not closed. */
const PATTERN = /[*?[\]()]/;

/** An absolute path as a rule wants it: `//` and the POSIX form, also on Windows (`//c/Users`). */
const rulePath = (path: string): string => `/${path.replaceAll('\\', '/').replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`)}`;

/** `tool` closed for a file, or for a folder and what is in it. */
const closed = (tool: string, paths: string[]): string[] => paths.map(rulePath).flatMap((path) => [`${tool}(${path})`, `${tool}(${path}/**)`]);

/**
 * The settings of one run. The rules go here and not in a flag, which splits them at the commas. A rule
 * for `Edit` holds for every tool that changes a file, and one for `Read` for every tool that reads it.
 */
function runSettings(request: UnattendedRequest, hidden: string[], readOnly: string[]): Record<string, unknown> {
  const { shell, allow, deny } = request;
  const tools = shell === 'none' ? SHELL_TOOLS : ['PowerShell'];
  const permissions = { allow, deny: [...deny, ...tools, ...closed('Read', hidden), ...closed('Edit', [...hidden, ...readOnly])] };
  if (shell === 'none') return { permissions };
  const sandbox = {
    enabled: true,
    // Without these two, a command runs outside the sandbox when it cannot start, or when the agent asks.
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: false,
    filesystem: { denyRead: hidden, denyWrite: [...hidden, ...readOnly] },
    network: { allowedDomains: shell.hosts },
  };
  return { permissions, sandbox };
}

function unattendedArgs(request: UnattendedRequest, serverOf: (name: string) => unknown): string[] | HeadlessRefusal {
  const { dir, session, usd, tools, shell } = request;
  if (!(usd > 0 && Number.isFinite(usd))) return { refused: 'no-limit' };
  if (shell !== 'none' && tools === 'push') return { refused: 'push-with-shell' };
  if (shell !== 'none' && process.platform === 'win32') return { refused: 'sandbox-unavailable' };
  const servers = request.servers.map((name) => [name, serverOf(name)] as const);
  if (servers.some(([, server]) => server === undefined)) return { refused: 'server-missing' };
  const [hidden, readOnly] = [request.hidden, request.readOnly].map((paths) => paths.map((path) => resolve(dir, path))) as [string[], string[]];
  if ([...hidden, ...readOnly].some((path) => PATTERN.test(path))) return { refused: 'path-not-closable' };
  return [
    '--session-id',
    session,
    '--max-budget-usd',
    String(usd),
    '--permission-mode',
    'dontAsk',
    '--setting-sources',
    'project',
    '--settings',
    JSON.stringify(runSettings(request, hidden, readOnly)),
    '--strict-mcp-config',
    '--mcp-config',
    JSON.stringify({ mcpServers: Object.fromEntries(servers) }),
    // The only built-in tool of a push run: the one that finds the tools of the MCP servers.
    ...(tools === 'push' ? ['--tools', 'ToolSearch'] : []),
  ];
}

/** Never `--bare`, which skips the hooks, nor `bypassPermissions`. `serverOf` reads the project's servers. */
export function headlessRun(request: HeadlessRequest, serverOf: (name: string) => unknown): HeadlessCommand | HeadlessRefusal {
  const rest = request.tools === 'bench' ? benchArgs(request) : unattendedArgs(request, serverOf);
  if (!Array.isArray(rest)) return rest;
  const args = ['-p', '--output-format', 'json', '--model', request.model, '--effort', request.effort, ...rest];
  return { command: COMMAND, args, env: request.env, input: request.prompt };
}

/** The plan's allowance ended (https://code.claude.com/docs/en/errors); a spending limit has another text. */
const USAGE_LIMIT = /^You.ve hit your \w+ limit\b/;

function errorReason(out: Record<string, unknown>, detail: string): 'budget' | 'usage-limit' | 'failed' {
  if (out.subtype === 'error_max_budget_usd') return 'budget';
  return out.api_error_status === 429 || USAGE_LIMIT.test(detail) ? 'usage-limit' : 'failed';
}

/** The refused calls by the tool's name; one the adapter cannot read still counts. */
function deniedTools(denials: unknown): string[] {
  return Array.isArray(denials) ? denials.map((d: unknown) => (isRecord(d) && typeof d.tool_name === 'string' ? d.tool_name : '?')) : [];
}

const unreadable = (detail: string): HeadlessResult => ({ text: '', denied: [], error: { reason: 'unreadable', detail } });

/** Only an output that says it is a success is one. */
function readResult(out: Record<string, unknown>): HeadlessResult {
  const { result, total_cost_usd: cost } = out;
  const text = typeof result === 'string' ? result : '';
  const read = { text, ...(typeof cost === 'number' && cost >= 0 ? { costUsd: cost } : {}), denied: deniedTools(out.permission_denials) };
  if (out.is_error === false && out.subtype === 'success' && typeof result === 'string') return read;
  const detail = text || (Array.isArray(out.errors) ? out.errors.map(String).join('; ') : '');
  return { ...read, error: { reason: errorReason(out, detail), detail } };
}

export function headlessResult(output: string): HeadlessResult {
  try {
    const out: unknown = JSON.parse(output);
    return isRecord(out) && out.type === 'result' ? readResult(out) : unreadable(t('provider.claudeCode.notAResult'));
  } catch (e) {
    return unreadable((e as Error).message);
  }
}
