-- DEV-002 / AP5 sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- R-01 grants: new RPCs and checkout tables are service-role only.
do $$ declare f text; begin
 foreach f in array array[
  'public.apply_checkout_event_v2(text,text,text,text,integer,text,public.payment_status,text)',
  'public.claim_checkout_reconciliation_v1(integer,integer,integer,integer)',
  'public.adopt_checkout_reference_v1(uuid,text,text)',
  'public.resolve_checkout_reconciliation_v1(uuid,text,text)',
  'public.apply_checkout_event_v1(text,text,text,text,integer,text,public.payment_status)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service_role may not execute '||f;
 end loop;
 assert not has_table_privilege('anon','public.checkout_attempts','select');
 assert not has_table_privilege('authenticated','public.checkout_webhook_events','select');
 raise notice 'PASS R-01 grants';
end $$;
set role anon;
do $$ begin
 begin perform public.claim_checkout_reconciliation_v1(10,60,900,300); raise exception 'R-01 anon claimed'; exception when insufficient_privilege then null; end;
 begin perform public.apply_checkout_event_v2('stripe','a','e','r',1,'EUR','paid','webhook'); raise exception 'R-01 anon applied'; exception when insufficient_privilege then null; end;
 raise notice 'PASS R-01 anon denied at runtime';
end $$;
reset role;
set role authenticated;
do $$ begin
 begin perform public.resolve_checkout_reconciliation_v1(gen_random_uuid(),'note','x'); raise exception 'R-01 authenticated resolved'; exception when insufficient_privilege then null; end;
 begin perform public.adopt_checkout_reference_v1(gen_random_uuid(),'r',null); raise exception 'R-01 authenticated adopted'; exception when insufficient_privilege then null; end;
 raise notice 'PASS R-01 authenticated denied at runtime';
end $$;
reset role;
set role service_role;

-- R-02 claim picks exactly the stale candidates and leases them.
do $$ declare s_fresh uuid; s_old uuid; p_mid uuid; p_old uuid; p_cap uuid; p_cap_fresh uuid; s_ready uuid; s_paid uuid;
 v jsonb; ids uuid[]; begin
 perform ap5_test.park_all();
 s_fresh := ap5_test.checkout('stripe');
 s_old := ap5_test.checkout('stripe'); perform ap5_test.age(s_old,interval '3 minutes',false);
 p_mid := ap5_test.checkout('paypal'); perform ap5_test.age(p_mid,interval '10 minutes',false);
 p_old := ap5_test.checkout('paypal'); perform ap5_test.age(p_old,interval '40 minutes');
 p_cap := ap5_test.checkout('paypal'); perform ap5_test.ready(p_cap,'AP5-R02-CAP');
 update public.checkout_attempts set capture_started_at=now()-interval '15 minutes' where id=p_cap;
 p_cap_fresh := ap5_test.checkout('paypal'); perform ap5_test.ready(p_cap_fresh,'AP5-R02-CAPFRESH');
 update public.checkout_attempts set capture_started_at=now()-interval '1 minute' where id=p_cap_fresh;
 s_ready := ap5_test.checkout('stripe'); perform ap5_test.ready(s_ready,'cs_ap5_r02_ready');
 s_paid := ap5_test.checkout('stripe'); perform ap5_test.ready(s_paid,'cs_ap5_r02_paid');
 update public.orders set payment_status='paid' where id=(ap5_test.attempt(s_paid)).order_id;
 v := public.claim_checkout_reconciliation_v1(50,120,1800,600);
 select array_agg((e->>'id')::uuid) into ids from jsonb_array_elements(v) e;
 assert ids @> array[s_old,p_old,p_cap,s_ready] and array_length(ids,1)=4,'unexpected claim set '||v::text;
 assert (select e->>'kind' from jsonb_array_elements(v) e where (e->>'id')::uuid=p_cap)='paypal_capture';
 assert (select e->>'kind' from jsonb_array_elements(v) e where (e->>'id')::uuid=s_ready)='stripe_ready';
 assert (select (e->>'mayAbandon')::boolean from jsonb_array_elements(v) e where (e->>'id')::uuid=p_old);
 assert not (select (e->>'mayAbandon')::boolean from jsonb_array_elements(v) e where (e->>'id')::uuid=s_old),'token still valid';
 assert (select e->>'providerAccount' from jsonb_array_elements(v) e where (e->>'id')::uuid=s_old)='acct_ap5_one';
 assert (ap5_test.attempt(s_old)).reconcile_count=1 and (ap5_test.attempt(s_old)).reconcile_lease_until>now()+interval '4 minutes';
 raise notice 'PASS R-02 claim selects stale reserved, capture-started and unsettled ready attempts only';
end $$;

-- R-03 leases block immediate re-claims and back off per attempt.
do $$ declare a uuid; v jsonb; begin
 perform ap5_test.park_all();
 a := ap5_test.checkout('stripe'); perform ap5_test.age(a,interval '5 minutes',false);
 v := public.claim_checkout_reconciliation_v1(50,120,1800,600);
 assert jsonb_array_length(v)=1;
 assert jsonb_array_length(public.claim_checkout_reconciliation_v1(50,120,1800,600))=0,'lease ignored';
 update public.checkout_attempts set reconcile_lease_until=now()-interval '1 second' where id=a;
 v := public.claim_checkout_reconciliation_v1(50,120,1800,600);
 assert jsonb_array_length(v)=1 and (ap5_test.attempt(a)).reconcile_count=2;
 assert (ap5_test.attempt(a)).reconcile_lease_until between now()+interval '9 minutes' and now()+interval '11 minutes','no backoff';
 update public.checkout_attempts set reconcile_count=40,reconcile_lease_until=null where id=a;
 perform public.claim_checkout_reconciliation_v1(50,120,1800,600);
 assert (ap5_test.attempt(a)).reconcile_lease_until=now()+interval '6 hours','backoff not capped at 6 hours';
 raise notice 'PASS R-03 lease and capped backoff';
end $$;

-- R-04 worker-supplied windows cannot go below the DB floors.
do $$ declare s uuid; p uuid; c uuid; begin
 perform ap5_test.park_all();
 s := ap5_test.checkout('stripe'); perform ap5_test.age(s,interval '30 seconds',false);
 p := ap5_test.checkout('paypal'); perform ap5_test.age(p,interval '10 minutes');
 c := ap5_test.checkout('paypal'); perform ap5_test.ready(c,'AP5-R04-CAP');
 update public.checkout_attempts set capture_started_at=now()-interval '2 minutes' where id=c;
 assert jsonb_array_length(public.claim_checkout_reconciliation_v1(1000,0,0,0))=0,'floors bypassed';
 assert jsonb_array_length(public.claim_checkout_reconciliation_v1(null,null,null,null))=0,'null windows bypassed floors';
 raise notice 'PASS R-04 claim floors (60 s / 15 min / 5 min) hold';
end $$;

-- R-05 adopt records a found provider object once and never overwrites.
do $$ declare a uuid; b uuid; o public.orders; begin
 a := ap5_test.checkout('stripe');
 assert public.adopt_checkout_reference_v1(a,'cs_ap5_r05','https://checkout.invalid/r05');
 assert (ap5_test.attempt(a)).status='ready' and (ap5_test.attempt(a)).provider_reference='cs_ap5_r05';
 o := ap5_test.order_of(a); assert o.external_reference='cs_ap5_r05' and o.payment_status='pending';
 assert public.adopt_checkout_reference_v1(a,'cs_ap5_r05',null),'same reference must be idempotent';
 assert (ap5_test.attempt(a)).approval_url='https://checkout.invalid/r05','replay overwrote url';
 assert not public.adopt_checkout_reference_v1(a,'cs_ap5_other',null),'reference overwritten';
 b := ap5_test.checkout('stripe');
 assert not public.adopt_checkout_reference_v1(b,'cs_ap5_r05',null),'foreign reference adopted';
 assert not public.adopt_checkout_reference_v1(b,'',null) and not public.adopt_checkout_reference_v1(b,null,null);
 update public.orders set payment_status='failed' where id=(ap5_test.attempt(b)).order_id;
 assert not public.adopt_checkout_reference_v1(b,'cs_ap5_r05b',null),'adopted on failed order';
 assert not public.adopt_checkout_reference_v1(gen_random_uuid(),'cs_ap5_x',null);
 raise notice 'PASS R-05 adopt is idempotent and never overwrites';
end $$;

-- R-06 abandon only outside the token window, without reference, on a pending order.
do $$ declare a uuid; fresh uuid; valid uuid; refd uuid; paid uuid; begin
 fresh := ap5_test.checkout('stripe'); perform ap5_test.age(fresh,interval '10 minutes');
 assert not public.resolve_checkout_reconciliation_v1(fresh,'abandon','t'),'abandoned younger than 15 minutes';
 valid := ap5_test.checkout('paypal'); perform ap5_test.age(valid,interval '40 minutes',false);
 assert not public.resolve_checkout_reconciliation_v1(valid,'abandon','t'),'abandoned with valid token';
 refd := ap5_test.checkout('stripe'); perform ap5_test.ready(refd,'cs_ap5_r06_ref',interval '40 minutes');
 assert not public.resolve_checkout_reconciliation_v1(refd,'abandon','t'),'abandoned attempt with reference';
 paid := ap5_test.checkout('paypal'); perform ap5_test.age(paid,interval '40 minutes');
 update public.orders set payment_status='paid' where id=(ap5_test.attempt(paid)).order_id;
 assert not public.resolve_checkout_reconciliation_v1(paid,'abandon','t'),'abandoned paid order';
 assert (ap5_test.order_of(paid)).payment_status='paid';
 a := ap5_test.checkout('paypal'); perform ap5_test.age(a,interval '40 minutes');
 assert public.resolve_checkout_reconciliation_v1(a,'abandon','abandoned_no_paypal_reference');
 assert (ap5_test.attempt(a)).status='failed' and (ap5_test.attempt(a)).reconcile_outcome='abandoned_no_paypal_reference';
 assert (ap5_test.order_of(a)).payment_status='failed';
 assert not public.resolve_checkout_reconciliation_v1(a,'abandon','t'),'abandon not idempotent-safe';
 assert (ap5_test.attempt(fresh)).status='reserved' and (ap5_test.attempt(valid)).status='reserved';
 raise notice 'PASS R-06 abandon guards';
end $$;

-- R-07 an abandoned attempt cannot be revived by late start, capture or claim.
do $$ declare a uuid; o uuid; t uuid; tok text := md5('r07')||md5('r07-b'); begin
 a := ap5_test.checkout('stripe'); perform ap5_test.age(a,interval '40 minutes');
 assert public.resolve_checkout_reconciliation_v1(a,'abandon','abandoned_no_stripe_session');
 assert not public.complete_checkout_attempt_v1(a,'cs_ap5_r07_late','https://checkout.invalid/late'),'late start revived attempt';
 o := (ap5_test.attempt(a)).order_id; t := (ap5_test.attempt(a)).tenant_id;
 update public.checkout_capabilities set token_hash=extensions.digest(tok,'sha256'),expires_at=now()+interval '5 minutes' where order_id=o;
 assert public.claim_checkout_attempt_v1(o,t,tok,'stripe') is null,'claim returned an abandoned attempt';
 a := ap5_test.checkout('paypal'); perform ap5_test.age(a,interval '40 minutes');
 assert public.resolve_checkout_reconciliation_v1(a,'abandon','abandoned_no_paypal_reference');
 assert public.reserve_paypal_capture_v1((ap5_test.attempt(a)).order_id,(ap5_test.attempt(a)).tenant_id,'AP5-R07') is null;
 raise notice 'PASS R-07 abandoned attempts stay closed';
end $$;

-- R-08 release_capture clears only a stale PayPal capture reservation; capture is possible once again.
do $$ declare a uuid; o public.orders; s uuid; begin
 a := ap5_test.checkout('paypal'); perform ap5_test.ready(a,'AP5-R08');
 o := ap5_test.order_of(a);
 assert public.reserve_paypal_capture_v1(o.id,o.tenant_id,'AP5-R08') is not null;
 assert public.reserve_paypal_capture_v1(o.id,o.tenant_id,'AP5-R08') is null,'double reservation';
 assert not public.resolve_checkout_reconciliation_v1(a,'release_capture','capture_not_found'),'released a fresh reservation';
 update public.checkout_attempts set capture_started_at=now()-interval '10 minutes' where id=a;
 assert public.resolve_checkout_reconciliation_v1(a,'release_capture','capture_not_found');
 assert (ap5_test.attempt(a)).capture_started_at is null and (ap5_test.attempt(a)).status='ready';
 assert not public.resolve_checkout_reconciliation_v1(a,'release_capture','capture_not_found'),'release without reservation';
 assert public.reserve_paypal_capture_v1(o.id,o.tenant_id,'AP5-R08') is not null,'payer cannot retry';
 assert public.reserve_paypal_capture_v1(o.id,o.tenant_id,'AP5-R08') is null,'retry reserved twice';
 update public.checkout_attempts set capture_started_at=now()-interval '10 minutes' where id=a;
 update public.orders set payment_status='paid' where id=o.id;
 assert not public.resolve_checkout_reconciliation_v1(a,'release_capture','capture_not_found'),'released on paid order';
 s := ap5_test.checkout('stripe'); perform ap5_test.ready(s,'cs_ap5_r08');
 update public.checkout_attempts set capture_started_at=now()-interval '10 minutes' where id=s;
 assert not public.resolve_checkout_reconciliation_v1(s,'release_capture','capture_not_found'),'released stripe attempt';
 raise notice 'PASS R-08 release_capture guards';
end $$;

-- R-09 note stamps outcomes; malformed actions and outcomes are rejected.
do $$ declare a uuid; begin
 a := ap5_test.checkout('stripe');
 assert public.resolve_checkout_reconciliation_v1(a,'note','provider_unavailable');
 assert (ap5_test.attempt(a)).reconcile_outcome='provider_unavailable' and (ap5_test.attempt(a)).reconciled_at is not null;
 assert (ap5_test.attempt(a)).status='reserved';
 assert not public.resolve_checkout_reconciliation_v1(a,'paid','x');
 assert not public.resolve_checkout_reconciliation_v1(a,null,'x');
 assert not public.resolve_checkout_reconciliation_v1(a,'note','Provider Paid');
 assert not public.resolve_checkout_reconciliation_v1(a,'note','x''; drop table public.orders; --');
 assert not public.resolve_checkout_reconciliation_v1(a,'note',repeat('a',65));
 assert not public.resolve_checkout_reconciliation_v1(gen_random_uuid(),'note','x');
 raise notice 'PASS R-09 note and input validation';
end $$;

-- R-10 DB-10: failed -> paid from a verified source marks late payment and notifies once.
do $$ declare a uuid; o public.orders; first_mark timestamptz; begin
 a := ap5_test.checkout('stripe'); perform ap5_test.ready(a,'cs_ap5_r10');
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r10_fail','cs_ap5_r10',1500,'eur','failed','webhook');
 assert (ap5_test.order_of(a)).payment_status='failed' and (ap5_test.attempt(a)).status='failed';
 assert ap5_test.notifications(a)=0;
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r10_late','cs_ap5_r10',1500,'eur','paid','webhook');
 o := ap5_test.order_of(a);
 assert o.payment_status='paid' and o.payment_late_confirmed_at is not null,'late payment not marked';
 assert (ap5_test.attempt(a)).status='paid';
 assert ap5_test.notifications(a)=1,'restaurant not notified';
 assert (select source from public.checkout_webhook_events where event_id='evt_r10_late')='webhook';
 assert (select payment_status from public.checkout_webhook_events where event_id='evt_r10_late')='paid';
 first_mark := o.payment_late_confirmed_at;
 -- R-11 replay and a second confirmation change nothing.
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r10_late','cs_ap5_r10',1500,'eur','paid','webhook');
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','reconcile:cs_ap5_r10:paid','cs_ap5_r10',1500,'eur','paid','reconciliation');
 assert ap5_test.notifications(a)=1,'duplicate notification';
 assert (ap5_test.order_of(a)).payment_late_confirmed_at=first_mark,'late mark moved';
 assert (select count(*) from public.checkout_webhook_events e join public.checkout_attempts x on x.id=e.attempt_id where x.id=a)=3;
 raise notice 'PASS R-10 failed->paid marks late payment and enqueues payment_late_confirmed';
 raise notice 'PASS R-11 replayed or repeated confirmation is idempotent';
end $$;

-- R-12 the regular path neither marks nor notifies; capture and reconciliation sources work.
do $$ declare a uuid; p uuid; begin
 a := ap5_test.checkout('stripe'); perform ap5_test.ready(a,'cs_ap5_r12');
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','reconcile:cs_ap5_r12:paid','cs_ap5_r12',1500,'EUR','paid','reconciliation');
 assert (ap5_test.order_of(a)).payment_status='paid' and (ap5_test.order_of(a)).payment_late_confirmed_at is null;
 assert ap5_test.notifications(a)=0;
 p := ap5_test.checkout('paypal'); perform ap5_test.ready(p,'AP5-R12');
 assert public.apply_checkout_event_v2('paypal','merchant_ap5_one','capture:CAP-R12','AP5-R12',1500,'EUR','paid','capture');
 assert (ap5_test.order_of(p)).payment_status='paid' and ap5_test.notifications(p)=0;
 raise notice 'PASS R-12 pending->paid stays unmarked';
end $$;

-- R-13 unverified or inconsistent sources are rejected before any state change.
do $$ declare a uuid; n bigint; begin
 a := ap5_test.checkout('stripe'); perform ap5_test.ready(a,'cs_ap5_r13');
 update public.orders set payment_status='failed' where id=(ap5_test.attempt(a)).order_id;
 select count(*) into n from public.checkout_webhook_events;
 assert not public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r13_a','cs_ap5_r13',1500,'EUR','paid',null);
 assert not public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r13_b','cs_ap5_r13',1500,'EUR','paid','admin');
 assert not public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r13_c','cs_ap5_r13',1500,'EUR','paid','capture');
 assert not public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r13_d','cs_ap5_r13',1500,'EUR','refunded','webhook');
 assert not public.apply_checkout_event_v2('stripe','acct_ap5_two','evt_r13_e','cs_ap5_r13',1500,'EUR','paid','webhook');
 assert not public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r13_f','cs_ap5_r13',1499,'EUR','paid','webhook');
 assert not public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r13_g','cs_ap5_r13',1500,'USD','paid','webhook');
 assert not public.apply_checkout_event_v2('paypal','acct_ap5_one','evt_r13_h','cs_ap5_r13',1500,'EUR','paid','webhook');
 assert (select count(*) from public.checkout_webhook_events)=n,'rejected event was recorded';
 assert (ap5_test.order_of(a)).payment_status='failed' and ap5_test.notifications(a)=0;
 raise notice 'PASS R-13 unverified source, provider, account, amount or currency rejected';
end $$;

-- R-14 legacy v1 delegates to v2 and gets the same DB-10 handling.
do $$ declare a uuid; begin
 a := ap5_test.checkout('stripe'); perform ap5_test.ready(a,'cs_ap5_r14');
 assert public.apply_checkout_event_v1('stripe','acct_ap5_one','evt_r14_fail','cs_ap5_r14',1500,'eur','failed');
 assert public.apply_checkout_event_v1('stripe','acct_ap5_one','evt_r14_late','cs_ap5_r14',1500,'eur','paid');
 assert (ap5_test.order_of(a)).payment_late_confirmed_at is not null and ap5_test.notifications(a)=1;
 assert (select source from public.checkout_webhook_events where event_id='evt_r14_late')='legacy_v1';
 raise notice 'PASS R-14 v1 wrapper';
end $$;

-- R-15 monotonic transitions remain: no downgrade from paid, failed never returns to pending.
do $$ declare a uuid; b uuid; begin
 a := ap5_test.checkout('stripe'); perform ap5_test.ready(a,'cs_ap5_r15');
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r15_paid','cs_ap5_r15',1500,'EUR','paid','webhook');
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r15_fail','cs_ap5_r15',1500,'EUR','failed','webhook');
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r15_pend','cs_ap5_r15',1500,'EUR','pending','webhook');
 assert (ap5_test.order_of(a)).payment_status='paid' and (ap5_test.attempt(a)).status='paid';
 b := ap5_test.checkout('stripe'); perform ap5_test.ready(b,'cs_ap5_r15b');
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r15b_fail','cs_ap5_r15b',1500,'EUR','failed','webhook');
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r15b_pend','cs_ap5_r15b',1500,'EUR','pending','reconciliation');
 assert (ap5_test.order_of(b)).payment_status='failed' and (ap5_test.order_of(b)).payment_late_confirmed_at is null;
 update public.orders set payment_status='refunded' where id=(ap5_test.attempt(b)).order_id;
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r15b_paid','cs_ap5_r15b',1500,'EUR','paid','webhook');
 assert (ap5_test.order_of(b)).payment_status='refunded' and ap5_test.notifications(b)=0;
 raise notice 'PASS R-15 no downgrade, failed->pending blocked, refunded untouched';
end $$;

-- R-16 reconciliation after a lost Stripe start: adopt, then the provider says paid.
do $$ declare a uuid; begin
 perform ap5_test.park_all();
 a := ap5_test.checkout('stripe'); perform ap5_test.age(a,interval '3 minutes',false);
 assert jsonb_array_length(public.claim_checkout_reconciliation_v1(20,120,1800,600))=1;
 assert public.adopt_checkout_reference_v1(a,'cs_ap5_r16',null);
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','reconcile:cs_ap5_r16:paid','cs_ap5_r16',1500,'EUR','paid','reconciliation');
 assert public.resolve_checkout_reconciliation_v1(a,'note','provider_paid');
 assert (ap5_test.order_of(a)).payment_status='paid' and (ap5_test.attempt(a)).status='paid';
 update public.checkout_attempts set reconcile_lease_until=null where id=a;
 assert jsonb_array_length(public.claim_checkout_reconciliation_v1(20,120,1800,600))=0,'settled attempt re-claimed';
 raise notice 'PASS R-16 end-to-end Stripe recovery sequence';
end $$;

-- R-17 tenant members cannot set the payment status of online orders; cash, status, ETA and cancel stay allowed.
do $$ declare s uuid; p uuid; c uuid; begin
 s := ap5_test.checkout('stripe'); perform ap5_test.ready(s,'cs_ap5_r17');
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r17_fail','cs_ap5_r17',1500,'EUR','failed','webhook');
 p := ap5_test.checkout('paypal');
 insert into public.orders(tenant_id,customer_name,payment_method,subtotal_cents,total_cents)
 values('a5000000-0000-4000-8000-000000000001','AP5 Cash','cash',1500,1500) returning id into c;
 perform set_config('ap5.r17_stripe',s::text,false);
 perform set_config('ap5.r17_paypal',p::text,false);
 perform set_config('ap5.r17_stripe_order',(ap5_test.attempt(s)).order_id::text,false);
 perform set_config('ap5.r17_paypal_order',(ap5_test.attempt(p)).order_id::text,false);
 perform set_config('ap5.r17_cash_order',c::text,false);
end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub','a5000000-0000-4000-8000-0000000000a1',false),
 set_config('request.jwt.claims','{"sub":"a5000000-0000-4000-8000-0000000000a1","role":"authenticated"}',false) \g /dev/null
do $$ declare s uuid := current_setting('ap5.r17_stripe_order'); p uuid := current_setting('ap5.r17_paypal_order');
 c uuid := current_setting('ap5.r17_cash_order'); n integer; begin
 assert (select count(*) from public.orders where id in (s,p,c))=3,'member cannot see its orders';
 begin update public.orders set payment_status='paid' where id=s; raise exception 'R-17 member set failed stripe order paid'; exception when insufficient_privilege then null; end;
 begin update public.orders set payment_status='paid' where id=p; raise exception 'R-17 member set paypal order paid'; exception when insufficient_privilege then null; end;
 begin update public.orders set payment_status='failed' where id=p; raise exception 'R-17 member set paypal order failed'; exception when insufficient_privilege then null; end;
 begin update public.orders set payment_method='cash' where id=s; raise exception 'R-17 member switched stripe order to cash'; exception when insufficient_privilege then null; end;
 begin update public.orders set payment_method='stripe',payment_status='paid' where id=c; raise exception 'R-17 member switched cash order to paid stripe'; exception when insufficient_privilege then null; end;
 begin
  insert into public.orders(tenant_id,customer_name,payment_method,payment_status,subtotal_cents,total_cents)
  values('a5000000-0000-4000-8000-000000000001','AP5 Fake','stripe','paid',1500,1500);
  raise exception 'R-17 member inserted a paid stripe order';
 exception when insufficient_privilege then null; end;
 -- An unpaid online order is not accepted (202611111001); status and ETA updates work on the cash order.
 begin update public.orders set status='confirmed',updated_at=now() where id=p; raise exception 'R-17 member accepted unpaid paypal order'; exception when sqlstate '22023' then null; end;
 update public.orders set status='confirmed',updated_at=now() where id=c; get diagnostics n=row_count; assert n=1,'status update blocked';
 update public.orders set status='in_preparation',estimated_ready_at=now()+interval '15 minutes',updated_at=now()
 where id=c and status='confirmed'; get diagnostics n=row_count; assert n=1,'ETA update blocked';
 update public.orders set status='cancelled',updated_at=now() where id=s; get diagnostics n=row_count; assert n=1,'cancel blocked';
 update public.orders set payment_status='paid',updated_at=now() where id=c and payment_method='cash' and payment_status='pending';
 get diagnostics n=row_count; assert n=1,'cash confirm blocked';
 assert (select payment_status from public.orders where id=c)='paid';
 assert (select payment_status from public.orders where id=s)='failed' and (select payment_status from public.orders where id=p)='pending';
 raise notice 'PASS R-17 member cannot write online payment status nor accept an unpaid online order; cash confirm, status, ETA and cancel work';
end $$;
reset role;
select set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claims','',false) \g /dev/null
set role service_role;

-- R-18 the verified provider paths still change the payment status behind the guard.
do $$ declare s uuid := current_setting('ap5.r17_stripe'); p uuid := current_setting('ap5.r17_paypal'); begin
 assert public.apply_checkout_event_v2('stripe','acct_ap5_one','evt_r18_late','cs_ap5_r17',1500,'EUR','paid','webhook');
 assert (ap5_test.order_of(s)).payment_status='paid' and (ap5_test.order_of(s)).payment_late_confirmed_at is not null;
 perform ap5_test.age(p,interval '40 minutes');
 assert public.resolve_checkout_reconciliation_v1(p,'abandon','abandoned_no_paypal_reference');
 assert (ap5_test.order_of(p)).payment_status='failed';
 raise notice 'PASS R-18 apply_checkout_event_v2 and reconciliation still set online payment status';
end $$;
