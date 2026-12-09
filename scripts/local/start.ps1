# Local trial of one Nagrik Pulse district pod with Docker Desktop (Windows).
#
#   Right-click > "Run with PowerShell", or in PowerShell from the repository folder:
#     powershell -ExecutionPolicy Bypass -File scripts\local\start.ps1             # first run (builds images)
#     powershell -ExecutionPolicy Bypass -File scripts\local\start.ps1 -NoBuild    # later runs
#   Stop:   docker compose -f docker\compose.yaml --env-file docker\.env down
#
# First run creates docker\.env with fresh random secrets, the audit signing key,
# starts the database, migrations, API, worker, virus scanner and web server, and
# creates three first users whose one-time passwords are printed once and saved to
# docker\secrets\first-users.txt. Local trial only: plain http on http://localhost:8081;
# citizen sign-in codes appear in the API log (docker compose ... logs api).
param([switch]$NoBuild, [switch]$NoBrowser, [switch]$Production, [string]$PublicOrigin)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\..')

docker info *> $null
if ($LASTEXITCODE -ne 0) { Write-Host 'Docker Desktop is not running. Start it and run this again.' -ForegroundColor Red; exit 1 }

$envFile = 'docker\.env'
$compose = @('compose', '-f', 'docker\compose.yaml', '--env-file', $envFile)

function New-Secret([int]$bytes) {
  $b = New-Object byte[] $bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return [Convert]::ToBase64String($b)
}
function New-Password { return ((New-Secret 33) -replace '[+/=]', '').Substring(0, 32) }

$allModules = @(
  'PLATFORM','IAM','AUDIT','RELAY','REGISTRY','CITIZEN','ORG','INTAKE','CASE','ACCOUNTABILITY','MEDIA','NOTIFY','CONSENT','APPEAL','AI','INTEG',
  'AGG','MOVER','HUB','BRIDGE','GEO','PARTY','MCC','GOV','FORUM','LEARN','WORKS','AUDIT_GROUND','INTEGRITY','EMERGENCY','DROPBOX','FILES',
  'VAULT','POLL','PUB','CHANNEL','INTEL','CRISIS','BUSINESS','CRIME','JUDICIARY'
)

if (-not (Test-Path $envFile)) {
  Write-Host "Creating $envFile with fresh random secrets"
  $lines = @("NP_DB_OWNER_PASSWORD=$(New-Password)")
  foreach ($m in $allModules) {
    $lines += "NP_DB_PASSWORD_$m=$(New-Password)"
  }
  $lines += "NP_FIELD_ENCRYPTION_KEYS=v1:$(New-Secret 32)"
  $lines += 'NP_FIELD_ENCRYPTION_ACTIVE_KEY=v1'
  $lines += "NP_CITIZEN_LOOKUP_KEY=$(New-Secret 32)"
  if ($Production) {
    $origin = if ($PublicOrigin) { $PublicOrigin } else { 'https://localhost' }
    $lines += "NP_PUBLIC_ORIGIN=$origin", 'NP_COOKIE_SECURE=true', 'NP_NODE_ENV=production', 'NP_MEDIA_SCANNER=clamd'
  } else {
    $origin = if ($PublicOrigin) { $PublicOrigin } else { 'http://localhost:8081' }
    $lines += "NP_PUBLIC_ORIGIN=$origin", 'NP_COOKIE_SECURE=false', 'NP_NODE_ENV=development', 'NP_MEDIA_SCANNER=none'
  }
  $lines += 'NP_HTTP_BIND=127.0.0.1', 'NP_HTTP_PORT=8081', 'NP_AUDIT_SIGNING_KEY_FILE=./secrets/audit-signing.pem', 'NP_SMS_PROVIDER=console', 'NP_DEMO_OTP=true'
  # No BOM: docker compose reads the file as plain UTF-8.
  [System.IO.File]::WriteAllLines((Join-Path (Get-Location) $envFile), $lines, (New-Object System.Text.UTF8Encoding $false))
} else {
  $existingEnv = Get-Content $envFile -ErrorAction SilentlyContinue
  $added = @()
  foreach ($m in $allModules) {
    if (-not ($existingEnv | Where-Object { $_ -match "^NP_DB_PASSWORD_$m=" })) {
      $added += "NP_DB_PASSWORD_$m=$(New-Password)"
    }
  }
  if (-not ($existingEnv | Where-Object { $_ -match '^NP_DEMO_OTP=' })) {
    $added += 'NP_DEMO_OTP=true'
  }
  if ($added.Count -gt 0) {
    Write-Host "Appending missing module DB passwords to $envFile`: $($added.Count) added"
    $merged = @($existingEnv) + $added
    [System.IO.File]::WriteAllLines((Join-Path (Get-Location) $envFile), $merged, (New-Object System.Text.UTF8Encoding $false))
  }
}

if (-not $NoBuild) {
  $have = @(docker images --format '{{.Repository}}:{{.Tag}}')
  foreach ($img in 'node:22-bookworm-slim','nginxinc/nginx-unprivileged:1.27-alpine','postgres:16','clamav/clamav:1.4') {
    if ($have -notcontains $img) {
      Write-Host "Pulling base image $img ..."
      docker pull $img
      if ($LASTEXITCODE -ne 0) { exit 1 }
    }
  }
  docker @compose build
  if ($LASTEXITCODE -ne 0) { exit 1 }
}
New-Item -ItemType Directory -Force -Path 'docker\secrets' | Out-Null

# Database and migrations first: the audit signing key is registered in the database.
docker @compose up -d db
docker @compose run --rm migrate
if ($LASTEXITCODE -ne 0) { Write-Host 'Migrations failed; see the output above.' -ForegroundColor Red; exit 1 }
$secrets = (Resolve-Path 'docker\secrets').Path
if (-not (Test-Path 'docker\secrets\audit-signing.pem')) {
  docker @compose run --rm --no-deps -v "${secrets}:/out" migrate node dist/scripts/audit-key.js generate /out/audit-signing.pem
  if ($LASTEXITCODE -ne 0) { exit 1 }
} else {
  docker @compose run --rm --no-deps -v "${secrets}:/out:ro" migrate node dist/scripts/audit-key.js register /out/audit-signing.pem
  if ($LASTEXITCODE -ne 0) { exit 1 }
}
docker @compose up -d
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host 'Waiting for the console on http://localhost:8081 ...'
$ready = $false
for ($i = 0; $i -lt 90; $i++) {
  try { if ((Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 http://localhost:8081/readyz).StatusCode -eq 200) { $ready = $true; break } } catch { }
  Start-Sleep -Seconds 2
}
if (-not $ready) { Write-Host 'Timed out waiting for /readyz; check docker compose logs.' -ForegroundColor Red; exit 1 }

if (-not (Test-Path 'docker\secrets\first-users.txt')) {
  Write-Host 'Creating the first users. One-time passwords are shown ONCE and saved to docker\secrets\first-users.txt'
  $tmpUsers = 'docker\secrets\first-users.txt.tmp'
  docker @compose run --rm --no-deps migrate node dist/scripts/bootstrap.js --district districts/UP-144/district.json `
    --user 'governor1|Governor One|REALM_GOVERNOR|D144' --user 'governor2|Governor Two|REALM_GOVERNOR|D144' `
    --user 'operator1|Platform Operator|PLATFORM_OPERATOR|D144' | Tee-Object -FilePath $tmpUsers
  if ($LASTEXITCODE -ne 0) {
    Remove-Item -Force -ErrorAction SilentlyContinue $tmpUsers
    Write-Host 'Bootstrap failed; see output above.' -ForegroundColor Red
    exit 1
  }
  Move-Item -Force $tmpUsers 'docker\secrets\first-users.txt'
}
docker @compose run --rm --no-deps migrate node dist/scripts/seed-public.js
if ($LASTEXITCODE -ne 0) { exit 1 }
if ((Get-Command node -ErrorAction SilentlyContinue) -and (Test-Path 'docker\secrets\demo-users.txt') -and (Test-Path 'apps\api\node_modules\qrcode')) {
  node scripts\local\generate-demo-qr.mjs
}
Write-Host ''
Write-Host 'Public portal:  http://localhost:8081/  (PWA alias: http://localhost:8081/citizen/)' -ForegroundColor Green
Write-Host 'Staff console:  http://localhost:8081/console/' -ForegroundColor Green
if ((Get-Content $envFile -ErrorAction SilentlyContinue) -match '^NP_DEMO_OTP=true') {
  Write-Host ''
  Write-Host 'Demo citizen sign-in (development only; these numbers cannot reach a real subscriber):' -ForegroundColor Yellow
  Write-Host '  +915550000001  code 100001  brand new citizen, registers on first sign-in'
  Write-Host '  +915550000002  code 100002  two grievances in flight (one NEW, one IN_PROGRESS)'
  Write-Host '  +915550000003  code 100003  grievance CLOSED with the citizen confirmation recorded'
  Write-Host '  +915550000004  code 100004  REJECTED grievance with a level-1 appeal listed for hearing'
  Write-Host '  +915550000005  code 100005  every DPDP consent withdrawn, open erasure request'
  Write-Host '  Sign in at http://localhost:8081/citizen/  then open #mine'
}
if (-not $NoBrowser) { Start-Process 'http://localhost:8081/' }
