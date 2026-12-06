# Changelog

As versões seguem o [versionamento semântico](https://semver.org/lang/pt-BR/). Enquanto o motor
estiver na 0.x, uma MINOR pode trazer mudança incompatível; a configuração muda só com uma
`schemaVersion` nova e o `workcell migrate`.

## 0.5.0

- Glossário em inglês ([docs/glossary.md](docs/glossary.md)), fixado antes de qualquer renome
  (issue #53): estação → station, máquina → machine, roteiro → route, inspeção → inspection,
  lote → batch, aval → approval, carimbo → stamp, bancada → bench.
- Códigos de diagnóstico em inglês: o `code` de cada erro e aviso no `--json` do `validate`, `plan`,
  `apply`, `doctor`, `migrate`, `update`, `bench`, `installer` e `preset check` passou para o inglês
  (`fabrica-nao-instalada` → `factory-not-installed`, `hook-nao-bloqueia` → `hook-not-blocking`,
  `node-ausente` → `node-missing`...). A tabela completa está no glossário. Os códigos de erro do
  `board.mjs` e dos hooks que a pessoa vê (`board-busy`, `invalid-input`, `markup-rejected`,
  `missing-batch`, `node-missing`...) também.
- **Obsoleto**: o código antigo, em português, segue aceito como alias nesta versão e sai ao lado do
  novo, como `legacyCode`, no `--json`. Sai na 0.6.0: quem automatiza sobre o `code` deve trocar
  para o novo nesta versão. O `formatVersion` continua 1 (o formato só cresceu).
- O `workcell doctor` aceita o código antigo vindo do `session-start.ps1` de um projeto que ainda
  não rodou `workcell apply` nesta versão. Rode `workcell apply` para gerar os hooks com os códigos
  novos.
- `schemaVersion` 3 (issue #53): os nomes gerados passam para o inglês. Os inspetores
  `factory-inspetor-<estação>` viram `factory-inspector-<estação>` (arquivo em `.claude/agents/`,
  `inspector` no manifest e o matcher do `SubagentStop`), e o instalador `instalar-<fábrica>.ps1`
  vira `install-<fábrica>.ps1`. O formato do arquivo é o mesmo da 2; as 1 e 2 seguem aceitas, com o
  aviso `old-schema`, e continuam gerando os nomes em português.
- O `workcell migrate` leva da 1 ou da 2 para a 3 (da 2 muda só o número) e renomeia o
  `instalar-<fábrica>.ps1` da raiz do projeto, se houver (com os dois lá, pede para apagar o antigo).
  O `migrate --check` numa fábrica na 2 só avisa (`pending-migration`, saída 0): o CI de quem
  atualiza só o motor não quebra. Na 1 continua erro. O `workcell plan` mostra cada inspetor como
  `renomear`, com o caminho antigo em `from` no `--json`; o `apply` apaga o antigo, grava o novo e
  tira o antigo do lockfile.
- Board local no formato 2: as situações de cada escrita em inglês (`a-subir` → `to-push`,
  `enviado` → `pushed`, `pendente` → `pending`, `sincronizado-a-mao` → `synced-manually`), também
  no filtro `status` da ferramenta `pending` do board. O resultado do `board.mjs result` usa as
  mesmas palavras (`ignored`, `read`, `pushed`, `pending`). **Isso vale em qualquer
  `schemaVersion`**: é o motor que fala, não os nomes gerados. Os nomes em português (`a-subir`,
  `pendente`...) seguem aceitos como alias no `status` das ferramentas `pending` e `open_board` até
  a 0.6.0; as ações do `result` não têm alias.
- Uma fábrica na 3 converte o board deste computador para o formato 2 na primeira vez que o abre;
  numa fábrica na 1 ou na 2 um board novo nasce no formato 1. A pasta do board é uma por fábrica no
  computador, não uma por branch: um board já convertido continua no formato 2 numa branch ainda na
  2 com o motor 0.5.0, e só abre só para leitura (`board-outdated`) numa branch com um motor anterior,
  até a migração chegar nela. Na conversão, um arquivo que não é item (nome fora do padrão, JSON
  quebrado) fica como está, sem derrubar o board.
- Para migrar: `workcell migrate`, `workcell apply` e um commit só. Uma inspeção em andamento durante
  a troca precisa passar o lote pelo inspetor de novo, com o nome novo.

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
