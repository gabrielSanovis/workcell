# Data model: fábrica de software, primeiro corte

As entidades vivem em arquivos. Nenhuma tem banco de dados: a configuração e o preset são YAML e
Markdown com cabeçalho; o lockfile é JSON; o estado de sessão é JSON local, fora do git. Os
formatos exatos estão em [contracts/](contracts/).

## Configuração da fábrica (`factory/factory.yaml`, no projeto)

| Campo | Tipo | Regra |
|---|---|---|
| `schemaVersion` | inteiro | obrigatório; o motor aceita as versões que conhece (FR-028) |
| `name` | texto | obrigatório; identifica a fábrica no carimbo e nos avisos |
| `preset.uses` | texto | obrigatório; origem e versão do preset: pacote do feed (`@escopo/nome@x.y.z`), fork em git (`git+https://…#tag`) ou pasta local (`./caminho`) (FR-002b) |
| `tracker.type` | texto | obrigatório; nome do adaptador (`jira` no primeiro corte) |
| `tracker.mcpServer` | texto | obrigatório; nome do servidor MCP no `.mcp.json` |
| `tracker.mcpUrl` | texto `https` | opcional; endereço do servidor MCP. Com ele, o motor gerencia `mcpServers.<mcpServer>` no `.mcp.json`, com a chave só por `${access.apimKeyEnv}` |
| `tracker.project` | texto | obrigatório; chave do projeto no tracker |
| `tracker.issueTypes` | mapa tipo do roteiro → tipo real | opcional; chaves só entre os tipos dos roteiros do preset, `Subtask` e `Decision` (issues de decisão da estação mapear; sem tradução, `Task`). Sem o mapa, valem os nomes do preset; com ele, roteiro sem tipo traduzido fica indisponível (aviso) |
| `tracker.states` | mapa estado da fábrica → status real | obrigatório para todo estado que alguma estação do preset produz (FR-014, FR-021) |
| `stations.<id>.machine` | texto | opcional; nome de máquina do catálogo do preset ou de `factory/machines/`; sem valor, vale a máquina padrão da estação (FR-002d) |
| `stations.<id>.with` | mapa | opcional; só parâmetros que a estação declara, com o tipo declarado (FR-002c) |
| `defaults.engine` | `{ model, effort }` | opcional; motor das máquinas que não declaram o seu |
| `limits` | `{ usdPerRun, minutesPerRun, stations?, enforce }` | opcional; valores positivos; `stations.<id>` sobrescreve o padrão por estação (FR-032) |
| `limits.enforce` | `{ env?, default }` | chave liga/desliga; `env` é só o nome da variável (FR-033) |
| `access.apimKeyEnv` | texto | nome da variável com a chave do APIM conferida no início da sessão (FR-023) |

Regras de validação (FR-005, FR-002, FR-002c):

- `stations` só pode citar estações que o preset tem; uma chave desconhecida é erro com os três
  caminhos para mudar a estrutura (FR-002a).
- Campos de estrutura (`routes`, `inspection`, contrato) são recusados no `factory.yaml`.
- Nenhum campo pode desligar invariante (aval, carimbo, merge, segredos).
- Segredo só por nome de variável (FR-004): qualquer campo que pareça valor de chave é recusado.

## Preset (pacote, fork ou pasta local)

Um diretório com `preset.yaml`, `stations/*.md`, `machines/*.md`, `bench/<estação>/*.yaml` e
`compat/*.yaml` (configurações de exemplo das versões anteriores, FR-002g).

| Campo de `preset.yaml` | Regra |
|---|---|
| `presetSchema` | versão do formato do preset |
| `name`, `version` | versão semântica; a compatibilidade é do preset (FR-002e) |
| `motor` | faixa de versões do motor que o preset aceita |
| `states` | estados da fábrica que o preset usa |
| `routes` | tipo de issue → lista ordenada de estações (FR-012) |
| `packs` | pacotes externos de skills: origem, tag (ex.: `mattpocock/skills` `v1.3.2`) e `exclude`, as skills citadas no texto que não são copiadas (ex.: o setup do pacote, que o `docs/agents/issue-tracker.md` gerado substitui) |
| `prices` | preço por milhão de tokens de entrada e saída por modelo, para a estimativa de custo (FR-032) |

## Estação (`stations/<id>.md` no preset)

| Campo do cabeçalho | Regra |
|---|---|
| `id` | único no preset; igual ao nome do arquivo |
| `title` | opcional; o que a estação faz, em poucas palavras (vai na descrição da skill de entrada) |
| `accepts` | estados da fábrica em que a issue pode entrar; vazio = issue nova, ainda sem estado da fábrica (estação de entrada de um roteiro) |
| `produces` | estado ao terminar (FR-014) |
| `issueTypes` | tipos de issue aceitos |
| `writes` | escritas abstratas permitidas: `update_issue`, `create_issue`, `create_subtask`, `link_issues`, `transition_issue`, `add_comment` |
| `defaultMachine` | máquina sugerida (FR-002d) |
| `params` | parâmetros com tipo e valor padrão |
| `inspection` | checagens da saída e `maxReturns: 2` (FR-013) |
| `deprecated` | opcional: `since`, `removedIn`, `replacedBy`, `reason` (FR-002f) |

O corpo descreve o contrato e o roteiro da inspeção em texto, que o inspetor lê.

Encadeamento (validação): para cada roteiro, o `produces` de uma estação está no `accepts` da
seguinte.

## Máquina (`machines/<nome>.md`, no preset ou no projeto)

| Campo do cabeçalho | Regra |
|---|---|
| `station` | a estação que ocupa |
| `version` | versão semântica da máquina; vai no carimbo |
| `tooling` | skill que a máquina usa: `{ pack, skill }` ou `{ local: caminho }` |
| `engine` | `{ model, effort }` |
| `operator` | `claude-code` no primeiro corte |
| `can` | subconjunto de `writes` da estação (FR-005) |

## Adaptador do tracker (código do motor)

Traduz cada escrita abstrata para a ferramenta do MCP (ex.: `transition_issue` →
`jira_transition_issue`; `create_subtask` → `jira_create_issue` com `issue_type` `Subtask` e
`parent`), declara o formato de texto (Jira: formatação de texto do Jira) e gera o
`docs/agents/issue-tracker.md`. Interface única para todo tracker (FR-022).

## Lockfile (`factory/factory.lock.json`, gerado)

| Campo | Conteúdo |
|---|---|
| `lockVersion` | versão do formato |
| `motor` | versão do CLI que gerou |
| `locale` | idioma em que os gerados saíram (`en` ou `pt-BR`, o `locale` do `factory.yaml`); ausente num lockfile de antes do campo, vale `pt-BR` |
| `preset` | `{ uses, resolved, version, sha256 }` |
| `packs.<nome>` | `{ source, ref, commit, files: { caminho: sha256 } }`, com as dependências das skills |
| `generated` | `{ caminho: sha256 }` de cada arquivo gerado, e as chaves gerenciadas dos arquivos compartilhados (`settings.json`, `.mcp.json`, `CLAUDE.md`) |
| `adopted` | arquivos adotados e o hash que tinham antes (FR-008a) |

## Arquivo gerado

Todo arquivo inteiro gerado tem um cabeçalho "gerado pelo workcell apply; não edite". Em arquivos
compartilhados com conteúdo escrito à mão, o motor gerencia só as próprias chaves (JSON) ou o
próprio bloco entre marcadores (Markdown) e registra quais no lockfile (FR-008).

## Carimbo (texto anexado a cada escrita)

`fábrica <nome> · estação <id> · máquina <nome>@<versão> · <modelo> <esforço> · aval de <pessoa>`,
no formato de texto do tracker (FR-018, FR-019).

## Configuração local (`factory/local.yaml`, fora do git)

| Campo | Uso |
|---|---|
| `person` | nome de quem dá o aval, perguntado na primeira sessão |
| `limits.enforce` | desliga ou liga os limites neste computador (FR-033) |
| `role` | `reader` nos clones criados pelo instalador: a atualização só baixa (FR-024a) |

## Estado de sessão (`.claude/factory/state/<sessão>.json`, fora do git)

Estação em execução, hora de início, posição no transcript no início e consumo estimado; usado pelos
limites (FR-032) e apagado ao fim da estação. Guarda também a última inspeção (veredito, hora e o
texto que o inspetor recebeu), as reprovações e se a estação parou por elas (FR-013); sem inspeção
aprovada, nenhuma escrita passa.

## Transições da issue

```text
(novo) --refinar--> refined --spec--> specified --tickets--> ready
(novo) --mapear--> mapped --spec--> specified --tickets--> ready
(novo, Bug) --diagnosticar--> ready
```

Cada estado da fábrica vira o status real pelo `tracker.states`. A inspeção reprovada não muda o
estado; a terceira reprovação para a estação sem gravar.
