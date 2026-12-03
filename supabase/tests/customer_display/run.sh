#!/usr/bin/env bash
# Kundendisplay (202611281301_customer_display.sql, docs/KUNDENDISPLAY.md): SQL checks in a disposable PostgreSQL
# container WITHOUT network. Covers: Data API privileges (tables closed, anon only claims and reads by token); pairing
# created by desk staff of the business only (not driver, cashier, another business, a suspended one, anon); code
# single use, expiring, rate-limited per network and platform-wide; the token reads only its own Theke of its own
# business; publish by desk staff only and cleaned (never customer name, phone, address, notes or line notes); revoke
# ends the token at once; stale state is idle; the display can write nothing. 03_receipt_checks.sql (202611291431,
# digital receipt): the receipt link only for a fresh paid counter sale of the business, never from the client; token
# random (192 bit) and stored as hash only; the receipt page without customer data; expiry, rate limit, sign-up QR.
# 04_flyer_checks.sql (202611301201, flyers): owners/admins only, own folder and files only, tenant isolation (RLS and
# the display), on/off and date range, order, delete, fallback slides (shop menus, raffle only while it runs, never a
# referral slide), no customer data. 05_live_building_checks.sql (202611302300, live mitschauen): the product being
# configured reaches the display bounded, its picture only from the business's own public folder, never customer data.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never have
# network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${CUSTOMER_DISPLAY_PG_CONTAINER:-customer-display-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/customer_display"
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
echo "PASS CD-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
psql < "$HERE/03_receipt_checks.sql" > "$WORK/receipts" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/receipts"; grep -v NOTICE "$WORK/receipts" >&2; fail "receipt checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/receipts"
psql < "$HERE/04_flyer_checks.sql" > "$WORK/flyers" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/flyers"; grep -v NOTICE "$WORK/flyers" >&2; fail "flyer checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/flyers"
psql < "$HERE/05_live_building_checks.sql" > "$WORK/live" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/live"; grep -v NOTICE "$WORK/live" >&2; fail "live building checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/live"
echo "ALL CUSTOMER DISPLAY SQL CHECKS PASSED"
