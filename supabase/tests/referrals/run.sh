#!/usr/bin/env bash
# Referrals (202610241401, docs/EMPFEHLUNGEN.md): SQL checks in a disposable PostgreSQL container WITHOUT network, on
# the fixtures of ../promotions plus the invitees of 01_fixtures.sql: backfill of the legacy codes, grants, settings,
# claim and its fraud rules, the whole flow "A invites B" through the shop RPCs (claim, order, status change by the
# kitchen, reward code, redeeming it), minimum, cancellation before and after the reward, never a double reward, brake,
# held rewards and their approval, the optional invitee reward, the coupon admin, tenant isolation, the qualifying
# order's contact data and a reward code switched off while an open order uses it.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never have
# network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${REFERRALS_PG_CONTAINER:-referrals-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/referrals"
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
  # Accounts with legacy codes as they exist before the referral migration, for the backfill check RF-02.
  if [ "$(basename "$file")" = 202610241401_referrals.sql ]; then
    psql < "$HERE/00_before_migration.sql" > "$WORK/before.log" 2>&1 || { cat "$WORK/before.log" >&2; fail "accounts before the migration"; }
  fi
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS RF-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$ROOT/supabase/tests/promotions/01_fixtures.sql" > "$WORK/fixtures" 2>&1 || { cat "$WORK/fixtures" >&2; fail "promotion fixtures"; }
psql < "$HERE/01_fixtures.sql" > "$WORK/fixtures" 2>&1 || { cat "$WORK/fixtures" >&2; fail "referral fixtures"; }
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
echo "ALL REFERRAL SQL CHECKS PASSED"
