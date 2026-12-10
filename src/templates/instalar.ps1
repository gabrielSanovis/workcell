__T_header__
$ErrorActionPreference = 'Stop'

$RepoUrl = '__REPO_URL__'
$Folder = Join-Path $env:USERPROFILE 'Projetos\__REPO_NAME__'
$KeyEnv = '__KEY_ENV__'
$GitDownload = 'https://git-scm.com/download/win'
# Node 24 por usuário, do zip oficial: o MSI do winget é por máquina e pede administrador (R7).
$NodeDist = 'https://nodejs.org/dist/latest-v24.x/'
$NodeDir = Join-Path $env:LOCALAPPDATA 'Programs\nodejs'

function Write-Step([string]$text) { Write-Host "`n==> $text" -ForegroundColor Cyan }
function Stop-Installer([string]$text) {
  Write-Host "`n$text" -ForegroundColor Yellow
  Read-Host '__T_pressEnter__'
  exit 1
}

function Update-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}

function Install-Git {
  if (Get-Command git -ErrorAction SilentlyContinue) { return }
  Write-Step '__T_stepGit__'
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    & winget install --id Git.Git --exact --source winget --accept-package-agreements --accept-source-agreements
    Update-Path
  }
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Start-Process $GitDownload
    Stop-Installer "__T_gitFailed__"
  }
}

# A versão principal do Node do PATH, ou 0 quando não há Node.
function Get-NodeMajor {
  try {
    $version = & node --version 2>$null
    if ($version -match '^v(\d+)\.') { return [int]$Matches[1] }
  } catch { }
  return 0
}

# O board da fábrica e a conversão do lote rodam no Node 24 ou mais novo. Sem ele, a fábrica funciona
# só para leitura: nada vai para o Jira (falha fechada).
function Install-Node {
  if ((Get-NodeMajor) -ge 24) { return }
  Write-Step '__T_stepNode__'
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $arch = 'x64'
    if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { $arch = 'arm64' }
    $sums = (Invoke-WebRequest -UseBasicParsing "${NodeDist}SHASUMS256.txt").Content
    $line = @($sums -split "`n" | Where-Object { $_ -match "node-v24\.[0-9.]+-win-$arch\.zip\s*$" })[0]
    if (-not $line) { throw "__T_nodeNotFound__" }
    $expected, $file = $line.Trim() -split '\s+'
    $zip = Join-Path $env:TEMP $file
    Invoke-WebRequest -UseBasicParsing "$NodeDist$file" -OutFile $zip
    # Confere o arquivo baixado com o SHASUMS256.txt da mesma pasta antes de extrair.
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLower() -ne $expected.ToLower()) { throw "__T_nodeHash__" }
    $tmp = Join-Path $env:TEMP "node-$([guid]::NewGuid())"
    Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
    if (Test-Path -LiteralPath $NodeDir) {
      Write-Host "__T_nodeReplacing__"
      Remove-Item -LiteralPath $NodeDir -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $NodeDir) | Out-Null
    Move-Item -LiteralPath (Join-Path $tmp ($file -replace '\.zip$', '')) -Destination $NodeDir
    Remove-Item -LiteralPath $tmp, $zip -Recurse -Force
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (@($userPath -split ';') -notcontains $NodeDir) {
      [Environment]::SetEnvironmentVariable('Path', ("$NodeDir;$userPath").TrimEnd(';'), 'User')
    }
    # O Windows monta o PATH dos processos novos como Máquina;Usuário: um Node antigo instalado por
    # máquina continua ganhando do que foi instalado aqui. Confere como o Claude Code vai ver.
    Update-Path
    if ((Get-NodeMajor) -lt 24) {
      $old = (Get-Command node -ErrorAction SilentlyContinue).Source
      Write-Host "__T_nodeOld__" -ForegroundColor Yellow
      return
    }
    Write-Host "__T_nodeDone__"
  } catch {
    Write-Host "__T_nodeFailed__" -ForegroundColor Yellow
  }
}

function Get-Project {
  if (Test-Path -LiteralPath (Join-Path $Folder '.git')) {
    Write-Step "__T_projectThere__"
    return
  }
  if ((Test-Path -LiteralPath $Folder) -and @(Get-ChildItem -LiteralPath $Folder -Force).Count -gt 0) {
    Stop-Installer "__T_folderTaken__"
  }
  Write-Step '__T_stepClone__'
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Folder) | Out-Null
  & git clone $RepoUrl $Folder
  if ($LASTEXITCODE -ne 0) {
    Stop-Installer "__T_cloneFailed__"
  }
}

function Write-LocalConfig {
  $path = Join-Path $Folder 'factory\local.yaml'
  if (Test-Path -LiteralPath $path) {
    Write-Step '__T_localExists__'
    return
  }
  $name = ''
  while ($name.Trim() -eq '') { $name = Read-Host '__T_askName__' }
  $text = "__T_localComment__`nperson: `"$($name.Trim().Replace('"', ''))`"`n__T_readerComment__`nrole: reader`n"
  [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding $false))
}

function Set-McpKey {
  if ($KeyEnv -eq '') { return }
  if ([Environment]::GetEnvironmentVariable($KeyEnv, 'User')) { return }
  Write-Step "__T_stepKey__"
  $secure = Read-Host "__T_askKey__" -AsSecureString
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  if ($plain -eq '') {
    Write-Host "__T_noKey__"
    return
  }
  [Environment]::SetEnvironmentVariable($KeyEnv, $plain, 'User')
  Write-Host "__T_keySaved__"
}

Install-Git
Install-Node
Get-Project
Write-LocalConfig
Set-McpKey

Write-Step '__T_stepDone__'
# Here-string literal: nada do que o workcell installer pôs aqui é executado; a pasta entra por Replace.
Write-Host (@'
__T_final__
'@).Replace('{PASTA}', $Folder)
Read-Host '__T_pressEnter__'
