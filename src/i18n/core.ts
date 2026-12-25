import { translator } from './locale.js';

/** Mensagens comuns: o uso do CLI, os resumos dos comandos e a leitura tipada dos arquivos. */
export const en = {
  'cli.usage': `Usage: workcell <command> [--dir <folder>] [--json]

  validate          validates the configuration, the preset, the machines and the requested skills
  plan [--check]    shows what apply would change; with --check, fails if the generated files are out of date (pipeline)
  apply             generates the agent files and updates the lockfile
  doctor            the same check as the session start: factory up to date, key, lockfile
  installer [--out <file>]
                    generates the first-run installer for product and QA
  update <pack|preset> [--to <version>]
                    bumps a skill pack or the preset and shows the difference
  bench <station> [--machine <name>] [--runs <1-10>]
                    runs the station's bench with claude -p, without writing to the tracker
  preset-check [--previous <source>]
                    in the preset repository (--dir): validates compat/ and the versioning rules
  migrate [--check] brings factory/factory.yaml up to date (schemaVersion 4: targets, origins and products), without touching the rest
  --version         CLI version

Exit codes: 0 ok, 1 validation or difference, 2 usage, 3 external dependency, 4 unknown schemaVersion.
`,
  'cli.doctorOk': 'workcell doctor: all good\n',
  'cli.installerDone': 'workcell installer: {file}\nShare the file with product and QA; it holds no secret.\n',
  'cli.factorySummary': 'factory {name}, preset {preset}@{version}, {stations} stations',
  'cli.validateOk': 'workcell validate: ok ({what})\n',
  'cli.checkDiffers': 'workcell plan --check: the generated files do not match the configuration\n{changes}Run workcell apply and commit the result.\n',
  'cli.checkOk': 'workcell plan --check: ok ({what})\n',
  'cli.nothingToChange': 'workcell {command}: nothing to change\n',
  'cli.planGraph': '\nPlant graph (Mermaid):\n{mermaid}',
  'cli.changesHead': '{create} to create, {change} to change, {adopt} to adopt, {remove} to remove\n',
  'cli.change.criar': 'create',
  'cli.change.alterar': 'change',
  'cli.change.adotar': 'adopt',
  'cli.change.remover': 'remove',
  'cli.change.renomear': 'rename',
  'cli.changesRenames': ', {rename} to rename\n',
  'diag.warning': 'warning: ',
  'check.map': 'should be a map (key: value)',
  'check.text': 'should be a non-empty text',
  'check.textList': 'should be a list of texts',
  'check.positive': 'should be a positive number',
  'check.boolean': 'should be true or false',
  'check.envName': 'should be only the name of an environment variable (letters, digits and _), never its value',
  'check.invariant': 'human approval, the stamp, the confirmation before writing, the merge and the secrets are engine rules and cannot be configured (Principles II and V).',
  'check.unknownField': 'unknown field; the accepted ones here are: {allowed}',
  'check.required': 'required field',
  'check.secret': 'the value looks like a key or token. A secret never goes in a file: use only the name of the environment variable.',
  'files.yamlInvalid': 'invalid YAML: {detail}',
  'files.yamlInvalidAt': 'invalid YAML at line {line}: {detail}',
  'files.noFrontmatter': 'missing the header between "---" lines at the start of the file',
  'files.frontmatterOpen': 'the header does not close with a "---" line',
} as const satisfies Record<string, string>;

export const ptBR: Record<keyof typeof en, string> = {
  'cli.usage': `Uso: workcell <comando> [--dir <pasta>] [--json]

  validate          valida a configuração, o preset, as máquinas e as skills pedidas
  plan [--check]    mostra o que o apply mudaria; com --check, falha se os gerados não batem (pipeline)
  apply             gera os arquivos do agente e atualiza o lockfile
  doctor            o mesmo diagnóstico do início de sessão: fábrica atualizada, chave, lockfile
  installer [--out <arquivo>]
                    gera o instalador de primeiro acesso para produto e QA
  update <pacote|preset> [--to <versão>]
                    sobe a versão de um pacote de skills ou do preset e mostra a diferença
  bench <estação> [--machine <nome>] [--runs <1-10>]
                    roda a bancada da estação com o claude -p, sem gravar no tracker
  preset-check [--previous <origem>]
                    no repositório do preset (--dir): valida compat/ e as regras de versão
  migrate [--check] atualiza o factory/factory.yaml (schemaVersion 4: targets, origins e products), sem mexer no resto
  --version         versão do CLI

Códigos de saída: 0 ok, 1 validação ou diferença, 2 uso, 3 dependência externa, 4 schemaVersion desconhecida.
`,
  'cli.doctorOk': 'workcell doctor: tudo certo\n',
  'cli.installerDone': 'workcell installer: {file}\nCompartilhe o arquivo com produto e QA; ele não tem segredo.\n',
  'cli.factorySummary': 'fábrica {name}, preset {preset}@{version}, {stations} estações',
  'cli.validateOk': 'workcell validate: ok ({what})\n',
  'cli.checkDiffers': 'workcell plan --check: os arquivos gerados não batem com a configuração\n{changes}Rode workcell apply e commite o resultado.\n',
  'cli.checkOk': 'workcell plan --check: ok ({what})\n',
  'cli.nothingToChange': 'workcell {command}: nada a mudar\n',
  'cli.planGraph': '\nGrafo da planta (Mermaid):\n{mermaid}',
  'cli.changesHead': '{create} a criar, {change} a alterar, {adopt} a adotar, {remove} a remover\n',
  'cli.change.criar': 'criar',
  'cli.change.alterar': 'alterar',
  'cli.change.adotar': 'adotar',
  'cli.change.remover': 'remover',
  'cli.change.renomear': 'renomear',
  'cli.changesRenames': ', {rename} a renomear\n',
  'diag.warning': 'aviso: ',
  'check.map': 'deveria ser um mapa (chave: valor)',
  'check.text': 'deveria ser um texto não vazio',
  'check.textList': 'deveria ser uma lista de textos',
  'check.positive': 'deveria ser um número positivo',
  'check.boolean': 'deveria ser true ou false',
  'check.envName': 'deveria ser só o nome de uma variável de ambiente (letras, números e _), nunca o valor',
  'check.invariant': 'o aval humano, o carimbo, a confirmação antes de gravar, o merge e os segredos são regras do motor e não se configuram (Princípios II e V).',
  'check.unknownField': 'campo desconhecido; os aceitos aqui são: {allowed}',
  'check.required': 'campo obrigatório',
  'check.secret': 'o valor parece uma chave ou token. Segredo nunca vai em arquivo: use só o nome da variável de ambiente.',
  'files.yamlInvalid': 'YAML inválido: {detail}',
  'files.yamlInvalidAt': 'YAML inválido na linha {line}: {detail}',
  'files.noFrontmatter': 'falta o cabeçalho entre linhas "---" no início do arquivo',
  'files.frontmatterOpen': 'o cabeçalho não fecha com uma linha "---"',
};

/** The `t` of this area only: what the hooks read a file with does not bring the whole catalog to their bundle. */
export const tCore = /* @__PURE__ */ translator(en, ptBR);
