#!/usr/bin/env bash
# Loyalty stamp cards (202610192131, stamp card 2.0 202610300401, cost plan 202610300531): SQL checks in a disposable PostgreSQL container WITHOUT network, then a race of
# two concurrent orders redeeming the same reward. 202609160001_order_notification_outbox.sql contains a production
# Function URL, so the container must never have network access. Synthetic data only; the container is removed on
# exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${LOYALTY_PG_CONTAINER:-loyalty-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/loyalty"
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
echo "PASS L-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
psql < "$HERE/03_cards_v2.sql" > "$WORK/checks_v2" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/checks_v2"; grep -v NOTICE "$WORK/checks_v2" >&2; fail "stamp card 2.0 checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks_v2"
psql < "$HERE/04_cost_plan.sql" > "$WORK/checks_plan" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/checks_plan"; grep -v NOTICE "$WORK/checks_plan" >&2; fail "cost plan checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks_plan"

# R-01 two orders of one account redeem the same reward at the same time. C3 has exactly the 5 stamps of
# "Karte 1" (Cola). The first order holds its transaction open; the second waits for the customer row, counts
# again after the first commits and is refused. Exactly one redemption exists.
TENANT=a1700000-0000-4000-8000-00000000000a
COLA=a1700000-0000-4000-8001-000000000002
C3=a1700000-0000-4000-8000-000000000203
CARD=$(psql -tA -c "select id from public.loyalty_stamp_cards where name = 'Karte 1'")
psql >/dev/null <<SQL
set role authenticated;
select lt.as_user('$C3');
insert into lt.ids values ('race_earn', lt.order('$TENANT', jsonb_build_array(lt.line('$COLA', 5))));
reset role;
select lt.complete(id) from lt.ids where name = 'race_earn';
SQL
line="lt.line('$COLA', 1, '$CARD')"
psql > "$WORK/race" 2>&1 <<SQL &
begin;
set role authenticated;
select lt.as_user('$C3');
select lt.order('$TENANT', jsonb_build_array($line)) is not null;
select pg_sleep(2);
commit;
SQL
first=$!
for _ in $(seq 1 50); do
  [ "$(psql -tA -c "select count(*) from pg_stat_activity where state = 'active' and query like '%pg_' || 'sleep(2)%'")" -gt 0 ] && break
  sleep 0.1
done
second=$(psql -tA <<SQL
set role authenticated;
select lt.as_user('$C3');
select lt.try_order('$TENANT', jsonb_build_array($line)) || ' waited ' || (clock_timestamp() - statement_timestamp() > interval '1 second');
SQL
)
second=$(echo "$second" | grep -E '^(OK|ERR:)' || true)
wait "$first" || { cat "$WORK/race" >&2; fail "R-01 first order"; }
[ "$second" = "ERR:loyalty_reward_unavailable waited true" ] || fail "R-01 the concurrent second redemption returned: $second"
[ "$(psql -tA -c "select count(*) from public.loyalty_stamp_redemptions where card_id = '$CARD'")" = 1 ] || fail "R-01 redemption count"
echo "PASS R-01 two concurrent orders of one account redeem one reward once; the second is refused after the first commits"
echo "ALL LOYALTY SQL CHECKS PASSED"
