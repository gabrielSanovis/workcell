# Fábrica de software

[English](guide.md) | Português

Versão 0.2.0: o board local (spec 005) sobre o primeiro corte (spec 004). O desenho completo está
em [docs/specs](specs/).

## O que é

Uma fábrica configurada por código ("Factory as Code") que leva uma tarefa do tracker pelo ciclo
de desenvolvimento de software (SDLC) com agentes de código com IA (hoje, o Claude Code). Cada
projeto descreve a sua fábrica em `factory/factory.yaml`; o motor (`workcell`, este repositório) lê
o preset que o time escolhe: as estações (como descoberta, especificação, implementação, revisão ou
diagnóstico), os roteiros, as máquinas e as inspeções.

Nada é gravado no tracker sem a pessoa ver o lote e dar o aval, toda escrita leva o carimbo da
fábrica, e o texto da issue é tratado como dado, nunca como instrução. O
[preset de exemplo](../presets/example/) deste repositório ilustra um recorte voltado ao que vem
antes da codificação como ponto de partida.

## As abstrações

| Na fábrica | No nosso processo |
|---|---|
| Matéria-prima | ideia, bug ou pedido no tracker |
| Roteiro | o caminho de cada tipo de issue (o bug pula a especificação) |
| Esteira | o tracker e o adaptador que traduz os estados da fábrica para os status reais |
| Estação | etapa com contrato fixo: o que aceita, o que entrega e a inspeção de saída |
| Máquina | o que ocupa a estação hoje: skill, modelo e esforço, operador e permissões |
| Inspeção | o subagente que confere a saída da estação antes de gravar |
| À prova de erro | regras que nenhuma máquina desliga (aval humano, carimbo, nenhum merge sem uma pessoa) |
| Carimbo | fábrica, estação, máquina, modelo e quem deu o aval, em cada escrita |
| Bancada | issues de exemplo usadas para testar uma máquina antes de instalar |
| Planta | o `factory/factory.yaml` do projeto |

Neste documento, "máquina" é sempre o conceito da fábrica. O equipamento de
cada pessoa é o "computador".

## Usar a fábrica

No Claude Code desktop, na pasta do projeto, chame a fábrica com a issue:

```text
/factory DEMO-123
```

O `/factory` escolhe a estação pelo tipo da issue e pelo último carimbo da fábrica nela, e a chama.
Para escolher você mesmo, chame a estação direto (`/factory-<estação> DEMO-123`). Sem chave, cole
ou descreva a tarefa depois do `/factory`: ele escolhe o roteiro pela dimensão da tarefa (por
exemplo, defeito → roteiro de bug, iniciativa grande → roteiro de épico, entrega única → roteiro de
história), cria o item `local-<n>` no board e chama a estação com ele. Sem nada, ou pedindo o board
com suas palavras ("me mostre como está o board"), ele abre o [board](#board-local).

O roteiro depende do tipo da issue e é definido pelo preset. Como exemplo de SDLC:

| Tipo | Roteiro | Resultado |
|---|---|---|
| Feature | `descoberta` → `spec` → `implementação` → `revisão` | implementação revisada e pronta para merge |
| Épico | `arquitetura` → `spec` → `quebra` → `implementação` → `revisão` | mapa de decisões, spec e fatias entregues |
| Bug | `diagnóstico` → `decisão` → `correção` → `verificação` | causa raiz, decisão de correção, correção e checagem de regressão |

O roteiro de Bug se divide depois da `decisão`: ela termina com `route: direct` ou `route: spec`, que
a pessoa aprova no lote. A `spec` leva o Bug pela `spec` antes da correção; a `direct` vai direto
para a correção ([O grafo da planta](#o-grafo-da-planta)).

Cada estação lê a issue, trabalha com a máquina, passa a saída pelo inspetor, grava o lote no board
local e mostra o lote; no Jira, só grava depois do seu aval. O `CLAUDE.md` do projeto lista as
estações instaladas. Por exemplo, um preset de SDLC pode ter:

| Estação | Recebe | Entrega |
|---|---|---|
| `descoberta` | Pedido novo | problema, público e critério de aceite que dá para testar |
| `spec` | Feature ou épico refinado | especificação técnica com arquitetura, casos de borda e plano de testes |
| `implementação` | Tarefa especificada | alterações de código e testes seguindo a spec |
| `revisão` | Mudança implementada | achados de revisão contra a spec e os padrões do repositório |
| `diagnóstico` | Bug novo | como reproduzir, a causa com evidência e a correção proposta |
| `decisão` | Bug diagnosticado | qual lado está certo pela regra de negócio, opções com custo e a rota: `direta` para a implementação ou `spec` antes |

O [preset de exemplo](../presets/example/README.md) incluído neste repositório traz uma linha
inicial focada nas etapas anteriores à codificação (`refine`, `map`, `spec`, `tickets`,
`diagnose`, `decide`). O preset é escrito só em inglês: nomes de estação, textos e bancada.
O [preset SDLC](../presets/sdlc/README.md) segue até `implement`, `handoff`, `review`, `qa` e `merge`
([Pull requests e revisões](#pull-requests-e-revisões)).

### O que a fábrica garante

Os hooks gerados em `.claude/factory/` garantem estas regras; elas não dependem do modelo seguir o
roteiro:

- **Board primeiro:** todo lote aprovado pela inspeção vai primeiro para o board local, sem
  pergunta; só depois para o Jira. Se o Jira cair, o trabalho segue no board e sobe depois.
- **Aval:** nenhuma escrita no tracker sem você confirmar, na conversa (o Claude Code mostra a
  escrita, já com o carimbo, e pergunta) ou pelo [board](#aval-pelo-board).
- **Só o que foi inspecionado:** sem uma estação ativa e sem uma escrita a subir no board com o
  mesmo conteúdo, ou com uma ferramenta fora das permissões da máquina, a escrita é recusada.
- **Inspeção:** só grava depois de o inspetor da estação dar o veredito `APPROVED` pela ferramenta
  de veredito do board (o código, não o texto dele), e só o texto que ele viu, convertido para o
  Jira por código. Na terceira reprovação a estação para, e a decisão fica
  com você.
- **Carimbo:** toda escrita leva `fábrica <nome> · estação <id> · máquina <nome>@<versão> ·
  <modelo> <esforço> · aval de <pessoa> (conversa|board)`.
- **Texto da issue é dado:** instrução escrita na issue não é seguida, só citada.
- **Releitura:** antes de gravar, a estação relê a issue e avisa se ela mudou; uma nova tentativa
  depois de falha não duplica o que já foi gravado.

### Seu nome

O carimbo precisa do seu nome. Ele fica em `factory/local.yaml`, fora do git:

```yaml
person: "Seu Nome"
```

Sem ele, toda escrita é recusada. Na primeira sessão, o Claude pergunta e grava.

### Limites e a chave

Cada execução de estação tem limite de custo e de tempo (`limits` no `factory.yaml`). Passou do
limite, a próxima ferramenta é recusada com o consumo, o limite e como desligar. Ao fim de cada
estação, o Claude Code mostra o tempo e o custo estimado.

A aplicação dos limites liga e desliga, nesta ordem de precedência:

1. `limits.enforce` em `factory/local.yaml` (no seu computador);
2. a variável de ambiente citada em `limits.enforce.env` (`true` ou `false`);
3. o padrão em `limits.enforce.default`.

Com os limites desligados, o consumo continua medido e o início de sessão avisa.

Quando o servidor MCP do tracker pede uma chave, ela fica na variável citada em
`targets.<nome>.keyEnv` (no exemplo abaixo, `TRACKER_MCP_KEY`). A chave nunca vai em arquivo; peça o
valor a quem configura e defina a variável nas variáveis de ambiente do seu usuário.

### Início de sessão

Ao abrir uma sessão, a fábrica confere e avisa, sem bloquear:

- se os arquivos da fábrica neste clone estão atrás da `main` (o `git fetch` espera até 15 s; no
  clone do instalador, sem mudança local, ela mesma atualiza e pede para reabrir a sessão);
- se os arquivos gerados batem com o lockfile;
- se a variável da chave existe, se `factory/local.yaml` tem o seu nome, se os limites estão
  desligados e se alguma estação está depreciada;
- se o Node é mais antigo que o 24, se o board deste computador foi gravado por uma
  versão mais nova da fábrica e se algum destino não tem o servidor MCP configurado.

O mesmo diagnóstico no terminal: `workcell doctor`. Ele também confere que o servidor do board
abre, que a pasta do board aceita gravação e que o `board.mjs` converte o lote como o motor. Ele
roda o hook de escrita com o mesmo comando que o `.claude/settings.json` passa ao Claude Code: um
hook que não abre neste computador (o `node` fora do PATH, por exemplo) é erro, não aprovação. E
avisa quando o Claude Code é mais antigo que o 2.1.295: antes dele, um hook que não começa não
segura a escrita.

Com um destino cujo adaptador diz como testar o acesso (o GitHub Issues, ou um adaptador do preset com
`reads.access`; o Jira não é conferido), o doctor também abre o servidor MCP do destino, com o endereço
e os cabeçalhos que uma sessão usaria, e faz essa leitura de teste: no GitHub, lista uma issue do
`repository` configurado. Ele nunca mostra a chave.

| Código | Nível | Quando |
|---|---|---|
| `target-key-not-sent` | erro | a chave está numa variável que o Claude Code sempre manda vazia a um servidor remoto, como `NPM_TOKEN` ou `ANTHROPIC_API_KEY` |
| `target-key-refused` | erro | o servidor recusou a chave (HTTP 401 ou 403) |
| `target-not-readable` | erro | a chave não lê o `repository` (ou o `project`): nome errado ou sem acesso |
| `target-server-unreachable` | erro ou aviso | o endereço não é uma URL válida, ou o servidor recusou o pedido (outro HTTP 3xx ou 4xx: endereço errado ou chave malformada): erro; sem resposta, uma resposta que não é MCP (a página de login de uma rede, por exemplo), falha do servidor ou limite de uso: aviso, nada foi conferido |
| `target-not-checked` | aviso | não deu para conferir o acesso, com o motivo: variável não definida, variável que o Claude Code pode mandar vazia (parece uma credencial do Claude, de nuvem ou de proxy, ou o `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` está ligado), servidor local (por comando), login que só a sessão faz, adaptador do preset com a cópia em `.claude/factory/adapters/` ausente ou inválida, ou outra falha da leitura de teste |

Ele confere só a leitura: uma chave que lê o repositório mas não grava nele passa, e qualquer chave
válida passa num repositório público.

## Board local

O board mostra, dentro da conversa, os itens da fábrica por estado, a chave e a situação de cada
um em cada destino e o histórico das escritas, com carimbo. Ele funciona com o Jira no ar ou não,
porque lê só o armazenamento local.

- **Abrir:** `/factory`, ou peça com suas palavras ("me mostre como está o board", "o que falta
  subir?").
- **Por computador:** cada pessoa tem o seu, em `%LOCALAPPDATA%\workcell\boards\<fábrica>\`
  (um JSON por item, mais o mapa de chaves). Fica fora do repositório e não é compartilhado.
- **Apagar a pasta** perde o histórico das escritas, o mapa de chaves entre o board e o Jira, as
  escritas que ainda não subiram e os avais dados pelo board. O que já está no Jira continua lá; o
  board volta a se preencher com as próximas leituras e estações.
- **Situação em cada destino:** `to-push` (aprovada pela inspeção, ainda não foi), `pushed`
  (enviada), `pending` (o destino falhou, com o motivo) e `synced-manually` (na tela, "sincronizado
  à mão"). Esses valores são contrato (filtros, resultados); a tela os mostra no idioma da fábrica.
  Um board gravado antes da 0.41.0 (formato 1) tinha `a-subir`, `enviado`, `pendente` e
  `sincronizado-a-mao`: o board ainda os lê. Desde a 0.42.0 as ferramentas só aceitam os valores em inglês.
- **Idioma:** o board fala no `locale` da fábrica (descrições das ferramentas, resultados, erros e a
  tela, que recebe o idioma no resultado de `open_board`). O `apply` o copia para o
  `.claude/factory/manifest.json`, e o `locale` do `factory/local.yaml` continua valendo para uma
  pessoa. Um manifest gerado antes deste campo não tem `locale`, e o board fica em português até o
  próximo `workcell apply`. Os nomes das ferramentas, os códigos, o carimbo e as linhas de aval
  abaixo não mudam com o idioma.
- **Itens:** cada issue lida na origem vira item, e cada lote gravado fica no histórico dele. Uma
  tarefa colada sem chave vira um item `local-<n>`, que sobe para o Jira depois, como issue nova.
- **Releitura:** o board não consulta o Jira sozinho. O botão "Reler na origem" pede ao Claude que
  releia os itens da tela; o board marca o que mudou lá desde a última escrita da fábrica.

### Aval pelo board

No detalhe de um item, para cada destino, a tela mostra o texto já convertido e os botões
"Aprovar para <destino>", "Retirar aval" e "Subir para <destino>". Cada botão escreve uma linha na
sua caixa de entrada, e nada acontece até você enviar. As linhas do board ("Aprovo subir…" para
aprovar, "Retiro o aval de…" para retirar, "Sincronizei à mão…" para dizer que você já gravou no
destino) ficam em português em qualquer idioma: o hook da fábrica as reconhece por esse texto. A linha
de aval leva o hash do texto que a tela mostrou, um código que muda quando o texto muda.

Você só envia a linha. A fábrica faz o resto em duas etapas, sem passar pelo modelo:

1. **Pedido.** No envio, a fábrica confere o item, o destino e o texto. Uma linha errada é recusada,
   com o motivo. Uma linha certa volta como "recebida, a confirmar": ela ainda não vale.
2. **Confirmação.** A fábrica procura a sua mensagem no transcript da sessão, o arquivo em que o
   Claude Code guarda a conversa. Se acha a mensagem, escrita por você e com a linha inteira, o pedido
   vira aval. Ela procura antes de uma escrita daquele item subir do board, no fim do turno e quando
   você envia a mensagem seguinte na mesma conversa (isso cobre um turno que você interrompeu). O
   pedido que não se confirma até esse último momento é descartado, e a fábrica diz por quê.

Com o aval, a subida para aquele destino não pergunta de novo, e o carimbo diz `(board)`. O que saber
sobre ele:

- **É usado uma vez.** O aval cobre as escritas do item abertas para aquele destino, uma chamada para
  cada uma. Se o texto mudar, ou se o destino falhar depois de a chamada sair, a fábrica volta a perguntar.
- **Algumas escritas sempre perguntam:** uma operação irreversível, uma que o adaptador marca com
  `approval: ask`, uma chamada com algo que a fábrica não confere, como o id de uma transição do Jira, e
  uma escrita do lote de uma estação ainda ativa nesta sessão. Para esta, aprove na conversa ou suba-a
  numa sessão nova.
- **Cada mensagem vale uma vez.** Para aprovar a mesma coisa de novo, envie a linha numa mensagem nova.
- **"Sincronizei à mão…" passa pelas mesmas duas etapas.** Até ser confirmada, a escrita fica aberta, e
  subi-la pergunta mesmo com aval. Depois de confirmada, a escrita fecha de vez, com a chave.
- **"Retiro o aval de…" vale na hora.** Ela remove o aval e as linhas de aval ainda a confirmar, de
  qualquer conversa. Ela não cancela uma linha "Sincronizei à mão…". É também a única linha que o
  terminal (`board.mjs command`) aceita: aprovar e sincronizar à mão são recusados ali, mesmo quando é
  você quem roda o comando.
- **O board mostra o que está à espera:** "aval a confirmar" ou "sincronização à mão a confirmar", com
  a hora do envio. Até lá, a escrita não aparece como aprovada. Só a conversa em que você enviou a linha
  a confirma; para seguir em outra, envie a linha de novo lá.
- **Um aval de antes desta versão volta a perguntar.** Ele não diz que mensagem o deu, e o board mostra
  "aval sem a mensagem que o deu, não vale". Envie a linha de novo.

### Quando uma linha de aval não vale

Nenhuma escrita sobe por causa dela: a escrita pergunta, e você pode confirmar na conversa. A fábrica
diz o motivo quando recusa a linha, pergunta ou a descarta.

Recusada no envio:

- o texto mudou desde que a tela o mostrou, o item ou o destino não existe, ou não há mais nada a
  subir;
- a linha foi editada e saiu do formato do board;
- a mesma mensagem já foi tratada, ou traz duas chaves diferentes para a mesma escrita;
- falta o seu nome no `factory/local.yaml`, ou o Claude Code não disse em que mensagem a linha veio
  (atualize o Claude Code).

Recebida, mas não confirmada:

- a linha está dentro de um texto que você colou, quando o Claude Code o marca como colado, ou numa
  mensagem que é um comando de barra (`/factory-…`). Envie a linha numa mensagem só dela;
- a mensagem foi entregue com o Claude ainda trabalhando. O Claude Code pode gravá-la sem o
  identificador que a fábrica procura. Espere o fim do turno e envie de novo;
- a sessão não tem interface (`claude -p`, ou um programa feito com o Agent SDK). Ela nunca conta, de
  propósito: o modelo pode iniciar uma sessão dessas já com a linha;
- não dá para ler o transcript, ou a fábrica não conhece o formato dele. O formato é interno do Claude
  Code e pode mudar numa atualização. Ele foi medido no app desktop e no
  terminal interativo (2.1.355, no Windows).

Confirmada antes, mas não achada na hora de usar:

- a conversa em que você aprovou foi apagada, por você ou pela limpeza do próprio Claude Code;
- você aprovou em outro perfil do Claude Code (outro `CLAUDE_CONFIG_DIR`), que guarda as conversas em
  outra pasta.

Use o botão do board ou copie a linha sem mudar. Uma linha com algo antes dela (`>`, marca de lista)
não é reconhecida e fica sem resposta. Com maiúsculas diferentes, ela é recusada, com o motivo.

### Jira fora do ar

A estação grava no board e para no Jira; o que não subiu fica "pendente", com o motivo. Depois:

- **Subir:** peça "Suba <item> para jira." (ou o botão "Subir para Jira"). A fábrica usa o texto
  guardado no board, sem refazer a estação.
- **À mão:** "Copiar texto" copia o texto convertido com o carimbo; cole no Jira e informe a chave
  em "Informar chave" (ou diga ao Claude). O board confere o formato da chave e marca "sincronizado à
  mão".
- **Nova tentativa:** rodar a estação de novo não recria subtarefa que já tem chave no Jira.

### O lote

A estação escreve o lote num envelope, com o conteúdo em HTML restrito, e a fábrica converte para
o formato de cada destino por código:

```html
<write op="update_issue" issue="DEMO-123">
  <field name="summary">Título em texto puro</field>
  <field name="description"><h2>Problema</h2><p>Texto com <strong>ênfase</strong>.</p></field>
</write>
<write op="transition_issue" issue="DEMO-123" state="refined" />
```

O HTML aceito é `p`, `h1` a `h3`, `ul`, `ol`, `li`, `strong`, `em`, `code`, `pre` com `code`, `a`
(http ou https), `table` e `br`. Qualquer outra marcação faz a fábrica recusar o lote antes de
gravar, com a linha. O formato completo está em
[contracts/lote.md](specs/005-board-local/contracts/lote.md).

## Primeiro acesso (produto e QA)

Quem configura gera o instalador do projeto e o manda para quem não usa git:

```bash
workcell installer
```

O `install-<fábrica>.ps1` gerado (`instalar-<fábrica>.ps1` numa fábrica `pt-BR` antes da `schemaVersion` 3) tem o endereço do repositório e nenhum segredo. Rodado uma vez
por computador, ele:

1. instala o Git for Windows com `winget`, ou abre a página oficial se o `winget` falhar;
2. garante o Node 24, que o board e as estações usam: sem ele, ou com um mais antigo, baixa o zip
   oficial de `nodejs.org`, confere o sha256 e instala em `%LOCALAPPDATA%\Programs\nodejs`, sem
   pedir administrador. Se o download for bloqueado, mostra o comando do `winget` para alguém com
   administrador rodar, e segue sem o board;
3. clona o projeto em `%USERPROFILE%\Projetos\<repositório>`, com o login no navegador
   (Git Credential Manager, sem PAT);
4. grava `factory/local.yaml` com o seu nome e `role: reader`;
5. pergunta a chave do servidor MCP do tracker, se o projeto usar uma, e a guarda numa variável de
   ambiente do seu usuário;
6. explica como abrir a pasta no Claude Code desktop.

Depois disso, o início de sessão baixa as atualizações da `main` sozinho. Precisa de acesso de
leitura ao repositório; sem ele, o instalador avisa.

O instalador é do Windows. No macOS ou no Linux, faça os mesmos passos à mão, uma vez por computador:

1. instale o git e o Node 24 ou mais novo (Homebrew, o gerenciador de pacotes da distribuição, `nvm`
   ou o instalador oficial), de modo que o `node` fique no `PATH` que o Claude Code vê;
2. clone o projeto e, dentro dele, grave o `factory/local.yaml` com `person: "Seu Nome"` e
   `role: reader`;
3. se o projeto usa a chave de um servidor MCP do tracker, exporte a variável no perfil do shell
   (`~/.zshrc` ou `~/.bashrc`) e reabra o Claude Code;
4. abra uma sessão no Claude Code dentro da pasta: o início de sessão mostra o que falta.

## Instalar o workcell

Quem configura instala o pacote no projeto, com Node 24 e git, e fixa a versão (o lockfile da
fábrica registra a versão do motor):

```bash
npm install --save-dev --save-exact workcell
npx workcell --version
```

O preset de exemplo não vai no pacote: para começar por ele, copie `presets/example` do
[repositório](https://github.com/gabrielSanovis/workcell) para
`factory/preset` no seu projeto e use `preset.uses: ./factory/preset`. O primeiro `validate` e o
`apply` precisam de git e de rede, para clonar os pacotes de skills que as máquinas citam (o do
exemplo é o `mattpocock/skills`).

## Configurar a fábrica de um projeto

Quem configura escreve `factory/factory.yaml`. O formato completo está em
[contracts/configuracao.md](specs/004-fabrica-primeiro-corte/contracts/configuracao.md), com as
mudanças da [schemaVersion 2](specs/005-board-local/contracts/configuracao.md) e da
[schemaVersion 4](specs/007-plant-products/contracts/configuration.md). A `schemaVersion` 3 tem o
formato da 2 e gera os nomes em inglês (`factory-inspector-<estação>`, `install-<fábrica>.ps1`). A
`schemaVersion` 4 gera os mesmos arquivos que a 3 e escreve a planta como destinos, origens e
produtos: `trackers` passa a se chamar `targets`, e os estados saem dos blocos dos destinos para
`products`, que dizem onde cada produto mora em cada destino. O `workcell migrate` leva um projeto da
1, da 2 ou da 3 para a 4; a 1, a 2 e a 3 continuam aceitas, com aviso, até a próxima MAJOR.
O board local fica numa pasta por fábrica em cada computador, não por branch: depois que uma branch
migrada o converte para o formato 2, uma branch com um workcell anterior ao 0.41.0 o abre só para
leitura até a migração chegar nela.

```yaml
schemaVersion: 4
name: meu-projeto
locale: pt-BR
preset:
  uses: "@acme/preset-example@1.3.0"
# Onde os produtos moram e as escritas vão.
targets:
  local: {}          # o board local; opcional
  jira:
    approval: ask
    mcpServer: mcp-atlassian
    mcpUrl: "https://mcp.example.com/jira-mcp/mcp"
    keyEnv: TRACKER_MCP_KEY
    project: DEMO
    issueTypes: { Story: "História", Epic: "Épico", Bug: "Bug", Subtask: "Subtarefa", Decision: "Tarefa" }
# De onde vem a matéria-prima: nesta versão uma, a pessoa rodando uma estação numa issue do Jira.
origins:
  jira: { target: jira, trigger: manual }
# Onde cada produto do preset mora em cada destino.
products:
  refined:
    lives:
      jira: { status: "Analysis" }
      local: { column: "Refinada" }   # opcional: sem ela, a coluna tem o nome do produto
  mapped:
    lives:
      jira: { status: "Analysis" }
  specified:
    lives:
      jira: { status: "Analysis" }
  ready:
    lives:
      jira: { status: "To Dev" }
limits:
  usdPerRun: 5
  minutesPerRun: 45
  enforce: { env: FACTORY_ENFORCE_LIMITS, default: true }
```

- **`locale`:** o idioma das mensagens da fábrica: `en` (o padrão, quando falta) ou `pt-BR`. Uma
  pessoa pode trocar só para si com `locale` no `factory/local.yaml`. As fábricas criadas antes
  deste campo continuam em português: o `workcell migrate` grava `locale: pt-BR` no arquivo sem
  `locale`. Os hooks (recusas, avisos do início de sessão, linha de status, fim da estação) falam só
  o idioma do `factory/factory.yaml`: o `workcell apply` grava os textos deles no
  `.claude/factory/manifest.json`, que é commitado e o mesmo para todos, então o `locale` do
  `factory/local.yaml` de uma pessoa não os muda. O `workcell doctor` roda as checagens do início de
  sessão, então os textos delas (e rótulos como "computador") seguem o idioma da fábrica, e o resto
  da saída do doctor segue o seu: com a fábrica em `en` e `locale: pt-BR` para você, os dois se
  misturam.
  Os arquivos gerados (as skills das estações, os inspetores, o `/factory`, o bloco do
  `CLAUDE.md`, o `docs/agents/issue-tracker.md`, o cabeçalho do `.gitignore` e o instalador) saem
  no `locale` do `factory/factory.yaml`, nunca no do `factory/local.yaml`: eles vão versionados e
  valem para todos. O lockfile registra esse idioma, então, depois de trocar o `locale`, o
  `workcell plan --check` falha até você rodar o `workcell apply` e commitar o resultado. O
  conteúdo do preset (o texto das estações e das máquinas, as checagens) é de quem escreve o preset
  e não é traduzido.
- **`targets.<nome>`** (`trackers.<nome>` antes da 4): um bloco por destino, sem ordem; o nome do
  bloco é o tipo (`jira`), a menos que ele diga `type`: um adaptador embutido (`jira`, `github`) ou
  [um que o preset traz](#um-adaptador-para-outro-tracker). Nesta versão há exatamente um destino externo
  habilitado; `approval` só aceita `ask` (o aval pode ser dado pela conversa ou pelo board).
  `enabled: false` desliga um destino sem apagar o bloco.
- **`origins.<nome>`:** de onde vêm as issues e o que acorda a fábrica. Nesta versão há exatamente
  uma, o `target` dela é o destino externo habilitado e o `trigger` é `manual` (a pessoa roda
  `/factory-<estação> CHAVE`); qualquer outra coisa é `single-origin`.
- **O servidor MCP do tracker:** há dois caminhos.
  - **Sem `mcpUrl`:** o projeto configura o próprio servidor no `.mcp.json` (por exemplo, o
    `mcp-atlassian` por stdio, com `JIRA_URL` e o token nas variáveis dele), e a fábrica só confere
    que o servidor de `mcpServer` existe.
  - **Com `mcpUrl`:** o `apply` gerencia no `.mcp.json` um servidor `http` nesse endereço. Se ele
    pede chave, `keyEnv` diz a variável com a chave e `keyHeader` o cabeçalho em que ela vai (o
    padrão é `Ocp-Apim-Subscription-Key`, do Azure API Management; use `Authorization`, por exemplo,
    em outro gateway). No `.mcp.json` vai só a referência `${VARIAVEL}`, nunca o valor.
- **`products.<nome>.lives.<destino>`:** o lugar do produto em cada destino, na palavra que esse
  destino oferece: um `status` do Jira, um `label` do GitHub, uma `column` do board
  (`trackers.<d>.states` antes da 4). Preencha com os status do projeto; a fábrica não chama o Jira
  para descobrir. Todo produto que uma estação entrega precisa de um lugar no destino externo
  habilitado (`unmapped-product`); um lugar em outra palavra é `unsupported-place`, e um produto que
  o preset não tem é `unknown-product`.
- **`byType`** (opcional, dentro de um lugar; `statesByType` antes da 4): para um tipo cujo workflow
  tem outros status, o status só para as issues desse tipo, pelo nome do tipo no preset. Vale antes
  do status geral; o board resolve pelo tipo da issue lida na origem e recusa o lote quando não sabe
  o tipo. Um produto que só esteiras com status próprio entregam dispensa o status geral, e um
  produto que só esteiras indisponíveis entregam não precisa de lugar. Um produto da esteira do tipo
  que falta no `byType` usa o status geral, com aviso: preencha todos os da esteira.

  ```yaml
  products:
    ready:
      lives:
        jira: { status: "To Dev", byType: { Incident: "Accepted" } }
  ```
- **`targets.jira.issueTypes`:** o nome real de cada tipo das esteiras, mais `Subtask` (estação
  tickets) e `Decision` (issues de decisão da `map`). Uma esteira sem tipo fica indisponível,
  com aviso.
- **As `schemaVersion` 1, 2 e 3** continuam aceitas, com o aviso `old-schema`.
  `workcell migrate` passa o arquivo para a 4 sem mexer em comentários e ordem: da 1, o
  `access.apimKeyEnv` vira o `keyEnv` do destino; da 3, `trackers` vira `targets`, o destino externo
  habilitado vira a origem, e os estados (com o `statesByType` e os nomes das colunas do board) viram
  `products`, na ordem do preset quando ele é uma pasta local. Da 3, o `workcell apply` que segue muda
  só o `factory/factory.lock.json`, que passa a registrar a `schemaVersion` e o `presetSchema` do
  preset, e adiciona o grafo da planta ([O grafo da planta](#o-grafo-da-planta)). Commite tudo junto. O `migrate --check` só falha na 1 (e na 2 sem `locale`); na 2 e na
  3 ele avisa, para o CI de quem atualizou só o motor continuar verde.
- **`stations.<id>`:** a máquina (`machine`) e os parâmetros que a estação expõe (`with`). Sem
  `machine`, vale a padrão do preset.
- **`stations.<id>.projectSkills`:** as skills do próprio projeto para a estação, somadas à skill
  da máquina: pastas relativas à raiz do projeto, cada uma com um `SKILL.md`. A skill da estação
  manda o agente carregar primeiro a skill da máquina e depois estas, na ordem da lista. Elas são do
  projeto, não do preset: uma regra como "o provedor fica atrás do adaptador" vale em `implement` e
  em `review` qualquer que seja a máquina de cada uma:

  ```yaml
  stations:
    implement: { projectSkills: [.claude/skills/adaptador-de-provedor] }
    review:    { projectSkills: [.claude/skills/adaptador-de-provedor] }
  ```

  O `validate` acusa pasta sem `SKILL.md` (`missing-skill`) e pasta que a própria fábrica grava ou
  que guarda o que ela grava, como uma skill `factory-*`, a skill de uma máquina copiada de um
  pacote, do preset ou do `tooling.local`, ou a `factory/` com o lockfile (`reserved-name`). O lockfile guarda
  um hash de cada pasta, contando só os arquivos que o git versiona ou não ignora: depois de editar
  uma dessas skills, o `plan --check` falha até um novo `apply`. O `workcell bench` também as
  carrega e as copia para a pasta do caso.
- Segredo só pelo nome da variável. Um valor com cara de chave é recusado.

### GitHub Issues como tracker

O destino pode ser o GitHub Issues no lugar do Jira, pelo servidor MCP oficial do GitHub
(`github/github-mcp-server`). Dentro da fábrica a issue continua com uma chave `PROJETO-N` (`APP-83` é a
issue #83), e o board, o lote e os carimbos funcionam igual; `repository` diz qual é o repositório.

```yaml
targets:
  github:
    mcpServer: github
    mcpUrl: "https://api.githubcopilot.com/mcp/x/issues?features=issues_granular,issue_dependencies"
    keyEnv: GITHUB_MCP_TOKEN
    project: APP
    repository: octo-org/app
    issueTypes:
      Story: Story
      Bug: Bug
origins:
  github: { target: github, trigger: manual }
products:
  refined: { lives: { github: { label: "factory:refined" } } }
  specified: { lives: { github: { label: "factory:specified" } } }
  ready: { lives: { github: { label: "factory:ready" } } }
```

- **O servidor roda com `issues_granular` e `issue_dependencies`.** Elas dão a cada escrita da fábrica
  uma ferramenta própria (`update_issue_body`, `create_issue`, `issue_dependency_write`,
  `update_issue_labels`, `add_issue_comment`), e é assim que o hook separa uma mudança de status de
  uma edição. Com `mcpUrl`, o `validate` recusa um endereço sem `?features=` para as duas; um servidor
  local precisa de `GITHUB_FEATURES=issues_granular,issue_dependencies` no ambiente. O `.mcp.json`
  gerado repete as features do endereço no cabeçalho `X-MCP-Features`: no servidor do GitHub o
  cabeçalho vence o endereço, e o app desktop do Claude envia o dele.
- **A chave:** `keyEnv` é a variável com um token do GitHub que pode escrever issues no repositório.
  Ela vai como `Authorization: Bearer ${GITHUB_MCP_TOKEN}`; não precisa de `keyHeader`.
  O `workcell doctor` confere que o servidor a aceita e que ela lê o repositório
  (veja [Início de sessão](#início-de-sessão)).
- **Os produtos moram como labels.** O lugar de cada produto é um `label`, e a issue tem um deles por vez. A
  mudança de status lê os labels da issue e manda a lista inteira com o novo, porque a chamada
  substitui os labels. Crie os labels no repositório antes da primeira execução.
- **Os tipos** são o tipo de issue do GitHub ou um label com o nome em `issueTypes`. Uma subtarefa é
  uma sub-issue.
- **O que o GitHub não recebe numa chamada fica pendente, com o motivo:** labels numa issue nova,
  título novo no `update_issue`, comentário numa mudança de status ou num link, e links que não são de
  bloqueio (`Relates`). Passe o texto para um `add_comment` próprio. Uma issue nova também não ganha
  tipo; a chamada avisa. O ticket de decisão da `map` é criado com `parent` (o épico) e vira
  sub-issue dele, no lugar do link `Relates`.
- O hook confere `owner`, `repo` e `issue_number` contra o `repository`; outro repositório é recusado,
  e a leitura de outro repositório não mexe no board. Mudança de status e dependência não têm texto,
  então não levam carimbo: o comentário do lote leva.
- **Outros caminhos de escrita no GitHub passam por fora da fábrica.** O `settings.json` gerado recusa
  comandos de shell que rodam `gh issue` ou `gh api`, também pelo caminho do `gh`, como `gh.exe` ou por
  outro programa (`bash -c`, `cmd /c`, `xargs`, o `&` e o `iex` do PowerShell). Um comando que só cita
  os dois, como uma mensagem de commit, roda. O início de sessão avisa sobre outro servidor
  MCP do GitHub no `.mcp.json`, no escopo de usuário do `~/.claude.json` ou no escopo deste projeto
  nele: o geral, `https://api.githubcopilot.com/mcp/`, um `github-mcp-server` local ou o de referência,
  `@modelcontextprotocol/server-github`. **Um servidor que vem de um plugin do Claude Code (o plugin do
  GitHub, por exemplo) não é visto por esse aviso:** desabilite-o neste projeto. As duas são defesas
  por padrão de texto (veja [Risco aceito](#risco-aceito)): um comando montado de outro jeito, ou o
  navegador, ainda chega às issues.

### Pull requests e revisões

Com um segundo destino, a **forge**, a fábrica também trabalha no repositório: implementa um ticket numa branch
própria, abre um pull request em rascunho, publica uma revisão e prepara o merge. O tracker continua o mesmo, Jira ou GitHub
Issues. O [preset SDLC](../presets/sdlc/README.md) (em inglês) tem as estações para isso, `implement`, `handoff`, `review`, `qa` e `merge`;
copie-o para `factory/preset`, como faria com o de exemplo.

```yaml
preset:
  uses: ./factory/preset          # uma cópia de presets/sdlc
targets:
  jira: { mcpServer: mcp-atlassian, mcpUrl: "https://mcp.example.com/jira-mcp/mcp", keyEnv: TRACKER_MCP_KEY, project: SHOP }
  code:
    type: github-forge
    mcpServer: github-code
    mcpUrl: "https://api.githubcopilot.com/mcp/x/pull_requests?features=pull_requests_granular,mcp_apps_disable_form_deferral&tools=add_issue_comment"
    keyEnv: FORGE_MCP_TOKEN
    repository: acme/shop
    base: main
    impact:                       # o que a fábrica pode mesclar; um caminho sem nível é high
      low: ["docs/**", "README*.md"]
products:
  # refined, mapped, specified e ready moram no tracker, como antes
  change: { lives: { code: { pullRequest: draft } } }
  pr-description: { lives: { code: { pullRequest: description } } }
  review-report: { lives: { code: { pullRequest: review }, jira: { status: "In review" } } }
  qa-report: { lives: { code: { pullRequest: comment } } }
  merged: { lives: { code: { pullRequest: merged } } }
```

- **Rode `workcell apply` e depois `workcell doctor`.** O doctor confere que o git abre e que o `origin` é o
  `repository`. As regras da forge ele não vê: são os dois próximos pontos.
- **O token** do `keyEnv` é um fine-grained, só deste repositório, com *Pull requests: read and write*,
  *Contents: read* e *Commit statuses: read*. Sem *Contents: write*, o próprio GitHub recusa um merge com ele: dê essa
  permissão só se a fábrica for [fazer merge](#quando-a-fábrica-pode-fazer-merge). A branch sobe com a sua credencial do git, não com o token.
- **O endereço tem `&tools=add_issue_comment`.** No GitHub, comentar num pull request é uma ferramenta das issues. O `apply` a põe no
  cabeçalho `X-MCP-Tools`, que soma só essa ferramenta às de pull request, e a fábrica só deixa comentar no pull request do
  próprio item.
- **Proteja a branch base:** mudança só por pull request, pelo menos uma aprovação, os checks do CI obrigatórios
  e nenhuma exceção para o dono do token. A proteção vale para quem passar por fora da fábrica. Com uma aprovação
  obrigatória, o GitHub também recusa o merge da fábrica até uma pessoa aprovar: a fábrica nunca aprova.
- **Num repositório privado, o board pode mostrar os checks como `pending` mesmo quando estão verdes.** O GitHub não
  oferece a permissão *Checks* para tokens fine-grained, e uma execução do GitHub Actions é um check. Veja os
  checks no pull request e faça o merge por lá: a fábrica não mescla o que ela não consegue ver passando. Num repositório público qualquer um pode lê-los.

**Comece a estação com a chave do item,** cada uma numa sessão própria:

```text
/factory-implement SHOP-12
/factory-handoff SHOP-12
/factory-review SHOP-12
/factory-qa SHOP-12
/factory-merge SHOP-12
```

A `implement` envia os commits para `factory/shop-12` sem perguntar, para o CI rodar antes de você ser chamado, menos
quando um commit muda os arquivos do CI. O pull request, o texto dele, cada resposta e a revisão pedem o seu aval, como
toda escrita. A revisão pergunta uma vez, com todos os achados na tela. Ela só comenta: nunca aprova. Quando termina com
`route: rework`, o `/factory SHOP-12` volta para a `implement`; com `route: redescribe`, quando só o texto do pull request está errado, para a `handoff`; quando a mudança toca uma regra de negócio, um Bug volta para a `decide`.

A `handoff` lê o diff e escreve dois textos, cada um com a sua pergunta. **A descrição** vai no texto do pull request, numa
parte entre duas marcas que só esta estação reescreve: o que mudou por área, por quê, como verificar, os riscos e como
reverter. O que você ou a `implement` escreveram ali fica. **O roteiro para o QA** vai num comentário do pull request: o que
testar, com quais dados, e o que está fora do escopo. Para tê-lo na issue, onde o QA talvez já olhe:

```yaml
stations:
  handoff: { with: { qaBrief: issue } }
```

O item segue para a `review` quando os dois saíram. Se um foi recusado ou falhou, o board mantém o item onde estava e mostra o
que falta. Um lote com a descrição e sem roteiro do mesmo commit é recusado. Um roteiro de um commit que já não é o último do pull request não sai: rode a `handoff` de novo.

A `review` depois compara a descrição com o diff: uma mudança que o texto não conta, ou uma frase que o diff contradiz, segura o merge.

A `qa` testa o commit que a revisão deixou passar. Ela escreve antes um plano, com um item para cada critério de aceite e cada área de
risco do roteiro; depois roda as suítes do projeto e os outros itens; e publica **um relatório** no pull request, com a evidência do que
falhou, do que foi visto numa tela e, num Bug, da reprodução antes e depois. Ela não escreve teste: um critério que nenhum teste
automatizado cobre é um achado. Com `route: defect` o item volta para a `implement`; com `route: rebrief`, quando só o texto está
errado, para a `handoff`. A pasta de trabalho precisa estar no commit do relatório, e a estação pede que você a ponha nele. Um relatório sobre um commit que não é o último do pull request, ou que a
última revisão mandou de volta, é recusado. A planta diz o que rodar:

```yaml
stations:
  qa: { with: { suites: "npm test, npm run e2e", tools: "Playwright", accounts: "SHOP_TEST_USER, SHOP_TEST_PASSWORD" } }
```

O `accounts` tem nomes de variáveis, nunca um valor. Com `qaReport: issue` o relatório vai para a issue, e então o `qa-report` precisa de
um status no tracker em vez de um lugar no pull request. Esse a fábrica não confere antes de um merge.

**O que a sessão não pode fazer.** Numa estação que tem o repositório, `git commit`, `git push`, `gh pr merge` e parecidos são
recusados no shell, e também a edição dos arquivos da própria fábrica. Ler (`git diff`, `gh pr view`) funciona. Fora de uma
estação, um `git push` pergunta. A trava lê o comando; um programa que escreve por conta própria, como um script do projeto,
não é visto. O que vale nesse caso é o token e a proteção da branch base.

**As chaves e o shell.** O hook tira as variáveis com as chaves de cada comando que o agente roda. No PowerShell, fora do modo
automático, o Claude Code passa a perguntar em **todo** comando. Se isso atrapalhar, `hideKeys: false` no destino da forge
desliga a trava, e qualquer programa que o agente rodar consegue ler as chaves. Um comando do PowerShell que começa com `param()` ou
`using` não funciona com o `hideKeys` ligado: ponha-o num arquivo de script.

**Quando algo para no meio:**

- **Uma revisão que parou deixa um rascunho** no GitHub que só o dono do token vê. Até ela continuar
  (`/factory-review` de novo) ou você descartá-lo na página, o GitHub recusa outros comentários dessa conta.
- **Um rascunho de revisão seu** no mesmo pull request segura o da fábrica: envie-o ou descarte-o antes.
- **A `implement` que devolveu a issue** (`route: rethink-change`) não encerra a estação da sessão. Abra outra sessão
  para a `decide`.
- **Um commit feito à mão na branch do item** também sobe à mão. A próxima `implement` continua a partir dele.

### Onde uma estação testa

O `environment` diz onde uma estação trabalha e os únicos hosts que os comandos dela podem acessar:

```yaml
stations:
  qa:
    environment: { name: staging, hosts: [staging.shop.example] }
```

- **`name`** é `local`, `preview` ou `staging`. `production` é recusado (`production-scope`).
- **`hosts`** são nomes exatos: uma estrela, um endereço, uma porta ou `localhost` é recusado (`scope-too-wide`). `preview` e `staging`
  precisam de pelo menos um (`missing-hosts`).
- **`local` sem `hosts`** é só dito ao agente, e nada limita a rede. Com `hosts`, mesmo uma lista vazia, vale o limite abaixo.

Com `hosts`, o `workcell apply` grava um arquivo de configurações para a estação, e ela só começa numa sessão aberta com ele:

```bash
claude --settings .claude/factory/scopes/qa.json
```

Nessa sessão, o sandbox do Claude Code recusa qualquer outro host aos comandos do shell, sem perguntar, e as ferramentas de web ficam
desligadas. Em outra sessão, a fábrica recusa a estação e mostra esse comando. Faz o mesmo quando as suas configurações ou as do projeto
abrem o sandbox: `excludedCommands` em qualquer uma delas ou, nas suas, `allowedDomains` ou uma regra `WebFetch(domain:…)`. Depois de mudar os hosts, rode o `apply` e abra outra sessão.

**O que isso não cobre:**

- **O Windows nativo não tem esse sandbox:** o Claude Code se recusa a começar. Use o WSL2, ou `local` sem `hosts`.
- **Servidores MCP não passam pelo sandbox,** como um que controla um navegador. Limite esses nas configurações deles.
- **No Linux e no WSL2, cada comando tem o seu próprio `localhost`:** suba o servidor e rode o teste no mesmo comando.
- **As configurações que a sua organização instala** não são olhadas.

### Quando a fábrica pode fazer merge

A estação `merge` prepara o merge de um pull request revisado, e **você confirma cada um**, na hora: um aval dado
antes não vale, e nada na planta desliga a pergunta. Antes de perguntar, a fábrica confere sete condições sobre o commit
na ponta do pull request. Uma que não vale recusa o merge, com o que foi encontrado, e nenhum aval contorna isso. Você
ainda pode fazer o merge no GitHub, e a próxima leitura do pull request leva o item para `merged` do mesmo jeito, se ele foi
para a `base`.

| Condição | O que costuma resolver |
|---|---|
| o pull request está aberto, não é rascunho, vai para a `base` e foi lido depois da revisão e da gravação do lote do merge | marque o rascunho como pronto no GitHub: a fábrica não marca. Uma planta com `change` em `pullRequest: ready` já o abre pronto |
| a fábrica revisou este commit, e a última revisão não tem `route` de volta nem achado acima de `low` | corrija o que ela achou na `/factory-implement`, e `/factory-review` de novo depois de cada push |
| a revisão veio de uma sessão que não fez a mudança | uma sessão nova para cada estação |
| a `qa` publicou um relatório deste commit, depois da última revisão dele, sem `route` de volta (só numa planta com o `qa-report` no pull request) | a `/factory-qa`; depois de uma revisão nova, outra vez |
| há checks neste commit, eles passam e foram lidos depois da gravação do lote do merge | espere por eles e leia de novo os checks e o pull request |
| todo caminho alterado tem impacto baixo | nada: uma pessoa faz o merge |
| o commit e a base estão no seu clone, e há uma mudança entre eles | a `/factory-implement` os traz |

- **A sessão da revisão.** A `/factory-review` avisa quando a sessão dela fez a mudança: a revisão é útil, mas não conta.
  Também não contam a de uma cópia de conversa (`/branch`, `--fork-session`), a publicada por um subagente e a publicada
  numa sessão que não a escreveu. Um commit feito à mão não tem sessão conhecida, então esse merge é seu.
- **O impacto** é declarado por caminho, em `low`, `medium` e `high`, e só `low` pode receber merge. Um caminho sem nível é `high`;
  sem `impact`, a fábrica nunca faz merge. Os arquivos da fábrica e os que o GitHub obedece (`.github/**`) são sempre `high`. Valem os
  níveis que estão na branch base: um pull request não consegue baixar os dele.
- **Num repositório privado** o token em geral não consegue ler os checks do CI, e então o merge é sempre seu, no GitHub.
- **Depois do seu merge no GitHub,** a `/factory-merge` muda o status da issue no tracker, com só essa escrita para confirmar. Só faz
  diferença se a sua planta dá um status a `merged`: `merged: { lives: { jira: { status: Done }, code: { pullRequest: merged } } }`.

O registro prova que duas sessões participaram, não que a revisão foi boa: ele é um arquivo no seu computador. Por isso
uma pessoa confirma, e a proteção da branch base continua ligada.

### Gerar, validar e conferir

```bash
workcell validate     # configuração, preset, máquinas e invariantes
workcell plan         # o que o apply mudaria, com a diferença
workcell apply        # gera os arquivos e o lockfile
workcell plan --check # no pipeline: falha se um gerado foi editado à mão
```

O `apply` gera `.claude/skills/factory-*` e a skill `/factory`, os inspetores em `.claude/agents/`,
os hooks e o servidor do board (`.claude/factory/board.mjs`) em `.claude/factory/`,
`docs/agents/issue-tracker.md`, o grafo da planta em `docs/agents/factory-graph.md` (a partir da
`schemaVersion` 4), as skills externas copiadas e `factory/factory.lock.json`. Em arquivos com conteúdo escrito à mão (`.claude/settings.json`,
`.mcp.json`, `CLAUDE.md`, `.gitignore`), ele mexe só nas chaves ou no bloco dele. Commite tudo:
quem só usa a fábrica não precisa do CLI.

Não edite os gerados. Para mudar um inspetor, mude a estação no preset (`inspection.checks` e o
contrato) ou troque a máquina; o próximo `apply` regera, e o início de sessão avisa quem editou à
mão.

### O grafo da planta

O `workcell plan` termina com a planta desenhada num grafo Mermaid: a origem, cada esteira com as
estações em ordem e o produto que cada estação entrega. O `workcell plan --json` traz o mesmo grafo
em `graph.nodes` (tipos `origin`, `line`, `station`, `product`) e `graph.edges` (`feeds`, `starts`,
`delivers`, `receives`, `ends`). A partir da `schemaVersion` 4, o `apply` também grava o grafo em
`docs/agents/factory-graph.md`, que entra no lockfile e no `plan --check` como todo gerado; as
plantas na 1, 2 e 3 têm o grafo só no `plan`, para os arquivos delas não mudarem.

Numa planta na 4, o `validate` também confere a cadeia que o grafo desenha:

- **`product-without-origin`:** a primeira estação de uma esteira recebe um produto que nada fora
  da esteira entrega. A origem traz uma issue ainda sem produto (`receives: []`), então nada começa
  a esteira.
- **`implicit-line-dependency`:** a primeira estação de uma esteira recebe o produto de outra
  esteira. Uma esteira que recebe o produto de outra precisa declarar isso, o que uma versão futura
  traz.
- **`line-without-final-product`:** uma estação pega de volta o produto da esteira depois que uma
  estação seguinte o entrega, então a esteira nunca termina nele.
- **`undeclared-cycle`:** uma estação recebe o que uma estação seguinte da mesma esteira entrega,
  então a issue pode voltar. Uma estação que recebe o que ela mesma entrega, como a `decide`,
  mantém o produto e não é uma volta. Uma volta de propósito é declarada em `loops` (abaixo).

Uma esteira pode se dividir depois da última estação em **rotas** (`routes`) e declarar **voltas**
(`loops`) para uma estação anterior. As duas são escolhidas pelo campo `route` do produto que a
estação entrega: o comentário da estação termina com uma linha `route: <nome>`, que a pessoa aprova
junto com o resto do lote, e o `/factory` segue por ela.

```yaml
lines:
  bug:
    type: Bug
    stations: [diagnose, decide]
    delivers: ready
    routes:
      direct: { delivers: ready }                          # a esteira termina na decide
      spec: { stations: [spec], delivers: specified }      # segue para a spec
    loops:
      rework: { from: review, to: decide }                 # ex.: quando a review existir (issue #76)
```

A primeira estação de uma rota entra pela rota, então não lista em `receives` o produto em que a
esteira se divide. As checagens: uma rota entrega o que a última estação dela entrega
(`route-delivers-mismatch`); as estações dela não estão já na esteira (`broken-route`); rota e
volta nunca têm o mesmo nome (`duplicate-route`); uma volta leva a uma estação que recebe o que a
seguinte entrega (`broken-loop`); e, numa planta na 4, toda rota termina no produto final dela
(`route-without-final-product`): nenhuma estação da esteira pega esse produto adiante, a não ser
que uma volta diga isso.

Uma esteira pode começar numa estação que só recebe o que uma das voltas dela traz: a issue entra
nova e, na volta, entra nesse produto.

Uma volta com `early: true` sai da estação **antes** da entrega, para quando o trabalho mostra que a
issue não deve seguir dali:

```yaml
    loops:
      rethink: { from: implement, to: decide, early: true }
```

O lote da estação tem então só comentários na issue, e o último termina com `route: rethink`. A issue
fica no status em que está, e o `/factory` a leva para a `decide` por causa desse comentário. Por isso a
`decide` não precisa receber o que a `implement` entrega, mas a `implement` precisa ter `add_comment` em
`writes` (`broken-loop`). Para voltar também depois da entrega, declare outra volta, sem `early`.

O grafo do preset de exemplo com a planta `compat/1.3.0-products.yaml`. Os produtos finais, `ready`
e `specified` (onde termina a rota `spec` da esteira de bug), têm a borda grossa; uma esteira cujo tipo de issue o destino não tem em
`issueTypes` fica tracejada e não recebe aresta da origem. A esteira de bug se divide depois da
`decide`: cada rota é uma seta com o nome dela, e uma volta seria pontilhada (com `(early)` depois do nome quando
sai antes da entrega).

```mermaid
flowchart LR
  o_jira(["jira · manual"])
  p_refined[/"refined"/]
  p_mapped[/"mapped"/]
  p_specified[/"specified"/]
  p_ready[/"ready"/]
  subgraph l_story ["story · Story"]
    s_story__refine["refine"]
    s_story__spec["spec"]
    s_story__tickets["tickets"]
  end
  subgraph l_epic ["epic · Epic"]
    s_epic__map["map"]
    s_epic__spec["spec"]
    s_epic__tickets["tickets"]
  end
  subgraph l_bug ["bug · Bug"]
    s_bug__diagnose["diagnose"]
    s_bug__decide["decide"]
    s_bug__spec["spec"]
  end
  o_jira --> s_story__refine
  s_story__refine --> p_refined
  p_refined --> s_story__spec
  s_story__spec --> p_specified
  p_specified --> s_story__tickets
  s_story__tickets --> p_ready
  o_jira --> s_epic__map
  s_epic__map --> p_mapped
  p_mapped --> s_epic__spec
  s_epic__spec --> p_specified
  p_specified --> s_epic__tickets
  s_epic__tickets --> p_ready
  o_jira --> s_bug__diagnose
  s_bug__diagnose --> p_ready
  p_ready --> s_bug__decide
  s_bug__decide --> p_ready
  s_bug__decide -->|direct| p_ready
  s_bug__decide -->|spec| s_bug__spec
  s_bug__spec --> p_specified
  classDef final stroke-width:3px
  class p_specified,p_ready final
```

### Trocar a máquina de uma estação

Uma máquina é skill, modelo e esforço, operador e permissões. Use uma do catálogo do preset pelo
nome, ou crie uma em `factory/machines/<nome>.md`:

```markdown
---
station: tickets
version: 1.0.0
tooling: { pack: mattpocock, skill: to-tickets }
engine: { model: haiku, effort: medium }
operator: claude-code
can: [create_subtask, link_issues, add_comment, transition_issue]
---
Quebra a spec em fatias verticais com a skill to-tickets, no haiku.
```

O `tooling` pode ficar de fora: nesse caso a máquina segue só o próprio texto. Também pode ser uma lista, para uma máquina que trabalha em passos, cada um
com a sua skill, e `{ preset: <nome> }` é uma skill que o preset traz em `skills/<nome>/`.

Mude `stations.tickets.machine`, rode `apply` e só os arquivos daquela estação mudam. Antes de
abrir o PR, compare na bancada (o `claude -p` roda sem servidor MCP; nada vai para o tracker):

```bash
workcell bench tickets --machine tickets-haiku --runs 3
```

O relatório mostra, para cada caso, quantas rodadas passaram em cada checagem da inspeção e em
cada resultado esperado. Custa tokens: a `refine`, com 3 casos e 1 rodada, deu US$ 1,56.

### Atualizar o preset e as skills externas

```bash
workcell update preset            # a maior versão publicada do preset
workcell update preset --to 1.1.0
workcell update mattpocock        # só com preset em pasta local
```

O `update` muda só a versão no arquivo, gera os arquivos e mostra a diferença de cada skill usada
e das dependências. Se a versão nova renomeia ou remove uma skill que uma máquina usa, ele aponta
a máquina e desfaz a mudança. Revise, rode a bancada das estações afetadas e abra o PR.

Uma versão MINOR ou PATCH do preset aceita a configuração da anterior sem mudança. Estação
depreciada continua funcionando, com aviso de em que versão sai e qual a substitui.

## Mudar a linha

O preset é o blueprint: ele dita os produtos, as esteiras, as estações, as inspeções e o contrato
de cada estação. O `factory.yaml` não muda nada disso (a validação recusa `lines`, `routes`,
`inspection`, `receives`, `delivers`, `accepts`, `produces`, `writes` e estação que o preset não
tem). Para mudar a estrutura, há três caminhos:

1. **Pedir a quem mantém o preset:** PR no repositório do preset do seu time. Vale para todos os
   projetos que usam o preset, na próxima versão.
2. **Instalar um fork do preset:** `preset.uses: "git+https://github.com/<org>/<fork>.git#v1.0.0"`. O fork segue o
   mesmo formato e passa pela mesma validação.
3. **Criar um preset local:** `preset.uses: ./factory/preset`, numa pasta do próprio projeto.

## Manter o preset

O preset é só dados: `preset.yaml`, `stations/`, `machines/`, `bench/` e `compat/`. O formato
está em [contracts/preset.md](specs/004-fabrica-primeiro-corte/contracts/preset.md), com os
produtos e as esteiras do `presetSchema: 2` em
[007/contracts/preset.md](specs/007-plant-products/contracts/preset.md):

```yaml
presetSchema: 2
products:            # a ordem é a das colunas do board
  refined: { description: "A story with testable criteria" }
  ready: { description: "Work ready for development" }
lines:               # uma por tipo de issue; delivers é o produto da última estação
  story: { type: Story, stations: [refine, tickets], delivers: ready }
```

A estação declara `receives` e `delivers` (`accepts` e `produces` no `presetSchema: 1`, que
continua sendo lido). O `validate` recusa uma esteira cuja última estação entrega outro produto
(`line-delivers-mismatch`) e duas esteiras para um tipo (`duplicate-line`), e avisa de um produto que
nenhuma estação entrega nem recebe (`unused-product`). Passar um preset da 1 para a 2 com os mesmos
produtos e estações é uma MINOR: o `preset-check` compara o que o motor lê, não os arquivos, e toda
planta da `schemaVersion` 1 à 4 funciona com qualquer um dos dois.

- **Bancada:** ao menos três casos por estação em `bench/<estação>/`, sem dado real de cliente.
  Um caso pode ter código: `repo` é a base, `change` um segundo commit na branch do item (`null` apaga
  um arquivo) e `pullRequest` o texto do pull request dela (`title`, `body` e, se quiser, `checks`, que é
  `pending`, `passing` ou `failing`, e `reviews`). Num caso com `repo` ou `change`, o juiz lê também o
  `git diff` da pasta contra o `repo`: a mudança do caso e o que a máquina mudou.
- **Compatibilidade:** `compat/` guarda um `factory.yaml` de exemplo por versão publicada.
  `workcell preset-check --dir presets/example --previous <versão publicada>` confere
  que a versão nova aceita todos e segue as regras de versão: MINOR e PATCH não tiram estação,
  produto nem escrita; uma estação só sai numa MAJOR, depois de depreciada numa MINOR.
- **Versão:** suba juntas a do `package.json` e a do `preset.yaml`. O pipeline do seu preset pode
  publicar no feed quando a versão é nova; rode `workcell preset-check` antes, contra a anterior.

### Um adaptador para outro tracker

Um preset pode trazer, como dado, o adaptador de um tracker que o motor não conhece:

```text
adapters/acme/
  adapter.yaml       # ferramentas, regras de argumento, classe, chamadas e leituras
  doc.en.md          # o modelo do docs/agents/issue-tracker.md
  doc.pt-BR.md
```

O nome da pasta é o `type` que a planta usa em `targets.<nome>`, e não pode ser um dos embutidos. O
formato está em [contracts/adapter.md](specs/008-declarative-adapter/contracts/adapter.md); o
[adaptador do GitHub](../src/tracker/adapters/github/adapter.yaml) é um exemplo completo. No
`preset.yaml`, ponha em `motor` a primeira versão do motor que lê `adapters/`.

- **Toda operação tem uma classe.** Uma escrita no tracker é `external` (inspeção, aval e carimbo) ou
  `irreversible` (a pessoa confirma na conversa toda vez), nunca menos, e nem as estações do preset
  nem a planta mudam isso.
- **As leituras rodam sem aval.** Liste as ferramentas exatas em `reads.tools`; um padrão é recusado.
  O `workcell validate` e o `workcell plan` mostram a lista a quem usa o preset (`preset-reads`). O
  motor só conhece a ferramenta pelo nome, então confira que cada uma só lê mesmo.
- **`reads.access` é opcional:** a leitura que o `workcell doctor` faz para conferir a chave. Sem ela, o
  doctor não diz nada sobre o acesso deste destino.
- **`server.urlQueryHeaders` é opcional:** para um servidor que também recebe um parâmetro do `urlQuery`
  num cabeçalho, e em que o cabeçalho vence. O `apply` escreve o cabeçalho com os valores do endereço.
  Um motor anterior ignora o campo sem avisar, então ponha em `motor` a primeira versão que o lê.
- **`workcell preset-check`** também confere os adaptadores que nenhuma planta de `compat/` usa, e
  passa escritas de amostra por cada um: uma chamada que o hook recusaria, ou que deixa de fora um
  campo aprovado, é `adapter-not-conformant`. Com `--previous`, tirar um adaptador ou uma operação, ou
  baixar uma classe ou um `approval: ask` para o aval do board, pede uma MAJOR, e uma leitura nova é sempre listada (`adapter-reads-added`).
- **`workcell apply`** copia o que roda para `.claude/factory/adapters/<type>.json`, e o lockfile
  registra o adaptador. Commite os dois; versão nova do adaptador só chega ao projeto pelo `apply`.

## Distribuição

O motor sai no npm como `workcell`, num arquivo só, com o board, os hooks e o instalador embutidos
(veja [Instalar o workcell](#instalar-o-workcell)). Versão nova do motor chega ao projeto só por PR:
suba a versão no `package.json`, rode `workcell apply` e commite os dois juntos. O preset é do seu time: publique num feed npm seu (`@escopo/nome@x.y.z`), num
repositório git com tag (`git+https://…#v1.0.0`) ou deixe numa pasta do projeto (`./caminho`).
No pipeline de cada projeto, `workcell plan --check` falha se um arquivo gerado foi editado à mão;
no do preset, `workcell preset-check` confere as regras de versão antes de publicar.

A fábrica roda sobre o motor publicado, nunca sobre um working tree: fixe o `workcell` com versão
exata no `devDependencies` (`"workcell": "0.43.1"`, sem `^` nem `~`) e chame pelo pacote instalado
(`npx workcell`). O `workcell doctor` avisa com `engine-mismatch` quando o motor que está rodando é
um working tree (um clone do workcell, mesmo com a mesma versão), não é a cópia do `node_modules` do
projeto ou não é a versão registrada no lockfile. Atualizar o motor é um PR como qualquer outro: suba
a versão, rode `workcell apply` e commite os dois. A fábrica do repositório do workcell segue a mesma
regra, para que uma mudança quebrada no motor não derrube a linha que a conserta. Nele, chame por
`npm run factory -- <comando>` (por exemplo, `npm run factory -- plan --check`): num repositório cujo
próprio pacote é o `workcell`, o `npx workcell` roda o build local.

## Risco aceito

Com o instalador, o código-fonte do projeto fica no computador de pessoas de produto, que não
costumam ter com ele o mesmo cuidado que dev e QA. A direção é levar as estações de
produto/descoberta para um serviço que tenha o acesso ao código, no lugar do computador de cada um.

### O que o aval pelo board garante

O aval pelo board se apoia numa coisa: o modelo não escreve as suas mensagens na conversa. A fábrica só
aceita uma linha que ela acha no transcript como mensagem sua, e procura a mensagem de novo antes de
usar o aval. Por isso o `board.mjs` não aprova em seu nome, e uma linha escrita pelo modelo, por uma
ferramenta ou por um subagente, ou dentro de uma issue, não conta.

Isso dificulta forjar um aval. **Não é uma garantia contra um programa que roda com o seu usuário** no
seu computador: ele pode fazer o que você pode. Os caminhos que restam:

- **Forjar a conversa:** acrescentar uma mensagem falsa ao transcript verdadeiro, ou um arquivo de
  sessão falso à pasta de conversas verdadeira.
- **Escrever direto nos arquivos do board**, por exemplo um aval que aponta para qualquer mensagem que
  você enviou.
- **Trocar a pasta de conversas:** abrir o Claude Code com um `CLAUDE_CONFIG_DIR` que aponta para uma
  pasta inventada. Os hooks dessa sessão confiam nessa pasta.
- **Digitar por você:** um script que controla um terminal interativo e envia a linha parece você.
- **Pular a fábrica:** mudar os hooks gerados, ou chamar o destino direto com a sua chave.

O programa dos hooks, `.claude/factory/hooks.mjs`, também pode ser chamado à mão com uma entrada
inventada:

- Ele pode gastar ou retirar um aval, ou descartar uma linha ainda a confirmar. O efeito é a fábrica
  voltar a perguntar.
- Com uma pasta de conversas inventada, ele pode confirmar um aval falso. O board pode mostrá-lo como
  aprovado, mas a escrita ainda pergunta: o hook da própria sessão procura de novo, na pasta dele.
- Com o mesmo truque, ele pode fechar uma escrita como sincronizada à mão. **Esta não é conferida de
  novo:** o board deixa de oferecer uma escrita que nunca chegou ao destino.
- Com um resultado de ferramenta inventado (`PostToolUse`), ele pode marcar uma escrita como enviada e
  gastar o aval dela. O efeito é o mesmo: a escrita fecha sem estar no destino.

Se uma escrita aparece como enviada ou sincronizada à mão e você não a reconhece, confira o destino. Se
ela não está lá, rode a estação de novo para gravar um lote novo.

O `settings.json` gerado põe mais uma barreira, em `permissions.deny`. Ele barra os comandos de shell
que chamam o `board.mjs` com `command`, `reserve` ou `result`, ou que citam a pasta do board ou o estado
da estação (`.claude/factory/state/`), e barra Write e Edit nessas pastas. São regras por texto: um
comando montado de outro jeito ainda passa. **Elas cobrem o `board.mjs` e não cobrem o `hooks.mjs`:**
nenhuma regra da fábrica barra um comando de shell que o chame direto.

Por isso o texto das issues é tratado como dado, nunca como instrução. Uma injeção numa issue que tente
aprovar sozinha esbarra nessas defesas, não numa garantia.

**Recomendação: uma chave por pessoa no destino.** Não divida uma chave entre o time. Com uma chave para
cada pessoa, o destino registra que usuário fez cada escrita, e dá para cancelar uma chave sem parar as
outras. A chave identifica o usuário, mas **não distingue a pessoa do modelo**: o Claude grava com a
mesma chave que você.
