$ErrorActionPreference = 'Stop'
docker compose stop payment-worker
if ($LASTEXITCODE) { throw 'Cannot stop worker' }
try {
  $id = docker compose run --rm --no-deps candidate-tests node tests/recovery.mjs
  if ($LASTEXITCODE -or $id -notmatch '^[a-f0-9-]{36}$') { throw 'Pending payment setup failed' }
  Write-Output "Pending payment $id"
} finally {
  docker compose start payment-worker
}
docker compose run --rm --no-deps candidate-tests node tests/recovery.mjs $id
if ($LASTEXITCODE) { throw 'Recovery verification failed' }
