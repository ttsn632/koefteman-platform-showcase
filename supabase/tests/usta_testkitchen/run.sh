#!/usr/bin/env bash
# Usta-Testküche seed (supabase/seed/testkueche.mjs) in a disposable PostgreSQL container WITHOUT network: every
# migration, the staging test tenant, then the Testküche twice (idempotent); the read models Usta uses answer for the
# Testküche's owner exactly what the eval catalogue reads from packages/agents/evals/tenant/testkueche.json
# (compare.mjs); the seed refuses a database with another tenant. Synthetic data only; exit 1 when a check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${USTA_TESTKITCHEN_PG_CONTAINER:-usta-testkitchen-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/usta_testkitchen"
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

docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  psql --single-transaction < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS TK-00 all migrations applied ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"

psql --single-transaction < "$ROOT/supabase/seed/staging_test_tenant.sql" > "$WORK/staging.log" 2>&1 || { cat "$WORK/staging.log" >&2; fail "staging seed"; }
node "$ROOT/supabase/seed/testkueche.mjs" --sql --keep-dates > "$WORK/seed.sql"
psql --single-transaction < "$WORK/seed.sql" > "$WORK/seed.log" 2>&1 || { cat "$WORK/seed.log" >&2; fail "TK-01 seed"; }
psql --single-transaction < "$WORK/seed.sql" > "$WORK/seed2.log" 2>&1 || { cat "$WORK/seed2.log" >&2; fail "TK-01 seed again"; }
echo "PASS TK-01 the seed loads next to the staging test tenant, and again (idempotent)"

psql < "$HERE/01_reads.sql" > "$WORK/reads.txt" 2>&1 || { cat "$WORK/reads.txt" >&2; fail "TK-02 reads"; }
node "$HERE/compare.mjs" "$WORK/reads.txt" || fail "TK-02 the read models differ from the eval fixture"
echo "PASS TK-02 usta_sortiment_read_v1, usta_price_basis_v1 and the kitchen read models answer what the eval reads; ai_price_table = evals/prices.json"

psql -c "insert into public.tenants(id,name,slug) values ('0e570000-0000-4000-8000-0000000000ff','Fremder Betrieb','fremd')" >/dev/null
if psql --single-transaction < "$WORK/seed.sql" > "$WORK/refused.log" 2>&1; then fail "TK-03 the seed ran next to another tenant"; fi
grep -q 'andere Mandanten' "$WORK/refused.log" || { cat "$WORK/refused.log" >&2; fail "TK-03 refusal message"; }
[ "$(psql -At -c "select count(*) from public.products where tenant_id='7e570000-0000-4000-8000-000000000001'")" -gt 0 ] || fail "TK-03 data lost on refusal"
echo "PASS TK-03 the seed refuses a database with another tenant and changes nothing"
echo "ALL USTA TESTKITCHEN SQL CHECKS PASSED"
