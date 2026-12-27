<#
.SYNOPSIS
  End-to-end API suite: real Worker (wrangler dev, local D1) + local mail sink + vitest.

.DESCRIPTION
  1. Fresh local D1 in $env:TEMP\api-e2e-d1, migrations applied.
  2. Starts the mail sink (port 8792) and `wrangler dev --env dev --local --test-scheduled` (port 8791).
  3. Waits for /health, runs api-e2e/*.e2e.test.ts, then stops exactly the processes it started.
  Never talks to remote D1, staging or production.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File api-e2e/run.ps1
  powershell -ExecutionPolicy Bypass -File api-e2e/run.ps1 -t "RBAC"      # extra args go to vitest
#>
param([Parameter(ValueFromRemainingArguments = $true)] [string[]] $VitestArgs)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# Ports can be moved when something else holds them: API_E2E_WORKER_PORT / API_E2E_SINK_PORT.
$workerPort = if ($env:API_E2E_WORKER_PORT) { [int]$env:API_E2E_WORKER_PORT } else { 8791 }
$sinkPort = if ($env:API_E2E_SINK_PORT) { [int]$env:API_E2E_SINK_PORT } else { 8792 }
$persist = Join-Path $env:TEMP 'api-e2e-d1'
$logDir = Join-Path $env:TEMP 'api-e2e-logs'
$origin = "http://localhost:$workerPort"

function New-HexSecret([int] $bytes) {
  $b = New-Object byte[] $bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  -join ($b | ForEach-Object { $_.ToString('x2') })
}

function Stop-Tree([System.Diagnostics.Process] $proc) {
  if ($proc -and -not $proc.HasExited) {
    # npx/wrangler/workerd run as children of the started process: stop the whole tree we started.
    & taskkill.exe /PID $proc.Id /T /F *> $null
  }
}

foreach ($p in @($workerPort, $sinkPort)) {
  if (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $p is already in use; stop whatever is listening there first."
  }
}

if (Test-Path $persist) { Remove-Item -Recurse -Force $persist }
New-Item -ItemType Directory -Force $persist, $logDir | Out-Null

$env:WRANGLER_SEND_METRICS = 'false'
Write-Host "Applying migrations to fresh local D1 at $persist"
& npx.cmd wrangler d1 migrations apply mentorship-dev --env dev --local --persist-to $persist
if ($LASTEXITCODE -ne 0) { throw 'Migrations failed' }

$sink = $null
$worker = $null
$exitCode = 1
try {
  $sink = Start-Process -FilePath 'node' -ArgumentList @('api-e2e/mail-sink.mjs', "$sinkPort") -PassThru -NoNewWindow `
    -RedirectStandardOutput (Join-Path $logDir 'sink.out.log') -RedirectStandardError (Join-Path $logDir 'sink.err.log')

  $wranglerArgs = @(
    'wrangler', 'dev', '--env', 'dev', '--local', '--persist-to', $persist, '--port', "$workerPort",
    '--ip', '127.0.0.1', '--show-interactive-dev-session=false',
    # Exposes /__scheduled so the suite can fire the cron trigger (reminders + queue delivery).
    '--test-scheduled',
    '--var', "EMAIL_API_URL:http://127.0.0.1:$sinkPort/emails",
    '--var', 'FOUNDER_EMAIL:founder@e2e.test',
    '--var', "SESSION_SECRET:$(New-HexSecret 32)",
    '--var', "OTP_PEPPER:$(New-HexSecret 16)",
    '--var', 'RESEND_API_KEY:test-key',
    '--var', "CORS_ORIGIN:$origin"
  )
  $worker = Start-Process -FilePath 'npx.cmd' -ArgumentList $wranglerArgs -PassThru -NoNewWindow `
    -RedirectStandardOutput (Join-Path $logDir 'worker.out.log') -RedirectStandardError (Join-Path $logDir 'worker.err.log')

  Write-Host "Waiting for Worker on $origin/health (sink pid $($sink.Id), worker pid $($worker.Id))"
  $deadline = (Get-Date).AddSeconds(90)
  $up = $false
  while ((Get-Date) -lt $deadline) {
    try {
      $h = Invoke-RestMethod -Uri "$origin/health" -TimeoutSec 3
      if ($h.ok) { $up = $true; break }
    } catch { Start-Sleep -Milliseconds 700 }
  }
  if (-not $up) { throw "Worker did not become healthy; see $logDir" }

  $env:E2E_BASE_URL = $origin
  $env:E2E_SINK_URL = "http://127.0.0.1:$sinkPort"
  $env:E2E_PERSIST_DIR = $persist
  & npx.cmd vitest run --config api-e2e/vitest.config.ts @VitestArgs
  $exitCode = $LASTEXITCODE
  Write-Host "vitest exited with code $exitCode"
} finally {
  Write-Host 'Stopping worker and mail sink'
  Stop-Tree $worker
  Stop-Tree $sink
  Write-Host "Stopped. Logs: $logDir"
}
exit $exitCode
