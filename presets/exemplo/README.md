# Preset de exemplo

O blueprint de uma linha completa para o primeiro corte da fábrica: estados, roteiros, estações,
máquinas, inspeções e bancada. Só dados; o `workcell` lê esta pasta. Copie para o seu projeto
(`preset.uses: ./factory/preset`) ou publique a sua versão num feed ou num repositório git.

A mesma linha em inglês está em [`presets/example`](../example/README.md).

| Pasta ou arquivo | O que tem |
|---|---|
| `preset.yaml` | nome, versão, faixa do motor, estados, roteiros, pacotes de skills externas e preços por modelo |
| `stations/` | uma estação por arquivo: o que aceita, o que entrega, as escritas permitidas, os parâmetros e a inspeção |
| `machines/` | o catálogo de máquinas: skill, modelo e esforço, permissões |
| `bench/<estação>/` | os casos da bancada, ao menos três por estação, num domínio fictício (uma livraria online) |
| `compat/` | um `factory.yaml` mínimo por versão, que toda versão seguinte tem de aceitar |

O formato de cada arquivo está em
[contracts/preset.md](../../docs/specs/004-fabrica-primeiro-corte/contracts/preset.md).

## Roteiros e estações

| Tipo | Roteiro |
|---|---|
| Story | refinar → spec → tickets |
| Epic | mapear → spec → tickets |
| Bug | diagnosticar → decidir |

No roteiro de Bug, `decidir` recomenda a rota no comentário e mantém o status `ready`: um Bug com
rota `spec` fica em "pronta para dev" junto dos Bugs só diagnosticados, e a pessoa abre a Story
ligada ao Bug que a decisão pede, que segue o roteiro da Story. Um estado próprio para Bug decidido está previsto para
quando o roteiro chegar à implementação (etapa 2 da issue #90).

| Estação | Máquina padrão | Skill ([mattpocock/skills](https://github.com/mattpocock/skills) v1.3.2) | Motor |
|---|---|---|---|
| refinar | grill-me | grill-me | opus high |
| mapear | wayfinder | wayfinder (só desenha o mapa) | opus high |
| spec | spec-mattpocock | to-spec | opus high |
| tickets | tickets-mattpocock | to-tickets | sonnet medium |
| diagnosticar | diagnose | diagnosing-bugs (até a fase 4, sem correção) | sonnet medium |
| decidir | decide | grill-me (a decisão de correção e a rota, sem correção) | opus high |

O texto das estações não cita formato de tracker: a estação escreve o lote num envelope com HTML
restrito, e o motor converte para cada destino
([contracts/lote.md](../../docs/specs/005-board-local/contracts/lote.md)).

## Compatibilidade

A compatibilidade é responsabilidade do preset, com versão semântica:

- **MINOR e PATCH** aceitam toda configuração em `compat/` sem mudança. Estação nova chega com
  máquina padrão e parâmetros com valor padrão; nenhum roteiro perde estação; nenhum estado some;
  nenhuma estação perde escrita, estado aceito ou parâmetro, nem muda o que produz.
- **MAJOR** pode tirar ou renomear estação, mas só uma que estava depreciada numa MINOR anterior
  (`deprecated` com `since`, `removedIn`, `replacedBy` e `reason`).

Para conferir antes de publicar:

```bash
npx workcell preset-check --dir presets/exemplo --previous "@escopo/seu-preset@1.0.0"
```

Suba juntas a versão do `package.json` e a do `preset.yaml` (o `preset-check` recusa versões
diferentes), acrescente em `compat/` um `factory.yaml` mínimo da versão nova e rode a bancada das
estações que mudaram (`workcell bench <estação>`).
