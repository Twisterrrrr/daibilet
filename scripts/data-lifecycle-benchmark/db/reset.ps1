param([Parameter(Mandatory=$true)][string]$RunId)
$ErrorActionPreference = 'Stop'
if ($RunId -notmatch '^[a-z0-9][a-z0-9-]{2,31}$') { throw 'Invalid RunId.' }
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (git -C $scriptDir rev-parse --show-toplevel).Trim()
$artifactDir = Join-Path $repoRoot "work\data-lifecycle-benchmark\$RunId"
$container = "dlbench-$RunId-pg"
if (-not (Test-Path -LiteralPath (Join-Path $artifactDir 'local-db-credential.txt'))) { throw 'Disposable DB credential file is missing.' }
if (-not ((docker container ls --format '{{.Names}}') -contains $container)) { throw 'Target disposable PostgreSQL is not running.' }
docker exec $container psql -v ON_ERROR_STOP=1 -U dlbench -d daibilet -c 'SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;' 2>$null *> $null
if ($LASTEXITCODE -ne 0) { throw 'Could not drop benchmark schema for full reset.' }
docker exec $container psql -q -v ON_ERROR_STOP=1 -U dlbench -d daibilet -c 'ALTER DATABASE daibilet SET client_min_messages TO warning;' 2>$null
if ($LASTEXITCODE -ne 0) { throw 'Could not suppress PostgreSQL NOTICE output for reset.' }
docker exec $container sh -c 'for f in /tmp/dl-bench-migrations/*/migration.sql; do psql -q -v ON_ERROR_STOP=1 -U dlbench -d daibilet -f "$f" >/dev/null || exit 1; done' 2>$null *> $null
if ($LASTEXITCODE -ne 0) { throw 'Schema recreation failed.' }
$fixtureDir = Join-Path $artifactDir 'fixture'
docker cp (Join-Path $scriptDir 'fixture.sql') "${container}:/tmp/dl-bench-fixture.sql" *> $null
docker cp (Join-Path $fixtureDir 'events.tsv') "${container}:/tmp/dl-bench-events.tsv"
docker exec $container mkdir -p /tmp/dl-bench
docker exec $container mv /tmp/dl-bench-events.tsv /tmp/dl-bench/events.tsv
docker exec $container psql -v ON_ERROR_STOP=1 -U dlbench -d daibilet -f /tmp/dl-bench-fixture.sql
if ($LASTEXITCODE -ne 0) { throw 'Fixture reload failed.' }
$fingerprint = docker exec $container psql -X -A -t -U dlbench -d daibilet -f /tmp/dl-bench-fingerprint.sql
if ($LASTEXITCODE -ne 0) { throw 'Could not compute reset fingerprint.' }
$fingerprintPath = Join-Path $artifactDir 'database-fingerprint-reset.json'
[System.IO.File]::WriteAllText($fingerprintPath, ($fingerprint | Out-String).Trim() + "`n")
Write-Output ("Full schema+fixture reset complete: {0}" -f (Get-FileHash -Algorithm SHA256 $fingerprintPath).Hash.ToLowerInvariant())
