# Hook do inspetor (PostToolUse do subagente, SubagentStop e SubagentHandback): registra o veredito
# do inspetor da estação ativa e o lote que ele viu, já convertido para cada destino. O PreToolUse só
# deixa gravar com o último veredito APROVADA e com o mesmo texto; depois de maxReturns devoluções,
# mais uma reprovação para a estação (FR-013, contracts/hooks.md).
#
# Também roda depois das ferramentas dos destinos externos (PostToolUse e PostToolUseFailure): a
# leitura de uma issue e o resultado de cada escrita vão para o board (spec 005).
#
# O veredito pode chegar por três caminhos, conforme a versão do Claude Code: no tool_response do
# subagente, no last_assistant_message do SubagentStop ou na mensagem do SubagentHandback. Com o
# inspetor em primeiro plano, os dois últimos chegam antes e ficam pendentes até o PostToolUse do
# subagente, que traz o texto enviado. Em segundo plano o PostToolUse chega antes, com o lote e o id
# do subagente, e a inspeção fica AGUARDANDO até o SubagentStop ou o SubagentHandback desse mesmo id.

# O texto final do subagente: string ou blocos { type, text }. Nunca o JSON inteiro: ele pode trazer
# o prompt enviado ao inspetor, que cita as duas palavras do veredito.
function Get-ResponseText($response) {
  if ($response -is [string]) { return $response }
  if ($null -eq $response) { return '' }
  # Ferramenta MCP: a resposta pode ser a lista de blocos direto, sem o { content }.
  $source = $response.content
  if ($response -is [array]) { $source = $response }
  $blocks = @($source | Where-Object { $_ -and $_.text })
  return (($blocks | ForEach-Object { [string]$_.text }) -join "`n")
}

# O veredito é a primeira palavra da resposta (aceita negrito, código ou título em volta). Uma
# palavra no meio do texto ("estaria APROVADA, mas...") não conta.
function Get-Verdict([string]$text) {
  if ($text -cmatch '^[\s*_`>#]*(APROVADA|REPROVADA)\b') { return $Matches[1] }
  return ''
}

function Get-AgentName([string]$name) {
  return $name -replace '^[^:]+:', ''
}

function Save-State($values) {
  foreach ($key in $values.Keys) { $state | Add-Member -NotePropertyName $key -NotePropertyValue $values[$key] -Force }
  Write-JsonFile $paths.State $state
}

# O lote aprovado convertido para cada destino, por código (board.mjs render). Sem Node ou com
# marcação recusada, nenhuma escrita é liberada (contracts/hooks.md).
function Get-Rendered([string]$batch) {
  if ($batch.Trim() -eq '') { return @{ renderError = 'lote-ausente: o prompt do inspetor não trouxe o lote entre <<<LOTE e LOTE>>>' } }
  $json = ([ordered]@{ lote = $batch } | ConvertTo-Json -Compress)
  $r = Invoke-Board $project 'render' $json
  if ($r.ok) { return @{ rendered = $r.rendered; notCovered = $r.notCovered } }
  return @{ renderError = [string]$r.error }
}

$payload = Read-HookInput
if ($null -eq $payload) { exit 0 }
$project = Get-ProjectDir $payload
$manifest = Read-JsonFile (Join-Path $project '.claude/factory/manifest.json')
if ($null -eq $manifest) { exit 0 }

# O que o PreToolUse só marca como pendente é confirmado aqui, depois que a ferramenta deu certo: o
# lote no board (record_batch) e a transição final da estação. Se o board recusar o lote, ou a pessoa
# recusar a transição na caixa de confirmação, nada fica marcado.
function Confirm-Pending([scriptblock]$apply) {
  if ($payload.hook_event_name -ne 'PostToolUse') { return }
  $script:paths = Get-StatePaths $project $payload.session_id
  $script:state = Read-JsonFile $paths.State
  if ($null -eq $state) { return }
  & $apply
  Write-JsonFile $paths.State $state
}

$tool = [string]$payload.tool_name
if ($tool -eq "mcp__$($manifest.board.server)__record_batch") {
  # O board responde "Lote gravado no board" só quando gravou; recusa e erro não marcam nada.
  if ((Get-ResponseText $payload.tool_response) -match 'Lote gravado no board') {
    Confirm-Pending { if ($state.inspection) { $state.inspection | Add-Member -NotePropertyName recorded -NotePropertyValue $true -Force } }
  }
  exit 0
}

# Leitura de issue ou escrita num destino externo (com sucesso ou falha): o board registra.
$target = Find-Target $manifest $tool
if ($null -ne $target) {
  if ($tool -eq [string]$target.Target.transitionTool) {
    Confirm-Pending { if ($state.transitionPending) { $state | Add-Member -NotePropertyName transitioned -NotePropertyValue $true -Force } }
  }
  # As outras leituras (busca, transições) não mudam o board: o Node só inicia quando precisa.
  $isRead = $tool -eq [string]$target.Target.getIssueTool -and $target.Target.source
  if (-not $isRead -and $null -eq $target.Target.writeTools.$tool) { exit 0 }
  $r = Invoke-Board $project 'result' $HookRaw
  if (-not $r.ok) { Write-HookError "fábrica, post-tool-use: o board não registrou $($payload.tool_name): $($r.error)" }
  exit 0
}
if ($payload.hook_event_name -eq 'PostToolUseFailure') { exit 0 }

# Os hooks do Agent e do fim do subagente rodam em processos separados, sem ordem garantida, e cada um
# lê e grava o state.json inteiro. O trecho da inspeção roda com uma trava por sessão (mutex nomeado),
# para um não apagar o que o outro gravou. O fim do processo libera a trava.
function Enter-StateLock([string]$statePath) {
  $name = 'workcell-state-' + [IO.Path]::GetFileNameWithoutExtension($statePath)
  $lock = New-Object System.Threading.Mutex($false, $name)
  try {
    if (-not $lock.WaitOne(10000)) { Write-HookError 'fábrica, post-tool-use: a trava do estado da sessão não liberou em 10 s; segue sem ela' }
  } catch [System.Threading.AbandonedMutexException] {
    # O processo anterior terminou com a trava: ela passa para este.
  }
  return $lock
}

$paths = Get-StatePaths $project $payload.session_id
if (-not (Test-Path -LiteralPath $paths.State)) { exit 0 }
$stateLock = Enter-StateLock $paths.State
$state = Read-JsonFile $paths.State
if ($null -eq $state) { exit 0 }
$id = [string]$state.station
$station = $manifest.stations.$id
if ($null -eq $station) { exit 0 }
$inspector = [string]$station.inspector

# O id do subagente: o Agent devolve "agentId" e os eventos de dentro dele trazem "agent_id"; o
# prefixo "agent-" (o nome do transcript do subagente) não conta.
function Get-AgentId($value) {
  return ([string]$value) -replace '^agent-', ''
}

# Registra o veredito da inspeção, com o lote que o inspetor viu: conta a reprovação, para a estação
# depois de maxReturns devoluções e converte o lote aprovado para cada destino.
function Complete-Inspection([string]$verdict, [string]$batch) {
  $rejections = [int]$state.rejections
  if ($verdict -eq 'REPROVADA') { $rejections += 1 }
  $halted = $rejections -gt [int]$station.maxReturns
  $inspection = [ordered]@{ verdict = $verdict; at = (Get-NowSeconds); lote = $batch; recorded = $false }
  if ($verdict -eq 'APROVADA') {
    $converted = Get-Rendered $batch
    foreach ($key in $converted.Keys) { $inspection[$key] = $converted[$key] }
  }
  Save-State @{
    rejections = $rejections
    halted = $halted
    pendingVerdict = ''
    pendingAgentId = ''
    inspection = $inspection
  }
  if ($halted) {
    $message = "Fábrica: a inspeção da estação $id reprovou $rejections vezes. A estação para sem gravar; entregue a decisão à pessoa, com os motivos."
    Write-HookOutput (([ordered]@{ systemMessage = $message }) | ConvertTo-Json -Compress)
  }
}

# Caminhos que chegam no fim do subagente (SubagentStop) ou com o relatório dele (SubagentHandback).
if ($payload.hook_event_name -eq 'SubagentStop' -or [string]$payload.tool_name -eq 'SubagentHandback') {
  if ((Get-AgentName $payload.agent_type) -ne $inspector) { exit 0 }
  if ($payload.hook_event_name -eq 'SubagentStop') { $early = Get-Verdict ([string]$payload.last_assistant_message) }
  else { $early = Get-Verdict ([string]$payload.tool_input.message) }
  $agentId = Get-AgentId $payload.agent_id
  $current = $state.inspection
  $sameAgent = $current -and $agentId -ne '' -and [string]$current.agentId -eq $agentId
  # Inspetor em segundo plano: o Agent já voltou com o lote e o id do subagente, e o veredito chega
  # agora. Só vale o deste subagente, e só um APROVADA ou REPROVADA no começo do relatório; sem isso,
  # a inspeção continua aguardando.
  if ($sameAgent -and [string]$current.verdict -eq 'AGUARDANDO') {
    if ($early -ne '') { Complete-Inspection $early ([string]$current.lote) }
    exit 0
  }
  # O outro evento do mesmo subagente, depois do veredito, não muda nada.
  if ($sameAgent) { exit 0 }
  # Primeiro plano, ou o relatório chegou antes do PostToolUse do Agent em segundo plano: o veredito
  # fica pendente, com o id do subagente, até o PostToolUse do Agent, que traz o texto enviado. O
  # evento vazio do mesmo subagente (o SubagentStop depois do handback) não apaga o que já chegou.
  $kept = [string]$state.pendingVerdict -ne '' -and $agentId -ne '' -and [string]$state.pendingAgentId -eq $agentId
  if ($early -eq '' -and $kept) { exit 0 }
  # Sempre grava, mesmo vazio, com o instante: um APROVADA de uma chamada interrompida não pode valer
  # para a próxima inspeção.
  Save-State @{ pendingVerdict = $early; pendingAgentId = $agentId; pendingAt = (Get-NowSeconds) }
  exit 0
}

if ((Get-AgentName $payload.tool_input.subagent_type) -ne $inspector) { exit 0 }
$batch = Get-Batch ([string]$payload.tool_input.prompt)

# Em segundo plano o Agent volta logo, sem o relatório: guarda o lote e o id do subagente, e o veredito
# vem pelo SubagentStop ou pelo SubagentHandback dele. Até lá, nada é gravado.
if ([string]$payload.tool_response.status -eq 'async_launched') {
  $agentId = Get-AgentId $payload.tool_response.agentId
  $why = 'o Agent em segundo plano não devolveu o id do subagente (agentId)'
  if ($agentId -eq '') { Complete-Inspection 'SEM-VEREDITO' $batch; Write-HookError "fábrica, post-tool-use: $why"; exit 0 }
  # O relatório deste subagente chegou antes deste hook: conclui na hora.
  if ([string]$state.pendingVerdict -ne '' -and [string]$state.pendingAgentId -eq $agentId) {
    Complete-Inspection ([string]$state.pendingVerdict) $batch
    exit 0
  }
  Save-State @{
    pendingVerdict = ''
    pendingAgentId = ''
    inspection = [ordered]@{ verdict = 'AGUARDANDO'; at = (Get-NowSeconds); lote = $batch; agentId = $agentId; recorded = $false }
  }
  exit 0
}

$verdict = Get-Verdict (Get-ResponseText $payload.tool_response)
# O pendente vale se é do subagente desta chamada. Sem o id de um dos lados (versões do Claude Code
# que não o mandam), vale o do fim da mesma chamada, segundos antes; um mais velho é de outra.
$pendingAge = (Get-NowSeconds) - [long]$state.pendingAt
$responseId = Get-AgentId $payload.tool_response.agentId
$pendingId = [string]$state.pendingAgentId
$samePending = $pendingAge -le 120
if ($responseId -ne '' -and $pendingId -ne '') { $samePending = $responseId -eq $pendingId }
if ($verdict -eq '' -and $samePending) { $verdict = [string]$state.pendingVerdict }
if ($verdict -eq '') { $verdict = 'SEM-VEREDITO' }
Complete-Inspection $verdict $batch
exit 0
