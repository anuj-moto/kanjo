#!/usr/bin/env bash
# The database tests in a throwaway Postgres container, for a machine without Postgres installed (npm run test:db:docker).
# KANJO_MIGRATIONS_ONLY=1 loads the migrations only (the quick check for new SQL).
# The container is removed afterwards; nothing touches the dev stack, the test stack or a hosted project.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
NAME="kanjo-db-tests-$$"
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
docker run -d --rm --name "$NAME" -e POSTGRES_HOST_AUTH_METHOD=trust -v "$ROOT:/w:ro" postgres:17 >/dev/null   # production (Supabase) runs Postgres 17
docker exec "$NAME" bash -c 'for i in $(seq 60); do pg_isready -U postgres -q && psql -U postgres -tAc "select 1" >/dev/null 2>&1 && break; sleep 1; done'
docker exec -e KANJO_MIGRATIONS_ONLY="${KANJO_MIGRATIONS_ONLY:-}" "$NAME" bash -c 'cd /w && PGUSER=postgres bash supabase/tests/run.sh'
