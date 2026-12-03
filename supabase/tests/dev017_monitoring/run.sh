#!/usr/bin/env bash
# DEV-017 health snapshot, alert settings and alert-run state, checked in a disposable PostgreSQL
# container WITHOUT network. 202609160001_order_notification_outbox.sql contains a production Function URL,
# so the container must never have network access. Synthetic data only; the container is removed on exit.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${DEV017_PG_CONTAINER:-dev017-monitoring-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/dev017_monitoring"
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
echo "PASS M-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" > "$WORK/fixtures" 2>&1 || { cat "$WORK/fixtures" >&2; fail "fixtures"; }
# 02_checks.sql includes the seed file by relative path, so both are copied into the container.
docker exec "$NAME" mkdir -p /m17/supabase/tests/dev017_monitoring /m17/supabase/seed
docker cp "$HERE/02_checks.sql" "$NAME:/m17/supabase/tests/dev017_monitoring/02_checks.sql" >/dev/null
docker cp "$ROOT/supabase/seed/platform_alert_settings.sql" "$NAME:/m17/supabase/seed/platform_alert_settings.sql" >/dev/null
docker exec "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres -f /m17/supabase/tests/dev017_monitoring/02_checks.sql > "$WORK/checks" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
echo "ALL DEV-017 MONITORING SQL CHECKS PASSED"
