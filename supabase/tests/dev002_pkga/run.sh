#!/usr/bin/env bash
# DEV-002 Package A SQL checks (F-03 expand/contract release order, F-04 webhook reason codes)
# in a disposable PostgreSQL container WITHOUT network. 202609160001_order_notification_outbox.sql
# contains a production Function URL, so the container must never have network access.
# Synthetic data only; the container is removed on exit.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${PKGA_PG_CONTAINER:-dev002-pkga-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/dev002_pkga"
CONTRACT="$ROOT/supabase/migrations/202610100199_dev002_contract_revoke_legacy_order_rpc.sql"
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
apply() { psql < "$1" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$1")"; }; }
check() { psql < "$1" > "$WORK/checks" 2>&1 || { cat "$WORK/checks" >&2; fail "$(basename "$1")"; }; sed -n 's/.*NOTICE:  //p' "$WORK/checks"; }

docker exec "$NAME" psql -At -U postgres -d postgres -c 'select version()'
[ -f "$CONTRACT" ] || fail "contract migration missing"
# Release step 1: every migration except the contract (revoke) migration.
n=0
# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  [ "$file" = "$CONTRACT" ] && continue
  apply "$file"; n=$((n+1))
done
echo "PASS A-00 expand state: $n migrations applied without the contract migration"
psql < "$HERE/01_fixtures.sql" >/dev/null
check "$HERE/02_expand_checks.sql"
# Release step 4: the contract migration, applied after the new Worker is live; re-applying is harmless.
apply "$CONTRACT"
apply "$CONTRACT"
echo "PASS A-00 contract migration applied (twice, idempotent)"
check "$HERE/03_contract_checks.sql"
echo "ALL PACKAGE A SQL CHECKS PASSED"
