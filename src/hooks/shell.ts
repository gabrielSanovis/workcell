import type { ManifestForgeTarget } from '../board/code.js';
import { getHooksProvider } from '../provider/hooks-registry.js';
import { list, type Loose, s } from './common.js';
import type { Refusal } from './forge-guard.js';
import { namesProgram, readCommand, type ShellAnswer, type ShellDialect } from './shell-guard.js';

/** What the hook answers to a shell command in a plant with a forge (spec 009, contracts/guards.md#shell). */

export interface ShellCommand {
  text: string;
  dialect: ShellDialect;
}

export interface ShellVerdict extends Refusal {
  decision: 'deny' | 'ask';
}

/** The tools a station has for git and for the forge, to name in a refusal. */
function ownTools(manifest: Loose, { gitServer, mcpServer }: ManifestForgeTarget, station: string): string {
  const mine = list(manifest.stations?.[station]?.tools).map(s);
  return mine.filter((tool) => [gitServer, mcpServer].some((server) => tool.startsWith(`mcp__${server}__`))).join(', ') || '-';
}

/** Whether the answer stops the command: what cannot be read does only when it names git or the forge's program. */
function concerns(answer: ShellAnswer, text: string, program: string | undefined): boolean {
  if (answer !== 'unknown') return answer !== 'read';
  return ['git', ...(program === undefined ? [] : [program])].some((name) => namesProgram(text, name));
}

/** `undefined` is no opinion: the provider's permissions decide. Never an "allow". `station` is '' outside one. */
export function shellVerdict(manifest: Loose, target: ManifestForgeTarget, station: string, { text, dialect }: ShellCommand): ShellVerdict | undefined {
  const { answer, denied } = readCommand(text, dialect, { ...(target.shell ? { forge: target.shell } : {}), denied: target.shellDenied ?? [] });
  if (denied !== undefined) return { decision: 'deny', key: 'hooks.shell.denied', params: { command: denied } };
  if (!concerns(answer, text, target.shell?.program)) return undefined;
  if (station === '') return answer === 'local' ? undefined : { decision: 'ask', key: 'hooks.shell.ask', params: { repository: target.repository } };
  return { decision: 'deny', key: answer === 'unknown' ? 'hooks.shell.unreadable' : 'hooks.shell.write', params: { station, tools: ownTools(manifest, target, station) } };
}

/** The command with the line that takes the key variables out before it; `undefined` when there is nothing to change. */
export function withoutKeys(tool: string, text: string, variables: readonly string[]): string | undefined {
  if (variables.length === 0) return undefined;
  const line = getHooksProvider().withoutVariablesLine(tool, variables);
  return text.split(/\r?\n/, 1)[0] === line ? undefined : `${line}\n${text}`;
}
