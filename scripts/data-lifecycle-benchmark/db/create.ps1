param(
  [Parameter(Mandatory=$true)][string]$SnapshotPath,
  [Parameter(Mandatory=$true)][string]$RunId,
  [string]$ExpectedSnapshotSha256 = 'b87c6ce71d6cd141f5487ffb67e79ed6238e6974ff5b2650e70a7065b452195e'
)
$ErrorActionPreference = 'Stop'
if ($RunId -notmatch '^[a-z0-9][a-z0-9-]{2,31}$') { throw 'RunId must be a short lowercase alphanumeric label.' }
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (git -C $scriptDir rev-parse --show-toplevel).Trim()
$artifactDir = Join-Path $repoRoot "work\data-lifecycle-benchmark\$RunId"
$container = "dlbench-$RunId-pg"
$network = "dlbench-$RunId-net"
if ((docker container ls -a --format '{{.Names}}') -contains $container) { throw "Refusing to reuse existing container $container." }
if ((docker network ls --format '{{.Name}}') -contains $network) { throw "Refusing to reuse existing network $network." }
New-Item -ItemType Directory -Path $artifactDir -Force | Out-Null
$fixtureDir = Join-Path $artifactDir 'fixture'
node (Join-Path $scriptDir '..\fixture\build.mjs') $SnapshotPath $fixtureDir
if ($LASTEXITCODE -ne 0) { throw 'Fixture builder failed.' }
$manifest = Get-Content -Raw (Join-Path $fixtureDir 'manifest.json') | ConvertFrom-Json
if ($manifest.sourceSnapshotSha256 -ne $ExpectedSnapshotSha256) { throw 'Snapshot SHA-256 differs from pinned fixture source.' }
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
$randomBytes = New-Object byte[] 32
$random.GetBytes($randomBytes)
$random.Dispose()
$password = [Convert]::ToBase64String($randomBytes).TrimEnd('=').Replace('+','A').Replace('/','B')
[System.IO.File]::WriteAllText((Join-Path $artifactDir 'local-db-credential.txt'), $password)
$networkCreated = $false
$containerCreated = $false
try {
docker network create --internal $network | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not create private benchmark network.' }
$networkCreated = $true
docker pull postgres@sha256:bb377b7239d2774ac8cc76f481596ce96c5a6b5e9d141f6d0a0ee371a6e7c0f2 | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not pull pinned PostgreSQL image tag.' }
$imageRef = 'postgres@sha256:bb377b7239d2774ac8cc76f481596ce96c5a6b5e9d141f6d0a0ee371a6e7c0f2'
$imageId = docker image inspect $imageRef --format '{{.Id}}'
docker run -d --name $container --network $network --network-alias pg `
  --tmpfs /var/lib/postgresql/data:rw,size=4g `
  --env "POSTGRES_USER=dlbench" --env "POSTGRES_PASSWORD=$password" --env 'POSTGRES_DB=daibilet' `
  --health-cmd 'pg_isready -U dlbench -d daibilet' --health-interval 2s --health-timeout 3s --health-retries 45 `
  $imageId | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not create disposable PostgreSQL.' }
$containerCreated = $true
$deadline = (Get-Date).AddSeconds(100)
$state = 'starting'
while ((Get-Date) -lt $deadline -and $state -ne 'healthy') {
  $state = docker inspect $container --format '{{.State.Health.Status}}'
  if ($state -ne 'healthy') { Start-Sleep -Seconds 2 }
}
if ($state -ne 'healthy') { throw "Disposable PostgreSQL did not become healthy: $state" }
$migrationsPath = Join-Path $artifactDir 'migrations'
New-Item -ItemType Directory -Path $migrationsPath -Force | Out-Null
Copy-Item (Join-Path $repoRoot 'packages\db\prisma\migrations\*') $migrationsPath -Recurse -Force
docker cp $migrationsPath "${container}:/tmp/dl-bench-migrations"
if ($LASTEXITCODE -ne 0) { throw 'Could not stage migrations.' }
docker exec $container sh -c 'for f in /tmp/dl-bench-migrations/*/migration.sql; do psql -v ON_ERROR_STOP=1 -U dlbench -d daibilet -f "$f" || exit 1; done'
if ($LASTEXITCODE -ne 0) { throw 'Schema migrations failed.' }
docker cp (Join-Path $scriptDir 'fixture.sql') "${container}:/tmp/dl-bench-fixture.sql"
docker cp (Join-Path $scriptDir 'fingerprint.sql') "${container}:/tmp/dl-bench-fingerprint.sql"
docker cp (Join-Path $fixtureDir 'events.tsv') "${container}:/tmp/dl-bench-events.tsv"
if ($LASTEXITCODE -ne 0) { throw 'Could not stage fixture files.' }
docker exec $container mkdir -p /tmp/dl-bench
docker exec $container mv /tmp/dl-bench-events.tsv /tmp/dl-bench/events.tsv
docker exec $container psql -v ON_ERROR_STOP=1 -U dlbench -d daibilet -f /tmp/dl-bench-fixture.sql
if ($LASTEXITCODE -ne 0) { throw 'Fixture load failed.' }
$env:PGPASSWORD = $password
$fingerprint = docker exec $container psql -X -A -t -U dlbench -d daibilet -f /tmp/dl-bench-fingerprint.sql
Remove-Item Env:PGPASSWORD
if ($LASTEXITCODE -ne 0) { throw 'Could not compute database fingerprint.' }
$fingerprintPath = Join-Path $artifactDir 'database-fingerprint.json'
[System.IO.File]::WriteAllText($fingerprintPath, ($fingerprint | Out-String).Trim() + "`n")
$runManifest = [ordered]@{
  runId = $RunId
  fixture = $manifest
  postgresImage = $imageRef
  postgresImageId = $imageId
  postgresContainer = $container
  internalNetwork = $network
  externalPortsPublished = $false
  databaseFingerprintSha256 = (Get-FileHash -Algorithm SHA256 $fingerprintPath).Hash.ToLowerInvariant()
}
[System.IO.File]::WriteAllText((Join-Path $artifactDir 'run-manifest.json'), ($runManifest | ConvertTo-Json -Depth 8) + "`n")
Write-Output ("Disposable DB ready: {0}; fixture={1}; fingerprint={2}" -f $container, $manifest.fixtureTsvSha256, $runManifest.databaseFingerprintSha256)
} catch {
  if ((docker container ls -a --format '{{.Names}}') -contains $container) { docker rm -f $container | Out-Null }
  if ((docker network ls --format '{{.Name}}') -contains $network) { docker network rm $network | Out-Null }
  $credentialPath = Join-Path $artifactDir 'local-db-credential.txt'
  if (Test-Path -LiteralPath $credentialPath) { Remove-Item -LiteralPath $credentialPath -Force }
  throw
}
