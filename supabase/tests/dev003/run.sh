#!/usr/bin/env bash
# DEV-003 SQL checks behind the Worker endpoints, in a disposable PostgreSQL container WITHOUT network.
# 202609160001_order_notification_outbox.sql hardcodes the production Function URL, so the
# container must never have network access. Synthetic data only; the container is removed on exit.
# Output: PASS = control holds, GAP = reproduced weakness (exit 1 at the end), PEND = known gap owned by
# another package (reported, does not fail the run).
set -euo pipefail

IMAGE=supabase/postgres:17.11.0.004
NAME=dev003-audit-sql-$$
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
bash "$ROOT/supabase/tests/check_migration_versions.sh"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$NAME" --network none -e POSTGRES_PASSWORD=local-only "$IMAGE" >/dev/null
[ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$NAME")" = none ] || { echo "container has network access" >&2; exit 1; }
for _ in $(seq 1 90); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$NAME")" = healthy ] && break
  sleep 1
done
[ "$(docker inspect -f '{{.State.Health.Status}}' "$NAME")" = healthy ] || { echo "database did not become healthy" >&2; exit 1; }
psql() { docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d postgres "$@"; }
q() { psql -At "$@" | tail -1; }
tag() { # $1 user uuid, $2 SQL run as role authenticated; prints the command tag or the error
  docker exec -i "$NAME" psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres \
    -c "select set_config('request.jwt.claim.sub','$1',false), set_config('request.jwt.claims','{\"sub\":\"$1\",\"role\":\"authenticated\"}',false)" \
    -c 'set role authenticated' -c "$2" 2>&1 | grep -E '^(UPDATE|INSERT|ERROR)' | tail -1 || true
}
pass() { echo "PASS $*"; }
GAPS=0; PENDING=""
gap() { if [ -n "$PENDING" ]; then echo "PEND $* [$PENDING]"; else echo "GAP  $*"; GAPS=$((GAPS+1)); fi; }
check() { local id=$1 want=$2 got=$3 ok_msg=$4 gap_msg=$5; if [ "$got" = "$want" ]; then pass "$id $ok_msg"; else gap "$id $gap_msg (got: $got)"; fi; }

# No Storage API in this container: create the Storage tables the migrations reference.
docker exec -i "$NAME" psql -X -q -v ON_ERROR_STOP=1 -U supabase_admin -d postgres < "$ROOT/supabase/tests/support/storage_stub.sql" >/dev/null
for file in "$ROOT"/supabase/migrations/*.sql; do
  psql < "$file" > /dev/null 2>&1 || { psql < "$file"; echo "migration $(basename "$file") failed" >&2; exit 1; }
done
echo "INFO all $(ls "$ROOT"/supabase/migrations/*.sql | wc -l | tr -d ' ') migrations applied on $(q -c 'show server_version')"
psql < "$(dirname "$0")/fixtures.sql" > /dev/null

as() { # $1 role, $2 user uuid or '', then SQL
  local claims=''; [ -n "$2" ] && claims="{\"sub\":\"$2\",\"role\":\"$1\"}"
  psql -At -c "select set_config('request.jwt.claim.sub','$2',false), set_config('request.jwt.claims','$claims',false)" \
    -c "set role $1" -c "$3" | tail -1
}
A=dddddddd-0000-4000-8000-00000000000a; B=dddddddd-0000-4000-8000-00000000000b
OWNER_A=d0000000-0000-4000-8000-0000000000a1; DRIVER_A=d0000000-0000-4000-8000-0000000000a2
OWNER_B=d0000000-0000-4000-8000-0000000000b1; CUSTOMER=d0000000-0000-4000-8000-0000000000c1
VICTIM=d0000000-0000-4000-8000-0000000000c2; ATTACKER=d0000000-0000-4000-8000-0000000000c3

echo "--- G-01 public-schema functions callable through PostgREST /rpc (EXECUTE privilege) ---"
psql -c "select p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' as function,
  case when p.prosecdef then 'DEFINER' else 'invoker' end as security,
  has_function_privilege('anon',p.oid,'EXECUTE') as anon,
  has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated,
  has_function_privilege('service_role',p.oid,'EXECUTE') as service_role
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.prokind='f' and p.prorettype<>'trigger'::regtype
 order by (has_function_privilege('anon',p.oid,'EXECUTE') and p.prosecdef) desc, p.proname"

SR_ONLY="save_tenant_integration_v1 claim_checkout_attempt_v1 complete_checkout_attempt_v1 apply_checkout_event_v1 apply_checkout_event_v2 reserve_paypal_capture_v1 claim_checkout_reconciliation_v1 adopt_checkout_reference_v1 resolve_checkout_reconciliation_v1 claim_order_notification create_public_order_v1 create_public_order_v2"
LEAK=$(q -c "select coalesce(string_agg(p.proname,',' order by p.proname),'none') from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname = any(string_to_array('$SR_ONLY',' '))
 and (has_function_privilege('anon',p.oid,'EXECUTE') or has_function_privilege('authenticated',p.oid,'EXECUTE'))")
check G-02 none "$LEAK" "service-role-only RPCs (payment state, reconciliation, notification claim, legacy order RPC) are not executable by anon/authenticated" "service-role RPC executable by a client role"
DEFINER_ANON=$(q -c "select string_agg(p.proname,',' order by p.proname) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.prokind='f' and p.prosecdef and p.prorettype<>'trigger'::regtype and has_function_privilege('anon',p.oid,'EXECUTE')")
echo "INFO G-03 SECURITY DEFINER functions executable by anon: $DEFINER_ANON"
NORLS=$(q -c "select coalesce(string_agg(c.relname,',' order by c.relname),'none') from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind in ('r','p') and not c.relrowsecurity")
check G-04 none "$NORLS" "every public table has RLS enabled (anon key reaches no table without a policy)" "public tables without RLS"

echo "--- T: tenant_integrations behind the admin Worker (user JWT, RLS) and the ordering Worker (service role) ---"
check T-01 0 "$(as authenticated $CUSTOMER "select count(*) from public.tenant_integrations where tenant_id='$A'")" \
  "non-member SELECT on tenant A integrations returns 0 rows" "non-member sees tenant A integrations"
DENIED=$(tag $CUSTOMER "update public.tenant_integrations set external_account_id='acct_x' where tenant_id='$A' and provider='stripe'")
check T-02 "ERROR:  permission denied for table tenant_integrations" "$DENIED" \
  "non-member UPDATE fails loudly; integrations are written server-side only (F-01, DEV-004 F-01)" "non-member update was not refused"
DENIED=$(tag $OWNER_B "insert into public.tenant_integrations(tenant_id,provider,external_account_id) values('$B','stripe','acct_y')")
check T-03 "ERROR:  permission denied for table tenant_integrations" "$DENIED" \
  "even an owner cannot write integrations through PostgREST; the admin Worker binds accounts after provider checks (F-03, F-12)" "owner wrote an integration row via PostgREST"
DRIVER_UPD=$(tag $DRIVER_A "update public.tenant_integrations set external_account_id='acct_attacker',status='connected' where tenant_id='$A' and provider='stripe'")
check T-04 "ERROR" "${DRIVER_UPD%%:*}" "role 'driver' cannot rebind tenant A's Stripe payee" "role 'driver' rebinds tenant A's Stripe payee via plain PostgREST PATCH ($DRIVER_UPD)"
PAYEE=$(q -c "select (public.claim_checkout_attempt_v1(o,'$A',t,'stripe'))->>'providerAccount' from dev003.new_order('$A','stripe') as x(o uuid,t text)")
check T-05 acct_victim "$PAYEE" "service-role checkout keeps paying the restaurant's own account" "service-role claim_checkout_attempt_v1 now routes tenant A's next Stripe checkout to"
check T-06 "ERROR" "$(tag $CUSTOMER "insert into public.tenant_users(tenant_id,user_id,role) values('$A','$CUSTOMER','owner')" | cut -d: -f1)" \
  "a self-registered user cannot add itself to tenant_users" "self-registered user joined a tenant"

echo "--- C: ensure_customer_account (SECURITY DEFINER, executable by every authenticated user) ---"
STOLEN=$(as authenticated $ATTACKER "select id from public.ensure_customer_account('$A')")
OWNER_NOW=$(q -c "select auth_user_id from public.customers where id='$STOLEN'")
check C-01 "$ATTACKER:no" "$OWNER_NOW:$( [ "$STOLEN" = "$(q -c "select id from public.customers where name='Victim Customer'")" ] && echo yes || echo no)" \
  "email match does not take over another user's customer record" "ensure_customer_account re-linked the victim's customer row ($STOLEN, previously auth_user_id=$VICTIM) to the attacker"
check C-02 0 "$(as authenticated $ATTACKER "select count(*) from public.orders where customer_name='Victim Customer'")" \
  "attacker cannot read the victim's orders" "attacker now reads the victim's order history via orders_customer_self_select, rows:"
[ "$GAPS" = 0 ] || { echo "$GAPS GAP(s): reproduced weaknesses" >&2; exit 1; }
echo "ALL DEV-003 SQL CHECKS PASSED (PEND lines belong to other packages)"
