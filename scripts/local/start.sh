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
    for m in PLATFORM IAM AUDIT RELAY REGISTRY CITIZEN ORG INTAKE CASE ACCOUNTABILITY MEDIA NOTIFY CONSENT APPEAL AI INTEG; do echo "NP_DB_PASSWORD_$m=$(rnd 33 32)"; done
    echo "NP_FIELD_ENCRYPTION_KEYS=v1:$(key)"
    echo "NP_FIELD_ENCRYPTION_ACTIVE_KEY=v1"
    echo "NP_CITIZEN_LOOKUP_KEY=$(key)"
    echo "NP_PUBLIC_ORIGIN=http://localhost:8081"
    echo "NP_COOKIE_SECURE=false"
    echo "NP_NODE_ENV=development"
    echo "NP_HTTP_BIND=127.0.0.1"
    echo "NP_HTTP_PORT=8081"
    echo "NP_AUDIT_SIGNING_KEY_FILE=./secrets/audit-signing.pem"
    echo "NP_SMS_PROVIDER=console"
  } > "$ENV"
fi

if [ "${1:-}" != "--no-build" ]; then $C build; fi
mkdir -p docker/secrets
# Database and migrations first: the audit signing key is registered in the database.
$C up -d db
$C run --rm migrate
if [ ! -f docker/secrets/audit-signing.pem ]; then
  chmod 777 docker/secrets
  $C run --rm --no-deps -v "$PWD/docker/secrets:/out" migrate node dist/scripts/audit-key.js generate /out/audit-signing.pem >/dev/null
  chmod 755 docker/secrets
fi
$C up -d
echo "Waiting for the console on http://localhost:8081 ..."
for i in $(seq 1 90); do curl -fsS http://localhost:8081/readyz >/dev/null 2>&1 && break; sleep 2; done

if [ ! -f docker/secrets/first-users.txt ]; then
  echo "Creating the first users (one-time passwords are shown once and saved to docker/secrets/first-users.txt)"
  $C run --rm --no-deps migrate node dist/scripts/bootstrap.js --district districts/UP-144/district.json \
    --user "governor1|Governor One|REALM_GOVERNOR|D144" --user "governor2|Governor Two|REALM_GOVERNOR|D144" \
    --user "operator1|Platform Operator|PLATFORM_OPERATOR|D144" | tee docker/secrets/first-users.txt
fi
echo "Open http://localhost:8081  (citizen app: http://localhost:8081/citizen/)"
