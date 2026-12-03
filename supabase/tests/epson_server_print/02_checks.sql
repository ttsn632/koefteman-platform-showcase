-- Epson server print sequential SQL checks. Each block raises on failure and prints PASS on success.
-- Users of tenant ...8000-01: owner ...8001-01, staff -02, kitchen -03.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- S-01 the server enqueue is no API: helper and trigger function closed to every API role; the trigger is on orders.
do $$ declare f text; r text; begin
 foreach f in array array['public.server_enqueue_order_print(public.orders,text,text)','public.queue_order_server_print()'] loop
  foreach r in array array['anon','authenticated','service_role'] loop
   assert not has_function_privilege(r,f,'execute'),r||' may execute '||f;
  end loop;
 end loop;
 assert exists(select 1 from pg_trigger where tgname='orders_queue_server_print' and tgrelid='public.orders'::regclass and not tgisinternal),'trigger';
 -- After orders_queue_receipts, so the sale row of a payment exists when the print is queued.
 assert 'orders_queue_receipts' < 'orders_queue_server_print','trigger order';
 raise notice 'PASS S-01 server enqueue closed to API roles, trigger on orders after the receipt trigger';
end $$;

-- S-02 without an assigned printer nothing changes: no job on arrival or payment.
do $$ declare o uuid; p uuid; begin
 perform es.receipts(true);
 o := es.order('cash');
 p := es.order('stripe');
 update public.orders set payment_status='paid' where id=p;
 assert (select count(*) from public.order_receipts where order_id=p and kind='sale')=1,'sale queued';
 assert not exists(select 1 from public.print_jobs),'queued without printer';
 perform es.receipts(false);
 raise notice 'PASS S-02 no printer assigned: no server job on arrival or payment';
end $$;

-- S-03 kitchen ticket on arrival of an online cash/card order: one pending job without requester, audited as server
-- enqueue. Not for a prepaid online order, not for a Theke order. The printer gets the order with its line.
do $$ declare c uuid; k uuid; s uuid; t uuid; a record; j jsonb; begin
 perform es.assign('kitchen');
 c := es.order('cash'); insert into es.ids values ('cash', c);
 k := es.order('card');
 s := es.order('stripe');
 t := es.order('cash','counter');
 assert es.jobs(c)='kitchen:pending' and es.jobs(k)='kitchen:pending','kitchen '||es.jobs(c)||' / '||es.jobs(k);
 assert es.jobs(s)='' and es.jobs(t)='','prepaid or Theke got a kitchen ticket';
 assert (select requested_by from public.print_jobs where order_id=c) is null,'requested by';
 select * into a from public.tenant_admin_audit_events where action='print_job.enqueued' and next->>'orderId'=c::text;
 assert a.actor_user_id is null and a.actor_role is null and a.source='api' and a.next->>'receiptType'='kitchen'
  and a.next->>'requestedBy'='server' and a.next->>'trigger'='order_received' and a.next->>'reprint'='false'
  and a.target=(select id::text from public.print_jobs where order_id=c),'audit '||row_to_json(a)::text;
 -- Both tickets are due at the same moment (one transaction): print them and check the cash order's.
 for i in 1..2 loop
  j := es.svc(format('select public.claim_print_job_v1(%L)::text',(select id from es.printer)))::jsonb;
  assert j->>'receiptType'='kitchen' and jsonb_array_length(j->'context'->'items')=1
   and j->'context'->'items'->0->>'product_name'='Köfte Classic','claim '||coalesce(j::text,'null');
  perform es.svc(format('select public.finish_print_job_v1(%L,%L,''printed'')',(select id from es.printer),j->>'printjobid'));
 end loop;
 assert es.jobs(c)='kitchen:printed' and es.jobs(k)='kitchen:printed','printed '||es.jobs(c)||' / '||es.jobs(k);
 raise notice 'PASS S-03 kitchen ticket queued on arrival of online cash/card orders only, audited, printed with its line';
end $$;

-- S-04 online till receipt of a prepaid order: queued when paid (sale exists), due at the printer only once the
-- HelloCash sale is booked; audited.
do $$ declare o uuid; j jsonb; begin
 perform es.assign('online_fiscal');
 perform es.receipts(true);
 o := es.order('paypal'); insert into es.ids values ('prepaid', o);
 assert es.jobs(o)='','nothing before payment';
 update public.orders set payment_status='paid' where id=o;
 assert es.jobs(o)='online_fiscal:pending','paid '||es.jobs(o);
 assert exists(select 1 from public.tenant_admin_audit_events where action='print_job.enqueued' and next->>'orderId'=o::text
  and next->>'receiptType'='online_fiscal' and next->>'trigger'='order_paid' and next->>'requestedBy'='server'),'audit';
 -- Other jobs of the printer are done (S-03 cash/card kitchen tickets): print them so only the receipt is left.
 loop
  j := es.svc(format('select public.claim_print_job_v1(%L)::text',(select id from es.printer)))::jsonb;
  exit when j is null;
  assert j->>'orderId'<>o::text,'fiscal due before booked';
  perform es.svc(format('select public.finish_print_job_v1(%L,%L,''printed'')',(select id from es.printer),j->>'printjobid'));
 end loop;
 perform es.book(o,'9001');
 j := es.svc(format('select public.claim_print_job_v1(%L)::text',(select id from es.printer)))::jsonb;
 assert j->>'orderId'=o::text and j->>'receiptType'='online_fiscal' and j->'context'->>'saleExternalId'='9001','claim '||coalesce(j::text,'null');
 perform es.svc(format('select public.finish_print_job_v1(%L,%L,''printed'')',(select id from es.printer),j->>'printjobid'));
 -- A later payment event (e.g. the webhook again) never queues it twice.
 update public.orders set payment_status='pending' where id=o;
 update public.orders set payment_status='paid' where id=o;
 assert es.jobs(o)='online_fiscal:printed','second payment event '||es.jobs(o);
 raise notice 'PASS S-04 prepaid online order: till receipt queued on payment, printed once the sale is booked, never twice';
end $$;

-- S-05 online cash/card: the till receipt is queued when the payment is confirmed (next to the arrival's kitchen
-- ticket); without receipts (no sale) nothing is queued, and a Theke order is left to the Theke.
do $$ declare o uuid; n uuid; t uuid; begin
 o := es.order('cash');
 assert es.jobs(o)='kitchen:pending','arrival '||es.jobs(o);
 update public.orders set payment_status='paid' where id=o;
 assert es.jobs(o)='kitchen:pending,online_fiscal:pending','confirmed '||es.jobs(o);
 perform es.receipts(false);
 n := es.order('card');
 update public.orders set payment_status='paid' where id=n;
 assert es.jobs(n)='kitchen:pending','receipts off '||es.jobs(n);
 perform es.receipts(true);
 perform es.assign('theke_fiscal');
 t := es.order('cash','counter');
 update public.orders set payment_status='paid' where id=t;
 assert es.jobs(t)='','Theke order queued by the server';
 perform es.assign('theke_fiscal', false);
 raise notice 'PASS S-05 cash/card till receipt queued on payment confirmation; none without a sale; Theke unchanged';
end $$;

-- S-06 no double job with a tablet: a tablet that comes later takes the server's job over (the open one, or the
-- printed one); a receipt a tablet queued, printed or took over to PassPRNT first is never queued again by the server.
do $$ declare o uuid; r jsonb; v uuid; begin
 -- Tablet later: the automatic request and "Erneut drucken" while open return the server's job.
 r := es.member('e7000000-0000-4000-8001-000000000002',format('select public.request_order_print_v1(''e7000000-0000-4000-8000-000000000001'',%L,''kitchen'')::text',es.id('cash')))::jsonb;
 assert r->>'queued'='false' and r->>'status'='printed' and r->'job'->>'id'=(select id::text from public.print_jobs where order_id=es.id('cash')),'printed server job '||r::text;
 o := es.order('card');
 v := (select id from public.print_jobs where order_id=o);
 r := es.member('e7000000-0000-4000-8001-000000000003',format('select public.request_order_print_v1(''e7000000-0000-4000-8000-000000000001'',%L,''kitchen'')::text',o))::jsonb;
 assert r->>'queued'='false' and r->>'status'='pending' and r->'job'->>'id'=v::text,'open server job '||r::text;
 r := es.member('e7000000-0000-4000-8001-000000000003',format('select public.request_order_print_v1(''e7000000-0000-4000-8000-000000000001'',%L,''kitchen'',true)::text',o))::jsonb;
 assert r->>'queued'='false' and r->'job'->>'id'=v::text,'reprint while open '||r::text;
 -- The open tablet hands the server's job over to PassPRNT once; the server does not queue it again.
 r := es.member('e7000000-0000-4000-8001-000000000003',format('select public.order_print_job_v1(''e7000000-0000-4000-8000-000000000001'',%L,true,''admin_ui'')::text',v))::jsonb;
 assert r->>'fallback'='true' and r->>'status'='cancelled','fallback '||r::text;
 assert es.jobs(o)='kitchen:cancelled','after fallback '||es.jobs(o);
 -- Tablet first: the cashier's receipt of a prepaid order queued before the payment lands; the payment adds nothing.
 o := es.order('stripe');
 r := es.member('e7000000-0000-4000-8001-000000000002',format('select public.request_order_print_v1(''e7000000-0000-4000-8000-000000000001'',%L,''fiscal'')::text',o))::jsonb;
 assert r->>'queued'='true','tablet first '||r::text;
 update public.orders set payment_status='paid' where id=o;
 assert es.jobs(o)='online_fiscal:pending','tablet first, then paid '||es.jobs(o);
 assert not exists(select 1 from public.tenant_admin_audit_events where action='print_job.enqueued' and next->>'orderId'=o::text and next->>'requestedBy'='server'),'server audit for the tablet job';
 -- Taken over to PassPRNT before the payment event: the server does not print it on the network printer as well.
 o := es.order('stripe');
 r := es.member('e7000000-0000-4000-8001-000000000002',format('select public.request_order_print_v1(''e7000000-0000-4000-8000-000000000001'',%L,''fiscal'')::text',o))::jsonb;
 perform es.member('e7000000-0000-4000-8001-000000000002',format('select public.order_print_job_v1(''e7000000-0000-4000-8000-000000000001'',%L,true,''admin_ui'')::text',r->'job'->>'id'));
 update public.orders set payment_status='paid' where id=o;
 assert es.jobs(o)='online_fiscal:cancelled','handed over, then paid '||es.jobs(o);
 raise notice 'PASS S-06 a later tablet adopts the server job; a receipt a tablet queued or took over is not queued again';
end $$;

-- S-07 a disabled printer, a cancelled order or a failing enqueue never queue a job and never stop the order.
do $$ declare o uuid; begin
 o := es.order('stripe');
 update public.orders set status='cancelled', payment_status='paid' where id=o;
 assert es.jobs(o)='','cancelled order';
 perform es.member('e7000000-0000-4000-8001-000000000001',format('select public.disable_tenant_printer_v1(''e7000000-0000-4000-8000-000000000001'',%L,''admin_ui'')::text',(select id from es.printer)));
 o := es.order('cash');
 assert es.jobs(o)='','disabled printer';
 -- The print queue refuses every write: the order and its payment still go through.
 alter table public.print_jobs add constraint es_refuse check (false) not valid;
 perform es.member('e7000000-0000-4000-8001-000000000001',format('select public.upsert_tenant_printer_v1(''e7000000-0000-4000-8000-000000000001'',%L,''Theke'',80,''tm_m30ii_h'',false,true,''admin_ui'')::text',(select id from es.printer)));
 perform es.assign('kitchen');
 perform es.assign('online_fiscal');
 o := es.order('cash');
 update public.orders set payment_status='paid' where id=o;
 assert (select payment_status from public.orders where id=o)='paid' and es.jobs(o)='','failing enqueue';
 alter table public.print_jobs drop constraint es_refuse;
 raise notice 'PASS S-07 disabled printer and cancelled order queue nothing; a failing enqueue never stops the order or payment';
end $$;
