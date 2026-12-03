#!/usr/bin/env bash
# Menu banner (202610231701, 202610241201, 202611011801, 202611032501, 202611032601, 202611032602, docs/MENU_BANNER.md): SQL checks in a disposable PostgreSQL container WITHOUT network on
# top of the menu fixtures (../product_bundles/01_fixtures.sql): bucket, object names, Storage policies (as the Storage
# API runs them, with the member's role on storage.objects), set_menu_banner_v1 and the shop's menus; 03_banner_photos.sql the
# banner image from OpenAI (metering, private bucket, table, start/finish, day cap, approval, the image in the composition).
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never have
# network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${MENU_BANNER_PG_CONTAINER:-menu-banner-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/menu_banner"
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
echo "PASS B-00 all migrations applied on a fresh schema ($(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') files)"
psql < "$ROOT/supabase/tests/product_bundles/01_fixtures.sql" >/dev/null
psql < "$HERE/01_fixtures.sql" >/dev/null
psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/checks"
psql < "$HERE/03_banner_photos.sql" > "$WORK/photos" 2>&1 \
  || { sed -n 's/.*NOTICE:  //p' "$WORK/photos"; grep -v NOTICE "$WORK/photos" >&2; fail "banner photo checks"; }
sed -n 's/.*NOTICE:  //p' "$WORK/photos"
echo "ALL MENU BANNER CHECKS PASSED"
