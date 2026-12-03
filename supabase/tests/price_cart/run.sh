#!/usr/bin/env bash
# Price run (202610231002, docs/PREISBERECHNUNG.md): the golden test of price_cart. In a disposable PostgreSQL container
# WITHOUT network it applies every migration before 202610231002, places about a hundred carts through
# create_public_order_secure_v1 (02_cases.sql: products, options, menus, rewards, delivery zones, refusals) and records
# what each one gives; then it applies the price_cart migration and the rest, places the same carts through the new v1,
# through create_public_order_secure_v2 and through quote_cart_v1, and compares (04_checks.sql). Every case is rolled
# back, so each starts from the same data. 202609160001_order_notification_outbox.sql contains a production Function
# URL, so the container must never have network access. Synthetic data only; the container is removed on exit.
# Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${PRICE_CART_PG_CONTAINER:-price-cart-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/price_cart"
SPLIT=202610231002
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
run_sql() { # file [psql args...]: prints the PASS notices, fails with the output on an error
  local file=$1; shift
  psql "$@" < "$file" > "$WORK/out" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/out"; grep -v NOTICE "$WORK/out" >&2; fail "$(basename "$file")"; }
  sed -n 's/.*NOTICE:  //p' "$WORK/out"
}

# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
apply() { psql < "$1" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$1")"; }; }
before=0; after=0
for file in "$ROOT"/supabase/migrations/*.sql; do
  [ "$(basename "$file" | cut -d_ -f1)" \< "$SPLIT" ] || continue
  apply "$file"; before=$((before + 1))
done
[ -f "$ROOT/supabase/migrations/${SPLIT}_price_cart.sql" ] || fail "migration ${SPLIT}_price_cart.sql missing"
echo "PASS P-00 $before migrations before $SPLIT applied on a fresh schema"

psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_cases.sql" >/dev/null
echo "select pc.run('before');" | psql >/dev/null
psql > "$WORK/expect" 2>&1 <<'SQL' || { cat "$WORK/expect" >&2; fail "P-01 a case did not give its expected outcome before the migration"; }
do $$ declare v_bad text; begin
  select string_agg(format('%s: expected %s, got %s', c.name, c.expect, r.result), E'\n') into v_bad
  from pc.cases c join pc.results r on r.phase = 'before' and r.name = c.name where not pc.matches(r.result, c.expect);
  if v_bad is not null then raise exception E'%', v_bad; end if;
  raise notice 'PASS P-01 all % carts give their expected outcome through the order RPC before the migration (% placed, % refused)',
    (select count(*) from pc.cases), (select count(*) from pc.results where phase = 'before' and (result ->> 'ok')::boolean),
    (select count(*) from pc.results where phase = 'before' and not (result ->> 'ok')::boolean);
end $$;
SQL
sed -n 's/.*NOTICE:  //p' "$WORK/expect"
run_sql "$HERE/03_persist.sql"

for file in "$ROOT"/supabase/migrations/*.sql; do
  [ "$(basename "$file" | cut -d_ -f1)" \< "$SPLIT" ] && continue
  apply "$file"; after=$((after + 1))
done
echo "PASS P-00 $after migrations from $SPLIT on applied over the recorded data"
echo "select pc.run('after_v1'); select pc.run('after_v2'); select pc.run('quote');" | psql >/dev/null
run_sql "$HERE/04_checks.sql"
echo "ALL PRICE CART SQL CHECKS PASSED"
