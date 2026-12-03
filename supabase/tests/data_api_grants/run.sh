#!/usr/bin/env bash
# Data API grants (Supabase breaking change of 2026-10-30, docs/DATA_API_GRANTS.md): from that day new tables and
# sequences in public no longer get the default grants for anon, authenticated and service_role - in production, on
# preview branches and after a local `supabase db reset`. Every migration must therefore grant (or revoke) explicitly.
# This suite applies all migrations twice in disposable PostgreSQL containers WITHOUT network: once with the old
# default privileges of the supabase/postgres image and once after the revoke Supabase runs on 2026-10-30. A Data API
# role that reaches a public table, view or sequence in the old setup but has no privilege at all on it in the new one
# got its access only from the default ACL; the suite names each such object and role and the GRANT (or REVOKE) its
# migration is missing. 202609160001_order_notification_outbox.sql contains
# a production Function URL, so the containers must never have network access. No data; the containers are removed on
# exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
PREFIX=${DATA_API_GRANTS_PG_CONTAINER:-data-api-grants-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/data_api_grants"
WORK=$(mktemp -d)

cleanup() { docker rm -f "$PREFIX-legacy" "$PREFIX-explicit" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

fail() { echo "FAIL $*" >&2; exit 1; }
psql_in() { local name=$1 user=$2; shift 2; docker exec -i "$name" psql -X -q -v ON_ERROR_STOP=1 -U "$user" -d postgres "$@"; }

for mode in legacy explicit; do
  docker run -d --name "$PREFIX-$mode" --network none -e POSTGRES_PASSWORD=local-only "$IMAGE" >/dev/null
  [ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$PREFIX-$mode")" = none ] || fail "container $mode has network access"
done
for mode in legacy explicit; do
  for _ in $(seq 1 90); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$PREFIX-$mode")" = healthy ] && break
    sleep 1
  done
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$PREFIX-$mode")" = healthy ] || fail "database $mode did not become healthy"
done

# The revoke Supabase applies to existing projects on 2026-10-30 (changelog 45329), verbatim.
psql_in "$PREFIX-explicit" postgres <<'SQL'
alter default privileges for role postgres in schema public
  revoke select, insert, update, delete on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke usage, select on sequences from anon, authenticated, service_role;
SQL
# Data API privileges the default ACL hands to anon, authenticated and service_role on future public tables/sequences.
default_acl="select count(*) from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
  where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace
    and pg_get_userbyid(a.grantee) in ('anon', 'authenticated', 'service_role')
    and ((d.defaclobjtype = 'r' and a.privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE'))
      or (d.defaclobjtype = 'S' and a.privilege_type in ('USAGE', 'SELECT')))"
legacy_acl=$(psql_in "$PREFIX-legacy" postgres -At -c "$default_acl")
explicit_acl=$(psql_in "$PREFIX-explicit" postgres -At -c "$default_acl")
[ "$legacy_acl" = 18 ] || fail "G-01 legacy container has $legacy_acl default Data API privileges, expected 18 (image changed?)"
[ "$explicit_acl" = 0 ] || fail "G-01 explicit container still has $explicit_acl default Data API privileges"
echo "PASS G-01 legacy container keeps the image defaults, explicit container has the 2026-10-30 defaults"

for mode in legacy explicit; do
  # No Storage API in these containers: create the Storage tables the migrations reference.
  psql_in "$PREFIX-$mode" supabase_admin < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
  for file in "$ROOT"/supabase/migrations/*.sql; do
    psql_in "$PREFIX-$mode" postgres < "$file" > "$WORK/migration-$mode.log" 2>&1 \
      || { cat "$WORK/migration-$mode.log" >&2; fail "G-02 migration $(basename "$file") ($mode defaults)"; }
  done
done
echo "PASS G-02 all migrations applied on a fresh schema with both defaults ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"

for mode in legacy explicit; do
  psql_in "$PREFIX-$mode" postgres -At < "$HERE/grants.sql" > "$WORK/grants-$mode"
  cut -d'|' -f1-3 "$WORK/grants-$mode" | sort -u > "$WORK/roles-$mode"
done
[ -s "$WORK/grants-legacy" ] || fail "G-03 no Data API grants found at all, the query is broken"
# A role with at least one explicit privilege on an object was decided on by a migration, even when it got less than
# the old defaults (e.g. only select). A role with privileges in the legacy setup but none in the explicit one had
# its access only from the default ACL: that object has no explicit GRANT or REVOKE for that role.
missing=$(comm -23 "$WORK/roles-legacy" "$WORK/roles-explicit")
if [ -n "$missing" ]; then
  echo "FAIL G-03 these Data API roles reach a public object only through the old default privileges; from 2026-10-30" >&2
  echo "a fresh database (new table, preview branch, supabase db reset) gives them nothing. In the migration that" >&2
  echo "creates the object, grant what the role needs or revoke explicitly if it must not have access (RLS still" >&2
  echo "applies). The old defaults would have granted:" >&2
  while IFS='|' read -r kind object role; do
    privs=$(grep -F "$kind|$object|$role|" "$WORK/grants-legacy" | cut -d'|' -f4 | paste -sd, - | sed 's/,/, /g')
    echo "  missing: grant $privs on $kind $object to $role;   -- or: revoke all on $kind $object from $role;" >&2
  done <<< "$missing"
  echo "($(echo "$missing" | cut -d'|' -f1-2 | sort -u | wc -l | tr -d ' ') objects)" >&2
  exit 1
fi
echo "PASS G-03 every Data API role on every public table, view and sequence is granted or revoked explicitly ($(wc -l < "$WORK/roles-explicit" | tr -d ' ') object/role pairs)"
extra=$(comm -13 "$WORK/grants-legacy" "$WORK/grants-explicit")
[ -z "$extra" ] || fail "G-04 privileges that only exist without the old defaults (a migration depends on them):
$extra"
echo "PASS G-04 no Data API privilege exists only without the old defaults"
echo "ALL DATA API GRANTS CHECKS PASSED"
