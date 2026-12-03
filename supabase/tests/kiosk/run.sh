#!/usr/bin/env bash
# Kiosk (202611301801_order_channel_kiosk.sql, 202611301802_kiosk.sql, docs/KIOSK.md): SQL checks in a disposable
# PostgreSQL container WITHOUT network. Covers: Data API privileges (tables closed, anon only the kiosk's RPCs, the payment
# and reader RPCs service role only); pairing by owners/admins of an active business, single use, expiry, rate limit,
# hashes only; the kiosk reads its business, name and card state only; "An der Kasse bezahlen" leaves an open order out of
# the kitchen and HelloCash that cannot be accepted unpaid; the counter's payment confirms it (kitchen ticket, receipt,
# drinks only ready); Storno rules; the kiosk's own Solo (never the Theke's or another kiosk's), the order only after
# SumUp confirmed exactly the server's amount, once, with the digital receipt link; rate limit per kiosk; "Kiosk trennen";
# suspended business. 202609160001_order_notification_outbox.sql contains a production Function URL, so the container
# must never have network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${KIOSK_PG_CONTAINER:-kiosk-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/kiosk"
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
echo "PASS K-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" > "$WORK/fixtures" 2>&1 || { cat "$WORK/fixtures" >&2; fail "fixtures"; }
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
echo "ALL KIOSK SQL CHECKS PASSED"
