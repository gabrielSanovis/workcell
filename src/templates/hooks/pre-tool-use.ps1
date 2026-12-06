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
  $howTo = 'Nada foi gravado. Para continuar, desligue os limites em factory/local.yaml (limits.enforce: false).'
  $minutes = [math]::Floor(((Get-NowSeconds) - [long]$state.startedAt) / 60)
  $maxMinutes = Get-Limit $id 'minutesPerRun'
  if ($null -ne $maxMinutes -and $minutes -gt $maxMinutes) {
    Deny "A estação $id passou do limite de $maxMinutes min ($minutes min). $howTo"
  }
  $spent = (Get-SessionCost $paths.Cost) - [double]$state.costAtStart
  $maxUsd = Get-Limit $id 'usdPerRun'
  if ($null -ne $maxUsd -and $spent -gt $maxUsd) {
    Deny "A estação $id passou do limite de $(Format-Usd $maxUsd) ($(Format-Usd $spent) estimados). $howTo"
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
          if ([string]$script:approved -eq '') { return "o lote aprovado não tem texto para este destino: o prompt do inspetor não trouxe o lote entre <<<LOTE e LOTE>>> ($name)" }
          return "o texto de $name não está no lote que o inspetor aprovou, convertido para este destino (copie os argumentos que record_batch devolveu, sem reescrever)"
        }
      }
      return ''
    }
    $project = [string]$script:targetProject
    if ($rule -eq 'issueKey') {
      if ([string]$value -cmatch "^$([regex]::Escape($project))-\d+$") { return '' }
      return "$name ($value) não é uma issue do projeto $project"
    }
    if ($rule -eq 'projectKey') {
      if ([string]$value -ceq $project) { return '' }
      return "$name ($value) não é o projeto $project"
    }
    return "não há regra para $name"
  }
  if ($null -ne $rule.oneOf) {
    if (@($rule.oneOf) -ccontains [string]$value) { return '' }
    return "$name ($value) tem de ser um destes: $(@($rule.oneOf) -join ', ')"
  }
  if ($null -ne $rule.json) {
    $obj = $value
    if ($obj -is [string]) {
      try { $obj = $obj | ConvertFrom-Json } catch { return "$name não é um JSON válido" }
    }
    return (Test-Args $obj $rule.json "$name.")
  }
  return "não há regra para $name"
}

# Fechado por padrão: todo argumento da escrita precisa de uma regra no adaptador.
function Test-Args($obj, $rules, [string]$prefix) {
  foreach ($p in @($obj.PSObject.Properties)) {
    $name = "$prefix$($p.Name)"
    $rule = $rules.($p.Name)
    if ($null -eq $rule) { return "o argumento $name não é previsto nas escritas da fábrica" }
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
    return "A inspeção da estação $id reprovou $($state.rejections) vezes: a estação para sem gravar. Entregue a decisão à pessoa e, para tentar de novo, comece a estação outra vez (/factory-$id)."
  }
  $verdict = [string]$state.inspection.verdict
  if ($verdict -cne 'APPROVED') {
    $why = 'ainda não passou pela inspeção'
    if ($verdict -eq 'REJECTED') { $why = 'foi REPROVADA na última inspeção' }
    if ($verdict -eq 'NO_VERDICT') { $why = "não tem veredito: o inspetor terminou sem chamar $VerdictTool" }
    if ($verdict -eq 'WAITING') {
      return "O inspetor $inspector da estação $id ainda não deu o veredito: ele roda em segundo plano. Espere o aviso de que terminou e grave depois do veredito APPROVED. Se ele terminou sem chamar $VerdictTool, chame-o de novo com o lote completo, no envelope entre <<<LOTE e LOTE>>>."
    }
    return "A saída da estação $id $why. Chame o subagente $inspector com o lote completo, no envelope entre <<<LOTE e LOTE>>>, e grave só depois do veredito APPROVED."
  }
  $renderError = [string]$state.inspection.renderError
  if ($renderError -like 'node-missing*') {
    return 'O Node não está instalado neste computador: a fábrica não converte o lote e nada é gravado. Instale o Node 24 (https://github.com/gabrielSanovis/workcell/blob/main/docs/guide.pt-BR.md), reabra o Claude Code e passe o lote pelo inspetor de novo.'
  }
  if ($renderError -ne '') {
    return "A fábrica não aceitou o lote aprovado ($renderError). Nada é gravado: corrija o lote e mande ao inspetor $inspector de novo."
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
  if ($null -eq $state) { return 'Nenhuma estação da fábrica está ativa: toda escrita no tracker passa por uma estação (por exemplo /factory-refinar), ou sobe do board uma escrita já aprovada pela inspeção.' }
  $id = [string]$state.station
  $station = $manifest.stations.$id
  if ($null -eq $station -or @($station.tools) -notcontains $tool) {
    $allowed = (@($station.tools) -join ', ')
    if ($allowed -eq '') { $allowed = 'nenhuma escrita' }
    return "A máquina $($station.machine) da estação $id não pode usar $tool. Ela pode: $allowed."
  }
  $why = Get-VerdictRefusal $state $station
  if ($why -ne '') { return $why }
  if (-not $state.inspection.recorded) {
    return "Grave primeiro o lote aprovado no board, com ${RecordBatch}: toda escrita vai ao board antes dos destinos, e as chamadas para cada destino saem de lá."
  }
  $script:approved = [string]$state.inspection.rendered.$targetName
  $why = Test-Args $toolInput $write.args ''
  if ($why -ne '') {
    return "Esta escrita não confere com o que o inspetor $($station.inspector) aprovou: $why. Use os argumentos que $RecordBatch devolveu, sem mudar o texto; para mudar o conteúdo, passe o lote pelo inspetor de novo."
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
  if ($person -eq '') { Deny 'Falta o seu nome em factory/local.yaml (person: "Seu Nome"). Ele vai no carimbo de toda escrita.' }
  $stationId = [string]$found.Write.station
  $st = $manifest.stations.$stationId
  $machine = ''
  if ($null -ne $st) { $machine = " · máquina $($st.machine)@$($st.version) · $($st.model) $($st.effort)" }
  $byBoard = (Test-BoardApproval $found $toolInput $write) -and @($found.Unpinned).Count -eq 0 -and (Request-BoardReservation $found)
  $who = "aval de $person (conversa)"
  if ($byBoard) { $who = "aval de $($found.Target.approval.by) (board)" }
  $stamp = "fábrica $($manifest.factory) · estação $stationId$machine · $who"
  if (-not (Add-Stamp $toolInput $write ([string]$target.stampFormat).Replace('{stamp}', $stamp))) {
    Deny "Esta escrita não tem texto para o carimbo ($($write.textField)). Grave o texto junto ou registre a mudança num comentário."
  }
  $item = [string]$found.Item.id
  $changed = ''
  if ($found.Item.changedAtSource) { $changed = " Atenção: a issue mudou na origem desde a última escrita da fábrica; confira antes." }
  $unpinned = ''
  if (@($found.Unpinned).Count -gt 0) { $unpinned = " A fábrica não confere $(@($found.Unpinned) -join ', ') desta chamada: confira antes." }
  $decision = 'ask'
  $reason = "Fábrica $($manifest.factory): subir $item do board.$changed$unpinned Carimbo: $stamp"
  if ($byBoard) {
    $decision = 'allow'
    $reason = "Fábrica $($manifest.factory): $item sobe com o aval do board de $($found.Target.approval.by). Carimbo: $stamp"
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
      $status = 'recusada'
      if ($res.ok) { $status = 'gravada' }
      $lines += "- $status ($($res.line.Trim())): $($res.message)"
    }
  } else {
    $lines += "- nenhuma linha foi gravada: $($r.error)"
  }
  $context = "Fábrica, board: as linhas de comando da mensagem da pessoa já foram tratadas pelo hook da fábrica; não as repita nem chame ferramenta para elas.`n" + ($lines -join "`n")
  $out = [ordered]@{ hookSpecificOutput = [ordered]@{ hookEventName = 'UserPromptSubmit'; additionalContext = $context } }
  Write-HookOutput ($out | ConvertTo-Json -Depth 5 -Compress)
}

# O board só recebe o lote da estação ativa, igual ao que o inspetor aprovou; aí não há pergunta,
# porque gravar no board local não sai do computador (Princípio II, FR-020).
function Approve-BoardBatch($state) {
  if ($null -eq $state) {
    Deny 'Nenhuma estação da fábrica está ativa: o board só recebe o lote de uma estação, depois da inspeção (por exemplo /factory-refinar).'
  }
  $id = [string]$state.station
  $station = $manifest.stations.$id
  Test-Verdict $state $station
  $sent = [string]$payload.tool_input.lote
  $body = Get-Batch $sent
  if ($body -eq '') { $body = $sent }
  if ([string]$payload.tool_input.station -ne $id) {
    Deny "A estação ativa é $id; o lote não pode ir ao board como da estação $($payload.tool_input.station)."
  }
  if ((Get-Normalized $body) -cne (Get-Normalized ([string]$state.inspection.lote))) {
    Deny "O lote enviado ao board não é o que o inspetor $($station.inspector) aprovou. Mande exatamente o lote aprovado, com as linhas <<<LOTE e LOTE>>>, ou passe o novo lote pelo inspetor."
  }
  # O PostToolUse marca recorded quando o board responde que gravou: se o board recusar o lote, as
  # escritas no destino continuam bloqueadas.
  Write-Decision 'allow' "Fábrica $($manifest.factory): o lote aprovado da estação $id vai para o board local."
}

# O veredito é do inspetor da estação ativa, de dentro do subagente, com um dos códigos e uma vez por
# inspeção (issue #37). Para mudar o resultado, a estação chama o inspetor de novo com o lote, e isso
# abre uma inspeção nova. O PostToolUse registra o código; aqui não se grava nada.
function Approve-Verdict($state) {
  if ($null -eq $state) {
    Deny 'Nenhuma estação da fábrica está ativa: o veredito é do inspetor de uma estação, chamado por ela.'
  }
  $id = [string]$state.station
  $inspector = [string]$manifest.stations.$id.inspector
  if ((Get-AgentName ([string]$payload.agent_type)) -ne $inspector -or (Get-AgentId $payload.agent_id) -eq '') {
    Deny "Só o subagente $inspector, o inspetor da estação $id, dá o veredito desta estação."
  }
  $code = [string]$payload.tool_input.code
  if ($FactoryVerdictCodes -cnotcontains $code) {
    Deny "O veredito é APPROVED ou REJECTED, e veio: $code."
  }
  $reasons = @(@($payload.tool_input.reasons) | Where-Object { ([string]$_).Trim() -ne '' })
  if ($code -ceq 'REJECTED' -and $reasons.Count -eq 0) {
    Deny 'REJECTED precisa de ao menos um motivo em reasons, um por checagem que falhou.'
  }
  if (Test-VerdictGiven $state (Get-AgentId $payload.agent_id)) {
    Deny 'Você já deu o veredito desta inspeção, e ele não muda. Termine a resposta com o texto que a ferramenta devolveu no primeiro veredito.'
  }
  Write-Decision 'allow' "Fábrica $($manifest.factory): veredito do inspetor da estação $id."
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
    Deny "A estação $active parou por reprovações da inspeção. Só a pessoa recomeça, digitando /factory-$active."
  }
  Test-Limits $state
  if ($active -ne $id) {
    Deny "A estação $active está ativa. Para trocar de estação, a pessoa digita /factory-$id."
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
    Deny "A ferramenta $tool do $($found.Target.displayName) não é uma leitura conhecida nem uma escrita da fábrica. Para gravar no $($found.Target.displayName), use as escritas da estação."
  }
  exit 0
}
$targetProject = [string]$found.Target.project

$person = [string]$localConfig['person']
if ($person -eq '' -and $null -ne $state) {
  Deny 'Falta o seu nome em factory/local.yaml (person: "Seu Nome"). Ele vai no carimbo de toda escrita.'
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
  Deny "Esta escrita não tem texto para o carimbo ($($write.textField)). Grave o texto junto ou registre a mudança num comentário."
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
    permissionDecisionReason = "Fábrica $($manifest.factory): confira o lote antes de gravar. Carimbo: $stamp"
    updatedInput = $toolInput
  }
}
# A linha de status é quem grava o custo da sessão; sem ela, o limite de US$ não vale.
if ((Test-Enforced $manifest $localConfig) -and $null -ne (Get-Limit $id 'usdPerRun') -and -not (Test-Path -LiteralPath $paths.Cost)) {
  $out.systemMessage = "Fábrica: o custo desta sessão não está sendo medido (a linha de status da fábrica não rodou), então o limite de US$ da estação $id não vale. O de tempo continua valendo."
}
Write-HookOutput ($out | ConvertTo-Json -Depth 20 -Compress)
exit 0
} catch {
  $why = $_.Exception.Message
  Write-HookError "fábrica, pre-tool-use: $why"
  # Sem a entrada lida, não dá para saber a ferramenta: recusa, porque pode ser uma escrita.
  if ($null -eq $payload -or ([string]$payload.tool_name).StartsWith('mcp__')) {
    Deny "A fábrica não conseguiu conferir esta chamada (erro no hook: $why). Nada foi gravado. Rode workcell doctor ou peça ajuda a quem configura a fábrica."
  }
  exit 0
}
