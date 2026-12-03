#!/usr/bin/env bash
# Role "Kasse" (cashier, 202610281101/202610281102): allowed and refused paths — disposable Postgres WITHOUT network.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${CASHIER_ROLE_PG_CONTAINER:-cashier-role-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/cashier_role"
WORK=$(mktemp -d)

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

docker run -d --name "$NAME" --network none -e POSTGRES_PASSWORD=local-only "$IMAGE" >/dev/null
[ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$NAME")" = none ] || { echo "container has network access" >&2; exit 1; }
for _ in $(seq 1 90); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$NAME")" = healthy ] && break
  sleep 1
done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$NAME")" = healthy ] || { echo "database did not become healthy" >&2; exit 1; }

psql() { docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
fail() { echo "FAIL $*" >&2; exit 1; }

docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
# One transaction per file, as the release runbook applies them (B5): a new enum value is unusable in its own
# transaction, so this is what proves the split into 202610281101 and 202610281102.
for file in "$ROOT"/supabase/migrations/*.sql; do
  psql --single-transaction < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS K-00 all migrations applied"

psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/out" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/out"; grep -v NOTICE "$WORK/out" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/out"
echo "PASS cashier_role"
