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
