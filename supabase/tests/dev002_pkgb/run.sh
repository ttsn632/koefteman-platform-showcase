#!/usr/bin/env bash
# DEV-002 Package B (order-state binding) SQL checks in a disposable PostgreSQL container WITHOUT network.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the
# container must never have network access. Synthetic data only; the container is removed on exit.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${PKGB_PG_CONTAINER:-dev002-pkgb-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/dev002_pkgb"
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
# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS B-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { cat "$WORK/checks" >&2; fail "sequential checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"

# B-05 / V-K1 regression (F-08): session A holds the attempt and then the order, in the order of
# apply_checkout_event_v2 and every other attempt-first RPC; session B is a customer's claim retry
# for the same order. The claim must wait on the attempt and then succeed, never deadlock.
kv() { psql -At -c "select v from pkgb_test.kv where k='$1'"; }
DLO=$(kv dl | sed -E 's/.*"orderId": "([^"]+)".*/\1/')
DLT=$(kv dl | sed -E 's/.*"checkoutToken": "([^"]+)".*/\1/')
DLA=$(kv dl_attempt)
epoch() { svc -c 'select extract(epoch from clock_timestamp())' | tail -1; }
svc -c 'begin' -c "select 1 from public.checkout_attempts where id='$DLA' for update" -c 'select pg_sleep(2)' \
  -c "select 1 from public.orders where id='$DLO' for update" -c 'commit' > "$WORK/k1a" 2>&1 &
A=$!
sleep 1
START=$(epoch)
svc -c "select public.claim_checkout_attempt_v1('$DLO','b5000000-0000-4000-8000-000000000001','$DLT','stripe')->>'id'" > "$WORK/k1b" 2>&1 || true
END=$(epoch)
wait $A || true
if grep -h 'deadlock detected' "$WORK/k1a" "$WORK/k1b" >/dev/null; then cat "$WORK/k1a" "$WORK/k1b" >&2; fail "B-05 deadlock between claim retry and attempt->order lock order"; fi
grep -qx "$DLA" "$WORK/k1b" || { cat "$WORK/k1a" "$WORK/k1b" >&2; fail "B-05 claim retry did not return the existing attempt"; }
WAITED=$(awk -v a="$START" -v b="$END" 'BEGIN{printf "%.1f", b-a}')
awk -v w="$WAITED" 'BEGIN{exit !(w>=0.7)}' || fail "B-05 claim was not serialized behind the attempt lock ($WAITED s)"
echo "PASS B-05 (V-K1) claim retry waits on the attempt lock and completes; no deadlock (claim waited $WAITED s)"

echo "ALL PACKAGE B SQL CHECKS PASSED"
