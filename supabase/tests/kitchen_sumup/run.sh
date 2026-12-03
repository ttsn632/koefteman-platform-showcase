#!/usr/bin/env bash
# Kitchen host Solo checkout limit (202611271401): consume_rate_limit_v1 counts the Theke's SumUp requests on the kitchen host
# per client network (kitchen_sumup_start, kitchen_sumup_poll). SQL checks in a disposable PostgreSQL container
# WITHOUT network: 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must
# never have network access. Synthetic data only; the container is removed on exit.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${KITCHEN_SUMUP_PG_CONTAINER:-kitchen-sumup-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/kitchen_sumup"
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

# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS KS-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { cat "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
echo "ALL KITCHEN SUMUP SQL CHECKS PASSED"
