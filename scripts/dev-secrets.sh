#!/usr/bin/env sh
# Writes a .env with freshly generated random secrets for local Docker Compose runs.
# Nothing secret is committed to the repository; run this once before `docker compose up`.
# Re-running it keeps existing values and only adds keys that a newer version introduced.
set -eu
cd "$(dirname "$0")/.."
touch .env
added=0
for pair in POSTGRES_PASSWORD:16 APP_DB_PASSWORD:16 JWT_ACCESS_SECRET:32 JWT_REFRESH_SECRET:32 S3_ACCESS_KEY:10 S3_SECRET_KEY:20; do
  key=${pair%%:*}
  bytes=${pair##*:}
  if ! grep -q "^${key}=" .env; then
    echo "${key}=$(openssl rand -hex "$bytes")" >> .env
    added=$((added + 1))
  fi
done
echo "Local secrets ready in .env (${added} new)."
