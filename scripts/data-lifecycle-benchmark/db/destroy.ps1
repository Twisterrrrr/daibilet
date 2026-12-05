param([Parameter(Mandatory=$true)][string]$RunId)
$ErrorActionPreference = 'Stop'
if ($RunId -notmatch '^[a-z0-9][a-z0-9-]{2,31}$') { throw 'Invalid RunId.' }
$container = "dlbench-$RunId-pg"
$network = "dlbench-$RunId-net"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = (git -C $scriptDir rev-parse --show-toplevel).Trim()
$credentialPath = Join-Path $repoRoot "work\data-lifecycle-benchmark\$RunId\local-db-credential.txt"
try {
  if ((docker container ls -a --format '{{.Names}}') -contains $container) { docker rm -f $container; if ($LASTEXITCODE -ne 0) { throw 'Could not remove disposable PostgreSQL.' } }
  if ((docker network ls --format '{{.Name}}') -contains $network) { docker network rm $network; if ($LASTEXITCODE -ne 0) { throw 'Could not remove private benchmark network.' } }
} finally {
  if (Test-Path -LiteralPath $credentialPath) { [System.IO.File]::Delete($credentialPath) }
}
Write-Output "Removed only dlbench-$RunId resources. Evidence artifacts were retained."
