#!/usr/bin/env bash
# Usta E-Mails (202612030231_usta_mail.sql): SQL checks in a disposable PostgreSQL container WITHOUT network.
# Covers: Data API privileges (the four tables read-only for owners and admins of their own business, writes and the
# service RPCs closed to clients); the area E-Mails off by default; the route of an address (exact before catch-all,
# unknown address none, enabled only with Usta and the area on); a received mail recorded once per Message-ID with its
# event (not for silent mails) and Usta's reply draft in the thread, an event or draft that does not fit never costing
# the mail; drafts only by owners and admins with the area on (recipients, subject, text, Belege of the business only,
# at most 5 and 10 MB); "Senden" refused for the source ai and claimed once (no double send; a stale or unconfirmed
# send claimed again with the same attempt, an unconfirmed one not changed); the outcome recorded by the service role
# only; a sent reply closes its mail and event; "Erledigt" audited; the 30-day purge of texts; the settings operator-only
# and audited; the Vorführ-Modus (overview and draft cards masked; text, drafting, changing, discarding, sending refused).
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never have
# network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${USTA_MAIL_PG_CONTAINER:-usta-mail-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/usta_mail"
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
echo "PASS M-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
echo "ALL USTA MAIL SQL CHECKS PASSED"
