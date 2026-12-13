import { readFileSync } from 'node:fs';
import { BOARD_SERVER } from '../board/config.js';
import { VERDICT_TOOL } from '../board/verdict.js';
import type { HookName } from '../hooks/main.js';
import { t } from '../i18n/index.js';
import { mcpToolName } from '../tracker/registry.js';
import type { TextFile } from './skills.js';
import type { ManagedJsonItem } from './types.js';

/** No pacote publicado, o esbuild troca isto pelo bundle dos hooks (scripts/bundle.mjs). */
declare const FACTORY_HOOKS_SOURCE: string | undefined;

/**
 * Os hooks e a linha de status: um bundle só, em Node, chamado com o nome do hook
 * (docs/specs/006-multiplataforma/research.md, R1). Roda igual no Windows, no macOS e no Linux.
 */
export const HOOKS_BUNDLE = '.claude/factory/hooks.mjs';

/** Marca que identifica, nos hooks do settings.json, as entradas que são da fábrica. */
export const FACTORY_PATH_MARK = '.claude/factory/';

/** Fora do pacote (testes, `dist/`), o bundle vem do `bin/hooks.mjs` que o build gerou. */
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
 * Forma exec: o provedor acha o `node` no PATH e o inicia direto, sem shell, nos três sistemas (no
 * Windows, o `node.exe`). Sem o Node, o hook nem começa: `block` faz o provedor recusar a ferramenta
 * mesmo assim (falha fechada, R1), onde a recusa protege uma escrita.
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
 * Matcher do PreToolUse: o que uma estação faz (Skill, subagente inspetor e as ferramentas do
 * tracker). Não é `*`: com `onFailure: block`, um computador sem Node teria toda ferramenta recusada,
 * não só as da fábrica. Como toda escrita no tracker passa por aqui, nada é gravado depois de estourar
 * um limite.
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
 * forma exec como os hooks: o comando passa pelo shell do provedor (sh no macOS e no Linux; Git Bash ou
 * PowerShell no Windows). `"$(git rev-parse --show-toplevel)"` é o mesmo nos três shells e acha a
 * raiz do repositório quando a sessão abre numa subpasta.
 */
export function statusLineCommand(): string {
  return `node "$(git rev-parse --show-toplevel)/${HOOKS_BUNDLE}" statusline`;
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
    hook('PreToolUse', { matcher: preToolUseMatcher(mcpServer), hooks: [exec('pre-tool-use', 'block')] }),
    // Depois de uma leitura de issue ou de uma escrita no destino, o board registra o resultado (spec 005).
    // E depois do record_batch, que só conta como gravado quando o board respondeu que gravou. O Agent
    // traz o lote que o inspetor recebeu; o verdict, o código do veredito dele.
    hook('PostToolUse', { matcher: `Agent|Task|${trackerTools(mcpServer)}|${RECORD_BATCH}|${VERDICT}`, hooks: [exec('post-tool-use')] }),
    hook('PostToolUseFailure', { matcher: trackerTools(mcpServer), hooks: [exec('post-tool-use')] }),
    hook('SubagentStop', { matcher: inspectorAgentMatcher(inspectorPrefix), hooks: [exec('post-tool-use')] }),
    hook('SessionStart', { matcher: SESSION_START_MATCHER, hooks: [exec('session-start')] }),
    hook('UserPromptSubmit', { hooks: [exec('pre-tool-use')] }),
    hook('Stop', { hooks: [exec('stop')] }),
    { key: 'statusLine', path: ['statusLine'], kind: 'setIfAbsent', value: { type: 'command', command: statusLineCommand() } },
  ];
}
