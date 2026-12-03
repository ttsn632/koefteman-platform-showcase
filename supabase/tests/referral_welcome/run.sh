#!/usr/bin/env bash
# Freunde werben welcome offer and terms data (202611181401, docs/EMPFEHLUNGEN.md): SQL checks in a disposable
# PostgreSQL container WITHOUT network, on the fixtures of ../promotions and ../referrals: the reward coupon's products
# and conditions, the brake, the minimum of 0 for the friend, and the played-through "Köfte für 1 €" welcome reward
# (code and product in the friend's own view, 1 € in the quote and the order, redeemed afterwards, the referrer rewarded).
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never have
# network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${REFERRAL_WELCOME_PG_CONTAINER:-referral-welcome-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/referral_welcome"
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
echo "PASS WO-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$ROOT/supabase/tests/promotions/01_fixtures.sql" > "$WORK/fixtures" 2>&1 || { cat "$WORK/fixtures" >&2; fail "promotion fixtures"; }
psql < "$ROOT/supabase/tests/referrals/01_fixtures.sql" > "$WORK/fixtures" 2>&1 || { cat "$WORK/fixtures" >&2; fail "referral fixtures"; }
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
echo "ALL REFERRAL WELCOME SQL CHECKS PASSED"
