#!/usr/bin/env bash
# Abuse protection (202610191701): SQL checks in a disposable PostgreSQL container, then the same limits end to end
# through a real PostgREST (the API the shop calls). Both containers sit on an --internal Docker network WITHOUT
# internet access: 202609160001_order_notification_outbox.sql contains a production Function URL. Synthetic data
# only; containers and network are removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
REST_IMAGE=${ABUSE_PROTECTION_POSTGREST_IMAGE:-public.ecr.aws/supabase/postgrest:v16.4}
NAME=${ABUSE_PROTECTION_PG_CONTAINER:-abuse-protection-sqltest-$$}
REST=$NAME-rest
NET=$NAME-net
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/abuse_protection"
WORK=$(mktemp -d)

cleanup() { docker rm -f "$REST" "$NAME" >/dev/null 2>&1 || true; docker network rm "$NET" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

docker network create --internal "$NET" >/dev/null
[ "$(docker network inspect -f '{{.Internal}}' "$NET")" = true ] || { echo "network is not internal" >&2; exit 1; }
docker run -d --name "$NAME" --network "$NET" -e POSTGRES_PASSWORD=local-only "$IMAGE" >/dev/null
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
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"

# ---------------------------------------------------------------------------------------------
# End to end through PostgREST. curl runs inside the database container (same internal network) and plays
# Cloudflare: it sets cf-connecting-ip, which Cloudflare overwrites on every real request.
# ---------------------------------------------------------------------------------------------
psql -c "delete from public.rate_limit_counters; delete from public.rate_limit_denials;" >/dev/null
# authenticator is reserved in the Supabase image; only supabase_admin may give it the local password.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres -c "alter role authenticator with login password 'local-only'" >/dev/null
docker run -d --name "$REST" --network "$NET" -e PGRST_DB_URI="postgres://authenticator:local-only@$NAME:5432/postgres" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET=local-only-jwt-secret-with-32-characters \
  "$REST_IMAGE" >/dev/null
for _ in $(seq 1 60); do
  docker exec "$NAME" curl -s -o /dev/null "http://$REST:3000/" && break
  sleep 1
done
docker exec "$NAME" curl -s -o /dev/null "http://$REST:3000/" || { docker logs "$REST" >&2; fail "PostgREST did not start"; }
echo "PASS E-00 PostgREST $(docker exec "$NAME" curl -sI "http://$REST:3000/" | tr -d '\r' | sed -n 's/^[Ss]erver: //p') answers"

TENANT_A=ab500000-0000-4000-8000-00000000000a
PRODUCT_A=ab500000-0000-4000-8001-00000000000a
# order <client ip> <email> [x-forwarded-for]: places a guest cash order like the shop; prints the HTTP status, the
# response headers go to $WORK/headers and the body to $WORK/body.
order() {
  docker exec "$NAME" curl -s -D - -o /tmp/body -w '%{http_code}' -X POST "http://$REST:3000/rpc/create_public_order_secure_v1" \
    -H 'content-type: application/json' -H "cf-connecting-ip: $1" ${3:+-H "x-forwarded-for: $3"} \
    -d "{\"p_tenant_id\":\"$TENANT_A\",\"p_customer\":{\"name\":\"E2E Gast\",\"email\":\"$2\",\"phone\":\"0\"},\"p_order_type\":\"pickup\",
      \"p_payment_method\":\"stripe\",\"p_notes\":null,\"p_delivery_address\":null,\"p_items\":[{\"product_id\":\"$PRODUCT_A\"}]}" > "$WORK/response"
  docker exec "$NAME" cat /tmp/body > "$WORK/body"
  tail -c 3 "$WORK/response"
}

# E-01 bulk unpaid online orders from one client: 15 go through, the 16th gets 429 with Retry-After and the German-
# translatable code, creates no order, and the denial is stored (the RPC returns instead of raising, so PostgREST commits).
for i in $(seq 1 15); do
  status=$(order 198.51.100.77 "bulk$i@example.invalid")
  [ "$status" = 200 ] || { cat "$WORK/body" >&2; fail "E-01 order $i status $status"; }
done
status=$(order 198.51.100.77 bulk16@example.invalid)
[ "$status" = 429 ] || { cat "$WORK/body" >&2; fail "E-01 16th order status $status"; }
grep -qi '^retry-after: [1-9][0-9]*' "$WORK/response" || { cat "$WORK/response" >&2; fail "E-01 Retry-After header missing"; }
grep -q '"code" *: *"rate_limited"' "$WORK/body" || { cat "$WORK/body" >&2; fail "E-01 body"; }
grep -q 'orderId' "$WORK/body" && fail "E-01 refused response carries an order"
[ "$(psql -tA -c "select count(*) from public.orders where customer_email like 'bulk%@example.invalid'")" = 15 ] || fail "E-01 order count"
[ "$(psql -tA -c "select denied from public.rate_limit_denials where tenant_id='$TENANT_A' and action='order_create' and subject='ip'")" = 1 ] \
  || fail "E-01 denial not stored"
echo "PASS E-01 PostgREST: 15 unpaid online orders per client, the 16th gets HTTP 429 + Retry-After, no order, denial stored"

# E-02 rotating x-forwarded-for does not help: the address comes from cf-connecting-ip only.
for i in 1 2 3; do
  status=$(order 198.51.100.77 "spoof$i@example.invalid" "10.0.0.$i")
  [ "$status" = 429 ] || fail "E-02 spoofed x-forwarded-for $i status $status"
done
status=$(order 198.51.100.78 other@example.invalid)
[ "$status" = 200 ] || { cat "$WORK/body" >&2; fail "E-02 another client status $status"; }
echo "PASS E-02 a spoofed x-forwarded-for does not bypass the limit; another client still orders"

# E-03 an e-mail address is not limited: 25 orders with one address from different clients all go through, so
# nobody can lock a customer out by ordering with their address.
for i in $(seq 1 25); do
  status=$(order "192.0.2.$i" same@example.invalid)
  [ "$status" = 200 ] || { cat "$WORK/body" >&2; fail "E-03 order $i of one e-mail address status $status"; }
done
echo "PASS E-03 one e-mail address from 25 clients: every order goes through"

# E-04 diagnostics through the API: a request with cf-connecting-ip reports a usable address, without one it does not.
seen=$(docker exec "$NAME" curl -s -X POST "http://$REST:3000/rpc/rate_limit_diagnostics_v1" -H 'content-type: application/json' -H 'cf-connecting-ip: 203.0.113.1' -d '{}')
unseen=$(docker exec "$NAME" curl -s -X POST "http://$REST:3000/rpc/rate_limit_diagnostics_v1" -H 'content-type: application/json' -d '{}')
[ "$(echo "$seen" | tr -d ' ')" = '{"apiRequest":true,"clientAddressSeen":true}' ] || fail "E-04 diagnostics with address: $seen"
[ "$(echo "$unseen" | tr -d ' ')" = '{"apiRequest":true,"clientAddressSeen":false}' ] || fail "E-04 diagnostics without address: $unseen"
echo "PASS E-04 diagnostics through PostgREST"

echo "ALL ABUSE PROTECTION CHECKS PASSED"
