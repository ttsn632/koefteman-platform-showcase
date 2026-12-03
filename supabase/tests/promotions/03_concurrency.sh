#!/usr/bin/env bash
# PR-13 limits under concurrency (202610231501): two sessions place an order for the last use at the same time. The
# first holds its transaction open after placing; the second must wait on the promotion's lock and, once the first
# commits, see the use taken: a coupon is refused (coupon_usage_limit), an automatic promotion is left out. Called by
# run.sh with the container's psql; the promotions are committed and removed again at the end.
set -euo pipefail
psql() { docker exec -i "$1" psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d postgres; }
NAME=$1; WORK=$2
fail() { echo "FAIL $*" >&2; exit 1; }

race() { # label setup-sql order-sql (second session's expected answer as $4)
  local label=$1 setup=$2 order=$3 expect=$4
  echo "$setup" | psql "$NAME" >/dev/null
  { printf 'begin;\nselect %s;\nselect pg_sleep(3);\ncommit;\n' "$order" | psql "$NAME" > "$WORK/first" 2>&1; } &
  local first=$!
  sleep 1
  local start=$SECONDS
  printf 'select %s;\n' "${order//first@/second@}" | psql "$NAME" > "$WORK/second" 2>&1 || true
  local waited=$((SECONDS - start))
  wait "$first" || { cat "$WORK/first" >&2; fail "PR-13 $label: first session"; }
  local a b; a=$(grep -E "^(OK|ERR):" "$WORK/first" | tail -n 1); b=$(grep -E "^(OK|ERR):" "$WORK/second" | tail -n 1)
  [ "$a" = OK:1650 ] || fail "PR-13 $label: first order got $a"
  [ "$b" = "$expect" ] || fail "PR-13 $label: second order got $b, expected $expect"
  [ "$waited" -ge 1 ] || fail "PR-13 $label: the second order did not wait for the first (${waited}s)"
  echo "PR-13 $label: first $a, second $b after waiting ${waited}s"
}

race "coupon, total limit 1" \
  "select pt.code(pt.promo(pt.t('a'), 'Race Coupon', 'coupon', 'amount_off', 100, '{\"usage_limit_total\": 1}'), 'RACE1');" \
  "pt.try_place(pt.t('a'), pt.cart(), '{\"couponCode\":\"RACE1\"}', 'first@example.invalid', '0151 4000001')" \
  "ERR:coupon_usage_limit"
race "code, max_uses 1" \
  "select pt.code(pt.promo(pt.t('a'), 'Race Code', 'coupon', 'amount_off', 100), 'RACE2', 1);" \
  "pt.try_place(pt.t('a'), pt.cart(), '{\"couponCode\":\"RACE2\"}', 'first@example.invalid', '0151 4000002')" \
  "ERR:coupon_usage_limit"
race "coupon, one per customer (same phone)" \
  "select pt.code(pt.promo(pt.t('a'), 'Race Kunde', 'coupon', 'amount_off', 100, '{\"usage_limit_per_customer\": 1}'), 'RACE3');" \
  "pt.try_place(pt.t('a'), pt.cart(), '{\"couponCode\":\"RACE3\"}', 'first@example.invalid', '0151 4000003')" \
  "ERR:coupon_not_available"
echo "update public.promotions set is_active = false where name like 'Race %';" | psql "$NAME" >/dev/null
race "automatic, total limit 1" \
  "select pt.promo(pt.t('a'), 'Race Auto', 'automatic', 'amount_off', 100, '{\"usage_limit_total\": 1}');" \
  "pt.try_place(pt.t('a'), pt.cart(), '{}', 'first@example.invalid', '0151 4000004')" \
  "OK:1750"
count=$(echo "select count(*) from public.promotion_redemptions r join public.promotions p on p.id = r.promotion_id where p.name like 'Race %';" | psql "$NAME")
[ "$count" = 4 ] || fail "PR-13 expected 4 redemptions (one per limited promotion), got $count"
echo "PASS PR-13 limits under concurrency: of two simultaneous orders for the last use (total, per code, per customer, automatic) the second waits and does not get it; 4 redemptions"
