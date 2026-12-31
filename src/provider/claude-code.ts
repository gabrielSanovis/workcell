import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isRecord, looksLikeSecret } from '../config/check.js';
import { FACTORY_PATH_MARK, RECORD_BATCH } from '../generate/hooks.js';
import { SETTINGS } from '../generate/settings-path.js';
import { compareVersions, parseVersion, type Version } from '../config/semver.js';
import { t } from '../i18n/index.js';
import { BOARD_SERVER } from '../board/config.js';
import { REPO_SERVER } from '../repository/names.js';
import { mcpToolName } from '../tracker/adapter.js';
import { FIND_RUNNER, POWERSHELL_RUNNERS, UNIX_RUNNERS, WINDOWS_RUNNERS } from '../util/shell-runners.js';
import type { HookProbe, McpServerConfig, ProviderAdapter } from './adapter.js';
import { GUARD_FILES } from './claude-code-guard-files.js';
import { headlessResult, headlessRun } from './claude-code-headless.js';
import { EDIT_TOOLS, editedFile, SHELL_TOOLS, shellCommand, shellTextRules, variableRules, withoutVariablesLine, withShellCommand } from './claude-code-shell.js';
import { scopeCommand, scopeGap, scopeSettings } from './claude-code-scope.js';
import { isCopy, personMessage, userHome } from './claude-code-transcript.js';

/** The hooks' `onFailure: block` (https://code.claude.com/docs/en/hooks) exists from 2.1.295 on. */
const FAIL_CLOSED_SINCE: Version = parseVersion('2.1.295')!;

/**
 * What a run without a person stands on (https://code.claude.com/docs/en/changelog): before 2.1.314 a settings
 * file left out by `--setting-sources` still gave some settings, and a command of Monitor did not run the hooks.
 */
const HEADLESS_SINCE: Version = parseVersion('2.1.314')!;

interface Hook {
  type?: unknown;
  command?: unknown;
  args?: unknown;
}

interface HookEntry {
  matcher?: unknown;
  hooks?: unknown;
}

/** Matcher do Claude Code: vazio ou `*` pega tudo; senão, expressão regular sobre o nome inteiro. */
function covers(matcher: unknown, tool: string): boolean {
  if (matcher === undefined || matcher === '' || matcher === '*') return true;
  if (typeof matcher !== 'string') return false;
  try {
    return new RegExp(`^(?:${matcher})$`).test(tool);
  } catch {
    return false;
  }
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    const json: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return isRecord(json) ? json : null;
  } catch {
    return null;
  }
}

function readSettings(dir: string): Record<string, unknown> | null {
  return readJson(join(dir, SETTINGS));
}

const PROJECT_SERVERS = '.mcp.json';
const USER_SERVERS = '.claude.json';

function sameFolder(a: string, b: string): boolean {
  const [x, y] = [resolve(a), resolve(b)];
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** The server `name` of a configuration that has `mcpServers`. */
function serverIn(config: unknown, name: string): Record<string, unknown> | undefined {
  const servers = isRecord(config) ? config.mcpServers : undefined;
  const server = isRecord(servers) && Object.hasOwn(servers, name) ? servers[name] : undefined;
  return isRecord(server) ? server : undefined;
}

/** The server's entry, by Claude Code's precedence: this project's local scope, `.mcp.json`, then the user's. */
function serverEntry(dir: string, name: string, env: NodeJS.ProcessEnv): { where: string; server: Record<string, unknown> } | undefined {
  const user = readJson(join(userHome(env), USER_SERVERS));
  const local = isRecord(user?.projects) ? Object.entries(user.projects).find(([path]) => sameFolder(path, dir))?.[1] : undefined;
  const scopes: [string, unknown][] = [
    [`~/${USER_SERVERS}`, local],
    [PROJECT_SERVERS, readJson(join(dir, PROJECT_SERVERS))],
    [`~/${USER_SERVERS}`, user],
  ];
  return scopes.flatMap(([where, config]) => {
    const server = serverIn(config, name);
    return server ? [{ where, server }] : [];
  })[0];
}

/**
 * The credential variables Claude Code never fills in toward a remote server, set or not
 * (https://code.claude.com/docs/en/mcp.md, "Credential variables that read as empty"). The page gives
 * examples, not the whole list: these are the ones it names, and `MAY_READ_AS_EMPTY` is what it describes.
 */
const READS_AS_EMPTY = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK', 'HTTPS_PROXY', 'NPM_TOKEN'];
const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL/;
const MAY_READ_AS_EMPTY = /^(?:HTTP_PROXY|ALL_PROXY|(?:ANTHROPIC|CLAUDE|AWS|AZURE|GOOGLE|GCP|GCLOUD|CLOUDSDK|VERTEX|NPM)_.*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL).*)$/;

/**
 * The credential scrub (https://code.claude.com/docs/en/env-vars.md) goes by the look of the name or of
 * the value, and leaves these in place. It was also seen emptying the headers of remote servers (2.1.354).
 */
const SCRUB = 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB';
const SCRUB_KEEPS = ['GITHUB_TOKEN', 'GH_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'];

/** Whether a session has the scrub on: by the environment, or by the `env` of a settings file. */
function scrubOn(dir: string, env: NodeJS.ProcessEnv): boolean {
  const files = [join(dir, SETTINGS), join(dir, '.claude/settings.local.json'), join(userHome(env), '.claude/settings.json')];
  const fromFiles = files.map((file) => readJson(file)?.env).map((vars) => (isRecord(vars) ? vars[SCRUB] : undefined));
  return [env[SCRUB], ...fromFiles].some((value) => value !== undefined && !['', '0', 'false'].includes(String(value).toLowerCase()));
}

/** The variables a session would send empty, with what to do about it. */
function withheld(dir: string, variables: string[], env: NodeJS.ProcessEnv): McpServerConfig['withheld'] {
  const matching = (test: (name: string) => boolean) => variables.filter((name) => test(name.toUpperCase())).join(', ');
  const certain = matching((name) => READS_AS_EMPTY.includes(name));
  if (certain) return { certain: true, reason: t('provider.claudeCode.readsAsEmpty', { names: certain }) };
  const likely = matching((name) => MAY_READ_AS_EMPTY.test(name));
  if (likely) return { certain: false, reason: t('provider.claudeCode.mayReadAsEmpty', { names: likely }) };
  const scrubbed = scrubOn(dir, env) ? matching((name) => !SCRUB_KEEPS.includes(name) && (CREDENTIAL_NAME.test(name) || looksLikeSecret(env[name] ?? ''))) : '';
  return scrubbed ? { certain: false, reason: t('provider.claudeCode.scrubbed', { names: scrubbed, scrub: SCRUB, keeps: SCRUB_KEEPS[0]! }) } : undefined;
}

/** `${VAR}` and `${VAR:-default}` as Claude Code fills them (a variable set to an empty text stays empty); the values, the names used and the names not set are kept apart. */
function expander(env: NodeJS.ProcessEnv): { expand: (text: string) => string; values: string[]; variables: string[]; missing: string[] } {
  const values: string[] = [];
  const variables: string[] = [];
  const missing: string[] = [];
  const expand = (text: string): string =>
    text.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name: string, fallback?: string) => {
      const value = env[name] ?? fallback;
      variables.push(name);
      if (!value) missing.push(name);
      else values.push(value);
      return value ?? '';
    });
  return { expand, values, variables, missing };
}

/** The header values in the forms an error message may repeat them: whole, and without the scheme (`Bearer`). */
function headerSecrets(headers: Record<string, string>): string[] {
  return Object.values(headers).flatMap((v) => [v, v.trim(), v.trim().split(/\s+/).at(-1) ?? '']);
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** What of an address may be a key written in it: the parameters, the user and password, and a path part that looks like one. */
function urlSecrets(address: string): string[] {
  const url = URL.parse(address);
  if (!url) return [];
  const path = url.pathname.split('/').map(decoded).filter(looksLikeSecret);
  return [...url.searchParams.values(), decoded(url.username), decoded(url.password), ...path];
}

/** The name of a header or of an address parameter that carries a key (`Authorization`, `X-Api-Key`, `?token=`). */
const KEY_NAME = /auth|key|token|secret/i;

function namesKey(address: string, headers: Record<string, string>): boolean {
  return [...Object.keys(headers), ...(URL.parse(address)?.searchParams.keys() ?? [])].some((name) => KEY_NAME.test(name));
}

/** A remote server with static headers; one of another kind (a command, SSE, a headers helper) is not opened by the doctor. */
function serverConfig(dir: string, where: string, server: Record<string, unknown>, env: NodeJS.ProcessEnv): McpServerConfig {
  const isHttp = (server.type === 'http' || server.type === 'streamable-http') && typeof server.url === 'string' && server.headersHelper === undefined;
  if (!isHttp) return { where, hasKey: false, variables: [], missing: [], secrets: [] };
  const { expand, values, variables, missing } = expander(env);
  const url = expand(server.url as string);
  const headers = Object.fromEntries(Object.entries(isRecord(server.headers) ? server.headers : {}).map(([k, v]) => [k, expand(String(v))]));
  const secrets = [...new Set([...values, ...values.map((v) => v.trim()), ...headerSecrets(headers), ...urlSecrets(url)])].filter(Boolean);
  const held = withheld(dir, variables, env);
  return { where, http: { url, headers }, hasKey: namesKey(url, headers), variables, missing, secrets, ...(held ? { withheld: held } : {}) };
}

/** The factory entry of an event, in order, among those the matcher catches. */
function factoryHook(dir: string, event: string, matches: (matcher: unknown) => boolean): Hook | undefined {
  const hooks = readSettings(dir)?.hooks;
  const entries = isRecord(hooks) ? hooks[event] : undefined;
  if (!Array.isArray(entries)) return undefined;
  return (entries as unknown[])
    .filter((e): e is HookEntry => isRecord(e) && matches(e.matcher))
    .flatMap((e) => (Array.isArray(e.hooks) ? (e.hooks as unknown[]) : []))
    .find((h): h is Hook => isRecord(h) && JSON.stringify(h).includes(FACTORY_PATH_MARK));
}

const projectServer = (dir: string, name: string): Record<string, unknown> | undefined => serverIn(readJson(join(dir, PROJECT_SERVERS)), name);

/**
 * The tools the factory's hook has to see in a run, the same that `apply` writes in its matcher: every tool of the
 * servers of the run, of the board's only the record of a batch, and in a plant with a forge the shells and the edits.
 */
function guardedTools(dir: string, servers: readonly string[]): string[] {
  const ofServers = servers.filter((name) => name !== BOARD_SERVER).map((name) => mcpToolName(name.replace(/[^\w-]/g, '_'), 'any'));
  return [RECORD_BATCH, ...ofServers, ...(projectServer(dir, REPO_SERVER) ? [...SHELL_TOOLS, ...EDIT_TOOLS] : [])];
}

/** Whether a run in `dir` would go through the factory's hooks at its start and before each tool they guard. */
function hasFactoryHooks(dir: string, servers: readonly string[]): boolean {
  if (readSettings(dir)?.disableAllHooks || !factoryHook(dir, 'SessionStart', (matcher) => covers(matcher, 'startup'))) return false;
  return guardedTools(dir, servers).every((tool) => factoryHook(dir, 'PreToolUse', (matcher) => covers(matcher, tool)) !== undefined);
}

/** The hook in exec form, with the project folder in place of `${CLAUDE_PROJECT_DIR}`, and the input. */
function probe(hook: Hook | undefined, dir: string, input: Record<string, unknown>): HookProbe | null {
  if (!hook || typeof hook.command !== 'string' || !Array.isArray(hook.args)) return null;
  const expand = (text: string): string => text.replaceAll('${CLAUDE_PROJECT_DIR}', dir);
  return { command: expand(hook.command), args: (hook.args as unknown[]).map((a) => expand(String(a))), input: JSON.stringify(input) };
}

/**
 * Programs that run the command they get as arguments (`bash -c "gh issue ..."`, `cmd /c gh issue ...`),
 * as the start of a rule, by name and by path. Claude Code does not look inside them. The names
 * come from the list shared with the shell guard, which is closed: one not in it (`docker exec`, `ssh`,
 * `node -e`) passes, a limit of a defense by text.
 */
const RUNNERS = [
  ...Object.keys(UNIX_RUNNERS).flatMap((n) => [`${n} `, `*/${n} `]),
  ...Object.keys(WINDOWS_RUNNERS).flatMap((n) => [n, `${n}.exe`].flatMap((p) => [`${p} `, `*\\${p} `, `*/${p} `])),
  ...Object.keys(POWERSHELL_RUNNERS).map((n) => `${n} `),
  'npx.cmd ',
  `${FIND_RUNNER.program} *${FIND_RUNNER.option}`,
].filter((form, i, all) => all.indexOf(form) === i);

/**
 * How a program is named by its path: from the root, the home, this or the parent folder (directly or
 * under a subfolder, so `./scripts/lint.sh "gh issue"` is not `./gh issue`), or a Windows drive.
 */
const PATHS = ['/*/', '~/*/', './', './*/', '../', '../*/', '.\\', '.\\*\\', '..\\', '..\\*\\', '*:/*/', '*:\\*\\'];

/**
 * The forms of a command the deny rules cover, each with and without `.exe`: the program itself, the
 * program by its path, also quoted (`"C:\Program Files\GitHub CLI\gh.exe" issue`), and a program that runs it.
 * Claude Code compares each subcommand on its own (after `;`, `&` and `|`, inside `$(...)`), without the
 * variables and wrappers before it, so a rule starts at the program: a text that only quotes the
 * command (`git commit -m "deny gh issue"`) does not match.
 */
function commandForms(command: string): string[] {
  const [program = '', ...rest] = command.split(' ');
  const tail = rest.length ? ` ${rest.join(' ')}` : '';
  return [program, `${program}.exe`].flatMap((p) => [
    `${p}${tail}*`,
    ...PATHS.map((path) => `${path}${p}${tail}*`),
    ...['"', "'"].map((quote) => `*${p}${quote}${tail}*`),
    ...RUNNERS.map((runner) => `${runner}*${p}${tail}*`),
  ]);
}

/** O Claude Code: hooks no `.claude/settings.json`, na forma exec (`command` e `args`). */
export const claudeCode: ProviderAdapter = {
  settingsFile: SETTINGS,

  guardFiles: GUARD_FILES,

  shellTools: SHELL_TOOLS,
  editTools: EDIT_TOOLS,
  shellTextRules,
  shellCommand,
  withShellCommand,
  editedFile,
  withoutVariablesLine,
  variableRules,

  agentFile: (name) => `.claude/agents/${name}.md`,

  shellDenyRules: (commands) => ['Bash', 'PowerShell'].flatMap((tool) => commands.flatMap(commandForms).map((form) => `${tool}(${form})`)),

  toolHookProbe(dir, tool, session) {
    const hook = factoryHook(dir, 'PreToolUse', (matcher) => covers(matcher, tool));
    return probe(hook, dir, { session_id: session, hook_event_name: 'PreToolUse', cwd: dir, tool_name: tool, tool_input: {} });
  },

  sessionHookProbe(dir, session) {
    const hook = factoryHook(dir, 'SessionStart', (matcher) => covers(matcher, 'startup'));
    return probe(hook, dir, { session_id: session, hook_event_name: 'SessionStart', cwd: dir, source: 'startup' });
  },

  /**
   * Recusa é a saída 0 com `permissionDecision: deny` ou a saída 2 (erro que bloqueia). Qualquer
   * outra saída (1, por exemplo) é erro que não bloqueia: a ferramenta roda, diga o JSON o que disser.
   */
  refused({ status, stdout }) {
    if (status === 2) return true;
    if (status !== 0) return false;
    try {
      const out: unknown = JSON.parse(stdout);
      return isRecord(out) && isRecord(out.hookSpecificOutput) && out.hookSpecificOutput.permissionDecision === 'deny';
    } catch {
      return false;
    }
  },

  mcpServer(dir, name, env) {
    const entry = serverEntry(dir, name, env);
    return entry && serverConfig(dir, entry.where, entry.server, env);
  },

  personMessage,
  isCopy,
  scopeSettings,
  scopeCommand,
  scopeGap,

  versionCommand: { command: 'claude', args: ['--version'] },
  versionGap(output) {
    const version = parseVersion(/\b\d+\.\d+\.\d+\b/.exec(output)?.[0] ?? '');
    if (!version || compareVersions(version, FAIL_CLOSED_SINCE) >= 0) return null;
    return t('provider.claudeCode.failsOpen', { version: version.join('.'), minimum: FAIL_CLOSED_SINCE.join('.') });
  },

  headlessRun(request) {
    if (request.tools !== 'bench' && !hasFactoryHooks(request.dir, request.servers)) return { refused: 'hooks-missing' };
    return headlessRun(request, { settings: readSettings(request.dir) ?? {}, serverOf: (name) => projectServer(request.dir, name) });
  },
  headlessResult,
  headlessGap(output) {
    const version = parseVersion(/\b\d+\.\d+\.\d+\b/.exec(output)?.[0] ?? '');
    const minimum = HEADLESS_SINCE.join('.');
    if (!version) return t('provider.claudeCode.versionUnknown', { minimum });
    return compareVersions(version, HEADLESS_SINCE) >= 0 ? null : t('provider.claudeCode.notHeadless', { version: version.join('.'), minimum });
  },
};
