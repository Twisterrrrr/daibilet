param(
  [Parameter(Mandatory=$true)][string]$SnapshotPath,
  [Parameter(Mandatory=$true)][string]$BaselinePath,
  [Parameter(Mandatory=$true)][string]$OptimizedPath,
  [Parameter(Mandatory=$true)][string]$RunId,
  [ValidateRange(300,600)][int]$DurationSeconds = 300,
  [ValidateRange(20,30)][int]$UpdateCount = 30,
  [ValidateRange(5,10)][int]$Blocks = 5
)
$ErrorActionPreference = 'Stop'
if ($RunId -notmatch '^[a-z0-9][a-z0-9-]{2,24}$') { throw 'RunId must be a short lowercase alphanumeric label.' }
if ((Get-Command docker -ErrorAction SilentlyContinue) -eq $null) { throw 'Docker CLI is required.' }
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$benchRoot = (Resolve-Path (Join-Path $scriptDir '..')).Path
$repoRoot = (git -C $benchRoot rev-parse --show-toplevel).Trim()
$artifactDir = Join-Path $repoRoot "work\data-lifecycle-benchmark\$RunId"
$network = "dlbench-$RunId-net"
$dbContainer = "dlbench-$RunId-pg"
$image = "dlbench-profiler:$RunId"

function Get-Candidate([string]$Path, [string]$Label) {
  $resolved = (Resolve-Path -LiteralPath $Path).Path
  if (-not (Test-Path -LiteralPath (Join-Path $resolved 'apps\backend\src\server.js'))) { throw "$Label checkout is not a DAIBILET repository." }
  $envFiles = @(rg --files --hidden --no-ignore -g '.env' -g '.env.*' -g '!**/node_modules/**' -g '!**/.git/**' $resolved | Where-Object { (Split-Path -Leaf $_) -ne '.env.example' })
  if ($envFiles.Count -gt 0) { throw "$Label checkout contains environment files; remove them from this isolated checkout before continuing." }
  $npmConfigs = @(rg --files --hidden --no-ignore -g '.npmrc' -g '!**/node_modules/**' -g '!**/.git/**' $resolved)
  foreach ($npmConfig in $npmConfigs) {
    if (Select-String -LiteralPath $npmConfig -Pattern '(_auth|_password|username|password|token|always-auth)\s*=' -Quiet) {
      throw "$Label checkout contains registry credentials in .npmrc. Remove those credentials before dependency installation."
    }
  }
  if ((git -C $resolved status --porcelain)) { throw "$Label checkout must be clean; benchmark only committed trees." }
  $commit = (git -C $resolved rev-parse HEAD).Trim()
  return [pscustomobject]@{ Path=$resolved; Commit=$commit; Label=$Label }
}
$baseline = Get-Candidate $BaselinePath 'Baseline'
$optimized = Get-Candidate $OptimizedPath 'Optimized'
if ($baseline.Commit -eq $optimized.Commit) { throw 'Baseline and optimized commit SHAs must differ.' }
$createdDbHere = $false
$activeApiContainer = $null
$activeSeedContainer = $null
try {
  if (-not (Test-Path -LiteralPath $SnapshotPath -PathType Leaf)) { throw 'SnapshotPath must point to a local catalog snapshot file.' }
  $fingerprintPath = Join-Path $artifactDir 'database-fingerprint.json'
  $credentialPath = Join-Path $artifactDir 'local-db-credential.txt'
  $networkExists = (docker network ls --format '{{.Name}}') -contains $network
  $containerExists = (docker container ls -a --format '{{.Names}}') -contains $dbContainer
  $hasFixture = (Test-Path -LiteralPath $fingerprintPath) -and (Test-Path -LiteralPath $credentialPath)
  if (-not $networkExists -and -not $containerExists -and -not $hasFixture) {
    & (Join-Path $repoRoot 'scripts\data-lifecycle-benchmark\db\create.ps1') -SnapshotPath $SnapshotPath -RunId $RunId
    if ($LASTEXITCODE -ne 0) { throw 'Disposable fixture creation failed.' }
    $createdDbHere = $true
  } elseif (-not $networkExists -or -not $containerExists -or -not $hasFixture) {
    throw 'Partial benchmark DB state found; run db/destroy.ps1 and recreate it before benchmarking.'
  }
  if (-not $networkExists -and -not $createdDbHere) { throw 'Benchmark network was not created.' }
  if (-not (Test-Path -LiteralPath $fingerprintPath) -or -not (Test-Path -LiteralPath $credentialPath)) { throw 'Disposable DB fixture artifacts are incomplete.' }
  $dbNetwork = docker network inspect $network --format '{{.Internal}}'
  if ($LASTEXITCODE -ne 0 -or $dbNetwork.Trim() -ne 'true') { throw 'Benchmark database network must be Docker-internal.' }
  $dbPorts = docker port $dbContainer
  if ($LASTEXITCODE -ne 0 -or $dbPorts) { throw 'Benchmark database container must not publish ports.' }
  New-Item -ItemType Directory -Path $artifactDir -Force | Out-Null

$linuxDir = Join-Path $benchRoot 'linux'
$runDir = Join-Path $benchRoot 'run'
docker build --tag $image --file (Join-Path $linuxDir 'Dockerfile') $benchRoot
if ($LASTEXITCODE -ne 0) { throw 'Linux profiler image build failed.' }
$imageId = (docker image inspect $image --format '{{.Id}}').Trim()

# Dependency installation is isolated from database/API networks and receives only a dummy DB URL.
foreach ($candidate in @($baseline, $optimized)) {
  Write-Output "Installing Linux dependencies for $($candidate.Label) $($candidate.Commit.Substring(0,12))"
  $mount = "type=bind,source=$($candidate.Path.Replace('\','/')),target=/repo"
  $installArgs = @('run','--rm','--network','bridge','--mount',$mount,'--workdir','/repo',
    '--env','DATABASE_URL=postgresql://dlbench:install-only@127.0.0.1:1/daibilet',
    '--entrypoint','bash',$image,'-lc','pnpm install --frozen-lockfile')
  & docker @installArgs
  if ($LASTEXITCODE -ne 0) { throw "Dependency install failed for $($candidate.Label)." }
  $generateArgs = @('run','--rm','--network','bridge','--mount',$mount,'--workdir','/repo',
    '--env','DATABASE_URL=postgresql://dlbench:generate-only@127.0.0.1:1/daibilet',
    '--entrypoint','bash',$image,'-lc','pnpm --filter @daibilet/db db:generate')
  & docker @generateArgs
  if ($LASTEXITCODE -ne 0) { throw "Prisma client generation failed for $($candidate.Label)." }
}

# Build one exact initial disk snapshot from the baseline fixture; every run adopts these same bytes.
$seedDir = Join-Path $artifactDir 'seed'
New-Item -ItemType Directory -Path $seedDir -Force | Out-Null
$seedMount = "type=bind,source=$($baseline.Path.Replace('\','/')),target=/repo,readonly"
$seedRawMount = "type=bind,source=$($seedDir.Replace('\','/')),target=/raw"
$credential = Get-Content -Raw (Join-Path $artifactDir 'local-db-credential.txt')
$databaseUrl = "postgresql://dlbench:$credential@pg:5432/daibilet"
$seedName = "dlbench-$RunId-seed"
$activeSeedContainer = $seedName
$seedArgs = @('run','--rm','--name',$seedName,'--network',$network,'--mount',$seedMount,'--mount',$seedRawMount,'--workdir','/repo',
  '--env',"DATABASE_URL=$databaseUrl",'--env','DAIBILET_PUBLIC_CATALOG_DISK_CACHE=/raw/initial-snapshot.json',
  '--env','DAIBILET_CATALOG_REBUILD_MODE=inline','--env',"DL_BENCH_RUN_ID=$RunId-seed",'--env','DL_BENCH_RAW_DIR=/raw',
  '--entrypoint','./apps/backend/node_modules/.bin/tsx',$image,'/repo/scripts/rebuild-public-catalog-dto-cache.mjs','--reason=benchmark-seed')
& docker @seedArgs
if ($LASTEXITCODE -ne 0) { throw 'Could not create canonical initial snapshot for the fixture.' }
$seedSnapshot = Join-Path $seedDir 'initial-snapshot.json'
if (-not (Test-Path -LiteralPath $seedSnapshot)) { throw 'Canonical initial snapshot was not published.' }
$seedSha256 = (Get-FileHash -Algorithm SHA256 $seedSnapshot).Hash.ToLowerInvariant()
$seedBuiltAt = [int64](Get-Content -Raw $seedSnapshot | ConvertFrom-Json).builtAt

$schedule = node (Join-Path $runDir 'sequence.mjs') $Blocks $RunId | ConvertFrom-Json
[System.IO.File]::WriteAllText((Join-Path $artifactDir 'sequence.json'), ($schedule | ConvertTo-Json -Depth 8) + "`n")
$dbFingerprintPath = Join-Path $artifactDir 'database-fingerprint.json'
$expectedFingerprint = Get-Content -Raw $dbFingerprintPath | ConvertFrom-Json
$fixtureManifest = Get-Content -Raw (Join-Path $artifactDir 'fixture\manifest.json') | ConvertFrom-Json
$results = [System.Collections.Generic.List[object]]::new()
foreach ($item in $schedule.runs) {
  Write-Output ("Starting {0}/{1}: block {2} {3} ({4})" -f $item.runId, $schedule.runs.Count, $item.block, $item.order, $item.variant)
  & (Join-Path $repoRoot 'scripts\data-lifecycle-benchmark\db\reset.ps1') -RunId $RunId *> (Join-Path $artifactDir 'reset.log')
  if ($LASTEXITCODE -ne 0) { throw "Database reset failed before $($item.runId)." }
  $resetFingerprint = Get-Content -Raw (Join-Path $artifactDir 'database-fingerprint-reset.json') | ConvertFrom-Json
  if (($expectedFingerprint.counts | ConvertTo-Json -Compress) -ne ($resetFingerprint.counts | ConvertTo-Json -Compress) -or
      ($expectedFingerprint.relationships | ConvertTo-Json -Compress) -ne ($resetFingerprint.relationships | ConvertTo-Json -Compress)) {
    throw "Fixture fingerprint drift detected before $($item.runId)."
  }
  $candidate = if ($item.variant -eq 'baseline') { $baseline } else { $optimized }
  $runDirPath = Join-Path (Join-Path $artifactDir 'runs') $item.runId
  New-Item -ItemType Directory -Path $runDirPath -Force | Out-Null
  $apiName = "dlbench-$RunId-api-$($item.runId.Substring($RunId.Length + 1))"
  $workerRunId = "$($item.runId)-worker"
  $apiMount = "type=bind,source=$($candidate.Path.Replace('\','/')),target=/repo,readonly"
  $rawMount = "type=bind,source=$($runDirPath.Replace('\','/')),target=/raw"
  $snapshotMount = "type=bind,source=$($seedSnapshot.Replace('\','/')),target=/seed/initial-snapshot.json,readonly"
  $startCommand = 'mkdir -p /tmp/dl-bench; cp /seed/initial-snapshot.json /tmp/dl-bench/catalog.json; DL_BENCH_WORKER_RUN_ID="$DL_BENCH_WORKER_RUN_ID" /benchmark/sample-processes.sh "$DL_BENCH_RUN_ID" "$DL_BENCH_RAW_DIR" 0.25 & exec /repo/apps/backend/node_modules/.bin/tsx /benchmark/start-api.mjs /repo/apps/backend/src/server.js'
  $apiArgs = @('run','-d','--name',$apiName,'--network',$network,'--network-alias','api','--mount',$apiMount,'--mount',$rawMount,'--mount',$snapshotMount,'--workdir','/repo',
    '--env',"DATABASE_URL=$databaseUrl",'--env','PORT=4000','--env','DAIBILET_PUBLIC_STARTUP_WARM=0','--env','DAIBILET_ADMIN_STARTUP_WARM=0',
    '--env','DAIBILET_CATALOG_REBUILD_MODE=child','--env','PUBLIC_CATALOG_COLD_AWAIT_MS=60000','--env','PUBLIC_CATALOG_CHILD_WAIT_MS=190000',
    '--env','DL_BENCH_ENABLE_TEST_HOOKS=1','--env','DL_BENCH_ENABLE_READINESS_HOOK=1','--env',"DL_BENCH_WORKER_RUN_ID=$workerRunId",
    '--env','DAIBILET_PUBLIC_CATALOG_DISK_CACHE=/tmp/dl-bench/catalog.json','--env','DAIBILET_CATALOG_REBUILD_LOCK=/tmp/dl-bench/catalog.lock',
    '--env','TEP_AUTO_SYNC_ENABLED=0','--env',"DL_BENCH_RUN_ID=$($item.runId)",'--env','DL_BENCH_RAW_DIR=/raw','--env','DL_BENCH_SAMPLE_MS=250',
    '--entrypoint','bash',$image,'-lc',$startCommand)
  $activeApiContainer = $apiName
  & docker @apiArgs | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "API container did not start for $($item.runId)." }
  $ready = $false
  for ($attempt = 0; $attempt -lt 90; $attempt++) {
    docker exec --env 'DL_BENCH_RUN_ID=' --env 'DL_BENCH_RAW_DIR=' $apiName node -e "fetch('http://127.0.0.1:4000/api/public/events?limit=1').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" *> $null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
  }
  if (-not $ready) { docker logs $apiName 2>$null | Set-Content (Join-Path $runDirPath 'api.log'); throw "API readiness failed for $($item.runId)." }
  $initialCacheReady = $false
  for ($attempt = 0; $attempt -lt 240; $attempt++) {
    $initialCacheJson = docker exec --env 'DL_BENCH_RUN_ID=' --env 'DL_BENCH_RAW_DIR=' $apiName node -e "fetch('http://127.0.0.1:4000/__dlbench/ready').then(async r=>{if(!r.ok)process.exit(1);console.log(await r.text())}).catch(()=>process.exit(1))" 2>$null
    if ($LASTEXITCODE -eq 0) {
      try {
        $initialCache = ($initialCacheJson -join "`n") | ConvertFrom-Json
        if ($initialCache.ok -and $initialCache.snapshotVersion -eq 3 -and $initialCache.catalogItemCount -gt 0 -and $initialCache.builtAt -ge $seedBuiltAt) { $initialCacheReady = $true; break }
      } catch { }
    }
    Start-Sleep -Seconds 1
  }
  if (-not $initialCacheReady) { docker logs $apiName 2>$null | Set-Content (Join-Path $runDirPath 'api.log'); throw "API did not adopt the identical initial snapshot for $($item.runId)." }
  $driverName = "$apiName-driver"
  $driverRawMount = "type=bind,source=$($runDirPath.Replace('\','/')),target=/raw"
  $driverArgs = @('run','--rm','--name',$driverName,'--network',$network,'--mount',$driverRawMount,
    '--env',"DATABASE_URL=$databaseUrl",'--env','DL_BENCH_API_URL=http://api:4000','--env',"DL_BENCH_RUN_ID=$($item.runId)",
    '--env',"DL_BENCH_DURATION_MS=$($DurationSeconds * 1000)",'--env',"DL_BENCH_UPDATE_COUNT=$UpdateCount",'--env','DL_BENCH_RAW_DIR=/raw',
    '--entrypoint','node',$image,'/benchmark/driver.mjs')
  $driverStarted = Get-Date
  & docker @driverArgs
  $driverExit = $LASTEXITCODE
  docker logs $apiName 2>$null | Set-Content (Join-Path $runDirPath 'api.log')
  if ($driverExit -ne 0) { docker rm -f $apiName *> $null; throw "Driver failed with exit $driverExit in $($item.runId)." }
  $summaryArgs = @('run','--rm','--mount',$driverRawMount,'--env',"DL_BENCH_EXPECTED_UPDATES=$UpdateCount",'--entrypoint','node',$image,'/benchmark/summarize-run.mjs','/raw')
  $summaryOutput = & docker @summaryArgs
  if ($LASTEXITCODE -ne 0) { docker rm -f $apiName *> $null; throw "Linux memory samples were incomplete in $($item.runId)." }
  $runManifest = [ordered]@{
    runId=$item.runId; block=$item.block; blockOrder=$item.order; variant=$item.variant
    commit=$candidate.Commit; fixtureTsvSha256=$fixtureManifest.fixtureTsvSha256
    initialSnapshotSha256=$seedSha256; durationSeconds=$DurationSeconds; clients=8; updates=$UpdateCount
    sampleIntervalMs=250; profilerImageId=$imageId; dockerDriverSeconds=[math]::Round(((Get-Date)-$driverStarted).TotalSeconds,1)
  }
  [System.IO.File]::WriteAllText((Join-Path $runDirPath 'run-manifest.json'), ($runManifest | ConvertTo-Json -Depth 8) + "`n")
  $results.Add([pscustomobject]@{ runId=$item.runId; variant=$item.variant; commit=$candidate.Commit; summary=($summaryOutput -join '') })
  docker rm -f $apiName *> $null
  $activeApiContainer = $null
}
$protocol = [ordered]@{
  protocolVersion=1; runId=$RunId; schedule=$schedule; baselineCommit=$baseline.Commit; optimizedCommit=$optimized.Commit
  sourceSnapshotSha256=$fixtureManifest.sourceSnapshotSha256; fixtureTsvSha256=$fixtureManifest.fixtureTsvSha256
  initialSnapshotSha256=$seedSha256; durationSeconds=$DurationSeconds; clients=8; updatesPerRun=$UpdateCount; sampleIntervalMs=250
  results=$results
}
[System.IO.File]::WriteAllText((Join-Path $artifactDir 'benchmark-results.json'), ($protocol | ConvertTo-Json -Depth 20) + "`n")
$comparisonArgs = @('run','--rm','--mount',"type=bind,source=$($artifactDir.Replace('\','/')),target=/results",'--entrypoint','node',$image,'/benchmark/summarize-comparison.mjs','/results')
& docker @comparisonArgs
if ($LASTEXITCODE -ne 0) { throw 'Could not create the comparative benchmark report.' }
Write-Output "Infrastructure benchmark run finished. Raw process/stage/PSS/cgroup data: $artifactDir\runs"
} finally {
  if ($activeApiContainer -and ((docker container ls -a --format '{{.Names}}') -contains $activeApiContainer)) { docker rm -f $activeApiContainer *> $null }
  if ($activeSeedContainer -and ((docker container ls -a --format '{{.Names}}') -contains $activeSeedContainer)) { docker rm -f $activeSeedContainer *> $null }
  if ($createdDbHere) {
    & (Join-Path $repoRoot 'scripts\data-lifecycle-benchmark\db\destroy.ps1') -RunId $RunId
  }
}
