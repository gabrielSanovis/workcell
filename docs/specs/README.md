# Especificações

Os documentos de desenho das duas primeiras versões do workcell, escritos com o
[Spec Kit](https://github.com/github/spec-kit). Os comentários do código citam os requisitos
(`FR-…`) e as decisões (`R…`) daqui.

| Versão | Pasta | O que trouxe |
|---|---|---|
| 0.1.0 | [004-fabrica-primeiro-corte](004-fabrica-primeiro-corte/) | o motor, o preset, os hooks de aval, carimbo, inspeção e limites, o instalador |
| 0.2.0 | [005-board-local](005-board-local/) | o board local, o lote em envelope com HTML restrito, o aval pelo board, a `schemaVersion` 2 |
| 0.41.0 | [006-multiplataforma](006-multiplataforma/) | hooks and status line in Node on Windows, macOS, and Linux, failing closed without Node (`research.md` only) |
| next | [007-plant-products](007-plant-products/) | plant `schemaVersion` 4 and preset `presetSchema` 2: targets, origins, products and lines in place of tracker states and routes (draft, issue #73) |
| next | [008-declarative-adapter](008-declarative-adapter/) | the target adapter as data in the preset, with operation classes (read, local, external, irreversible) that generate the guards; Jira and GitHub as built-in declarative adapters (draft, issue #107) |
| next | [009-repository-forge](009-repository-forge/) | the repository and its forge as a second target: item branch, commits, pull request, review and merge with their classes and guards, and the stations `implement` and `review` (draft, issue #120) |
| next | [010-unattended-lines](010-unattended-lines/) | `workcell run` and `workcell serve`: lines started by an event, a schedule or a delivery, with signed asynchronous approval; watchers and the scope of independent lines (draft, issue #78, with #79 and #80) |

Cada pasta tem a `spec.md` (o que e por quê), a `research.md` (as decisões), o `data-model.md` e os
`contracts/` (os formatos: configuração, CLI, hooks, gerados, preset, board e lote).

## Princípios

As specs e o código citam as regras do projeto pelo número:

| Princípio | Regra |
|---|---|
| I | o agente escreve no tracker só pelo servidor MCP dele, nunca por API direta |
| II | nenhuma escrita num destino externo sem o aval explícito de uma pessoa (exceção: o push da branch do item, [009, R3](009-repository-forge/research.md#r3-the-class-of-each-operation)) |
| IV | o núcleo não conhece o tracker: tudo do Jira fica no adaptador |
| V | segredo nunca vai em arquivo: só o nome da variável de ambiente |
| VI | what runs on the user's computer is Node 24, with nothing else to install; PowerShell only in the Windows installer ([006, R2](006-multiplataforma/research.md#r2-principle-vi)) |
| VII | testes sem rede: git, npm, o tracker e o `claude` são falsos nos testes |
| VIII | a fábrica é configurada por código e versionada no repositório do projeto |

## Nomes que mudaram desde as specs

As specs ficaram como foram escritas. Desde então:

- o CLI `factory` passou a se chamar `workcell`, e o pacote está na raiz deste repositório;
- o guia `docs/fabrica.md` agora é o [`docs/guide.pt-BR.md`](../guide.pt-BR.md);
- a variável da chave do servidor MCP saiu de `access.apimKeyEnv` (global) e foi para cada destino,
  em `trackers.<nome>.keyEnv` e `keyHeader` (a `schemaVersion` 1 ainda aceita o nome antigo);
- os códigos de diagnóstico passaram para o inglês na 0.41.0 (`hook-nao-bloqueia` →
  `hook-not-blocking`...); os termos e a tabela de códigos estão no [glossário](../glossary.md);
- the PowerShell hooks (`.claude/factory/hooks/*.ps1` and `statusline.ps1`) became one Node bundle,
  `.claude/factory/hooks.mjs` ([006, R1](006-multiplataforma/research.md#r1-language-of-the-generated-hooks-revised));
- o plano de implementação (`plan.md`) e a lista de tarefas (`tasks.md`) de cada versão não vieram.
