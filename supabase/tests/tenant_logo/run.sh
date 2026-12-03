#!/usr/bin/env bash
# Tenant logo checks: SQL (grants, column, RPC) and HTTP through the real Supabase Storage API and PostgREST.
# Database, Storage API and PostgREST run in disposable containers on an internal Docker network WITHOUT internet
# access (202609160001_order_notification_outbox.sql contains a production Function URL). Synthetic data only;
# containers and network are removed on exit. The Storage API creates the storage schema before the migrations
# run, exactly as in a Supabase project.
set -euo pipefail

PG_IMAGE=supabase/postgres:17.11.0.004
STORAGE_IMAGE=public.ecr.aws/supabase/storage-api:v1.82.1
REST_IMAGE=public.ecr.aws/supabase/postgrest:v16.4
ID=${TENANT_LOGO_TEST_ID:-tenant-logo-test-$$}
NET=$ID-net; DB=$ID-db; STORAGE=$ID-storage; REST=$ID-rest
PASSWORD=local-only
JWT_SECRET=local-only-jwt-secret-with-at-least-32-characters
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/tenant_logo"
WORK=$(mktemp -d)

cleanup() { docker rm -f "$DB" "$STORAGE" "$REST" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT
fail() { echo "FAIL $*" >&2; exit 1; }
psql() { docker exec -i "$DB" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
wait_for() { for _ in $(seq 1 90); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done; return 1; }

docker network create --internal "$NET" >/dev/null
[ "$(docker network inspect -f '{{.Internal}}' "$NET")" = true ] || fail "network $NET is not internal"
docker run -d --name "$DB" --network "$NET" --network-alias db -e POSTGRES_PASSWORD=$PASSWORD "$PG_IMAGE" >/dev/null
db_up() { test "$(docker inspect -f "{{.State.Health.Status}}" "$DB")" = healthy; }
wait_for db_up || fail "database did not become healthy"
docker exec "$DB" psql -At -U postgres -d postgres -c 'select version()'
# The Storage API and PostgREST log in with their own roles, as in a Supabase project.
# Without GoTrue the image keeps an older auth.uid() that reads only request.jwt.claim.sub; PostgREST sets
# request.jwt.claims, so install GoTrue's definition (the one every Supabase project has).
docker exec -i "$DB" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres >/dev/null <<SQL
alter role supabase_storage_admin with password '$PASSWORD';
alter role authenticator with password '$PASSWORD';
create or replace function auth.uid() returns uuid language sql stable as \$\$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid
\$\$;
SQL

docker run -d --name "$STORAGE" --network "$NET" \
  -e DATABASE_URL=postgresql://supabase_storage_admin:$PASSWORD@db:5432/postgres -e AUTH_JWT_SECRET=$JWT_SECRET \
  -e STORAGE_BACKEND=file -e FILE_STORAGE_BACKEND_PATH=/mnt -e TENANT_ID=stub -e REGION=local -e GLOBAL_S3_BUCKET=stub \
  -e FILE_SIZE_LIMIT=52428800 -e ENABLE_IMAGE_TRANSFORMATION=false -e LOGO_TEST_REST_URL=http://rest:3000 "$STORAGE_IMAGE" >/dev/null
storage_up() { docker exec "$STORAGE" node -e "fetch('http://localhost:5000/status').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"; }
wait_for storage_up || { docker logs "$STORAGE" | tail -20 >&2; fail "storage API did not start"; }
echo "PASS T-00 Storage API $(docker exec "$STORAGE" printenv VERSION) created the storage schema ($(psql -At -c 'select count(*) from storage.migrations') migrations)"

# Restaurants that exist before the logo migration: Köfteman with its shop domain (gets its shop logo), another
# restaurant with a shop domain and one without (both keep no logo).
for file in "$ROOT"/supabase/migrations/*.sql; do
  if [ "$(basename "$file")" = 202610201201_tenant_logo.sql ]; then
    psql -c "insert into public.tenants(id,name,slug,domain) values
      ('cafe0000-0000-4000-8000-00000000f00d','Logo Legacy','logo-legacy','bestellen.logo-legacy.example'),
      ('7e100000-0000-4000-8000-0000000000e1','Logo Legacy Other Shop','logo-legacy-other-shop','bestellen.logo-other.example'),
      ('7e100000-0000-4000-8000-0000000000e2','Logo Legacy No Shop','logo-legacy-no-shop',null)" >/dev/null
  fi
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS T-00 all migrations applied on top of the real storage schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { cat "$WORK/checks" >&2; fail "SQL checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"

docker run -d --name "$REST" --network "$NET" --network-alias rest \
  -e PGRST_DB_URI=postgresql://authenticator:$PASSWORD@db:5432/postgres -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon \
  -e PGRST_JWT_SECRET=$JWT_SECRET -e PGRST_DB_EXTRA_SEARCH_PATH=public,extensions "$REST_IMAGE" >/dev/null
rest_up() { docker exec "$STORAGE" node -e "fetch('http://rest:3000/').then(r=>process.exit(r.status<500?0:1),()=>process.exit(1))"; }
wait_for rest_up || { docker logs "$REST" | tail -20 >&2; fail "PostgREST did not start"; }
docker cp "$HERE/03_http.mjs" "$STORAGE:/tmp/tenant_logo_http.mjs" >/dev/null
docker exec "$STORAGE" node /tmp/tenant_logo_http.mjs active || fail "HTTP checks (active restaurant)"
psql -c "update public.tenants set is_active = false where id = '7e100000-0000-4000-8000-000000000001'" >/dev/null
docker exec "$STORAGE" node /tmp/tenant_logo_http.mjs suspended || fail "HTTP checks (suspended restaurant)"
echo "ALL TENANT LOGO CHECKS PASSED"
