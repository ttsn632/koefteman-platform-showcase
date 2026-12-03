-- DEV-002 Package B sequential SQL checks (order-state binding). Synthetic data, networkless database.
-- B-01 is the review's V-C1 as a regression, B-02 the F-11 part of V-A1 (the F-02 part, unpaid online
-- orders that staff can accept, belongs to Package E). V-K1 runs in run.sh with two real sessions.
\set ON_ERROR_STOP on
set client_min_messages = notice;

set role anon;
do $$ declare k text; o jsonb; begin
 foreach k in array array['c1_s','c1_s_pre','c1_s_late','a1','a1_c','t1','dl'] loop
  o := pkgb_test.guest_order('stripe'); insert into pkgb_test.kv values(k,o::text);
 end loop;
 foreach k in array array['c1_p','c1_p_new'] loop
  o := pkgb_test.guest_order('paypal'); insert into pkgb_test.kv values(k,o::text);
 end loop;
end $$;
reset role;
create function pkgb_test.o(p_key text) returns jsonb language sql as $$ select v::jsonb from pkgb_test.kv where k=p_key $$;
create function pkgb_test.id(p_key text) returns uuid language sql as $$ select (v::jsonb->>'orderId')::uuid from pkgb_test.kv where k=p_key $$;
grant execute on all functions in schema pkgb_test to anon, authenticated, service_role;

-- Payment starts before the restaurant cancels: a PayPal approval and a Stripe session already exist.
set role service_role;
do $$ begin
 perform pkgb_test.start(pkgb_test.o('c1_p'),'paypal','PKGB-PP-CANCELLED');
 perform pkgb_test.start(pkgb_test.o('c1_s_pre'),'stripe','cs_pkgb_pre_cancel');
 perform pkgb_test.start(pkgb_test.o('c1_s_late'),'stripe','cs_pkgb_late_cancel');
 assert public.apply_checkout_event_v2('stripe','acct_pkgb_one','evt_pkgb_late_fail','cs_pkgb_late_cancel',1500,'eur','failed','webhook');
end $$;
reset role;
set role authenticated;
select pkgb_test.as_member('b5000000-0000-4000-8000-0000000000a1') \g /dev/null
update public.orders set status='cancelled',updated_at=now()
 where id in (pkgb_test.id('c1_s'),pkgb_test.id('c1_p'),pkgb_test.id('c1_s_pre'),pkgb_test.id('c1_s_late'));
reset role;
select pkgb_test.as_member(null) \g /dev/null

-- B-01 / V-C1 regression (F-05).
set role service_role;
do $$ declare s uuid := pkgb_test.id('c1_s'); pre uuid := pkgb_test.id('c1_s_pre'); late uuid := pkgb_test.id('c1_s_late');
 p uuid := pkgb_test.id('c1_p'); o record; begin
 assert public.claim_checkout_attempt_v1(s,'b5000000-0000-4000-8000-000000000001',pkgb_test.o('c1_s')->>'checkoutToken','stripe') is null,
   'cancelled order was claimable';
 assert not exists(select 1 from public.checkout_attempts where order_id=s),'claim on cancelled order created an attempt';
 assert public.claim_checkout_attempt_v1(pre,'b5000000-0000-4000-8000-000000000001',pkgb_test.o('c1_s_pre')->>'checkoutToken','stripe') is null,
   'retry on cancelled order returned the existing attempt';
 assert public.reserve_paypal_capture_v1(p,'b5000000-0000-4000-8000-000000000001','PKGB-PP-CANCELLED') is null,
   'capture on cancelled paypal order was reserved';
 assert (select capture_started_at is null from public.checkout_attempts where order_id=p);
 -- A paid PayPal order that is NOT cancelled still reserves (contract unchanged).
 perform pkgb_test.start(pkgb_test.o('c1_p_new'),'paypal','PKGB-PP-OPEN');
 assert public.reserve_paypal_capture_v1(pkgb_test.id('c1_p_new'),'b5000000-0000-4000-8000-000000000001','PKGB-PP-OPEN') is not null;

 -- The customer pays the Stripe session that existed before the cancellation: recorded, flagged, alerted.
 assert public.apply_checkout_event_v2('stripe','acct_pkgb_one','evt_pkgb_pre','cs_pkgb_pre_cancel',1500,'eur','paid','webhook');
 select * into o from public.orders where id=pre;
 assert o.status='cancelled' and o.payment_status='paid','paid on cancelled order: '||o.status||','||o.payment_status;
 assert o.payment_on_cancelled_at is not null and o.payment_late_confirmed_at is null,'paid-on-cancelled flag missing';
 assert pkgb_test.outbox(pre,'payment_on_cancelled_order')=1 and pkgb_test.outbox(pre,'payment_late_confirmed')=0;
 assert pkgb_test.alerts(pre)='payment_on_cancelled_order:raised:webhook:-',pkgb_test.alerts(pre);
 assert (select status from public.checkout_attempts where order_id=pre)='paid';
 -- Replay and a second provider path do not raise a second alert.
 assert public.apply_checkout_event_v2('stripe','acct_pkgb_one','evt_pkgb_pre','cs_pkgb_pre_cancel',1500,'eur','paid','webhook');
 assert public.apply_checkout_event_v2('stripe','acct_pkgb_one','reconcile:cs_pkgb_pre_cancel:paid','cs_pkgb_pre_cancel',1500,'eur','paid','reconciliation');
 assert pkgb_test.outbox(pre,'payment_on_cancelled_order')=1 and pkgb_test.alerts(pre)='payment_on_cancelled_order:raised:webhook:-';

 -- Failed, then cancelled, then paid: both facts are flagged, the restaurant gets one refund alert.
 assert public.apply_checkout_event_v2('stripe','acct_pkgb_one','evt_pkgb_late_paid','cs_pkgb_late_cancel',1500,'eur','paid','webhook');
 select * into o from public.orders where id=late;
 assert o.status='cancelled' and o.payment_status='paid' and o.payment_on_cancelled_at is not null and o.payment_late_confirmed_at is not null;
 assert pkgb_test.outbox(late,'payment_on_cancelled_order')=1 and pkgb_test.outbox(late,'payment_late_confirmed')=0;
 assert pkgb_test.alerts(late)='payment_on_cancelled_order:raised:webhook:-',pkgb_test.alerts(late);
 raise notice 'PASS B-01 (V-C1) cancelled orders are neither claimable nor capturable; a provider payment on one is recorded, stays cancelled, flagged, alerted once and audited';
end $$;

-- B-02 / V-A1 regression, F-11 part: a late payment raised by the verified path.
do $$ declare a uuid := pkgb_test.id('a1'); ac uuid := pkgb_test.id('a1_c'); begin
 perform pkgb_test.start(pkgb_test.o('a1_c'),'stripe','cs_pkgb_a1_c');
 assert public.apply_checkout_event_v2('stripe','acct_pkgb_one','evt_pkgb_a1_c_fail','cs_pkgb_a1_c',1500,'eur','failed','webhook');
 assert public.apply_checkout_event_v2('stripe','acct_pkgb_one','evt_pkgb_a1_c_late','cs_pkgb_a1_c',1500,'eur','paid','webhook');
 assert (select payment_late_confirmed_at is not null and payment_on_cancelled_at is null from public.orders where id=ac);
 perform pkgb_test.start(pkgb_test.o('a1'),'stripe','cs_pkgb_a1');
 assert public.apply_checkout_event_v2('stripe','acct_pkgb_one','evt_pkgb_a1_fail','cs_pkgb_a1',1500,'eur','failed','webhook');
 assert public.apply_checkout_event_v2('stripe','acct_pkgb_one','evt_pkgb_a1_late','cs_pkgb_a1',1500,'eur','paid','webhook');
 assert (select payment_late_confirmed_at is not null and payment_on_cancelled_at is null from public.orders where id=a);
 assert pkgb_test.outbox(a,'payment_late_confirmed')=1 and pkgb_test.alerts(a)='payment_late_confirmed:raised:webhook:-',pkgb_test.alerts(a);
end $$;
reset role;

-- Lowest roles: may neither clear nor set the flags, nor write the acknowledgement or the audit directly.
-- Kitchen sees every order of its tenant; drivers see delivery orders only (role model A).
set role authenticated;
select pkgb_test.as_member('b5000000-0000-4000-8000-0000000000c1') \g /dev/null
do $$ declare a uuid := pkgb_test.id('a1'); t uuid := pkgb_test.id('t1'); begin
 assert (select count(*) from public.orders where id=a)=1,'kitchen cannot see the order';
 begin update public.orders set payment_late_confirmed_at=null where id=a; raise exception 'B-02 kitchen cleared late flag';
 exception when insufficient_privilege then null; end;
 begin update public.orders set payment_on_cancelled_at=now() where id=t; raise exception 'B-02 kitchen set cancelled flag';
 exception when insufficient_privilege then null; end;
 begin update public.orders set payment_alert_acknowledged_at=now(),payment_alert_decision='refund' where id=a; raise exception 'B-02 kitchen acknowledged directly';
 exception when insufficient_privilege then null; end;
 begin insert into public.order_payment_alert_events(tenant_id,order_id,alert,action) values('b5000000-0000-4000-8000-000000000001',a,'payment_late_confirmed','acknowledged');
  raise exception 'B-02 kitchen wrote the audit'; exception when insufficient_privilege then null; end;
 begin perform public.acknowledge_payment_alert_v1(a,'refund'); raise exception 'B-02 kitchen decided the alert';
 exception when insufficient_privilege then null; end;
end $$;
select pkgb_test.as_member('b5000000-0000-4000-8000-0000000000d1') \g /dev/null
do $$ begin
 assert (select count(*) from public.orders where id=pkgb_test.id('a1'))=0,'driver sees a pickup order';
 begin perform public.acknowledge_payment_alert_v1(pkgb_test.id('a1'),'prepare'); raise exception 'B-02 driver decided the alert';
 exception when insufficient_privilege then null; end;
end $$;
select pkgb_test.as_member('b5000000-0000-4000-8000-0000000000a1') \g /dev/null
do $$ declare t uuid := pkgb_test.id('t1'); begin
 begin update public.orders set payment_late_confirmed_at=now() where id=t; raise exception 'B-02 admin set late flag directly';
 exception when insufficient_privilege then null; end;
 begin
  insert into public.orders(tenant_id,customer_name,payment_method,subtotal_cents,total_cents,payment_late_confirmed_at)
  values('b5000000-0000-4000-8000-000000000001','PkgB Fake','cash',1500,1500,now());
  raise exception 'B-02 admin inserted a flagged order';
 exception when insufficient_privilege then null; end;
end $$;
-- Another tenant's admin can neither see nor decide it.
select pkgb_test.as_member('b5000000-0000-4000-8000-0000000000e2') \g /dev/null
do $$ begin
 assert not public.acknowledge_payment_alert_v1(pkgb_test.id('a1'),'refund'),'foreign tenant decided the alert';
 assert (select count(*) from public.order_payment_alert_events)=0,'foreign tenant reads the audit';
end $$;
-- Staff decides with an audited acknowledgement; the flag itself stays as evidence.
select pkgb_test.as_member('b5000000-0000-4000-8000-0000000000b1') \g /dev/null
do $$ declare a uuid := pkgb_test.id('a1'); pre uuid := pkgb_test.id('c1_s_pre'); o record; begin
 assert not public.acknowledge_payment_alert_v1(a,'later'),'invalid decision accepted';
 assert not public.acknowledge_payment_alert_v1(pkgb_test.id('t1'),'prepare'),'order without alert acknowledged';
 assert public.acknowledge_payment_alert_v1(a,'prepare','Kunde wartet');
 select * into o from public.orders where id=a;
 assert o.payment_late_confirmed_at is not null and o.payment_alert_acknowledged_at is not null
   and o.payment_alert_acknowledged_by='b5000000-0000-4000-8000-0000000000b1' and o.payment_alert_decision='prepare';
 assert not public.acknowledge_payment_alert_v1(a,'refund'),'decision was overwritten';
 assert (select count(*) from public.order_payment_alert_events where order_id=a)=2,'member cannot read its audit';
 assert (select actor::text||','||decision||','||note from public.order_payment_alert_events where order_id=a and action='acknowledged')
   ='b5000000-0000-4000-8000-0000000000b1,prepare,Kunde wartet';
 assert not public.acknowledge_payment_alert_v1(pre,'prepare'),'cancelled order alert accepted prepare';
 assert public.acknowledge_payment_alert_v1(pre,'refund');
 assert (select payment_alert_decision from public.orders where id=pre)='refund';
 update public.orders set status='cancelled',updated_at=now() where id=pkgb_test.id('a1_c');
 assert not public.acknowledge_payment_alert_v1(pkgb_test.id('a1_c'),'prepare'),'late alert on an order cancelled afterwards accepted prepare';
 assert public.acknowledge_payment_alert_v1(pkgb_test.id('a1_c'),'refund');
 assert (select payment_alert_decision from public.orders where id=pkgb_test.id('a1_c'))='refund';
 -- Members still change the order status (R-17 behaviour stays).
 update public.orders set status='confirmed',updated_at=now() where id=a;
 assert (select status from public.orders where id=a)='confirmed','status update blocked';
end $$;
reset role;
select pkgb_test.as_member(null) \g /dev/null
do $$ begin
 assert pkgb_test.alerts(pkgb_test.id('a1'))='payment_late_confirmed:raised:webhook:-,payment_late_confirmed:acknowledged:-:prepare',pkgb_test.alerts(pkgb_test.id('a1'));
 assert pkgb_test.alerts(pkgb_test.id('c1_s_pre'))='payment_on_cancelled_order:raised:webhook:-,payment_on_cancelled_order:acknowledged:-:refund';
end $$;
set role anon;
do $$ begin
 begin perform public.acknowledge_payment_alert_v1(pkgb_test.id('a1'),'refund'); raise exception 'B-02 anon may call acknowledge';
 exception when insufficient_privilege then null; end;
 begin perform 1 from public.order_payment_alert_events; raise exception 'B-02 anon reads the audit';
 exception when insufficient_privilege then null; end;
 raise notice 'PASS B-02 (V-A1/F-11) payment alert flags are set only by the verified path; owner/admin/staff close them with an audited decision; driver, kitchen, other tenants and anon cannot';
end $$;
reset role;

-- B-04 (I-7) expired capabilities are purged after a day; live and recently expired ones stay.
do $$ declare old uuid; recent uuid; other uuid; n integer; begin
 insert into public.orders(tenant_id,customer_name,payment_method,subtotal_cents,total_cents)
 values('b5000000-0000-4000-8000-000000000001','PkgB Old','stripe',1500,1500) returning id into old;
 insert into public.orders(tenant_id,customer_name,payment_method,subtotal_cents,total_cents)
 values('b5000000-0000-4000-8000-000000000001','PkgB Recent','stripe',1500,1500) returning id into recent;
 insert into public.orders(tenant_id,customer_name,payment_method,subtotal_cents,total_cents)
 values('b5000000-0000-4000-8000-000000000002','PkgB Foreign','stripe',1500,1500) returning id into other;
 insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at) values
  (old,'b5000000-0000-4000-8000-000000000001',extensions.digest('pkgb-old','sha256'),now()-interval '2 days'),
  (recent,'b5000000-0000-4000-8000-000000000001',extensions.digest('pkgb-recent','sha256'),now()-interval '1 hour'),
  (other,'b5000000-0000-4000-8000-000000000002',extensions.digest('pkgb-foreign','sha256'),now()-interval '2 days');
 perform set_config('pkgb.old',old::text,false);perform set_config('pkgb.recent',recent::text,false);perform set_config('pkgb.foreign',other::text,false);
end $$;
set role service_role;
do $$ declare old uuid := current_setting('pkgb.old'); recent uuid := current_setting('pkgb.recent'); other uuid := current_setting('pkgb.foreign'); a jsonb; begin
 -- A guest claim purges its own tenant only.
 a := public.claim_checkout_attempt_v1(pkgb_test.id('dl'),'b5000000-0000-4000-8000-000000000001',pkgb_test.o('dl')->>'checkoutToken','stripe');
 assert a is not null and (a->>'mayInitiate')::boolean;
 assert not exists(select 1 from public.checkout_capabilities where order_id=old),'old capability not purged by claim';
 assert exists(select 1 from public.checkout_capabilities where order_id=recent),'recently expired capability purged';
 assert exists(select 1 from public.checkout_capabilities where order_id=other),'claim purged another tenant';
 assert exists(select 1 from public.checkout_capabilities where order_id=pkgb_test.id('dl')),'live capability purged';
 assert public.purge_expired_checkout_capabilities_v1(null,100)=1;
 assert not exists(select 1 from public.checkout_capabilities where order_id=other);
 assert public.complete_checkout_attempt_v1((a->>'id')::uuid,'cs_pkgb_deadlock','https://checkout.invalid/dl');
 insert into pkgb_test.kv values('dl_attempt',a->>'id');
end $$;
reset role;
set role authenticated;
do $$ begin
 begin perform public.purge_expired_checkout_capabilities_v1(null,100); raise exception 'B-04 member may purge';
 exception when insufficient_privilege then null; end;
 raise notice 'PASS B-04 (I-7) expired capabilities are purged after a day, tenant-scoped from the claim, service role only';
end $$;
reset role;
