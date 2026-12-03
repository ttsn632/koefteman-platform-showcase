#!/usr/bin/env bash
# DEV-016 staging prerequisites in a disposable PostgreSQL container WITHOUT network:
# the outbox dispatch URL comes from Vault (an unconfigured database never calls out), and the
# staging seed (supabase/seed/staging_test_tenant.sql) applies cleanly and only on a staging DB.
# Synthetic data only; the container is removed on exit.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${DEV016_PG_CONTAINER:-dev016-staging-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
MIGRATION="$ROOT/supabase/migrations/202610102101_dev016_notification_url_from_vault.sql"
SEED="$ROOT/supabase/seed/staging_test_tenant.sql"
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
# Inserts one outbox row for a synthetic order inside a transaction and prints the URLs pg_net
# queued for it. The transaction is rolled back, so the pg_net worker never sees the request.
queued() {
  psql -At <<'SQL' | tail -1
begin;
insert into public.tenants(id,name,slug) values('d0160000-0000-4000-8000-000000000001','DEV-016 Test','dev016-test');
insert into public.orders(id,tenant_id,customer_name,payment_method)
 values('d0160000-0000-4000-8000-0000000000a1','d0160000-0000-4000-8000-000000000001','Test Kunde','cash');
create temp table before_ids on commit drop as select id from net.http_request_queue;
insert into public.order_notification_outbox(tenant_id,order_id,event)
 values('d0160000-0000-4000-8000-000000000001','d0160000-0000-4000-8000-0000000000a1','order_confirmed');
select coalesce(string_agg(url,','),'none') from net.http_request_queue where id not in(select id from before_ids);
rollback;
SQL
}
set_url() {
  psql -c "delete from vault.secrets where name='order_notifications_function_url'" \
    -c "select vault.create_secret('$1','order_notifications_function_url')" >/dev/null
}

# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS S-01 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"

[ "$(queued)" = none ] || fail "S-02 unconfigured database queued: $(queued)"
echo "PASS S-02 unconfigured database queues no outbound request"

set_url 'https://staging-ref.supabase.co/functions/v1/order-notifications'
[ "$(queued)" = 'https://staging-ref.supabase.co/functions/v1/order-notifications' ] || fail "S-04 configured database queued: $(queued)"
echo "PASS S-04 configured database dispatches to its own Vault URL"

set_url 'disabled'
[ "$(queued)" = none ] || fail "S-05 non-https entry queued: $(queued)"
echo "PASS S-05 a non-https Vault entry disables dispatch"

for role in anon authenticated; do
  if psql -c "set role $role" -c 'select 1 from vault.decrypted_secrets' >/dev/null 2>&1; then fail "S-06 $role can read vault.decrypted_secrets"; fi
done
echo "PASS S-06 anon and authenticated cannot read vault.decrypted_secrets"

# S-07 the migration refuses a database with orders but no Vault entry (a production that missed
# the pre-step) or a malformed one, and applies once the entry is an https:// URL or 'disabled'.
WITH_ORDER="begin;
delete from vault.secrets where name='order_notifications_function_url';
insert into public.tenants(id,name,slug) values('d0160000-0000-4000-8000-000000000002','DEV-016 Guard','dev016-guard');
insert into public.orders(tenant_id,customer_name,payment_method) values('d0160000-0000-4000-8000-000000000002','Test Kunde','cash');"
if { echo "$WITH_ORDER"; cat "$MIGRATION"; echo 'rollback;'; } | psql > "$WORK/guard.log" 2>&1; then fail "S-07 migration applied without a Vault entry"; fi
grep -q 'order_notifications_function_url is missing' "$WORK/guard.log" || { cat "$WORK/guard.log" >&2; fail "S-07 unexpected error"; }
for value in ' https://prod-ref.supabase.co/functions/v1/order-notifications' 'http://prod-ref.supabase.co/functions/v1/order-notifications' 'Disabled'; do
  if { echo "$WITH_ORDER"; echo "select vault.create_secret('$value','order_notifications_function_url');"; cat "$MIGRATION"; echo 'rollback;'; } | psql > "$WORK/guard.log" 2>&1; then
    fail "S-07 migration applied with the malformed Vault entry '$value'"
  fi
  grep -q 'order_notifications_function_url is missing' "$WORK/guard.log" || { cat "$WORK/guard.log" >&2; fail "S-07 unexpected error for '$value'"; }
done
for value in 'https://prod-ref.supabase.co/functions/v1/order-notifications' 'disabled'; do
  { echo "$WITH_ORDER"; echo "select vault.create_secret('$value','order_notifications_function_url');"; cat "$MIGRATION"; echo 'rollback;'; } | psql >/dev/null \
    || fail "S-07 migration refused although the Vault entry is '$value'"
done
echo "PASS S-07 migration refuses a database with orders until the Vault entry is an https:// URL or 'disabled'"

# S-08 the staging seed applies twice without change and refuses a database with another tenant.
psql < "$SEED" >/dev/null || fail "S-08 seed"
COUNTS="select (select count(*) from public.tenants)||'/'||(select count(*) from public.products)||'/'||(select count(*) from public.product_option_group_items)||'/'||(select count(*) from public.tenant_integrations)||'/'||(select count(*) from public.tenant_opening_hours)"
FIRST=$(psql -At -c "$COUNTS")
psql < "$SEED" >/dev/null || fail "S-08 seed second run"
[ "$FIRST" = "$(psql -At -c "$COUNTS")" ] || fail "S-08 seed is not idempotent"
[ "$FIRST" = "1/3/3/2/7" ] || fail "S-08 seed counts $FIRST"
[ "$(psql -At -c "select public.tenant_is_open('5ea90000-0000-4000-8000-000000000001',timestamptz '2026-10-10 23:00+02')")" = t ] || fail "S-08 tenant closed"
psql -c "insert into public.tenants(name,slug) values('Other','other-tenant')" >/dev/null
if psql < "$SEED" > "$WORK/seed.log" 2>&1; then fail "S-08 seed ran on a database with another tenant"; fi
grep -q 'only runs on the staging project' "$WORK/seed.log" || { cat "$WORK/seed.log" >&2; fail "S-08 unexpected seed error"; }
echo "PASS S-08 staging seed is idempotent, opens the test tenant and refuses a database with other tenants"

echo "ALL DEV-016 STAGING SQL CHECKS PASSED"
