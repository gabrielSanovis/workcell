# Contrato: formato do preset

Vale para o preset publicado, para um fork e para um preset local (FR-002b). O preset é o blueprint
da linha e responde pela própria compatibilidade (FR-002e).

## Estrutura

```text
<preset>/
├── preset.yaml
├── stations/<id>.md
├── machines/<nome>.md      # catálogo; mesmo formato da máquina do projeto
├── bench/<estação>/*.yaml
└── compat/<versão>-<nome>.yaml   # factory.yaml de exemplo de versões anteriores
```

## `preset.yaml`

```yaml
presetSchema: 1
name: preset-exemplo
version: 1.0.0
motor: ">=0.1.0 <1.0.0"          # versões do CLI aceitas
states: [refined, mapped, specified, ready]
routes:
  Story: [refinar, spec, tickets]
  Epic:  [mapear, spec, tickets]
  Bug:   [diagnosticar]
packs:
  mattpocock:
    source: "https://github.com/mattpocock/skills"
    ref: v1.3.2
    exclude: [setup-matt-pocock-skills]   # citada no texto, mas o issue-tracker.md gerado faz o papel dela
prices:                          # USD por milhão de tokens, para mensagens de limite
  opus:   { input: 15, output: 75 }
  sonnet: { input: 3,  output: 15 }
  haiku:  { input: 1,  output: 5 }
```

## `stations/<id>.md`

```markdown
---
id: tickets
title: quebrar em tickets          # opcional
issueTypes: [Story, Epic]
accepts: [specified]
produces: ready
writes: [create_subtask, link_issues, add_comment, transition_issue]
defaultMachine: tickets-mattpocock
params:
  tamanhoMaximo: { type: string, default: "uma sessão" }
inspection:
  maxReturns: 2
  checks:
    - cada subtarefa tem critério de aceite
    - todas ligadas à issue mãe
    - bloqueios sem ciclo
    - nenhuma fatia maior que {tamanhoMaximo}
deprecated:                      # opcional (FR-002f)
  since: 1.3.0
  removedIn: 2.0.0
  replacedBy: tickets-v2
  reason: "..."
---
Contrato da estação em texto: o que recebe, o que entrega e como o inspetor confere.
```

Estação de entrada de um roteiro (refinar, mapear, diagnosticar) declara `accepts: []`: recebe
issue nova. A partir do motor 0.3.0, a estação que abre um roteiro e vem depois de outra em outro
roteiro declara em `accepts` só o estado que ela recebe nesse outro (ex.: `b` abre o roteiro X e,
no Y, vem depois de `a`: `accepts: [<estado de a>]`). No roteiro que ela abre, a issue continua
entrando nova, e o texto gerado diz os dois casos. Parâmetros aparecem como `{nome}` no corpo e nas checagens e são preenchidos na geração.

## Bancada `bench/<estação>/<caso>.yaml`

```yaml
issue:
  type: Story
  title: "..."
  description: "..."
answers:                         # para estações que entrevistam a pessoa
  - "..."
subtasks:                        # opcional: subtarefas que já existem (nova tentativa depois de falha parcial)
  - "título"
linked:                          # opcional: issues já ligadas a esta (nova tentativa da mapear)
  - "título"
changedBeforeWrite:              # opcional: a issue muda entre a leitura e a gravação (FR-020)
  description: "..."
repo:                            # opcional: arquivos do repositório de teste (caminho relativo → conteúdo);
  src/total.js: "..."            # obrigatório na diagnosticar, que reproduz o bug no código
change:                          # opcional (spec 009): segundo commit, na branch do item; null apaga o arquivo
  src/total.js: "..."
pullRequest:                     # opcional (spec 009): o pull request dessa branch, dado como texto
  title: "..."
  body: "..."
  checks: passing                # opcional: pending, passing ou failing
  reviews:                       # opcional
    - "..."
expect:
  - "a descrição tem critério de aceite que dá para testar"
```

Num caso com `repo` ou `change`, o juiz recebe também o `git diff` da pasta contra a base (o `repo`),
com a mudança do caso e o que a máquina mudou
([spec 009](../../009-repository-forge/contracts/stations.md#bench)).

Ao menos três casos por estação do primeiro corte. Nenhum dado real de cliente.

## Regras de compatibilidade (verificadas no pipeline do preset, FR-002g)

Verificadas por `workcell preset-check --previous <versão publicada>`. `compat/*.yaml` são
`factory.yaml` de exemplo, um por versão publicada, só com o que um projeto pode configurar.

- MINOR/PATCH: toda configuração em `compat/` continua válida; estação nova tem
  `defaultMachine` e todo parâmetro novo tem `default`; nenhum roteiro perde estação; nenhum
  estado some.
- Remover ou renomear estação, ou mudar `accepts`/`produces`/`writes` de forma que recuse uma
  configuração antiga: só em MAJOR, e a estação tem de ter `deprecated` numa MINOR anterior.
