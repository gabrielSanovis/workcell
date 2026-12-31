# workcell

[English](README.md) | Português

Factory as Code para agentes de código com IA: uma fábrica de software determinística e com
lockfile, que leva uma tarefa do tracker por estações de agentes, com inspeção e aval humano em
toda escrita. Hoje suporta Claude Code e Jira.

```mermaid
flowchart TB
  J[(Jira)] -->|issue| S
  subgraph S [Estação]
    direction LR
    M["Máquina<br/>skill + modelo"] --> L[Lote] --> I{{Inspetor}}
    I -->|REJECTED| M
  end
  S -->|APPROVED| G
  subgraph G [Nada é gravado sem uma pessoa]
    direction LR
    B[(Board local)] --> A{{"Aval humano<br/>conversa ou board"}}
  end
  G -->|escrita com carimbo| K[(Jira)]
  style A stroke-width:4px
```

A issue passa por uma estação de cada vez, na ordem que o tipo dela define. No
[preset de exemplo](presets/example/), uma Story passa por `refine` → `spec` → `tickets`, um Epic
por `map` → `spec` → `tickets`, e um Bug por `diagnose` → `decide`.

Cada projeto descreve a sua fábrica em `factory/factory.yaml`: o preset (as estações, os roteiros,
as máquinas e as inspeções), o tracker e os limites. O `workcell` lê essa configuração e gera, de
forma determinística e com lockfile, tudo o que o agente precisa: skills de entrada, agentes
inspetores, hooks, permissões, o servidor MCP do board local e a documentação do tracker para os
agentes. Os arquivos gerados vão commitados; quem só usa a fábrica abre o projeto e já tem tudo.

> A documentação está em inglês e em português. As mensagens da CLI, dos hooks e do board
> seguem o `locale` da fábrica (`en` ou `pt-BR`).

## Por que

- **Determinística:** a mesma configuração gera sempre os mesmos arquivos, e o lockfile prova isso no CI.
- **Inspecionada:** um agente inspetor confere cada lote antes que ele possa ser gravado.
- **Com aval de uma pessoa:** nada é gravado no tracker sem aval humano.

## Como funciona

| Na fábrica | O que é |
|---|---|
| **Estação** | uma etapa do SDLC no roteiro (por exemplo: descoberta, especificação, quebra, implementação, revisão ou diagnóstico): o que aceita, o que entrega, as escritas permitidas e a inspeção |
| **Máquina** | quem faz o trabalho na estação: a skill, o modelo e o esforço, o operador e as permissões |
| **Roteiro** | a sequência de estações por tipo de issue (por exemplo, Feature: `descoberta` → `spec` → `implementação` → `revisão`, ou Bug: `diagnóstico` → `correção` → `verificação`) |
| **Inspeção** | um agente inspetor confere a saída da máquina antes de qualquer gravação |
| **Lote** | tudo o que a estação quer gravar, num envelope com HTML restrito, convertido por código para cada destino |
| **Aval** | nada vai para o tracker sem a pessoa ver o lote e confirmar, pela conversa ou pelo board |
| **Carimbo** | toda escrita leva a marca da fábrica: estação, máquina e quem deu o aval |
| **Board local** | o estado de cada item e de cada escrita, fora do repositório; a fábrica segue quando o Jira cai, e a sincronização pode ser feita à mão |

O board local abre dentro da conversa. Aqui, a `DEMO-24` tem uma spec esperando o aval, e os outros
itens já estão no Jira ou ainda não foram trabalhados:

![Board local com cinco itens nas colunas Na origem, Refinada, Mapeada, Especificada e Pronta para dev; a DEMO-24 está marcada "a subir"](docs/img/board.pt-BR.png)

Ao abrir o item, aparecem o texto exato que vai ser gravado e o botão para aprovar:

![Detalhe da DEMO-24 com a spec convertida e os botões "Aprovar para Jira" e "Subir para Jira"](docs/img/board-approval.pt-BR.png)

O texto das issues é tratado como dado, nunca como instrução: os casos da bancada incluem tentativas
de prompt injection.

## Suportado hoje

O `workcell` fala com o provedor de agente e com o tracker por adaptadores, para que as estações,
os roteiros, os lotes e o board local não dependam de um único fornecedor:

- **Provedor de agente:** [Claude Code](https://claude.com/claude-code) (skills em `.claude/`,
  agentes inspetores, permissões e hooks em Node). Claude Code 2.1.295 ou mais novo: dele em diante,
  a escrita é recusada quando o hook da fábrica não consegue começar (sem o Node, por exemplo); o
  `workcell doctor` avisa um mais antigo.
- **Sistema operacional:** Windows, macOS e Linux, com o mesmo `.claude/settings.json` commitado. Os
  hooks e a linha de status rodam `node .claude/factory/hooks.mjs <hook>`.
- **Tracker:** Jira (via `mcp-atlassian` ou servidor MCP compatível) ou GitHub Issues (pelo servidor
  MCP oficial do GitHub), além do board local embutido. O seu preset pode trazer o adaptador de outro
  tracker que tenha um servidor MCP ([como](docs/guide.pt-BR.md#um-adaptador-para-outro-tracker)).
- **Forge:** pull requests do GitHub (opcional). O [preset SDLC](presets/sdlc/) implementa um ticket numa
  branch, abre um pull request em rascunho, descreve a mudança para quem revisa e quem testa, revisa, testa e prepara o merge, que uma pessoa confirma a cada vez
  ([como](docs/guide.pt-BR.md#pull-requests-e-revisões)).

## Começar

Requer Node 24, git e o Claude Code 2.1.295 ou mais novo, no Windows, no macOS ou no Linux.

No seu projeto, instale o pacote com a versão fixa (o lockfile da fábrica registra a versão do
motor, e o pipeline confere os gerados com ela):

```bash
npm install --save-dev --save-exact workcell
```

Copie [`presets/example`](presets/example/) deste repositório para `factory/preset` (o preset não
vai no pacote) e rode:

```bash
npx workcell validate      # confere configuração, preset, máquinas e invariantes
npx workcell plan          # mostra o que o apply mudaria
npx workcell apply         # gera os arquivos e o factory/factory.lock.json
```

O primeiro `validate` e o `apply` precisam de git e de rede, para clonar os pacotes de skills que as
máquinas citam (o do exemplo é o `mattpocock/skills`).

Um `factory/factory.yaml` mínimo, com o preset de exemplo copiado para o projeto:

```yaml
schemaVersion: 4
name: meu-projeto
locale: pt-BR
preset:
  uses: ./factory/preset
targets:            # onde os produtos moram e as escritas vão
  jira:
    mcpServer: mcp-atlassian
    project: DEMO
    approval: ask
origins:            # de onde vem a matéria-prima: uma, a pessoa rodando uma estação
  jira: { target: jira, trigger: manual }
products:           # onde cada produto do preset mora em cada destino
  refined: { lives: { jira: { status: "Refinada" } } }
  mapped: { lives: { jira: { status: "Mapeada" } } }
  specified: { lives: { jira: { status: "Especificada" } } }
  ready: { lives: { jira: { status: "Pronta para dev" } } }
```

O guia completo está em [docs/guide.pt-BR.md](docs/guide.pt-BR.md), e o desenho, em [docs/specs](docs/specs/). Os termos e os
códigos de diagnóstico estão no [glossário](docs/glossary.md), em inglês.

## Comandos

| Comando | O que faz |
|---|---|
| `workcell validate [--json]` | Valida configuração, preset, máquinas, roteiros, permissões e invariantes. |
| `workcell plan [--check] [--json]` | O que o `apply` mudaria, com a diferença, e o grafo da planta em Mermaid (nós e arestas no `--json`). Com `--check`, sem rede, falha se um gerado não bate com a configuração e o lockfile (pipeline). |
| `workcell apply` | Gera os arquivos e atualiza `factory/factory.lock.json`. |
| `workcell doctor [--json]` | O diagnóstico do início de sessão no terminal, as checagens do board e, com o GitHub Issues ou um adaptador do preset com leitura de teste, o acesso ao destino. |
| `workcell migrate [--check] [--json]` | Atualiza o `factory.yaml` (da `schemaVersion` 1, 2 ou 3 para a 4, e `locale: pt-BR` quando uma planta na 1 ou na 2 não tem `locale`), sem mexer em comentários e ordem. |
| `workcell installer [--out <arquivo>]` | Gera o instalador de primeiro acesso para quem não usa git (produto e QA). |
| `workcell update <pacote\|preset> [--to <versão>]` | Sobe a versão de um pacote de skills ou do preset e mostra a diferença por skill. |
| `workcell bench <estação> [--machine <nome>] [--runs <1-10>]` | Roda a bancada da estação com o `claude -p`, sem servidor MCP. |
| `workcell preset-check [--previous <origem>]` | No repositório de um preset: `compat/` e regras de versão contra a última publicada. |

Todos aceitam `--dir <pasta>`. Saída: `0` ok, `1` validação ou diferença, `2` uso, `3` dependência
externa (rede, feed, git), `4` `schemaVersion` desconhecida.

| Variável | Uso |
|---|---|
| `LOCALAPPDATA` (Windows), ou `XDG_CACHE_HOME` (padrão `~/.cache`) | cache dos pacotes de skills e dos presets baixados (`workcell/packs/`) |
| `LOCALAPPDATA` (Windows), ou `XDG_DATA_HOME` (padrão `~/.local/share`) | o board local de cada fábrica (`workcell/boards/<fábrica>/`) |
| a de `targets.<nome>.keyEnv` | a chave do servidor MCP do destino, quando ele pede uma: só a referência vai no `.mcp.json`, e o `doctor` e o início de sessão conferem se a variável existe |

## Código

1. `config/`: lê `factory.yaml`, `factory/local.yaml` e as máquinas, e confere contra o preset.
2. `preset/`: resolve a origem (pasta, feed ou git), lê o preset e confere compatibilidade.
3. `packs/` e `generate/vendor.ts`: copia as skills externas de um clone raso da tag no cache.
4. `generate/`: skills de entrada, inspetores, hooks, manifest e as chaves da fábrica nos arquivos
   compartilhados; `plan.ts` compara com o disco e o lockfile.
5. `hooks/`: os hooks e a linha de status (aval, carimbo, inspeção, limites, início de sessão, aval
   pelo board), num bundle só, o `.claude/factory/hooks.mjs`. Leem só o `manifest.json` gerado, o
   `factory/local.yaml` e o board, nunca o YAML da fábrica, e chamam os comandos do board no mesmo
   processo.
6. `tracker/`: a interface do adaptador, os adaptadores declarativos como dado (`adapters/jira/` e `adapters/github/`, lidos por `declarative/`, como os que um preset traz), a suíte de conformidade e os conversores do HTML do lote para o markup de cada destino.
7. `lote/`: o parser do envelope e do HTML restrito, a normalização e o hash do texto.
8. `board/`: o servidor MCP do board, a tela (MCP App), o armazenamento em JSON e os comandos que
   os hooks chamam.

## Desenvolvimento

```bash
npm install
npm test        # build + testes
npm run lint
npm run smoke   # gera o .tgz, instala numa pasta vazia e roda o comando instalado
```

Os testes não usam rede: git, npm e `claude` são falsos (`src/testing/`). Os testes dos hooks rodam
o `hooks.mjs` gerado com o `node`, como o Claude Code; no CI, no Windows, no macOS e no Linux. Só os
testes do instalador do Windows precisam do PowerShell (`pwsh` ou `powershell.exe`) e são pulados
onde não há nenhum. O `npm run build` gera o `dist/` (testes), o `bin/board.mjs` (o servidor do
board, minificado, até 1,5 MB), o `bin/hooks.mjs` (os hooks, minificados, até 512 KB) e o
`bin/workcell.js`, o pacote publicado, num arquivo só.

## Publicar uma versão

1. Suba a versão no `package.json` e registre a mudança no [CHANGELOG](CHANGELOG.md), num PR.
2. Depois do merge, crie a tag na `main` e envie: `git tag v0.3.0 && git push origin v0.3.0`.
3. O workflow `release` confere a tag contra o `package.json`, roda os gates e põe a versão em
   estágio no npm pelo trusted publishing, com procedência (provenance).
4. Um mantenedor aprova com 2FA, no npmjs.com ou com `npm stage list` e `npm stage approve <id>`.
   Só então a versão fica pública: o trusted publisher só tem a permissão de estágio.

## Licença

[MIT](LICENSE).
