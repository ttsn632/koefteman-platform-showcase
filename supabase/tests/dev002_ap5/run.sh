#!/usr/bin/env bash
# DEV-002 / AP5 SQL checks in a disposable PostgreSQL container WITHOUT network.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the
# container must never have network access. Synthetic data only; the container is removed on exit.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${AP5_PG_CONTAINER:-dev002-ap5-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/dev002_ap5"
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
echo "PASS R-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { cat "$WORK/checks" >&2; fail "sequential checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"

# Two real sessions: A takes its locks and holds them, B starts while A is still open.
epoch() { svc -c 'select extract(epoch from clock_timestamp())' | tail -1; }

# P-01 parallel claims return disjoint attempts (SKIP LOCKED) and lease each attempt once.
svc -c "select ap5_test.park_all()" >/dev/null
P01=$(svc -c "select string_agg(quote_literal(id),',') from (select ap5_test.checkout('stripe') id from generate_series(1,6)) x" | tail -1)
svc -c "select ap5_test.age(id,interval '3 minutes',false) from unnest(array[$P01]::uuid[]) id" >/dev/null
svc -c 'begin' -c "select e->>'id' from jsonb_array_elements(public.claim_checkout_reconciliation_v1(1,120,1800,600)) e" \
  -c 'select pg_sleep(3)' -c 'commit' > "$WORK/p01a" &
A=$!
sleep 1
svc -c "select e->>'id' from jsonb_array_elements(public.claim_checkout_reconciliation_v1(20,120,1800,600)) e" > "$WORK/p01b"
wait $A
grep -E '^[0-9a-f-]{36}$' "$WORK/p01a" | sort > "$WORK/p01a.ids"
grep -E '^[0-9a-f-]{36}$' "$WORK/p01b" | sort > "$WORK/p01b.ids"
[ "$(wc -l < "$WORK/p01a.ids" | tr -d ' ')" = 1 ] || fail "P-01 session A claimed $(wc -l < "$WORK/p01a.ids")"
[ "$(wc -l < "$WORK/p01b.ids" | tr -d ' ')" = 5 ] || fail "P-01 session B claimed $(wc -l < "$WORK/p01b.ids")"
[ -z "$(comm -12 "$WORK/p01a.ids" "$WORK/p01b.ids")" ] || fail "P-01 sessions claimed the same attempt"
[ "$(svc -c "select count(*) from public.checkout_attempts where id in ($P01) and reconcile_count=1 and reconcile_lease_until>now()" | tail -1)" = 6 ] \
  || fail "P-01 lease count"
echo "PASS P-01 parallel reconciliation runs claim disjoint attempts"

# P-02 webhook and reconciliation confirm the same failed order at once: one late mark, one notification.
P02=$(svc -c "select ap5_test.checkout('stripe')" | tail -1)
svc -c "select ap5_test.ready('$P02','cs_ap5_p02')" \
  -c "select public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_p02_fail','cs_ap5_p02',1500,'EUR','failed','webhook')" >/dev/null
svc -c 'begin' -c "select public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_p02_late','cs_ap5_p02',1500,'EUR','paid','webhook')" \
  -c 'select pg_sleep(3)' -c 'commit' > "$WORK/p02a" &
A=$!
sleep 1
START=$(epoch)
B=$(svc -c "select public.apply_checkout_event_v2('stripe','acct_ap5_one','reconcile:cs_ap5_p02:paid','cs_ap5_p02',1500,'EUR','paid','reconciliation')" | tail -1)
END=$(epoch)
wait $A
grep -qx t "$WORK/p02a" || fail "P-02 session A result"
[ "$B" = t ] || fail "P-02 session B result $B"
WAITED=$(awk -v a="$START" -v b="$END" 'BEGIN{printf "%.1f", b-a}')
awk -v w="$WAITED" 'BEGIN{exit !(w>=1.2)}' || fail "P-02 session B was not blocked by A ($WAITED s)"
[ "$(svc -c "select ap5_test.notifications('$P02')" | tail -1)" = 1 ] || fail "P-02 notification count"
[ "$(svc -c "select (o).payment_status||','||((o).payment_late_confirmed_at is not null) from (select ap5_test.order_of('$P02') o) x" | tail -1)" = "paid,true" ] \
  || fail "P-02 order state"
echo "PASS P-02 concurrent late confirmations: one late mark, one restaurant notification (B waited $WAITED s)"

# P-03 adopt and abandon race on the same reserved attempt: exactly one wins, state stays consistent.
race() { # $1 first action SQL, $2 second action SQL; prints "first second"
  svc -c 'begin' -c "$1" -c 'select pg_sleep(2)' -c 'commit' > "$WORK/race" &
  local pid=$!; sleep 1
  local second; second=$(svc -c "$2" | tail -1); wait $pid
  echo "$(grep -Ex '[tf]' "$WORK/race") $second"
}
P03=$(svc -c "select ap5_test.checkout('stripe')" | tail -1)
svc -c "select ap5_test.age('$P03',interval '40 minutes')" >/dev/null
[ "$(race "select public.adopt_checkout_reference_v1('$P03','cs_ap5_p03','https://checkout.invalid/p03')" \
  "select public.resolve_checkout_reconciliation_v1('$P03','abandon','abandoned_no_stripe_session')")" = "t f" ] || fail "P-03 adopt first"
[ "$(svc -c "select (a).status||','||(a).provider_reference||','||(ap5_test.order_of('$P03')).payment_status from (select ap5_test.attempt('$P03') a) x" | tail -1)" = "ready,cs_ap5_p03,pending" ] \
  || fail "P-03 adopt-first state"
P03B=$(svc -c "select ap5_test.checkout('stripe')" | tail -1)
svc -c "select ap5_test.age('$P03B',interval '40 minutes')" >/dev/null
[ "$(race "select public.resolve_checkout_reconciliation_v1('$P03B','abandon','abandoned_no_stripe_session')" \
  "select public.adopt_checkout_reference_v1('$P03B','cs_ap5_p03b','https://checkout.invalid/p03b')")" = "t f" ] || fail "P-03 abandon first"
[ "$(svc -c "select (a).status||','||coalesce((a).provider_reference,'-')||','||(ap5_test.order_of('$P03B')).payment_status from (select ap5_test.attempt('$P03B') a) x" | tail -1)" = "failed,-,failed" ] \
  || fail "P-03 abandon-first state"
echo "PASS P-03 adopt/abandon race resolves to exactly one consistent outcome"

# P-04 after release_capture two parallel payer returns reserve the capture exactly once.
P04=$(svc -c "select ap5_test.checkout('paypal')" | tail -1)
svc -c "select ap5_test.ready('$P04','AP5-P04')" \
  -c "update public.checkout_attempts set capture_started_at=now()-interval '10 minutes' where id='$P04'" \
  -c "select public.resolve_checkout_reconciliation_v1('$P04','release_capture','capture_not_found')" >/dev/null
ORDER=$(svc -c "select (ap5_test.attempt('$P04')).order_id" | tail -1)
TENANT=$(svc -c "select (ap5_test.attempt('$P04')).tenant_id" | tail -1)
RESERVE="select public.reserve_paypal_capture_v1('$ORDER','$TENANT','AP5-P04') is not null"
[ "$(race "$RESERVE" "$RESERVE")" = "t f" ] || fail "P-04 reservations"
echo "PASS P-04 released capture can be reserved exactly once by parallel returns"

echo "ALL AP5 SQL CHECKS PASSED"
