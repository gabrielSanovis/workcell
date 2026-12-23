import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '../config/check.js';
import { FACTORY_PATH_MARK } from '../generate/hooks.js';
import { SETTINGS } from '../generate/settings-path.js';
import { compareVersions, parseVersion, type Version } from '../config/semver.js';
import { t } from '../i18n/index.js';
import type { HookProbe, ProviderAdapter } from './adapter.js';

/** The hooks' `onFailure: block` (https://code.claude.com/docs/en/hooks) exists from 2.1.295 on. */
const FAIL_CLOSED_SINCE: Version = parseVersion('2.1.295')!;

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

function readSettings(dir: string): Record<string, unknown> | null {
  try {
    const settings: unknown = JSON.parse(readFileSync(join(dir, SETTINGS), 'utf8'));
    return isRecord(settings) ? settings : null;
  } catch {
    return null;
  }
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

/** The hook in exec form, with the project folder in place of `${CLAUDE_PROJECT_DIR}`, and the input. */
function probe(hook: Hook | undefined, dir: string, input: Record<string, unknown>): HookProbe | null {
  if (!hook || typeof hook.command !== 'string' || !Array.isArray(hook.args)) return null;
  const expand = (text: string): string => text.replaceAll('${CLAUDE_PROJECT_DIR}', dir);
  return { command: expand(hook.command), args: (hook.args as unknown[]).map((a) => expand(String(a))), input: JSON.stringify(input) };
}

/** Unix programs, by name or by path (`/usr/bin/env`, `/bin/dash`). */
const UNIX_RUNNERS = ['sh', 'bash', 'dash', 'zsh', 'ksh', 'env', 'sudo', 'xargs', 'nohup', 'watch', 'setsid', 'ionice', 'flock', 'eval', 'exec', 'npx'];
/** Windows programs, by name or by path, with or without `.exe` (`C:\Windows\System32\cmd.exe /c`). */
const WINDOWS_RUNNERS = ['cmd', 'powershell', 'pwsh', 'bash', 'wsl', 'winpty'];
/** PowerShell's own: the call operator (`& gh issue ...`), its `eval` (`iex`, `Invoke-Expression`) and `start`. */
const POWERSHELL_RUNNERS = ['&', 'iex', 'Invoke-Expression', 'start'];

/**
 * Programs that run the command they get as arguments (`bash -c "gh issue ..."`, `cmd /c gh issue ...`),
 * as the start of a rule, by name and by path. Claude Code does not look inside them. The list is
 * closed: one not in it (`docker exec`, `ssh`, `node -e`) passes, a limit of a defense by text.
 */
const RUNNERS = [
  ...UNIX_RUNNERS.flatMap((n) => [`${n} `, `*/${n} `]),
  ...WINDOWS_RUNNERS.flatMap((n) => [n, `${n}.exe`].flatMap((p) => [`${p} `, `*\\${p} `, `*/${p} `])),
  ...POWERSHELL_RUNNERS.map((n) => `${n} `),
  'npx.cmd ',
  'find *-exec',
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

  versionCommand: { command: 'claude', args: ['--version'] },
  versionGap(output) {
    const version = parseVersion(/\b\d+\.\d+\.\d+\b/.exec(output)?.[0] ?? '');
    if (!version || compareVersions(version, FAIL_CLOSED_SINCE) >= 0) return null;
    return t('provider.claudeCode.failsOpen', { version: version.join('.'), minimum: FAIL_CLOSED_SINCE.join('.') });
  },
};
