# Hook Stop da fábrica: quando a estação ativa já pediu a transição final, mostra o consumo
# (tempo e custo estimado) e encerra a estação (contracts/hooks.md).

$payload = Read-HookInput
if ($null -eq $payload) { exit 0 }
$project = Get-ProjectDir $payload
$paths = Get-StatePaths $project $payload.session_id
$state = Read-JsonFile $paths.State
if ($null -eq $state -or -not $state.transitioned) { exit 0 }

$minutes = [math]::Floor(((Get-NowSeconds) - [long]$state.startedAt) / 60)
$spent = (Get-SessionCost $paths.Cost) - [double]$state.costAtStart
Remove-Item -LiteralPath $paths.State -Force
$manifest = Read-JsonFile (Join-Path $project '.claude/factory/manifest.json')
$message = Get-Message 'hooks.stop.done' @{ station = $state.station; minutes = $minutes; spent = (Format-Usd $spent) }
Write-HookOutput (([ordered]@{ systemMessage = $message }) | ConvertTo-Json -Compress)
exit 0
