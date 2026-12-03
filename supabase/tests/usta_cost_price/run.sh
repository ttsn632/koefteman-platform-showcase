#!/usr/bin/env bash
# Usta in Sortiment: the price check on a changed purchase price (202611032401, formula without double VAT 202611032901) SQL checks in a disposable PostgreSQL container WITHOUT network.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never
# have network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${USTA_COST_PRICE_PG_CONTAINER:-usta-cost-price-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/usta_cost_price"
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
  psql --single-transaction < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS CP-00 all migrations applied, one transaction per file as in B5 ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
# CP-00b The formula fix (202611032901_usta_price_formula_gross.sql) only replaces two functions: applied again over the
# data the checks left (products with EKs, open, accepted, rejected and stale proposals, audit rows), no product, no
# proposal and no audit row changes and none is added.
FIX="$ROOT/supabase/migrations/202611032901_usta_price_formula_gross.sql"
snapshot() { psql -At -c "select (select count(*) from public.products), (select md5(coalesce(string_agg(p::text, '|' order by p.id), '')) from public.products p),
  (select count(*) from public.agent_proposals), (select md5(coalesce(string_agg(a::text, '|' order by a.id), '')) from public.agent_proposals a),
  (select count(*) from public.tenant_admin_audit_events)"; }
before=$(snapshot)
[ "$(echo "$before" | cut -d'|' -f3)" -gt 0 ] || fail "CP-00b needs proposals to compare"
psql --single-transaction < "$FIX" > "$WORK/fix.log" 2>&1 || { cat "$WORK/fix.log" >&2; fail "CP-00b migration $(basename "$FIX")"; }
after=$(snapshot)
[ "$before" = "$after" ] || fail "CP-00b the formula migration changed data: $before -> $after"
echo "PASS CP-00b $(basename "$FIX") changes no product, files no proposal, recalculates nothing (products, proposals and audit unchanged: $before)"
echo "ALL USTA COST PRICE SQL CHECKS PASSED"
