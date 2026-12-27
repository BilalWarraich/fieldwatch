#!/usr/bin/env sh
# Writes a .env with freshly generated random secrets for local Docker Compose runs.
# Nothing secret is committed to the repository; run this once before `docker compose up`.
set -eu
cd "$(dirname "$0")/.."
if [ -f .env ]; then
  echo ".env already exists; leaving it alone." >&2
  exit 0
fi
rand() { openssl rand -hex "$1"; }
cat > .env <<ENV
POSTGRES_PASSWORD=$(rand 16)
APP_DB_PASSWORD=$(rand 16)
JWT_ACCESS_SECRET=$(rand 32)
JWT_REFRESH_SECRET=$(rand 32)
ENV
echo "Wrote .env with random local secrets."
