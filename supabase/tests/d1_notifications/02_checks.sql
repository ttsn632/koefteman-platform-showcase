-- D1 sequential SQL checks. Each block raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- D-01 grants: worker/function RPCs are service-role only, tenant RPCs need a signed-in user,
-- the confirmation RPC is public (the guest token is the authorization).
do $$ declare f text; begin
 foreach f in array array[
  'public.record_order_notification_result_v1(uuid,uuid,text,text)',
  'public.claim_due_order_notifications_v1(integer)',
  'public.get_order_notification_payload_v1(uuid,uuid)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service_role may not execute '||f;
 end loop;
 foreach f in array array[
  'public.get_tenant_notification_settings_v1(uuid)',
  'public.set_tenant_notification_settings_v1(uuid,jsonb,text)',
  'public.list_order_notifications_v1(uuid,text,integer)',
  'public.retry_order_notification_v1(uuid,uuid,text)',
  'public.get_order_notification_sweeper_status_v1(uuid)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
 end loop;
 foreach f in array array['public.notification_actor_role(uuid,public.user_role[],text)','public.notification_settings_snapshot(uuid)',
  'public.enqueue_order_received_notification()'] loop
  assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute helper '||f;
 end loop;
 assert has_function_privilege('anon','public.get_public_order_confirmation_v1(uuid,uuid,text)','execute');
 assert (select relrowsecurity from pg_class where oid='public.order_notification_outbox'::regclass),'outbox without RLS';
 assert not has_table_privilege('authenticated','public.tenant_email_settings','update');
 assert not has_table_privilege('authenticated','public.tenant_email_settings','insert');
 assert not has_table_privilege('authenticated','public.tenant_notification_templates','insert');
 assert not has_table_privilege('authenticated','public.tenant_notification_audit_events','insert');
 assert not has_table_privilege('authenticated','public.order_notification_sweeper_status','select');
 assert not has_table_privilege('authenticated','public.order_notification_sweeper_status','update');
 assert not exists(select 1 from public.order_notification_sweeper_status),'heartbeat before any sweeper run';
 raise notice 'PASS D-01 grants';
end $$;

-- D-01b outbox rows left unprocessed before D1 are failed, not retried; delivered rows are untouched.
do $$ begin
 assert (select failed_at is not null and last_error='legacy_unprocessed' and next_attempt_at is null and processed_at is null
   from public.order_notification_outbox where id='d1000000-0000-4000-8000-0000000000c1'),'legacy unprocessed row not failed';
 assert (select failed_at is null and last_error is null and processed_at is not null
   from public.order_notification_outbox where id='d1000000-0000-4000-8000-0000000000c2'),'legacy sent row changed';
 raise notice 'PASS D-01b pre-D1 unprocessed outbox rows are marked failed (legacy_unprocessed)';
end $$;

-- D-02 a cash order enqueues order_placed exactly once; an online order enqueues nothing at creation.
do $$ declare c uuid; o uuid; begin
 c := d1_test.cash_order();
 assert d1_test.events(c)='order_placed','cash events '||d1_test.events(c);
 -- Staff confirming the cash payment is not an online payment: no order_paid.
 update public.orders set payment_status='paid' where id=c;
 update public.orders set status='confirmed' where id=c;
 assert d1_test.events(c)='order_confirmed,order_placed','cash after confirm '||d1_test.events(c);
 o := d1_test.online_order('stripe','cs_d1_d02');
 assert d1_test.events(o)='','online at creation '||d1_test.events(o);
 raise notice 'PASS D-02 cash order_placed once, online order silent until paid';
end $$;

set role service_role;
-- D-03 online pending -> paid enqueues order_paid once, through every provider path.
do $$ declare s uuid; p uuid; begin
 s := d1_test.online_order('stripe','cs_d1_d03');
 assert public.apply_checkout_event_v2('stripe','acct_d1_one','evt_d1_d03_pending','cs_d1_d03',1500,'EUR','pending','webhook');
 assert d1_test.events(s)='','pending enqueued '||d1_test.events(s);
 assert public.apply_checkout_event_v2('stripe','acct_d1_one','evt_d1_d03_paid','cs_d1_d03',1500,'EUR','paid','webhook');
 assert public.apply_checkout_event_v2('stripe','acct_d1_one','evt_d1_d03_paid','cs_d1_d03',1500,'EUR','paid','webhook'),'replay';
 assert public.apply_checkout_event_v2('stripe','acct_d1_one','reconcile:cs_d1_d03:paid','cs_d1_d03',1500,'EUR','paid','reconciliation');
 assert d1_test.events(s)='order_paid','stripe events '||d1_test.events(s);
 p := d1_test.online_order('paypal','D1-D03-PP');
 update public.checkout_attempts set capture_started_at=now() where order_id=p;
 assert public.apply_checkout_event_v2('paypal','merchant_d1_one','capture:D1CAP','D1-D03-PP',1500,'EUR','paid','capture');
 assert d1_test.events(p)='order_paid','paypal events '||d1_test.events(p);
 raise notice 'PASS D-03 pending -> paid enqueues order_paid once (webhook, replay, reconciliation, capture)';
end $$;

-- D-04 late (failed -> paid) and cancelled orders do not tell the customer "eingegangen".
do $$ declare l uuid; x uuid; begin
 l := d1_test.online_order('stripe','cs_d1_d04_late');
 assert public.apply_checkout_event_v2('stripe','acct_d1_one','evt_d1_d04_fail','cs_d1_d04_late',1500,'EUR','failed','webhook');
 assert public.apply_checkout_event_v2('stripe','acct_d1_one','evt_d1_d04_late','cs_d1_d04_late',1500,'EUR','paid','webhook');
 assert d1_test.events(l)='payment_late_confirmed','late events '||d1_test.events(l);
 x := d1_test.online_order('stripe','cs_d1_d04_cancel');
 update public.orders set status='cancelled' where id=x;
 assert public.apply_checkout_event_v2('stripe','acct_d1_one','evt_d1_d04_cancel','cs_d1_d04_cancel',1500,'EUR','paid','webhook');
 -- DEV-002 F-05: the restaurant gets payment_on_cancelled_order; the customer gets no order_paid.
 assert d1_test.events(x)='payment_on_cancelled_order','cancelled events '||d1_test.events(x);
 raise notice 'PASS D-04 late confirmation and cancelled order send no order_paid';
end $$;

-- D-05 results: retry backs off 2,4,8,16,32 min, the 6th failure is final; failed is final at once.
do $$ declare n public.order_notification_outbox; r record; i integer; begin
 n := d1_test.outbox(d1_test.cash_order(),'order_placed');
 assert not public.record_order_notification_result_v1(n.id,gen_random_uuid(),'sent',null),'wrong token accepted';
 assert not public.record_order_notification_result_v1(n.id,n.dispatch_token,'bogus',null),'bad outcome accepted';
 for i in 1..5 loop
  select * into r from public.claim_order_notification(n.id,n.dispatch_token);
  assert r.id=n.id,'claim '||i;
  assert public.record_order_notification_result_v1(n.id,n.dispatch_token,'retry','resend_503');
  select * into n from public.order_notification_outbox where id=n.id;
  assert n.failed_at is null and n.attempts=i,'attempt '||i;
  assert n.next_attempt_at between now()+interval '2 minutes'*power(2,i-1)-interval '5 seconds' and now()+interval '2 minutes'*power(2,i-1)+interval '5 seconds',
   'backoff '||i||' '||n.next_attempt_at;
  assert n.last_error='resend_503';
  update public.order_notification_outbox set last_attempt_at=now()-interval '1 minute' where id=n.id;
 end loop;
 select * into r from public.claim_order_notification(n.id,n.dispatch_token);
 assert public.record_order_notification_result_v1(n.id,n.dispatch_token,'retry','resend_500');
 select * into n from public.order_notification_outbox where id=n.id;
 assert n.attempts=6 and n.failed_at is not null and n.next_attempt_at is null and n.processed_at is null,'6th failure not final';
 update public.order_notification_outbox set last_attempt_at=now()-interval '1 minute' where id=n.id;
 assert not exists(select 1 from public.claim_order_notification(n.id,n.dispatch_token)),'failed row claimed';
 n := d1_test.outbox(d1_test.cash_order(),'order_placed');
 perform public.claim_order_notification(n.id,n.dispatch_token);
 assert public.record_order_notification_result_v1(n.id,n.dispatch_token,'failed','sender_not_configured');
 assert (d1_test.outbox(n.order_id,'order_placed')).failed_at is not null;
 n := d1_test.outbox(d1_test.cash_order(),'order_placed');
 perform public.claim_order_notification(n.id,n.dispatch_token);
 assert public.record_order_notification_result_v1(n.id,n.dispatch_token,'sent',null);
 n := d1_test.outbox(n.order_id,'order_placed');
 assert n.processed_at is not null and n.last_error is null;
 assert not public.record_order_notification_result_v1(n.id,n.dispatch_token,'retry','late'),'processed row changed';
 raise notice 'PASS D-05 retry backoff, max attempts, permanent failure and sent are recorded';
end $$;

-- D-06 sweeper: only due rows, leased once; exhausted rows become failed instead.
do $$ declare fresh uuid; due uuid; inflight uuid; backoff uuid; done uuid; spent uuid; lost uuid; v jsonb; ids uuid[]; begin
 perform d1_test.park_outbox();
 fresh := (d1_test.outbox(d1_test.cash_order(),'order_placed')).id;
 due := d1_test.due_row();
 inflight := d1_test.due_row();
 update public.order_notification_outbox set attempts=1,last_attempt_at=now()-interval '30 seconds' where id=inflight;
 backoff := d1_test.due_row();
 update public.order_notification_outbox set attempts=1,last_attempt_at=now()-interval '3 minutes',next_attempt_at=now()+interval '1 minute' where id=backoff;
 done := d1_test.due_row();
 update public.order_notification_outbox set processed_at=now() where id=done;
 spent := d1_test.due_row();
 update public.order_notification_outbox set attempts=6,last_attempt_at=now()-interval '10 minutes' where id=spent;
 lost := d1_test.due_row();
 update public.order_notification_outbox set dispatch_count=12,next_attempt_at=now()-interval '1 second' where id=lost;
 v := public.claim_due_order_notifications_v1(50);
 select array_agg((e->>'id')::uuid) into ids from jsonb_array_elements(v) e;
 assert ids=array[due],'unexpected sweep '||v::text;
 assert not ('d1000000-0000-4000-8000-0000000000c1'=any(ids)),'legacy row swept';
 assert (select e->>'dispatchToken' from jsonb_array_elements(v) e)=(select dispatch_token::text from public.order_notification_outbox where id=due);
 assert (select dispatch_count=1 and next_attempt_at>now()+interval '1 minute' from public.order_notification_outbox where id=due),'lease';
 assert public.claim_due_order_notifications_v1(50)='[]'::jsonb,'leased row returned again';
 assert (select failed_at is not null and last_error='max_attempts' from public.order_notification_outbox where id=spent),'spent not failed';
 assert (select failed_at is not null and last_error='dispatch_unreachable' from public.order_notification_outbox where id=lost),'lost not failed';
 assert (select failed_at is null from public.order_notification_outbox where id=fresh);
 raise notice 'PASS D-06 sweeper picks due rows only, leases them, fails exhausted rows';
end $$;
reset role;

-- D-07 guest confirmation: right token only, no contact data, readable for 24 hours.
select set_config('d1.paid',(select order_id::text from d1_test.tokens t join public.order_notification_outbox n using(order_id)
 where n.event='order_paid' limit 1),false) \g /dev/null
select set_config('d1.paid_number',(select order_number::text from public.orders where id=current_setting('d1.paid')::uuid),false) \g /dev/null
set role anon;
do $$ declare o uuid := current_setting('d1.paid')::uuid; c uuid; v jsonb; begin
 v := public.get_public_order_confirmation_v1(o,'d1000000-0000-4000-8000-000000000001',d1_test.token(o));
 assert v->>'paymentStatus'='paid' and v->>'status'='new' and v->>'paymentMethod' in ('stripe','paypal'),'confirmation '||coalesce(v::text,'null');
 assert (v->>'totalCents')::int=1500 and v->>'currency'='EUR' and jsonb_array_length(v->'items')=1;
 assert v->>'orderNumber'=current_setting('d1.paid_number') and not v ? 'orderName','order number '||v::text;
 assert v::text !~* '(online@example|\+491111|D1 Online|customer|token|cs_d1|acct_d1)','confirmation leaks '||v::text;
 assert public.get_public_order_confirmation_v1(o,'d1000000-0000-4000-8000-000000000001',md5('x')||md5('y')) is null,'wrong token';
 assert public.get_public_order_confirmation_v1(o,'d1000000-0000-4000-8000-000000000002',d1_test.token(o)) is null,'wrong tenant';
 assert public.get_public_order_confirmation_v1(o,'d1000000-0000-4000-8000-000000000001','not-a-token') is null,'malformed token';
 assert public.get_public_order_confirmation_v1(o,'d1000000-0000-4000-8000-000000000001',null) is null,'null token';
 c := d1_test.online_order('stripe','cs_d1_d07');
 v := public.get_public_order_confirmation_v1(c,'d1000000-0000-4000-8000-000000000001',d1_test.token(c));
 assert v->>'paymentStatus'='pending','pending state';
 raise notice 'PASS D-07 confirmation needs the order token and returns no contact data';
end $$;
reset role;
do $$ declare c uuid; begin
 select order_id into c from d1_test.tokens order by order_id limit 1;
 update public.checkout_capabilities set created_at=now()-interval '25 hours',expires_at=now()-interval '24 hours' where order_id=c;
 assert public.get_public_order_confirmation_v1(c,(select tenant_id from public.orders where id=c),d1_test.token(c)) is null,'expired read window';
 raise notice 'PASS D-07b confirmation closes 24 hours after checkout';
end $$;

-- D-08 settings: backfill keeps the old sender for existing tenants only; role-checked, validated, audited.
do $$ begin
 assert (select sender_name='Köfteman' and sender_email='bestellung@koefteman.example' and brand_name='Köfteman'
   and email_domain='koefteman.de' and domain_status='verified'
   and primary_email='kitchen@legacy-one.invalid' from public.tenant_email_settings where tenant_id='d1000000-0000-4000-8000-000000000001'),'legacy one';
 assert (select sender_email='bestellung@koefteman.example' and email_domain='koefteman.de' and domain_status='verified'
   from public.tenant_email_settings where tenant_id='d1000000-0000-4000-8000-000000000003'),'legacy bare';
 assert not exists(select 1 from public.tenant_email_settings where tenant_id='d1000000-0000-4000-8000-000000000002'),'new tenant backfilled';
 raise notice 'PASS D-08a existing tenants keep the previous sender as data; new tenants start empty';
end $$;

set role authenticated;
select set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-0000000000a2',false),
 set_config('request.jwt.claims','{"sub":"d1000000-0000-4000-8000-0000000000a2","role":"authenticated"}',false) \g /dev/null
do $$ begin
 begin perform public.get_tenant_notification_settings_v1('d1000000-0000-4000-8000-000000000001'); raise exception 'kitchen read settings'; exception when insufficient_privilege then null; end;
 begin perform public.set_tenant_notification_settings_v1('d1000000-0000-4000-8000-000000000001','{"senderName":"X"}','admin_ui'); raise exception 'kitchen wrote settings'; exception when insufficient_privilege then null; end;
 begin perform public.list_order_notifications_v1('d1000000-0000-4000-8000-000000000001'); raise exception 'kitchen listed'; exception when insufficient_privilege then null; end;
 raise notice 'PASS D-08b kitchen role cannot read or change e-mail settings or the log';
end $$;

select set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-0000000000a1',false),
 set_config('request.jwt.claims','{"sub":"d1000000-0000-4000-8000-0000000000a1","role":"authenticated"}',false) \g /dev/null
do $$ declare v jsonb; t uuid := 'd1000000-0000-4000-8000-000000000001'; f text; begin
 v := public.get_tenant_notification_settings_v1(t);
 assert v->>'senderEmail'='bestellung@koefteman.example' and v->>'timezone'='Europe/Berlin' and jsonb_array_length(v->'templates')=8,'get '||v::text;
 assert (select string_agg(e->>'key',',' order by e->>'key') from jsonb_array_elements(v->'templates') e where (e->>'mandatory')::boolean)
   ='order_paid,order_placed','mandatory templates (UX v2: only the order-received confirmations) '||v::text;
 v := public.set_tenant_notification_settings_v1(t,'{"senderName":"Legacy Grill","timezone":"Europe/Vienna","templates":[{"key":"order_paid","subject":"Danke, {{customer_name}}! #{{order_number}}","body":null,"enabled":true},{"key":"delivered","subject":"Geliefert #{{order_number}}","enabled":false}]}','ai_agent');
 assert v->>'senderName'='Legacy Grill' and v->>'senderEmail'='bestellung@koefteman.example' and v->>'brandName'='Köfteman','partial update '||v::text;
 assert v->>'timezone'='Europe/Vienna';
 assert (select not (e->>'enabled')::boolean from jsonb_array_elements(v->'templates') e where e->>'key'='delivered'),'disabled template';
 assert (select e->>'subject' from jsonb_array_elements(v->'templates') e where e->>'key'='order_paid')='Danke, {{customer_name}}! #{{order_number}}';
 assert (select count(*) from public.tenant_notification_audit_events where tenant_id=t and channel='ai_agent' and actor_role='admin'
   and actor_user_id='d1000000-0000-4000-8000-0000000000a1' and action='notification_settings.update'
   and details->'before'->>'senderName'='Köfteman' and details->'after'->>'senderName'='Legacy Grill')=1,'audit row';
 v := public.set_tenant_notification_settings_v1(t,'{"templates":[{"key":"delivered","enabled":true}]}','api');
 assert (select e->>'subject'='Geliefert #{{order_number}}' and (e->>'enabled')::boolean
   from jsonb_array_elements(v->'templates') e where e->>'key'='delivered'),'toggle kept custom subject';
 v := public.set_tenant_notification_settings_v1(t,'{"senderEmail":"Bestellung@KOEFTEMAN.example"}','api');
 assert v->>'senderEmail'='Bestellung@KOEFTEMAN.example','sender on the verified domain, any case';
 foreach f in array array['order_placed','order_paid'] loop
  begin perform public.set_tenant_notification_settings_v1(t,jsonb_build_object('templates',jsonb_build_array(jsonb_build_object('key',f,'enabled',false))),'api');
   raise exception 'mandatory % disabled',f; exception when invalid_parameter_value then null; end;
 end loop;
 begin perform public.set_tenant_notification_settings_v1(t,'{"senderEmail":"bestellung@other-tenant.invalid"}','admin_ui'); raise exception 'other domain sender'; exception when invalid_parameter_value then null; end;
 begin perform public.set_tenant_notification_settings_v1(t,'{"senderEmail":"x@sub.koefteman.de"}','admin_ui'); raise exception 'subdomain sender'; exception when invalid_parameter_value then null; end;
 begin perform public.set_tenant_notification_settings_v1(t,'{"senderEmail":"not an address"}','admin_ui'); raise exception 'bad email'; exception when invalid_parameter_value then null; end;
 begin perform public.set_tenant_notification_settings_v1(t,'{"timezone":"Mars/Base"}','admin_ui'); raise exception 'bad tz'; exception when invalid_parameter_value then null; end;
 begin perform public.set_tenant_notification_settings_v1(t,'{"domainStatus":"verified"}','admin_ui'); raise exception 'unknown key'; exception when invalid_parameter_value then null; end;
 begin perform public.set_tenant_notification_settings_v1(t,'{"templates":[{"key":"order_paid","body":"{{customer_email}}"}]}','admin_ui'); raise exception 'placeholder'; exception when invalid_parameter_value then null; end;
 begin perform public.set_tenant_notification_settings_v1(t,'{"templates":[{"key":"nope"}]}','admin_ui'); raise exception 'template key'; exception when invalid_parameter_value then null; end;
 begin perform public.set_tenant_notification_settings_v1(t,'{"senderName":"X"}','browser'); raise exception 'channel'; exception when invalid_parameter_value then null; end;
 begin perform public.set_tenant_notification_settings_v1('d1000000-0000-4000-8000-000000000002','{"senderName":"X"}','admin_ui'); raise exception 'cross tenant'; exception when insufficient_privilege then null; end;
 begin update public.tenant_email_settings set sender_email='evil@example.invalid' where tenant_id=t; raise exception 'direct update'; exception when insufficient_privilege then null; end;
 assert (select count(*) from public.tenant_notification_audit_events where tenant_id=t)=3,'only accepted calls are audited';
 raise notice 'PASS D-08c admin edits settings and templates through the audited RPC; invalid input and other tenants rejected';
end $$;

-- A tenant without a verified domain cannot send as another tenant's domain.
select set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-0000000000a4',false),
 set_config('request.jwt.claims','{"sub":"d1000000-0000-4000-8000-0000000000a4","role":"authenticated"}',false) \g /dev/null
do $$ begin
 begin perform public.set_tenant_notification_settings_v1('d1000000-0000-4000-8000-000000000002','{"senderEmail":"bestellung@koefteman.example","senderName":"Köfteman"}','api');
  raise exception 'foreign domain sender'; exception when invalid_parameter_value then null; end;
 assert public.set_tenant_notification_settings_v1('d1000000-0000-4000-8000-000000000002','{"senderEmail":""}','api')->>'senderEmail' is null,'clearing the sender';
 raise notice 'PASS D-08d sender address must be on the tenant''s own verified domain; mandatory confirmations cannot be disabled';
end $$;
reset role;
select set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claims','',false) \g /dev/null
-- A stored is_enabled=false on a mandatory template (e.g. written before D1 hardening) is ignored.
update public.tenant_notification_templates set is_enabled=false where tenant_id='d1000000-0000-4000-8000-000000000001' and template_key='order_paid';

-- D-09 payload: tenant override wins, defaults fill the rest, order_ready picks the order-type text.
set role service_role;
do $$ declare o uuid; n public.order_notification_outbox; v jsonb; d uuid; begin
 o := d1_test.online_order('stripe','cs_d1_d09');
 assert public.apply_checkout_event_v2('stripe','acct_d1_one','evt_d1_d09','cs_d1_d09',1500,'EUR','paid','webhook');
 n := d1_test.outbox(o,'order_paid');
 assert public.get_order_notification_payload_v1(n.id,gen_random_uuid()) is null,'payload without token';
 v := public.get_order_notification_payload_v1(n.id,n.dispatch_token);
 assert v->'template'->>'key'='order_paid' and v->'template'->>'subject'='Danke, {{customer_name}}! #{{order_number}}','override '||v::text;
 assert v->'template'->>'body' like 'Hallo {{vorname}},%','default body';
 assert (v->'template'->>'enabled')::boolean,'mandatory template disabled in payload';
 assert v->'email'->>'senderName'='Legacy Grill' and v->'tenant'->>'timezone'='Europe/Vienna' and v->'order'->>'customerEmail'='online@example.invalid';
 assert jsonb_array_length(v->'order'->'items')=1;
 d := d1_test.cash_order('d1000000-0000-4000-8000-000000000002','delivery');
 update public.orders set status='ready' where id=d;
 n := d1_test.outbox(d,'order_ready');
 v := public.get_order_notification_payload_v1(n.id,n.dispatch_token);
 assert v->'template'->>'key'='order_ready_delivery' and v->'template'->>'subject'='Deine Bestellung ist fertig','delivery ready '||v::text;
 assert v->'email'->>'senderEmail' is null and v->'tenant'->>'name'='D1 New Two','new tenant has no sender';
 raise notice 'PASS D-09 payload resolves tenant overrides, defaults and order-type templates';
end $$;
reset role;

-- D-10 log and manual resend: staff may resend undelivered rows of their own tenant, audited.
do $$ declare f uuid; s uuid; other uuid; begin
 select id into f from public.order_notification_outbox where tenant_id='d1000000-0000-4000-8000-000000000001' and last_error='sender_not_configured';
 select id into s from public.order_notification_outbox where tenant_id='d1000000-0000-4000-8000-000000000001' and processed_at is not null limit 1;
 select id into other from public.order_notification_outbox where tenant_id='d1000000-0000-4000-8000-000000000002' limit 1;
 perform set_config('d1.failed',f::text,false);perform set_config('d1.sent',s::text,false);perform set_config('d1.other',other::text,false);
end $$;
set role authenticated;
select set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-0000000000a3',false),
 set_config('request.jwt.claims','{"sub":"d1000000-0000-4000-8000-0000000000a3","role":"authenticated"}',false) \g /dev/null
do $$ declare t uuid := 'd1000000-0000-4000-8000-000000000001'; v jsonb; f uuid := current_setting('d1.failed')::uuid; begin
 v := public.list_order_notifications_v1(t,'failed');
 assert exists(select 1 from jsonb_array_elements(v) e where (e->>'id')::uuid=f and e->>'state'='failed' and e->>'lastError'='sender_not_configured'),'failed row listed';
 assert v::text !~* '(@example\.invalid|customer)','log leaks '||left(v::text,200);
 assert jsonb_array_length(public.list_order_notifications_v1(t,'all',500))<=200;
 begin perform public.list_order_notifications_v1(t,'everything'); raise exception 'filter'; exception when invalid_parameter_value then null; end;
 assert public.retry_order_notification_v1(t,f,'admin_ui'),'retry failed row';
 assert not public.retry_order_notification_v1(t,current_setting('d1.sent')::uuid,'admin_ui'),'retry sent row';
 assert not public.retry_order_notification_v1(t,current_setting('d1.other')::uuid,'admin_ui'),'retry other tenant row';
 begin perform public.retry_order_notification_v1('d1000000-0000-4000-8000-000000000002',current_setting('d1.other')::uuid,'admin_ui'); raise exception 'cross tenant retry'; exception when insufficient_privilege then null; end;
 v := public.get_order_notification_sweeper_status_v1(t);
 assert (v->>'active')::boolean and (v->>'lastRunAt')::timestamptz>now()-interval '10 minutes','sweeper status '||v::text;
 begin perform public.get_order_notification_sweeper_status_v1('d1000000-0000-4000-8000-000000000002'); raise exception 'cross tenant status'; exception when insufficient_privilege then null; end;
 raise notice 'PASS D-10 staff lists and resends only undelivered rows of their own tenant';
end $$;
reset role;
select set_config('request.jwt.claim.sub','',false),set_config('request.jwt.claims','',false) \g /dev/null
do $$ declare f uuid := current_setting('d1.failed')::uuid; begin
 assert (select failed_at is null and attempts=0 and dispatch_count=0 and next_attempt_at<=now() from public.order_notification_outbox where id=f),'reset';
 assert (select count(*) from public.tenant_notification_audit_events where action='order_notification.retry' and target=f::text
   and actor_role='staff' and channel='admin_ui' and details->>'lastError'='sender_not_configured')=1,'retry audit';
 perform d1_test.park_outbox();
 perform d1_test.age(f);
 update public.order_notification_outbox set next_attempt_at=now() where id=f;
 assert (select array_agg((e->>'id')::uuid) from jsonb_array_elements(public.claim_due_order_notifications_v1(10)) e)=array[f],'sweeper picks resent row';
 raise notice 'PASS D-10b resend is audited and picked up by the next sweeper run';
end $$;

-- D-11 sweeper heartbeat: inactive once the sweeper stops running; kitchen cannot read it.
update public.order_notification_sweeper_status set last_run_at=now()-interval '1 hour';
select set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-0000000000a3',false) \g /dev/null
do $$ declare v jsonb; begin
 v := public.get_order_notification_sweeper_status_v1('d1000000-0000-4000-8000-000000000001');
 assert not (v->>'active')::boolean and v->>'lastRunAt' is not null,'stale heartbeat '||v::text;
 perform set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-0000000000a2',false);
 begin perform public.get_order_notification_sweeper_status_v1('d1000000-0000-4000-8000-000000000001'); raise exception 'kitchen status'; exception when insufficient_privilege then null; end;
end $$;
set role service_role;
select public.claim_due_order_notifications_v1(1) \g /dev/null
reset role;
select set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-0000000000a3',false) \g /dev/null
do $$ begin
 assert (public.get_order_notification_sweeper_status_v1('d1000000-0000-4000-8000-000000000001')->>'active')::boolean,'heartbeat refreshed';
 raise notice 'PASS D-11 sweeper heartbeat shows whether automatic sending runs';
end $$;
select set_config('request.jwt.claim.sub','',false) \g /dev/null
