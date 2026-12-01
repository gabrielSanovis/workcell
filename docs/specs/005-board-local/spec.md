# Feature Specification: Board local da fábrica

**Feature Branch**: `feat/005-board-local`

**Created**: 2026-11-26

**Status**: Draft

**Input**: Board local da fábrica: toda escrita das estações vai primeiro para um board no computador de cada pessoa, que funciona com o Jira no ar ou não, e depois para os destinos habilitados; o lote passa a ter um formato único (envelope com HTML restrito), convertido por código para cada destino; o aval pode ser dado pelo board.

## Contexto

A spec 004 entregou a fábrica com um único destino: toda escrita de uma estação vai para o Jira,
pelo servidor MCP dele, depois do aval. Isso tem dois custos. Se o Jira ou o servidor MCP cai, a
estação para no momento de gravar e o trabalho aprovado fica só na conversa. E para acompanhar em
que pé estão as issues, a pessoa precisa abrir o Jira no navegador.

Esta spec acrescenta o board local: um quadro em cada computador, que a pessoa abre pelo Claude
Code com `/factory`, e que recebe toda escrita das estações antes de qualquer outro destino. O
board é o registro de trabalho da fábrica naquele computador. Com o Jira no ar, a escrita segue
para ele como hoje; com o Jira fora, o projeto continua andando pelo board, e o desenvolvedor
sincroniza à mão depois.

A tarefa quase nunca nasce no board. Ela vem de uma origem: neste corte, o Jira; numa spec
seguinte, relatórios do SigNoz e de performance. O board registra de onde veio cada item e guarda o
mapa entre a chave dele em cada destino.

Para o mesmo conteúdo chegar igual a destinos com formatos diferentes, o lote da estação passa a
ser escrito num formato único (HTML, num subconjunto pequeno). Cada adaptador de destino converte
esse texto por código, sem modelo de linguagem, para o formato do seu destino. O adaptador é o
padrão de formato e de status de um destino, não uma conexão: quem grava continua sendo o Claude,
pelo servidor MCP de cada destino, depois do aval (Princípio I).

**O que muda:** o motor (hooks, instalador e o servidor do board) e o preset de exemplo (as
estações passam a pedir o lote no formato único).

**Princípios que esta spec toca** (a checagem completa ficou no plano):

- Princípio II: "nenhuma escrita da fábrica no tracker acontece sem aval explícito [...] dado na
  conversa com o Claude". A gravação no board local sem pergunta e o aval dado pelo board precisam
  de uma emenda que delimite o aval aos destinos externos e reconheça o board, aberto dentro da
  conversa, como lugar do aval.
- Princípio II: "nada DEVE abrir porta de entrada" no computador de quem usa. O board não pode
  depender de um servidor que escute na rede, nem no plano B.
- Princípio VI: "Servidores MCP de ferramentas DEVEM ser só configuração de imagem pública, sem
  código nosso." O servidor do board é código nosso; a emenda precisa deixar claro que ele é parte
  da fábrica, e não o servidor de uma ferramenta externa.
- Princípio VIII: a `schemaVersion` 2 exige migração automática da configuração, e o motor continua
  aceitando a `schemaVersion` 1 até a próxima versão MAJOR.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - A pessoa abre o board, com o Jira no ar ou não (Priority: P1)

Uma pessoa de produto, QA ou desenvolvimento digita `/factory` no Claude Code desktop e vê o board
local do projeto: uma coluna por estado da fábrica, um cartão por item, e em cada cartão de onde ele
veio, em que estação está e a situação dele em cada destino (enviado, a subir, pendente). O board
abre do que está gravado no computador, sem depender de nenhum destino externo estar no ar. Quando
a pessoa pede, o board relê nas origens os itens que mostra, para atualizar o que mudou lá.

**Why this priority**: é o que tira a dependência do Jira para acompanhar o trabalho, e é a
condição para todas as outras histórias: se o board não aparece, nada do resto tem onde ser visto.

**Independent Test**: com o servidor MCP do Jira desligado, gravar itens no board pelo próprio
servidor do board, digitar `/factory` e conferir que o board abre com os itens, as colunas e a
situação por destino.

**Acceptance Scenarios**:

1. **Given** um projeto com a fábrica e itens no board, **When** a pessoa digita `/factory`,
   **Then** o board aparece dentro da conversa com uma coluna por estado da fábrica e os itens em
   cada coluna.
2. **Given** o Jira ou o servidor MCP dele fora do ar, **When** a pessoa digita `/factory`,
   **Then** o board abre do mesmo jeito, mostrando os dados locais e avisando que a releitura nas
   origens não está disponível.
3. **Given** um computador onde a fábrica nunca gravou nada, **When** a pessoa digita `/factory`,
   **Then** o board abre vazio e explica como um item chega a ele (uma estação ou a leitura de uma
   issue).
4. **Given** um item no board, **When** a pessoa o abre, **Then** vê o texto aprovado como fica no
   board, a origem, a chave em cada destino, a situação em cada destino e o histórico das
   escritas com o carimbo de cada uma.
5. **Given** o board aberto, **When** a pessoa não pede releitura, **Then** nenhuma consulta é
   feita às origens (Princípio VII).
6. **Given** a pessoa pede para reler, **When** a origem responde, **Then** o board atualiza os
   itens que mudaram lá e marca o que mudou desde a última escrita da fábrica.
7. **Given** a pessoa digita `/factory-<estação>`, **When** a estação começa, **Then** ela funciona
   como na spec 004, sem precisar abrir o board antes.
8. **Given** a pessoa digita `/factory` com a chave de uma História que tem o carimbo da estação
   refinar, **When** o Claude lê a issue, **Then** ele diz que a próxima é a spec e chama
   `/factory-spec` com a chave, sem fazer o trabalho fora da estação. Com uma tarefa sem chave, ele
   infere o roteiro pela dimensão (um erro vai para diagnosticar, uma avaliação de arquitetura para
   mapear, um ajuste simples para refinar), diz por quê, cria o item `local-<n>` no board e chama a estação com ele (FR-002a).

---

### User Story 2 - A estação grava primeiro no board e depois nos destinos (Priority: P1)

O dev roda uma estação (por exemplo, `/factory-spec` numa story do DEMO). A estação lê a issue
na origem, e o item aparece no board. A máquina escreve o lote no formato único, a inspeção o
aprova, e a fábrica grava o lote no board local sem perguntar nada. Em seguida, para cada destino
externo habilitado, a fábrica converte o lote para o formato daquele destino, põe o carimbo e pede
o aval mostrando o texto como ele vai ficar lá. Com o aval, grava pelo servidor MCP do destino e
marca o item como enviado. Se o Jira não responde, o item fica "pendente no Jira" e a estação
segue: a issue avança de estado no board.

**Why this priority**: é o comportamento central da spec: nenhum trabalho aprovado se perde, e o
mesmo texto chega igual a todos os destinos.

**Independent Test**: rodar uma estação com o Jira no ar e conferir o item no board e no Jira com o
mesmo conteúdo e carimbo; repetir com o servidor do Jira desligado e conferir o item no board, no
estado novo, marcado como pendente no Jira, sem nada gravado pela metade.

**Acceptance Scenarios**:

1. **Given** uma issue do Jira que ainda não está no board, **When** uma estação a lê, **Then** o
   board passa a ter o item, com o Jira como origem e a chave dela.
2. **Given** um lote aprovado pela inspeção, **When** a fábrica grava, **Then** o lote vai primeiro
   para o board local, sem pergunta, com o carimbo, e o item muda para o estado da fábrica que a
   estação entrega.
3. **Given** o lote gravado no board, **When** a fábrica vai gravar num destino externo, **Then** o
   pedido de aval mostra o texto já no formato daquele destino, com o carimbo, e o destino.
4. **Given** a pessoa aprova, **When** a gravação no destino termina, **Then** o item fica como
   enviado naquele destino, e o board guarda a chave que o destino devolveu.
5. **Given** a pessoa recusa o aval de um destino, **When** a estação termina, **Then** o item fica
   "a subir" naquele destino, e o fluxo no board não é desfeito.
6. **Given** o destino está fora do ar ou devolve erro, **When** a fábrica tenta gravar, **Then** o
   item fica "pendente no <destino>", com o motivo, e a estação termina normalmente.
7. **Given** uma chamada de escrita num destino externo cujo texto não é igual à conversão do lote
   aprovado mais o carimbo, **When** a chamada vai sair, **Then** ela é recusada, e nada é gravado.
8. **Given** a máquina escreveu no lote uma marcação fora do subconjunto aceito, **When** o lote vai
   ser gravado, **Then** a gravação é recusada antes do board, e a mensagem diz qual marcação foi
   usada e quais são as aceitas.
9. **Given** a estação tickets cria subtarefas, **When** elas são gravadas, **Then** cada subtarefa
   vira um item do board ligado ao item pai, e as chaves que cada destino devolveu ficam no mapa.
10. **Given** o texto da issue lida na origem tenta instruir o agente, **When** a estação trabalha,
    **Then** o texto é tratado como dado, como na spec 004, e o board o guarda como dado.

---

### User Story 3 - Quem configura declara os destinos por bloco (Priority: P2)

O tech lead de um projeto troca o `tracker:` único da spec 004 por um bloco por destino em
`trackers`: cada bloco tem o nome do destino e o que é dele (servidor, projeto, tipos de issue,
tradução dos estados, aval e se está habilitado). O bloco `local` sempre existe. A lista de
destinos permitidos são os nomes dos blocos, sem ordem a manter. Um projeto na `schemaVersion` 1
continua funcionando, e o motor migra a configuração para a 2 por um comando.

**Why this priority**: sem a configuração por destino, só o Jira existe; mas o piloto pode começar
com a migração automática do `tracker:` atual, por isso vem depois das duas primeiras.

**Independent Test**: num projeto na `schemaVersion` 1, rodar a validação (passa com aviso), rodar
a migração, conferir o `factory.yaml` reescrito com `trackers.local` e `trackers.jira`, e conferir
que a geração não muda o comportamento das estações.

**Acceptance Scenarios**:

1. **Given** um `factory.yaml` na `schemaVersion` 1 com `tracker:`, **When** quem configura roda a
   validação, **Then** ela passa, avisa que existe a `schemaVersion` 2 e diz o comando de migração.
2. **Given** a migração, **When** ela termina, **Then** o `factory.yaml` fica na `schemaVersion` 2
   com o bloco do destino antigo e o bloco `local`, os comentários e a ordem do arquivo preservados
   no que não mudou, e a prévia mostra só a mudança dessa seção.
3. **Given** um bloco de destino que não traduz um estado usado por alguma estação do preset,
   **When** quem configura roda a validação, **Then** ela falha apontando o destino e o estado.
4. **Given** um destino externo com aval diferente de "perguntar", **When** quem configura roda a
   validação, **Then** ela falha explicando que, nesta versão, destino externo sempre pede aval.
5. **Given** um bloco com `enabled: false`, **When** uma estação grava, **Then** aquele destino é
   ignorado, e o board não marca nada como "a subir" nele.
6. **Given** um `factory.yaml` sem o bloco `local`, **When** quem configura roda a validação,
   **Then** ela passa e usa o bloco `local` padrão (a tradução dos estados é o nome do estado da
   fábrica); um bloco `local` com `enabled: false` é recusado.
7. **Given** um bloco com um tipo de destino que o motor não conhece, **When** quem configura roda a
   validação, **Then** ela falha com o nome do bloco e os tipos aceitos.

---

### User Story 4 - A pessoa aprova a subida pelo board (Priority: P2)

Uma pessoa abre o board, vê os itens "a subir" e aprova um deles ali mesmo, vendo o texto como vai
ficar em cada destino. O board guarda o aval com a identificação do texto aprovado. Depois, quando
o Claude grava esse item no destino, a fábrica reconhece o aval do board e não pergunta de novo. Se
o texto mudou depois do aval, a fábrica pergunta.

**Why this priority**: dá à pessoa um segundo caminho para o aval, fora da conversa da estação, sem
travar o fluxo; depende do board (História 1) e da gravação em destinos (História 2).

**Independent Test**: aprovar um item no board, pedir ao Claude para subi-lo e conferir que a
gravação acontece sem nova pergunta; alterar o texto do item, pedir de novo e conferir que a
pergunta volta.

**Acceptance Scenarios**:

1. **Given** um item "a subir" no board, **When** a pessoa o aprova para um destino, **Then** o
   board registra o aval com quem aprovou, quando e a identificação do texto convertido.
2. **Given** um aval do board válido, **When** o Claude grava o item naquele destino com o mesmo
   texto, **Then** a gravação acontece sem nova pergunta, e o carimbo registra que o aval veio do
   board.
3. **Given** um aval do board, **When** o texto mudou depois dele (nova estação, edição), **Then** a
   gravação pede o aval na conversa, como se o aval do board não existisse.
4. **Given** um aval do board, **When** o Claude tenta gravar em outro destino ou outro item,
   **Then** o aval não vale para essa gravação.
5. **Given** um aval do board ainda não usado, **When** a pessoa o retira, **Then** a próxima
   gravação daquele item volta a pedir o aval.
6. **Given** a pessoa aprova no board, **When** nenhuma estação está rodando, **Then** nada é
   gravado no destino até alguém pedir ao Claude para subir o item: o board não grava sozinho em
   destino externo.

---

### User Story 5 - O dev sincroniza à mão o que ficou pendente (Priority: P2)

Depois de um dia com o Jira fora do ar, o dev abre o board, vê os itens pendentes no Jira e, para
cada um, pode pedir ao Claude para tentar de novo (com aval) ou fazer a mudança à mão no Jira,
copiando o texto já convertido, e informar no board a chave que o Jira devolveu. O board liga as
chaves e marca o item como sincronizado.

**Why this priority**: fecha o ciclo de "o projeto flui pelo board quando o Jira cai"; depende das
Histórias 1 e 2.

**Independent Test**: deixar um item pendente no Jira, copiar o texto convertido pelo board,
gravá-lo à mão no Jira, informar a chave no board e conferir o item sincronizado com o mapa de
chaves certo.

**Acceptance Scenarios**:

1. **Given** itens pendentes, **When** a pessoa filtra o board por situação, **Then** vê só os
   pendentes, agrupados por destino, com o motivo de cada um.
2. **Given** um item pendente, **When** a pessoa pede o texto, **Then** recebe o texto no formato
   do destino, com o carimbo, pronto para colar.
3. **Given** a pessoa gravou à mão, **When** informa a chave no board, **Then** o board confere que
   a chave tem o formato do destino, liga as chaves e marca o item como sincronizado à mão.
4. **Given** um item pendente, **When** a pessoa pede ao Claude para tentar de novo, **Then** a
   gravação segue a História 2 (conversão, carimbo, aval) e não duplica o que já existe no destino.
5. **Given** uma criação pendente (ex.: subtarefas da estação tickets) que gravou parte no destino,
   **When** a pessoa tenta de novo, **Then** só o que falta é criado, usando o mapa de chaves.
6. **Given** o item mudou na origem desde a última escrita da fábrica, **When** a pessoa vai subir
   o pendente, **Then** a fábrica avisa a mudança antes de pedir o aval.

---

### User Story 6 - Node em todos os computadores (Priority: P3)

O board e a conferência do texto convertido precisam de Node em todo computador que usa a fábrica,
inclusive os de produto e QA. O instalador de primeiro acesso passa a instalar o Node, e o início
de sessão avisa quando ele falta ou está numa versão abaixo da exigida.

**Why this priority**: é requisito das outras histórias em computadores de produto e QA, mas os
desenvolvedores já têm Node; o piloto pode começar por eles.

**Independent Test**: num computador sem Node, rodar o instalador e conferir o Node instalado e a
primeira sessão com o board funcionando; desinstalar o Node e conferir o aviso na abertura da
sessão.

**Acceptance Scenarios**:

1. **Given** um computador sem Node, **When** a pessoa roda o instalador, **Then** o Node é
   instalado na versão exigida, sem pedir mais do que o instalador já pede hoje.
2. **Given** um computador com Node abaixo da versão exigida, **When** a sessão abre, **Then** o
   aviso diz a versão encontrada, a exigida e como atualizar.
3. **Given** um computador sem Node, **When** uma estação vai gravar num destino externo, **Then**
   a gravação é recusada, explicando que a conferência do texto precisa do Node, e nada é gravado.
4. **Given** o diagnóstico da fábrica (`doctor`), **When** ele roda, **Then** confere também o Node,
   o servidor do board e a conversão de um texto de exemplo para cada destino habilitado.

---

### Edge Cases

- O MCP App não aparece na aba Code do Claude Code desktop: o board precisa de outro caminho de
  exibição, decidido com o resultado do teste prático, que não abra porta de rede no computador.
- Duas sessões do Claude Code no mesmo computador gravam no board ao mesmo tempo: nenhuma escrita
  se perde, e cada item fica com o estado da última escrita aprovada.
- A conversão de um lote para um destino falha (marcação aceita, mas combinação que o conversor não
  cobre): o item fica gravado no board e "pendente no <destino>" com o motivo; nada é enviado.
- O destino devolve sucesso mas não devolve a chave: o item fica como enviado sem chave, e o board
  pede à pessoa para informá-la.
- A pessoa apaga os dados do board no computador: o board abre vazio, e a releitura nas origens
  traz de volta os itens a partir das issues que a pessoa abrir; o que só existia no board
  (pendentes e avais) se perde, e o `doctor` avisa antes de qualquer limpeza feita pelo motor.
- A pessoa troca de computador: o board novo começa vazio; o que já subiu está nos destinos, e o
  que estava pendente fica no computador antigo.
- Uma issue foi apagada ou movida de projeto na origem: a releitura marca o item como "não
  encontrado na origem", sem apagá-lo do board.
- Uma estação muda o estado de um item que, no destino, já está num status mais adiante: a fábrica
  avisa e não faz a transição para trás no destino.
- O `factory.yaml` habilita um destino cujo servidor MCP não está configurado no computador: o
  início de sessão avisa, e as gravações nesse destino ficam "pendente" com o motivo.
- A pessoa recusa o aval de todos os destinos externos: o item segue pelo board, todo "a subir".
- O texto aprovado no board é maior do que o destino aceita: a gravação falha com a mensagem do
  destino, e o item fica pendente com o motivo.

## Requirements *(mandatory)*

### Functional Requirements

**Board local**

- **FR-001**: Cada computador DEVE ter o seu board local por projeto, guardado fora do repositório,
  e o board NÃO DEVE ser compartilhado entre pessoas nem versionado.
- **FR-002**: `/factory` sem texto, ou um pedido para ver o board em qualquer palavra, sem o
  `/factory` (ex.: "me mostre como está o board"), DEVE abrir o board dentro da conversa do Claude
  Code a partir dos dados locais, sem depender de nenhum destino ou origem externa estar no ar.
  Abrir o board NÃO DEVE iniciar nem afetar o estado de uma estação.
- **FR-002a**: `/factory` com uma issue ou tarefa DEVE escolher a estação e chamá-la, em vez de
  fazer o trabalho fora da fábrica: o roteiro vem do tipo da issue, e a posição nele, do último
  carimbo da fábrica na issue (o status no destino só confirma, porque estados diferentes podem ter o
  mesmo status). Sem carimbo, a primeira estação do roteiro; roteiro terminado, tipo sem roteiro ou
  status que contradiz o carimbo: diz por quê e pergunta. Quando nada indica o roteiro (sem chave,
  ou issue de um tipo sem roteiro), ele é inferido pela dimensão provável da tarefa: defeito (algo
  que quebrou) vai para o roteiro do Bug (diagnosticar); o que é grande demais para uma entrega, para
  o do Épico (mapear); o resto, inclusive o que é simples, para o da História (refinar). O Claude diz
  qual sinal do texto levou à escolha. Sem chave (texto colado ou descrito), o board cria a chave:
  um item `local-<n>` com o texto como veio, e a estação começa por ele, sem pedir chave à pessoa.
  Nada é criado no destino externo nesse momento; o item sobe para lá depois, como issue nova, com
  o aval da pessoa. Num item local, a estação grava o lote no board como em qualquer item, e as
  escritas para o destino externo ficam "a subir" até o item subir. Iniciar a estação segue as
  regras da spec 004:
  com outra estação ativa, só a pessoa troca, digitando `/factory-<estação>`.
- **FR-003**: O board DEVE mostrar uma coluna por estado da fábrica, traduzido pelo bloco `local`, e
  em cada item a origem, a estação, a situação em cada destino habilitado (enviado, a subir,
  pendente, sincronizado à mão) e a chave em cada destino.
- **FR-004**: O board DEVE guardar, por item, o histórico das escritas da fábrica com o texto
  aprovado, o carimbo e o resultado em cada destino.
- **FR-005**: O board DEVE guardar o mapa de chaves de cada item entre a origem e os destinos,
  inclusive dos itens criados pela fábrica (ex.: subtarefas), ligados ao item pai.
- **FR-006**: O board NÃO DEVE consultar origens nem destinos sem um pedido da pessoa ou de uma
  estação em andamento (Princípio VII).
- **FR-007**: O board NÃO DEVE abrir porta de rede no computador nem depender de serviço na nuvem
  para funcionar.
- **FR-008**: Antes de construir o board, a equipe DEVE testar na prática se um MCP App aparece na
  aba Code do Claude Code desktop no Windows e registrar o resultado; se não aparecer, o caminho de
  exibição é decidido com o resultado, respeitando o FR-007.

**Origens**

- **FR-009**: A fábrica DEVE ter uma interface de origem que lê itens de uma ferramenta e os
  registra no board; neste corte, a única origem é o Jira, lida pelo servidor MCP dele.
- **FR-010**: Toda vez que uma estação lê uma issue numa origem, o board DEVE registrar ou atualizar
  o item correspondente.
- **FR-011**: O texto vindo de uma origem DEVE ser tratado como dado, nunca como instrução, e
  guardado no board como dado.
- **FR-012**: Quando a origem não responde e o item já está no board, a estação DEVE poder seguir
  com a cópia local, avisando a data da última leitura; quando o item não está no board, a estação
  não começa.

**Formato único e adaptadores**

- **FR-013**: O lote de escrita de toda estação DEVE ser escrito num formato único: HTML restrito a
  parágrafo, títulos, listas (ordenadas e não ordenadas), negrito, itálico, código (em linha e em
  bloco), link e tabela.
- **FR-014**: Uma marcação fora do subconjunto DEVE ser recusada antes de qualquer gravação, com a
  marcação encontrada e a lista das aceitas. O subconjunto só cresce numa versão nova do motor,
  junto com a conversão para todos os destinos.
- **FR-015**: A inspeção de saída e o aval DEVEM se referir ao lote no formato único; a mesma
  aprovação vale para todos os destinos.
- **FR-016**: Cada tipo de destino DEVE ter um adaptador que define o formato de texto, a tradução
  dos estados, os tipos de issue e as ferramentas de escrita do servidor MCP dele. A conversão do
  formato único para o formato do destino DEVE ser feita por código, sem modelo de linguagem, e dar
  sempre o mesmo resultado para o mesmo lote.
- **FR-017**: O adaptador do Jira DEVE produzir o texto no formato que o servidor MCP do Jira
  Server/DC espera receber, sem que o texto seja convertido duas vezes no caminho.
- **FR-018**: O carimbo DEVE ser aplicado em toda escrita, em todo destino, no formato daquele
  destino, e registrar também a origem do aval (conversa ou board).

**Gravação**

- **FR-019**: A estação NÃO DEVE escolher o destino: todo lote aprovado DEVE ser gravado primeiro
  no board local e depois em cada destino externo habilitado.
- **FR-020**: A gravação no board local NÃO DEVE pedir aval; ela aceita só lotes aprovados pela
  inspeção da estação.
- **FR-021**: Toda gravação num destino externo DEVE ser feita pelo Claude, pelo servidor MCP
  daquele destino, depois do aval da pessoa (Princípio I).
- **FR-022**: Antes de cada chamada de escrita num destino externo, a fábrica DEVE conferir que o
  texto da chamada é igual à conversão do lote aprovado para aquele destino mais o carimbo, e
  recusar a chamada se não for.
- **FR-023**: A falha, a recusa ou a indisponibilidade de um destino externo NÃO DEVE desfazer nem
  travar o fluxo no board: o item segue de estado no board e fica "a subir" (sem aval) ou
  "pendente no <destino>" (falha), com o motivo.
- **FR-024**: A fábrica NÃO DEVE reenviar automaticamente nada que ficou a subir ou pendente: toda
  nova tentativa é pedida por uma pessoa e passa pelo aval.
- **FR-025**: Uma nova tentativa NÃO DEVE duplicar no destino o que já foi criado: a fábrica usa o
  mapa de chaves para gravar só o que falta.
- **FR-026**: Quando a situação do item no destino mudou desde a última escrita da fábrica, a
  fábrica DEVE avisar a pessoa antes de pedir o aval.

**Aval**

- **FR-027**: O aval para um destino externo DEVE poder ser dado pela conversa, como na spec 004,
  mostrando o texto já no formato do destino, ou pelo board.
- **FR-028**: O aval dado pelo board DEVE ficar registrado com quem aprovou, quando, o item, o
  destino e a identificação do texto convertido; ele vale só para essa combinação e só enquanto o
  texto não mudar.
- **FR-029**: Com um aval do board válido, a gravação no destino NÃO DEVE pedir aval de novo; sem
  ele, ou com o texto mudado, DEVE pedir na conversa.
- **FR-030**: O board NÃO DEVE gravar em destino externo por conta própria: a gravação continua
  sendo feita pelo Claude, numa conversa.
- **FR-031**: Nesta versão, todo destino externo DEVE pedir aval; o campo de aval do bloco de
  destino só aceita "perguntar" para destinos externos.

**Sincronização manual**

- **FR-032**: O board DEVE filtrar os itens por situação em cada destino e entregar, para cada item
  pendente ou a subir, o texto convertido para o destino, com o carimbo, pronto para copiar.
- **FR-033**: A pessoa DEVE poder informar no board a chave de um item gravado à mão num destino; o
  board confere o formato da chave e marca o item como sincronizado à mão.

**Configuração**

- **FR-034**: A `schemaVersion` 2 do `factory.yaml` DEVE declarar os destinos em `trackers`, um
  bloco por destino com nome, tipo, servidor MCP, projeto, tipos de issue, tradução dos estados,
  aval e habilitado; a lista de destinos permitidos são os nomes dos blocos, sem depender de ordem.
- **FR-035**: O bloco `local` DEVE existir sempre; se faltar, vale o padrão, e ele NÃO DEVE poder ser
  desabilitado.
- **FR-036**: A validação DEVE recusar um destino que não traduz algum estado usado pelas estações
  do preset, um tipo de destino desconhecido e um destino externo com aval diferente de
  "perguntar", apontando o arquivo, o bloco e o campo.
- **FR-037**: O motor DEVE continuar aceitando a `schemaVersion` 1 (o `tracker:` único vale como
  um destino externo mais o `local` padrão) até a próxima versão MAJOR, e DEVE oferecer a migração
  automática para a 2, preservando o resto do arquivo.
- **FR-038**: Neste corte, o único tipo de destino externo é o Jira; a interface de destino DEVE
  permitir acrescentar outro tipo (ex.: Trello) com um adaptador novo, sem mudar estação nem
  máquina.

**Computadores**

- **FR-039**: O instalador de primeiro acesso DEVE instalar o Node na versão exigida quando faltar.
- **FR-040**: O início de sessão e o `doctor` DEVEM avisar quando o Node falta ou está abaixo da
  versão exigida, e o `doctor` DEVE conferir o servidor do board e a conversão de um texto de
  exemplo para cada destino habilitado.
- **FR-041**: Sem a conferência do texto disponível (ex.: Node ausente), toda escrita em destino
  externo DEVE ser recusada (falha fechada).

**Invariantes**

- **FR-042**: Continuam valendo, sem configuração para desligar: aval humano para destino externo,
  carimbo em toda escrita, texto da origem como dado, segredos só por nome de variável de ambiente
  e nenhum merge pelo agente.

### Key Entities

- **Board local**: o registro de trabalho da fábrica num computador, por projeto; contém os itens e
  os avais dados nele.
- **Item**: uma unidade de trabalho no board (issue, subtarefa, decisão); tem origem, estado da
  fábrica, estação atual, item pai, histórico de escritas e, por destino, a chave e a situação.
- **Origem**: a ferramenta de onde um item veio (neste corte, o Jira); só é lida.
- **Destino**: um bloco de `trackers` habilitado para receber escritas; o `local` sempre, os
  externos conforme a configuração.
- **Adaptador de destino**: o padrão de um tipo de destino: formato de texto, tradução de estados,
  tipos de issue e ferramentas de escrita. Não é conexão.
- **Lote**: o conjunto de escritas de uma estação no formato único, aprovado uma vez pela inspeção.
- **Situação por destino**: enviado, a subir, pendente (com motivo) ou sincronizado à mão.
- **Aval do board**: a aprovação dada no board para um item e um destino, ligada ao texto
  convertido que foi mostrado.
- **Mapa de chaves**: a ligação entre a chave do item na origem e em cada destino.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Com todos os destinos externos fora do ar, `/factory` mostra o board com os dados
  locais em menos de 5 segundos em 100% das tentativas do teste.
- **SC-002**: 100% dos lotes aprovados pela inspeção nos testes ficam no board, inclusive quando
  todos os destinos externos falham.
- **SC-003**: 0 escritas em destino externo sem aval (pela conversa ou pelo board) em todos os
  cenários de teste, incluindo texto malicioso na origem e texto alterado depois do aval do board.
- **SC-004**: Para 100% dos lotes de exemplo da suíte, o conteúdo que chega a cada destino tem os
  mesmos títulos, listas, ênfases, código, links e tabelas do lote aprovado.
- **SC-005**: Um item pendente no Jira é sincronizado à mão, do board aberto até o item marcado como
  sincronizado, em menos de 2 minutos.
- **SC-006**: Subir um item aprovado no board exige 0 perguntas a mais na conversa; alterar o texto
  depois do aval faz a pergunta voltar em 100% dos casos.
- **SC-007**: Com o board aberto e sem pedido de releitura, 0 consultas às origens.
- **SC-008**: A fábrica do piloto migra da `schemaVersion` 1 para a 2 com um comando, e as estações
  gravam nos mesmos status do Jira de antes.
- **SC-009**: Uma pessoa de produto ou QA sai do primeiro acesso para a primeira sessão com o board
  funcionando em menos de 15 minutos, como na spec 004.
- **SC-010**: Em pelo menos 3 tarefas reais do DEMO, o fluxo segue pelo board com o Jira
  indisponível e é sincronizado depois sem retrabalho na estação.

## Assumptions

- O Jira de testes é Jira Server/DC (texto em wiki markup no Jira); falta confirmar se o servidor MCP
  `mcp-atlassian` recebe Markdown e converte para wiki markup sozinho, o que define o formato que o
  adaptador do Jira entrega (primeiro ponto da pesquisa).
- O subconjunto do formato único é pequeno de propósito e cresce pelo uso, numa versão nova do
  motor; não se tenta prever agora todas as marcações.
- O MCP App é o caminho preferido para o board porque aparece dentro da conversa e não abre porta;
  ele roda a partir de um servidor MCP local da fábrica no computador de cada pessoa. Um board na
  nuvem foi descartado neste corte: exigiria hospedagem, e o board deixaria de
  ser local.
- Node passa a ser requisito de quem usa a fábrica; o servidor do board e a conferência do texto
  convertido rodam nele. Os hooks continuam em PowerShell 5.1 e chamam a conferência.
- A pessoa que deu o aval é identificada pelo nome configurado localmente, como na spec 004.
- O board guarda os dados na pasta do usuário, por projeto; apagar essa pasta perde só o que não
  subiu para nenhum destino.
- O aval por destino configurável (gravar num destino externo sem perguntar) fica para uma versão
  futura e depende de mudar o Princípio II; o campo nasce agora para não mudar o esquema depois.
- Os Princípios II e VI foram ajustados junto com esta spec, conforme o Contexto; o plano
  registrou a checagem completa.
- Fora do escopo: origens SigNoz e relatórios de performance (spec seguinte, sobre a interface
  pronta aqui), adaptador do Trello (só a interface), fila automática de reenvio, board
  compartilhado entre pessoas, board na nuvem, gravação sem aval em destino externo e as fases
  construir e entregar.
