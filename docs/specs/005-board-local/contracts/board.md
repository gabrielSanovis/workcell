# Contrato: servidor do board

O servidor do board é o bundle `.claude/factory/board.mjs`, gerado pelo `apply` e commitado. Ele
roda de dois jeitos:

- `node .claude/factory/board.mjs serve`: servidor MCP por stdio, registrado no `.mcp.json` como
  `factory-board` (sem porta de rede, FR-007);
- `node .claude/factory/board.mjs <comando>`: comandos curtos (abaixo), com JSON na entrada
  padrão e na saída. Os hooks chamam os mesmos comandos no próprio processo, sem passar por aqui.

O servidor não tem cliente de nenhum destino externo nem de origem: ele só lê e grava o
armazenamento local (FR-030). Quem fala com o Jira é sempre o Claude.

## Skill `/factory`

Gerada em `.claude/skills/factory/SKILL.md`. Sem texto, chama `open_board`. Com uma issue ou
tarefa, escolhe a estação (FR-002a): lê a issue, acha o roteiro pelo tipo e a posição pelo último
carimbo (`fábrica <nome> · estação <id> · ...`), e chama a ferramenta Skill com `factory-<estação>`.
A tabela dos roteiros (estação, estado de entrada e de saída, com o status no destino) vai no texto
da skill, gerada do preset. Quando nada indica o roteiro, a skill traz a regra de dimensão, na
ordem: defeito → Bug, grande demais para uma entrega → Épico, o resto → História (a ordem e os
sinais ficam em `ROUTE_HINTS`, em `src/generate/board.ts`). O início da estação passa pelo `pre-tool-use.ps1` como na spec 004.

## Ferramentas MCP

Prefixo no Claude Code: `mcp__factory-board__`. Todas são chamadas pelo modelo. A tela não chama
ferramenta nenhuma: na aba Code, a chamada da tela ao servidor não chega (R1, R10).

| Ferramenta | Quem chama | Entrada | Saída | Hook |
|---|---|---|---|---|
| `open_board` | modelo (skill `/factory`) | `filter?` (estado, destino, situação) | resumo em texto (o que aparece quando o Claude Code não desenha a tela), os itens compactos em `structuredContent` (no máximo 200) e a tela `ui://factory-board/board.html` | livre |
| `record_batch` | modelo (estação, depois da inspeção) | `station`, `issue`, `lote` (o envelope completo) | por escrita e por destino: a ferramenta e os argumentos prontos para chamar, já convertidos | só com inspeção `APPROVED` e o `lote` igual ao aprovado; sem pergunta (FR-020) |
| `pending` | modelo | `target?`, `item?` (id ou chave num destino), `status?` | por escrita a subir ou pendente: a chamada pronta (`call`), se há aval do board (`approved`), as linhas a confirmar (`waiting`) ou por que o aval não vale (`approvalNote`), e o texto para colar à mão (`copy`), com o carimbo no formato do destino e a origem "(à mão)" | livre |
| `create_item` | modelo (skill `/factory`, tarefa colada sem chave) | `title`, `type` (inferido), `text` (como veio) | a chave `local-<n>`; grava só no board | livre (não é lote; é o registro da origem, como a leitura de uma issue) |
| `get_item` | modelo (estação e inspetor, chave `local-<n>`) | `item` (chave local, id ou chave num destino) | o item em texto: título, tipo, texto da origem, estado e escritas | livre |
| `verdict` | subagente inspetor da estação, uma vez por inspeção | `code` (`APPROVED` ou `REJECTED`), `reasons` (o relatório, um item por checagem) | o texto do veredito: a primeira linha sai do código, num `switch`, e os motivos vêm abaixo, em lista; código fora do enum e `REJECTED` sem motivo são recusados; não grava nada | o hook só deixa o do inspetor da estação ativa e recusa o segundo da mesma inspeção; o `PostToolUse` registra o `code` (spec 004, contracts/hooks.md) |
| `mark_synced` | modelo (pedido da pessoa na conversa) | `item`, `target`, `key` | o item | `permissions.ask`: a pessoa confirma cada chamada, porque ela fecha a escrita sem ir ao destino; confere o formato da chave pelo adaptador (FR-033) |

Aprovar e retirar o aval não são ferramentas: são linhas que a pessoa envia na conversa, gravadas
pelo hook `UserPromptSubmit` (abaixo). O modelo não escreve essas mensagens, e nenhuma ferramenta dele
aprova. O que isso garante e o que não garante está no
[guia](../../../guide.pt-BR.md#o-que-o-aval-pelo-board-garante).

- `record_batch` grava o lote no item (e cria os itens das escritas com `ref`), muda o estado da
  fábrica, guarda o carimbo e marca cada destino externo habilitado como "a subir". Ele recusa o
  lote se o parser recusar (FR-014), se uma escrita estiver fora do `can` da máquina ou se a chave
  `local-<n>` não existir, sem gravar nada.
- A saída de `record_batch` traz, na ordem do lote, cada chamada (`write`, `item`, `target`,
  `tool`, `args`, `note`) e as escritas que esperam (`waiting`, com o motivo). Marcadores nos
  argumentos: `<chave de <ref> no <destino>>`, a chave que a criação daquele item devolve, e
  `<id da transição para "<status>">`, lido com a ferramenta de transições. Escrita de um item sem
  chave no destino (um `local-<n>`) não tem chamada: fica "a subir" até o item subir.
- O `result` acha a escrita pela chamada feita: mesma ferramenta, e todo valor dos argumentos
  devolvidos (menos os marcadores) presente na entrada, que também traz o carimbo.
- A saída de `record_batch` e de `pending` é o que a estação manda para cada destino: o modelo copia
  os argumentos; ele não converte nada.
- A releitura (botão na tela) não chama nenhuma origem: a tela pede, numa mensagem para a conversa,
  que o Claude releia os itens visíveis com a ferramenta de leitura da origem; o hook depois da
  leitura registra cada item no board (FR-006, FR-010, Princípio VII). A mensagem da tela vai para
  a caixa de entrada da pessoa, que decide enviar (R1).
- Os itens de origem entram no board pelo hook depois da leitura da issue ([hooks.md](hooks.md)),
  não por uma ferramenta do modelo: o registro não depende de o modelo lembrar.

## Comandos para os hooks

| Comando | Quem chama | Entrada | Saída |
|---|---|---|---|
| `render` | `post-tool-use.ps1`, quando o inspetor aprova | o lote aprovado e o manifest | `ok`, ou o erro do parser; por destino, o texto normalizado de cada campo e o hash dele |
| `result` | hook depois de uma leitura de issue na origem ou de uma escrita num destino externo | a ferramenta, a entrada e a resposta | registra ou atualiza o item lido; ou grava na escrita a situação (enviado ou pendente com motivo) e a chave devolvida |
| `reserve` | `pre-tool-use.ps1`, antes de liberar com `allow` uma escrita com aval do board | `item`, `target`, `write` (posição da escrita no item) e os `hashes` do aval | `reserved: true` se o aval estava valendo, com a mensagem que o confirmou, e agora está gasto (`used`, `usedAt`); `false` com o motivo, e aí o hook pergunta |
| `command` | `UserPromptSubmit`, quando a mensagem enviada tem linhas de ação da tela | `prompt` (a mensagem), `person`, `session` e `message` (o identificador da mensagem) | por linha de comando: gravada, recebida (`waiting: true`, o aval ou a sincronização à mão, que ainda precisa ser confirmada), ou o motivo da recusa (hash diferente, item ou destino desconhecido, nada a subir, chave com formato errado, linha fora do formato, linha que a mesma mensagem já trouxe, duas chaves para a mesma escrita na mesma mensagem, sem nome, sem a sessão ou o identificador da mensagem) |

Pelo terminal (`node .claude/factory/board.mjs <comando>`), nada é aprovado, sincronizado nem gasto,
diga a entrada o que disser:

- `reserve` recusa sempre, com `reserved: false` e o motivo em `why`, sem ler a entrada;
- `result` recusa sempre, com `action: "ignored"` e o motivo em `why`, sem ler a entrada: um resultado
  inventado fecharia uma escrita que nunca saiu;
- `command` só grava as linhas "Retiro o aval de"; cada linha "Aprovo subir" ou "Sincronizei à mão"
  volta em `results` com `ok: false`, na ordem da mensagem, e não muda o arquivo do item.

A recusa diz o motivo e como seguir pela conversa. O `render`, que não grava nada, responde como nos
hooks.

Cada linha de uma mensagem vale uma vez só ([data-model.md](../data-model.md), `handledLines`):

- a mesma mensagem mandada de novo é recusada, tenha o aval sido usado, retirado ou não; linhas para
  destinos diferentes não se bloqueiam;
- a linha repetida dentro da mensagem deixa um pedido só, e a segunda volta como recebida;
- "Retiro o aval de" remove na hora o aval e os pedidos de aval daquele item e destino, de qualquer
  sessão, e não precisa do nome da pessoa; outro destino não muda. Uma linha "Sincronizei à mão" à espera
  não é aval: ela fica, e a resposta diz isso;
- as linhas valem na ordem em que estão: aprovar depois de retirar, na mesma mensagem, deixa o pedido;
- duas linhas "Sincronizei à mão" válidas, com chaves diferentes para o mesmo item e destino, na mesma
  mensagem: nenhuma vale, e as duas voltam recusadas. O board não sabe qual é a certa, e fechar a escrita
  é final.

A linha "Sincronizei à mão" confirmada fecha as escritas abertas daquele item e destino e grava a chave, no
item e no mapa de chaves (`keys.json`). O mapa é gravado antes do item, dentro da trava do item: se o
processo morrer no meio, ou o mapa estiver ocupado, o pedido continua no item, e o próximo hook refaz a
confirmação. Se nada mais está aberto na hora de confirmar, o pedido sai com o motivo, e a situação e a chave
não mudam. O mesmo vale para um aval confirmado depois dela: não há mais o que aprovar.

Confirmar um pedido não é comando: só os hooks fazem isso, no próprio processo, com a função
`confirmRequests`. O `hooks.mjs` chamado à mão ainda chega ao `command`, ao `reserve` e ao `result`: o que
sobra desse risco está em [hooks.md](hooks.md#hook-chamado-à-mão).

O aval é gasto antes da chamada sair (`reserve`), não depois: um aval do board libera uma chamada
só, mesmo se o registro do resultado falhar (Node com erro, board ocupado, chamada interrompida).
Escrita que falha volta a pedir o aval, na tela ou na conversa.

O aval vale para todas as escritas abertas (a subir ou pendentes) daquele item e destino, e a
linha precisa trazer o hash de cada campo de texto delas. O `pending` devolve, por escrita, a
chamada pronta (`call`) e a situação do aval (abaixo); o detalhe do `open_board`
(`filter.item`) traz, por destino, o texto convertido (`fields`) e os hashes que a tela põe na
linha de aval.

### Situação do aval

O `pending` e o `open_board` dizem, em cada escrita aberta, o que já se sabe da linha que a pessoa enviou:

| Situação | `approved` | O que mais aparece |
|---|---|---|
| nada enviado, ou aval já usado | ausente | nada |
| linha recebida, a confirmar | `false` | `waiting`: uma entrada por tipo de linha (`kind`), a mais nova, com a hora do envio (`at`); no `pending`, também o que ela quer dizer (`note`) |
| aval confirmado e sem uso | `true` | nada |
| aval sem o registro da mensagem que o deu | `false` | no `pending`, o motivo em `approvalNote`; no `open_board`, `noMessageRecord` |

- O pedido vale para o item e o destino, e por isso aparece em cada escrita aberta daquele destino.
- Só a conversa em que a linha foi enviada a confirma ou descarta, e não há prazo. O board não sabe se ela
  vai continuar: ele mostra quando a linha foi enviada e diz como seguir (enviar a linha de novo em outra
  conversa, ou retirar o aval).
- Um aval confirmado esconde um pedido de aval, como o que ficou de outra conversa: a escrita já tem o que
  ele pede. Retirar o aval remove os dois.
- Uma linha de outro tipo (a sincronização à mão) aparece sempre, e enquanto espera a escrita não consta como
  aprovada. Retirar o aval não se aplica a ela.
- No detalhe do `open_board`, `withdrawable` diz que há um aval ou um pedido de aval a retirar.
- A sessão, o identificador da mensagem e a linha não saem nas respostas. O texto lembra ao modelo que ele não
  aprova nem confirma, e que não deve enviar a linha pela pessoa.

Os hooks não leem o armazenamento por conta própria, com uma exceção: o `pre-tool-use.ps1` lê o
arquivo do item para achar o aval do board e o texto aprovado de um item pendente (contracts/
hooks.md), porque precisa responder em menos de 300 ms sem iniciar o Node.

## A tela (MCP App)

Recurso `ui://factory-board/board.html`: um arquivo HTML com tudo embutido (sem script externo).

- Colunas por estado da fábrica, com o nome do bloco `local`; cartão com chave de cada destino,
  estação e situação por destino; abrir o cartão mostra o texto (o HTML do lote), a origem e o
  histórico com carimbos.
- Os dados vêm só do resultado de `open_board` (`ontoolresult`); filtro por situação e destino
  na própria tela. Sem `filter.item`, cada item vem sem o texto das escritas (para o resultado
  caber); o detalhe mostra o histórico e o botão "Ver o texto das escritas".
- Uma linha a confirmar aparece como marca no cartão, ao lado da situação do destino, e no detalhe com a hora
  do envio e como seguir. O detalhe também diz quando um aval não vale por não ter a mensagem que o deu.
- Para cada pendente: "copiar texto", que copia o texto convertido com o carimbo.
- Os botões de ação escrevem uma mensagem na caixa de entrada da pessoa (`ui/message`), e nada
  acontece até ela enviar. Se o host recusar a mensagem (clique de menos de 5 s atrás, ou outro
  pedido no mesmo clique), a tela mostra o motivo e pede outro clique (R1).
- A tela nunca grava nada, nem no board nem em destino externo.

## Ações da tela

Cada botão gera uma mensagem. As linhas marcadas como "comando" seguem o formato exato abaixo e
são gravadas pelo hook `UserPromptSubmit` (comando `command`), sem passar pelo modelo. As outras
são pedidos ao Claude.

| Botão | Linha | Quem trata |
|---|---|---|
| Aprovar para `<destino>` | `Aprovo subir <item> para <destino> (sha256 <h1>,<h2>...)` | comando: deixa um pedido de aval se os hashes baterem com os campos atuais da escrita (FR-028); ele vira aval quando a mensagem é confirmada ([hooks.md](hooks.md)) |
| Aprovar de novo para `<destino>` | a mesma linha de aprovar | o botão de aprovar, enquanto uma linha de aval espera: serve para enviá-la em outra conversa |
| Retirar aval (com um aval ou um pedido de aval) | `Retiro o aval de <item> para <destino>` | comando: remove o aval e os pedidos de aval a confirmar |
| Informar chave | `Sincronizei à mão <item> no <destino> com a chave <chave> (sha256 <h1>,<h2>...)` | comando: confere os hashes, como no aval, e o `keyPattern`, e deixa um pedido; a escrita só fica `synced-manually`, com a chave, quando a mensagem é confirmada (FR-033, [hooks.md](hooks.md)) |
| Subir | `Suba <item> para <destino>.` | Claude: `pending`, depois a escrita no destino com o hook do R5 |
| Reler | `Releia na origem: <chave>, <chave>...` | Claude: ferramenta de leitura da origem |
| Ver o texto das escritas | `Abra no board o item <item>.` | Claude: `open_board` com `filter.item`, que traz o texto de cada escrita e o da origem |

- `<item>` é o id do item no board, e `<h1>...` são os hashes de cada campo de texto, na ordem da
  escrita, como a tela mostrou.
- Uma linha de comando editada (hash, item ou destino trocado) não grava nada. O hook responde,
  no contexto da conversa, o motivo de cada linha recusada.
- A pessoa também pode digitar essas linhas na conversa. Vale igual, porque é ela quem envia.

## Armazenamento

Pasta `%LOCALAPPDATA%\workcell\boards\<fábrica>\` (fora do repositório, FR-001; em outros
sistemas, `~/.local/share/workcell/boards/<fábrica>/`):

```text
board.json             # versão do formato, nome da fábrica, data de criação
items/<id>.json        # um item (data-model.md), com escritas, avais, pedidos a confirmar, linhas já tratadas e situação por destino
keys.json              # "<destino>:<chave>" → id do item
```

- Toda gravação é atômica: escreve um arquivo temporário na mesma pasta e renomeia.
- Uma trava por arquivo (`<arquivo>.lock`, criado de forma exclusiva, com espera de até 2 s e
  descarte de trava com mais de 30 s) impede que duas sessões gravem o mesmo item ao mesmo tempo.
- O formato tem versão em `board.json`; uma versão do motor que não conhece o formato abre o board
  só para leitura e avisa.
