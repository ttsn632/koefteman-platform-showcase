#!/usr/bin/env bash
# Superadmin ship B (business creation, Usta/workers/superagent grants) SQL checks in a disposable PostgreSQL container
# WITHOUT network. 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must
# never have network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
# The migrations before 202611020101 run first, then 00_before.sql creates the businesses that already exist when ship B
# arrives (to check the backfill), then the remaining migrations, fixtures and checks.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${PLATFORM_CREATE_TENANT_PG_CONTAINER:-platform-create-tenant-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/platform_create_tenant"
WORK=$(mktemp -d)
FIRST_B=202611020101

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

# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
# auth.jwt() (the aal claim of the session) comes from Supabase Auth, which this container does not run.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/auth_jwt_stub.sql" >/dev/null
before=0
for file in "$ROOT"/supabase/migrations/*.sql; do
  version=$(basename "$file" | cut -d_ -f1)
  if [ "$before" = 0 ] && [ "$version" -ge "$FIRST_B" ]; then
    psql < "$HERE/00_before.sql" >/dev/null || fail "00_before.sql"
    before=1
  fi
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
[ "$before" = 1 ] || fail "no migration at or after $FIRST_B"
echo "PASS V-MIG all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files), existing businesses before $FIRST_B"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
echo "ALL PLATFORM CREATE TENANT SQL CHECKS PASSED"
