-- Epson Server Direct Print sequential SQL checks. Each block raises on failure and prints PASS on success.
-- Users: owner ...8001-01, admin -02, staff -03, cashier -04 of tenant ...8000-01; owner ...8001-05 of tenant -02.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- E-01 grants: owners and admins read the tables through RLS, nobody writes them, nobody reads the secret references;
-- the member RPCs are for signed-in members, the Worker RPCs for the service role only.
do $$ declare t text; f text; begin
 foreach t in array array['public.tenant_printers','public.tenant_printer_assignments','public.print_jobs'] loop
  assert not has_table_privilege('anon',t,'select,insert,update,delete,truncate'),'anon on '||t;
  assert has_table_privilege('authenticated',t,'select') and not has_table_privilege('authenticated',t,'insert,update,delete,truncate'),'authenticated on '||t;
  assert not has_table_privilege('service_role',t,'select,insert,update,delete,truncate'),'service_role on '||t;
 end loop;
 assert not has_table_privilege('anon','public.tenant_printer_secrets','select') and not has_table_privilege('authenticated','public.tenant_printer_secrets','select')
  and not has_table_privilege('service_role','public.tenant_printer_secrets','select'),'tenant_printer_secrets readable';
 foreach f in array array['public.list_tenant_printers_v1(uuid)','public.upsert_tenant_printer_v1(uuid,uuid,text,integer,text,boolean,boolean,text)',
  'public.disable_tenant_printer_v1(uuid,uuid,text)','public.assign_printer_receipt_type_v1(uuid,text,uuid,text)',
  'public.enqueue_print_job_v1(uuid,text,uuid,uuid,text)','public.retry_print_job_v1(uuid,uuid,text)','public.cancel_print_job_v1(uuid,uuid,text)'] loop
  assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
  assert has_function_privilege('authenticated',f,'execute'),'members may not execute '||f;
 end loop;
 foreach f in array array['public.sdp_printer_credentials_v1(text)','public.claim_print_job_v1(uuid,integer)','public.finish_print_job_v1(uuid,text,text,text,text)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 foreach f in array array['public.release_printer(public.tenant_printers,public.user_role,text)','public.new_printer_password()',
  'public.tenant_printer_json(public.tenant_printers)','public.print_job_json(public.print_jobs)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
 end loop;
 raise notice 'PASS E-01 grants: tables read-only for members (RLS), secrets closed, member RPCs for members, Worker RPCs service-role only';
end $$;

-- E-02 an owner adds a printer: SDP login and password come back once, the password lives in Vault only, the list
-- and the audit trail never show it.
create table ep.printer(id uuid, sdp_id text, password text);
grant select on ep.printer to service_role;
do $$ declare r jsonb; v text; begin
 r := ep.member('e5000000-0000-4000-8001-000000000001','select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',null,''Theke'',80,''tm_m30ii_h'',false,null,''admin_ui'')::text')::jsonb;
 assert r->'credentials'->>'password' ~ '^[0-9a-f]{24}$','password '||r::text;
 assert r->'credentials'->>'sdpId' ~ '^kp[0-9a-f]{12}$' and r->>'sdpId'=r->'credentials'->>'sdpId','sdp id '||r::text;
 assert r->>'paperWidthMm'='80' and r->>'model'='tm_m30ii_h' and r->>'enabled'='true' and r->>'lastSeenAt' is null,'printer '||r::text;
 insert into ep.printer values ((r->>'id')::uuid, r->>'sdpId', r->'credentials'->>'password');
 assert (select count(*) from vault.decrypted_secrets where decrypted_secret=(select password from ep.printer))=1,'password not in Vault';
 assert not exists(select 1 from public.tenant_printers p where position((select password from ep.printer) in row_to_json(p)::text)>0),'password in tenant_printers';
 assert not exists(select 1 from public.tenant_admin_audit_events a where position((select password from ep.printer) in row_to_json(a)::text)>0),'password in audit';
 assert (select string_agg(action,',') from public.tenant_admin_audit_events where tenant_id='e5000000-0000-4000-8000-000000000001')='printer.created','audit';
 v := ep.member('e5000000-0000-4000-8001-000000000002','select public.list_tenant_printers_v1(''e5000000-0000-4000-8000-000000000001'')::text');
 assert v::jsonb->'printers'->0->>'id'=(select id::text from ep.printer) and position((select password from ep.printer) in v)=0
  and v::jsonb->'printers'->0->'credentials' is null,'admin list '||v;
 v := ep.member('e5000000-0000-4000-8001-000000000001','select string_agg(row_to_json(p)::text,'','') from public.tenant_printers p');
 assert v like '%'||(select sdp_id from ep.printer)||'%' and position((select password from ep.printer) in v)=0,'owner row '||v;
 -- An edit without a password reset returns no credentials.
 r := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',%L,''Theke vorne'',58,''tm_m30ii_h'',false,null,''admin_ui'')::text',(select id from ep.printer)))::jsonb;
 assert r->>'label'='Theke vorne' and r->>'paperWidthMm'='58' and r->'credentials' is null,'edit '||r::text;
 raise notice 'PASS E-02 owner adds a printer: login and password once, password only in Vault (not in the row, list or audit), an edit returns none';
end $$;

-- E-03 nobody but owners and admins of the tenant manages printers; bad input and an undeclared source change nothing.
do $$ declare u uuid; q text; begin
 foreach u in array array['e5000000-0000-4000-8001-000000000003','e5000000-0000-4000-8001-000000000004','e5000000-0000-4000-8001-000000000005']::uuid[] loop
  foreach q in array array[
   'select public.list_tenant_printers_v1(''e5000000-0000-4000-8000-000000000001'')::text',
   'select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',null,''Küche'')::text',
   format('select public.disable_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',%L)::text',(select id from ep.printer)),
   format('select public.assign_printer_receipt_type_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L)::text',(select id from ep.printer)),
   format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''test'',null,%L)::text',(select id from ep.printer))] loop
   assert ep.member(u,q)='ERR:42501',u||': '||q;
  end loop;
 end loop;
 assert ep.run('anon',null,'select public.list_tenant_printers_v1(''e5000000-0000-4000-8000-000000000001'')::text') like 'ERR:%','anon list';
 foreach q in array array[
  'select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',null,''Küche'',72)::text',
  'select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',null,''Küche'',80,''tm_t20'')::text',
  'select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',null,''  '')::text',
  'select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',null,''Küche'',80,''tm_m30ii_h'',false,null,''browser'')::text'] loop
  assert ep.member('e5000000-0000-4000-8001-000000000001',q)='ERR:22023',q;
 end loop;
 assert ep.member('e5000000-0000-4000-8001-000000000005',format('select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000002'',%L,''Fremd'')::text',(select id from ep.printer)))='ERR:P0002','foreign printer edit';
 assert (select count(*) from public.tenant_printers)=1 and (select label from public.tenant_printers)='Theke vorne','a refused call changed printers';
 assert (select count(*) from vault.secrets where name like 'print_sdp_password:%')=1,'a refused call left a Vault secret';
 raise notice 'PASS E-03 staff, cashier and a foreign owner are refused (42501); bad width, model, label and source (22023) and a foreign printer (P0002) change nothing';
end $$;

-- E-04 the Worker reads the login of an enabled printer; a password reset replaces the Vault secret in place.
do $$ declare r jsonb; v text; begin
 r := ep.svc(format('select public.sdp_printer_credentials_v1(%L)::text',(select sdp_id from ep.printer)))::jsonb;
 assert r->>'password'=(select password from ep.printer) and r->>'printerId'=(select id::text from ep.printer)
  and r->>'tenantId'='e5000000-0000-4000-8000-000000000001' and r->>'paperWidthMm'='58','credentials '||r::text;
 assert ep.svc('select coalesce(public.sdp_printer_credentials_v1(''kp000000000000'')::text,''none'')')='none','unknown sdp id';
 assert ep.member('e5000000-0000-4000-8001-000000000001',format('select public.sdp_printer_credentials_v1(%L)::text',(select sdp_id from ep.printer)))='ERR:42501','owner reads password';
 r := ep.member('e5000000-0000-4000-8001-000000000002',format('select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',%L,''Theke'',80,''tm_m30ii_h'',true,null,''admin_ui'')::text',(select id from ep.printer)))::jsonb;
 assert r->'credentials'->>'password' ~ '^[0-9a-f]{24}$' and r->'credentials'->>'password'<>(select password from ep.printer),'reset '||r::text;
 update ep.printer set password=r->'credentials'->>'password';
 assert ep.svc(format('select public.sdp_printer_credentials_v1(%L)->>''password''',(select sdp_id from ep.printer)))=(select password from ep.printer),'Worker reads the new password';
 assert (select count(*) from vault.secrets where name like 'print_sdp_password:%')=1,'reset created a second Vault secret';
 assert (select next->>'passwordChanged' from public.tenant_admin_audit_events where action='printer.updated' order by created_at desc limit 1)='true','reset audited';
 raise notice 'PASS E-04 the Worker reads the password (members cannot), a reset replaces it in place and is audited without the password';
end $$;

-- E-05 assignments: one printer for all three receipt types; a foreign or unknown printer is refused; clearing works.
do $$ declare t text; v text; begin
 foreach t in array array['theke_fiscal','online_fiscal','kitchen'] loop
  v := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.assign_printer_receipt_type_v1(''e5000000-0000-4000-8000-000000000001'',%L,%L,''admin_ui'')::text',t,(select id from ep.printer)));
  assert v::jsonb->>'printerId'=(select id::text from ep.printer),t||' '||v;
 end loop;
 assert ep.member('e5000000-0000-4000-8001-000000000005',format('select public.assign_printer_receipt_type_v1(''e5000000-0000-4000-8000-000000000002'',''kitchen'',%L)::text',(select id from ep.printer)))='ERR:P0002','foreign printer';
 assert ep.member('e5000000-0000-4000-8001-000000000001',format('select public.assign_printer_receipt_type_v1(''e5000000-0000-4000-8000-000000000001'',''receipt'',%L)::text',(select id from ep.printer)))='ERR:22023','bad type';
 v := ep.member('e5000000-0000-4000-8001-000000000001','select public.list_tenant_printers_v1(''e5000000-0000-4000-8000-000000000001'')->''assignments''');
 assert (select count(*) from jsonb_object_keys(v::jsonb))=3,'list assignments '||v;
 assert ep.member('e5000000-0000-4000-8001-000000000001','select public.assign_printer_receipt_type_v1(''e5000000-0000-4000-8000-000000000001'',''online_fiscal'',null,''admin_ui'')->>''printerId''') is null,'clear';
 assert (select count(*) from public.tenant_printer_assignments)=2,'cleared';
 -- Assigning the same printer again writes no audit row.
 perform ep.member('e5000000-0000-4000-8001-000000000001',format('select public.assign_printer_receipt_type_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L,''admin_ui'')::text',(select id from ep.printer)));
 assert (select count(*) from public.tenant_admin_audit_events where action='printer.assignment_changed')=4,'assignment audit';
 raise notice 'PASS E-05 one printer serves all receipt types; foreign printer (P0002) and bad type (22023) refused; clearing and the audit work';
end $$;

-- E-06 enqueue: one open job per order and type, the type must fit the order, no printer means no job.
create table ep.job(name text primary key, id uuid);
grant select on ep.job to service_role;
do $$ declare r jsonb; begin
 r := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''online_fiscal'',%L,null,''admin_ui'')::text',ep.id('online')))::jsonb;
 assert r->>'status'='no_printer' and r->>'queued'='false' and (select count(*) from public.print_jobs)=0,'no printer '||r::text;
 r := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L,null,''admin_ui'')::text',ep.id('online')))::jsonb;
 assert r->>'status'='pending' and r->>'queued'='true' and r->'job'->>'printerId'=(select id::text from ep.printer),'kitchen '||r::text;
 insert into ep.job values ('kitchen',(r->'job'->>'id')::uuid);
 r := ep.member('e5000000-0000-4000-8001-000000000002',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L,null,''admin_ui'')::text',ep.id('online')))::jsonb;
 assert r->>'queued'='false' and r->'job'->>'id'=(select id::text from ep.job where name='kitchen'),'second enqueue '||r::text;
 r := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''theke_fiscal'',%L,null,''admin_ui'')::text',ep.id('theke')))::jsonb;
 assert r->>'queued'='true','theke '||r::text;
 insert into ep.job values ('theke',(r->'job'->>'id')::uuid);
 assert ep.member('e5000000-0000-4000-8001-000000000001',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''theke_fiscal'',%L)::text',ep.id('online')))='ERR:22023','theke receipt of an online order';
 assert ep.member('e5000000-0000-4000-8001-000000000001',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L)::text',ep.id('cancelled')))='ERR:22023','kitchen ticket of a cancelled order';
 assert ep.member('e5000000-0000-4000-8001-000000000001',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L)::text',ep.id('foreign')))='ERR:P0002','foreign order';
 assert ep.member('e5000000-0000-4000-8001-000000000001','select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''test'')::text')='ERR:22023','test without printer';
 assert ep.member('e5000000-0000-4000-8001-000000000001',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L,%L)::text',ep.id('online'),(select id from ep.printer)))='ERR:22023','printer for an order receipt';
 assert (select count(*) from public.print_jobs)=2,'jobs';
 assert (select count(*) from public.tenant_admin_audit_events where action='print_job.enqueued')=2,'enqueue audit';
 raise notice 'PASS E-06 enqueue: no_printer without assignment, one open job per order and type, type must fit the order, foreign order refused';
end $$;

-- E-07 the printer polls: it is marked seen, gets the kitchen ticket with its lines; the Theke receipt is due only once
-- its sale is booked, then it comes with the invoice id.
do $$ declare r jsonb; begin
 r := ep.svc(format('select public.claim_print_job_v1(%L)::text',(select id from ep.printer)))::jsonb;
 assert r->>'id'=(select id::text from ep.job where name='kitchen') and r->>'receiptType'='kitchen' and r->>'printjobid' ~ '^kp[0-9a-f]{20}$'
  and r->>'attempts'='1' and r->>'paperWidthMm'='80','kitchen claim '||r::text;
 assert r->'context'->'order'->>'channel'='online' and r->'context'->'order'->>'notes'='Ohne Zwiebeln'
  and r->'context'->'items'->0->>'product_name'='Köfte Classic' and r->'context'->'items'->0->>'preparation_note'='scharf'
  and r->'context'->'items'->0->'options'->0->>'name'='Knoblauch','kitchen context '||r::text;
 assert (select last_seen_at is not null from public.tenant_printers),'not seen';
 assert (select status from public.print_jobs where id=(select id from ep.job where name='kitchen'))='leased','leased';
 assert ep.svc(format('select coalesce(public.claim_print_job_v1(%L)::text,''none'')',(select id from ep.printer)))='none','fiscal before the sale is booked';
 insert into public.order_receipts(tenant_id,order_id,provider,kind,status,test_mode,payment_method,external_id)
 values ('e5000000-0000-4000-8000-000000000001',ep.id('theke'),'hellocash','sale','issued',true,'cash','8001');
 r := ep.svc(format('select public.claim_print_job_v1(%L)::text',(select id from ep.printer)))::jsonb;
 assert r->>'id'=(select id::text from ep.job where name='theke') and r->'context'->>'saleExternalId'='8001' and r->'context'->>'provider'='hellocash','theke claim '||r::text;
 assert ep.svc(format('select coalesce(public.claim_print_job_v1(%L)::text,''none'')',(select id from ep.printer)))='none','nothing left';
 assert ep.svc(format('select public.claim_print_job_v1(%L,5)::text',(select id from ep.printer)))='ERR:22023','lease too short';
 raise notice 'PASS E-07 claim: printer seen, kitchen ticket with its lines, fiscal receipt only after its sale is booked, then with the invoice id';
end $$;

-- E-08 the printer answers: printed closes the job, a failure keeps the ePOS code on job and printer, an unknown
-- printjobid is lease_lost; the Worker's retry puts a job back for 30 seconds.
do $$ declare pj text; v text; begin
 pj := (select printjobid from public.print_jobs where id=(select id from ep.job where name='kitchen'));
 assert ep.svc(format('select public.finish_print_job_v1(%L,%L,''printed'')',(select id from ep.printer),pj))='printed','printed';
 assert (select status||'/'||(printed_at is not null)::text from public.print_jobs where id=(select id from ep.job where name='kitchen'))='printed/true','printed row';
 assert ep.svc(format('select public.finish_print_job_v1(%L,%L,''printed'')',(select id from ep.printer),pj))='lease_lost','second answer';
 assert ep.svc(format('select public.finish_print_job_v1(%L,''kp00000000000000000000'',''printed'')',(select id from ep.printer)))='lease_lost','unknown printjobid';
 pj := (select printjobid from public.print_jobs where id=(select id from ep.job where name='theke'));
 assert ep.svc(format('select public.finish_print_job_v1(%L,%L,''retry'',''hellocash_unavailable'',''HelloCash nicht erreichbar.'')',(select id from ep.printer),pj))='pending','retry';
 assert (select status||'/'||(next_attempt_at > now() + interval '20 seconds')::text||'/'||last_error_code||'/'||(printjobid is null)::text
  from public.print_jobs where id=(select id from ep.job where name='theke'))='pending/true/hellocash_unavailable/true','retry row';
 assert (select last_response_code from public.tenant_printers)='','a Worker retry is not a printer answer';
 update public.print_jobs set next_attempt_at=now() where id=(select id from ep.job where name='theke');
 v := ep.svc(format('select public.claim_print_job_v1(%L)->>''printjobid''',(select id from ep.printer)));
 assert ep.svc(format('select public.finish_print_job_v1(%L,%L,''failed'',''EPTR_REC_EMPTY'',''Papier leer.'')',(select id from ep.printer),v))='failed','failed';
 assert (select status||'/'||last_error_code from public.print_jobs where id=(select id from ep.job where name='theke'))='failed/EPTR_REC_EMPTY','failed row';
 assert (select last_response_code from public.tenant_printers)='EPTR_REC_EMPTY','printer response';
 assert ep.svc(format('select public.finish_print_job_v1(%L,%L,''done'')',(select id from ep.printer),v))='ERR:22023','bad outcome';
 raise notice 'PASS E-08 finish: printed closes, failure keeps the ePOS code on job and printer, unknown answer is lease_lost, Worker retry waits 30 s';
end $$;

-- E-09 a hand-over without an answer ends as outcome_unknown (a late "printed" still closes it); a job that waited
-- 30 minutes expires; a Worker retry beyond max_attempts fails.
do $$ declare r jsonb; v text; begin
 r := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''test'',null,%L,''admin_ui'')::text',(select id from ep.printer)))::jsonb;
 insert into ep.job values ('test',(r->'job'->>'id')::uuid);
 r := ep.member('e5000000-0000-4000-8001-000000000002',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''test'',null,%L,''admin_ui'')::text',(select id from ep.printer)))::jsonb;
 assert r->>'queued'='false' and r->'job'->>'id'=(select id::text from ep.job where name='test'),'one open test print per printer';
 r := ep.svc(format('select public.claim_print_job_v1(%L)::text',(select id from ep.printer)))::jsonb;
 assert r->>'receiptType'='test' and r->'context'->>'tenantName'='Print One' and r->'context'->>'printerLabel'='Theke','test claim '||r::text;
 update public.print_jobs set leased_until=now()-interval '1 second' where id=(select id from ep.job where name='test');
 assert ep.svc(format('select coalesce(public.claim_print_job_v1(%L)::text,''none'')',(select id from ep.printer)))='none','claim after expiry';
 assert (select status||'/'||last_error_code from public.print_jobs where id=(select id from ep.job where name='test'))='failed/outcome_unknown','lease expiry';
 assert ep.svc(format('select public.finish_print_job_v1(%L,%L,''printed'')',(select id from ep.printer),r->>'printjobid'))='printed','late printed';
 -- A kitchen ticket that waited more than 30 minutes is not printed any more.
 insert into public.print_jobs(tenant_id,printer_id,receipt_type,order_id,queued_at)
 values ('e5000000-0000-4000-8000-000000000001',(select id from ep.printer),'kitchen',ep.id('theke'),now()-interval '31 minutes');
 assert ep.svc(format('select coalesce(public.claim_print_job_v1(%L)::text,''none'')',(select id from ep.printer)))='none','expired claimed';
 assert (select status||'/'||last_error_code from public.print_jobs where receipt_type='kitchen' and order_id=ep.id('theke'))='failed/expired','expiry';
 -- Five Worker retries end the job.
 insert into public.print_jobs(tenant_id,printer_id,receipt_type,order_id) values ('e5000000-0000-4000-8000-000000000001',(select id from ep.printer),'online_fiscal',ep.id('online'));
 insert into public.order_receipts(tenant_id,order_id,provider,kind,status,test_mode,payment_method,external_id)
 values ('e5000000-0000-4000-8000-000000000001',ep.id('online'),'hellocash','sale','issued',true,'cash','8002');
 for i in 1..5 loop
  update public.print_jobs set next_attempt_at=now() where receipt_type='online_fiscal';
  v := ep.svc(format('select public.claim_print_job_v1(%L)->>''printjobid''',(select id from ep.printer)));
  v := ep.svc(format('select public.finish_print_job_v1(%L,%L,''retry'',''render_failed'')',(select id from ep.printer),v));
 end loop;
 assert v='failed' and (select status||'/'||attempts from public.print_jobs where receipt_type='online_fiscal')='failed/5','max attempts';
 raise notice 'PASS E-09 one open test print per printer; no answer -> outcome_unknown, a late printed closes it; 30 min -> expired; 5 Worker retries -> failed';
end $$;

-- E-10 owners and admins print a failed job again or drop a waiting one; a job in the printer cannot be dropped.
do $$ declare r jsonb; begin
 r := ep.member('e5000000-0000-4000-8001-000000000002',format('select public.retry_print_job_v1(''e5000000-0000-4000-8000-000000000001'',%L,''admin_ui'')::text',(select id from ep.job where name='theke')))::jsonb;
 assert r->>'status'='pending' and r->>'queued'='true' and (select attempts||'/'||coalesce(last_error_code,'-') from public.print_jobs where id=(select id from ep.job where name='theke'))='0/-','retry '||r::text;
 assert ep.member('e5000000-0000-4000-8001-000000000002',format('select public.retry_print_job_v1(''e5000000-0000-4000-8000-000000000001'',%L)::text',(select id from ep.job where name='theke')))='ERR:22023','retry pending';
 assert ep.member('e5000000-0000-4000-8001-000000000003',format('select public.retry_print_job_v1(''e5000000-0000-4000-8000-000000000001'',%L)::text',(select id from ep.job where name='kitchen')))='ERR:42501','staff retry';
 -- A second kitchen ticket while one is open: the retry returns the open one.
 r := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.retry_print_job_v1(''e5000000-0000-4000-8000-000000000001'',%L)::text',
  (select id from public.print_jobs where receipt_type='kitchen' and order_id=ep.id('theke'))))::jsonb;
 assert r->>'queued'='true','retry expired kitchen ticket '||r::text;
 r := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.cancel_print_job_v1(''e5000000-0000-4000-8000-000000000001'',%L,''admin_ui'')::text',(select id from ep.job where name='theke')))::jsonb;
 assert r->>'status'='cancelled','cancel '||r::text;
 perform ep.svc(format('select public.claim_print_job_v1(%L)::text',(select id from ep.printer)));
 assert ep.member('e5000000-0000-4000-8001-000000000001',format('select public.cancel_print_job_v1(''e5000000-0000-4000-8000-000000000001'',%L)::text',
  (select id from public.print_jobs where receipt_type='kitchen' and order_id=ep.id('theke'))))='ERR:22023','cancel leased';
 assert ep.member('e5000000-0000-4000-8001-000000000005',format('select public.cancel_print_job_v1(''e5000000-0000-4000-8000-000000000002'',%L)::text',(select id from ep.job where name='theke')))='ERR:P0002','foreign cancel';
 assert (select string_agg(distinct action,',' order by action) from public.tenant_admin_audit_events where action like 'print_job.%')='print_job.cancelled,print_job.enqueued,print_job.retried','job audit';
 raise notice 'PASS E-10 retry of failed jobs (fresh attempts), cancel of waiting jobs; pending retry and leased cancel refused (22023), staff and foreign refused';
end $$;

-- E-11 disabling a printer: no login, no work, receipt types unassigned, waiting jobs cancelled, leased jobs failed
-- outcome_unknown (open slot free); enable again by upsert, then retry works.
do $$ declare r jsonb; begin
 perform ep.member('e5000000-0000-4000-8001-000000000001',format('select public.retry_print_job_v1(''e5000000-0000-4000-8000-000000000001'',%L)::text',(select id from ep.job where name='theke')));
 r := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.disable_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',%L,''admin_ui'')::text',(select id from ep.printer)))::jsonb;
 assert r->>'enabled'='false','disable '||r::text;
 assert ep.svc(format('select coalesce(public.sdp_printer_credentials_v1(%L)::text,''none'')',(select sdp_id from ep.printer)))='none','disabled printer logs in';
 assert ep.svc(format('select coalesce(public.claim_print_job_v1(%L)::text,''none'')',(select id from ep.printer)))='none','disabled printer gets work';
 assert not exists(select 1 from public.tenant_printer_assignments),'assignments left';
 assert (select status||'/'||last_error_code from public.print_jobs where id=(select id from ep.job where name='theke'))='cancelled/printer_disabled','waiting job';
 assert (select status||'/'||last_error_code from public.print_jobs where receipt_type='kitchen' and order_id=ep.id('theke'))='failed/outcome_unknown','leased job closed';
 assert not exists(select 1 from public.print_jobs where printer_id=(select id from ep.printer) and status in ('pending','leased')),'open slot free';
 assert ep.member('e5000000-0000-4000-8001-000000000001',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L)->>''status''',ep.id('online')))='no_printer','enqueue after disable';
 assert ep.member('e5000000-0000-4000-8001-000000000001',format('select public.assign_printer_receipt_type_v1(''e5000000-0000-4000-8000-000000000001'',''kitchen'',%L)::text',(select id from ep.printer)))='ERR:P0002','assign disabled';
 assert ep.member('e5000000-0000-4000-8001-000000000001',format('select public.enqueue_print_job_v1(''e5000000-0000-4000-8000-000000000001'',''test'',null,%L)::text',(select id from ep.printer)))='ERR:P0002','test on disabled';
 assert (select string_agg(action,',' order by created_at) from public.tenant_admin_audit_events where action in ('printer.disabled','printer.unassigned'))='printer.disabled,printer.unassigned','disable audit';
 r := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',%L,''Theke'',80,''tm_m30ii_h'',false,true,''admin_ui'')::text',(select id from ep.printer)))::jsonb;
 assert r->>'enabled'='true' and ep.svc(format('select public.sdp_printer_credentials_v1(%L)->>''password''',(select sdp_id from ep.printer)))=(select password from ep.printer),'enable again';
 r := ep.member('e5000000-0000-4000-8001-000000000001',format('select public.retry_print_job_v1(''e5000000-0000-4000-8000-000000000001'',%L)::text',
  (select id from public.print_jobs where receipt_type='kitchen' and order_id=ep.id('theke'))))::jsonb;
 assert r->>'queued'='true' and r->>'status'='pending','retry after re-enable '||r::text;
 raise notice 'PASS E-11 disable: no login and no work, receipt types unassigned, waiting cancelled, leased failed/outcome_unknown, open slot free; upsert enables again and retry works';
end $$;

-- E-12 a suspended tenant's printers cannot log in and nothing can be changed; the list stays readable.
do $$ begin
 update public.tenants set is_active=false where id='e5000000-0000-4000-8000-000000000001';
 assert ep.svc(format('select coalesce(public.sdp_printer_credentials_v1(%L)::text,''none'')',(select sdp_id from ep.printer)))='none','suspended login';
 assert ep.member('e5000000-0000-4000-8001-000000000001','select public.upsert_tenant_printer_v1(''e5000000-0000-4000-8000-000000000001'',null,''Küche'')::text')='ERR:42501','suspended write';
 assert ep.member('e5000000-0000-4000-8001-000000000001','select jsonb_array_length(public.list_tenant_printers_v1(''e5000000-0000-4000-8000-000000000001'')->''printers'')::text')='1','suspended list';
 update public.tenants set is_active=true where id='e5000000-0000-4000-8000-000000000001';
 raise notice 'PASS E-12 suspended tenant: no printer login, no changes, list readable';
end $$;

-- E-13 the SDP endpoint's rate limit: print_poll is a platform-wide action of consume_rate_limit_v1.
do $$ declare r jsonb; begin
 assert exists(select 1 from public.rate_limit_rules where tenant_id is null and action='print_poll' and subject='ip' and max_hits=1200 and window_seconds=600),'rule';
 r := ep.svc('select public.consume_rate_limit_v1(''print_poll'',''203.0.113.7'')::text')::jsonb;
 assert r->>'allowed'='true','poll '||r::text;
 assert ep.svc('select public.consume_rate_limit_v1(''invitation_accept'',''203.0.113.7'')->>''allowed''')='true','existing action';
 assert ep.svc('select public.consume_rate_limit_v1(''print_spam'',''203.0.113.7'')::text')='ERR:22023','unknown action';
 raise notice 'PASS E-13 print_poll rate limit: platform rule 1200 per 10 minutes, accepted by consume_rate_limit_v1';
end $$;
