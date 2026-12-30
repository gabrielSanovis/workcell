/** Mensagens do adaptador do provedor de agente. */
export const en = {
  'provider.claudeCode.readsAsEmpty': 'Claude Code always sends {names} empty to a remote server, even when it is set. Copy the key to a variable with a name of your own and use that name in the configuration.',
  'provider.claudeCode.mayReadAsEmpty': 'Claude Code sends its own, cloud and proxy credentials empty to a remote server, and {names} looks like one of them. Copy the key to a variable with a name of your own and use that name in the configuration.',
  'provider.claudeCode.scrubbed': 'with {scrub} on, Claude Code may send {names} empty, because it looks like a credential. Turn it off for this project, or use a variable the scrub keeps, such as {keeps}.',
  'provider.claudeCode.failsOpen':
    'Claude Code {version} is older than {minimum}: on this computer, if the factory hook cannot start (Node missing from the PATH, for example), Claude Code lets the tool run, and tracker writes would go through without a station, inspection or stamp. Update Claude Code (claude update).',
  'provider.claudeCode.notHeadless': 'Claude Code {version} is older than {minimum}, the first version that serves the factory without a person. Update Claude Code (claude update).',
  'provider.claudeCode.versionUnknown': 'the version of Claude Code could not be read, and the factory only runs without a person from {minimum} on.',
  'provider.claudeCode.notAResult': 'the output is not a result of Claude Code',
} as const satisfies Record<string, string>;

export const ptBR: Record<keyof typeof en, string> = {
  'provider.claudeCode.readsAsEmpty': 'o Claude Code sempre manda {names} vazia a um servidor remoto, mesmo definida. Copie a chave para uma variável com outro nome, seu, e use esse nome na configuração.',
  'provider.claudeCode.mayReadAsEmpty': 'o Claude Code manda vazias a um servidor remoto as credenciais dele, de nuvem e de proxy, e {names} parece uma delas. Copie a chave para uma variável com outro nome, seu, e use esse nome na configuração.',
  'provider.claudeCode.scrubbed': 'com {scrub} ligado, o Claude Code pode mandar {names} vazia, porque parece uma credencial. Desligue-o neste projeto ou use uma variável que ele mantém, como {keeps}.',
  'provider.claudeCode.failsOpen':
    'o Claude Code {version} é mais antigo que o {minimum}: neste computador, se o hook da fábrica não conseguir começar (sem o Node no PATH, por exemplo), o Claude Code deixa a ferramenta rodar, e as escritas no tracker passariam sem estação, inspeção nem carimbo. Atualize o Claude Code (claude update).',
  'provider.claudeCode.notHeadless': 'o Claude Code {version} é mais antigo que o {minimum}, a primeira versão que serve à fábrica sem uma pessoa. Atualize o Claude Code (claude update).',
  'provider.claudeCode.versionUnknown': 'não deu para ler a versão do Claude Code, e a fábrica só roda sem uma pessoa a partir da {minimum}.',
  'provider.claudeCode.notAResult': 'a saída não é um resultado do Claude Code',
};
