# Conferência à mão: aval do board em duas etapas

O que uma pessoa confere com o Claude Code de verdade antes de publicar a versão com as duas etapas
(issues #33 e #140). Os testes automáticos usam um transcript falso: só esta conferência mostra se o
formato real é reconhecido.

**Situação: nenhum caso foi conferido ainda.** O formato de uma mensagem digitada no terminal interativo já
foi medido (2.1.355, no Windows) e é reconhecido. O resultado é registrado na issue #140, não aqui.

## Preparar

1. Use um projeto de teste e um destino que possa ser sujado, não o tracker do time.
2. Instale nele o motor desta versão (`npm pack` no workcell e `npm install` do arquivo gerado) e rode
   `workcell apply`.
3. Ponha o seu nome em `factory/local.yaml` e abra uma sessão nova.
4. Passe um item por uma estação e recuse a escrita quando ela perguntar: ela fica `to-push` no board.
   Escolha uma escrita de texto (descrição ou comentário). Uma transição do Jira pergunta sempre.
5. Abra outra sessão para os casos: com a estação ainda ativa na sessão, a escrita dela pergunta sempre.
6. Para cada caso, use uma escrita ainda aberta e copie a linha "Aprovo subir…" do board.
7. Anote a versão do Claude Code, o sistema, a data e quem conferiu.

"Terminal" é o `claude` interativo, com a pessoa digitando. O `claude -p` não serve: ele nunca conta.

## Casos

Faça os quatro no app desktop e os quatro no terminal.

### 1. Aprovar e subir na mesma mensagem

- **Fazer:** envie a linha "Aprovo subir…" e, na linha de baixo, "Suba `<item>` para `<destino>`.".
- **Esperado:** a linha volta como "recebida, a confirmar". A escrita sobe sem pergunta, e o carimbo no
  destino diz `aval de <pessoa> (board)`.

### 2. Enviar só a linha

- **Fazer:** envie só a linha e espere o fim do turno. Abra o board em outra conversa. Depois, na primeira,
  peça para subir.
- **Esperado:** o board já mostra "com aval do board". A escrita sobe sem pergunta.
- **Por que em outra conversa:** uma mensagem nova na primeira também confirma a linha, e esconderia uma falha
  no fim do turno.

### 3. Interromper o turno

- **Fazer:** envie a linha e interrompa (Esc, ou o botão de parar) antes de a resposta acabar. Abra o board em
  outra conversa. Depois, na primeira conversa, peça para subir.
- **Esperado:** na outra conversa, o board mostra "aval a confirmar", com a hora. Na primeira, o pedido se
  confirma no envio da mensagem, e a escrita sobe sem pergunta.
- **Se a linha for descartada:** anote o motivo que a fábrica deu. A escrita precisa perguntar.

### 4. Enviar a linha com o Claude trabalhando

- **Fazer:** peça algo demorado e, com o Claude ainda trabalhando, envie a linha. No fim do turno, peça para
  subir.
- **Esperado:** um dos dois, e anote qual. Ou a linha é confirmada e a escrita sobe sem pergunta, ou ela não é
  reconhecida e a escrita pergunta.
- **É falha:** a escrita subir sem pergunta sem o board mostrar o aval, ou a linha sumir sem nenhum aviso.

## A tela do board

Só no app desktop, com uma linha de aval e uma de sincronização ainda a confirmar:

- **Fazer:** abra o board no tema claro e no escuro, veja o cartão e o detalhe, e percorra os dois com um leitor
  de tela.
- **Esperado:** "aval a confirmar" e "sincronização à mão a confirmar" são legíveis nos dois temas, o leitor de
  tela os lê, e o botão diz "Aprovar de novo".

## Medir o formato

Em cada superfície, ache a mensagem da linha no arquivo da sessão
(`<pasta do Claude Code>/projects/<projeto>/<sessão>.jsonl`) e anote só os nomes dos campos e os valores
de `entrypoint`, `userType`, `isSidechain`, `origin.kind`, `turnOrigin` e `promptSource`, e se `promptId` e
`turnPromptId` existem e são iguais. Não cole a conversa, caminhos nem nomes na issue.

## Registro para copiar na issue

| Caso | App desktop | Terminal |
|---|---|---|
| 1. Aprovar e subir na mesma mensagem | não conferido | não conferido |
| 2. Enviar só a linha | não conferido | não conferido |
| 3. Interromper o turno | não conferido | não conferido |
| 4. Enviar com o Claude trabalhando | não conferido | não conferido |
| Tela: temas claro e escuro, leitor de tela | não conferido | não se aplica |
| Formato medido | não conferido | não conferido |

Versão do Claude Code: — · Sistema: — · Data: — · Quem conferiu: —
