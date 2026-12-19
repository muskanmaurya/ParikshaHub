# Run from repository root after docker compose up --build -d
$ErrorActionPreference='Stop'
function Invoke-ResultCompose {
    & docker compose @args
    if ($LASTEXITCODE -ne 0) { throw "Compose failed ($LASTEXITCODE)" }
}
$services=@('evaluation-service','scoring-worker')
$ids=@(Invoke-ResultCompose ps -q --status running @services)
if ($ids.Count -ne 2) { throw 'Start both scoring services with one replica before this scenario.' }
$lines=Invoke-ResultCompose run --rm --no-deps -T -e SCENARIO12=1 publication-tests | ForEach-Object {
    if ($_ -match 'RESULT_FIXTURE ([A-Za-z0-9+/=]+)') { $Matches[1] }
    else { Write-Host $_ }
}
if (!$lines) { throw 'Fixture missing' }
$fixture="EXPECTED=$lines"
try {
    Invoke-ResultCompose stop -t 15 @services
    $stopped=@(docker inspect --format '{{.Name}} {{.State.Status}} {{.State.FinishedAt}}' @ids)
    $stopped | Write-Host
    if ($LASTEXITCODE -or @($stopped -match ' exited ').Count -ne 2) { throw 'Outage not established' }
    Invoke-ResultCompose run --rm --no-deps -T -e PHASE=offline -e $fixture result-load
    $states=@(docker inspect --format '{{.State.Status}}' @ids)
    if ($LASTEXITCODE -or @($states -eq 'exited').Count -ne 2) { throw 'Outage did not persist' }
} finally {
    Invoke-ResultCompose start @services
    $until=(Get-Date).AddSeconds(120)
    do {
        $running=@(Invoke-ResultCompose ps -q --status running @services)
        $healthy=@(Invoke-ResultCompose ps -q --status running evaluation-service)
        if ($running.Count -eq 2 -and $healthy.Count -eq 1 -and
            (docker inspect --format '{{.State.Health.Status}}' $healthy[0]) -eq 'healthy') { break }
        if ((Get-Date) -gt $until) { throw 'Check scoring service recovery' }
        Start-Sleep -Seconds 2
    } while ($true)
    Invoke-ResultCompose ps @services
}
Invoke-ResultCompose run --rm --no-deps -T -e PHASE=online -e $fixture result-load
Write-Host 'Scaled Scenario 12 checks passed. Full peak capacity unverified.'
