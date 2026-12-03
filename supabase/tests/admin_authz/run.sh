#!/usr/bin/env bash
# Admin authorization (role model A, payee binding, team management) SQL checks in a disposable
# PostgreSQL container WITHOUT network. 202609160001_order_notification_outbox.sql contains a production
# Function URL, so the container must never have network access. Synthetic data only; the container is
# removed on exit. Exit 1 when any case or scenario fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${ADMIN_AUTHZ_PG_CONTAINER:-admin-authz-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/admin_authz"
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
echo "PASS A-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
cat "$HERE/02_cases.sql" "$HERE/03_report.sql" | psql > "$WORK/cases" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/cases"; grep -v NOTICE "$WORK/cases" >&2; fail "cases"; }
sed -n 's/.*NOTICE:  //p' "$WORK/cases"
psql < "$HERE/04_scenarios.sql" > "$WORK/scenarios" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/scenarios"; grep -v NOTICE "$WORK/scenarios" >&2; fail "scenarios"; }
sed -n 's/.*NOTICE:  //p' "$WORK/scenarios"

# R-01 two sessions: owner_d demotes coowner_d to admin and holds the team lock; coowner_d meanwhile tries to
# make staff_d an owner. Once the demotion commits, coowner_d is no longer an owner and must be refused.
psql < "$HERE/05_race_fixtures.sql" >/dev/null
psql > "$WORK/race" 2>&1 <<'SQL' &
begin;
select aa.become('owner_d');
select public.set_tenant_member_role_v1('a0a00000-0000-4000-8000-00000000000d','a0a00000-0000-4000-8000-000000000142','admin') is not null;
select pg_sleep(2);
commit;
SQL
remover=$!
for _ in $(seq 1 50); do
  [ "$(psql -tA -c "select count(*) from pg_locks where locktype = 'advisory' and granted")" -gt 0 ] && break
  sleep 0.1
done
race=$(psql -tA -c "select aa.step('coowner_d', \$q\$select public.set_tenant_member_role_v1('a0a00000-0000-4000-8000-00000000000d','a0a00000-0000-4000-8000-000000000143','owner')::text\$q\$)")
wait "$remover" || { cat "$WORK/race" >&2; fail "R-01 demotion"; }
[ "$race" = "ERR:42501" ] || fail "R-01 demoted owner granted the owner role: $race"
[ "$(psql -tA -c "select role from public.tenant_users where tenant_id = 'a0a00000-0000-4000-8000-00000000000d' and user_id = 'a0a00000-0000-4000-8000-000000000143'")" = staff ] || fail "R-01 staff role changed"
echo "PASS R-01 an owner demoted while their team change waits for the lock is refused once the demotion commits"
echo "ALL ADMIN AUTHORIZATION SQL CHECKS PASSED"
