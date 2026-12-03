#!/usr/bin/env bash
# ER-14 credit under concurrency (202610241703): two sessions of the same shop account place an order with 10.00 €
# credit at the same time. The first holds its transaction open after placing (credit 10.00 € used, 7.50 € to pay);
# the second must wait on the customer row's lock and, once the first commits, find the credit used up (17.50 €).
# Called by run.sh with the container's psql, as the last check (the credit and the orders stay committed).
set -euo pipefail
psql() { docker exec -i "$1" psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d postgres; }
NAME=$1; WORK=$2
fail() { echo "FAIL $*" >&2; exit 1; }

order="pt.as_user(pt.u('01'));
select pt.try_place(pt.t('a'), pt.cart(), '{}', 'u1@example.invalid', '0151 1000001')"
echo "select pt.credit('01', 1000);" | psql "$NAME" >/dev/null
{ printf 'begin;\nselect %s;\nselect pg_sleep(3);\ncommit;\n' "$order" | psql "$NAME" > "$WORK/first" 2>&1; } &
first=$!
sleep 1
start=$SECONDS
printf 'select %s;\n' "$order" | psql "$NAME" > "$WORK/second" 2>&1 || true
waited=$((SECONDS - start))
wait "$first" || { cat "$WORK/first" >&2; fail "ER-14 first session"; }
a=$(grep -E "^(OK|ERR):" "$WORK/first" | tail -n 1); b=$(grep -E "^(OK|ERR):" "$WORK/second" | tail -n 1)
[ "$a" = OK:750 ] || { cat "$WORK/first" >&2; fail "ER-14 first order got $a"; }
[ "$b" = OK:1750 ] || { cat "$WORK/second" >&2; fail "ER-14 second order got $b, expected OK:1750"; }
[ "$waited" -ge 1 ] || fail "ER-14 the second order did not wait for the first (${waited}s)"
balance=$(echo "select public.customer_credit_balance(pt.t('a'), pt.cu('01'));" | psql "$NAME")
[ "$balance" = 0 ] || fail "ER-14 balance $balance, expected 0"
echo "PASS ER-14 credit under concurrency: of two simultaneous orders of one account the second waits for the first and finds the 10.00 € used (first $a, second $b after ${waited}s)"
