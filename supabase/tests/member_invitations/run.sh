#!/usr/bin/env bash
# Team invitation SQL checks in a disposable PostgreSQL container WITHOUT network.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never
# have network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${MEMBER_INVITATIONS_PG_CONTAINER:-member-invitations-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/member_invitations"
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
echo "PASS V-MIG all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"

# R-01 two sessions accept the same link for the same new account at once: one membership, one acceptance.
TOKEN=$(psql -tA -c "select mi.invite('owner_a','e1000000-0000-4000-8000-00000000000a','race@example.invalid','kitchen')::jsonb->>'token'")
psql -tA -c "insert into auth.users(id,email,created_at) values ('e1000000-0000-4000-8000-000000000199','race@example.invalid',now())" >/dev/null
accept() { psql -tA -c "begin" -c "select mi.step('service', \$q\$select public.accept_tenant_invitation_for_user_v1('$TOKEN','e1000000-0000-4000-8000-000000000199','admin_ui')->>'role'\$q\$)" -c "select pg_sleep(1)" -c "commit"; }
accept > "$WORK/r1" & first=$!
accept > "$WORK/r2" & second=$!
wait "$first"; wait "$second"
results=$(cat "$WORK/r1" "$WORK/r2" | grep -v '^$' | sort | tr '\n' ' ')
[ "$results" = "ERR:P0002:invitation_invalid kitchen " ] || fail "R-01 concurrent accepts: $results"
[ "$(psql -tA -c "select count(*) from public.tenant_admin_audit_events where action='member.added' and target='e1000000-0000-4000-8000-000000000199'")" = 1 ] || fail "R-01 audit"
echo "PASS R-01 two concurrent accepts of one link add the member once"
echo "ALL MEMBER INVITATION SQL CHECKS PASSED"
