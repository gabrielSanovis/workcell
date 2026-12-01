# Linha de status da fábrica: guarda o custo da sessão (cost.total_cost_usd) para os limites e
# mostra a estação ativa e o consumo (research.md, R3).

$payload = Read-HookInput
if ($null -eq $payload) { exit 0 }
$project = Get-ProjectDir $payload
$paths = Get-StatePaths $project $payload.session_id
$usd = [double]0
if ($payload.cost -and $null -ne $payload.cost.total_cost_usd) { $usd = [double]$payload.cost.total_cost_usd }
Write-JsonFile $paths.Cost ([ordered]@{ usd = $usd })

$manifest = Read-JsonFile (Join-Path $project '.claude/factory/manifest.json')
$name = 'fábrica'
if ($null -ne $manifest) { $name = "fábrica $($manifest.factory)" }
$state = Read-JsonFile $paths.State
if ($null -eq $state) {
  Write-HookOutput $name
  exit 0
}
$minutes = [math]::Floor(((Get-NowSeconds) - [long]$state.startedAt) / 60)
$spent = $usd - [double]$state.costAtStart
Write-HookOutput "$name · estação $($state.station) · $minutes min · $(Format-Usd $spent)"
exit 0
