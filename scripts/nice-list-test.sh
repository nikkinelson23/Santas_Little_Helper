#!/usr/bin/env bash
# Rebuilds a throwaway local Postgres database from every migration, runs the
# core RLS isolation test, loads the fictional Nice List seed and runs the Nice
# List SQL tests. Plain Postgres 15+, no Docker. Never point this at Supabase.
set -euo pipefail
cd "$(dirname "$0")/.."
DB=${PGDB:-nice_list_test}
PSQL="psql -X -q -v ON_ERROR_STOP=1 -d $DB"
dropdb --if-exists "$DB" >/dev/null; createdb "$DB"
$PSQL -f scripts/supabase-shim.sql
for f in supabase/migrations/*.sql; do $PSQL -f "$f"; done
$PSQL -f supabase/tests/rls_isolation.sql
$PSQL -f supabase/seed/nice_list_seed.sql
for f in supabase/tests/nice_list_*.sql; do echo "test: $f"; $PSQL -f "$f"; done
echo "Nice List tests passed"
