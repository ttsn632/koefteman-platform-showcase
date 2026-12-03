#!/usr/bin/env bash
# D3 order-acceptance pause SQL checks in a disposable PostgreSQL container WITHOUT network.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the
# container must never have network access. Synthetic data only; the container is removed on exit.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${D3_PG_CONTAINER:-d3-order-pause-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/d3_order_pause"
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
# Runs SQL as a signed-in tenant member: $1 user id, remaining args are psql -c commands.
member() {
  local sub=$1; shift
  psql -At -c 'set role authenticated' \
    -c "select set_config('request.jwt.claim.sub','$sub',false), set_config('request.jwt.claims','{\"sub\":\"$sub\",\"role\":\"authenticated\"}',false)" "$@"
}

docker exec "$NAME" psql -At -U postgres -d postgres -c 'select version()'
# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS D-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { cat "$WORK/checks" >&2; fail "sequential checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"

# P-01 two staff members change the state at the same time: the second waits for the first, and its
# audit row records the state the first one set (no lost previous state).
TENANT=d3000000-0000-4000-8000-000000000001
member d3000000-0000-4000-8000-0000000000a2 -c 'begin' \
  -c "select public.set_order_acceptance_v1('$TENANT','paused',now()+interval '1 hour',null,'admin_ui')->>'state'" \
  -c 'select pg_sleep(2)' -c 'commit' > "$WORK/p01a" &
A=$!
sleep 1
B=$(member d3000000-0000-4000-8000-0000000000a1 -c "select public.set_order_acceptance_v1('$TENANT','open',null,null,'api')->>'state'" | tail -1)
wait $A
grep -qx paused "$WORK/p01a" || fail "P-01 session A result $(cat "$WORK/p01a")"
[ "$B" = open ] || fail "P-01 session B result $B"
LAST=$(psql -At -c "select string_agg(previous_mode||'>'||mode,',' order by created_at,id) from (select * from public.tenant_order_acceptance_events where tenant_id='$TENANT' order by created_at desc,id desc limit 2) e")
[ "$LAST" = "closed_today>paused,paused>open" ] || fail "P-01 audit chain $LAST"
[ "$(psql -At -c "select mode from public.tenant_order_acceptance where tenant_id='$TENANT'")" = open ] || fail "P-01 final state"
echo "PASS P-01 concurrent changes are serialized; each audit row records the state it replaced"

echo "ALL D3 ORDER PAUSE SQL CHECKS PASSED"
