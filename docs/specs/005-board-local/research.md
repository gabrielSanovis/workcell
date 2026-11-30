# Research: board local da fábrica

Fontes: especificação do MCP Apps (`modelcontextprotocol/ext-apps`, versão estável 2026-01-26), a
documentação do Claude Code e do Claude (conectores e MCP Apps), o changelog do Claude Desktop, o
código do `mcp-atlassian` v0.24.8 (2026-11-23), o registro do npm, `nodejs.org` e o repositório
`microsoft/winget-pkgs`, consultados em 2026-11-26. O que a documentação não garante vem marcado
**confirmar**, com o teste que confirma.

## R1. MCP App na aba Code e o `/factory`

- **Decisão:** o board é um MCP App servido por um servidor MCP local por stdio
  (`factory-board`). A ferramenta `open_board` tem `_meta.ui.resourceUri =
  "ui://factory-board/board.html"`; o recurso tem `mimeType: "text/html;profile=mcp-app"` e todo o
  HTML, CSS e JavaScript embutidos. A skill gerada `/factory` manda o Claude chamar
  `mcp__factory-board__open_board`. A tela recebe os dados no resultado de `open_board` e não chama
  ferramenta nenhuma; as ações dela viram mensagens para a conversa (R10). *Revisto em 2026-11-26
  pelo resultado do T003, abaixo: o desenho anterior tinha ferramentas só da tela (`board_data`,
  `approve`, `revoke_approval`).*
- **Rationale:** a especificação do MCP Apps é estável; o CSP padrão aceita script e estilo
  embutidos e bloqueia conexões (`connect-src 'none'`). Stdio não abre porta (FR-007). O changelog do Claude
  Desktop (v1.37937.0, 2026-08-25) cita "interactive MCP app widgets in the conversation" entre os
  recursos da aba Code, e a issue `anthropics/claude-code#88566` relata o widget na aba Code.
- **Confirmar (primeira tarefa, FR-008):** um protótipo mínimo (uma ferramenta, um HTML com um
  botão que chama outra ferramenta) no Claude Code desktop do Windows, aba Code. Há relato de falha
  de renderização no Windows (`ext-apps#671`, maio de 2026) e o recurso depende de liberação do
  app. Registrar versão do app, resultado e captura de tela aqui.
- **Resultado em 2026-11-26** (num protótipo descartável), Claude Code desktop
  do Windows, aba Code (Claude Code 2.1.331), `ext-apps` 1.7.5 e SDK 1.32.2:
  - **A tela aparece:** ela vem dentro da conversa como "Widget from factory-board-prototype", com
    botões para ocultar e expandir. O host se identifica como `Claude` `1.0.0` e manda
    `theme: "dark"`. A tela recebeu o resultado da ferramenta (`ontoolresult`). **Confirmado.**
  - **Ferramenta só da tela:** `ping`, com `visibility: ["app"]`, ficou fora da lista do modelo.
    O Claude listou só `hello`, `hook_test` e `fail_test`. **Confirmado.**
  - **A tela não consegue chamar o servidor:** clicar em "Ping" devolveu `MCP error -32603: IPC not
    available for MCP tool call`. Na aba Code, a chamada `tools/call` feita pela tela não chega ao
    servidor local. Não achei esse erro documentado, nem uma issue com o mesmo texto; há issues
    parecidas sobre chamadas MCP do Desktop que não chegam ao servidor. Consequência para o
    desenho: tudo o que a tela mostra vem no resultado de `open_board`, e as ações da tela não
    podem depender de ferramentas só da tela (`board_data`, `approve`, `revoke_approval`).
  - **Mensagem da tela para a conversa (`ui/message`):** funciona. O texto vai para a caixa de
    entrada da pessoa, que o envia (ou edita, ou descarta). **Confirmado.**
    - O host só aceita a mensagem logo depois de um clique na própria tela.
    - Ele recusa nos cerca de 5 s seguintes a outra entrada na página, e quando outro pedido já
      usou o mesmo clique.
    - No teste, o primeiro clique foi recusado com esse motivo, e o segundo funcionou.
    - A tela precisa mostrar a recusa e pedir um novo clique.
  - O plano B de exibição não é necessário. O que muda é o caminho das ações da tela (R10).
- **Plano B, se não aparecer:** `open_board` já devolve um resumo em texto (é o que o Claude Code
  CLI mostra, porque o CLI não desenha MCP Apps). O plano B decide entre esse texto como board e
  publicar o board como página estática gerada a partir do armazenamento, sem servidor. Nenhum
  dos dois abre porta.
- **Limites conhecidos:**
  - O resultado de ferramenta no Claude Code tem limite padrão de 25 mil tokens: `open_board`
    devolve só o resumo, e a tela pede os itens por `board_data`, em páginas.
  - A mensagem da tela para a conversa (`ui/message`, usada em "Subir" e "Reler") precisa de
    confirmação da pessoa no Claude.
  - Cada chamada de `open_board` cria uma tela nova; o estado mora no servidor, não na tela.
  - O tema vem do host (`hostContext.theme` e variáveis CSS); a tela usa essas variáveis.
- **Alternativas:** um board na nuvem (exige hospedagem; descartado na spec); uma
  página local servida por HTTP em `127.0.0.1` (abre porta, Princípio II).

## R2. Texto para o Jira Server/DC pelo `mcp-atlassian`

- **Decisão:** o adaptador do Jira entrega Markdown, num subconjunto que o `mcp-atlassian` converte
  para wiki markup sem perda ([contracts/lote.md](contracts/lote.md)). Nunca wiki markup.
- **Rationale:** no Server/DC o `mcp-atlassian` passa a descrição (criar e editar, inclusive dentro
  de `fields`) e o corpo de comentário (inclusive de transição) por
  `JiraPreprocessor.markdown_to_jira` (`src/mcp_atlassian/jira/client.py` e
  `preprocessing/jira.py`). Wiki markup mandado direto seria convertido de novo e estragado:
  `*negrito*` viraria itálico, e `# item` viraria título.
- **Subconjunto seguro:**
  - títulos `#` a `###`;
  - `**negrito**` e `_itálico_`;
  - código em linha;
  - bloco de código com linguagem;
  - listas `-` e `1.` com 2 espaços por nível (com 4 o nível pula);
  - links `[t](url)`;
  - tabela com linha separadora e sem `|` nas células.
- **Riscos registrados:**
  - O conteúdo de bloco de código não é protegido: linha que começa por `#` vira título. O
    conversor marca esses casos como não cobertos, e a escrita fica pendente.
  - `***x***` perde o itálico.
  - A citação `>` não tem regra: fica fora do HTML aceito.
- **Leitura:** `jira_get_issue` converte o wiki de volta para Markdown com perda (tabelas, `+x+`).
  Por isso a mudança na origem é detectada pela data de atualização da issue, não pela comparação
  do texto lido com o gravado.
- **Alternativa guardada:** `DISABLE_JIRA_MARKUP_TRANSLATION=true` no servidor, com o adaptador
  gerando wiki markup. É determinístico e sem perda, mas vale para o servidor inteiro (muda o que
  todos os usuários do servidor MCP compartilhado leem). Fica para o caso de a validação num Jira de testes mostrar
  perda que o subconjunto não evita.
- **Confirmar:** num Jira de testes, gravar os casos de ouro do conversor e comparar o wiki markup gravado
  com o esperado (quickstart, seção 3).

## R3. Armazenamento do board

- **Decisão:** JSON em arquivos na pasta do usuário: `%LOCALAPPDATA%\workcell\boards\
  <fábrica>\`, um arquivo por item, `keys.json` para o mapa de chaves e `board.json` com a versão do
  formato ([contracts/board.md](contracts/board.md)).
  - Escrita atômica: arquivo temporário na mesma pasta e `rename`.
  - Trava por arquivo: `<arquivo>.lock` criado com `open(..., 'wx')`, com espera curta e descarte de
    trava velha (mais de 30 s).
- **Rationale:** o hook `PreToolUse` em PowerShell precisa ler o aval do board e o texto pendente
  de um item em menos de 300 ms, sem iniciar o Node. JSON o PowerShell 5.1 lê
  (`ConvertFrom-Json`); SQLite, não. Um arquivo por item mantém a disputa entre duas sessões no
  nível do item.
- **Alternativas:** `node:sqlite` (transações e consultas melhores, mas ilegível para o hook e ainda
  marcado como em desenvolvimento no Node 24); um JSON único (toda escrita disputa o mesmo arquivo).
- **Teste:** duas escritas concorrentes no mesmo item, em processos separados, terminam sem perda e
  com o JSON válido.

## R4. Parser e conversor do HTML restrito

- **Decisão:** parser próprio, estrito, sem dependência:
  - um tokenizador que reconhece só as tags e os atributos da tabela do contrato e as cinco
    entidades;
  - qualquer outra coisa é erro, com a linha;
  - ele monta uma árvore pequena;
  - cada adaptador a percorre para gerar o texto do destino.
- **Rationale:** o conjunto é pequeno e fechado, e recusar tudo o que não conhece é exatamente o
  que o FR-014 pede; um parser HTML geral aceitaria HTML malformado de jeitos que mudam a saída. Sem
  dependência, o bundle do board fica pequeno e a saída não muda com a versão de terceiros.
- **Teste:** casos de ouro por destino; os mesmos casos duas vezes dão o mesmo resultado byte a
  byte; casos de recusa (tag, atributo, entidade, `href` sem `http(s)`, texto solto).
- **Alternativas:** `parse5` ou `htmlparser2` (tolerantes, maiores, e a tolerância é o problema);
  converter com o modelo (não determinístico, proibido pelo FR-016).

## R5. Como o hook identifica o lote aprovado e o aval do board

- **Decisão:**
  1. **Na aprovação do inspetor**, o `post-tool-use.ps1` chama o Node uma vez (`board.mjs
     render`). Ele guarda no estado da sessão o lote e, por destino, o texto convertido e
     normalizado de todos os campos.
  2. **Em cada escrita**, o `pre-tool-use.ps1` só compara texto (`Contains`, como na spec 004) e
     calcula sha256 em PowerShell, sem iniciar o Node.
  3. **Fora de uma estação** (subir um pendente), o texto aprovado vem do arquivo do item no board.
  4. **O aval do board** é o sha256 de cada campo convertido, mostrado na tela e gravado pela
     ferramenta `approve`, que só a tela chama.
- **Rationale:** o modelo nunca produz o texto de destino: ele copia o que `record_batch` e
  `pending` devolvem, e o hook confere contra a conversão feita por código. O aval do board não
  pode ser forjado pelo modelo porque `approve` não está na lista dele e o hook recusa a chamada.
- **`permissions.ask`:** pela documentação do Claude Code, a decisão de um hook não passa por cima de
  uma regra `ask` (R2 da spec 004). Para o aval do board dispensar a pergunta (SC-006), as escritas
  dos destinos externos saem de `permissions.ask`, e o hook decide sempre: `ask`, ou `allow` com
  aval do board válido. Erro no hook continua recusando toda ferramenta `mcp__`, e o `doctor`
  continua conferindo que o hook bloqueia (`hook-nao-bloqueia`).
- **Confirmar no app:**
  - `ask` devolvido pelo hook pergunta mesmo com o modo de permissão que aceita edições;
  - `allow` devolvido pelo hook não pergunta;
  - o evento do Claude Code para ferramenta que falhou (`PostToolUseFailure`) existe e recebe o
    erro. Sem esse evento, a escrita que falhou fica `a-subir` em vez de `pendente`, sem perder
    nada.

  Se o `allow` do hook não dispensar a pergunta, o aval do board passa a só preencher o motivo da
  pergunta. O SC-006 é revisto com a pessoa.
- **Resultado em 2026-11-26** (T004), protótipo no Claude Code desktop do Windows, aba Code
  (Claude Code 2.1.331), sessão em modo de permissão `auto`, ferramenta MCP fora de
  `permissions.ask`:
  - **`ask` pergunta:** a chamada com `mode: ask` levou 22 s entre o pedido e o resultado (a pessoa
    confirmou). **Confirmado.**
  - **`allow` não pergunta:** a chamada com `mode: allow` levou 0,8 s, sem pergunta.
    **Confirmado.**
  - **`PostToolUseFailure` existe:** o hook recebe `error` (a mensagem da ferramenta),
    `is_interrupt`, `duration_ms`, `tool_input` e `tool_use_id`. **Confirmado.**
  - Todos os eventos de ferramenta MCP trazem `mcp_server.name`. Com ele, o hook acha o destino
    sem depender do prefixo do nome da ferramenta.
- **Alternativas:** chamar o Node em todo `PreToolUse` (mais simples, mas soma a partida do Node a
  cada ferramenta); deixar o servidor do board gravar no Jira (proibido pelo Princípio I e pelo
  FR-030).

## R6. Registro do servidor do board no projeto

- **Decisão:**
  - `.mcp.json` com `mcpServers.factory-board = { "command": "node", "args":
    [".claude/factory/board.mjs", "serve"] }`.
  - `settings.json` com `enabledMcpjsonServers` contendo `factory-board` (item de array
    gerenciado). Assim a pessoa não precisa aprovar o servidor na primeira sessão.
  - As ferramentas do modelo vão em `permissions.allow`.
- **Confirmar:**
  - O Claude Code inicia o servidor stdio com a pasta do projeto como pasta atual. Se não, usar
    `${CLAUDE_PROJECT_DIR}` no argumento, que o `.mcp.json` expande.
  - `_meta["anthropic/alwaysLoad"]` em `open_board` evita que a ferramenta fique adiada.
- **Resultado em 2026-11-26** (T003), com o protótipo registrado em escopo local:
  - **Pasta atual:** o servidor stdio inicia na raiz do projeto, e `CLAUDE_PROJECT_DIR` chega ao
    processo com o mesmo valor. **Confirmado.** O caminho relativo `.claude/factory/board.mjs`
    serve.
  - **Ferramentas adiadas:** sem `alwaysLoad`, as ferramentas do servidor ficaram adiadas, e o
    Claude precisou buscá-las antes de chamar `hello`. O `alwaysLoad` em `open_board` segue
    recomendado.
  - **`enabledMcpjsonServers`:** não testado, porque o protótipo não estava no `.mcp.json`. Fica
    para o T029.
- **Rationale:** produto e QA não instalam o CLI. O bundle commitado é o único jeito de o servidor
  chegar a eles pelo próprio repositório (Princípio VIII).

## R7. Node em todos os computadores

- **Decisão:** o instalador de primeiro acesso garante Node 24 ou mais novo, sem administrador.
  - Lê a versão com `node --version`.
  - Se faltar Node ou ele for mais antigo, baixa o zip oficial da última 24 a partir de
    `https://nodejs.org/dist/latest-v24.x/`. Confere o sha256 com o `SHASUMS256.txt` da mesma
    pasta e extrai em `%LOCALAPPDATA%\Programs\nodejs`.
  - Acrescenta essa pasta ao PATH do usuário e ao da sessão atual.
- **Rationale:** os pacotes do winget (`OpenJS.NodeJS.24` e `OpenJS.NodeJS.LTS`) são MSI por máquina,
  que pede elevação. O zip por usuário funciona sem administrador. Fixar a linha 24 segue a
  política do projeto e o pipeline. O 24 está em manutenção LTS até 2028-04-30; o LTS ativo hoje é o 26,
  e o motor aceita 24 ou mais novo, então uma máquina com 26 já atende.
- **Riscos:** proxy corporativo ou AppLocker bloqueando o download ou a execução em
  `%LOCALAPPDATA%`. O instalador mostra o erro, o caminho alternativo (`winget install --id
  OpenJS.NodeJS.24 -e`, com administrador) e segue sem o board. O início de sessão continua
  avisando.

## R8. Estações e preset

- **Decisão:**
  - O texto gerado das estações (`templates/station.ts`) passa a pedir o lote no envelope de
    [contracts/lote.md](contracts/lote.md), com o conteúdo em HTML restrito.
  - Os passos de gravação passam a ser:
    1. `record_batch` (board);
    2. para cada escrita e cada destino da resposta, chamar a ferramenta com os argumentos
       devolvidos, sem mudar nada;
    3. transição pelo estado do destino.
  - Os inspetores recebem o lote igual e conferem o conteúdo, não o formato.
  - As skills externas (máquinas do `mattpocock/skills`) não mudam: o formato é responsabilidade da
    estação.
  - O preset ganha uma MINOR: as estações deixam de citar a "formatação do Jira" e passam a citar o
    lote. A bancada passa a esperar o envelope.
- **Rationale:** a estação é o contrato, e a máquina é trocável (Princípio VIII). O formato do lote
  é contrato.

## R9. Dependências do bundle do board

- **Decisão:**
  - Servidor: `@modelcontextprotocol/sdk` 1.32.2, com o `_meta` do MCP Apps escrito à mão.
  - Tela: o `App` de `@modelcontextprotocol/ext-apps`, embutido no HTML pelo `esbuild`.
  - As duas dependências em versão exata, as duas MIT, com o aviso de licença no bundle.
  - A versão do `ext-apps` (linha 1.x, compatível com o SDK 1.x, ou 2.x com o SDK novo) é fixada
    no protótipo do R1, pela que funcionar na aba Code.
- **Rationale:**
  - Os auxiliares de servidor do `ext-apps` são opcionais.
  - O SDK 1.x é o estável que funciona por stdio.
  - Escrever o `_meta` à mão deixa o contrato explícito nos testes.
- **Meta:** bundle do board com menos de 1,5 MB.

## R10. Ações da tela pela conversa e aval pelo board

- **Contexto:** no T003, a tela do board não conseguiu chamar ferramentas do servidor na aba Code
  (`IPC not available for MCP tool call`), mas conseguiu pôr uma mensagem na caixa de entrada da
  pessoa (`ui/message`).
- **Decisão:**
  1. **Dados:** a tela mostra só o que vem no resultado de `open_board` (`structuredContent`),
     com filtros na própria tela. Um board grande é filtrado pelo Claude, chamando `open_board`
     com `filter`.
  2. **Ações:** cada botão da tela escreve uma mensagem padronizada na caixa de entrada. A pessoa
     envia, edita ou descarta. Nada acontece sem esse envio.
  3. **Comandos determinísticos:** o hook `UserPromptSubmit` lê as linhas da mensagem enviada que
     seguem o formato de [contracts/board.md](contracts/board.md#ações-da-tela) e chama `board.mjs`
     para gravar. Assim, aprovar, retirar o aval e informar a chave não passam pelo modelo.
  4. **Pedidos ao Claude:** "Subir" e "Reler" são pedidos comuns ao Claude, que segue com as
     ferramentas de sempre.
  5. **Aval pelo board:** a linha `Aprovo subir <item> para <destino> (sha256 <h1>,<h2>...)` só vale
     quando os hashes batem com os campos atuais da escrita. Linha editada, hash velho ou item
     desconhecido não grava aval; a resposta do hook diz por quê. O aval fica com a origem
     "board", e o `pre-tool-use.ps1` o usa como no R5.
- **Rationale:**
  - O aval continua sendo um ato da pessoa: a mensagem só existe se ela clicar na tela e
    enviar.
  - O modelo não escreve mensagens da pessoa, então não consegue forjar a linha. A ferramenta
    `approve` deixa de existir, e com ela o risco de o modelo chamá-la.
  - O texto que a pessoa aprova é o que a tela mostrou, preso pelos hashes.
- **Limites:**
  - O host recusa a mensagem se ela não vier logo depois de um clique na tela, ou se vier nos
    cerca de 5 s seguintes a outra entrada. A tela mostra a recusa e pede outro clique.
  - O resultado de `open_board` entra no contexto do modelo: os dados vão compactos, com no máximo
    200 itens por chamada.
  - **Confirmar no T025:** quanto do `structuredContent` o Claude Code repassa ao modelo.
- **Alternativas:**
  - Ferramentas só da tela: não funcionam na aba Code hoje (T003).
  - Página fora do Claude: abre porta ou depende de navegador.
  - O modelo chamar `approve` depois da mensagem: o aval passaria a depender do modelo.
