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
  'migrate.pendingNames': 'factory.yaml is in schemaVersion {from}; 3 generates the names in English: run workcell migrate and workcell apply when you want and commit both together',
  'migrate.installerRenamed': 'Installer renamed: {before} → {after}.\n',
  'migrate.installerBoth': '{before} is still next to {after}: delete the old one (and one generated with --out, if any).\n',
  'migrate.namesNext':
    'workcell apply renames the inspectors factory-inspetor-* to factory-inspector-* (the plan shows them as rename). The local board on this computer moves to format 2 the first time the migrated factory opens it; on a branch with a workcell older than 0.41.0 it opens read-only until the migration reaches it.\n',
  'migrate.doneSchema': 'workcell migrate: factory.yaml in schemaVersion 3. Run workcell apply and commit both together.\n',
  'migrate.doneLocale': 'workcell migrate: factory.yaml with locale: {locale}, so messages stay in Portuguese. Run workcell apply and commit both together.\n',
  'migrate.doneBoth': 'workcell migrate: factory.yaml in schemaVersion 3 and with locale: {locale}, so messages stay in Portuguese. Run workcell apply and commit both together.\n',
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
  'migrate.pendingNames': 'o factory.yaml está na schemaVersion {from}; a 3 gera os nomes em inglês: rode workcell migrate e workcell apply quando quiser e commite os dois juntos',
  'migrate.installerRenamed': 'Instalador renomeado: {before} → {after}.\n',
  'migrate.installerBoth': 'O {before} ficou ao lado do {after}: apague o antigo (e um gerado com --out, se houver).\n',
  'migrate.namesNext':
    'O workcell apply renomeia os inspetores factory-inspetor-* para factory-inspector-* (o plano os mostra como renomear). O board local deste computador passa para o formato 2 na primeira vez que a fábrica migrada o abrir; numa branch com um workcell anterior ao 0.41.0 ele abre só para leitura até a migração chegar nela.\n',
  'migrate.doneSchema': 'workcell migrate: factory.yaml na schemaVersion 3. Rode workcell apply e commite os dois juntos.\n',
  'migrate.doneLocale': 'workcell migrate: factory.yaml com locale: {locale}, para as mensagens continuarem em português. Rode workcell apply e commite os dois juntos.\n',
  'migrate.doneBoth': 'workcell migrate: factory.yaml na schemaVersion 3 e com locale: {locale}, para as mensagens continuarem em português. Rode workcell apply e commite os dois juntos.\n',
};
