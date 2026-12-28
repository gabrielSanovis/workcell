import { readFileSync } from 'node:fs';
import { BOARD_SERVER } from '../board/config.js';
import { VERDICT_TOOL } from '../board/verdict.js';
import type { HookName } from '../hooks/main.js';
import { t } from '../i18n/index.js';
import { mcpToolName } from '../tracker/registry.js';
import { getProvider } from '../provider/registry.js';
import type { TextFile } from './skills.js';
import type { ManagedJsonItem } from './types.js';

/** In the published package, esbuild replaces this with the hooks bundle (scripts/bundle.mjs). */
declare const FACTORY_HOOKS_SOURCE: string | undefined;

/**
 * The hooks and the status line: one Node bundle, called with the hook's name
 * (docs/specs/006-multiplataforma/research.md, R1). Runs the same on Windows, macOS, and Linux.
 */
export const HOOKS_BUNDLE = '.claude/factory/hooks.mjs';

/** Marca que identifica, nos hooks do settings.json, as entradas que são da fábrica. */
export const FACTORY_PATH_MARK = '.claude/factory/';

/** Outside the package (tests, `dist/`), the bundle comes from the `bin/hooks.mjs` the build generated. */
function hooksSource(): string {
  if (typeof FACTORY_HOOKS_SOURCE === 'string') return FACTORY_HOOKS_SOURCE;
  try {
    return readFileSync(new URL('../../bin/hooks.mjs', import.meta.url), 'utf8');
  } catch {
    throw new Error(t('generate.hooksBundleMissing'));
  }
}

export function generateHooks(): TextFile[] {
  return [{ path: HOOKS_BUNDLE, content: hooksSource() }];
}

/**
 * Exec form: the provider finds `node` on the PATH and starts it directly, with no shell, on all three
 * systems (on Windows, `node.exe`). Without Node, the hook does not even start: `block` makes the
 * provider refuse the tool anyway (failing closed, R1), where the refusal guards a write.
 */
function exec(name: HookName, onFailure?: 'block'): Record<string, unknown> {
  return { type: 'command', command: 'node', args: [`\${CLAUDE_PROJECT_DIR}/${HOOKS_BUNDLE}`, name], ...(onFailure ? { onFailure } : {}) };
}

const hook = (event: string, entry: Record<string, unknown>): ManagedJsonItem => ({
  key: `hooks.${event}[factory]`,
  path: ['hooks', event],
  kind: 'factoryHook',
  value: entry,
});

/**
 * PreToolUse matcher: what a station does (Skill, the inspector subagent, and the tracker tools). It is
 * not `*`: with `onFailure: block`, a computer without Node would have every tool refused, not only the
 * factory's. Since every tracker write goes through here, nothing is written after a limit is exceeded.
 */
export function preToolUseMatcher(mcpServer: string, forgeServers: readonly string[] = []): string {
  const base = `Skill|Agent|Task|${serverTools([mcpServer, ...forgeServers])}|${RECORD_BATCH}|${VERDICT}`;
  if (forgeServers.length === 0) return base;
  // In a plant with a forge, a command could write to the repository, and an edit to a file that guards it.
  const { shellTools, editTools } = getProvider();
  return [base, ...shellTools, ...editTools].join('|');
}

/** Todas as ferramentas dos servidores MCP dos destinos externos. */
const serverTools = (servers: readonly string[]): string => servers.map((server) => `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '')}__.*`).join('|');

/** A gravação do lote no board passa pelo hook: só o lote que o inspetor aprovou (contracts/hooks.md). */
export const RECORD_BATCH = mcpToolName(BOARD_SERVER, 'record_batch');

/**
 * O veredito do inspetor é um código passado à ferramenta do board (issue #37): o PreToolUse recusa o
 * de quem não é o inspetor da estação e o segundo da mesma inspeção; o PostToolUse registra o código.
 */
export const VERDICT = mcpToolName(BOARD_SERVER, VERDICT_TOOL);

/**
 * O SubagentStop do inspetor fecha sem veredito a inspeção em segundo plano em que ele terminou sem
 * chamar a ferramenta (contracts/hooks.md). O prefixo depende da `schemaVersion` (src/config/names.ts).
 */
// TODO(provedor): o matcher é uma expressão regular do Claude Code sobre o tipo do subagente.
export const inspectorAgentMatcher = (inspectorPrefix: string): string => `${inspectorPrefix}.*`;

/**
 * The status line records the session cost, and without it the US$ limit does not apply. It has no
 * exec form like the hooks: the command goes through the provider's shell (sh on macOS and Linux; Git
 * Bash or PowerShell on Windows). `"$(git rev-parse --show-toplevel)"` is the same in all three shells
 * and finds the repository root when the session opens in a subfolder.
 */
export function statusLineCommand(): string {
  return `node "$(git rev-parse --show-toplevel)/${HOOKS_BUNDLE}" statusline`;
}

/** Sessão nova, retomada ou limpa; a compactação não repete a conferência (nem o git fetch). */
export const SESSION_START_MATCHER = 'startup|resume|clear';
/** In a plant with a forge, a copy of a conversation is marked: its reviews do not count for a merge (spec 009). */
export const SESSION_START_FORGE_MATCHER = `${SESSION_START_MATCHER}|fork`;

/**
 * Registro no settings.json: SessionStart (fábrica atualizada, chave, lockfile), PreToolUse
 * (limites, permissões, inspeção e carimbo), PostToolUse e SubagentStop (veredito do inspetor),
 * UserPromptSubmit (estação chamada com /factory-<estação>),
 * Stop (pedidos de aval a confirmar e consumo ao fim) e a linha de status, só se o projeto não tiver uma (FR-008, FR-013, R3).
 */
export function hookSettings(mcpServer: string, inspectorPrefix: string, forgeServers: readonly string[] = []): ManagedJsonItem[] {
  const targets = serverTools([mcpServer, ...forgeServers]);
  return [
    hook('PreToolUse', { matcher: preToolUseMatcher(mcpServer, forgeServers), hooks: [exec('pre-tool-use', 'block')] }),
    // Depois de uma leitura de issue ou de uma escrita no destino, o board registra o resultado (spec 005).
    // E depois do record_batch, que só conta como gravado quando o board respondeu que gravou. O Agent
    // traz o lote que o inspetor recebeu; o verdict, o código do veredito dele.
    hook('PostToolUse', { matcher: `Agent|Task|${targets}|${RECORD_BATCH}|${VERDICT}`, hooks: [exec('post-tool-use')] }),
    hook('PostToolUseFailure', { matcher: targets, hooks: [exec('post-tool-use')] }),
    hook('SubagentStop', { matcher: inspectorAgentMatcher(inspectorPrefix), hooks: [exec('post-tool-use')] }),
    hook('SessionStart', { matcher: forgeServers.length > 0 ? SESSION_START_FORGE_MATCHER : SESSION_START_MATCHER, hooks: [exec('session-start')] }),
    hook('UserPromptSubmit', { hooks: [exec('pre-tool-use')] }),
    hook('Stop', { hooks: [exec('stop')] }),
    { key: 'statusLine', path: ['statusLine'], kind: 'setIfAbsent', value: { type: 'command', command: statusLineCommand() } },
  ];
}
