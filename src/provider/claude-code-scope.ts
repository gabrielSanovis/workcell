/**
 * The scope of a station in Claude Code: a session whose shell only reaches the hosts the plant lists (#92). It goes in
 * a settings file given with `--settings`, never in the project's: `strictAllowlist`, which refuses the other hosts
 * instead of asking, does not count in a file of the repository, and the project's settings are of every station.
 * https://code.claude.com/docs/en/settings-reference ("sandbox.network.strictAllowlist"), read on 2026-12-30.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { userHome } from './claude-code-transcript.js';

/** The session has it only when it started with the file: the hooks inherit the `env` of the settings. */
const SCOPE_VARIABLE = 'WORKCELL_SCOPE';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The sandbox of a shell that only reaches these hosts, and that no command leaves. */
export const closedSandbox = (hosts: readonly string[]) => ({
  enabled: true,
  // Without these two, a command runs outside the sandbox when it cannot start, or when the agent asks.
  failIfUnavailable: true,
  allowUnsandboxedCommands: false,
  autoAllowBashIfSandboxed: false,
  network: { allowedDomains: hosts },
});

/** The web tools do not go through the sandbox, and neither does PowerShell. */
export function scopeSettings(hosts: readonly string[], mark: string): Record<string, unknown> {
  const sandbox = closedSandbox(hosts);
  return {
    env: { [SCOPE_VARIABLE]: mark },
    permissions: { deny: ['WebFetch', 'WebSearch', 'PowerShell'] },
    sandbox: { ...sandbox, network: { ...sandbox.network, strictAllowlist: true } },
  };
}

export const scopeCommand = (file: string): string => `claude --settings ${file}`;

function readSettings(file: string): Record<string, unknown> {
  try {
    const json: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return isRecord(json) ? json : {};
  } catch {
    return {};
  }
}

const isFilled = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

/**
 * Whether a settings file takes a command out of the sandbox or, when it is the person's, adds hosts to it: the lists
 * of every source add up, but for the hosts of a file of the repository, which the strict list leaves out.
 */
function widens({ sandbox, permissions }: Record<string, unknown>, isPersons: boolean): boolean {
  const { excludedCommands, network } = isRecord(sandbox) ? sandbox : {};
  if (isFilled(excludedCommands)) return true;
  if (!isPersons) return false;
  const allow = isRecord(permissions) ? permissions.allow : undefined;
  return (isRecord(network) && isFilled(network.allowedDomains)) || (Array.isArray(allow) && allow.some((rule) => /^WebFetch\(domain:/.test(String(rule))));
}

/** Why a session does not have the scope: it did not start with its file, or another file opens it. */
export function scopeGap(dir: string, env: NodeJS.ProcessEnv, mark: string): { gap: 'not-started' } | { gap: 'widened'; file: string } | undefined {
  if (env[SCOPE_VARIABLE] !== mark) return { gap: 'not-started' };
  const own = join(resolve(env.CLAUDE_CONFIG_DIR || join(userHome(env), '.claude')), 'settings.json');
  const files: [string, boolean][] = [[join(dir, '.claude/settings.json'), false], [join(dir, '.claude/settings.local.json'), false], [own, true]];
  const file = files.find(([path, isPersons]) => widens(readSettings(path), isPersons))?.[0];
  return file === undefined ? undefined : { gap: 'widened', file };
}
