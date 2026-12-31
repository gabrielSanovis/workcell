# Contrato: hooks (mudanças)

Só o que muda em relação a [004/contracts/hooks.md](../../004-fabrica-primeiro-corte/contracts/hooks.md).
Os hooks continuam em PowerShell 5.1. O Node entra só em dois momentos fora do caminho quente: na
aprovação do inspetor e depois de uma escrita (comandos do bundle, [board.md](board.md)).

## `post-tool-use.ps1`

### Inspetor aprovou (como hoje, mais a conversão)

1. Guarda `inspection.lote` (o envelope inteiro entre `<<<LOTE` e `LOTE>>>`).
2. Chama `node .claude/factory/board.mjs render` com o lote e o manifest.
3. Guarda `inspection.rendered.<destino>` (texto normalizado de todos os campos convertidos) ou
   `inspection.renderError`:
   - sem Node, ou Node abaixo do 24: `node-ausente`;
   - lote recusado pelo parser: `marcacao-recusada`, com a marcação e a linha;
   - prompt sem `<<<LOTE` e `LOTE>>>`: `lote-ausente`.
4. Guarda `inspection.recorded = false`: o `pre-tool-use.ps1` marca `true` quando libera o
   `record_batch` do mesmo lote.

### Leitura de issue na origem (novo)

Matcher na ferramenta de leitura de issue de cada destino com `source: true` (ex.:
`mcp__mcp-atlassian__jira_get_issue`). Chama `board.mjs result` com a resposta, e o board registra
ou atualiza o item (FR-010). A mudança na origem é detectada pela data de atualização da issue, não
pelo texto (R2: a leitura do `mcp-atlassian` não devolve o texto igual ao gravado).

### Escrita num destino externo (novo)

Matcher nas ferramentas de escrita de todos os destinos. Chama `board.mjs result` com a ferramenta,
a entrada e a resposta: o board marca a escrita como `enviado` e guarda a chave devolvida, ou como
`pendente` com o motivo do erro. O aval do board que liberou a escrita já foi gasto no PreToolUse
(comando `reserve`, no processo do hook); o `result` só confirma.
A falha da ferramenta usa o evento de falha do Claude Code, se existir (R5); sem ele, a escrita
fica `a-subir`.

Sem Node, nada disso roda: o board não fica sabendo do resultado, e o `/factory` mostra a escrita
como `a-subir`. O início de sessão avisa que falta o Node (FR-040).

## `pre-tool-use.ps1`

| Chamada | Decisão |
|---|---|
| `Skill` com `factory` (não é estação) | segue; não começa nem zera estação |
| `mcp__factory-board__record_batch` | `allow` sem pergunta se houver estação ativa, inspeção `APPROVED`, nenhum `renderError` e o `lote` normalizado igual a `inspection.lote`; senão `deny` com o motivo |
| `mcp__factory-board__verdict` | `allow` só de dentro do subagente inspetor da estação ativa (`agent_type` e `agent_id` da entrada), com `code` `APPROVED` ou `REJECTED` (`REJECTED` com ao menos um motivo) e sem veredito anterior do mesmo `agent_id`; senão `deny` com o motivo (spec 004, contracts/hooks.md) |
| outras ferramentas do `factory-board` | seguem |
| escrita num destino externo, com estação ativa | regras da spec 004 (máquina, limites, argumentos), mas o conteúdo é conferido em `inspection.rendered.<destino>`; `renderError` recusa tudo; sem `inspection.recorded` (o lote ainda não foi ao board), `deny` |
| escrita num destino externo, sem estação ativa (ou que não confere com a estação ativa) | procura em todos os itens do board uma escrita `a-subir` ou `pendente` daquele destino, da mesma ferramenta, em que o conteúdo da chamada está nos `fields` e os outros argumentos (chaves, projeto, tipo, pai, link, transição) são os de `call.args`, sem faltar nem sobrar nenhum; a marca `<chave de X no destino>` vale a chave que o board já guardou do item X criado no mesmo lote. Sem escrita, `deny` com o motivo da estação. O carimbo leva a estação e a máquina da escrita, e a resposta avisa quando o item mudou na origem (FR-026) |
| escrita achada, e o item tem pedido desta sessão | antes de procurar o aval, o hook confirma os pedidos desta sessão naquele item: o adaptador do provedor procura no transcript a mensagem da pessoa, e o board confere os hashes de novo, dentro da trava. Confirmado, o pedido vira aval; se o texto mudou, ele sai; se a mensagem não foi achada, ele fica. O pedido para outro destino do item que sai é dito à pessoa em `systemMessage`, à parte do motivo desta escrita, que segue igual. Depois valem as linhas abaixo |
| escrita achada, e um pedido "Sincronizei à mão" dela foi confirmado agora | `deny` com o motivo e a chave: o board fechou a escrita, e subir a faria duas vezes no destino |
| escrita achada e ainda aberta, com um pedido "Sincronizei à mão" que cita os hashes dela, de qualquer sessão, que não foi confirmado ou saiu agora | `ask` com o motivo, mesmo com aval do board, que não é gasto: a escrita pode já estar no destino |
| escrita achada e há aval do board válido | o hook gasta o aval (comando `reserve`, no próprio processo) e responde `allow` com o carimbo (`aval de <pessoa> (board)`) em `updatedInput` |
| escrita achada e não há aval do board, ele não pôde ser gasto, ou a chamada tem argumento que o hook não confere (o id da transição, que só o destino sabe; a marca de um item que ainda não tem chave) | `ask` com o carimbo (`aval de <pessoa> (conversa)`), como hoje, e o aviso do que a fábrica não conferiu; se um pedido não foi confirmado, ou o aval não diz a mensagem que o confirmou, o motivo e como seguir |

- O destino de uma ferramenta vem do prefixo `mcp__<servidor>__`, pelo `mcpServer` de cada destino
  no manifest.
- O aval do board é válido quando existe para o item e o destino, não foi usado, diz a sessão, a
  mensagem e a linha que o confirmaram (um aval de antes da issue #135 não diz, e pergunta), e o sha256 de cada
  campo de conteúdo da chamada (texto normalizado, sem o carimbo) está em `approval.hashes`.
- Antes de gastar o aval, o hook procura a mensagem de novo: um hook chamado à mão pode tê-lo confirmado
  contra uma pasta de conversas inventada. Para um aval desta sessão, ele lê o transcript que recebeu na
  entrada; para o de outra, o adaptador do provedor procura o transcript dela em todos os projetos da
  pasta de conversas deste hook (um worktree é outro projeto). Sem a mensagem da pessoa, `ask` com o
  motivo, e o aval nem é gasto nem é citado. Por isso, o aval de uma conversa apagada volta a perguntar.
- Para o aval do board trocar a pergunta por `allow`, as escritas dos destinos externos saem de
  `permissions.ask` no `settings.json`: o hook decide sempre, `ask` ou `allow` (R5). Erro no hook
  continua recusando qualquer ferramenta `mcp__` (spec 004).

## `UserPromptSubmit` (no `pre-tool-use.ps1`, que já trata esse evento)

O hook procura, na mensagem enviada pela pessoa, as linhas de comando de
[board.md](board.md#ações-da-tela): aprovar, retirar o aval e informar a chave. Se houver alguma,
chama o comando `command` do board, no próprio processo, com essas linhas e devolve no
`additionalContext` o resultado de cada uma (gravada, recebida ou recusada com o motivo). O resto da
mensagem segue para o modelo sem mudança.

As linhas de aprovar e de informar a chave são só recebidas: nesta hora a
mensagem ainda não está no transcript. Cada uma fica no item
como pedido, com a sessão e o identificador da mensagem (`session_id` e `prompt_id` da entrada; sem um
deles, é recusada), e só vira aval, ou fecha a escrita com a chave, quando um hook a confirma: o `PreToolUse`, o `Stop` ou o
`UserPromptSubmit` da mensagem seguinte. A mesma mensagem mandada de novo ao hook é recusada, com o motivo
([board.md](board.md#comandos-para-os-hooks)).

A ordem, em toda mensagem da sessão, também sem linha de comando:

1. a estação começa, se a mensagem for `/factory-<estação>`; não depende do board;
2. os pedidos das mensagens anteriores desta sessão, em todos os itens, são confirmados, e os que não se
   confirmam são descartados. Um pedido da própria mensagem (o mesmo `prompt_id`) não é mexido: ela ainda
   não está no transcript;
3. as linhas novas são tratadas.

O descarte vai no `additionalContext`, com o motivo, como seguir (um texto para os avais e outro para as
sincronizações) e o pedido para o modelo avisar a
pessoa, e também direto à pessoa, em `systemMessage`. Sem descarte e sem linha de comando, a saída é vazia.
Se o board está ocupado, só para leitura ou com erro, nada é descartado, porque a causa não é a mensagem:
o pedido fica, sem efeito, a próxima escrita pergunta com o motivo, e o próximo hook tenta de
novo.

- **Origem da linha:** só a mensagem da pessoa é lida. Texto de ferramenta, de issue ou do modelo
  nunca chega a este evento. Um hook chamado à mão com uma mensagem inventada deixa um pedido que não se
  confirma na conversa verdadeira ([abaixo](#hook-chamado-à-mão)).
- **Sem Node:** as linhas não são gravadas, e o contexto diz que o Node falta.

## O que confirma um pedido

Quem responde é o adaptador do provedor (`personMessage`), que lê o transcript do fim para o começo. O
hook só recebe "sim" ou o motivo do "não". Um pedido só se confirma quando:

- o arquivo é o da sessão, direto em `<pasta de conversas>/<projeto>/<sessão>.jsonl`. A pasta de conversas é
  a do ambiente do hook: `CLAUDE_CONFIG_DIR`, ou `~/.claude`;
- a entrada tem o identificador da mensagem e a mesma sessão;
- ela é uma entrada de usuário da conversa principal, sem marca de ferramenta, skill, subagente ou texto
  gerado, e diz que a origem é humana. O app desktop e o terminal interativo sempre gravam a origem e o
  identificador do turno; sem um deles, a entrada não conta;
- a linha está inteira numa linha do texto, fora de um trecho colado (`<pasted_content>`).

Não confirmam, e a escrita pergunta:

| Caso | Por quê |
|---|---|
| sessão sem interface (`claude -p`, Agent SDK) | de propósito: o modelo pode iniciar uma com a linha |
| linha em texto marcado como colado, ou em mensagem que é comando de barra | não dá para dizer que a pessoa quis aprovar |
| mensagem entregue com o Claude trabalhando | a entrada não tem o identificador que o hook recebeu. No terminal (medido com mensagem da pessoa), o hook recebe o do turno em andamento, e a entrada chega depois com outro: a mensagem conferida é a que iniciou o turno (uma mensagem da pessoa, um comando de barra ou um aviso de tarefa), e o motivo diz para esperar o fim do turno e enviar de novo. No app desktop, a entrada fica sem identificador (medido com mensagens de agentes e de tarefas; com a da pessoa, falta medir) |
| transcript ausente, ilegível ou em formato desconhecido | o formato é interno do Claude Code e pode mudar; foi medido na 2.1.355, no Windows, no app desktop e no terminal interativo |
| conversa apagada, ou de outro `CLAUDE_CONFIG_DIR` | vale para o aval já confirmado: ele é procurado de novo antes de ser gasto |

## Hook chamado à mão

O `hooks.mjs` não sabe quem o chamou. Com uma entrada inventada, um processo do usuário da pessoa pode:

| Entrada | Efeito |
|---|---|
| `PreToolUse` com a chamada de uma escrita aprovada | gasta o aval; a fábrica volta a perguntar |
| `UserPromptSubmit` com "Retiro o aval de" | retira o aval; a fábrica volta a perguntar |
| `UserPromptSubmit` de outra mensagem, antes de o pedido se confirmar | descarta o pedido; a pessoa envia a linha de novo |
| "Aprovo subir" com uma pasta de conversas inventada | o aval consta no board, mas não libera a escrita: o hook da sessão verdadeira procura a mensagem de novo na pasta dele |
| "Sincronizei à mão" com uma pasta de conversas inventada | fecha a escrita como `synced-manually`; não há nova conferência |
| `PostToolUse` com o resultado de uma escrita aberta | marca a escrita como `pushed` e gasta o aval dela |

As regras de `permissions.deny` da fábrica cobrem o `board.mjs` e não cobrem o `hooks.mjs`.

## `session-start.ps1`

Acrescenta, como aviso (a sessão segue):

| Código | Quando |
|---|---|
| `node-ausente` | `node` não está no PATH |
| `node-antigo` | `node --version` abaixo de 24 |
| `board-desatualizado` | o `board.json` tem uma versão de formato maior que a do bundle |
| `destino-sem-servidor` | um destino habilitado tem `mcpServer` que não está no `.mcp.json` |

## `stop.ps1` (`Stop`)

Antes do resumo de consumo da spec 004, e com ou sem estação ativa, confirma os pedidos desta
sessão em todos os itens. O pedido cuja mensagem não foi achada fica, sem aviso; o que saiu porque o texto
da escrita mudou, ou porque ela já não está aberta, é dito à pessoa
em `systemMessage`, com o resumo na mesma saída quando há os dois. Um
problema do board não faz o hook falhar nem barra o fim do turno: o pedido fica.

O `Stop` e o `UserPromptSubmit` só abrem o board e o transcript quando o arquivo de algum item tem um
pedido desta sessão.

## `statusline.ps1`

Sem mudança.
