#!/usr/bin/env bash
# One-command local run for Linux/macOS: applies the schemas on first use, seeds the demo accounts, starts
# CAMPACT (8080) and DemoWallet (8765), and stops both on Ctrl+C.
#
#   export CAMPACT_PG_PASSWORD=choose-a-demo-password      # password of the database role
#   ./scripts/dev.sh
#
# Optional: PGHOST, PGPORT, DB_NAME (must look like campact_dev / campact_demo / campact_test), DB_USER,
#           CAMPACT_PORT, WALLET_PORT. The role and database must already exist (README step 2).
set -euo pipefail
cd "$(dirname "$0")/.."

PGHOST="${PGHOST:-127.0.0.1}"; PGPORT="${PGPORT:-5432}"
DB_NAME="${DB_NAME:-campact_dev}"; DB_USER="${DB_USER:-demowallet_app}"
CAMPACT_PORT="${CAMPACT_PORT:-8080}"; WALLET_PORT="${WALLET_PORT:-8765}"
: "${CAMPACT_PG_PASSWORD:?Set CAMPACT_PG_PASSWORD to the password of the database role}"
export PGPASSWORD="$CAMPACT_PG_PASSWORD"

command -v php  >/dev/null || { echo "PHP 8.1+ with pdo_pgsql is required"; exit 1; }
command -v psql >/dev/null || { echo "psql (PostgreSQL client) is required"; exit 1; }
php -m | grep -qi '^pdo_pgsql$' || { echo "PHP extension pdo_pgsql is missing (e.g. apt install php-pgsql)"; exit 1; }

PSQL=(psql -h "$PGHOST" -p "$PGPORT" -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -q)
"${PSQL[@]}" -c 'SELECT 1' >/dev/null || { echo "Cannot connect to $DB_NAME on $PGHOST:$PGPORT as $DB_USER"; exit 1; }

if [ "$("${PSQL[@]}" -At -c "SELECT count(*) FROM information_schema.schemata WHERE schema_name IN ('campact','demowallet')")" = "0" ]; then
  echo "First run: applying schemas..."
  "${PSQL[@]}" -f api/mock-payment/database/schema.sql
  "${PSQL[@]}" -f database/schema.sql
fi

DSN="pgsql:host=$PGHOST;port=$PGPORT;dbname=$DB_NAME"
export CAMPACT_PG_DSN="$DSN" CAMPACT_PG_USER="$DB_USER"
export MOCK_WALLET_PG_DSN="$DSN" MOCK_WALLET_PG_USER="$DB_USER" MOCK_WALLET_PG_PASSWORD="$CAMPACT_PG_PASSWORD"
export CAMPACT_DEMOWALLET_URL="http://127.0.0.1:$WALLET_PORT/"

php backend/seed-demo-accounts.php

pids=()
trap 'kill "${pids[@]}" 2>/dev/null || true' EXIT INT TERM
PHP_CLI_SERVER_WORKERS=4 php -S "127.0.0.1:$WALLET_PORT" -t api/mock-payment/public api/mock-payment/router.php & pids+=($!)
PHP_CLI_SERVER_WORKERS=4 php -S "127.0.0.1:$CAMPACT_PORT" router.php & pids+=($!)

for url in "http://127.0.0.1:$WALLET_PORT/api/health" "http://127.0.0.1:$CAMPACT_PORT/api/campact/health"; do
  for _ in $(seq 1 40); do curl -fs "$url" >/dev/null 2>&1 && break; sleep 0.25; done
  curl -fs "$url" >/dev/null || { echo "Not healthy: $url"; exit 1; }
done
echo
echo "CAMPACT     http://127.0.0.1:$CAMPACT_PORT   (admin / admin123, accounting / accounting123, registrar / registrar123, student / student123)"
echo "DemoWallet  http://127.0.0.1:$WALLET_PORT"
echo "Press Ctrl+C to stop."
wait
