/** Mensagens do adaptador do provedor de agente. */
export const en = {
  'provider.claudeCode.failsOpen':
    'Claude Code {version} is older than {minimum}: on this computer, if the factory hook cannot start (Node missing from the PATH, for example), Claude Code lets the tool run, and tracker writes would go through without a station, inspection or stamp. Update Claude Code (claude update).',
} as const satisfies Record<string, string>;

export const ptBR: Record<keyof typeof en, string> = {
  'provider.claudeCode.failsOpen':
    'o Claude Code {version} é mais antigo que o {minimum}: neste computador, se o hook da fábrica não conseguir começar (sem o Node no PATH, por exemplo), o Claude Code deixa a ferramenta rodar, e as escritas no tracker passariam sem estação, inspeção nem carimbo. Atualize o Claude Code (claude update).',
};
