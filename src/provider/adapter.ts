/** Uma chamada pronta a um hook da fábrica: o programa, os argumentos e a entrada pelo stdin. */
export interface HookProbe {
  command: string;
  args: string[];
  input: string;
}

/** O que o hook devolveu ao ser chamado. */
export interface HookResult {
  status: number | null;
  stdout: string;
}

/** An MCP server as the provider would open it in a session. */
export interface McpServerConfig {
  /** The file that configures it, for the diagnostics. */
  where: string;
  /** The address and headers of an HTTP server, with the variables filled in; absent for a server the doctor does not open. */
  http?: { url: string; headers: Record<string, string> };
  /** Whether a header or an address parameter is named as a key; without one, the provider may sign in by itself in the session. */
  hasKey: boolean;
  /** The names of the environment variables the configuration uses. */
  variables: string[];
  /** The variables the configuration names and this environment does not have, or has empty. */
  missing: string[];
  /**
   * Why the provider sends a variable of this configuration empty although it is set: the check here,
   * which has the value, would say nothing of the session. `certain` when the provider documents the
   * variable; otherwise it may do so.
   */
  withheld?: { certain: boolean; reason: string };
  /** The values that must never be printed. */
  secrets: string[];
}

/**
 * O que depende do provedor de agente (o Claude Code hoje), no mesmo formato do adaptador do
 * tracker. O motor pede em termos da fábrica; o adaptador traduz. Começa pequeno: só o que o
 * código já usa.
 */
export interface ProviderAdapter {
  /** The file of a subagent the factory generates (e.g. an inspector), relative to the project root. */
  agentFile(name: string): string;
  /** O arquivo de configuração do agente em que ficam os hooks, relativo à raiz do projeto. */
  readonly settingsFile: string;
  /**
   * A chamada que o provedor faria ao hook da fábrica antes da ferramenta `tool`, lida da
   * configuração gerada no projeto, com a entrada de uma chamada na sessão `session`; `null` quando
   * a configuração não registra um hook da fábrica que cubra essa ferramenta.
   */
  toolHookProbe(dir: string, tool: string, session: string): HookProbe | null;
  /**
   * The call the provider would make to the factory hook at the start of a new session, read from the
   * project's generated configuration; `null` when the configuration does not register it.
   */
  sessionHookProbe(dir: string, session: string): HookProbe | null;
  /** The MCP server `name` a session in `dir` would open, or `undefined` when none is configured. */
  mcpServer(dir: string, name: string, env: NodeJS.ProcessEnv): McpServerConfig | undefined;
  /**
   * The permission rules that refuse a shell command that runs any of `commands` (a program and its
   * subcommand, `gh issue`), also by its path, through another program (`bash -c`) and with the Windows
   * `.exe`; not one that only quotes it. The provider matches them as text: a defense in depth, not a
   * boundary.
   */
  shellDenyRules(commands: readonly string[]): string[];
  /** Se o provedor deixaria de rodar a ferramenta com esse resultado do hook. */
  refused(result: HookResult): boolean;
  /** How to ask the installed provider for its version: the program and the arguments. */
  readonly versionCommand: { command: string; args: string[] };
  /**
   * Why the installed version (the output of `versionCommand`) does not protect: before some version,
   * the provider lets the tool run when the hook cannot start (Node missing, for example), and the
   * failure is open (docs/specs/006-multiplataforma/research.md, R1). `null` when it protects or the
   * output cannot be read.
   */
  versionGap(output: string): string | null;
}
