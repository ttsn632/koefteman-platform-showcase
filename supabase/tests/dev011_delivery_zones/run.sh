#!/usr/bin/env bash
# DEV-011 delivery-zone SQL checks (D-13 atomic save) in a disposable PostgreSQL container WITHOUT network.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never
# have network access. Synthetic data only; the container is removed on exit.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${DEV011_PG_CONTAINER:-dev011-delivery-zones-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/dev011_delivery_zones"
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
  psql -At -c "select dev011.claims('$sub')" -c 'set role authenticated' "$@"
}

docker exec "$NAME" psql -At -U postgres -d postgres -c 'select version()'
# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS Z-MIG all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "sequential checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"

# P-01 an owner and an admin save at the same time: the second waits for the first, ends with its own
# configuration, and its audit row records the configuration the first one wrote (no lost previous state).
TENANT=d1100000-0000-4000-8000-00000000000b
psql -At -c "insert into public.tenant_users(tenant_id,user_id,role) values('$TENANT','d1100000-0000-4000-8000-0000000000a2','admin')" >/dev/null
zone() { echo "{\"is_enabled\":true,\"zones\":[{\"id\":\"d1100000-0000-4000-8000-0000000001b1\",\"name\":\"$1\",\"delivery_fee_cents\":$2,\"minimum_order_cents\":1000,\"postal_codes\":[\"$3\"]}]}"; }
member d1100000-0000-4000-8000-0000000000b1 -c 'begin' \
  -c "select public.save_delivery_settings_v1('$TENANT','$(zone Erst 111 'E1 6AN')','admin_ui')->'zones'->0->>'name'" \
  -c 'select pg_sleep(2)' -c 'commit' > "$WORK/p01a" &
A=$!
sleep 1
B=$(member d1100000-0000-4000-8000-0000000000a2 -c "select public.save_delivery_settings_v1('$TENANT','$(zone Zweit 222 'N1 9GU')','api')->'zones'->0->>'name'" | tail -1)
wait $A
grep -qx Erst "$WORK/p01a" || fail "P-01 session A result $(cat "$WORK/p01a")"
[ "$B" = Zweit ] || fail "P-01 session B result $B"
CHAIN=$(psql -At -c "select string_agg((previous->'zones'->0->>'name')||'>'||(next->'zones'->0->>'name'),',' order by created_at,id) from public.tenant_admin_audit_events where tenant_id='$TENANT' and action='delivery_settings.saved' and next->'zones'->0->>'name' in ('Erst','Zweit')")
[ "$CHAIN" = "Soho>Erst,Erst>Zweit" ] || fail "P-01 audit chain $CHAIN"
[ "$(psql -At -c "select string_agg(postal_code,',') from public.tenant_delivery_zone_postal_codes where tenant_id='$TENANT'")" = "N1 9GU" ] || fail "P-01 final postal codes"
echo "PASS P-01 concurrent saves are serialized; the last one wins completely and each audit row records what it replaced"

echo "ALL DEV-011 DELIVERY ZONE SQL CHECKS PASSED"
