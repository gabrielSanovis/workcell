# Funções comuns aos hooks da fábrica. O workcell apply cola este trecho no início de cada script.
# Compatível com o Windows PowerShell 5.1: sem ??, sem ternário, sem ConvertFrom-Json -AsHashtable.
# Os contratos citados nos hooks (contracts/hooks.md, FR-*, R*) estão nas specs do workcell:
# https://github.com/gabrielSanovis/workcell/tree/main/docs/specs
$ErrorActionPreference = 'Stop'
$FactoryUtf8 = New-Object System.Text.UTF8Encoding $false

$HookRaw = ''

# Reserva para quando o manifest não tem o texto: ilegível (um merge ruim, por exemplo), ausente ou
# antigo. Só o que a pessoa precisa ver mesmo assim, nos dois idiomas, porque sem o manifest não se
# sabe o da fábrica: a recusa que manda rodar o workcell doctor, o registro de erro e o valor em US$.
$FactoryFallbackMessages = @{
  'hooks.write.hookError' = 'The factory could not check this call (hook error: {error}). Nothing was written. Run workcell doctor. / A fábrica não conseguiu conferir esta chamada (erro no hook: {error}). Nada foi gravado. Rode workcell doctor.'
  'hooks.log' = 'workcell, {hook}: {message}'
  'hooks.usd' = 'US$ {value}'
}

# Uma mensagem do hook pela chave, no idioma da fábrica: o workcell apply grava os textos em
# manifest.messages, e aqui só se troca cada {nome} pelo valor de mesmo nome (sem lógica de idioma).
# Sem o texto nem reserva, devolve a chave com os valores; nunca falha, porque roda também dentro do
# catch que recusa a escrita.
function Get-Message([string]$key, [hashtable]$params = @{}) {
  try {
    $template = $null
    if ($null -ne $manifest -and $null -ne $manifest.messages) { $template = $manifest.messages.$key }
    if ($null -eq $template) { $template = $FactoryFallbackMessages[$key] }
    if ($null -eq $template) {
      $values = @($params.Keys | Sort-Object | ForEach-Object { "$_=$($params[$_])" })
      if ($values.Count -eq 0) { return $key }
      return "$key ($($values -join ', '))"
    }
    $template = [string]$template
    # Caminho quente (spec 005, R5): a closure cria um módulo dinâmico, lento no PowerShell 5.1.
    if ($params.Count -eq 0 -or -not $template.Contains('{')) { return $template }
    $fill = {
      param($m)
      $name = $m.Groups[1].Value
      if ($params.ContainsKey($name)) { return [string]$params[$name] }
      return $m.Value
    }.GetNewClosure()
    $evaluator = [System.Text.RegularExpressions.MatchEvaluator] $fill
    return [regex]::Replace($template, '\{(\w+)\}', $evaluator)
  } catch {
    return $key
  }
}

# A entrada fica também em $HookRaw: o board recebe o JSON como veio, sem passar pelo ConvertTo-Json.
function Read-HookInput {
  $reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $FactoryUtf8)
  $raw = $reader.ReadToEnd()
  $script:HookRaw = $raw
  if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
  return $raw | ConvertFrom-Json
}

# O board deste computador (fora do repositório, FR-001), como o board.mjs o abre.
function Get-BoardDir {
  $base = $env:LOCALAPPDATA
  if ([string]::IsNullOrEmpty($base)) { $base = Join-Path $HOME 'AppData/Local' }
  return Join-Path $base "workcell/boards/$($manifest.board.dir)"
}

# O destino externo de uma ferramenta MCP, pelo prefixo mcp__<servidor>__ (manifest v2).
function Find-Target($manifest, [string]$tool) {
  foreach ($t in @($manifest.targets.PSObject.Properties)) {
    if ($tool.StartsWith("mcp__$($t.Value.mcpServer)__")) { return @{ Name = $t.Name; Target = $t.Value } }
  }
  return $null
}

# Roda um comando do bundle do board (.claude/factory/board.mjs) com o JSON na entrada e devolve a
# saída já lida. O Node entra só fora do caminho quente (spec 005, R5). Sem Node, devolve o erro.
function Invoke-Board([string]$project, [string]$command, [string]$json) {
  $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $node) { return [pscustomobject]@{ ok = $false; error = "node-missing: $(Get-Message 'hooks.nodeMissing')" } }
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $node.Source
  $psi.Arguments = "`"$(Join-Path $project '.claude/factory/board.mjs')`" $command"
  $psi.WorkingDirectory = $project
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = $FactoryUtf8
  $psi.StandardErrorEncoding = $FactoryUtf8
  $psi.EnvironmentVariables['CLAUDE_PROJECT_DIR'] = $project
  $process = [System.Diagnostics.Process]::Start($psi)
  $errors = $process.StandardError.ReadToEndAsync()
  $bytes = $FactoryUtf8.GetBytes($json)
  $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
  $process.StandardInput.Close()
  $out = $process.StandardOutput.ReadToEnd()
  $process.WaitForExit()
  $parsed = $null
  try { $parsed = $out | ConvertFrom-Json } catch { $parsed = $null }
  if ($null -eq $parsed) { return [pscustomobject]@{ ok = $false; error = "board-failed: $($errors.Result.Trim())" } }
  return $parsed
}

function Write-HookOutput([string]$text) {
  $bytes = $FactoryUtf8.GetBytes($text)
  $stream = [Console]::OpenStandardOutput()
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Flush()
}

# Erro para o log do Claude Code, em UTF-8 como a saída (o padrão do console estragaria os acentos).
function Write-HookError([string]$text) {
  $bytes = $FactoryUtf8.GetBytes("$text`n")
  $stream = [Console]::OpenStandardError()
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Flush()
}

function Get-ProjectDir($payload) {
  if ($env:CLAUDE_PROJECT_DIR) { return $env:CLAUDE_PROJECT_DIR }
  if ($payload -and $payload.workspace -and $payload.workspace.project_dir) { return [string]$payload.workspace.project_dir }
  if ($payload -and $payload.cwd) { return [string]$payload.cwd }
  return (Get-Location).Path
}

function Read-JsonFile([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return $null }
  return [IO.File]::ReadAllText($path, $FactoryUtf8) | ConvertFrom-Json
}

function Write-JsonFile([string]$path, $value) {
  $dir = Split-Path -Parent $path
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  [IO.File]::WriteAllText($path, ($value | ConvertTo-Json -Depth 20 -Compress), $FactoryUtf8)
}

# factory/local.yaml lido por linha: "chave: valor" e um nível de recuo ("limits:" e "  enforce:").
function Read-LocalConfig([string]$path) {
  $result = @{}
  if (-not (Test-Path -LiteralPath $path)) { return $result }
  $parent = ''
  foreach ($line in [IO.File]::ReadAllLines($path, $FactoryUtf8)) {
    if ($line -match '^\s*(#.*)?$') { continue }
    if ($line -notmatch '^(\s*)([A-Za-z_][A-Za-z0-9_]*):\s*(.*?)\s*$') { continue }
    $indent = $Matches[1].Length
    $key = $Matches[2]
    # Entre aspas, # é parte do valor; sem aspas, começa um comentário.
    $value = $Matches[3]
    if ($value -match '^"([^"]*)"') { $value = $Matches[1] }
    elseif ($value -match "^'([^']*)'") { $value = $Matches[1] }
    else { $value = $value -replace '\s+#.*$', '' }
    if ($indent -eq 0) {
      $parent = $key
      if ($value -ne '') { $result[$key] = $value }
    } else {
      $result["$parent.$key"] = $value
    }
  }
  return $result
}

# Aplicação dos limites: factory/local.yaml > variável citada em enforce.env > padrão (R4).
function Test-Enforced($manifest, $localConfig) {
  $local = $localConfig['limits.enforce']
  if ($local -eq 'true') { return $true }
  if ($local -eq 'false') { return $false }
  $envName = [string]$manifest.enforce.env
  if ($envName) {
    $value = [Environment]::GetEnvironmentVariable($envName)
    if ($value -eq 'true') { return $true }
    if ($value -eq 'false') { return $false }
  }
  return [bool]$manifest.enforce.default
}

function Get-StatePaths([string]$project, $sessionId) {
  $session = ([string]$sessionId) -replace '[^A-Za-z0-9_-]', '_'
  if ($session -eq '') { $session = 'sem-sessao' }
  $dir = Join-Path $project '.claude/factory/state'
  return @{ State = (Join-Path $dir "$session.json"); Cost = (Join-Path $dir "$session.cost.json") }
}

function Get-SessionCost([string]$costPath) {
  $cost = Read-JsonFile $costPath
  if ($null -eq $cost -or $null -eq $cost.usd) { return [double]0 }
  return [double]$cost.usd
}

function Format-Usd([double]$value) {
  return Get-Message 'hooks.usd' @{ value = $value.ToString('0.00', [Globalization.CultureInfo]::InvariantCulture) }
}

function Get-NowSeconds { return [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() }

# sha256 do texto normalizado em UTF-8, hexadecimal minúsculo: o mesmo do lote/normalize.ts, que o
# aval do board guarda (contracts/lote.md#identidade-do-texto).
function Get-Sha256Hex([string]$text) {
  # HashAlgorithm::Create, e não o nome da classe direto: o nome com dígitos parece token para a
  # conferência de segredos do workcell apply.
  $sha = [System.Security.Cryptography.HashAlgorithm]::Create('SHA256')
  try { $bytes = $sha.ComputeHash($FactoryUtf8.GetBytes((Get-Normalized $text))) } finally { $sha.Dispose() }
  return (($bytes | ForEach-Object { $_.ToString('x2') }) -join '')
}

# Os códigos que o inspetor passa à ferramenta de veredito do board (issue #37). Os outros estados da
# inspeção: WAITING (o inspetor em segundo plano ainda não deu o veredito) e NO_VERDICT (terminou sem dar).
$FactoryVerdictCodes = @('APPROVED', 'REJECTED')

# O tipo do subagente sem o prefixo do plugin ("plugin:factory-inspetor-x").
function Get-AgentName([string]$name) {
  return $name -replace '^[^:]+:', ''
}

# O id do subagente: o Agent devolve "agentId" e os eventos de dentro dele trazem "agent_id"; o
# prefixo "agent-" (o nome do transcript do subagente) não conta.
function Get-AgentId($value) {
  return ([string]$value) -replace '^agent-', ''
}

# Uma ferramenta do board pelo nome do servidor no manifest, nunca escrito à mão no hook.
function Get-BoardTool($manifest, [string]$name) {
  return "mcp__$($manifest.board.server)__$name"
}

# O veredito que o subagente deu nesta corrida da estação, ou $null. Todo veredito aceito fica em
# state.verdicts, pelo id do subagente ({ code, at, used }), até a estação começar de novo: um
# veredito pendente não some quando outro inspetor dá o dele.
function Get-GivenVerdict($state, [string]$agentId) {
  if ($null -eq $state -or $agentId -eq '' -or $null -eq $state.verdicts) { return $null }
  return $state.verdicts.$agentId
}

# Um veredito por inspeção (cada chamada do inspetor é um subagente com id próprio).
function Test-VerdictGiven($state, [string]$agentId) {
  return $null -ne (Get-GivenVerdict $state $agentId)
}

# O lote: só o que vem entre <<<LOTE e LOTE>>>. O resto (a issue original, no prompt do inspetor)
# é contexto e não conta como texto aprovado.
function Get-Batch([string]$text) {
  $found = [regex]::Matches($text, '<<<LOTE\s*([\s\S]*?)\s*LOTE>>>')
  # Dois lotes no mesmo texto: devolve o texto todo, que o board recusa (mais de um <<<LOTE), como o
  # parser faz com o lote da estação. Juntar os dois aprovaria o que o board não grava.
  if ($found.Count -gt 1) { return $text }
  return (($found | ForEach-Object { $_.Groups[1].Value }) -join "`n")
}

# Texto para comparar o que foi gravado com o que o inspetor viu: espaços e quebras de linha
# viram um espaço só, para que quebra de linha ou recuo diferente não conte como mudança.
function Get-Normalized([string]$text) {
  return ($text -replace '\s+', ' ').Trim()
}
