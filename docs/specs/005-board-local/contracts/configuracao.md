# Contrato: configuração `schemaVersion` 2

Só o que muda em relação a [004/contracts/configuracao.md](../../004-fabrica-primeiro-corte/contracts/configuracao.md).

## `factory/factory.yaml`

```yaml
schemaVersion: 2
name: meu-projeto
# Idioma das mensagens: en (padrão, quando falta) ou pt-BR. O factory/local.yaml pode sobrepor (issue #52).
locale: pt-BR

preset:
  uses: ./presets/exemplo

# Um bloco por destino. A lista de destinos permitidos são os nomes dos blocos; não há ordem.
trackers:
  # Opcional: sem este bloco vale o padrão (estados com o próprio nome). Não pode ser desabilitado.
  local:
    states:
      refined: Refinada
      mapped: Mapeada
      specified: Especificada
      ready: Pronta para dev

  jira:                          # type: jira (padrão: o nome do bloco)
    mcpServer: mcp-atlassian
    mcpUrl: "https://mcp.example.com/jira-mcp/mcp"
    project: DEMO
    approval: ask                # destino externo: só "ask" nesta versão
    # enabled: false             # desliga o destino sem apagar o bloco
    # source: false              # deixa de ler as issues dele como origem
    issueTypes:
      Story: "História"
      Epic: "Épico"
      Decision: "Tarefa"
    states:
      refined: "Analysis"
      mapped: "Analysis"
      specified: "Analysis"
      ready: "To Dev"
    # Opcional (motor 0.3.0): status próprios de um tipo do preset cujo workflow é outro. Vale
    # antes de `states` para as issues desse tipo (o board resolve pelo tipo lido na origem).
    statesByType:
      Incident:                  # todos os estados do roteiro dele; o que faltar usa states, com aviso
        refined: "Triaged"
        ready: "Accepted"

limits: { ... }                  # igual à spec 004
access:
  apimKeyEnv: TRACKER_MCP_KEY
```

Campos e regras de cada bloco em [data-model.md](../data-model.md#destino-trackersnome).

## Validação

| Situação | Resultado | Onde aponta |
|---|---|---|
| `schemaVersion: 1` com `tracker:` | passa com aviso: "existe a schemaVersion 2; rode `workcell migrate`" | `schemaVersion` |
| `schemaVersion: 2` com `tracker:` (singular) | erro: use `trackers` | `tracker` |
| bloco com `type` desconhecido | erro com os tipos aceitos | `trackers.<nome>.type` |
| `trackers.local.enabled: false` | erro | `trackers.local.enabled` |
| destino externo com `approval` diferente de `ask` | erro: nesta versão destino externo sempre pede aval | `trackers.<nome>.approval` |
| destino habilitado sem tradução de um estado que uma estação de roteiro disponível produz (em `states` ou, para todos esses roteiros, em `statesByType`) | erro com o estado | `trackers.<nome>.states` |
| `statesByType` com tipo sem roteiro no preset, ou com estado que o preset não tem | erro | `trackers.<nome>.statesByType.<tipo>` |
| `statesByType` de um tipo cujo nome real em `issueTypes` é também o de outro tipo | erro (`tipo-compartilhado`): o board acha o status pelo nome real | `trackers.<nome>.statesByType.<tipo>` |
| `statesByType` de um tipo sem um estado que o roteiro dele produz | passa com aviso (`status-geral-no-tipo`): usa o status geral | `trackers.<nome>.statesByType.<tipo>.<estado>` |
| nenhum destino externo habilitado, mais de um, ou o habilitado com `source: false` | erro: nesta versão a fábrica precisa de exatamente um destino externo habilitado, que também é a origem das issues (as estações leem a issue nele) | `trackers` |
| dois blocos com o mesmo `mcpServer` | erro | `trackers.<nome>.mcpServer` |
| `locale` fora de `en` e `pt-BR` (no `factory.yaml` ou no `factory/local.yaml`) | erro (`locale-invalido`) com os idiomas aceitos | `locale` |
| destino `jira` sem `issueTypes` de um tipo que um roteiro usa | igual à spec 004, por destino | `trackers.<nome>.issueTypes` |

## Migração (`workcell migrate`)

Desde a 0.41.0 o `migrate` vai até a `schemaVersion` 3, que tem o formato da 2 e gera os nomes em
inglês (issue #53, `docs/glossary.md`): da 2 muda só o número; da 1, faz o que está abaixo e grava
3. Ele também renomeia o `instalar-<fábrica>.ps1` da raiz do projeto para `install-<fábrica>.ps1`.
O `workcell apply` que segue troca os inspetores, que o `plan` mostra como `renomear`.

- Entrada: um `factory.yaml` na `schemaVersion` 1. Saída: o mesmo arquivo na 2, com
  `tracker:` renomeado para `trackers.<tipo>:` (sem o campo `type`), `approval: ask` acrescentado e
  `schemaVersion: 2`.
- Comentários, ordem das chaves e o resto do arquivo ficam como estavam (edição no documento YAML,
  não reescrita).
- O bloco `local` não é escrito: o padrão vale até alguém querer traduzir os estados.
- Sem `locale` (na 1 ou na 2), grava `locale: pt-BR` na linha depois do `name`: a fábrica que já
  existia continua em português, e só quem pedir passa para o inglês (issue #52).
- Rodar de novo num arquivo já na 2 e com `locale` não muda nada e sai com `0`.
- O motor aceita a `schemaVersion` 1 até a próxima versão MAJOR (Princípio VIII); a geração dá o
  mesmo resultado para a 1 e para a 2 migrada.
