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
   * A chamada que o provedor faria ao hook da fábrica no início de uma sessão nova, lida da
   * configuração gerada no projeto; `null` quando a configuração não o registra.
   */
  sessionHookProbe(dir: string, session: string): HookProbe | null;
  /** Se o provedor deixaria de rodar a ferramenta com esse resultado do hook. */
  refused(result: HookResult): boolean;
  /** Como perguntar a versão do provedor instalado: o programa e os argumentos. */
  readonly versionCommand: { command: string; args: string[] };
  /**
   * Por que a versão instalada (a saída do `versionCommand`) não protege: antes de uma versão, o
   * provedor deixa a ferramenta rodar quando o hook nem começa (sem o Node, por exemplo), e a falha é
   * aberta (docs/specs/006-multiplataforma/research.md, R1). `null` quando protege ou não dá para ler.
   */
  versionGap(output: string): string | null;
}
