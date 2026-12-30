/**
 * Claude Code without a person: the call that starts it and what its output says (spec 010, research R5).
 * Flags and fields: https://code.claude.com/docs/en/cli-reference, /headless and /agent-sdk/typescript
 * (SDKResultMessage), read on 2026-12-30.
 */
import { resolve, sep } from 'node:path';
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

/** Outside Windows a `\` is part of a name, and `rulePath` would name another folder. */
const isClosable = (path: string): boolean => !PATTERN.test(path) && (sep === '\\' || !path.includes('\\'));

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

/**
 * What a project may say of the sandbox in a run with a shell: the keys that only close it, and the four `--settings`
 * decides. The lists of every source add up (https://code.claude.com/docs/en/settings-reference, "Sandbox settings"),
 * so one that opens it (`excludedCommands`, `allowWrite`, `allowedDomains`) cannot be undone here. A key that is not in
 * the list, such as one of a later version, counts as one that opens.
 */
const CLOSING = new Set(
  ['enabled', 'failIfUnavailable', 'allowUnsandboxedCommands', 'autoAllowBashIfSandboxed', 'credentials']
    .concat(['filesystem.denyRead', 'filesystem.denyWrite', 'network.deniedDomains', 'network.strictAllowlist']),
);

/** An allow rule the sandbox takes as its own: a host, or a path to write outside the folder. */
const OPENING_RULE = /^WebFetch\(domain:|^(?:Edit|Write|NotebookEdit)\((?:~|\/\/|[A-Za-z]:|(?:.*[\\/])?\.\.(?:[\\/]|\)))/;

const isEmpty = (value: unknown): boolean => value === undefined || (Array.isArray(value) && value.length === 0);

/** Whether the project's settings let a command out of the sandbox of the run. */
function opensSandbox({ sandbox, permissions }: Record<string, unknown>): boolean {
  if (sandbox !== undefined && !isRecord(sandbox)) return true;
  const keys = Object.entries(sandbox ?? {}).flatMap(([key, value]) =>
    (key === 'filesystem' || key === 'network') && isRecord(value) ? Object.entries(value).map(([name, inner]) => [`${key}.${name}`, inner] as const) : [[key, value] as const],
  );
  if (keys.some(([key, value]) => !CLOSING.has(key) && !isEmpty(value))) return true;
  const { allow, additionalDirectories } = isRecord(permissions) ? permissions : {};
  return !isEmpty(additionalDirectories) || (Array.isArray(allow) && allow.some((rule) => OPENING_RULE.test(String(rule))));
}

/** What the run takes from the project's configuration. */
export interface ProjectSettings {
  settings: Record<string, unknown>;
  serverOf: (name: string) => unknown;
}

function shellRefusal({ shell, tools }: UnattendedRequest, settings: Record<string, unknown>): HeadlessRefusal | undefined {
  if (shell === 'none') return undefined;
  if (tools === 'push') return { refused: 'push-with-shell' };
  if (process.platform === 'win32') return { refused: 'sandbox-unavailable' };
  return opensSandbox(settings) ? { refused: 'sandbox-widened' } : undefined;
}

function unattendedArgs(request: UnattendedRequest, { settings, serverOf }: ProjectSettings): string[] | HeadlessRefusal {
  const { dir, session, usd, tools } = request;
  if (!(usd > 0 && Number.isFinite(usd))) return { refused: 'no-limit' };
  const refusal = shellRefusal(request, settings);
  if (refusal) return refusal;
  const servers = request.servers.map((name) => [name, serverOf(name)] as const);
  if (servers.some(([, server]) => server === undefined)) return { refused: 'server-missing' };
  const [hidden, readOnly] = [request.hidden, request.readOnly].map((paths) => paths.map((path) => resolve(dir, path))) as [string[], string[]];
  if (![...hidden, ...readOnly].every(isClosable)) return { refused: 'path-not-closable' };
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

/** Never `--bare`, which skips the hooks, nor `bypassPermissions`. */
export function headlessRun(request: HeadlessRequest, project: ProjectSettings): HeadlessCommand | HeadlessRefusal {
  const rest = request.tools === 'bench' ? benchArgs(request) : unattendedArgs(request, project);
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
