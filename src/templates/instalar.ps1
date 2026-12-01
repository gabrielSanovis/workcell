# Instalador de primeiro acesso da fábrica __FACTORY__ (FR-024, research R10).
# Rode uma vez por computador: botão direito > "Executar com o PowerShell", ou
#   powershell -ExecutionPolicy Bypass -File instalar-__FACTORY__.ps1
# Não tem segredo nenhum: o login é no navegador, pelo Git Credential Manager.
# Compatível com o Windows PowerShell 5.1.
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
  Read-Host 'Pressione Enter para fechar'
  exit 1
}

function Update-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}

function Install-Git {
  if (Get-Command git -ErrorAction SilentlyContinue) { return }
  Write-Step 'Instalando o Git for Windows (uma vez só)'
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if ($winget) {
    & winget install --id Git.Git --exact --source winget --accept-package-agreements --accept-source-agreements
    Update-Path
  }
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Start-Process $GitDownload
    Stop-Installer "Não deu para instalar o Git sozinho (o winget falhou ou está bloqueado). Baixe e instale pela página que abriu ($GitDownload), com as opções padrão, e rode este instalador de novo."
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
  Write-Step 'Instalando o Node 24 na sua pasta de usuário (sem administrador)'
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $arch = 'x64'
    if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { $arch = 'arm64' }
    $sums = (Invoke-WebRequest -UseBasicParsing "${NodeDist}SHASUMS256.txt").Content
    $line = @($sums -split "`n" | Where-Object { $_ -match "node-v24\.[0-9.]+-win-$arch\.zip\s*$" })[0]
    if (-not $line) { throw "não achei o Node 24 para Windows $arch em $NodeDist" }
    $expected, $file = $line.Trim() -split '\s+'
    $zip = Join-Path $env:TEMP $file
    Invoke-WebRequest -UseBasicParsing "$NodeDist$file" -OutFile $zip
    # Confere o arquivo baixado com o SHASUMS256.txt da mesma pasta antes de extrair.
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLower() -ne $expected.ToLower()) { throw "o $file baixado não confere com o SHASUMS256.txt" }
    $tmp = Join-Path $env:TEMP "node-$([guid]::NewGuid())"
    Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
    if (Test-Path -LiteralPath $NodeDir) {
      Write-Host "Trocando o Node que já estava em $NodeDir pelo Node 24."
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
      Write-Host ("O Node 24 foi instalado em $NodeDir, mas o Node que o Windows acha primeiro é outro ($old), mais antigo. " +
        "Peça a quem tem administrador para atualizar ou remover esse Node; até lá o board da fábrica não abre.") -ForegroundColor Yellow
      return
    }
    Write-Host "Node $(& node --version) instalado em $NodeDir."
  } catch {
    Write-Host ("Não deu para instalar o Node sozinho ($($_.Exception.Message)). Sem ele, o board da fábrica não abre e nada vai para o Jira. " +
      "Peça a quem tem administrador para rodar: winget install --id OpenJS.NodeJS.24 -e  e reabra o Claude Code.") -ForegroundColor Yellow
  }
}

function Get-Project {
  if (Test-Path -LiteralPath (Join-Path $Folder '.git')) {
    Write-Step "O projeto já está em $Folder"
    return
  }
  if ((Test-Path -LiteralPath $Folder) -and @(Get-ChildItem -LiteralPath $Folder -Force).Count -gt 0) {
    Stop-Installer "A pasta $Folder já existe e não é o projeto. Mova ou renomeie a pasta e rode o instalador de novo."
  }
  Write-Step 'Baixando o projeto. Se o navegador abrir, entre com a sua conta do servidor git.'
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Folder) | Out-Null
  & git clone $RepoUrl $Folder
  if ($LASTEXITCODE -ne 0) {
    Stop-Installer ("Não deu para baixar o projeto. O mais comum é a sua conta no servidor git não ter acesso ao código " +
      "(é preciso permissão de leitura no repositório; alguns planos de acesso não permitem clonar). " +
      "Peça a quem configura a fábrica e rode o instalador de novo.")
  }
}

function Write-LocalConfig {
  $path = Join-Path $Folder 'factory\local.yaml'
  if (Test-Path -LiteralPath $path) {
    Write-Step 'factory/local.yaml já existe; mantido como está'
    return
  }
  $name = ''
  while ($name.Trim() -eq '') { $name = Read-Host 'Seu nome, como vai aparecer no carimbo das escritas no Jira' }
  $text = "# Configuração deste computador; fica fora do git.`nperson: `"$($name.Trim().Replace('"', ''))`"`n# Este clone só baixa da main: a sessão atualiza a fábrica sozinha.`nrole: reader`n"
  [IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding $false))
}

function Set-McpKey {
  if ($KeyEnv -eq '') { return }
  if ([Environment]::GetEnvironmentVariable($KeyEnv, 'User')) { return }
  Write-Step "Chave do servidor MCP do tracker (variável $KeyEnv)"
  $secure = Read-Host "Cole a chave que quem configura passou (Enter para pular e fazer depois)" -AsSecureString
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  if ($plain -eq '') {
    Write-Host "Sem a chave, o Jira não responde. Depois, defina a variável de usuário $KeyEnv e reabra o Claude Code."
    return
  }
  [Environment]::SetEnvironmentVariable($KeyEnv, $plain, 'User')
  Write-Host "Chave guardada na variável de usuário $KeyEnv (não fica em nenhum arquivo)."
}

Install-Git
Install-Node
Get-Project
Write-LocalConfig
Set-McpKey

Write-Step 'Pronto'
# Here-string literal: nada do que o workcell installer pôs aqui é executado; a pasta entra por Replace.
Write-Host (@'
Para usar a fábrica:
  1. Abra o Claude Code (aplicativo desktop) e vá na aba Code.
  2. Escolha a pasta {PASTA}.
  3. Peça, por exemplo: /factory-__FIRST_STATION__ __PROJECT__-123
A cada sessão, a fábrica confere se está atualizada e baixa a versão nova da main sozinha.
'@).Replace('{PASTA}', $Folder)
Read-Host 'Pressione Enter para fechar'
