import type { Locale } from '../i18n/locale.js';
import type { Write } from '../preset/model.js';
import type { TargetFormat } from './format.js';

/**
 * Como o hook confere cada argumento de uma escrita contra o lote que o inspetor aprovou (FR-013):
 * - `content`: texto que tem de estar no lote; `contentList`: cada item de uma lista;
 * - `issueKey`: chave de issue do projeto configurado; `projectKey`: o próprio projeto;
 * - `free`: valor sem conteúdo (tipo de issue, id de transição);
 * - `oneOf`: um dos valores listados; `json`: objeto (ou texto JSON) com regras para cada campo.
 * - `issueNumber`: the number of an issue of the configured repository (the `N` of the `PROJECT-N` key);
 * - `repoOwner` / `repoName`: the owner or the name of the configured repository (`owner/name`).
 * The rules of a forge (spec 009, contracts/forge-adapter.md), each one against the item of the call:
 * - `itemBranch` / `baseBranch`: the item's branch, the target's base; `pullNumber`: the item's pull request;
 * - `commit`: the full hash of the approved write; `block`: the pull request's body, changed only in the station's block;
 * - `diffPath` / `diffLine`: the place of the finding; `reviewComment`: a comment the board read on the pull request;
 * - `list`: a list with one item per finding, each one with its rules.
 * Argumento sem regra é recusado: um campo novo da ferramenta só passa depois de ganhar regra aqui.
 */
export const FORGE_ARG_RULES = ['itemBranch', 'baseBranch', 'pullNumber', 'commit', 'block', 'diffPath', 'diffLine', 'reviewComment'] as const;
export type ForgeArgRule = (typeof FORGE_ARG_RULES)[number];

/**
 * The rules of the engine's git tools (spec 009): `stationItem` is the item the station is on, `itemCommit` a
 * commit of that item, `activeStation` the station itself. An adapter cannot name them.
 */
export type EngineArgRule = 'stationItem' | 'itemCommit' | 'activeStation';

export type ArgRule =
  | 'content'
  | 'contentList'
  | 'issueKey'
  | 'projectKey'
  | 'issueNumber'
  | 'repoOwner'
  | 'repoName'
  | 'free'
  | ForgeArgRule
  | EngineArgRule
  | { list: Record<string, ArgRule> }
  | { oneOf: string[] }
  | { json: Record<string, ArgRule> };

/**
 * A write the target cannot express (a GitHub issue created with labels, for example). The board keeps
 * it pending with this reason instead of recording a call that would lose part of the approved batch.
 */
export class UnsupportedWrite extends Error {}

/** What the board keeps of an issue read at the source (spec 005, R2). */
export interface IssueRead {
  key?: string;
  summary?: string;
  status?: string;
  type?: string;
  description?: string;
  updated?: string;
}

/** What reading an issue needs to know of the target. */
export interface ReadContext {
  project: string;
  /** Factory state → status at the target: the target may keep the status among other values (GitHub labels). */
  states: Record<string, string>;
  /** Preset type → real type name at the target. */
  issueTypes: Record<string, string>;
  /** Field of the issue with the update date. */
  updatedField: string;
  /** The `owner/name` repository of a target that has one: a read of another repository is not the source. */
  repository?: string;
}

/** The smallest read that shows the key reaches the target, for the doctor. */
export interface AccessProbe {
  /** The read tool, without the server prefix. */
  tool: string;
  args: Record<string, unknown>;
  /** Whether the tool's error says the key does not reach the target; any other error says nothing about it. */
  denied(errorText: string): boolean;
}

/** Como uma escrita abstrata vira uma ferramenta do servidor MCP do tracker. */
export interface WriteTool {
  /** Nome da ferramenta no servidor MCP (sem o prefixo `mcp__<servidor>__`). */
  tool: string;
  /**
   * Campo de texto onde o carimbo entra; `a.b` = campo `b` dentro de `a`. A tool without text (GitHub
   * labels or dependencies) has none: the call goes without a stamp, which the batch's comment carries.
   */
  textField?: string;
  /** O campo de `textField` antes do ponto chega como texto JSON, não como objeto. */
  jsonContainer?: boolean;
  /** Os argumentos que a fábrica aceita nesta ferramenta, com a regra de cada um. */
  args: Record<string, ArgRule>;
  /** The write's class (spec 008, R2); `external` when absent. A write is never `read`: the floor keeps it out. */
  class?: 'local' | 'external' | 'irreversible';
  /** The operation's approval (spec 008, R6); the class default when absent. */
  approval?: 'board' | 'ask';
}

/** Os campos de uma escrita já convertidos para o destino (texto ou lista de rótulos). */
export interface CallFields {
  summary?: string;
  description?: string;
  comment?: string;
  labels?: string[];
}

/** O que a montagem de uma chamada precisa saber do projeto e do board (spec 005, R8). */
export interface CallContext {
  project: string;
  /** The `owner/name` repository of a target that has one (GitHub). */
  repository?: string;
  /** Nome real do tipo de issue no destino (`Story` → `História`); um nome que já é real passa igual. */
  issueType(type: string): string;
  /** Nome real do tipo de subtarefa no destino. */
  subtaskType: string;
  /** A chave do item no destino, ou o marcador da chave que uma chamada anterior do mesmo lote devolve. */
  key(ref: string): string;
  /** Nome do status no destino para um estado da fábrica, pelo tipo da issue (`issue`: chave ou ref) quando o board o sabe. */
  status(state: string, issue?: string): string;
}

/** Uma chamada pronta: a ferramenta (sem prefixo), os argumentos e, se houver, o que a estação completa. */
export interface BuiltCall {
  tool: string;
  args: Record<string, unknown>;
  note?: string;
}

export interface TrackerDocContext {
  factory: string;
  project: string;
  /** The `owner/name` repository of a target that has one (GitHub). */
  repository?: string;
  mcpServer: string;
  issueTypes: string[];
  /** Nome do tipo de subtarefa no tracker. */
  subtaskType: string;
  /** Nome do tipo das issues de decisão (estação mapear). */
  decisionType: string;
  states: { state: string; status: string }[];
  /** O idioma da fábrica: o documento vai versionado e sai nele. */
  locale: Locale;
}

/**
 * Interface única do motor com qualquer tracker externo (Princípio IV, FR-022): o padrão de texto do
 * destino (`TargetFormat`) mais as ferramentas do servidor MCP dele.
 */
export interface TrackerAdapter extends TargetFormat {
  /** The writes the target can do: all of them in a built-in adapter, maybe fewer in a preset's (`unmapped-operation`). */
  writes: readonly Write[];
  writeTool(write: Write): WriteTool;
  /**
   * Monta a chamada de uma escrita do lote, com os campos já convertidos: a estação copia os
   * argumentos sem mudar nada, e o hook confere o conteúdo contra a conversão (R5, R8).
   */
  buildCall(write: Write, attrs: Record<string, string>, fields: CallFields, ctx: CallContext): BuiltCall;
  /** Ferramentas de leitura que as estações e os inspetores usam. */
  readTools: readonly string[];
  /**
   * Nomes de ferramenta (sem o prefixo do servidor) que são leitura. No servidor do tracker, o que
   * não é leitura nem escrita da fábrica é recusado pelo hook.
   */
  readToolPattern: string;
  /** Ferramenta que lê uma issue. */
  getIssueTool: string;
  /** Como listar as subtarefas que uma issue já tem, para uma nova tentativa não criá-las de novo (FR-020). */
  listSubtasks: { tool: string; how: (locale: Locale) => string };
  /** Ferramenta que lista as transições disponíveis antes de mudar o status (R8). */
  getTransitionsTool: string;
  /** Nome do formato de texto do tracker, para as skills e o carimbo (FR-019). */
  textFormat: string;
  /** Campo da issue lida com a data de atualização: a mudança na origem é vista por ele (spec 005, R2). */
  issueUpdatedField: string;
  /** Conteúdo do `docs/agents/issue-tracker.md` que as skills externas leem (FR-011). */
  issueTrackerDoc(ctx: TrackerDocContext): string;
  /**
   * The issue read by `getIssueTool`: `input` is the tool call, `issue` the parsed response object.
   * Returns `undefined` when the call is not a read of one issue (another method of the same tool).
   */
  readIssue(input: Record<string, unknown>, issue: Record<string, unknown>, ctx: ReadContext): IssueRead | undefined;
  /**
   * The key the read asked for, from the call's arguments (to mark an issue that no longer exists);
   * `undefined` when the call is about another repository than the target's.
   */
  askedKey(input: Record<string, unknown>, project: string, repository?: string): string | undefined;
  /** How to check the key reads the target; without it, the doctor does not open this target's server. */
  accessProbe?(target: { project: string; repository?: string }): AccessProbe;
  /** The key a creation returned, read from the tool's response text. */
  createdKey(responseText: string, project: string): string | undefined;
  /** Scheme before the key in the MCP server header (`Bearer`), when the server wants one. */
  keyScheme?: string;
  /** Header the key goes in when the target does not say (`keyHeader`); without it, the Azure API Management one. */
  keyHeader?: string;
  /**
   * What is missing in the MCP server address for this adapter to work (the GitHub granular tools need
   * `?features=`), or `undefined` when the address is fine.
   */
  mcpUrlProblem?(url: URL): string | undefined;
  /**
   * Headers that repeat parameters of the MCP server address, for a server where the header wins over the
   * parameter: a client that sends its own (`X-MCP-Features` on GitHub) would turn the address's off.
   */
  mcpUrlHeaders?(url: URL): Record<string, string>;
  /**
   * Shell commands (program and subcommand) that write to this tracker without going through its MCP
   * server and the factory hook (the `gh` CLI on GitHub). The provider refuses them by text pattern: a
   * defense in depth, not a boundary.
   */
  shellDenied?: readonly string[];
  /**
   * Regular expression for another MCP server that reaches this tracker (its URL, or command and
   * arguments): the session start warns about it, since writes through it skip the factory.
   */
  otherServerPattern?: string;
  /** Config keys this tracker requires besides the common ones (`repository` on GitHub). */
  requiredKeys?: readonly string[];
}

export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}
