#!/usr/bin/env bash
# Local-only: builds a throwaway database from the shim + all migrations (plus The Nice List's
# migrations from EXTRA_MIGRATIONS_DIR while that PR is open) and starts PostgREST for the
# appreciation integration tests.
#   PGHOST=... PGPORT=... PGUSER=postgres POSTGREST_BIN=/path/to/postgrest test/appreciation/setup-db.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
DB=${PGDATABASE:-slh_test}
PSQL="psql -X -q -v ON_ERROR_STOP=1 -d $DB"
dropdb --if-exists "$DB"; createdb "$DB"
$PSQL -f scripts/supabase-shim.sql
files=$(ls supabase/migrations/*.sql ${EXTRA_MIGRATIONS_DIR:+$EXTRA_MIGRATIONS_DIR/*.sql} | awk -F/ '{print $NF" "$0}' | sort | uniq | cut -d' ' -f2)
for f in $files; do $PSQL -f "$f" 2>&1 | grep -v NOTICE || true; done
# Hosted Supabase grants these; the shim doesn't.
$PSQL -c "grant usage on schema extensions to anon, authenticated, service_role"
$PSQL -c "do \$\$ begin if not exists (select from pg_roles where rolname='authenticator') then create role authenticator login password 'authenticator' noinherit; end if; end \$\$; grant anon, authenticated to authenticator;"
echo "database $DB ready"
if [ -n "${POSTGREST_BIN:-}" ]; then
  pkill -f "$POSTGREST_BIN" 2>/dev/null || true
  PGRST_DB_URI="postgres://authenticator:authenticator@${PGHOST:-localhost}:${PGPORT:-5432}/$DB" \
  PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon PGRST_SERVER_PORT=${PGRST_PORT:-54331} \
  PGRST_JWT_SECRET=${PGRST_JWT_SECRET:-local-test-secret-local-test-secret-123} \
    nohup "$POSTGREST_BIN" > /tmp/postgrest.log 2>&1 &
  sleep 2; echo "postgrest on port ${PGRST_PORT:-54331}"
fi
