# Research: fábrica multiplataforma

Issue [#48](https://github.com/gabrielSanovis/workcell/issues/48), parte de #46. Revê a
[R1 da spec 004](../004-fabrica-primeiro-corte/research.md#r1-linguagem-dos-hooks-gerados) (hooks em
PowerShell 5.1) e a parte da [R3 da spec 005](../005-board-local/research.md#r3-armazenamento-do-board)
que dependia dela (o hook lê o board sem iniciar o Node).

Fontes: documentação oficial do Claude Code (`https://code.claude.com/docs/en/` páginas `hooks`,
`statusline`, `settings`, `setup`, `env-vars`), lida em 2026-12-10.

## R1. Linguagem dos hooks gerados (revista)

- **Decisão:** os hooks e a linha de status são um bundle só em Node, `.claude/factory/hooks.mjs`,
  gerado pelo `workcell apply` a partir de `src/hooks/`. O `settings.json` os chama em forma exec:
  `"command": "node"`, `"args": ["${CLAUDE_PROJECT_DIR}/.claude/factory/hooks.mjs", "<hook>"]`. O
  PreToolUse leva `"onFailure": "block"`. A linha de status, que não tem forma exec, é
  `node "$(git rev-parse --show-toplevel)/.claude/factory/hooks.mjs" statusline`.
- **Por que mudou:** a premissa da R1 era que o Node não estava garantido nos computadores de produto
  e QA. Desde a spec 005, o board e a conversão do lote exigem Node 24, e o instalador o instala; sem
  Node a fábrica já ficava só leitura. O PowerShell 5.1 só existe no Windows, e a maior parte de quem
  usa o Claude Code está no macOS ou no Linux.
- **Um `settings.json` para todos:** o arquivo é gerado e commitado, então é o mesmo para o time
  inteiro. A documentação não tem chave por sistema (nem `windows`/`darwin`/`linux`, nem condição de
  plataforma), e o campo `shell` do hook é ignorado na forma exec. O `node` em forma exec resolve pelo
  PATH nos três sistemas (no Windows, o `node.exe`, que é executável de verdade: a restrição a `.cmd`
  e `.bat` não o atinge).
- **Falha fechada sem Node (a pergunta da issue):** sem Node, o hook nem começa. Para o Claude Code,
  isso é "Can't start", um erro que não bloqueia: a ferramenta rodaria, e a escrita no tracker sairia
  sem estação, inspeção nem carimbo. O `"onFailure": "block"` (Claude Code 2.1.295 ou mais novo) faz
  o Claude Code recusar a ferramenta quando o hook não começa, sai com código diferente de 0 e 2, ou
  estoura o tempo. Ele vai só no PreToolUse, que protege as escritas:
  - no UserPromptSubmit, recusar sem Node travaria toda mensagem da pessoa; sem ele, a estação não
    começa, e a escrita depois é recusada pelo PreToolUse de qualquer jeito;
  - no PostToolUse, no SessionStart e no Stop, a falha não abre caminho para escrita nenhuma;
  - com o matcher restrito (Skill, Agent, Task, as ferramentas do tracker e as do board), um
    computador sem Node perde só o que é da fábrica, não o resto do Claude Code.
- **E antes da 2.1.295:** o `onFailure` é ignorado e a falha volta a ser aberta. O `workcell doctor`
  pergunta a versão (`claude --version`) e avisa (`provider-fails-open`); sem o CLI no terminal (só o
  app de desktop, por exemplo), não há o que conferir. O doctor também roda o início de sessão pelo
  comando do `settings.json`: se o `node` não começa, é erro (`node-missing`), com como instalar.
- **Board no mesmo processo:** os comandos do board que os hooks usam (`render`, `result`, `command`,
  `reserve`) passam a rodar dentro do hook (`src/board/hook-commands.ts`), sem iniciar outro Node.
  O `board.mjs` continua com eles pela linha de comando, para quem o chama de fora.
- **Hash do texto:** o hook e o board usam o mesmo `normalizeText` e o mesmo `textHash`
  (`src/lote/normalize.ts`). Acaba a duplicação com o antigo `common.ps1`, que precisava imitar a
  classe de espaço do `\s` do .NET.
- **Pasta do board:** o hook usa o mesmo `boardDir` do board (`LOCALAPPDATA` no Windows,
  `XDG_DATA_HOME` ou `~/.local/share` fora dele). O hook em PowerShell usava `LOCALAPPDATA` em todo
  sistema, o que fora do Windows apontaria para outra pasta.
- **Tempo:** a partida do `node` com o bundle (≈350 KB minificado, a maior parte o catálogo de
  mensagens e o `yaml` que o board já carregava) fica perto de 75 ms no Windows, contra ≈1 s do
  PowerShell 5.1. O bundle não leva o servidor MCP nem o SDK, que ficam no `board.mjs`.
- **Alternativas:**
  - `pwsh` em todos os sistemas: os mesmos `.ps1`, mas o PowerShell 7 viraria pré-requisito também no
    Windows (a forma exec não escolhe entre `powershell.exe` e `pwsh` em tempo de execução), e a
    partida continuaria perto de 1 s;
  - lançador por sistema escolhido pelo `command`: a documentação não tem como o `settings.json`
    escolher o programa pelo sistema;
  - hooks em `sh`: não há `sh` no Windows sem o Git Bash, e o Claude Code roda sem ele.
- **Risco:** Node fora do PATH do processo do Claude Code (instalado depois de abrir o app, por
  exemplo). Com o `onFailure`, a escrita é recusada; o doctor diz o que fazer.
- **Migração:** um `workcell apply` remove os `.ps1` gerados (deixam de estar no plano), grava o
  `hooks.mjs`, troca as entradas da fábrica no `settings.json` e a linha de status que era da
  fábrica. A linha de status escrita por quem configura nunca é trocada.

## R2. Princípio VI

- **Decisão:** o Princípio VI passa a ser "o que roda no computador de quem usa é Node 24, sem
  instalar mais nada". O PowerShell fica só no instalador de primeiro acesso do Windows
  (`install-<fábrica>.ps1`), que roda antes de haver Node.

## R3. Primeiro acesso fora do Windows

- **Decisão:** instruções no guia, não um instalador. Quem usa macOS ou Linux instala o git e o Node
  24 pelo gerenciador do sistema (Homebrew, apt, dnf) ou pelo instalador oficial, clona o repositório
  e define a variável da chave no perfil do shell. O `workcell installer` continua gerando só o
  script do Windows.
- **Rationale:** o `install.ps1` existe porque produto e QA no Windows não têm git nem Node e não
  usam terminal; o script resolve isso sem administrador. No macOS e no Linux, o git costuma vir com
  o sistema ou com as ferramentas de linha de comando, e o Node por usuário tem caminho conhecido
  (`nvm`, `fnm`, Homebrew). Um shell script que reproduzisse o `install.ps1` (baixar, conferir o
  sha256 e pôr no PATH em cada shell) seria muito código para pouco ganho agora.
- **Quando rever:** se produto e QA no macOS passarem a usar a fábrica sem alguém do time para
  ajudar no primeiro acesso.

## R4. Pipeline

- **Decisão:** `macos-latest` entra na matriz do CI, ao lado de `ubuntu-latest` e `windows-latest`. Os
  testes dos hooks rodam o `hooks.mjs` gerado com o `node`, nos três. Um teste de ponta a ponta roda
  o hook de escrita exatamente pelo `command` e pelos `args` do `settings.json` gerado (o que pegaria
  o #47 de novo) e confere que ele recusa a escrita sem estação, e que o `doctor` fica verde.
