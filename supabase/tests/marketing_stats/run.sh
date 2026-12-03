#!/usr/bin/env bash
# Marketing statistics (202610241601, docs/MARKETING_STATISTIKEN.md): SQL checks in a disposable PostgreSQL container
# WITHOUT network, on the fixtures of ../promotions: grants, roles, range, counting rule, time zone, upselling, tenant
# isolation, buy X get Y and the referral funnel; 03_loyalty_costs.sql: the loyalty cost report (202610300701), its
# allocation per product against the scout report's tables 3.4 and 3.6 and the block Treueprogramm.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never have
# network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${MARKETING_STATS_PG_CONTAINER:-marketing-stats-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/marketing_stats"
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
echo "PASS MS-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$ROOT/supabase/tests/promotions/01_fixtures.sql" > "$WORK/fixtures" 2>&1 || { cat "$WORK/fixtures" >&2; fail "fixtures"; }
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
psql < "$HERE/03_loyalty_costs.sql" > "$WORK/loyalty" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/loyalty"; grep -v NOTICE "$WORK/loyalty" >&2; fail "loyalty cost checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/loyalty"
echo "ALL MARKETING STATS SQL CHECKS PASSED"
