/** Eventos da fábrica que o provedor de agente traduz para os dele (hoje só o que o doctor usa). */
export type FactoryHookEvent = 'antes-da-ferramenta';

/** O programa e os argumentos com que o provedor chama um hook da fábrica. */
export interface HookCommand {
  command: string;
  args: string[];
}

/**
 * O que depende do provedor de agente (o Claude Code hoje), no mesmo formato do adaptador do
 * tracker. O motor pede em termos da fábrica; o adaptador traduz. Começa pequeno: só o que o
 * código já usa.
 */
export interface ProviderAdapter {
  /**
   * Como o provedor vai chamar o hook da fábrica para o evento, lido da configuração gerada no
   * projeto, com a pasta do projeto no lugar da variável do provedor; `null` quando a configuração
   * não registra o hook.
   */
  hookCommand(dir: string, event: FactoryHookEvent): HookCommand | null;
  /** Por que os hooks gerados não rodam nesta plataforma; `null` quando rodam. */
  platformGap(platform: NodeJS.Platform): string | null;
}
