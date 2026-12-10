import type { Locale } from '../i18n/locale.js';
import type { Write } from '../preset/model.js';
import type { TargetFormat } from './format.js';

/**
 * Como o hook confere cada argumento de uma escrita contra o lote que o inspetor aprovou (FR-013):
 * - `content`: texto que tem de estar no lote; `contentList`: cada item de uma lista;
 * - `issueKey`: chave de issue do projeto configurado; `projectKey`: o próprio projeto;
 * - `free`: valor sem conteúdo (tipo de issue, id de transição);
 * - `oneOf`: um dos valores listados; `json`: objeto (ou texto JSON) com regras para cada campo.
 * Argumento sem regra é recusado: um campo novo da ferramenta só passa depois de ganhar regra aqui.
 */
export type ArgRule = 'content' | 'contentList' | 'issueKey' | 'projectKey' | 'free' | { oneOf: string[] } | { json: Record<string, ArgRule> };

/** Como uma escrita abstrata vira uma ferramenta do servidor MCP do tracker. */
export interface WriteTool {
  /** Nome da ferramenta no servidor MCP (sem o prefixo `mcp__<servidor>__`). */
  tool: string;
  /** Campo de texto onde o carimbo entra; `a.b` = campo `b` dentro de `a`. */
  textField?: string;
  /** O campo de `textField` antes do ponto chega como texto JSON, não como objeto. */
  jsonContainer?: boolean;
  /** Os argumentos que a fábrica aceita nesta ferramenta, com a regra de cada um. */
  args: Record<string, ArgRule>;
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
}

export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}
