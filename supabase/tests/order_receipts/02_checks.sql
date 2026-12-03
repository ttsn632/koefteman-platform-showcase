-- Order receipt sequential SQL checks. Each block raises on failure and prints PASS on success.
-- Ids: tenants ce..8000..01 (one, HelloCash connected), ..02 (two); users ce..8001..01 owner, ..02 admin, ..03 staff,
-- ..04 driver, ..05 kitchen (all tenant one), ..06 owner two; products ce..8003..01 Köfte Menü (menu, article 301),
-- ..02 Köfte Classic (not linked), ..03 Cola (article 202).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- R-01 grants: runner and operator RPCs service-role only, member RPCs authenticated only, internal helpers nobody,
-- the table read-only for members through RLS, the platform gate for nobody but its RPCs.
do $$ declare f text; begin
 foreach f in array array['public.order_receipt_job_context_v1(uuid,text,uuid)','public.record_order_receipt_v1(uuid,text[],text,jsonb)',
  'public.get_platform_receipt_gate_v1()','public.set_platform_receipt_gate_v1(text,text,text)','public.claim_integration_jobs_v1(text,integer,integer,uuid,text[])'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 foreach f in array array['public.set_order_receipts_enabled_v1(uuid,text,boolean,text)','public.order_receipt_v1(uuid,uuid)',
  'public.resolve_order_receipt_v1(uuid,uuid,text,text)','public.retry_failed_order_receipts_v1(uuid,text,text)'] loop
  assert not has_function_privilege('anon',f,'execute') and has_function_privilege('authenticated',f,'execute'),'member RPC grants '||f;
 end loop;
 foreach f in array array['public.queue_order_receipts()','public.order_receipt_json(public.order_receipts)','public.receipt_provider_supported(text)','public.receipt_company(uuid,text)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'internal function callable '||f;
 end loop;
 assert not has_table_privilege('anon','public.order_receipts','select,insert,update,delete,truncate'),'anon on order_receipts';
 assert has_table_privilege('authenticated','public.order_receipts','select') and not has_table_privilege('authenticated','public.order_receipts','insert,update,delete,truncate'),'authenticated on order_receipts';
 assert not has_table_privilege('service_role','public.order_receipts','select,insert,update,delete,truncate'),'service_role table grant';
 foreach f in array array['anon','authenticated','service_role'] loop
  assert not has_table_privilege(f,'public.platform_receipt_settings','select,insert,update,delete,truncate'),f||' on platform_receipt_settings';
 end loop;
 raise notice 'PASS R-01 grants: runner and gate RPCs service role only, member RPCs authenticated only, order_receipts read-only through RLS';
end $$;

-- R-02 receipts are off by default: a paid order gets no receipt and no job.
do $$ declare o uuid := rc.order('stripe'); begin
 update public.orders set payment_status='paid' where id=o;
 assert rc.receipts(o)='' and rc.jobs(o)='', rc.receipts(o)||' '||rc.jobs(o);
 raise notice 'PASS R-02 off by default: no receipt, no job';
end $$;

-- R-03 only owners and admins switch receipts on, only for a connected provider; audited and in the history.
do $$ declare q text := 'select public.set_order_receipts_enabled_v1(''ce000000-0000-4000-8000-000000000001'',''hellocash'',true,''admin_ui'')::text'; begin
 assert rc.member('ce000000-0000-4000-8001-000000000003',q)='ERR:42501','staff';
 assert rc.member('ce000000-0000-4000-8001-000000000006',q)='ERR:42501','owner of another tenant';
 assert rc.run('anon',null,q) like 'ERR:%','anon';
 assert rc.member('ce000000-0000-4000-8001-000000000006',
  'select public.set_order_receipts_enabled_v1(''ce000000-0000-4000-8000-000000000002'',''hellocash'',true,''admin_ui'')::text')='ERR:P0002','not connected';
 assert rc.member('ce000000-0000-4000-8001-000000000001',
  'select public.set_order_receipts_enabled_v1(''ce000000-0000-4000-8000-000000000001'',''stripe'',true,''admin_ui'')::text')='ERR:22023','provider without receipts';
 assert (rc.member('ce000000-0000-4000-8001-000000000001',q)::jsonb->>'receiptsEnabled')::boolean,'owner';
 assert (select (configuration->>'receipts_enabled')::boolean from public.tenant_integrations where tenant_id='ce000000-0000-4000-8000-000000000001' and provider='hellocash'),'stored';
 assert (select count(*) from public.tenant_admin_audit_events where action='integration.receipts_changed' and actor_user_id='ce000000-0000-4000-8001-000000000001')=1,'audit';
 -- Switching on again changes nothing and writes nothing.
 perform rc.member('ce000000-0000-4000-8001-000000000002',q);
 assert (select count(*) from public.tenant_admin_audit_events where action='integration.receipts_changed')=1,'second audit row';
 raise notice 'PASS R-03 switch: owners/admins only, connected provider only, audited once';
end $$;

-- R-03b the platform gate (operator, off by default): no receipt is created that it does not let through ('test' lets
-- test receipts through only), none later for orders from before when it opens, receipts that exist are still
-- cancelled while it is closed; members cannot change it; audited when it changes.
do $$ declare o uuid := rc.order('stripe'); b uuid := rc.order('stripe'); l uuid := rc.order('stripe'); c uuid := rc.order('cash'); n uuid; begin
 assert rc.svc('select public.get_platform_receipt_gate_v1()')='off','off by default';
 update public.orders set payment_status='paid' where id=o;
 assert rc.receipts(o)='' and rc.jobs(o)='','gate off: nothing';
 perform rc.gate('test');
 update public.orders set status='confirmed' where id=o;
 update public.orders set status='ready' where id=o;
 assert rc.receipts(o)='' and rc.jobs(o)='','opening the gate books nothing from before';
 update public.orders set payment_status='paid' where id=b;
 assert rc.receipts(b)='sale:pending',rc.receipts(b);
 update public.order_receipts set status='issued',external_id='8001' where order_id=b;
 perform rc.receipts_on(false);
 update public.orders set payment_status='paid' where id=l;
 update public.orders set status='confirmed' where id=c;
 assert rc.receipts(l)='' and rc.receipts(c)='','gate test: no live receipt, no parking';
 perform rc.gate('live');
 update public.orders set status='confirmed' where id=l;
 assert rc.receipts(l)='','live: nothing for an order paid before';
 n := rc.order('stripe');
 update public.orders set payment_status='paid' where id=n;
 assert rc.receipts(n)='sale:pending' and (select not test_mode from public.order_receipts where order_id=n),'live receipt from now on';
 perform rc.gate('off');
 update public.orders set status='cancelled' where id=b;
 assert rc.receipts(b)='sale:issued,cancellation:pending' and rc.jobs(b) like '%receipt.cancel:pending%',rc.receipts(b)||' '||rc.jobs(b);
 assert rc.svc('select public.set_platform_receipt_gate_v1(''on'')')='ERR:22023','invalid gate';
 assert rc.member('ce000000-0000-4000-8001-000000000001','select public.set_platform_receipt_gate_v1(''live'')')='ERR:42501','owner may not';
 assert (select count(*) from public.platform_audit_events where action='platform_receipt_gate.updated')=3,'audited';
 perform rc.gate('off');
 assert (select count(*) from public.platform_audit_events where action='platform_receipt_gate.updated')=3,'unchanged: no audit';
 perform rc.receipts_on(true);
 perform rc.gate('test');
 raise notice 'PASS R-03b platform gate: off by default, nothing created while closed or booked later, existing receipts still cancelled, operator only';
end $$;

-- R-04 online payment: one sale receipt (test mode frozen, payment method), one job that is never retried blindly;
-- more order changes add no second receipt and no second open job.
do $$ declare o uuid := rc.order('stripe'); begin
 assert rc.receipts(o)='','not before payment';
 update public.orders set payment_status='paid' where id=o;
 assert rc.receipts(o)='sale:pending',rc.receipts(o);
 assert rc.jobs(o)='receipt.sale:pending',rc.jobs(o);
 assert (select not retry_safe and subject_type='order' and provider='hellocash' from public.integration_jobs where subject_id=o),'job flags';
 assert (select test_mode and payment_method='stripe' from public.order_receipts where order_id=o),'frozen fields';
 update public.orders set status='confirmed' where id=o;
 update public.orders set status='in_preparation' where id=o;
 assert rc.receipts(o)='sale:pending' and rc.jobs(o)='receipt.sale:pending',rc.receipts(o)||' '||rc.jobs(o);
 raise notice 'PASS R-04 online paid: one sale receipt, one non-repeatable job, nothing doubled by later changes';
end $$;

-- R-05 cash: in test mode nothing at acceptance (parking has no test mode), the receipt when the cash is confirmed;
-- in live mode the receipt (to park) at acceptance and the job again when the cash is confirmed.
do $$ declare t uuid := rc.order('cash'); l uuid; begin
 update public.orders set status='confirmed' where id=t;
 assert rc.receipts(t)='','test mode: nothing at acceptance';
 update public.orders set payment_status='paid' where id=t;
 assert rc.receipts(t)='sale:pending' and rc.jobs(t)='receipt.sale:pending',rc.receipts(t)||' '||rc.jobs(t);
 perform rc.receipts_on(false);
 perform rc.gate('live');
 l := rc.order('cash');
 update public.orders set status='confirmed' where id=l;
 assert rc.receipts(l)='sale:pending' and rc.jobs(l)='receipt.sale:pending',rc.receipts(l)||' '||rc.jobs(l);
 assert (select not test_mode from public.order_receipts where order_id=l),'live receipt';
 -- The runner parked it.
 update public.order_receipts set status='parked',parked_id='501' where order_id=l;
 update public.integration_jobs set status='succeeded',completed_at=now() where subject_id=l;
 update public.orders set payment_status='paid' where id=l;
 assert rc.jobs(l)='receipt.sale:pending,receipt.sale:succeeded',rc.jobs(l);
 perform rc.receipts_on(true);
 perform rc.gate('test');
 raise notice 'PASS R-05 cash: test mode books at the cash confirmation, live mode parks at acceptance and checks out when paid';
end $$;

-- R-06 cancellation: a cancellation receipt and job once; a refund later adds nothing; a cancelled order whose sale
-- was never due gets nothing; a cancelled order is not receipted when paid afterwards.
do $$ declare o uuid := rc.order('paypal'); n uuid := rc.order('stripe'); begin
 update public.orders set payment_status='paid' where id=o;
 update public.orders set status='cancelled' where id=o;
 assert rc.receipts(o)='sale:pending,cancellation:pending',rc.receipts(o);
 assert rc.jobs(o)='receipt.cancel:pending,receipt.sale:pending',rc.jobs(o);
 assert (select payment_method='paypal' and test_mode from public.order_receipts where order_id=o and kind='cancellation'),'cancellation copies the sale';
 update public.orders set payment_status='refunded' where id=o;
 assert rc.receipts(o)='sale:pending,cancellation:pending' and rc.jobs(o)='receipt.cancel:pending,receipt.sale:pending','refund after cancel';
 update public.orders set status='cancelled' where id=n;
 update public.orders set payment_status='paid' where id=n;
 assert rc.receipts(n)='' and rc.jobs(n)='','cancelled before payment: nothing';
 raise notice 'PASS R-06 cancellation: once per order, nothing for an order cancelled before the sale was due';
end $$;

-- R-06b switching receipts off stops new receipts, never the cancellation of a booked one.
do $$ declare o uuid := rc.order('stripe'); n uuid := rc.order('stripe'); begin
 update public.orders set payment_status='paid' where id=o;
 update public.order_receipts set status='issued',external_id='9001' where order_id=o;
 update public.tenant_integrations set configuration = configuration || '{"receipts_enabled":false}' where tenant_id='ce000000-0000-4000-8000-000000000001' and provider='hellocash';
 update public.orders set payment_status='paid' where id=n;
 assert rc.receipts(n)='','off: no new receipt';
 update public.orders set status='cancelled' where id=o;
 assert rc.receipts(o)='sale:issued,cancellation:pending' and rc.jobs(o) like '%receipt.cancel:pending%',rc.receipts(o)||' '||rc.jobs(o);
 perform rc.receipts_on(true);
 raise notice 'PASS R-06b switched off: no new receipts, booked ones are still cancelled';
end $$;

-- R-07 the order update never fails because of receipts: an error is written to the sync history instead.
do $$ declare o uuid := rc.order('stripe'); begin
 update public.tenant_integrations set configuration = configuration || '{"test_mode":"vielleicht"}' where tenant_id='ce000000-0000-4000-8000-000000000001' and provider='hellocash';
 update public.orders set payment_status='paid' where id=o;
 assert (select payment_status='paid' from public.orders where id=o),'order updated';
 assert rc.receipts(o)='','no receipt';
 assert exists(select 1 from public.integration_sync_events where subject_id=o and kind='receipt.queue' and outcome='failed' and error_code='queue_failed'),'history';
 perform rc.receipts_on(true);
 raise notice 'PASS R-07 a failing receipt trigger never blocks the order; the failure is in the history';
end $$;

-- R-08 job context: order, lines with menu and reward flags, the article ids of linked products (also of options),
-- the VAT breakdown and both receipts; service role only.
do $$ declare o uuid; c jsonb; v text; begin
 insert into public.orders(tenant_id,customer_name,payment_method,order_type,subtotal_cents,delivery_fee_cents,total_cents,payment_status)
 values ('ce000000-0000-4000-8000-000000000001','Gast','stripe','pickup',1250,0,1250,'pending') returning id into o;
 insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,tax_rate) values
  ('ce000000-0000-4000-8000-000000000001',o,'ce000000-0000-4000-8003-000000000001','Köfte Menü',1250,1,
   '[{"id":"s1","name":"Köfte Classic","product_id":"ce000000-0000-4000-8003-000000000002","price_delta_cents":0,"included_cents":916,"tax_rate":7},
     {"id":"k1","name":"Käse","parent_id":"s1","price_delta_cents":100,"tax_rate":7},
     {"id":"s3","name":"Cola","product_id":"ce000000-0000-4000-8003-000000000003","price_delta_cents":0,"included_cents":234,"tax_rate":19}]',1250,7);
 update public.orders set payment_status='paid' where id=o;
 v := rc.svc(format('select public.order_receipt_job_context_v1(%L,''hellocash'',%L)::text','ce000000-0000-4000-8000-000000000001',o));
 c := v::jsonb;
 assert c#>>'{order,paymentStatus}'='paid' and (c#>>'{order,totalCents}')::int=1250 and c#>>'{order,orderNumber}' ~ '^[0-9]+$',v;
 assert (c#>>'{items,0,isMenu}')::boolean and not (c#>>'{items,0,isReward}')::boolean and jsonb_array_length(c#>'{items,0,options}')=3,v;
 assert c->'articles'='{"ce000000-0000-4000-8003-000000000001":"301","ce000000-0000-4000-8003-000000000003":"202"}'::jsonb,c->>'articles';
 assert (c#>>'{vat,grossCents}')::int=1250 and jsonb_array_length(c#>'{vat,rates}')=2,c->>'vat';
 assert c#>>'{sale,status}'='pending' and c#>>'{sale,request}' is null and c->'cancellation'='null'::jsonb and (c->>'testMode')::boolean,v;
 assert rc.member('ce000000-0000-4000-8001-000000000001',format('select public.order_receipt_job_context_v1(%L,''hellocash'',%L)::text','ce000000-0000-4000-8000-000000000001',o))='ERR:42501','owner may not';
 raise notice 'PASS R-08 job context: lines with menu/reward flags, article ids of products and options, VAT, receipts; service role only';
end $$;

-- R-08b job context of a discounted order: each line carries its share of the discounts (order_items.discount_cents),
-- and the VAT breakdown has them taken off per rate (customer credit: lines 7,73 / 1,14 EUR, delivery 1,13 EUR).
do $$ declare o uuid; c jsonb; begin
 insert into public.orders(tenant_id,customer_name,payment_method,order_type,subtotal_cents,delivery_fee_cents,discount_cents,total_cents,delivery_address)
 values ('ce000000-0000-4000-8000-000000000001','Gast','stripe','delivery',1950,250,1000,1200,
   '{"address_line1":"Teststraße 1","postal_code":"10115","city":"Berlin"}') returning id into o;
 insert into public.order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,tax_rate,discount_cents) values
  ('ce000000-0000-4000-8000-000000000001',o,'ce000000-0000-4000-8003-000000000002','Köfte Classic',850,2,
   '[{"id":"o1","name":"Cheddar","price_delta_cents":100,"tax_rate":19}]',1700,7,773),
  ('ce000000-0000-4000-8000-000000000001',o,'ce000000-0000-4000-8003-000000000003','Cola',250,1,'[]',250,19,114);
 c := rc.svc(format('select public.order_receipt_job_context_v1(%L,''hellocash'',%L)::text','ce000000-0000-4000-8000-000000000001',o))::jsonb;
 assert (c#>>'{order,discountCents}')::int=1000 and (c#>>'{order,totalCents}')::int=1200,c->>'order';
 assert (select array_agg((i->>'discountCents')::int order by i->>'name' desc) from jsonb_array_elements(c->'items') i)='{773,114}',c->>'items';
 assert c#>'{vat,rates}'='[{"rate":7,"grossCents":923,"netCents":863,"vatCents":60},{"rate":19,"grossCents":277,"netCents":233,"vatCents":44}]'::jsonb,c->>'vat';
 raise notice 'PASS R-08b job context of a discounted order: the lines'' shares of the discounts and the VAT with them taken off';
end $$;

-- R-09 the runner records a step only from the expected status; fields are checked; issuing writes the history.
do $$ declare o uuid := rc.order('stripe'); r uuid; v text; begin
 update public.orders set payment_status='paid' where id=o;
 select id into r from public.order_receipts where order_id=o;
 assert rc.svc(format('select public.record_order_receipt_v1(%L,''{parked}'',''sending'',''{}'')::text',r))='false','wrong from';
 assert rc.svc(format('select public.record_order_receipt_v1(%L,''{pending}'',''sending'',''{"request":"invoice","attemptedAt":"now","lines":[{"name":"x"}]}'')::text',r))='true','to sending';
 assert (select status='sending' and request='invoice' and attempted_at is not null and jsonb_array_length(lines)=1 from public.order_receipts where id=r),'sending stored';
 assert rc.svc(format('select public.record_order_receipt_v1(%L,''{sending}'',''issued'',''{"token":"x"}'')::text',r))='ERR:22023','unknown key';
 assert rc.svc(format('select public.record_order_receipt_v1(%L,''{sending}'',''issued'',''{"receiptUrl":"http://evil.example"}'')::text',r))='ERR:23514','http link';
 assert rc.svc(format('select public.record_order_receipt_v1(%L,''{sending}'',''issued'',''{"receiptQr":"data:text/html;base64,AAA="}'')::text',r))='ERR:23514','html QR';
 v := rc.svc(format('select public.record_order_receipt_v1(%L,''{sending}'',''issued'',%L)::text',r,
  '{"externalId":"9001","externalNumber":"RE-17","receiptUrl":"https://myhellocash.com/r/abc","receiptQr":"data:image/svg+xml;base64,PHN2Zz4=","grossCents":1000,"signature":{"qrCodeData":"x","text":"x","lines":[]},"errorCode":"Some Text!"}'));
 assert v='true',v;
 assert (select status='issued' and issued_at is not null and external_number='RE-17' and error_code='unknown' from public.order_receipts where id=r),'issued stored, code reduced';
 assert exists(select 1 from public.integration_sync_events where subject_id=o and kind='receipt.sale' and outcome='succeeded' and message like 'Beleg gebucht (Nr. RE-17), Testbeleg.'),'history';
 raise notice 'PASS R-09 record: compare-and-set, keys and link/QR checked, codes reduced, issued in the history';
end $$;

-- R-10 one order's receipt: owners, admins and staff; drivers for deliveries only; kitchen for pickup/Theke only;
-- strangers never.
do $$ declare p uuid := rc.order('stripe'); d uuid := rc.order('cash','delivery'); q text; qd text; v text; begin
 update public.orders set payment_status='paid' where id in (p,d);
 q := format('select public.order_receipt_v1(%L,%L)::text','ce000000-0000-4000-8000-000000000001',p);
 qd := format('select public.order_receipt_v1(%L,%L)::text','ce000000-0000-4000-8000-000000000001',d);
 v := rc.member('ce000000-0000-4000-8001-000000000003',q);
 assert (v::jsonb->>'enabled')::boolean and v::jsonb#>>'{receipts,0,kind}'='sale',v;
 assert rc.member('ce000000-0000-4000-8001-000000000004',q)='ERR:42501','driver on pickup';
 assert rc.member('ce000000-0000-4000-8001-000000000004',qd) not like 'ERR:%','driver on delivery';
 v := rc.member('ce000000-0000-4000-8001-000000000005',q);
 assert v not like 'ERR:%' and (v::jsonb->>'enabled')::boolean and v::jsonb#>>'{receipts,0,kind}'='sale','kitchen on pickup';
 assert rc.member('ce000000-0000-4000-8001-000000000005',qd)='ERR:42501','kitchen on delivery';
 assert rc.member('ce000000-0000-4000-8001-000000000006',q)='ERR:42501','stranger';
 assert rc.member('ce000000-0000-4000-8001-000000000003',format('select count(*)::text from public.order_receipts where order_id=%L',p))='0','staff do not read the table';
 assert rc.member('ce000000-0000-4000-8001-000000000002',format('select count(*)::text from public.order_receipts where order_id=%L',p))='1','admins read the table';
 raise notice 'PASS R-10 order receipt: staff, kitchen (pickup) and drivers (deliveries) via the RPC, the table for owners/admins only';
end $$;

-- R-11 decisions: reconcile and book again only unclear or failed receipts, never while running, never a sale of a
-- cancelled order; dismiss closes the open job; acknowledge clears a warning; staff may not; every decision audited.
do $$ declare o uuid := rc.order('stripe'); x uuid := rc.order('stripe'); r uuid; rx uuid; q text; begin
 update public.orders set payment_status='paid' where id in (o,x);
 select id into r from public.order_receipts where order_id=o;
 select id into rx from public.order_receipts where order_id=x;
 q := 'select public.resolve_order_receipt_v1(''ce000000-0000-4000-8000-000000000001'',%L,%L,''admin_ui'')::text';
 assert rc.member('ce000000-0000-4000-8001-000000000001',format(q,r,'reissue'))='ERR:22023','pending cannot be booked again';
 update public.order_receipts set status='unknown',request='invoice',attempted_at=now(),parked_id='77' where id=r;
 update public.integration_jobs set status='failed',completed_at=now(),last_error_code='receipt_unclear' where subject_id=o;
 assert rc.member('ce000000-0000-4000-8001-000000000003',format(q,r,'reissue'))='ERR:42501','staff';
 update public.integration_jobs set status='running',lease_token=gen_random_uuid(),leased_until=now()+interval '1 minute' where subject_id=o;
 assert rc.member('ce000000-0000-4000-8001-000000000001',format(q,r,'reissue'))='ERR:55000','while running';
 update public.integration_jobs set status='failed',lease_token=null,leased_until=null where subject_id=o;
 assert rc.member('ce000000-0000-4000-8001-000000000001',format(q,r,'reconcile'))::jsonb->>'status'='unknown','reconcile';
 assert rc.jobs(o)='receipt.sale:failed,receipt.sale:pending',rc.jobs(o);
 update public.integration_jobs set status='failed',completed_at=now() where subject_id=o and status='pending';
 assert rc.member('ce000000-0000-4000-8001-000000000001',format(q,r,'reissue'))::jsonb->>'status'='pending','reissue';
 assert (select status='pending' and parked_id is null and error_code is null from public.order_receipts where id=r),'reissue resets';
 assert rc.member('ce000000-0000-4000-8001-000000000002',format(q,r,'dismiss'))::jsonb->>'status'='skipped','dismiss';
 assert not exists(select 1 from public.integration_jobs where subject_id=o and status in ('pending','held')),'open job closed';
 assert rc.member('ce000000-0000-4000-8001-000000000001',format(q,r,'acknowledge'))='ERR:22023','acknowledge needs an issued warning';
 update public.order_receipts set status='issued',error_code='amount_mismatch',error_message='x' where id=rx;
 assert rc.member('ce000000-0000-4000-8001-000000000001',format(q,rx,'acknowledge'))::jsonb->>'status'='issued','acknowledge';
 assert (select error_code is null from public.order_receipts where id=rx),'warning cleared';
 update public.order_receipts set status='failed' where id=rx;
 update public.orders set status='cancelled' where id=x;
 assert rc.member('ce000000-0000-4000-8001-000000000001',format(q,rx,'reissue'))='ERR:22023','cancelled order';
 assert (select count(*) from public.tenant_admin_audit_events where action='integration.receipt_resolved')=4,'audited';
 raise notice 'PASS R-11 decisions: only in the right state, not while running, not for cancelled sales, owners/admins only, audited';
end $$;

-- R-12 book all failed receipts again: a failed sale of a cancelled order is closed instead.
do $$ declare a uuid := rc.order('stripe'); b uuid := rc.order('stripe'); v jsonb; begin
 update public.order_receipts set status='skipped' where status='failed';
 update public.orders set payment_status='paid' where id in (a,b);
 update public.order_receipts set status='failed',error_code='tse_required' where order_id in (a,b);
 update public.integration_jobs set status='failed',completed_at=now() where subject_id in (a,b);
 update public.orders set status='cancelled' where id=b;
 v := rc.member('ce000000-0000-4000-8001-000000000001','select public.retry_failed_order_receipts_v1(''ce000000-0000-4000-8000-000000000001'',''hellocash'',''admin_ui'')::text')::jsonb;
 assert v->>'retried'='1' and v->>'closed'='1',v::text;
 assert rc.receipts(a)='sale:pending' and rc.jobs(a)='receipt.sale:failed,receipt.sale:pending',rc.receipts(a)||' '||rc.jobs(a);
 assert (select status from public.order_receipts where order_id=b and kind='sale')='skipped','closed';
 assert rc.member('ce000000-0000-4000-8001-000000000003','select public.retry_failed_order_receipts_v1(''ce000000-0000-4000-8000-000000000001'',''hellocash'',''admin_ui'')::text')='ERR:42501','staff';
 raise notice 'PASS R-12 retry failed: booked again, cancelled sales closed, owners/admins only';
end $$;

-- R-13 attention: failed and unclear receipts count on their own; receipt jobs are not "failed transfers".
do $$ declare v jsonb; s jsonb; begin
 delete from public.order_receipts; delete from public.integration_jobs;
 perform rc.order('stripe');
 update public.orders set payment_status='paid' where payment_status='pending' and payment_method='stripe';
 update public.order_receipts set status='failed' where id=(select id from public.order_receipts order by created_at limit 1);
 update public.integration_jobs set status='failed',completed_at=now();
 v := rc.member('ce000000-0000-4000-8001-000000000001','select public.hellocash_attention_v1(''ce000000-0000-4000-8000-000000000001'')::text')::jsonb;
 assert (v->>'failedReceipts')::int=1 and (v->>'failedJobs')::int=0,v::text;
 update public.order_receipts set status='sending';
 v := rc.member('ce000000-0000-4000-8001-000000000001','select public.hellocash_attention_v1(''ce000000-0000-4000-8000-000000000001'')::text')::jsonb;
 assert (v->>'unclearReceipts')::int>=1 and (v->>'failedReceipts')::int=0,'sending without a job is unclear: '||v::text;
 s := rc.member('ce000000-0000-4000-8001-000000000001','select public.hellocash_sync_status_v1(''ce000000-0000-4000-8000-000000000001'')::text')::jsonb;
 assert (s->>'failedJobs')::int=0 and (s->>'openJobs')::int=0,s::text;
 raise notice 'PASS R-13 attention: receipts counted on their own, not as failed transfers';
end $$;

-- R-14 the guest's confirmation page: the issued sale with link and QR, pending while due, nothing once cancelled.
do $$ declare o uuid := rc.order('stripe'); token text := repeat('b',64); v jsonb; q text; begin
 insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at) values (o,'ce000000-0000-4000-8000-000000000001',extensions.digest(token,'sha256'),now()+interval '1 hour');
 q := format('select public.get_public_order_confirmation_v1(%L,%L,%L)::text',o,'ce000000-0000-4000-8000-000000000001',token);
 assert rc.run('anon',null,q)::jsonb->'receipt'='null'::jsonb,'nothing before payment';
 update public.orders set payment_status='paid' where id=o;
 assert rc.run('anon',null,q)::jsonb->'receipt'='{"status":"pending"}'::jsonb,'pending';
 update public.order_receipts set status='issued',external_number='RE-17',receipt_url='https://myhellocash.com/r/abc',receipt_qr='data:image/svg+xml;base64,PHN2Zz4=' where order_id=o;
 v := rc.run('anon',null,q)::jsonb;
 assert v->'receipt'='{"status":"issued","number":"RE-17","url":"https://myhellocash.com/r/abc","qr":"data:image/svg+xml;base64,PHN2Zz4=","testMode":true}'::jsonb,v::text;
 update public.orders set status='cancelled' where id=o;
 assert rc.run('anon',null,q)::jsonb->'receipt'='null'::jsonb,'cancelled';
 raise notice 'PASS R-14 confirmation: issued receipt with link and QR, pending while due, nothing once cancelled';
end $$;

-- R-15 claim by kind: the instant receipt run leases receipt jobs only; article transfers wait for the full run.
do $$ declare o uuid := rc.order('stripe'); p uuid := 'ce000000-0000-4000-8003-000000000002'; j jsonb; begin
 delete from public.integration_jobs;
 perform public.enqueue_integration_job('ce000000-0000-4000-8000-000000000001','hellocash','article.push','product',p,'{}'::jsonb,true);
 update public.orders set payment_status='paid' where id=o;
 j := rc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120,''ce000000-0000-4000-8000-000000000001'',''{receipt.sale,receipt.cancel}'')::text')::jsonb;
 assert jsonb_array_length(j)=1 and j->0->>'kind'='receipt.sale',j::text;
 assert (select status from public.integration_jobs where subject_id=p)='pending','article job not claimed';
 j := rc.svc('select public.claim_integration_jobs_v1(''hellocash'',10,120)::text')::jsonb;
 assert jsonb_array_length(j)=1 and j->0->>'kind'='article.push',j::text;
 raise notice 'PASS R-15 claim by kind: receipt jobs only when asked, everything otherwise';
end $$;

-- R-16 saving a new token keeps the configuration: the receipt switch and the last reconcile survive (the reconcile of
-- another company does not), so new orders still get receipts.
do $$ declare q text := 'select public.save_hellocash_connection_v1(''ce000000-0000-4000-8001-000000000001'',''ce000000-0000-4000-8000-000000000001'',%L,%L,''Köfteman GmbH'',null,''{}'',''admin_ui'')::text';
  c jsonb; o uuid; begin
 update public.tenant_integrations set configuration = configuration || '{"reconcile":{"at":"2026-10-23T10:00:00Z"}}'
 where tenant_id='ce000000-0000-4000-8000-000000000001' and provider='hellocash';
 assert rc.svc(format(q,repeat('t',32),'4711')) not like 'ERR:%','saved';
 select configuration into c from public.tenant_integrations where tenant_id='ce000000-0000-4000-8000-000000000001' and provider='hellocash';
 assert c->>'receipts_enabled'='true' and c->'reconcile'->>'at'='2026-10-23T10:00:00Z' and c->>'test_mode'='true' and c->>'verified_at' is not null,c::text;
 o := rc.order('stripe');
 update public.orders set payment_status='paid' where id=o;
 assert rc.receipts(o)='sale:pending','receipts still on after a new token';
 assert rc.svc(format(q,repeat('u',32),'4712')) not like 'ERR:%','other company';
 select configuration into c from public.tenant_integrations where tenant_id='ce000000-0000-4000-8000-000000000001' and provider='hellocash';
 assert c->>'receipts_enabled'='true' and not c ? 'reconcile',c::text;
 raise notice 'PASS R-16 token save: receipt switch and reconcile kept, the reconcile of another company dropped';
end $$;

-- R-17 another company: what was never booked is closed for good, what belongs to the previous company (parked,
-- issued and not cancelled, an open cancellation of one) waits for a human and counts as to check; a receipt that
-- is done stays as it is.
do $$ declare a uuid := rc.order('stripe'); b uuid := rc.order('stripe'); c uuid := rc.order('stripe'); d uuid := rc.order('stripe'); e uuid := rc.order('stripe');
  v jsonb; begin
 update public.orders set payment_status='paid' where id in (a,b,c,d,e);
 update public.order_receipts set status='issued',external_id='9101' where order_id in (b,d,e);
 update public.order_receipts set status='parked',parked_id='601',payment_method='cash' where order_id=c;
 update public.orders set status='cancelled' where id in (d,e);
 update public.order_receipts set status='issued',external_id='9102' where order_id=d and kind='cancellation';
 assert rc.svc(format('select public.save_hellocash_connection_v1(''ce000000-0000-4000-8001-000000000001'',''ce000000-0000-4000-8000-000000000001'',%L,''4713'',''Köfteman GmbH'',null,''{}'',''admin_ui'')::text',repeat('w',32))) not like 'ERR:%','saved';
 assert (select status||':'||error_code from public.order_receipts where order_id=a)='skipped:company_changed','never booked: closed';
 assert (select status||':'||error_code from public.order_receipts where order_id=b)='issued:company_changed','issued: flagged';
 assert (select status||':'||error_code from public.order_receipts where order_id=c)='parked:company_changed','parked: flagged';
 assert (select string_agg(kind||':'||status||':'||coalesce(error_code,'-'),',' order by kind desc) from public.order_receipts where order_id=e)
  ='sale:issued:company_changed,cancellation:pending:company_changed','open cancellation: flagged';
 assert (select bool_and(error_code is null) from public.order_receipts where order_id=d),'done: untouched';
 assert not exists(select 1 from public.integration_jobs where subject_id in (a,b,c,e) and status in ('pending','held')),'no job goes to the new company';
 update public.orders set payment_status='paid' where id=a;
 assert rc.receipts(a)='sale:skipped','not booked later';
 v := rc.member('ce000000-0000-4000-8001-000000000001','select public.hellocash_attention_v1(''ce000000-0000-4000-8000-000000000001'')::text')::jsonb;
 assert (v->>'unclearReceipts')::int>=4,v::text;
 raise notice 'PASS R-17 company change: unbooked receipts closed for good, the previous company''s receipts flagged for a human, done ones untouched';
end $$;

-- R-18 the company boundary: a step that reaches the register binds the receipt to the connected company; a receipt
-- of another company is never searched or booked again, not even after "Geprüft" cleared its warning and the order
-- was refunded: its cancellation inherits the company, the runner cannot send it, only close it as failed.
do $$ declare f uuid := rc.order('stripe'); g uuid := rc.order('stripe'); u uuid := rc.order('stripe'); rf uuid; rg uuid; ru uuid; rc_id uuid; v_before int;
  q text := 'select public.resolve_order_receipt_v1(''ce000000-0000-4000-8000-000000000001'',%L,%L,''admin_ui'')::text'; begin
 update public.orders set payment_status='paid' where id in (f,g,u);
 select id into rf from public.order_receipts where order_id=f; select id into rg from public.order_receipts where order_id=g; select id into ru from public.order_receipts where order_id=u;
 assert rc.svc(format('select public.record_order_receipt_v1(%L,''{pending}'',''sending'',''{}'')::text',rg))='true','sending';
 assert (select company_id from public.order_receipts where id=rg)='4713','bound to the connected company';
 update public.order_receipts set status='issued',external_id='9201',company_id='4712',error_code='company_changed' where id=rf;
 update public.order_receipts set status='unknown',request='invoice',company_id='4712',error_code='company_changed' where id=ru;
 update public.integration_jobs set status='cancelled' where subject_id in (f,u) and status='pending';
 assert rc.member('ce000000-0000-4000-8001-000000000001',format(q,ru,'reconcile'))='ERR:22023','reconcile refused';
 assert rc.member('ce000000-0000-4000-8001-000000000001',format(q,ru,'reissue'))='ERR:22023','reissue refused';
 assert rc.member('ce000000-0000-4000-8001-000000000001',format(q,rf,'acknowledge'))::jsonb->>'status'='issued','acknowledge';
 assert (select error_code is null and company_id='4712' from public.order_receipts where id=rf),'warning cleared, company kept';
 update public.orders set payment_status='refunded' where id=f;
 select id into rc_id from public.order_receipts where order_id=f and kind='cancellation';
 assert (select company_id from public.order_receipts where id=rc_id)='4712','cancellation inherits the company';
 assert rc.svc(format('select public.record_order_receipt_v1(%L,''{pending}'',''sending'',''{}'')::text',rc_id))='false','never sent to the new company';
 assert rc.svc(format('select public.record_order_receipt_v1(%L,''{sending}'',''issued'',''{}'')::text',ru))='false','a late answer does not land';
 assert rc.svc(format('select public.record_order_receipt_v1(%L,''{pending}'',''failed'',''{"errorCode":"company_changed"}'')::text',rc_id))='true','closed as failed';
 assert (rc.member('ce000000-0000-4000-8001-000000000001','select public.retry_failed_order_receipts_v1(''ce000000-0000-4000-8000-000000000001'',''hellocash'',''admin_ui'')::text')::jsonb->>'retried')::int=0,'not retried';
 assert (select status from public.order_receipts where id=rc_id)='failed','still failed';
 -- A request in flight at the switch is refused late (429): the row goes back to pending but stays flagged.
 update public.order_receipts set status='sending',request='invoice',company_id='4712',error_code=null,error_message=null where id=rg;
 v_before := (rc.member('ce000000-0000-4000-8001-000000000001','select public.hellocash_attention_v1(''ce000000-0000-4000-8000-000000000001'')::text')::jsonb->>'unclearReceipts')::int;
 assert rc.svc(format('select public.record_order_receipt_v1(%L,''{sending}'',''pending'',''{"errorCode":"rate_limited","errorMessage":"x"}'')::text',rg))='true','late refusal';
 assert (select status='pending' and error_code='company_changed' and error_message like 'Andere HelloCash-Firma%' from public.order_receipts where id=rg),'still flagged';
 assert (rc.member('ce000000-0000-4000-8001-000000000001','select public.hellocash_attention_v1(''ce000000-0000-4000-8000-000000000001'')::text')::jsonb->>'unclearReceipts')::int=v_before+1,'still needs a human';
 raise notice 'PASS R-18 company boundary: bound when sent, never searched, booked or cancelled at another company, also after acknowledge and refund';
end $$;
