# Hook do inspetor (PostToolUse do subagente, SubagentStop e SubagentHandback): registra o veredito
# do inspetor da estação ativa e o lote que ele viu, já convertido para cada destino. O PreToolUse só
# deixa gravar com o último veredito APROVADA e com o mesmo texto; depois de maxReturns devoluções,
# mais uma reprovação para a estação (FR-013, contracts/hooks.md).
#
# Também roda depois das ferramentas dos destinos externos (PostToolUse e PostToolUseFailure): a
# leitura de uma issue e o resultado de cada escrita vão para o board (spec 005).
#
# O veredito pode chegar por três caminhos, conforme a versão do Claude Code: no tool_response do
# subagente, no last_assistant_message do SubagentStop ou na mensagem do SubagentHandback. Os dois
# últimos chegam antes e ficam pendentes até o PostToolUse do subagente, que traz o texto enviado.

# O texto final do subagente: string ou blocos { type, text }. Nunca o JSON inteiro: ele pode trazer
# o prompt enviado ao inspetor, que cita as duas palavras do veredito.
function Get-ResponseText($response) {
  if ($response -is [string]) { return $response }
  if ($null -eq $response) { return '' }
  $blocks = @($response.content | Where-Object { $_ -and $_.text })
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

# Leitura de issue ou escrita num destino externo (com sucesso ou falha): o board registra.
$tool = [string]$payload.tool_name
$target = Find-Target $manifest $tool
if ($null -ne $target) {
  # As outras leituras (busca, transições) não mudam o board: o Node só inicia quando precisa.
  $isRead = $tool -eq [string]$target.Target.getIssueTool -and $target.Target.source
  if (-not $isRead -and $null -eq $target.Target.writeTools.$tool) { exit 0 }
  $r = Invoke-Board $project 'result' $HookRaw
  if (-not $r.ok) { Write-HookError "fábrica, post-tool-use: o board não registrou $($payload.tool_name): $($r.error)" }
  exit 0
}
if ($payload.hook_event_name -eq 'PostToolUseFailure') { exit 0 }

$paths = Get-StatePaths $project $payload.session_id
$state = Read-JsonFile $paths.State
if ($null -eq $state) { exit 0 }
$id = [string]$state.station
$station = $manifest.stations.$id
if ($null -eq $station) { exit 0 }
$inspector = [string]$station.inspector

# Caminhos que chegam antes do fim da chamada do subagente: o veredito fica pendente.
$early = ''
if ($payload.hook_event_name -eq 'SubagentStop' -and (Get-AgentName $payload.agent_type) -eq $inspector) {
  $early = Get-Verdict ([string]$payload.last_assistant_message)
} elseif ([string]$payload.tool_name -eq 'SubagentHandback' -and (Get-AgentName $payload.agent_type) -eq $inspector) {
  $early = Get-Verdict ([string]$payload.tool_input.message)
}
if ($payload.hook_event_name -eq 'SubagentStop' -or [string]$payload.tool_name -eq 'SubagentHandback') {
  if ($early -ne '') { Save-State @{ pendingVerdict = $early } }
  exit 0
}

if ((Get-AgentName $payload.tool_input.subagent_type) -ne $inspector) { exit 0 }
$verdict = Get-Verdict (Get-ResponseText $payload.tool_response)
if ($verdict -eq '') { $verdict = [string]$state.pendingVerdict }
if ($verdict -eq '') { $verdict = 'SEM-VEREDITO' }

$rejections = [int]$state.rejections
if ($verdict -eq 'REPROVADA') { $rejections += 1 }
$halted = $rejections -gt [int]$station.maxReturns
$batch = Get-Batch ([string]$payload.tool_input.prompt)
$inspection = [ordered]@{ verdict = $verdict; at = (Get-NowSeconds); lote = $batch; recorded = $false }
if ($verdict -eq 'APROVADA') {
  $converted = Get-Rendered $batch
  foreach ($key in $converted.Keys) { $inspection[$key] = $converted[$key] }
}
Save-State @{
  rejections = $rejections
  halted = $halted
  pendingVerdict = ''
  inspection = $inspection
}

if ($halted) {
  $message = "Fábrica: a inspeção da estação $id reprovou $rejections vezes. A estação para sem gravar; entregue a decisão à pessoa, com os motivos."
  Write-HookOutput (([ordered]@{ systemMessage = $message }) | ConvertTo-Json -Compress)
}
exit 0
