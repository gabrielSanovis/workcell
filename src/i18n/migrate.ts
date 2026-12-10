/** Mensagens do `workcell migrate`. */
export const en = {
  'migrate.nodeRange': 'the YAML did not report the position of the node',
  'migrate.trackerFlow': 'the tracker block must be in block style (one key per line) for the automatic migration',
  'migrate.noSchema': 'factory.yaml has no schemaVersion',
  'migrate.noTracker': 'factory.yaml in schemaVersion 1 has no tracker block',
  'migrate.accessFlow': 'the access block must be in block style for the automatic migration',
  'migrate.noFactory': 'the project has no factory; create factory/factory.yaml (https://github.com/gabrielSanovis/workcell/blob/main/docs/guide.md)',
  'migrate.manual': '{reason}; migrate by hand following https://github.com/gabrielSanovis/workcell/blob/main/docs/guide.md',
  'migrate.invalid': 'the migration produced an invalid configuration ({errors}); migrate by hand',
  'migrate.pendingSchema': 'factory.yaml is in schemaVersion 1; run workcell migrate and workcell apply and commit both together',
  'migrate.pendingLocale': 'factory.yaml has no locale; run workcell migrate (it writes locale: {locale}, so messages stay as they were) and workcell apply and commit both together',
  'migrate.upToDate': 'workcell migrate: factory.yaml is already up to date\n',
  'migrate.doneSchema': 'workcell migrate: factory.yaml in schemaVersion 2. Run workcell apply and commit both together.\n',
  'migrate.doneLocale': 'workcell migrate: factory.yaml with locale: {locale}, so messages stay in Portuguese. Run workcell apply and commit both together.\n',
  'migrate.doneBoth': 'workcell migrate: factory.yaml in schemaVersion 2 and with locale: {locale}, so messages stay in Portuguese. Run workcell apply and commit both together.\n',
} as const satisfies Record<string, string>;

export const ptBR: Record<keyof typeof en, string> = {
  'migrate.nodeRange': 'o YAML não informou a posição do nó',
  'migrate.trackerFlow': 'o bloco tracker precisa estar no estilo de bloco (uma chave por linha) para a migração automática',
  'migrate.noSchema': 'o factory.yaml não tem schemaVersion',
  'migrate.noTracker': 'o factory.yaml na schemaVersion 1 não tem o bloco tracker',
  'migrate.accessFlow': 'o bloco access precisa estar no estilo de bloco para a migração automática',
  'migrate.noFactory': 'o projeto não tem fábrica; crie o factory/factory.yaml (https://github.com/gabrielSanovis/workcell/blob/main/docs/guide.pt-BR.md)',
  'migrate.manual': '{reason}; migre à mão seguindo https://github.com/gabrielSanovis/workcell/blob/main/docs/guide.pt-BR.md',
  'migrate.invalid': 'a migração gerou uma configuração inválida ({errors}); migre à mão',
  'migrate.pendingSchema': 'o factory.yaml está na schemaVersion 1; rode workcell migrate e workcell apply e commite os dois juntos',
  'migrate.pendingLocale': 'o factory.yaml não tem locale; rode workcell migrate (ele grava locale: {locale}, para as mensagens continuarem como estão) e workcell apply e commite os dois juntos',
  'migrate.upToDate': 'workcell migrate: o factory.yaml já está atualizado\n',
  'migrate.doneSchema': 'workcell migrate: factory.yaml na schemaVersion 2. Rode workcell apply e commite os dois juntos.\n',
  'migrate.doneLocale': 'workcell migrate: factory.yaml com locale: {locale}, para as mensagens continuarem em português. Rode workcell apply e commite os dois juntos.\n',
  'migrate.doneBoth': 'workcell migrate: factory.yaml na schemaVersion 2 e com locale: {locale}, para as mensagens continuarem em português. Rode workcell apply e commite os dois juntos.\n',
};
