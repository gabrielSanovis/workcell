# Contrato: hooks gerados

Hooks em PowerShell 5.1, chamados em forma exec (R1). Leem a entrada do Claude Code pelo `stdin`
(JSON documentado em `https://code.claude.com/docs/en/hooks`) e o `.claude/factory/manifest.json`.
Nenhum lê YAML, nenhum usa Node, nenhum imprime valor de variável de ambiente.

```json
{
  "type": "command",
  "command": "powershell.exe",
  "args": ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
           "${CLAUDE_PROJECT_DIR}/.claude/factory/hooks/pre-tool-use.ps1"]
}
```

## `session-start.ps1` (`SessionStart`)

Matcher: `startup|resume|clear` (a compactação não repete a conferência). Entrada usada:
`session_id`, `cwd`.

1. `git fetch origin main` com tempo máximo de 15 s, sem prompt de credencial
   (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`: um navegador abrindo no início da sessão
   seria pior que o aviso); compara `HEAD` e `origin/main` nos caminhos da fábrica (`factory`,
   `.claude`, `docs/agents`, `.mcp.json`, `CLAUDE.md`). Com `role: reader`, árvore limpa e na
   `main`: `git pull --ff-only` e pede para reabrir a sessão. Com mudança local ou outro branch:
   avisa e não mexe. Sem `role: reader`: avisa como atualizar. Sem resposta em 15 s, ou sem login
   válido no git: avisa como entrar de novo e segue (FR-023, FR-024a). Fora de um clone git ou sem
   remoto `origin`, pula.
2. Confere o sha256 (fim de linha `\n`, como o motor) de cada arquivo de `generated` e dos pacotes
   de skills contra o lockfile; lista até três que diferem.
3. Confere se a variável `access.apimKeyEnv` existe (só o nome no aviso), se há `person` em
   `factory/local.yaml` (sem ele, o contexto pede ao Claude para perguntar o nome e gravá-lo), e
   avisa limites desligados e estações depreciadas (FR-002f, FR-034).
4. Avisa quando o limite de US$ não vale porque a linha de status do projeto não é a da fábrica, e
   quando outro servidor MCP (no `.mcp.json` ou no `~/.claude.json`) aponta para o mesmo
   `tracker.mcpUrl`: as escritas por ele não passam pelos hooks da fábrica.

`factory/local.yaml` é lido por linha: um valor entre aspas vai inteiro (com `#`, se tiver); sem
aspas, `#` começa um comentário.

Cada checagem tem `level` (`error`: precisa corrigir; `warn`: só para saber), `code`, `where`
(arquivo ou parte a olhar) e `message`. Saída: `systemMessage` para a pessoa e
`hookSpecificOutput.additionalContext` para o Claude, com uma linha de confirmação quando está
tudo certo, ou a lista do que corrigir. Nunca bloqueia a sessão.

Com `FACTORY_DOCTOR=1`, imprime `{ factory, checks, notes }` em JSON e não atualiza o clone: é
assim que o `workcell doctor` mostra o mesmo diagnóstico no terminal.

Medido neste repositório: mesmo com login válido, o Git Credential Manager leva de 8,7 a 10 s para
autenticar cada `git fetch` em alguns servidores git (o `git ls-remote` também). O limite começou em 5 s e
subiu para 15 s porque cortava todo fetch e avisava sem motivo; o custo é a sessão esperar o
fetch, uns 9 s aqui. Sem rede, a sessão espera até 15 s e segue com o aviso.

## `pre-tool-use.ps1` (`PreToolUse` e `UserPromptSubmit`)

Matcher do `PreToolUse`: `Skill|Agent|Task|mcp__<servidor>__.*`. Não é `*`: iniciar o
PowerShell custa perto de 1 s por chamada no Windows (medido: 0,76 s só a partida, 1,25 s o hook
inteiro), e isso pesaria em toda leitura de arquivo. Como toda escrita no tracker passa por esse
matcher, um limite estourado ainda impede qualquer gravação; o que deixa de ser barrado são
ferramentas locais (ler arquivo, buscar) depois do limite.

O mesmo script atende o `UserPromptSubmit`: quando a pessoa digita `/factory-<estação>`, a estação
começa ali (a ferramenta `Skill` só passa pelo hook quando é o modelo que chama a skill).

Os scripts vão com BOM UTF-8: o Windows PowerShell 5.1 lê `.ps1` sem BOM na página de código do
sistema e estragaria os acentos das mensagens.

- **Início de estação:** `tool_name` = `Skill` e `tool_input.skill` = `factory-<estação>`, sem
  estação ativa → grava em `.claude/factory/state/<session_id>.json` a estação, a máquina, a hora e
  o custo atual (lido do arquivo da linha de status). Com uma estação ativa, o modelo não zera o
  que ela acumulou: a `Skill` da mesma estação mantém o estado; a de outra estação, ou depois de
  parar por reprovações ou de passar de um limite, é `deny`. Só o `/factory-<estação>` digitado
  pela pessoa (`UserPromptSubmit`) recomeça.
- **Escrita no tracker:**
  - sem estação ativa, ou ferramenta fora do `can` da máquina ativa → `permissionDecision:
    "deny"` com o motivo (FR-017, Princípio I);
  - ferramenta do servidor do tracker que não é escrita da fábrica nem leitura
    (`tracker.readToolPattern` do adaptador; no Jira, `jira_get_*` e `jira_search*`) → `deny`:
    fechado por padrão, para uma escrita que o `ENABLED_TOOLS` libere depois não passar sem carimbo;
  - sem `person` em `factory/local.yaml` → `deny` pedindo o nome (a autoria é invariante);
  - sem inspeção aprovada → `deny` (FR-013): o último veredito do inspetor da estação ativa tem de
    ser `APROVADA` (registrado pelo `post-tool-use.ps1`) e a estação não pode ter parado por
    reprovações;
  - argumento que não confere → `deny`. Cada escrita do adaptador declara a regra de cada
    argumento (`args` no manifest): texto (`content`, `contentList`) tem de estar no lote aprovado,
    com espaços e quebras de linha normalizados; chave de issue e de projeto têm de ser do projeto
    configurado; tipo de link, um dos listados; JSON (`fields`, `additional_fields`), com regra para
    cada campo. Argumento sem regra é recusado: `attachments` (lê arquivos do disco do servidor),
    `assignee` e os `fields` da transição não passam;
  - senão → `permissionDecision: "ask"` e `updatedInput` = o input inteiro com o carimbo
    acrescentado ao campo de texto (`comment` ou `description` dentro de `fields`) no formato do
    tracker (FR-015, FR-018, R2). Transição e link sem comentário ganham o carimbo como
    comentário; `jira_update_issue` sem `description` é recusada (não há onde pôr o carimbo).
    A transição para o estado final marca `transitioned` no estado da estação. Sem o arquivo de
    custo da sessão e com limite de US$ ligado, a saída leva um `systemMessage` avisando que esse
    limite não vale.
- **Limites (matcher `*`):** com estação ativa e aplicação ligada (precedência `local.yaml` >
  variável > padrão, R4), se o tempo ou o custo desde o início passou do limite →
  `permissionDecision: "deny"` com consumo, limite e como desligar (FR-032). Com a aplicação
  desligada, não bloqueia.

**Erro no hook:** no Claude Code, um PreToolUse que sai com código 1 não bloqueia a ferramenta.
Por isso o corpo do script roda num `try`: um erro (estado corrompido, manifest ilegível, entrada
que não é JSON) recusa a ferramenta do tracker (as únicas `mcp__` que o matcher manda ao hook) com
`deny` e o motivo, e só registra o erro, em UTF-8 no stderr, para as outras. O que o script não
alcança (política de execução que bloqueia scripts, PowerShell em modo de linguagem restrito) o
`workcell doctor` acusa: ele roda o hook com uma escrita sem estação e exige `deny`
(`hook-nao-bloqueia`).

Saída de recusa:

```json
{ "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny",
  "permissionDecisionReason": "A estação spec passou do limite de 45 min (52 min). Nada foi gravado. Para continuar, desligue os limites em factory/local.yaml (limits.enforce: false)." } }
```

## `post-tool-use.ps1` (`PostToolUse`, `SubagentStop`)

Registra o veredito do inspetor, para que a inspeção da estação não dependa do modelo seguir o
roteiro (FR-013). Matchers: `PostToolUse` em `Agent|Task|SubagentHandback`, `SubagentStop` em
`factory-inspetor-.*`. Só conta o subagente `factory-inspetor-<estação ativa>` (o nome está no
manifest, com o `maxReturns` da estação).

- **Veredito:** a primeira palavra `APROVADA` ou `REPROVADA` (maiúsculas) do texto do subagente,
  no começo da resposta (negrito, código ou título em volta são aceitos); a palavra no meio do
  texto não conta. O texto vem do `tool_response.content[].text` do `Agent`, nunca do JSON
  serializado (ele pode trazer o prompt, que cita as duas palavras); quando ele não traz veredito (o
  relatório foi entregue pelo `SubagentHandback`), vale o que chegou antes pelo
  `last_assistant_message` do `SubagentStop` ou pela `tool_input.message` do `SubagentHandback`,
  guardado como `pendingVerdict`. Sem veredito em nenhum dos três → `SEM-VEREDITO`: não libera
  escrita e não conta como reprovação.
- **Inspetor em segundo plano:** o `Agent` volta logo, com `tool_response.status` igual a
  `async_launched` e o `agentId` do subagente, sem o relatório. O hook grava em `inspection` o lote
  do `tool_input.prompt`, o `agentId` e o veredito `AGUARDANDO`; o `PreToolUse` recusa toda escrita
  dizendo que o inspetor ainda não respondeu. O veredito vem depois, pelo `SubagentStop`
  (`last_assistant_message`) ou pelo `SubagentHandback` (`tool_input.message`), e só vale o do
  subagente com o mesmo `agent_id` (o prefixo `agent-` não conta) e o tipo do inspetor da estação.
  Relatório sem `APROVADA` ou `REPROVADA` no começo deixa a inspeção em `AGUARDANDO`; o outro
  evento do mesmo subagente, depois do veredito, não muda nada. Sem `agentId` na resposta do
  `Agent`, não há como ligar o relatório ao lote: `SEM-VEREDITO`.
- **Ordem dos eventos:** os hooks rodam em processos separados, sem ordem garantida. Todo
  `pendingVerdict` é gravado com o id do subagente (`pendingAgentId`). Se o relatório chegar antes do
  `PostToolUse` com `async_launched`, esse hook conclui a inspeção na hora com o pendente do mesmo
  id, em vez de gravar `AGUARDANDO`. O evento vazio do mesmo subagente (o `SubagentStop` depois do
  handback) não apaga um pendente com veredito. Em primeiro plano, o pendente só vale se o id dele é
  o `agentId` da resposta do `Agent`; sem id de um dos lados, vale o de até 120 s. O trecho que lê e
  grava o estado da inspeção roda com uma trava por sessão (mutex nomeado), para um hook não apagar
  o que o outro gravou.
- **Estado:** grava em `inspection` o veredito, a hora e o lote que o inspetor recebeu: só o que
  vem entre uma linha `<<<LOTE` e uma linha `LOTE>>>` no `tool_input.prompt`, normalizado. O texto
  da issue, que a estação manda fora dos marcadores como contexto, não conta como aprovado. Soma
  `rejections` a cada `REPROVADA`. Passou de
  `maxReturns` → `halted`, com `systemMessage` avisando que a estação para; o `PreToolUse` recusa
  toda escrita até a estação começar de novo.

Limite conhecido: o hook garante que a escrita passou por um inspetor aprovado com aquele texto;
não garante que o modelo mandou ao inspetor tudo o que ele precisava ver além do texto. O inspetor
reprova lote incompleto.

## `stop.ps1` (`Stop`)

Com estação ativa que já gravou a transição final, mostra o consumo (tempo e custo estimado) e
apaga o estado da estação.

## `statusline.ps1` (`statusLine`)

Lê `cost.total_cost_usd` e `session_id` do JSON da linha de status, grava em
`.claude/factory/state/<session_id>.cost.json` e imprime uma linha curta (estação ativa e consumo).

A linha de status não tem forma exec: o comando passa pelo shell do Claude Code (Git Bash ou
PowerShell). Ele acha a raiz do repositório com `git rev-parse --show-toplevel`, para funcionar
quando a sessão abre numa subpasta, e não tem `$` nem aspas duplas por dentro, para os dois shells
o passarem igual:

```text
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& (Join-Path (git rev-parse --show-toplevel) '.claude/factory/statusline.ps1')"
```

É `setIfAbsent`: a linha de status de quem configura nunca é trocada. Uma que já era da fábrica no
lockfile é reescrita quando o comando muda. Sem a linha da fábrica, o início de sessão avisa que o
limite de US$ não vale.

## Testes

Cada script tem testes com entradas JSON de exemplo, rodados com `pwsh` no pipeline: estação ativa
e inativa, ferramenta dentro e fora do `can`, escrita sem inspeção, reprovada, com texto diferente
do inspecionado e depois de a estação parar, veredito por cada um dos três caminhos, carimbo no
`comment` e na `description`, limite
estourado com aplicação ligada e desligada, clone atrasado, árvore suja, sem rede, variável da
chave ausente.
