#!/usr/bin/env bash
# Pfand (deposit) per product (202611032301, 202611032302; docs/PFAND.md): price run, orders, VAT, receipts, guards and Usta
# SQL checks in a disposable PostgreSQL container WITHOUT network.
# 202609160001_order_notification_outbox.sql contains a production Function URL, so the container must never
# have network access. Synthetic data only; the container is removed on exit. Exit 1 when any check fails.
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=${PRODUCT_DEPOSIT_PG_CONTAINER:-product-deposit-sqltest-$$}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
HERE="$ROOT/supabase/tests/product_deposit"
WORK=$(mktemp -d)

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

# One pass: a fresh container, the migrations in the given order (one transaction per file as in B5), fixtures, checks.
# PD-00: file order (a fresh database). PD-00P: production order, where the deposit migrations (202611032301/2302)
# come after the migrations that were live before them (202611032401, 202611032402, 202611032501): the Usta
# wrappers must chain the same way in both orders.
pass() {
  local label=$1; shift
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker run -d --name "$NAME" --network none -e POSTGRES_PASSWORD=local-only "$IMAGE" >/dev/null
  [ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$NAME")" = none ] || { echo "container has network access" >&2; exit 1; }
  for _ in $(seq 1 90); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$NAME")" = healthy ] && break
    sleep 1
  done
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$NAME")" = healthy ] || { echo "database did not become healthy" >&2; exit 1; }
  # No Storage API in this container: create the Storage tables the migrations reference.
  docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
  for file in "$@"; do
    psql --single-transaction < "$file" > "$WORK/migration.log" 2>&1 || { cat "$WORK/migration.log" >&2; fail "migration $(basename "$file") ($label)"; }
  done
  echo "PASS $label all migrations applied, one transaction per file as in B5 ($# files)"
  psql < "$HERE/01_fixtures.sql" >/dev/null
  psql < "$HERE/02_checks.sql" > "$WORK/checks" 2>&1 || { sed -n 's/.*NOTICE:  //p' "$WORK/checks"; grep -v NOTICE "$WORK/checks" >&2; fail "checks ($label)"; }
  sed -n 's/.*NOTICE:  //p' "$WORK/checks"
}

psql() { docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
fail() { echo "FAIL $*" >&2; exit 1; }

pass PD-00 "$ROOT"/supabase/migrations/*.sql
DEPOSIT=("$ROOT"/supabase/migrations/202611032301_*.sql "$ROOT"/supabase/migrations/202611032302_*.sql)
OTHERS=()
for file in "$ROOT"/supabase/migrations/*.sql; do
  case "$(basename "$file")" in 202611032301_*|202611032302_*) ;; *) OTHERS+=("$file") ;; esac
done
pass PD-00P "${OTHERS[@]}" "${DEPOSIT[@]}"
echo "ALL PRODUCT DEPOSIT SQL CHECKS PASSED"
