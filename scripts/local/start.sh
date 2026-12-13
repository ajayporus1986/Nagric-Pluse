#!/usr/bin/env bash
# Local trial of one district pod with Docker (Linux/macOS). Windows: scripts/local/start.ps1
#   bash scripts/local/start.sh            first run: creates docker/.env, keys, starts, creates first users
#   bash scripts/local/start.sh --no-build  start without rebuilding images
# Local trial only: plain http on http://localhost:8081, OTP codes in the api log.
set -euo pipefail
cd "$(dirname "$0")/../.."
ENV=docker/.env
C="docker compose -f docker/compose.yaml --env-file $ENV"
rnd() { openssl rand -base64 "$1" | tr -d '\n=+/' | cut -c1-"$2"; }
key() { openssl rand -base64 32 | tr -d '\n'; }

if [ ! -f "$ENV" ]; then
  echo "Creating $ENV with fresh random secrets (local trial settings)"
  {
    echo "NP_DB_OWNER_PASSWORD=$(rnd 33 32)"
    for m in PLATFORM IAM AUDIT RELAY REGISTRY CITIZEN ORG INTAKE CASE ACCOUNTABILITY MEDIA NOTIFY CONSENT APPEAL AI INTEG AGG MOVER HUB BRIDGE GEO PARTY MCC GOV FORUM LEARN WORKS AUDIT_GROUND INTEGRITY EMERGENCY DROPBOX FILES VAULT POLL PUB CHANNEL INTEL CRISIS BUSINESS CRIME JUDICIARY; do echo "NP_DB_PASSWORD_$m=$(rnd 33 32)"; done
    echo "NP_FIELD_ENCRYPTION_KEYS=v1:$(key)"
    echo "NP_FIELD_ENCRYPTION_ACTIVE_KEY=v1"
    echo "NP_CITIZEN_LOOKUP_KEY=$(key)"
    echo "NP_PUBLIC_ORIGIN=http://localhost:8081"
    echo "NP_COOKIE_SECURE=false"
    echo "NP_NODE_ENV=development"
    echo "NP_MEDIA_SCANNER=none"
    echo "NP_HTTP_BIND=127.0.0.1"
    echo "NP_HTTP_PORT=8081"
    echo "NP_AUDIT_SIGNING_KEY_FILE=./secrets/audit-signing.pem"
    echo "NP_SMS_PROVIDER=console"
    # Local trial only: fixed, documented OTP codes for the demo numbers, so the
    # citizen journey is testable without grepping the api log. The API refuses to
    # start with this true in production (apps/api/src/core/config.ts).
    echo "NP_DEMO_OTP=true"
  } > "$ENV"
else
  for m in PLATFORM IAM AUDIT RELAY REGISTRY CITIZEN ORG INTAKE CASE ACCOUNTABILITY MEDIA NOTIFY CONSENT APPEAL AI INTEG AGG MOVER HUB BRIDGE GEO PARTY MCC GOV FORUM LEARN WORKS AUDIT_GROUND INTEGRITY EMERGENCY DROPBOX FILES VAULT POLL PUB CHANNEL INTEL CRISIS BUSINESS CRIME JUDICIARY; do
    grep -q "^NP_DB_PASSWORD_$m=" "$ENV" || echo "NP_DB_PASSWORD_$m=$(rnd 33 32)" >> "$ENV"
  done
  grep -q "^NP_DEMO_OTP=" "$ENV" || echo "NP_DEMO_OTP=true" >> "$ENV"
fi

if [ "${1:-}" != "--no-build" ]; then $C build; fi
mkdir -p docker/secrets
# Database and migrations first: the audit signing key is registered in the database.
$C up -d db
$C run --rm migrate
if [ ! -f docker/secrets/audit-signing.pem ]; then
  trap 'chmod 755 docker/secrets 2>/dev/null || true' EXIT
  chmod 777 docker/secrets
  $C run --rm --no-deps -v "$PWD/docker/secrets:/out" migrate node dist/scripts/audit-key.js generate /out/audit-signing.pem >/dev/null
  chmod 755 docker/secrets
else
  $C run --rm --no-deps -v "$PWD/docker/secrets:/out:ro" migrate node dist/scripts/audit-key.js register /out/audit-signing.pem >/dev/null
fi
$C up -d
echo "Waiting for the console on http://localhost:8081 ..."
ready=0
for _ in $(seq 1 90); do
  if curl -fsS http://localhost:8081/readyz >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
if [ "$ready" -ne 1 ]; then
  echo "Timed out waiting for /readyz" >&2
  exit 1
fi

if [ ! -f docker/secrets/first-users.txt ]; then
  echo "Creating the first users (one-time passwords are shown once and saved to docker/secrets/first-users.txt)"
  if $C run --rm --no-deps migrate node dist/scripts/bootstrap.js --district districts/UP-144/district.json \
    --user "governor1|Governor One|REALM_GOVERNOR|D144" --user "governor2|Governor Two|REALM_GOVERNOR|D144" \
    --user "operator1|Platform Operator|PLATFORM_OPERATOR|D144" | tee docker/secrets/first-users.txt.tmp; then
    mv docker/secrets/first-users.txt.tmp docker/secrets/first-users.txt
  else
    rm -f docker/secrets/first-users.txt.tmp
    exit 1
  fi
fi
$C run --rm --no-deps migrate node dist/scripts/seed-public.js
echo "Open Public portal: http://localhost:8081/  (PWA: http://localhost:8081/citizen/ | Staff console: http://localhost:8081/console/)"

# The demo sign-in identities, printed where the operator is already looking.
# Codes are fixed and documented (docs/operations.md); the facility cannot be
# enabled in production.
if grep -q "^NP_DEMO_OTP=true" "$ENV"; then
  echo ""
  echo "Demo citizen sign-in (development only; these numbers cannot reach a real subscriber):"
  echo "  +915550000001  code 100001  brand new citizen, registers on first sign-in"
  echo "  +915550000002  code 100002  two grievances in flight (one NEW, one IN_PROGRESS)"
  echo "  +915550000003  code 100003  grievance CLOSED with the citizen confirmation recorded"
  echo "  +915550000004  code 100004  REJECTED grievance with a level-1 appeal listed for hearing"
  echo "  +915550000005  code 100005  every DPDP consent withdrawn, open erasure request"
  echo "  Sign in at http://localhost:8081/citizen/  then open #mine"
fi
