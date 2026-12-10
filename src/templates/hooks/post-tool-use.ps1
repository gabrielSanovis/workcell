# Hook do inspetor (PostToolUse do Agent e da ferramenta de veredito do board, e SubagentStop do
# inspetor): registra o veredito do inspetor da estação ativa e o lote que ele viu, já convertido para
# cada destino. O PreToolUse só deixa gravar com o último veredito APPROVED e com o mesmo texto; depois
# de maxReturns devoluções, mais uma reprovação para a estação (FR-013, contracts/hooks.md).
#
# Também roda depois das ferramentas dos destinos externos (PostToolUse e PostToolUseFailure): a
# leitura de uma issue e o resultado de cada escrita vão para o board (spec 005).
#
# O veredito é um código (APPROVED ou REJECTED) que o inspetor passa a mcp__factory-board__verdict, de
# dentro do subagente: o hook lê o campo code da chamada, nunca o texto (issue #37). O lote vem do
# prompt do Agent, ligado ao veredito pelo id do subagente. Todo veredito aceito fica em state.verdicts,
# pelo id. Em primeiro plano o veredito chega antes e espera o PostToolUse do Agent; em segundo plano o
# Agent volta antes, com o lote e o id, e a inspeção fica WAITING até o veredito desse mesmo id.

# O texto final de uma ferramenta: string ou blocos { type, text }.
function Get-ResponseText($response) {
  if ($response -is [string]) { return $response }
  if ($null -eq $response) { return '' }
  # Ferramenta MCP: a resposta pode ser a lista de blocos direto, sem o { content }.
  $source = $response.content
  if ($response -is [array]) { $source = $response }
  $blocks = @($source | Where-Object { $_ -and $_.text })
  return (($blocks | ForEach-Object { [string]$_.text }) -join "`n")
}

function Save-State($values) {
  foreach ($key in $values.Keys) { $state | Add-Member -NotePropertyName $key -NotePropertyValue $values[$key] -Force }
  Write-JsonFile $paths.State $state
}

# O lote aprovado convertido para cada destino, por código (board.mjs render). Sem Node ou com
# marcação recusada, nenhuma escrita é liberada (contracts/hooks.md).
function Get-Rendered([string]$batch) {
  if ($batch.Trim() -eq '') { return @{ renderError = "missing-batch: $(Get-Message 'hooks.noBatchInPrompt')" } }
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
if ($tool -eq (Get-BoardTool $manifest 'record_batch')) {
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
  if (-not $r.ok) { Write-HookError (Get-Message 'hooks.log' @{ hook = 'post-tool-use'; message = (Get-Message 'hooks.log.boardNotRecorded' @{ tool = $payload.tool_name; error = $r.error }) }) }
  exit 0
}
if ($payload.hook_event_name -eq 'PostToolUseFailure') { exit 0 }

# Os hooks do Agent, do veredito e do fim do subagente rodam em processos separados, sem ordem
# garantida, e cada um lê e grava o state.json inteiro. O trecho da inspeção roda com uma trava por
# sessão (mutex nomeado), para um não apagar o que o outro gravou. O fim do processo libera a trava.
function Enter-StateLock([string]$statePath) {
  $name = 'workcell-state-' + [IO.Path]::GetFileNameWithoutExtension($statePath)
  $lock = New-Object System.Threading.Mutex($false, $name)
  try {
    if (-not $lock.WaitOne(10000)) { Write-HookError (Get-Message 'hooks.log' @{ hook = 'post-tool-use'; message = (Get-Message 'hooks.log.lockTimeout') }) }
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

# Guarda uma entrada num mapa do estado (state.<map>.<key>), pelo id do subagente.
function Set-StateEntry([string]$map, [string]$key, $value) {
  $current = $state.$map
  if ($null -eq $current) { $current = [pscustomobject]@{} }
  $current | Add-Member -NotePropertyName $key -NotePropertyValue $value -Force
  $state | Add-Member -NotePropertyName $map -NotePropertyValue $current -Force
}

# Registra o resultado da inspeção, com o lote que o inspetor viu e o id dele: conta a reprovação,
# para a estação depois de maxReturns devoluções e converte o lote aprovado para cada destino. O
# veredito usado fica marcado, para não valer em outra inspeção.
function Complete-Inspection([string]$verdict, [string]$batch, [string]$agentId) {
  $rejections = [int]$state.rejections
  if ($verdict -eq 'REJECTED') { $rejections += 1 }
  $halted = $rejections -gt [int]$station.maxReturns
  $inspection = [ordered]@{ verdict = $verdict; at = (Get-NowSeconds); lote = $batch; agentId = $agentId; recorded = $false }
  if ($verdict -eq 'APPROVED') {
    $converted = Get-Rendered $batch
    foreach ($key in $converted.Keys) { $inspection[$key] = $converted[$key] }
  }
  $given = Get-GivenVerdict $state $agentId
  if ($null -ne $given) { $given | Add-Member -NotePropertyName used -NotePropertyValue $true -Force }
  Save-State @{
    rejections = $rejections
    halted = $halted
    inspection = $inspection
  }
  if ($halted) {
    $message = Get-Message 'hooks.inspection.halted' @{ station = $id; rejections = $rejections }
    Write-HookOutput (([ordered]@{ systemMessage = $message }) | ConvertTo-Json -Compress)
  }
}

# O veredito: o código que o inspetor da estação passou à ferramenta do board, de dentro do subagente.
if ($tool -eq (Get-BoardTool $manifest 'verdict')) {
  if ((Get-AgentName $payload.agent_type) -ne $inspector) { exit 0 }
  $code = [string]$payload.tool_input.code
  $agentId = Get-AgentId $payload.agent_id
  if ($FactoryVerdictCodes -cnotcontains $code -or $agentId -eq '') { exit 0 }
  # Um veredito por inspeção: vale o primeiro (o PreToolUse já recusa o segundo).
  if (Test-VerdictGiven $state $agentId) { exit 0 }
  Set-StateEntry 'verdicts' $agentId ([pscustomobject]@{ code = $code; at = (Get-NowSeconds); used = $false })
  $current = $state.inspection
  # Segundo plano: o Agent já voltou com o lote e o id deste subagente.
  if ($current -and [string]$current.agentId -eq $agentId -and @('WAITING', 'NO_VERDICT') -ccontains [string]$current.verdict) {
    Complete-Inspection $code ([string]$current.lote) $agentId
    exit 0
  }
  # Primeiro plano, ou o veredito chegou antes do registro do lançamento em segundo plano: fica em
  # state.verdicts até o PostToolUse do Agent, que traz o lote.
  Write-JsonFile $paths.State $state
  exit 0
}

# O inspetor terminou. Sem ter chamado a ferramenta, a inspeção em segundo plano fica sem veredito. Se o
# fim chegar antes do registro do lançamento, fica guardado, e o hook do Agent fecha sem veredito.
if ($payload.hook_event_name -eq 'SubagentStop') {
  if ((Get-AgentName $payload.agent_type) -ne $inspector) { exit 0 }
  $agentId = Get-AgentId $payload.agent_id
  if ($agentId -eq '' -or (Test-VerdictGiven $state $agentId)) { exit 0 }
  $current = $state.inspection
  if ($current -and [string]$current.agentId -eq $agentId -and [string]$current.verdict -eq 'WAITING') {
    Complete-Inspection 'NO_VERDICT' ([string]$current.lote) $agentId
    exit 0
  }
  Set-StateEntry 'stoppedAgents' $agentId (Get-NowSeconds)
  Write-JsonFile $paths.State $state
  exit 0
}

if ((Get-AgentName $payload.tool_input.subagent_type) -ne $inspector) { exit 0 }
$batch = Get-Batch ([string]$payload.tool_input.prompt)

# Em segundo plano o Agent volta logo, sem o veredito: guarda o lote e o id do subagente, e o veredito
# vem pela ferramenta, chamada por ele. Até lá, nada é gravado.
if ([string]$payload.tool_response.status -eq 'async_launched') {
  $agentId = Get-AgentId $payload.tool_response.agentId
  $why = Get-Message 'hooks.log' @{ hook = 'post-tool-use'; message = (Get-Message 'hooks.log.noAgentId') }
  if ($agentId -eq '') { Complete-Inspection 'NO_VERDICT' $batch ''; Write-HookError $why; exit 0 }
  # O veredito deste subagente chegou antes deste hook: conclui na hora.
  $given = Get-GivenVerdict $state $agentId
  if ($null -ne $given) { Complete-Inspection ([string]$given.code) $batch $agentId; exit 0 }
  # Ele já terminou, sem veredito, antes deste hook.
  if ($null -ne $state.stoppedAgents -and $null -ne $state.stoppedAgents.$agentId) { Complete-Inspection 'NO_VERDICT' $batch $agentId; exit 0 }
  Save-State @{
    inspection = [ordered]@{ verdict = 'WAITING'; at = (Get-NowSeconds); lote = $batch; agentId = $agentId; recorded = $false }
  }
  exit 0
}

# Primeiro plano: vale o veredito do subagente desta chamada. Sem o id na resposta (versões do Claude
# Code que não o mandam), vale o mais recente ainda não usado, de até 120 s; um mais velho é de outra
# chamada. Sem veredito, a inspeção fica sem veredito: não libera e não conta como reprovação.
$agentId = Get-AgentId $payload.tool_response.agentId
$given = Get-GivenVerdict $state $agentId
if ($agentId -eq '' -and $null -ne $state.verdicts) {
  $now = Get-NowSeconds
  foreach ($entry in @($state.verdicts.PSObject.Properties)) {
    $v = $entry.Value
    if ($v.used -or ($now - [long]$v.at) -gt 120) { continue }
    if ($null -eq $given -or [long]$v.at -ge [long]$given.at) { $given = $v; $agentId = $entry.Name }
  }
}
$verdict = 'NO_VERDICT'
if ($null -ne $given -and -not $given.used) { $verdict = [string]$given.code }
Complete-Inspection $verdict $batch $agentId
exit 0
