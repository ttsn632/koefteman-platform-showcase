#!/usr/bin/env bash
# Customer list and newsletter with double opt-in (202610281002, docs/KUNDEN_NEWSLETTER.md): SQL checks in a disposable
# PostgreSQL container WITHOUT network: grants, the newsletter switch, the double opt-in (request, confirm, expiry,
# replaced links), unsubscribe without login and re-subscribe with a new confirmation, the consent log, rate limits, the
# purge, the customer list (accounts and guest addresses, counted orders and revenue, consent), the read log, roles and
# tenant isolation, and the newsletter tab of the customer account (202611031601: status, sign-up, one-click unsubscribe;
# 03_account_checks.sql). 202609160001_order_notification_outbox.sql contains a production Function URL, so the container
# must never have network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${CUSTOMERS_NEWSLETTER_PG_CONTAINER:-customers-newsletter-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/customers_newsletter"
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
# Supabase Auth adds auth.users.email_confirmed_at with its own migrations; the image's bare auth schema lacks it.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres \
  -c 'alter table auth.users add column if not exists email_confirmed_at timestamptz' >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  psql < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file")"; }
done
echo "PASS CN-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" > "$WORK/fixtures" 2>&1 || { cat "$WORK/fixtures" >&2; fail "fixtures"; }
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
psql < "$HERE/03_account_checks.sql" > "$WORK/account" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/account"; grep -v NOTICE "$WORK/account" >&2; fail "account checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/account"

# R-01 two confirmations of one link at once: one confirmation, logged once.
TOKEN=$(psql -tA -c "select nl.unlimit()" -c "select nl.request('c4000000-0000-4000-8000-00000000000a','race@example.invalid')->>'token'" | tail -1)
confirm() { psql -tA -c "begin" -c "select nl.confirm('$TOKEN')->>'status'" -c "select pg_sleep(1)" -c "commit"; }
confirm > "$WORK/r1" & first=$!
confirm > "$WORK/r2" & second=$!
wait "$first"; wait "$second"
results=$(cat "$WORK/r1" "$WORK/r2" | grep -v '^$' | grep -v -E '^(BEGIN|COMMIT)$' | sort | tr '\n' ' ')
[ "$results" = "already_confirmed confirmed " ] || fail "R-01 concurrent confirmations: $results"
[ "$(psql -tA -c "select count(*) from public.newsletter_consent_events e join public.newsletter_subscribers s on s.id=e.subscriber_id where s.email='race@example.invalid' and e.event='confirmed'")" = 1 ] || fail "R-01 log"
echo "PASS R-01 two concurrent confirmations of one link confirm once"
echo "ALL CUSTOMER LIST AND NEWSLETTER SQL CHECKS PASSED"
