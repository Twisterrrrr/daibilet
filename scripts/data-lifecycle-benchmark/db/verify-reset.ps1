param([Parameter(Mandatory=$true)][string]$RunId)
$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (git -C $scriptDir rev-parse --show-toplevel).Trim()
$artifactDir = Join-Path $repoRoot "work\data-lifecycle-benchmark\$RunId"
$before = Get-Content -Raw (Join-Path $artifactDir 'database-fingerprint.json') | ConvertFrom-Json
& (Join-Path $scriptDir 'reset.ps1') -RunId $RunId
if ($LASTEXITCODE -ne 0) { throw 'Full reset script failed.' }
$after = Get-Content -Raw (Join-Path $artifactDir 'database-fingerprint-reset.json') | ConvertFrom-Json
if (($before.counts | ConvertTo-Json -Compress) -ne ($after.counts | ConvertTo-Json -Compress)) { throw 'Count mismatch after full reset.' }
if (($before.relationships | ConvertTo-Json -Compress) -ne ($after.relationships | ConvertTo-Json -Compress)) { throw 'Relationship checksum mismatch after full reset.' }
$manifest = Get-Content -Raw (Join-Path $artifactDir 'fixture\manifest.json') | ConvertFrom-Json
if ($after.counts.events -ne $manifest.fixtureEvents -or $after.counts.sessions -ne $manifest.fixtureEventSessions) { throw 'Database counts do not match fixture manifest.' }
Write-Output 'Fixture reset reproducibility verified: counts and relationship checksums are identical.'
