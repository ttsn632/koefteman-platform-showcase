-- DEV-002 Package C sequential SQL checks (PayPal return robustness, F-06/F-14). Synthetic data,
-- networkless database. The Worker side (redirects, decline handling) is in apps/ordering/tests.
\set ON_ERROR_STOP on
set client_min_messages = notice;

set role anon;
do $$ declare k text; begin
 foreach k in array array['decline','paid','failed','cancelled','foreign','recon','legacy','retry','retry_recon'] loop
  insert into pkgc_test.kv values(k,pkgc_test.guest_order('paypal')::text);
 end loop;
 insert into pkgc_test.kv values('stripe',pkgc_test.guest_order('stripe')::text);
end $$;
reset role;
-- Guests cannot pay cash (202611091001): the cash order comes from a signed-in shop customer.
set role authenticated;
select set_config('request.jwt.claim.sub','c6000000-0000-4000-8000-0000000000c1',false),
 set_config('request.jwt.claims','{"sub":"c6000000-0000-4000-8000-0000000000c1","role":"authenticated"}',false) \g /dev/null
do $$ begin
 insert into pkgc_test.kv values('cash',pkgc_test.guest_order('cash')::text);
end $$;
select set_config('request.jwt.claim.sub','',false), set_config('request.jwt.claims','',false) \g /dev/null
reset role;
create function pkgc_test.o(p_key text) returns jsonb language sql as $$ select v::jsonb from pkgc_test.kv where k=p_key $$;
create function pkgc_test.id(p_key text) returns uuid language sql as $$ select (v::jsonb->>'orderId')::uuid from pkgc_test.kv where k=p_key $$;
-- The guest confirmation read as the shop calls it, with the token of p_token_key (default: own token).
create function pkgc_test.confirm(p_key text,p_token_key text default null) returns jsonb language sql as $$
 select public.get_public_order_confirmation_v1(pkgc_test.id(p_key),'c6000000-0000-4000-8000-000000000001',
   pkgc_test.o(coalesce(p_token_key,p_key))->>'checkoutToken') $$;
grant execute on all functions in schema pkgc_test to anon, authenticated, service_role;

set role service_role;
do $$ begin
 perform pkgc_test.start(pkgc_test.o('decline'),'paypal','PKGC-DECLINE');
 perform pkgc_test.start(pkgc_test.o('paid'),'paypal','PKGC-PAID');
 perform pkgc_test.start(pkgc_test.o('failed'),'paypal','PKGC-FAILED');
 perform pkgc_test.start(pkgc_test.o('cancelled'),'paypal','PKGC-CANCELLED');
 perform pkgc_test.start(pkgc_test.o('foreign'),'paypal','PKGC-FOREIGN');
 perform pkgc_test.start(pkgc_test.o('recon'),'paypal','PKGC-RECON');
 perform pkgc_test.start(pkgc_test.o('legacy'),'paypal','PKGC-LEGACY');
 perform pkgc_test.start(pkgc_test.o('stripe'),'stripe','cs_pkgc_one');
 perform pkgc_test.start(pkgc_test.o('retry'),'paypal','PKGC-RETRY');
 perform pkgc_test.start(pkgc_test.o('retry_recon'),'paypal','PKGC-RETRY-RECON');
end $$;
reset role;
update public.orders set status='cancelled',updated_at=now() where id=pkgc_test.id('cancelled');

set role service_role;
-- C-01: a decline releases the reservation for a new attempt with the next sequence number.
do $$ declare t uuid := 'c6000000-0000-4000-8000-000000000001'; o uuid := pkgc_test.id('decline'); r jsonb; a public.checkout_attempts; begin
 r := public.reserve_paypal_capture_v2(o,t,'PKGC-DECLINE');
 assert r->>'outcome'='reserved' and (r->>'sequence')::int=1 and r->>'account'='merchant_pkgc_one'
   and (r->>'amountCents')::int=1500 and r->>'currency'='EUR',r::text;
 assert public.reserve_paypal_capture_v2(o,t,'PKGC-DECLINE')->>'outcome'='in_progress','second return reserved again';
 assert public.reserve_paypal_capture_v1(o,t,'PKGC-DECLINE') is null,'legacy reserve bypassed the v2 reservation';
 assert not public.release_paypal_capture_v1((r->>'id')::uuid,2,'instrument_declined'),'release with a stale sequence';
 assert not public.release_paypal_capture_v1((r->>'id')::uuid,1,'Instrument Declined'),'free-text release reason';
 assert not public.release_paypal_capture_v1((r->>'id')::uuid,null,'instrument_declined'),'release without a sequence';
 assert public.release_paypal_capture_v1((r->>'id')::uuid,1,'instrument_declined');
 a := pkgc_test.attempt(o);
 assert a.capture_started_at is null and a.capture_release_reason='instrument_declined' and a.capture_released_at is not null and a.status='ready';
 assert (select payment_status from public.orders where id=o)='pending','a decline must not fail the order';
 assert not public.release_paypal_capture_v1((r->>'id')::uuid,1,'instrument_declined'),'a released reservation was released twice';
 r := public.reserve_paypal_capture_v2(o,t,'PKGC-DECLINE');
 assert r->>'outcome'='reserved' and (r->>'sequence')::int=2,'new attempt after a decline: '||r::text;
 -- A late Worker that still holds sequence 1 cannot clear the new reservation.
 assert not public.release_paypal_capture_v1((r->>'id')::uuid,1,'instrument_declined');
 assert (pkgc_test.attempt(o)).capture_started_at is not null;
 raise notice 'PASS C-01 a decline releases the reservation (sequence-guarded, reason recorded); the next return reserves again with a new sequence';
end $$;

-- C-02: repeated returns are answered from the database state.
do $$ declare t uuid := 'c6000000-0000-4000-8000-000000000001'; r jsonb; begin
 r := public.reserve_paypal_capture_v2(pkgc_test.id('paid'),t,'PKGC-PAID');
 assert public.apply_checkout_event_v2('paypal','merchant_pkgc_one','capture:CAP-PKGC-PAID','PKGC-PAID',1500,'EUR','paid','capture');
 assert public.reserve_paypal_capture_v2(pkgc_test.id('paid'),t,'PKGC-PAID')->>'outcome'='paid';
 assert not public.release_paypal_capture_v1((r->>'id')::uuid,1,'instrument_declined'),'a paid capture was released';
 perform public.reserve_paypal_capture_v2(pkgc_test.id('failed'),t,'PKGC-FAILED');
 assert public.apply_checkout_event_v2('paypal','merchant_pkgc_one','capture:CAP-PKGC-F:declined','PKGC-FAILED',1500,'EUR','failed','capture');
 assert public.reserve_paypal_capture_v2(pkgc_test.id('failed'),t,'PKGC-FAILED')->>'outcome'='failed';
 assert public.reserve_paypal_capture_v2(pkgc_test.id('cancelled'),t,'PKGC-CANCELLED')->>'outcome'='cancelled';
 assert (pkgc_test.attempt(pkgc_test.id('cancelled'))).capture_started_at is null,'a cancelled order was reserved';
 raise notice 'PASS C-02 repeated returns: paid, failed and cancelled orders are reported, never reserved again';
end $$;

-- C-03: a wrong reference, tenant or order learns nothing and reserves nothing.
do $$ declare t uuid := 'c6000000-0000-4000-8000-000000000001'; o uuid := pkgc_test.id('foreign'); begin
 assert public.reserve_paypal_capture_v2(o,t,'PKGC-DECLINE')->>'outcome'='unknown','reference of another order';
 assert public.reserve_paypal_capture_v2(o,'c6000000-0000-4000-8000-000000000002','PKGC-FOREIGN')->>'outcome'='unknown','other tenant';
 assert public.reserve_paypal_capture_v2(pkgc_test.id('paid'),t,'PKGC-FOREIGN')->>'outcome'='unknown','reference bound to another order';
 assert public.reserve_paypal_capture_v2(pkgc_test.id('stripe'),t,'cs_pkgc_one')->>'outcome'='unknown','stripe attempt';
 assert public.reserve_paypal_capture_v2(gen_random_uuid(),t,'PKGC-FOREIGN')->>'outcome'='unknown';
 assert (select count(*) from public.checkout_attempts where order_id=o and capture_started_at is not null)=0;
 assert not public.release_paypal_capture_v1((pkgc_test.attempt(pkgc_test.id('stripe'))).id,0,'instrument_declined'),'stripe attempt released';
 assert not public.release_paypal_capture_v1(gen_random_uuid(),1,'instrument_declined');
 raise notice 'PASS C-03 unknown reference, tenant or order: outcome unknown, nothing reserved or released';
end $$;

-- C-04: reconciliation still releases a stale v2 reservation; the legacy v1 RPC keeps working.
do $$ declare t uuid := 'c6000000-0000-4000-8000-000000000001'; o uuid := pkgc_test.id('recon'); r jsonb; begin
 r := public.reserve_paypal_capture_v2(o,t,'PKGC-RECON');
 perform pkgc_test.age_capture(o);
 assert public.resolve_checkout_reconciliation_v1((r->>'id')::uuid,'release_capture','capture_not_found');
 assert public.reserve_paypal_capture_v2(o,t,'PKGC-RECON')->>'sequence'='2';
 assert public.reserve_paypal_capture_v1(pkgc_test.id('legacy'),t,'PKGC-LEGACY') is not null,'legacy reserve broken';
 assert public.reserve_paypal_capture_v2(pkgc_test.id('legacy'),t,'PKGC-LEGACY')->>'outcome'='in_progress';
 raise notice 'PASS C-04 reconciliation releases a stale v2 reservation; reserve_paypal_capture_v1 still serializes with v2';
end $$;

-- C-05 (F-14): the account behind a PayPal order ID, for webhook events without payee.
do $$ begin
 assert public.paypal_reference_account_v1('PKGC-DECLINE')='merchant_pkgc_one';
 assert public.paypal_reference_account_v1('PKGC-UNKNOWN') is null;
 assert public.paypal_reference_account_v1('cs_pkgc_one') is null,'stripe reference resolved as paypal';
 raise notice 'PASS C-05 paypal_reference_account_v1 resolves only PayPal references';
end $$;
reset role;

-- C-06: none of the new RPCs is reachable for clients.
do $$ declare r text; f text; begin
 foreach r in array array['anon','authenticated'] loop
  foreach f in array array['reserve_paypal_capture_v2(uuid,uuid,text)','release_paypal_capture_v1(uuid,integer,text)','paypal_reference_account_v1(text)'] loop
   assert not has_function_privilege(r,'public.'||f,'execute'),r||' may execute '||f;
  end loop;
 end loop;
 foreach f in array array['reserve_paypal_capture_v2(uuid,uuid,text)','release_paypal_capture_v1(uuid,integer,text)','paypal_reference_account_v1(text)'] loop
  assert has_function_privilege('service_role','public.'||f,'execute'),'service_role may not execute '||f;
  assert (select prosecdef and 'search_path=public, pg_temp'=any(proconfig) from pg_proc where oid=('public.'||f)::regprocedure),f||' is not a pinned security definer';
 end loop;
 raise notice 'PASS C-06 new RPCs are service-role only, security definer with a pinned search_path';
end $$;
set role anon;
do $$ begin
 begin perform public.reserve_paypal_capture_v2(pkgc_test.id('foreign'),'c6000000-0000-4000-8000-000000000001','PKGC-FOREIGN');
  raise exception 'anon reserved a capture'; exception when insufficient_privilege then null; end;
 begin perform public.paypal_reference_account_v1('PKGC-FOREIGN');
  raise exception 'anon resolved a merchant account'; exception when insufficient_privilege then null; end;
end $$;
reset role;

-- C-07: the guest confirmation tells the shop when the same PayPal order may be approved again.
set role service_role;
do $$ declare t uuid := 'c6000000-0000-4000-8000-000000000001'; begin
 assert public.reserve_paypal_capture_v2(pkgc_test.id('retry'),t,'PKGC-RETRY')->>'outcome'='reserved';
 assert public.reserve_paypal_capture_v2(pkgc_test.id('retry_recon'),t,'PKGC-RETRY-RECON')->>'outcome'='reserved';
end $$;
reset role;
set role anon;
do $$ begin
 assert pkgc_test.confirm('retry')->'paymentRetryPossible'='false'::jsonb,'retry offered while a capture is reserved';
 assert pkgc_test.confirm('foreign')->'paymentRetryPossible'='false'::jsonb,'retry offered before any capture';
 assert pkgc_test.confirm('decline')->'paymentRetryPossible'='false'::jsonb,'retry offered while the next capture is reserved';
 assert pkgc_test.confirm('recon')->'paymentRetryPossible'='false'::jsonb,'retry offered while the next capture is reserved';
 assert pkgc_test.confirm('paid')->'paymentRetryPossible'='false'::jsonb,'retry offered for a paid order';
 assert pkgc_test.confirm('failed')->'paymentRetryPossible'='false'::jsonb,'retry offered for a failed order';
 assert pkgc_test.confirm('cancelled')->'paymentRetryPossible'='false'::jsonb,'retry offered for a cancelled order';
 assert pkgc_test.confirm('stripe')->'paymentRetryPossible'='false'::jsonb,'retry offered for a stripe order';
 assert pkgc_test.o('cash') ? 'orderId' and pkgc_test.o('cash')->>'checkoutToken' is null,'a cash order got a guest token';
end $$;
reset role;
set role service_role;
do $$ declare a public.checkout_attempts; begin
 a := pkgc_test.attempt(pkgc_test.id('retry'));
 assert public.release_paypal_capture_v1(a.id,a.capture_sequence,'instrument_declined');
 perform pkgc_test.age_capture(pkgc_test.id('retry_recon'));
 a := pkgc_test.attempt(pkgc_test.id('retry_recon'));
 assert public.resolve_checkout_reconciliation_v1(a.id,'release_capture','capture_not_found');
 a := pkgc_test.attempt(pkgc_test.id('retry_recon'));
 assert a.capture_started_at is null and a.capture_released_at is not null and a.capture_release_reason='capture_not_found'
   and a.reconcile_outcome='capture_not_found','reconciliation release not recorded';
end $$;
reset role;
set role anon;
do $$ declare c jsonb; begin
 c := pkgc_test.confirm('retry');
 assert c->'paymentRetryPossible'='true'::jsonb,'no retry after a return-path release: '||c::text;
 assert pkgc_test.confirm('retry_recon')->'paymentRetryPossible'='true'::jsonb,'no retry after a reconciliation release';
 assert not (c ? 'captureReleaseReason' or c::text like '%instrument_declined%' or c::text like '%PKGC-RETRY%' or c::text like '%merchant_pkgc_one%'),
   'confirmation leaks provider data: '||c::text;
 assert pkgc_test.confirm('retry','foreign') is null,'another order''s token read the confirmation';
 assert public.get_public_order_confirmation_v1(pkgc_test.id('retry'),'c6000000-0000-4000-8000-000000000001',repeat('0',64)) is null,'wrong token';
 assert public.get_public_order_confirmation_v1(pkgc_test.id('retry'),'c6000000-0000-4000-8000-000000000002',pkgc_test.o('retry')->>'checkoutToken') is null,'other tenant';
 raise notice 'PASS C-07 paymentRetryPossible: true after a release by the return path or reconciliation; false while reserved, paid, failed, cancelled or stripe; nothing without the guest token';
end $$;
reset role;
