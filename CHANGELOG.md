# Changelog

As versões seguem o [versionamento semântico](https://semver.org/lang/pt-BR/). Enquanto o motor
estiver na 0.x, uma MINOR pode trazer mudança incompatível; a configuração muda só com uma
`schemaVersion` nova e o `workcell migrate`.

## Próxima versão

- Idioma da fábrica (issue #52, primeira parte): `locale: en | pt-BR` no `factory/factory.yaml`, e
  o `factory/local.yaml` pode trocar só para uma pessoa. As mensagens do CLI (erros, avisos, resumos
  e o uso) saem de um catálogo por chave em `src/i18n/`, com `en` como base e `pt-BR` completo.
  Os códigos de diagnóstico não mudam.
- Sem `locale`, as mensagens saem em inglês. Para uma fábrica que já existe continuar em português,
  rode `workcell migrate`: ele grava `locale: pt-BR` (e passa para a `schemaVersion` 2, se for o
  caso), e o `workcell migrate --check` aponta o `locale` que falta.
- Hooks no idioma da fábrica (issue #52, parte b): as recusas, os avisos do início de sessão, a
  linha de status e o fim da estação saem do catálogo. O `workcell apply` grava os textos do
  `locale` do `factory/factory.yaml` em `messages` no `.claude/factory/manifest.json`, e o hook só
  troca cada `{nome}` pelo valor. O `locale` do `factory/local.yaml` não vale para os hooks, porque o
  manifest é commitado e o mesmo para todos. Os códigos das checagens (`node-ausente`,
  `hook-nao-bloqueia` e os outros) não mudam; o carimbo gravado no tracker continua como está. Rode
  `workcell apply` para o manifest ganhar os textos: com um manifest antigo, o hook mostra a chave da
  mensagem, sem falhar. Com o manifest ilegível, a recusa sai num texto de reserva fixo, em inglês e
  português, que manda rodar o `workcell doctor`. O valor em dinheiro segue o idioma (`$1.25` em
  `en`, `US$ 1.25` em `pt-BR`). No `workcell doctor`, as checagens do início de sessão saem no
  idioma da fábrica, e o resto da saída no da pessoa.
- Arquivos gerados no idioma da fábrica (issue #52, parte c): as skills das estações, os
  inspetores, o `/factory`, o bloco do `CLAUDE.md`, o `docs/agents/issue-tracker.md`, o cabeçalho
  do `.gitignore` e o instalador saem no `locale` do `factory/factory.yaml` (nunca no do
  `factory/local.yaml`, porque vão versionados). Numa fábrica `en`, o instalador padrão passa a se
  chamar `install-<fábrica>.ps1`. O conteúdo do preset não é traduzido.
- O lockfile registra o idioma dos gerados (`locale`); um lockfile sem o campo vale como `pt-BR`,
  então uma fábrica em português continua passando no `workcell plan --check`, e o próximo
  `workcell apply` só acrescenta o campo. Depois de trocar o `locale`, rode `workcell apply` e
  commite: até lá, o `plan --check` falha.
- Board e lote no idioma da fábrica (issue #52, parte d): as descrições das ferramentas do board,
  os resultados, os erros (inclusive os do lote recusado, que voltam ao agente) e a tela saem no
  `locale` da fábrica. O `apply` grava `locale` no `.claude/factory/manifest.json`; o board o lê
  dali, e o `locale` do `factory/local.yaml` vale sobre ele. A tela recebe o idioma no resultado de
  `open_board` e leva só os textos dela, não o catálogo do CLI.
- Manifest sem `locale` (gerado antes desta versão): o board continua em português até o próximo
  `workcell apply`. Não mudam com o idioma os nomes das ferramentas, os códigos (`APPROVED`,
  `board-ocupado`...), as situações (`a-subir`...), o carimbo e as linhas de aval da tela ("Aprovo
  subir…"), que o hook reconhece pelo texto.
- Com as quatro partes da issue #52, tudo o que a fábrica diz sai no `locale`: o CLI, os hooks, os
  arquivos gerados e o board. Ficam fixos, em qualquer idioma, os códigos, os nomes das ferramentas,
  o carimbo e os textos que um hook reconhece (as linhas de aval e o "Lote gravado no board").

## 0.4.0

- Veredito determinístico do inspetor (issue #37): o inspetor deixa de escrever `APROVADA` ou
  `REPROVADA` no começo do relatório e passa um código à ferramenta nova do board,
  `mcp__factory-board__verdict` (`code`: `APPROVED` ou `REJECTED`; `reasons`: o relatório). Código
  fora do enum é recusado pela própria ferramenta, e a primeira linha do texto que ela devolve é
  montada num `switch` do board. O hook lê o `code` da chamada; a expressão regular que procurava a
  palavra no texto saiu, e o `SubagentHandback` deixou de ser ouvido.
- Um veredito por inspeção: o `PreToolUse` só aceita o do subagente inspetor da estação ativa e
  recusa o segundo do mesmo subagente. Para mudar o resultado, a estação chama o inspetor de novo.
- O inspetor em segundo plano que termina sem chamar a ferramenta (o `SubagentStop` dele) deixa a
  inspeção sem veredito, em vez de aguardando.
- Os estados internos da inspeção passaram para o inglês: `APPROVED`, `REJECTED`, `NO_VERDICT` e
  `WAITING`. As mensagens para a pessoa seguem em português.
- Mudança de comportamento dos inspetores: rode `workcell apply` para gerar os inspetores com a
  ferramenta nova, os matchers dos hooks e a permissão de `verdict`. Uma estação em andamento
  durante a atualização precisa passar o lote pelo inspetor de novo. Presets com bancada de
  inspeção que esperam a palavra no começo do texto precisam ser conferidos.

## 0.3.2

- Leitura da origem com o `mcp-atlassian` 0.24.x: ele devolve a issue em texto dentro de
  `{ "result": "..." }`, e o board guardava só a chave e a hora da leitura, sem tipo, status e data
  de atualização. Com isso, um estado cujo status depende do tipo da issue (`statesByType`) era
  recusado no `record_batch` com "o board não conhece o tipo", e o aviso de issue mudada na origem
  não disparava. O board agora tira esse envelope antes de ler os campos, e também antes de
  procurar a chave que uma criação devolveu, mesmo com outros campos ao lado do `result` ou com o
  `result` já em objeto.

## 0.3.1

- Inspetor em segundo plano (o padrão no app desktop do Claude Code): o veredito agora é
  registrado. Antes, o `Agent` voltava com `async_launched`, sem o relatório, e a inspeção ficava
  `SEM-VEREDITO`; o `APROVADA` que chegava depois pelo `SubagentStop` ou pelo `SubagentHandback`
  ficava só pendente, e a estação não gravava nada. Agora a inspeção fica `AGUARDANDO`, com o lote
  e o `agentId` do subagente, e o veredito desse mesmo subagente a conclui. Até lá, o `PreToolUse`
  recusa a escrita dizendo que o inspetor ainda não respondeu.
- O relatório que chega antes do registro do lançamento (os hooks não têm ordem garantida) também
  conclui a inspeção: o veredito pendente guarda o id do subagente. O estado da inspeção é lido e
  gravado com uma trava por sessão, para um hook não apagar o que o outro gravou.
- O passo de inspeção das estações diz o que fazer com o inspetor em segundo plano: esperar o aviso
  de que ele terminou, sem gravar nem chamá-lo de novo enquanto isso.

## 0.3.0

- `trackers.<nome>.statesByType`: status próprios por tipo de issue, para tipos cujo workflow no
  tracker tem outros status (ex.: um tipo `Incident` cujo workflow não tem os status da Story). Vale antes de `states`; o board resolve o status
  da transição pelo tipo da issue lida na origem, e as skills, a tabela de roteiros do `/factory` e
  o `docs/agents/issue-tracker.md` mostram o status de cada tipo.
- Um estado que só roteiros indisponíveis produzem (o tipo deles não está em `issueTypes`) não
  precisa mais de tradução em `states`; um estado que só roteiros com status próprio produzem
  também não. Estado de estação fora de roteiro continua precisando de `states`.
- Um tipo com `statesByType` que não traduz um estado do roteiro dele usa o status geral, com aviso
  (`status-geral-no-tipo`); `statesByType` para um tipo cujo nome real em `issueTypes` é de outro
  tipo também dá erro (`tipo-compartilhado`).
- O board recusa o lote quando o status da transição depende do tipo da issue e ele não o conhece
  (leia a issue antes), ou quando não há status para o estado; antes caía no status geral, ou no
  nome do estado. Uma leitura da origem sem algum campo (ex.: sem o tipo) não apaga mais o que a
  anterior trouxe.
- `/factory` avança de estação só quando o status da issue é o que a estação que carimbou por
  último produz; com o status de entrada dela, roda a mesma estação de novo (ela gravou sem concluir).
- Uma estação que abre um roteiro e vem depois de outra em outro roteiro (ex.: `b` abre o roteiro
  X e, no Y, vem depois de `a`, com `accepts: [<estado de a>]`) continua recebendo issue nova no
  roteiro que ela abre: a tabela de roteiros e a skill da estação dizem os dois casos, só com os
  roteiros disponíveis, e cada passo da tabela mostra só o estado que vem do passo anterior.
- Sem `statesByType` e sem estação nesse caso, os arquivos gerados não mudam.

## 0.2.2

- Regras `permissions.deny` geradas cobrem também a ferramenta `PowerShell` e outras grafias: o
  modelo não chama o `board.mjs command`/`reserve` nem cita os arquivos do board ou o estado da
  estação num comando de shell (`Bash(*board.mjs*command*)`, `PowerShell(*workcell\boards*)` etc.).
- Os hooks gerados apontam para as specs do workcell, em vez de um caminho relativo que só existe
  neste repositório.

## 0.2.1

- Sem mudança no motor: é a mesma 0.2.0, agora publicada pelo workflow `release`, em estágio no
  npm (`npm stage publish`, com provenance) e liberada com a aprovação de um mantenedor.

## 0.2.0 (primeira publicação no npm)

- Envelope do lote com HTML restrito, normalização e hash do texto aprovado.
- Interface do adaptador de tracker, conversão do lote para o formato do Jira (`mcp-atlassian`) e
  destino local.
- Board local: itens, armazenamento em JSON por computador, servidor MCP com a tela (MCP App),
  aval pelo board e sincronização à mão quando o tracker está fora.
- Leitura e validação do `factory.yaml` (`schemaVersion` 1 e 2), das máquinas e dos destinos, com a
  chave do servidor MCP por destino (`trackers.<nome>.keyEnv` e `keyHeader`).
- Preset por pasta, feed npm ou git, pacotes de skills externas fixados por tag e hash, e o preset
  de exemplo em `presets/exemplo`.
- Hooks em PowerShell 5.1 para aval, carimbo, inspeção obrigatória, limites de custo e tempo e
  início de sessão.
- Geração determinística dos arquivos do Claude Code com lockfile e plano.
- Comandos `validate`, `plan`, `apply`, `doctor`, `migrate`, `installer`, `update`, `bench` e
  `preset-check`.
