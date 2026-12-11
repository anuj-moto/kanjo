#!/usr/bin/env bash
# Database tests.
#   Default: a throwaway local Postgres (creates and drops a database called kanjo_test).
#   On Supabase's own database: run `supabase start` and `supabase db reset` (applies the migration), then
#     DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres bash supabase/tests/run.sh
#   That mode skips 00_setup_local.sql, because Supabase already has the roles and auth.uid() it imitates.
# Test files run in name order: every file named NN_*.sql here except 00_setup_local.sql. A new test is a new file;
# nothing else needs editing.
set -euo pipefail
cd "$(dirname "$0")"
TESTS=(); for t in [0-9][0-9]_*.sql; do [ "$t" = "00_setup_local.sql" ] || TESTS+=(-f "$t"); done
# KANJO_MIGRATIONS_ONLY=1 loads the migrations and stops there: the quick check that new SQL applies cleanly.
if [ -n "${KANJO_MIGRATIONS_ONLY:-}" ]; then TESTS=(); fi
if [ -n "${DATABASE_URL:-}" ]; then
  TARGET="$DATABASE_URL"
  FILES=(${TESTS[@]+"${TESTS[@]}"})   # ${a[@]+...}: an empty list is fine under set -u, even in macOS's bash 3.2
else
  DB="${KANJO_TEST_DB:-kanjo_test}"
  dropdb --if-exists "$DB" >/dev/null 2>&1 || true
  createdb "$DB"
  TARGET="$DB"
  MIGRATIONS=(); for m in ../migrations/*.sql; do MIGRATIONS+=(-f "$m"); done   # every migration, in order
  FILES=(-f 00_setup_local.sql ${MIGRATIONS[@]+"${MIGRATIONS[@]}"} ${TESTS[@]+"${TESTS[@]}"})
fi
psql -X -v ON_ERROR_STOP=1 -d "$TARGET" ${FILES[@]+"${FILES[@]}"} 2>&1 | sed -n 's/^.*NOTICE:  //p; /^  seed/p; /ERROR/p'
if [ -n "${KANJO_MIGRATIONS_ONLY:-}" ]; then echo "All migrations applied."; else echo "All database tests passed."; fi
