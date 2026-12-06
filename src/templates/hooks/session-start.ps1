# Hook SessionStart da fábrica: confere se o computador está com a fábrica da main, se a variável da
# chave do servidor MCP existe, se os gerados batem com o lockfile, e avisa estação depreciada e limites
# desligados. Nunca bloqueia a sessão (FR-023, FR-024a, FR-002f, FR-034, contracts/hooks.md).
#
# Com FACTORY_DOCTOR=1 (o `workcell doctor`), imprime as checagens em JSON e não atualiza o clone.

$FactoryPaths = 'factory .claude docs/agents .mcp.json CLAUDE.md'
$MainBranch = 'main'
# Em alguns servidores git, o Git Credential Manager leva de 8 a 10 s para autenticar cada fetch (medido
# num projeto real); 15 s dá folga sem prender a sessão para sempre quando não há rede.
$FetchTimeoutSeconds = 15
$Issues = New-Object System.Collections.ArrayList
$Notes = New-Object System.Collections.ArrayList
$Doctor = $env:FACTORY_DOCTOR -eq '1'

# level: error (precisa corrigir) ou warn (só para saber); where: o arquivo ou a parte a olhar.
function Add-Issue([string]$level, [string]$code, [string]$where, [string]$message) {
  [void]$Issues.Add([ordered]@{ level = $level; code = $code; where = $where; message = $message })
}

# git com tempo máximo e sem pedir credencial: o início da sessão não pode ficar esperando.
function Invoke-Git([string]$arguments, [int]$timeoutMs = 5000) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = 'git'
  $info.Arguments = $arguments
  $info.WorkingDirectory = $project
  $info.UseShellExecute = $false
  $info.RedirectStandardOutput = $true
  $info.RedirectStandardError = $true
  $info.CreateNoWindow = $true
  $info.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
  $info.EnvironmentVariables['GCM_INTERACTIVE'] = 'never'
  try { $process = [System.Diagnostics.Process]::Start($info) } catch { return $null }
  $out = $process.StandardOutput.ReadToEndAsync()
  $err = $process.StandardError.ReadToEndAsync()
  if (-not $process.WaitForExit($timeoutMs)) {
    try { $process.Kill() } catch { }
    return $null
  }
  $process.WaitForExit()
  return @{ Code = $process.ExitCode; Out = $out.Result.Trim(); Err = $err.Result.Trim() }
}

function Test-GitOk($result) { return $null -ne $result -and $result.Code -eq 0 }

# Clone atrás da main nos caminhos da fábrica (R9). Quem usa o clone do instalador (role: reader)
# recebe a atualização só se a árvore estiver limpa; os demais são avisados.
function Test-UpToDate {
  if (-not (Test-GitOk (Invoke-Git 'rev-parse --is-inside-work-tree'))) { return }
  if (-not (Test-GitOk (Invoke-Git 'remote get-url origin'))) { return }
  $fetch = Invoke-Git "fetch --quiet origin $MainBranch" ($FetchTimeoutSeconds * 1000)
  if (-not (Test-GitOk $fetch)) {
    $relogin = 'Rode git fetch uma vez no terminal desta pasta para entrar de novo (o navegador abre) e reabra a sessão.'
    if ($null -eq $fetch) {
      Add-Issue 'warn' 'offline' 'git' "O git não respondeu em $FetchTimeoutSeconds s: sem rede, ou o login do git expirou. $relogin A sessão segue com a fábrica deste computador."
    } elseif ($fetch.Err -match 'Cannot prompt|could not read (Username|Password)|Authentication failed|terminal prompts disabled') {
      Add-Issue 'warn' 'git-not-logged-in' 'git' "O git não tem um login válido para o repositório, então não deu para conferir se a fábrica está igual à $MainBranch. $relogin"
    } else {
      Add-Issue 'warn' 'offline' 'git' "Não deu para conferir se a fábrica está igual à $MainBranch (sem rede ou sem acesso ao repositório). A sessão segue com a fábrica deste computador."
    }
    return
  }
  $behind = Invoke-Git "rev-list --count HEAD..origin/$MainBranch -- $FactoryPaths"
  if (-not (Test-GitOk $behind) -or [int]$behind.Out -eq 0) { return }
  $count = [int]$behind.Out
  if ($localConfig['role'] -ne 'reader') {
    Add-Issue 'error' 'factory-outdated' 'git' "A fábrica deste clone está $count commit(s) atrás da $MainBranch. Atualize da $MainBranch (git pull ou merge) e reabra a sessão."
    return
  }
  $dirty = Invoke-Git 'status --porcelain'
  $branch = Invoke-Git 'rev-parse --abbrev-ref HEAD'
  if (-not (Test-GitOk $dirty) -or $dirty.Out -ne '' -or $branch.Out -ne $MainBranch) {
    Add-Issue 'error' 'local-changes' 'git' "A fábrica está $count commit(s) atrás da $MainBranch, mas este computador tem mudanças locais (ou não está na $MainBranch). Nada foi atualizado, para não misturar nem descartar. Peça ajuda a quem configura a fábrica."
    return
  }
  if ($Doctor) {
    Add-Issue 'error' 'factory-outdated' 'git' "A fábrica deste clone está $count commit(s) atrás da $MainBranch. A próxima sessão atualiza sozinha."
    return
  }
  if (Test-GitOk (Invoke-Git "pull --ff-only --quiet origin $MainBranch" 30000)) {
    [void]$Notes.Add("fábrica atualizada da $MainBranch ($count commit(s)); reabra a sessão para usar a versão nova")
  } else {
    Add-Issue 'error' 'update-failed' 'git' "A fábrica está $count commit(s) atrás da $MainBranch e a atualização falhou. Peça ajuda a quem configura a fábrica."
  }
}

# sha256 do texto com fim de linha \n, igual ao do lockfile (o BOM conta, como no motor).
function Get-TextHash([string]$path) {
  $text = [Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($path)) -replace "`r`n?", "`n"
  $hash = $Sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($text))
  return -join ($hash | ForEach-Object { $_.ToString('x2') })
}

function Test-Lockfile {
  $lock = Read-JsonFile (Join-Path $project 'factory/factory.lock.json')
  if ($null -eq $lock) {
    Add-Issue 'error' 'missing-lockfile' 'factory/factory.lock.json' 'Falta factory/factory.lock.json: rode workcell apply e commite o resultado.'
    return
  }
  $expected = [ordered]@{}
  foreach ($p in $lock.generated.PSObject.Properties) { $expected[$p.Name] = [string]$p.Value }
  foreach ($pack in $lock.packs.PSObject.Properties) {
    foreach ($p in $pack.Value.files.PSObject.Properties) { $expected[".claude/skills/$($p.Name)"] = [string]$p.Value }
  }
  $differ = New-Object System.Collections.ArrayList
  foreach ($path in $expected.Keys) {
    $full = Join-Path $project $path
    if (-not (Test-Path -LiteralPath $full) -or (Get-TextHash $full) -ne $expected[$path]) { [void]$differ.Add($path) }
  }
  if ($differ.Count -eq 0) { return }
  $shown = ($differ | Select-Object -First 3) -join ', '
  if ($differ.Count -gt 3) { $shown += " e mais $($differ.Count - 3)" }
  Add-Issue 'error' 'generated-mismatch' 'factory/factory.lock.json' "Arquivos da fábrica diferentes do lockfile: $shown. Não edite os gerados: desfaça a mudança (git checkout -- <arquivo>) ou peça a quem configura para rodar workcell apply."
}

# Só a linha de status da fábrica grava o custo da sessão. Se o projeto tem outra, o limite de US$
# não vale (o de tempo continua).
function Test-CostMeasured {
  if (-not (Test-Enforced $manifest $localConfig) -or $null -eq $manifest.limits.usdPerRun) { return }
  $settings = $null
  try { $settings = Read-JsonFile (Join-Path $project '.claude/settings.json') } catch { }
  $command = [string]$settings.statusLine.command
  if ($command -notmatch [regex]::Escape('.claude/factory/statusline.ps1')) {
    Add-Issue 'warn' 'cost-not-measured' '.claude/settings.json' 'A linha de status deste projeto não é a da fábrica, então o custo das estações não é medido e o limite de US$ não vale (o de tempo continua). Para medir, a linha de status do projeto precisa chamar .claude/factory/statusline.ps1.'
  }
}

# Outro servidor MCP apontando para o mesmo tracker fica fora dos hooks da fábrica (o matcher só
# vê o servidor configurado): as escritas por ele saem sem estação, inspeção nem carimbo.
function Test-OtherTrackerServers {
  foreach ($t in @($manifest.targets.PSObject.Properties)) { Test-OtherServers $t.Value }
}

function Test-OtherServers($target) {
  $url = [string]$target.mcpUrl
  if ($url -eq '') { return }
  $sources = @(@{ where = '.mcp.json'; path = (Join-Path $project '.mcp.json') }, @{ where = '~/.claude.json'; path = (Join-Path $HOME '.claude.json') })
  foreach ($source in $sources) {
    $config = $null
    try { $config = Read-JsonFile $source.path } catch { continue }
    if ($null -eq $config) { continue }
    $servers = @($config.mcpServers) + @($config.projects.PSObject.Properties | ForEach-Object { $_.Value.mcpServers })
    foreach ($group in $servers) {
      if ($null -eq $group) { continue }
      foreach ($s in $group.PSObject.Properties) {
        if ($s.Name -ne [string]$target.mcpServer -and [string]$s.Value.url -eq $url) {
          Add-Issue 'warn' 'other-tracker-server' $source.where "O servidor MCP $($s.Name), em $($source.where), aponta para o mesmo tracker que $($target.mcpServer). As escritas por ele não passam pela fábrica (sem estação, inspeção nem carimbo); remova-o ou use só $($target.mcpServer)."
        }
      }
    }
  }
}

# Node 24 ou mais novo: o board e a conversão do lote rodam nele (spec 005, R7). Sem ele, nada vai a
# destino externo (falha fechada), e a sessão avisa como instalar.
function Test-Node {
  $howTo = 'Rode o instalador da fábrica de novo (ele instala o Node 24 na sua pasta, sem administrador) ou peça a quem configura, e reabra o Claude Code.'
  $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $node) {
    Add-Issue 'warn' 'node-missing' 'computador' "O Node não está instalado: o board da fábrica (/factory) não abre e as estações não gravam nada. $howTo"
    return
  }
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $node.Source
  $info.Arguments = '--version'
  $info.UseShellExecute = $false
  $info.RedirectStandardOutput = $true
  $info.CreateNoWindow = $true
  $version = ''
  try {
    $process = [System.Diagnostics.Process]::Start($info)
    $version = $process.StandardOutput.ReadToEnd().Trim()
    $process.WaitForExit(5000) | Out-Null
  } catch { $version = '' }
  if ($version -match '^v(\d+)\.' -and [int]$Matches[1] -lt 24) {
    Add-Issue 'warn' 'node-outdated' 'computador' "O Node deste computador é o $version; a fábrica precisa do 24 ou mais novo para o board e as estações. $howTo"
  }
}

# Board num formato mais novo do que o bundle desta fábrica conhece: ele abre só para leitura. O
# maxFormat é o formato mais novo que o bundle lê e grava; um manifest anterior a ele só tem o format.
function Test-Board {
  $info = $null
  try { $info = Read-JsonFile (Join-Path (Get-BoardDir) 'board.json') } catch { $info = $null }
  $known = if ($null -ne $manifest.board.maxFormat) { [int]$manifest.board.maxFormat } else { [int]$manifest.board.format }
  if ($null -ne $info -and [int]$info.format -gt $known) {
    Add-Issue 'warn' 'board-outdated' 'board local' "O board deste computador está no formato $($info.format), gravado por um workcell mais novo que o desta branch (outra branch ou a main já migrada); aqui ele abre só para leitura. Traga para esta branch a versão nova da fábrica (merge ou git pull) e reabra o Claude Code."
  }
}

# Cada destino precisa do servidor MCP dele configurado: sem ele, nada sobe e a leitura da origem falha.
function Test-TargetServers {
  $known = @{}
  foreach ($path in @((Join-Path $project '.mcp.json'), (Join-Path $HOME '.claude.json'))) {
    $config = $null
    try { $config = Read-JsonFile $path } catch { continue }
    if ($null -eq $config) { continue }
    $groups = @($config.mcpServers) + @($config.projects.PSObject.Properties | ForEach-Object { $_.Value.mcpServers })
    foreach ($group in $groups) { if ($null -ne $group) { foreach ($s in $group.PSObject.Properties) { $known[$s.Name] = $true } } }
  }
  foreach ($t in @($manifest.targets.PSObject.Properties)) {
    $server = [string]$t.Value.mcpServer
    if (-not $known.ContainsKey($server)) {
      Add-Issue 'warn' 'target-without-server' '.mcp.json' "O destino $($t.Name) usa o servidor MCP $server, que não está configurado neste computador nem no .mcp.json: nada sobe para lá e as issues não são lidas. Peça a quem configura."
    }
  }
}

function Test-Environment {
  $keyEnv = [string]$manifest.keyEnv
  if ($keyEnv -ne '' -and [string]::IsNullOrEmpty([Environment]::GetEnvironmentVariable($keyEnv))) {
    Add-Issue 'error' 'key-env-unset' 'variáveis de ambiente' "A variável $keyEnv não está definida: o servidor MCP do tracker não vai autenticar. Defina-a nas variáveis de ambiente do usuário (peça o valor a quem configura) e reabra o Claude Code."
  }
  Test-Node
  Test-Board
  Test-TargetServers
  if ([string]$localConfig['person'] -eq '') {
    Add-Issue 'error' 'missing-name' 'factory/local.yaml' 'Falta o seu nome em factory/local.yaml (person: "Seu Nome"). Ele vai no carimbo de toda escrita; sem ele, nada é gravado no tracker.'
  }
  if (-not (Test-Enforced $manifest $localConfig)) {
    Add-Issue 'warn' 'limits-disabled' 'factory/local.yaml' 'Os limites de tempo e custo estão desligados neste computador. O consumo continua medido e aparece ao fim de cada estação.'
  }
  Test-CostMeasured
  Test-OtherTrackerServers
  foreach ($d in @($manifest.deprecated)) {
    if ($null -eq $d) { continue }
    $message = "A estação $($d.station) está depreciada desde $($d.since) e sai em $($d.removedIn)"
    if ($d.replacedBy) { $message += "; use $($d.replacedBy)" }
    Add-Issue 'warn' 'deprecated-station' '.claude/factory/manifest.json' "$message. $($d.reason)"
  }
}

$payload = Read-HookInput
$project = Get-ProjectDir $payload
$manifest = Read-JsonFile (Join-Path $project '.claude/factory/manifest.json')
if ($null -eq $manifest) { exit 0 }
$localConfig = Read-LocalConfig (Join-Path $project 'factory/local.yaml')
$Sha = [System.Security.Cryptography.HashAlgorithm]::Create('SHA256')

Test-UpToDate
Test-Lockfile
Test-Environment

if ($Doctor) {
  Write-HookOutput (([ordered]@{ factory = $manifest.factory; checks = @($Issues); notes = @($Notes) }) | ConvertTo-Json -Depth 5 -Compress)
  exit 0
}

$head = "Fábrica $($manifest.factory) (preset $($manifest.preset.name)@$($manifest.preset.version))"
$lines = @($Notes | ForEach-Object { "- $_" }) + @($Issues | ForEach-Object { "- $($_.message)" })
if ($Issues.Count -eq 0) {
  $summary = "${head}: pronta."
  if ($Notes.Count -gt 0) { $summary = "${head}: $($Notes -join '; ')." }
  $context = $summary
} else {
  $summary = "${head}: $($Issues.Count) aviso(s).`n$($lines -join "`n")"
  $context = $summary
  if (@($Issues | Where-Object { $_.code -eq 'missing-name' }).Count -gt 0) {
    $context += "`nPergunte o nome da pessoa e grave em factory/local.yaml a linha person: `"Nome`" (o arquivo fica fora do git)."
  }
}
$out = [ordered]@{
  systemMessage = $summary
  hookSpecificOutput = [ordered]@{ hookEventName = 'SessionStart'; additionalContext = $context }
}
Write-HookOutput ($out | ConvertTo-Json -Depth 5 -Compress)
exit 0
