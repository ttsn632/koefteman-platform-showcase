#!/usr/bin/env bash
# Order numbers (202610171001): backfill of existing orders, uniqueness, ascending order, guards and concurrent
# inserts, checked in a disposable PostgreSQL container WITHOUT network.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the
# container must never have network access. Synthetic data only; the container is removed on exit.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${ORDER_NUMBERS_PG_CONTAINER:-order-numbers-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/order_numbers"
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
TENANT_A=ab000000-0000-4000-8000-000000000001

docker exec "$NAME" psql -At -U postgres -d postgres -c 'select version()'
# Orders that exist before the order-number migration, so its backfill has something to number.
seeded=0
# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  if [ $seeded = 0 ] && [[ "$(basename "$file")" == *_order_numbers.sql ]]; then
    psql < "$HERE/00_pre_order_numbers.sql" >/dev/null
    seeded=1
  fi
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
[ $seeded = 1 ] || fail "no order-number migration found"
echo "PASS N-00 all migrations applied, the order-number migration on a database with orders ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { cat "$WORK/checks" >&2; fail "sequential checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"

# P-01 eight sessions order at once, four as signed-in shop customers (…d1-…d4; guests may not pay cash) through
# the public RPC and four as direct inserts, 50 orders each: every insert succeeds, every number is unique, and each session's numbers ascend.
BEFORE=$(psql -At -c "select count(*) from public.orders where tenant_id='$TENANT_A'")
pids=()
for s in 1 2 3 4 5 6 7 8; do
  {
    if [ $s -le 4 ]; then
      echo 'set role authenticated;'
      echo "set request.jwt.claim.sub = 'ab000000-0000-4000-8000-0000000000d$s';"
      echo "set request.jwt.claims = '{\"sub\":\"ab000000-0000-4000-8000-0000000000d$s\",\"role\":\"authenticated\"}';"
      for _ in $(seq 1 50); do echo "select order_numbers_test.place('cash')->>'orderNumber';"; done
    else
      for _ in $(seq 1 50); do echo "select order_numbers_test.insert_order('$TENANT_A','P01-$s');"; done
    fi
  } > "$WORK/p01-$s.sql"
  psql -At < "$WORK/p01-$s.sql" > "$WORK/p01-$s.out" 2> "$WORK/p01-$s.err" &
  pids+=($!)
done
for i in "${!pids[@]}"; do wait "${pids[$i]}" || { cat "$WORK/p01-$((i+1)).err" >&2; fail "P-01 session $((i+1)) failed"; }; done
for s in 1 2 3 4 5 6 7 8; do
  [ "$(grep -cE '^[0-9]+$' "$WORK/p01-$s.out")" = 50 ] || fail "P-01 session $s returned $(wc -l < "$WORK/p01-$s.out") lines"
  sort -n -c "$WORK/p01-$s.out" 2>/dev/null || fail "P-01 session $s numbers not ascending"
  [ "$(uniq -d "$WORK/p01-$s.out" | wc -l | tr -d ' ')" = 0 ] || fail "P-01 session $s repeated a number"
done
AFTER=$(psql -At -c "select count(*)||' '||count(distinct order_number) from public.orders where tenant_id='$TENANT_A'")
[ "$AFTER" = "$((BEFORE + 400)) $((BEFORE + 400))" ] || fail "P-01 orders/distinct numbers $AFTER, expected $((BEFORE + 400))"
[ "$(cat "$WORK"/p01-*.out | sort -n | uniq -d | wc -l | tr -d ' ')" = 0 ] || fail "P-01 two sessions got the same number"
echo "PASS P-01 8 concurrent sessions placed 400 orders: none failed, all numbers unique and ascending per session"

# P-02 a second order waits for the first order's transaction and gets a higher number; P-03 the same for the
# very first order of a new tenant, while its counter row is still being created.
psql -c "insert into public.tenants(id,name,slug) values('ab000000-0000-4000-8000-000000000005','Nummern D','nummern-d')"
for case in "P-02 $TENANT_A" "P-03 ab000000-0000-4000-8000-000000000005"; do
  set -- $case
  psql -At -c 'begin' -c "select order_numbers_test.insert_order('$2','$1 erste')" -c 'select pg_sleep(2)' -c 'commit' > "$WORK/first" &
  A=$!
  sleep 1
  START=$(date +%s)
  SECOND=$(psql -At -c "select order_numbers_test.insert_order('$2','$1 zweite')" | tail -1)
  WAITED=$(( $(date +%s) - START ))
  wait $A || fail "$1 first session"
  FIRST=$(grep -E '^[0-9]+$' "$WORK/first" | tail -1)
  [ -n "$FIRST" ] && [ "$SECOND" -gt "$FIRST" ] || fail "$1 first=$FIRST second=$SECOND"
  [ "$WAITED" -ge 1 ] || fail "$1 second insert did not wait for the first ($WAITED s)"
  echo "PASS $1 the second order waited for the first and got the higher number ($FIRST < $SECOND)"
done

echo "ALL ORDER NUMBER SQL CHECKS PASSED"
