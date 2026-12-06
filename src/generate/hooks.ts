import { BOARD_SERVER } from '../board/config.js';
import { VERDICT_TOOL } from '../board/verdict.js';
import { type HookName, hookScript } from '../templates/hooks/scripts.js';
import { mcpToolName } from '../tracker/registry.js';
import type { TextFile } from './skills.js';
import type { ManagedJsonItem } from './types.js';

export const HOOK_PATHS: Record<HookName, string> = {
  'pre-tool-use.ps1': '.claude/factory/hooks/pre-tool-use.ps1',
  'post-tool-use.ps1': '.claude/factory/hooks/post-tool-use.ps1',
  'session-start.ps1': '.claude/factory/hooks/session-start.ps1',
  'stop.ps1': '.claude/factory/hooks/stop.ps1',
  'statusline.ps1': '.claude/factory/statusline.ps1',
};

/** Marca que identifica, nos hooks do settings.json, as entradas que são da fábrica. */
export const FACTORY_PATH_MARK = '.claude/factory/';

export function generateHooks(): TextFile[] {
  return (Object.keys(HOOK_PATHS) as HookName[]).map((name) => ({ path: HOOK_PATHS[name], content: hookScript(name) }));
}

/** Forma exec: ignora o shell padrão do Claude Code (Git Bash ou PowerShell) (R1). */
function exec(name: HookName): Record<string, unknown> {
  return {
    type: 'command',
    command: 'powershell.exe',
    args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `\${CLAUDE_PROJECT_DIR}/${HOOK_PATHS[name]}`],
  };
}

const hook = (event: string, entry: Record<string, unknown>): ManagedJsonItem => ({
  key: `hooks.${event}[factory]`,
  path: ['hooks', event],
  kind: 'factoryHook',
  value: entry,
});

/**
 * Matcher do PreToolUse: o que uma estação faz (Skill, subagente inspetor e as ferramentas do
 * tracker). Não é `*` porque iniciar o PowerShell custa perto de 1 s por chamada no Windows; como
 * toda escrita no tracker passa por aqui, nada é gravado depois de estourar um limite.
 */
export function preToolUseMatcher(mcpServer: string): string {
  return `Skill|Agent|Task|${trackerTools(mcpServer)}|${RECORD_BATCH}|${VERDICT}`;
}

/** Todas as ferramentas do servidor MCP do destino externo. */
const trackerTools = (mcpServer: string): string => `mcp__${mcpServer.replace(/[^A-Za-z0-9_-]/g, '')}__.*`;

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
 * A linha de status é quem grava o custo da sessão, e sem ela o limite de US$ não vale. Ela não tem
 * forma exec como os hooks: o comando passa pelo shell do Claude Code (Git Bash ou PowerShell). O
 * caminho relativo falhava quando a sessão abre numa subpasta; aqui o PowerShell acha a raiz do
 * repositório com `git rev-parse`. O comando não tem `$` nem aspas duplas por dentro, para os dois
 * shells o passarem igual (testado nos dois, de uma subpasta, com o JSON chegando pela entrada).
 */
export function statusLineCommand(): string {
  return `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& (Join-Path (git rev-parse --show-toplevel) '${HOOK_PATHS['statusline.ps1']}')"`;
}

/** Sessão nova, retomada ou limpa; a compactação não repete a conferência (nem o git fetch). */
export const SESSION_START_MATCHER = 'startup|resume|clear';

/**
 * Registro no settings.json: SessionStart (fábrica atualizada, chave, lockfile), PreToolUse
 * (limites, permissões, inspeção e carimbo), PostToolUse e SubagentStop (veredito do inspetor),
 * UserPromptSubmit (estação chamada com /factory-<estação>),
 * Stop (consumo ao fim) e a linha de status, só se o projeto não tiver uma (FR-008, FR-013, R3).
 */
export function hookSettings(mcpServer: string, inspectorPrefix: string): ManagedJsonItem[] {
  return [
    hook('PreToolUse', { matcher: preToolUseMatcher(mcpServer), hooks: [exec('pre-tool-use.ps1')] }),
    // Depois de uma leitura de issue ou de uma escrita no destino, o board registra o resultado (spec 005).
    // E depois do record_batch, que só conta como gravado quando o board respondeu que gravou. O Agent
    // traz o lote que o inspetor recebeu; o verdict, o código do veredito dele.
    hook('PostToolUse', { matcher: `Agent|Task|${trackerTools(mcpServer)}|${RECORD_BATCH}|${VERDICT}`, hooks: [exec('post-tool-use.ps1')] }),
    hook('PostToolUseFailure', { matcher: trackerTools(mcpServer), hooks: [exec('post-tool-use.ps1')] }),
    hook('SubagentStop', { matcher: inspectorAgentMatcher(inspectorPrefix), hooks: [exec('post-tool-use.ps1')] }),
    hook('SessionStart', { matcher: SESSION_START_MATCHER, hooks: [exec('session-start.ps1')] }),
    hook('UserPromptSubmit', { hooks: [exec('pre-tool-use.ps1')] }),
    hook('Stop', { hooks: [exec('stop.ps1')] }),
    { key: 'statusLine', path: ['statusLine'], kind: 'setIfAbsent', value: { type: 'command', command: statusLineCommand() } },
  ];
}
