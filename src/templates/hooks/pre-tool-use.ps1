# Hook PreToolUse (e UserPromptSubmit) da fábrica: início de estação, limites, permissões da
# máquina, inspeção aprovada e carimbo. Lê só a entrada do hook, o manifest.json e o factory/local.yaml
# (contracts/hooks.md das specs 004 e 005 do workcell).

function Write-Decision([string]$decision, [string]$reason) {
  $out = [ordered]@{ hookSpecificOutput = [ordered]@{ hookEventName = 'PreToolUse'; permissionDecision = $decision; permissionDecisionReason = $reason } }
  Write-HookOutput ($out | ConvertTo-Json -Depth 5 -Compress)
  exit 0
}

function Deny([string]$reason) { Write-Decision 'deny' $reason }

# As ferramentas do board saem do manifest (Get-BoardTool), depois de lê-lo.
$RecordBatch = ''
$VerdictTool = ''

# O texto aprovado, já convertido para o destino da escrita em curso (inspection.rendered.<destino>).
$approved = ''
$targetProject = ''

function Start-Station([string]$id) {
  $station = $manifest.stations.$id
  if ($null -eq $station) { return }
  Write-JsonFile $paths.State ([ordered]@{
      station = $id; machine = [string]$station.machine; startedAt = (Get-NowSeconds)
      costAtStart = (Get-SessionCost $paths.Cost); transitioned = $false
    })
}

function Get-Limit([string]$id, [string]$key) {
  $own = $manifest.limits.stations.$id
  if ($null -ne $own -and $null -ne $own.$key) { return [double]$own.$key }
  if ($null -ne $manifest.limits.$key) { return [double]$manifest.limits.$key }
  return $null
}

function Test-Limits($state) {
  if (-not (Test-Enforced $manifest $localConfig)) { return }
  $id = [string]$state.station
  $minutes = [math]::Floor(((Get-NowSeconds) - [long]$state.startedAt) / 60)
  $maxMinutes = Get-Limit $id 'minutesPerRun'
  if ($null -ne $maxMinutes -and $minutes -gt $maxMinutes) {
    Deny (Get-Message 'hooks.limits.minutes' @{ station = $id; max = $maxMinutes; minutes = $minutes; howTo = (Get-Message 'hooks.limits.howTo') })
  }
  $spent = (Get-SessionCost $paths.Cost) - [double]$state.costAtStart
  $maxUsd = Get-Limit $id 'usdPerRun'
  if ($null -ne $maxUsd -and $spent -gt $maxUsd) {
    Deny (Get-Message 'hooks.limits.usd' @{ station = $id; max = (Format-Usd $maxUsd); spent = (Format-Usd $spent); howTo = (Get-Message 'hooks.limits.howTo') })
  }
}

# O texto está no lote que o inspetor aprovou, convertido para este destino (espaços e quebras de
# linha não contam). O modelo copia o que record_batch devolveu; texto reescrito não confere.
function Test-InBatch([string]$text) {
  $normalized = Get-Normalized $text
  return $normalized -eq '' -or ([string]$script:approved).Contains($normalized)
}

# Confere um argumento pela regra do adaptador; devolve o motivo da recusa ou ''.
function Test-Arg($value, $rule, [string]$name) {
  if ($null -eq $value -or ($value -is [string] -and $value -eq '')) { return '' }
  if ($rule -is [string]) {
    if ($rule -eq 'free') { return '' }
    if ($rule -eq 'content' -or $rule -eq 'contentList') {
      foreach ($item in @($value)) {
        if (-not (Test-InBatch ([string]$item))) {
          if ([string]$script:approved -eq '') { return (Get-Message 'hooks.arg.noBatchText' @{ name = $name }) }
          return (Get-Message 'hooks.arg.notInBatch' @{ name = $name })
        }
      }
      return ''
    }
    $project = [string]$script:targetProject
    if ($rule -eq 'issueKey') {
      if ([string]$value -cmatch "^$([regex]::Escape($project))-\d+$") { return '' }
      return (Get-Message 'hooks.arg.notIssue' @{ name = $name; value = $value; project = $project })
    }
    if ($rule -eq 'projectKey') {
      if ([string]$value -ceq $project) { return '' }
      return (Get-Message 'hooks.arg.notProject' @{ name = $name; value = $value; project = $project })
    }
    return (Get-Message 'hooks.arg.noRule' @{ name = $name })
  }
  if ($null -ne $rule.oneOf) {
    if (@($rule.oneOf) -ccontains [string]$value) { return '' }
    return (Get-Message 'hooks.arg.oneOf' @{ name = $name; value = $value; options = (@($rule.oneOf) -join ', ') })
  }
  if ($null -ne $rule.json) {
    $obj = $value
    if ($obj -is [string]) {
      try { $obj = $obj | ConvertFrom-Json } catch { return (Get-Message 'hooks.arg.invalidJson' @{ name = $name }) }
    }
    return (Test-Args $obj $rule.json "$name.")
  }
  return (Get-Message 'hooks.arg.noRule' @{ name = $name })
}

# Fechado por padrão: todo argumento da escrita precisa de uma regra no adaptador.
function Test-Args($obj, $rules, [string]$prefix) {
  foreach ($p in @($obj.PSObject.Properties)) {
    $name = "$prefix$($p.Name)"
    $rule = $rules.($p.Name)
    if ($null -eq $rule) { return (Get-Message 'hooks.arg.unexpected' @{ name = $name }) }
    $why = Test-Arg $p.Value $rule $name
    if ($why -ne '') { return $why }
  }
  return ''
}

# A última inspeção da estação aprovou o lote, e a fábrica conseguiu convertê-lo (FR-013, FR-014).
# Devolve o motivo da recusa, ou ''.
function Get-VerdictRefusal($state, $station) {
  $id = [string]$state.station
  $inspector = [string]$station.inspector
  if ($state.halted) {
    return (Get-Message 'hooks.verdict.halted' @{ station = $id; rejections = $state.rejections })
  }
  $verdict = [string]$state.inspection.verdict
  if ($verdict -cne 'APPROVED') {
    $why = Get-Message 'hooks.verdict.why.pending'
    if ($verdict -eq 'REJECTED') { $why = Get-Message 'hooks.verdict.why.rejected' }
    if ($verdict -eq 'NO_VERDICT') { $why = Get-Message 'hooks.verdict.why.noVerdict' @{ verdictTool = $VerdictTool } }
    if ($verdict -eq 'WAITING') {
      return (Get-Message 'hooks.verdict.waiting' @{ inspector = $inspector; station = $id; verdictTool = $VerdictTool })
    }
    return (Get-Message 'hooks.verdict.notApproved' @{ station = $id; why = $why; inspector = $inspector })
  }
  $renderError = [string]$state.inspection.renderError
  if ($renderError -like 'node-missing*') {
    return (Get-Message 'hooks.verdict.nodeMissing')
  }
  if ($renderError -ne '') {
    return (Get-Message 'hooks.verdict.renderError' @{ error = $renderError; inspector = $inspector })
  }
  return ''
}

function Test-Verdict($state, $station) {
  $why = Get-VerdictRefusal $state $station
  if ($why -ne '') { Deny $why }
}

# A escrita é da estação ativa: a máquina pode usar a ferramenta, o lote passou pela inspeção, já está
# no board, e o conteúdo é o aprovado (FR-013). Devolve o motivo da recusa, ou ''.
function Get-StationRefusal($state, $toolInput, $write, [string]$targetName) {
  if ($null -eq $state) { return (Get-Message 'hooks.write.noStation') }
  $id = [string]$state.station
  $station = $manifest.stations.$id
  if ($null -eq $station -or @($station.tools) -notcontains $tool) {
    $allowed = (@($station.tools) -join ', ')
    if ($allowed -eq '') { $allowed = Get-Message 'hooks.write.noWrites' }
    return (Get-Message 'hooks.write.toolNotAllowed' @{ machine = $station.machine; station = $id; tool = $tool; allowed = $allowed })
  }
  $why = Get-VerdictRefusal $state $station
  if ($why -ne '') { return $why }
  if (-not $state.inspection.recorded) {
    return (Get-Message 'hooks.write.recordFirst' @{ recordBatch = $RecordBatch })
  }
  $script:approved = [string]$state.inspection.rendered.$targetName
  $why = Test-Args $toolInput $write.args ''
  if ($why -ne '') {
    return (Get-Message 'hooks.write.mismatch' @{ inspector = $station.inspector; why = $why; recordBatch = $RecordBatch })
  }
  return ''
}

function ConvertTo-CallObject($value) {
  if ($value -is [string] -and $value -match '^\s*\{') { try { return $value | ConvertFrom-Json } catch { return $null } }
  return $value
}

# O valor esperado de um argumento da chamada guardada. As marcas que o record_batch deixa: a chave de
# um item criado no mesmo lote (o board a guardou quando a criação voltou) ou o id da transição, que
# só o destino sabe. Devolve $null quando o hook não tem como conferir.
function Resolve-CallMark([string]$expected, $ctx) {
  if ($expected -cmatch '^<chave de (.+) no \S+>$') {
    $ref = $Matches[1]
    foreach ($other in $ctx.Items) {
      if ([string]$other.ref -cne $ref -and [string]$other.id -cne $ref) { continue }
      if (@(@($other.writes) | Where-Object { [string]$_.at -eq [string]$ctx.Write.at }).Count -eq 0) { continue }
      $key = [string]$other.keys.($ctx.Target)
      if ($key -ne '') { return $key }
    }
    return $null
  }
  if ($expected -cmatch '^<[^>]*>$') { return $null }
  return $expected
}

# Os argumentos que não são texto (chaves, projeto, tipo, pai, link, transição) são os da chamada que o
# board guardou, e nenhum falta ou sobra: o aval vale só para aquele item e destino (FR-028). O que o
# hook não confere (marca ainda sem chave, id da transição) vai para $script:unpinned.
function Test-SameCall($actual, $expected, $rules, [string]$prefix, $ctx) {
  if ($null -eq $actual -or $null -eq $expected) { return $false }
  $names = @(@($actual.PSObject.Properties | ForEach-Object { $_.Name }) + @($expected.PSObject.Properties | ForEach-Object { $_.Name }) | Select-Object -Unique)
  foreach ($name in $names) {
    $a = $actual.$name
    $e = $expected.$name
    $rule = $rules.$name
    if ($null -eq $a -or $null -eq $e) { return $false }
    if ($rule -is [string] -and ($rule -eq 'content' -or $rule -eq 'contentList')) { continue }
    if ($null -ne $rule -and $rule -isnot [string] -and $null -ne $rule.json) {
      if (-not (Test-SameCall (ConvertTo-CallObject $a) (ConvertTo-CallObject $e) $rule.json "$prefix$name." $ctx)) { return $false }
      continue
    }
    $want = Resolve-CallMark ([string]$e) $ctx
    if ($null -eq $want) { $script:unpinned += @("$prefix$name"); continue }
    if ([string]$a -cne $want) { return $false }
  }
  return $true
}

# Uma escrita a subir ou pendente no board, para este destino, com o mesmo conteúdo e os mesmos
# argumentos desta chamada (contracts/hooks.md). É assim que se sobe fora da estação o que ficou no
# board. Olha todos os itens: a chave da chamada pode ser a do pai (subtarefa) ou a de um link.
# As situações abertas valem nos dois formatos do board: o 2 em inglês (to-push, pending) e o 1
# (a-subir, pendente), da fábrica antes da schemaVersion 3 (issue #53).
$OpenStatuses = @('to-push', 'pending', 'a-subir', 'pendente')
function Find-BoardWrite($toolInput, $write, [string]$targetName) {
  $itemsDir = Join-Path (Get-BoardDir) 'items'
  if (-not (Test-Path -LiteralPath $itemsDir)) { return $null }
  $items = @(Get-ChildItem -LiteralPath $itemsDir -Filter '*.json' | ForEach-Object { Read-JsonFile $_.FullName } | Where-Object { $null -ne $_ })
  foreach ($item in $items) {
    $writes = @($item.writes)
    for ($i = 0; $i -lt $writes.Count; $i++) {
      $w = $writes[$i]
      $tw = $w.targets.$targetName
      if ($null -eq $tw -or $OpenStatuses -notcontains [string]$tw.status -or [string]$tw.call.tool -ne $tool) { continue }
      $texts = @($tw.fields.PSObject.Properties | ForEach-Object { @($_.Value) } | ForEach-Object { Get-Normalized ([string]$_) })
      $script:approved = $texts -join "`n"
      if ((Test-Args $toolInput $write.args '') -ne '') { continue }
      $script:unpinned = @()
      if (Test-SameCall $toolInput $tw.call.args $write.args '' @{ Write = $w; Items = $items; Target = $targetName }) {
        return @{ Item = $item; Write = $w; Index = $i; Target = $tw; Name = $targetName; Unpinned = @($script:unpinned) }
      }
    }
  }
  return $null
}

# Os textos de conteúdo da chamada (sem o carimbo, que ainda não entrou): o aval do board prende os
# hashes deles (FR-028). Listas (rótulos) não têm hash.
function Get-ContentTexts($obj, $rules) {
  $texts = @()
  foreach ($p in @($obj.PSObject.Properties)) {
    $rule = $rules.($p.Name)
    if ($rule -eq 'content' -and [string]$p.Value -ne '') { $texts += [string]$p.Value }
    elseif ($null -ne $rule -and $rule -isnot [string] -and $null -ne $rule.json) {
      $inner = $p.Value
      if ($inner -is [string]) { try { $inner = $inner | ConvertFrom-Json } catch { continue } }
      $texts += @(Get-ContentTexts $inner $rule.json)
    }
  }
  return $texts
}

# O aval do board vale se não foi usado e cobre o texto desta chamada; senão, a pessoa confirma na conversa.
function Test-BoardApproval($found, $toolInput, $write) {
  $approval = $found.Target.approval
  if ($null -eq $approval -or $approval.used) { return $false }
  $approved = @($approval.hashes)
  foreach ($text in @(Get-ContentTexts $toolInput $write.args)) {
    if ($approved -notcontains (Get-Sha256Hex $text)) { return $false }
  }
  return $true
}

# Gasta o aval do board antes de liberar a chamada: ele libera uma chamada só, mesmo se o registro do
# resultado falhar depois. Sem conseguir gastar (sem Node, board ocupado, aval já usado), a pessoa confirma.
function Request-BoardReservation($found) {
  $json = [ordered]@{ item = [string]$found.Item.id; target = $found.Name; write = $found.Index; hashes = @($found.Target.approval.hashes) } | ConvertTo-Json -Compress
  $r = Invoke-Board $project 'reserve' $json
  return ($r.ok -and $r.reserved)
}

# Sobe do board uma escrita que já passou pela inspeção (FR-027 a FR-029): com aval do board válido,
# sem pergunta; sem ele, a pessoa confirma na conversa, como na estação. O que o hook não confere na
# chamada (o id da transição, a chave de um item que ainda não voltou) também pede a confirmação.
function Approve-BoardWrite($found, $toolInput, $write, $target) {
  $person = [string]$localConfig['person']
  if ($person -eq '') { Deny (Get-Message 'hooks.write.noPerson') }
  $stationId = [string]$found.Write.station
  $st = $manifest.stations.$stationId
  $machine = ''
  if ($null -ne $st) { $machine = " · máquina $($st.machine)@$($st.version) · $($st.model) $($st.effort)" }
  $byBoard = (Test-BoardApproval $found $toolInput $write) -and @($found.Unpinned).Count -eq 0 -and (Request-BoardReservation $found)
  $who = "aval de $person (conversa)"
  if ($byBoard) { $who = "aval de $($found.Target.approval.by) (board)" }
  $stamp = "fábrica $($manifest.factory) · estação $stationId$machine · $who"
  if (-not (Add-Stamp $toolInput $write ([string]$target.stampFormat).Replace('{stamp}', $stamp))) {
    Deny (Get-Message 'hooks.write.noStampField' @{ field = $write.textField })
  }
  $item = [string]$found.Item.id
  $notes = ''
  if ($found.Item.changedAtSource) { $notes += ' ' + (Get-Message 'hooks.board.changedAtSource') }
  if (@($found.Unpinned).Count -gt 0) { $notes += ' ' + (Get-Message 'hooks.board.unpinned' @{ args = (@($found.Unpinned) -join ', ') }) }
  $decision = 'ask'
  $reason = Get-Message 'hooks.board.ask' @{ factory = $manifest.factory; item = $item; notes = $notes; stamp = $stamp }
  if ($byBoard) {
    $decision = 'allow'
    $reason = Get-Message 'hooks.board.allow' @{ factory = $manifest.factory; item = $item; by = $found.Target.approval.by; stamp = $stamp }
  }
  $out = [ordered]@{ hookSpecificOutput = [ordered]@{ hookEventName = 'PreToolUse'; permissionDecision = $decision; permissionDecisionReason = $reason; updatedInput = $toolInput } }
  Write-HookOutput ($out | ConvertTo-Json -Depth 20 -Compress)
  exit 0
}

# Linhas de comando do board na mensagem da pessoa (aprovar, retirar o aval, informar a chave): o
# board grava, e o resultado de cada linha volta como contexto (R10). O modelo não escreve mensagens
# da pessoa; chamar o board.mjs direto pelo Bash ou editar os arquivos do board é barrado pelas
# regras permissions.deny do settings.json gerado (contracts/hooks.md fala do que elas não cobrem).
function Invoke-BoardCommands([string]$prompt) {
  if ($prompt -notmatch '(?m)^\s*(Aprovo subir|Retiro o aval de|Sincronizei à mão)\s') { return }
  $json = ([ordered]@{ prompt = $prompt; person = [string]$localConfig['person'] } | ConvertTo-Json -Compress)
  $r = Invoke-Board $project 'command' $json
  $lines = @()
  if ($r.ok) {
    foreach ($res in @($r.results)) {
      $status = Get-Message 'hooks.board.lineRefused'
      if ($res.ok) { $status = Get-Message 'hooks.board.lineRecorded' }
      $lines += "- $status ($($res.line.Trim())): $($res.message)"
    }
  } else {
    $lines += "- $(Get-Message 'hooks.board.noLineRecorded' @{ error = $r.error })"
  }
  $context = (Get-Message 'hooks.board.commandsContext') + "`n" + ($lines -join "`n")
  $out = [ordered]@{ hookSpecificOutput = [ordered]@{ hookEventName = 'UserPromptSubmit'; additionalContext = $context } }
  Write-HookOutput ($out | ConvertTo-Json -Depth 5 -Compress)
}

# O board só recebe o lote da estação ativa, igual ao que o inspetor aprovou; aí não há pergunta,
# porque gravar no board local não sai do computador (Princípio II, FR-020).
function Approve-BoardBatch($state) {
  if ($null -eq $state) {
    Deny (Get-Message 'hooks.batch.noStation')
  }
  $id = [string]$state.station
  $station = $manifest.stations.$id
  Test-Verdict $state $station
  $sent = [string]$payload.tool_input.lote
  $body = Get-Batch $sent
  if ($body -eq '') { $body = $sent }
  if ([string]$payload.tool_input.station -ne $id) {
    Deny (Get-Message 'hooks.batch.wrongStation' @{ station = $id; sent = $payload.tool_input.station })
  }
  if ((Get-Normalized $body) -cne (Get-Normalized ([string]$state.inspection.lote))) {
    Deny (Get-Message 'hooks.batch.notApproved' @{ inspector = $station.inspector })
  }
  # O PostToolUse marca recorded quando o board responde que gravou: se o board recusar o lote, as
  # escritas no destino continuam bloqueadas.
  Write-Decision 'allow' (Get-Message 'hooks.batch.allow' @{ factory = $manifest.factory; station = $id })
}

# O veredito é do inspetor da estação ativa, de dentro do subagente, com um dos códigos e uma vez por
# inspeção (issue #37). Para mudar o resultado, a estação chama o inspetor de novo com o lote, e isso
# abre uma inspeção nova. O PostToolUse registra o código; aqui não se grava nada.
function Approve-Verdict($state) {
  if ($null -eq $state) {
    Deny (Get-Message 'hooks.verdictTool.noStation')
  }
  $id = [string]$state.station
  $inspector = [string]$manifest.stations.$id.inspector
  if ((Get-AgentName ([string]$payload.agent_type)) -ne $inspector -or (Get-AgentId $payload.agent_id) -eq '') {
    Deny (Get-Message 'hooks.verdictTool.notInspector' @{ inspector = $inspector; station = $id })
  }
  $code = [string]$payload.tool_input.code
  if ($FactoryVerdictCodes -cnotcontains $code) {
    Deny (Get-Message 'hooks.verdictTool.badCode' @{ code = $code })
  }
  $reasons = @(@($payload.tool_input.reasons) | Where-Object { ([string]$_).Trim() -ne '' })
  if ($code -ceq 'REJECTED' -and $reasons.Count -eq 0) {
    Deny (Get-Message 'hooks.verdictTool.noReasons')
  }
  if (Test-VerdictGiven $state (Get-AgentId $payload.agent_id)) {
    Deny (Get-Message 'hooks.verdictTool.alreadyGiven')
  }
  Write-Decision 'allow' (Get-Message 'hooks.verdictTool.allow' @{ factory = $manifest.factory; station = $id })
}

# Acrescenta o carimbo ao campo de texto da ferramenta; devolve $false quando não há onde pôr.
function Add-Stamp($toolInput, $write, [string]$stamp) {
  $field = [string]$write.textField
  if ($field -eq '') { return $false }
  if ($write.jsonContainer) {
    $container, $leaf = $field.Split('.', 2)
    $raw = $toolInput.$container
    $isText = $raw -is [string]
    $fields = $raw
    if ($isText) { $fields = $raw | ConvertFrom-Json }
    if ($null -eq $fields -or [string]::IsNullOrEmpty([string]$fields.$leaf)) { return $false }
    $fields.$leaf = [string]$fields.$leaf + $stamp
    if ($isText) { $toolInput.$container = ($fields | ConvertTo-Json -Depth 20 -Compress) }
    return $true
  }
  $current = [string]$toolInput.$field
  if ($current -eq '') {
    $toolInput | Add-Member -NotePropertyName $field -NotePropertyValue $stamp.TrimStart() -Force
  } else {
    $toolInput.$field = $current + $stamp
  }
  return $true
}

# Erro no hook não pode deixar a escrita passar: no Claude Code, um hook que sai com código 1 não
# bloqueia a ferramenta. Tudo daqui em diante roda dentro do try; o catch, no fim, recusa a
# ferramenta do tracker (as únicas mcp__ que o matcher manda para cá) e só registra o resto.
$payload = $null
try {
$payload = Read-HookInput
if ($null -eq $payload) { exit 0 }
$project = Get-ProjectDir $payload
$manifest = Read-JsonFile (Join-Path $project '.claude/factory/manifest.json')
if ($null -eq $manifest) { exit 0 }
$RecordBatch = Get-BoardTool $manifest 'record_batch'
$VerdictTool = Get-BoardTool $manifest 'verdict'
$paths = Get-StatePaths $project $payload.session_id
$localConfig = Read-LocalConfig (Join-Path $project 'factory/local.yaml')

# Estação chamada pela pessoa com /factory-<estação>.
if ($payload.hook_event_name -eq 'UserPromptSubmit') {
  if ([string]$payload.prompt -match '^\s*/factory-([a-z0-9-]+)') { Start-Station $Matches[1] }
  Invoke-BoardCommands ([string]$payload.prompt)
  exit 0
}

$tool = [string]$payload.tool_name

$state = Read-JsonFile $paths.State

# Estação chamada pelo modelo com a ferramenta Skill. Com uma estação ativa, o modelo não zera o que
# ela acumulou: chamar a mesma estação de novo mantém o estado, e trocar de estação, ou recomeçar
# depois de parar por reprovações ou por limite, só a pessoa faz, digitando /factory-<estação>.
# O /factory (board) não é estação: segue sem começar nem zerar a estação ativa, porque o padrão
# abaixo exige o hífen depois de "factory".
if ($tool -eq 'Skill') {
  $skill = [string]$payload.tool_input.skill
  if ($skill -notmatch '^(?:[^:]+:)?factory-([a-z0-9-]+)$') { exit 0 }
  $id = $Matches[1]
  if ($null -eq $state) {
    Start-Station $id
    exit 0
  }
  $active = [string]$state.station
  if ($state.halted) {
    Deny (Get-Message 'hooks.skill.halted' @{ station = $active })
  }
  Test-Limits $state
  if ($active -ne $id) {
    Deny (Get-Message 'hooks.skill.otherActive' @{ active = $active; station = $id })
  }
  exit 0
}

if ($null -ne $state) { Test-Limits $state }

if ($tool -eq $RecordBatch) { Approve-BoardBatch $state }
if ($tool -eq $VerdictTool) { Approve-Verdict $state }

$found = Find-Target $manifest $tool
if ($null -eq $found) { exit 0 }
$write = $found.Target.writeTools.$tool
if ($null -eq $write) {
  # Fechado por padrão no servidor do destino: o que não é leitura conhecida nem escrita da fábrica
  # (uma escrita que o ENABLED_TOOLS libere depois, por exemplo) não passa.
  $server = "mcp__$($found.Target.mcpServer)__"
  if ($tool.Substring($server.Length) -notmatch [string]$found.Target.readToolPattern) {
    Deny (Get-Message 'hooks.write.unknownTool' @{ tool = $tool; target = $found.Target.displayName })
  }
  exit 0
}
$targetProject = [string]$found.Target.project

$person = [string]$localConfig['person']
if ($person -eq '' -and $null -ne $state) {
  Deny (Get-Message 'hooks.write.noPerson')
}

# A escrita é da estação ativa, ou sobe do board uma escrita já aprovada pela inspeção.
$refusal = Get-StationRefusal $state $payload.tool_input $write $found.Name
if ($refusal -ne '') {
  $fromBoard = Find-BoardWrite $payload.tool_input $write $found.Name
  if ($null -eq $fromBoard) { Deny $refusal }
  Approve-BoardWrite $fromBoard $payload.tool_input $write $found.Target
}
$id = [string]$state.station
$station = $manifest.stations.$id

$stamp = "fábrica $($manifest.factory) · estação $id · máquina $($station.machine)@$($station.version) · $($station.model) $($station.effort) · aval de $person (conversa)"
$formatted = ([string]$found.Target.stampFormat).Replace('{stamp}', $stamp)
$toolInput = $payload.tool_input
if (-not (Add-Stamp $toolInput $write $formatted)) {
  Deny (Get-Message 'hooks.write.noStampField' @{ field = $write.textField })
}
if ($tool -eq [string]$found.Target.transitionTool) {
  # Só pendente: a transição pode ser recusada na caixa de confirmação. O PostToolUse confirma.
  $state | Add-Member -NotePropertyName transitionPending -NotePropertyValue $true -Force
  Write-JsonFile $paths.State $state
}

$out = [ordered]@{
  hookSpecificOutput = [ordered]@{
    hookEventName = 'PreToolUse'
    permissionDecision = 'ask'
    permissionDecisionReason = (Get-Message 'hooks.write.ask' @{ factory = $manifest.factory; stamp = $stamp })
    updatedInput = $toolInput
  }
}
# A linha de status é quem grava o custo da sessão; sem ela, o limite de US$ não vale.
if ((Test-Enforced $manifest $localConfig) -and $null -ne (Get-Limit $id 'usdPerRun') -and -not (Test-Path -LiteralPath $paths.Cost)) {
  $out.systemMessage = Get-Message 'hooks.write.costNotMeasured' @{ station = $id }
}
Write-HookOutput ($out | ConvertTo-Json -Depth 20 -Compress)
exit 0
} catch {
  $why = $_.Exception.Message
  Write-HookError (Get-Message 'hooks.log' @{ hook = 'pre-tool-use'; message = $why })
  # Sem a entrada lida, não dá para saber a ferramenta: recusa, porque pode ser uma escrita.
  if ($null -eq $payload -or ([string]$payload.tool_name).StartsWith('mcp__')) {
    Deny (Get-Message 'hooks.write.hookError' @{ error = $why })
  }
  exit 0
}
