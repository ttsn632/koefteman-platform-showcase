#!/usr/bin/env bash
# D1 order-received notifications, outbox retries, tenant e-mail settings and the guest
# confirmation RPC, checked in a disposable PostgreSQL container WITHOUT network.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the
# container must never have network access. Synthetic data only; the container is removed on exit.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${D1_PG_CONTAINER:-d1-notifications-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/d1_notifications"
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
svc() { psql -At -c 'set role service_role' "$@"; }
fail() { echo "FAIL $*" >&2; exit 1; }

docker exec "$NAME" psql -At -U postgres -d postgres -c 'select version()'
# Tenants that exist before the D1 migrations must keep today's sender (backfill check D-08).
seeded=0
# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  if [ $seeded = 0 ] && [[ "$(basename "$file")" == *_d1_* ]]; then
    psql < "$HERE/00_pre_d1_tenants.sql" >/dev/null
    seeded=1
  fi
  # DEV-016 refuses a database with orders but no Vault entry; this is its documented pre-step for
  # a database that must not dispatch (the value 'disabled').
  if [[ "$(basename "$file")" == *_dev016_notification_url_from_vault.sql ]]; then
    psql -c "select vault.create_secret('disabled','order_notifications_function_url')" >/dev/null
  fi
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
[ $seeded = 1 ] || fail "no D1 migration found"
echo "PASS D-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { cat "$WORK/checks" >&2; fail "sequential checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"

# P-01 two sweeper runs at once get disjoint rows (SKIP LOCKED) and lease each row once.
svc -c "select d1_test.park_outbox()" >/dev/null
P01=$(svc -c "select string_agg(quote_literal(d1_test.due_row()),',') from generate_series(1,6)" | tail -1)
svc -c 'begin' -c "select e->>'id' from jsonb_array_elements(public.claim_due_order_notifications_v1(1)) e" \
  -c 'select pg_sleep(3)' -c 'commit' > "$WORK/p01a" &
A=$!
sleep 1
svc -c "select e->>'id' from jsonb_array_elements(public.claim_due_order_notifications_v1(20)) e" > "$WORK/p01b"
wait $A
grep -E '^[0-9a-f-]{36}$' "$WORK/p01a" | sort > "$WORK/p01a.ids"
grep -E '^[0-9a-f-]{36}$' "$WORK/p01b" | sort > "$WORK/p01b.ids"
[ "$(wc -l < "$WORK/p01a.ids" | tr -d ' ')" = 1 ] || fail "P-01 session A claimed $(wc -l < "$WORK/p01a.ids")"
[ "$(wc -l < "$WORK/p01b.ids" | tr -d ' ')" = 5 ] || fail "P-01 session B claimed $(wc -l < "$WORK/p01b.ids")"
[ -z "$(comm -12 "$WORK/p01a.ids" "$WORK/p01b.ids")" ] || fail "P-01 sessions claimed the same row"
[ "$(svc -c "select count(*) from public.order_notification_outbox where id in ($P01) and dispatch_count=1 and next_attempt_at>now()" | tail -1)" = 6 ] \
  || fail "P-01 lease count"
echo "PASS P-01 parallel sweeper runs claim disjoint outbox rows"

# P-02 the webhook and the reconciliation confirm the same payment at once: one order_paid row.
P02=$(svc -c "select d1_test.online_order('stripe','cs_d1_p02')" | tail -1)
svc -c 'begin' -c "select public.apply_checkout_event_v2('stripe','acct_d1_one','evt_d1_p02','cs_d1_p02',1500,'EUR','paid','webhook')" \
  -c 'select pg_sleep(2)' -c 'commit' > "$WORK/p02a" &
A=$!
sleep 1
B=$(svc -c "select public.apply_checkout_event_v2('stripe','acct_d1_one','reconcile:cs_d1_p02:paid','cs_d1_p02',1500,'EUR','paid','reconciliation')" | tail -1)
wait $A
grep -qx t "$WORK/p02a" || fail "P-02 session A result"
[ "$B" = t ] || fail "P-02 session B result $B"
[ "$(svc -c "select count(*) from public.order_notification_outbox where order_id='$P02' and event='order_paid'" | tail -1)" = 1 ] || fail "P-02 order_paid count"
echo "PASS P-02 concurrent payment confirmations enqueue one order_paid notification"

echo "ALL D1 SQL CHECKS PASSED"
