-- Epson receipt sequential SQL checks. Each block raises on failure and prints PASS on success.
-- Users of tenant ...8000-01: owner ...8001-01, staff -02, cashier -03, kitchen -04, driver -05; owner -06 of tenant -02.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- R-01 grants: the two receipt RPCs are for signed-in members, the role helper for nobody.
do $$ declare f text; begin
 foreach f in array array['public.request_order_print_v1(uuid,uuid,text,boolean,text)','public.order_print_job_v1(uuid,uuid,boolean,text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'members may not execute '||f;
 end loop;
 f := 'public.order_print_role(uuid,public.orders,text,text)';
 assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
 assert has_function_privilege('authenticated','public.retry_print_job_v1(uuid,uuid,text)','execute'),'retry grant lost by replace';
 raise notice 'PASS R-01 grants: receipt RPCs for members, role helper closed, retry grant kept';
end $$;

-- R-02 without an assigned printer nothing is queued: no_printer (the tablet prints with PassPRNT).
create table er.printer(id uuid);
grant select on er.printer to authenticated, service_role;
do $$ declare r jsonb; begin
 r := er.member('e6000000-0000-4000-8001-000000000001','select public.upsert_tenant_printer_v1(''e6000000-0000-4000-8000-000000000001'',null,''Theke'',80,''tm_m30ii_h'',false,null,''admin_ui'')::text')::jsonb;
 insert into er.printer values ((r->>'id')::uuid);
 r := er.member('e6000000-0000-4000-8001-000000000003',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''fiscal'')::text',er.id('theke')))::jsonb;
 assert r->>'status'='no_printer' and r->>'queued'='false' and r->'job'='null'::jsonb,'fiscal '||r::text;
 r := er.member('e6000000-0000-4000-8001-000000000004',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''kitchen'')::text',er.id('online')))::jsonb;
 assert r->>'status'='no_printer','kitchen '||r::text;
 assert not exists(select 1 from public.print_jobs),'queued without printer';
 raise notice 'PASS R-02 no printer assigned: no_printer, nothing queued';
end $$;

-- R-03 with one printer for all three types: the cashier's Theke receipt is theke_fiscal, an online till receipt
-- online_fiscal, the kitchen ticket kitchen; a second request (automatic or "Erneut drucken") returns the open job.
create table er.job(name text primary key, id uuid);
grant select on er.job to authenticated, service_role;
do $$ declare r jsonb; t text; begin
 foreach t in array array['theke_fiscal','online_fiscal','kitchen'] loop
  perform er.member('e6000000-0000-4000-8001-000000000001',format('select public.assign_printer_receipt_type_v1(''e6000000-0000-4000-8000-000000000001'',%L,%L,''admin_ui'')::text',t,(select id from er.printer)));
 end loop;
 r := er.member('e6000000-0000-4000-8001-000000000003',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''fiscal'',false,''admin_ui'')::text',er.id('theke')))::jsonb;
 assert r->>'status'='pending' and r->>'queued'='true' and r->'job'->>'receiptType'='theke_fiscal' and r->'job'->>'fallbackAt' is null,'theke '||r::text;
 insert into er.job values ('theke',(r->'job'->>'id')::uuid);
 r := er.member('e6000000-0000-4000-8001-000000000002',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''fiscal'')::text',er.id('theke')))::jsonb;
 assert r->>'queued'='false' and r->'job'->>'id'=(select id::text from er.job where name='theke'),'second automatic '||r::text;
 r := er.member('e6000000-0000-4000-8001-000000000003',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''fiscal'',true)::text',er.id('theke')))::jsonb;
 assert r->>'queued'='false' and r->'job'->>'id'=(select id::text from er.job where name='theke'),'reprint while open '||r::text;
 r := er.member('e6000000-0000-4000-8001-000000000002',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''fiscal'')::text',er.id('online')))::jsonb;
 assert r->'job'->>'receiptType'='online_fiscal' and r->>'queued'='true','online '||r::text;
 insert into er.job values ('online',(r->'job'->>'id')::uuid);
 r := er.member('e6000000-0000-4000-8001-000000000004',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''kitchen'')::text',er.id('online')))::jsonb;
 assert r->'job'->>'receiptType'='kitchen' and r->>'queued'='true','kitchen '||r::text;
 insert into er.job values ('kitchen',(r->'job'->>'id')::uuid);
 assert (select count(*) from public.print_jobs)=3,'jobs';
 assert (select string_agg(actor_role::text||':'||(next->>'receiptType')||':'||(next->>'reprint'),',' order by created_at) from public.tenant_admin_audit_events where action='print_job.enqueued')
  ='cashier:theke_fiscal:false,staff:online_fiscal:false,kitchen:kitchen:false','enqueue audit';
 raise notice 'PASS R-03 Theke receipt theke_fiscal, online till receipt online_fiscal, kitchen ticket kitchen; a second request returns the open job';
end $$;

-- R-04 who may print: the driver nothing, the kitchen no till receipt of a delivery (it may the kitchen ticket),
-- another tenant nothing; bad input refused.
do $$ declare r jsonb; begin
 assert er.member('e6000000-0000-4000-8001-000000000005',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''kitchen'')::text',er.id('delivery')))='ERR:42501','driver';
 assert er.member('e6000000-0000-4000-8001-000000000005',format('select public.order_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L)::text',(select id from er.job where name='kitchen')))='ERR:42501','driver reads';
 assert er.member('e6000000-0000-4000-8001-000000000004',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''fiscal'')::text',er.id('delivery')))='ERR:42501','kitchen delivery receipt';
 r := er.member('e6000000-0000-4000-8001-000000000004',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''kitchen'')::text',er.id('delivery')))::jsonb;
 assert r->>'queued'='true','kitchen ticket of a delivery '||r::text;
 -- Drop it again so the printer's next jobs below are the ones the checks name.
 perform er.member('e6000000-0000-4000-8001-000000000001',format('select public.cancel_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L,''admin_ui'')::text',r->'job'->>'id'));
 assert er.member('e6000000-0000-4000-8001-000000000006',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''fiscal'')::text',er.id('theke')))='ERR:42501','foreign owner';
 assert er.member('e6000000-0000-4000-8001-000000000006',format('select public.order_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L)::text',(select id from er.job where name='theke')))='ERR:42501','foreign owner reads';
 assert er.member('e6000000-0000-4000-8001-000000000006',format('select public.order_print_job_v1(''e6000000-0000-4000-8000-000000000002'',%L)::text',(select id from er.job where name='theke')))='ERR:P0002','job through own tenant';
 assert er.member('e6000000-0000-4000-8001-000000000006',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000002'',%L,''fiscal'')::text',er.id('theke')))='ERR:P0002','order through own tenant';
 assert er.run('anon',null,format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''fiscal'')::text',er.id('theke'))) like 'ERR:%','anon';
 assert er.member('e6000000-0000-4000-8001-000000000001',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''test'')::text',er.id('theke')))='ERR:22023','kind';
 assert er.member('e6000000-0000-4000-8001-000000000001',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''kitchen'')::text',er.id('cancelled')))='ERR:22023','cancelled kitchen';
 assert er.member('e6000000-0000-4000-8001-000000000001',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''fiscal'',false,''browser'')::text',er.id('theke')))='ERR:22023','source';
 assert er.member('e6000000-0000-4000-8001-000000000001','select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',gen_random_uuid(),''fiscal'')::text')='ERR:P0002','unknown order';
 assert (select count(*) from public.print_jobs)=4,'a refused call queued a job';
 raise notice 'PASS R-04 driver and other tenants refused, kitchen only kitchen tickets of deliveries, bad kind/source/order refused';
end $$;

-- R-05 a printed receipt is not printed again by an automatic request; "Erneut drucken" queues a new job.
do $$ declare c jsonb; r jsonb; begin
 c := er.svc(format('select public.claim_print_job_v1(%L)::text',(select id from er.printer)))::jsonb;
 assert c->>'id'=(select id::text from er.job where name='kitchen'),'claim kitchen '||coalesce(c::text,'null');
 r := er.member('e6000000-0000-4000-8001-000000000002',format('select public.order_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L,true)::text',(select id from er.job where name='kitchen')))::jsonb;
 assert r->>'status'='leased' and r->>'fallback'='false','no fallback while the printer holds it '||r::text;
 assert er.svc(format('select public.finish_print_job_v1(%L,%L,''printed'')',(select id from er.printer),c->>'printjobid'))='printed','finish';
 r := er.member('e6000000-0000-4000-8001-000000000002',format('select public.order_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L,true)::text',(select id from er.job where name='kitchen')))::jsonb;
 assert r->>'status'='printed' and r->>'fallback'='false','no fallback once printed '||r::text;
 r := er.member('e6000000-0000-4000-8001-000000000004',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''kitchen'')::text',er.id('online')))::jsonb;
 assert r->>'status'='printed' and r->>'queued'='false' and r->'job'->>'id'=(select id::text from er.job where name='kitchen'),'automatic after print '||r::text;
 r := er.member('e6000000-0000-4000-8001-000000000004',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''kitchen'',true)::text',er.id('online')))::jsonb;
 assert r->>'status'='pending' and r->>'queued'='true' and r->'job'->>'id'<>(select id::text from er.job where name='kitchen'),'reprint '||r::text;
 insert into er.job values ('kitchen2',(r->'job'->>'id')::uuid);
 -- The reprint fails at the printer: an automatic request still answers with the printed one.
 c := er.svc(format('select public.claim_print_job_v1(%L)::text',(select id from er.printer)))::jsonb;
 perform er.svc(format('select public.finish_print_job_v1(%L,%L,''failed'',''EPTR_REC_EMPTY'')',(select id from er.printer),c->>'printjobid'));
 r := er.member('e6000000-0000-4000-8001-000000000004',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''kitchen'')::text',er.id('online')))::jsonb;
 assert r->>'status'='printed' and r->'job'->>'id'=(select id::text from er.job where name='kitchen'),'printed first '||r::text;
 raise notice 'PASS R-05 printed: no fallback, no automatic second print; Erneut drucken queues a new job; a printed job answers first';
end $$;

-- R-06 handover to PassPRNT: a waiting job is cancelled and only the first caller gets fallback; the printer no
-- longer fetches it and an automatic request answers with it (no second job, no second PassPRNT).
do $$ declare r jsonb; begin
 r := er.member('e6000000-0000-4000-8001-000000000003',format('select public.order_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L)::text',(select id from er.job where name='theke')))::jsonb;
 assert r->>'status'='pending' and r->>'fallback'='false','read only '||r::text;
 r := er.member('e6000000-0000-4000-8001-000000000003',format('select public.order_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L,true,''admin_ui'')::text',(select id from er.job where name='theke')))::jsonb;
 assert r->>'status'='cancelled' and r->>'fallback'='true' and r->'job'->>'fallbackAt' is not null and r->'job'->>'lastErrorCode'='passprnt_fallback','fallback '||r::text;
 r := er.member('e6000000-0000-4000-8001-000000000002',format('select public.order_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L,true)::text',(select id from er.job where name='theke')))::jsonb;
 assert r->>'fallback'='false','second fallback '||r::text;
 r := er.member('e6000000-0000-4000-8001-000000000003',format('select public.request_order_print_v1(''e6000000-0000-4000-8000-000000000001'',%L,''fiscal'')::text',er.id('theke')))::jsonb;
 assert r->>'queued'='false' and r->'job'->>'id'=(select id::text from er.job where name='theke') and r->'job'->>'fallbackAt' is not null,'automatic after fallback '||r::text;
 insert into public.order_receipts(tenant_id,order_id,provider,kind,status,test_mode,payment_method,external_id)
 values ('e6000000-0000-4000-8000-000000000001',er.id('theke'),'hellocash','sale','issued',true,'cash','4711');
 assert er.svc(format('select public.claim_print_job_v1(%L)->>''id''',(select id from er.printer))) is distinct from (select id::text from er.job where name='theke'),'printer fetched a handed-over job';
 assert (select count(*) from public.tenant_admin_audit_events where action='print_job.fallback' and actor_role='cashier' and next->>'printedWith'='passprnt')=1,'fallback audit';
 raise notice 'PASS R-06 fallback: waiting job cancelled once (first caller only), not fetched by the printer, automatic request returns it';
end $$;

-- R-07 a job whose outcome is unknown is never handed over (it may be on paper); a printer error is.
do $$ declare r jsonb; c jsonb; begin
 -- The online till receipt is due now (booked); the printer takes it and never answers.
 insert into public.order_receipts(tenant_id,order_id,provider,kind,status,test_mode,payment_method,external_id)
 values ('e6000000-0000-4000-8000-000000000001',er.id('online'),'hellocash','sale','issued',true,'cash','4712');
 update public.print_jobs set status='failed', last_error_code='outcome_unknown', leased_until=null, completed_at=now() where id=(select id from er.job where name='online');
 r := er.member('e6000000-0000-4000-8001-000000000002',format('select public.order_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L,true)::text',(select id from er.job where name='online')))::jsonb;
 assert r->>'status'='failed' and r->>'fallback'='false' and r->'job'->>'fallbackAt' is null,'outcome unknown '||r::text;
 r := er.member('e6000000-0000-4000-8001-000000000004',format('select public.order_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L,true)::text',(select id from er.job where name='kitchen2')))::jsonb;
 assert r->>'status'='failed' and r->>'fallback'='true' and r->'job'->>'lastErrorCode'='EPTR_REC_EMPTY','printer error '||r::text;
 raise notice 'PASS R-07 outcome unknown is not handed over; a printer error is, keeping its code';
end $$;

-- R-08 "Erneut drucken" in Integrationen -> Drucker clears the handover, so the job prints again on the printer.
do $$ declare r jsonb; begin
 r := er.member('e6000000-0000-4000-8001-000000000001',format('select public.retry_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L,''admin_ui'')::text',(select id from er.job where name='theke')))::jsonb;
 assert r->>'status'='pending' and r->>'queued'='true' and r->'job'->>'fallbackAt' is null,'retry '||r::text;
 assert er.member('e6000000-0000-4000-8001-000000000003',format('select public.retry_print_job_v1(''e6000000-0000-4000-8000-000000000001'',%L)::text',(select id from er.job where name='theke')))='ERR:42501','cashier retry';
 raise notice 'PASS R-08 retry by an owner clears the handover; retry stays for owners and admins';
end $$;
