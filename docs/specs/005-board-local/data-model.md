# Data Model: board local da fábrica

Entidades novas ou que mudam em relação à [spec 004](../004-fabrica-primeiro-corte/data-model.md).
Formatos de arquivo em [contracts/](contracts/).

## Destino (`trackers.<nome>`)

| Campo | Regra |
|---|---|
| nome | chave do bloco; `[a-z][a-z0-9-]*`; `local` é reservado para o board |
| `type` | padrão: o nome; um dos tipos conhecidos (`local`, `jira`) |
| `enabled` | padrão `true`; `local` não aceita `false` |
| `approval` | só `ask` para destino externo; não existe no `local` |
| `source` | padrão `true` para `jira`; o destino também é lido como origem |
| `mcpServer`, `mcpUrl`, `project` | obrigatórios em `jira`, como o `tracker` da spec 004 |
| `issueTypes` | obrigatório em `jira` (Story, Epic, Decision...); o `local` usa os tipos da origem |
| `states` | estado da fábrica → nome no destino; todo estado que as estações produzem precisa de tradução em cada destino habilitado; o `local` padrão usa o próprio nome do estado |

Validação recusa: tipo desconhecido, `local` desabilitado, `approval` diferente de `ask` num
destino externo, estado sem tradução, dois blocos com o mesmo `mcpServer`.

## Item

Um arquivo `items/<id>.json` no board.

| Campo | Regra |
|---|---|
| `id` | `<origem>-<chave>` para item de origem (ex.: `jira-DEMO-123`); `new-<uuid>` para item criado por um lote; `local-<n>` para tarefa colada no `/factory` sem chave (a origem é o próprio board, `source.name = "local"`, e `n` vem de `seq.json`) |
| `source` | `{ name, key, type, status, summary, description, readAt }`; texto da origem guardado como dado |
| `parent` | id do item pai (subtarefa, decisão do épico) ou ausente |
| `ref` | o `ref` do lote que criou o item, quando houver |
| `state` | estado da fábrica (`refined`, `mapped`, `specified`, `ready`...) |
| `station` | última estação que gravou |
| `keys` | destino → chave (ex.: `{ "jira": "DEMO-130" }`) |
| `writes` | lista de escritas (abaixo), em ordem |
| `changedAtSource` | `true` quando a releitura viu a origem diferente da última escrita da fábrica |
| `missingAtSource` | `true` quando a releitura não achou a issue (edge case: não apaga o item) |

### Escrita (`writes[]`)

| Campo | Regra |
|---|---|
| `at`, `station`, `stamp` | quando, qual estação e o carimbo (sem formatação de destino) |
| `op` | escrita abstrata do envelope (`update_issue`, `create_subtask`...) |
| `html` | os campos da escrita no formato único, como aprovados |
| `targets.<destino>` | `{ status, fields, hashes, reason?, key?, approval? }` |

`fields` é o texto de cada campo já convertido para o destino (normalizado), e `hashes`, o sha256
de cada um ([contracts/lote.md](contracts/lote.md)).

### Situação por destino (`targets.<destino>.status`)

```text
to-push ──(gravação ok)──────────────► pushed
   │  └──(destino falhou)───────────► pending (reason)
   │                                     │
   │                                     ├─(nova tentativa ok)──► pushed
   │                                     └─(chave informada)────► synced-manually
   └──(chave informada à mão)────────────────────────────────────► synced-manually
```

Os nomes são os do formato 2 do board (issue #53). No formato 1, o das fábricas antes da
`schemaVersion` 3, eles são `a-subir`, `enviado`, `pendente` e `sincronizado-a-mao`: o board lê os
dois e grava no formato do manifest (`board.format`); uma fábrica na 3 converte o board do formato 1
ao abri-lo.

- Uma escrita nova da fábrica no mesmo item não apaga a anterior: cada uma tem a própria situação.
- `pushed` e `synced-manually` são finais para aquela escrita.
- A recusa do aval na conversa deixa a escrita em `to-push`.

### Aval do board (`targets.<destino>.approval`)

| Campo | Regra |
|---|---|
| `by`, `at` | a pessoa (nome do `factory/local.yaml`) e quando |
| `hashes` | o hash de cada campo de texto mostrado na tela |
| `used`, `usedAt` | gasto pelo hook antes da chamada que ele liberou sair (comando `reserve`, no processo do hook), e quando |
| `session`, `message`, `line` | a sessão, a mensagem e a linha que o confirmaram; opcionais, e sem elas o aval não libera a escrita |

Vale só para aquele item, destino e escrita, e só enquanto os hashes baterem com os `fields`
atuais. Retirar o aval apaga o registro, e a linha que o deu continua em `handledLines`.

### Pedido a confirmar (`requests[]`, no item)

A linha "Aprovo subir" ou "Sincronizei à mão" que a pessoa enviou e que ainda não foi confirmada. Não é
aval nem fecha a escrita. Opcional: um item sem pedido não tem o campo.

| Campo | Regra |
|---|---|
| `kind` | `approve` (vira aval) ou `synced` (a escrita fica `synced-manually`, com a chave da linha) |
| `target`, `line` | o destino e a linha como foi enviada |
| `session`, `message` | a sessão e o identificador da mensagem; com `line`, identificam o pedido, que não se repete |
| `by`, `at` | a pessoa (nome do `factory/local.yaml`) e quando enviou; passam para o aval; no `synced`, `at` vira o `sentAt` da escrita |

### Linhas já tratadas (`handledLines[]`, no item)

O que cada mensagem já pediu ao item. Cada linha vale uma vez só: a mesma mensagem não pede de novo,
nem com o aval usado ou retirado. Opcional: um item sem linha tratada não tem o campo.

| Campo | Regra |
|---|---|
| `kind`, `target` | o que a linha pede (`approve` ou `synced`) e para qual destino |
| `message` | o identificador da mensagem |

- A linha entra aqui quando vira pedido, na mesma gravação, e não sai mais: nem com o pedido confirmado,
  descartado ou retirado, nem com um lote gravado de novo.
- Os três campos são a identidade. O texto da linha fica de fora, para que um espaço, um ponto ou outra
  ordem dos hashes não faça dela outra linha. A chave do `synced` também: uma mensagem dá uma chave só.
  A sessão também: repetir a mensagem dizendo outra sessão
  continua sendo repetir.
- Nada é apagado por idade: uma mensagem antiga pode ser repetida a qualquer momento.

## Estado da sessão (`.claude/factory/state/<sessão>.json`)

O `inspection` da spec 004 ganha:

| Campo | Regra |
|---|---|
| `lote` | o envelope aprovado, inteiro |
| `rendered.<destino>` | texto normalizado de todos os campos convertidos para aquele destino (o que o hook procura com `Contains`) |
| `renderError` | erro do parser ou do Node (`node-ausente`, `marcacao-recusada: <tag> linha <n>`); com ele, nenhuma escrita é liberada |

## Manifest (`manifestVersion: 2`)

O `tracker` único (e `states`, `writeTools`, `transitionTool` e `stampFormat` da raiz) vira
`targets.<nome>`, um por destino externo habilitado, com:

- `type`, `displayName`, `mcpServer`, `mcpUrl`, `project` e `source`;
- `readToolPattern`, `getIssueTool` (nome completo) e `issueUpdatedField`;
- `ops` (escrita do lote → ferramenta) e `writeTools` (ferramenta → `textField`, `jsonContainer`,
  `args`);
- `transitionTool`, `stampFormat`, `states`, `issueTypes` (tipo do preset → nome real) e
  `subtaskType`.

Entra `board`: `{ server: "factory-board", dir: "<fábrica>", bundle: ".claude/factory/board.mjs",
columns }`, com `columns` na ordem dos estados do preset (`{ state, name }`, o nome vindo do bloco
`local`). `stations.<id>` perde `status`, que depende do destino. O resto segue a spec 004. O hook e
o servidor do board leem só este arquivo; o servidor recusa um manifest de outra versão e pede o
`workcell apply`.

## Configuração: `schemaVersion` 1 → 2

| `schemaVersion: 1` | `schemaVersion: 2` |
|---|---|
| `tracker.type: jira` e o resto do bloco | `trackers.jira:` com os mesmos campos, sem `type` |
| (não existe) | `trackers.local` padrão, só escrito se a pessoa quiser traduzir os estados |

Lida a 1, o motor monta o mesmo modelo da 2; a geração dá o mesmo resultado para as duas.
