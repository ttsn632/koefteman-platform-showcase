-- Z-Berichte aus HelloCash (202611131401_hellocash_z_reports.sql, docs/BELEGE.md "Z-Berichte aus HelloCash"). Runs after
-- 02_checks.sql on its own tenants: ad.t(4) "Z Four" (owner ad.u(6), staff ad.u(7), HelloCash connected), ad.t(5)
-- "Z Five" (owner ad.u(8), HelloCash connected), ad.t(6) "Z Six" (HelloCash not connected). Each block
-- raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

insert into public.tenants(id,name,slug,is_active) values
 (ad.t(4),'Z Four','z-four',true),(ad.t(5),'Z Five','z-five',true),(ad.t(6),'Z Six','z-six',true);
insert into auth.users(id,email,created_at) values
 (ad.u(6),'owner-four@example.invalid',now()),(ad.u(7),'staff-four@example.invalid',now()),(ad.u(8),'owner-five@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values (ad.t(4),ad.u(6),'owner'),(ad.t(4),ad.u(7),'staff'),(ad.t(5),ad.u(8),'owner');
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id) values
 (ad.t(4),'hellocash','connected','4711'),(ad.t(5),'hellocash','connected','4712'),(ad.t(6),'hellocash','not_connected',null);

create function ad.today() returns date language sql stable as $$ select (now() at time zone 'Europe/Berlin')::date $$;
create function ad.claim(p_date date default null) returns text language sql as $$
  select ad.svc(format('select public.claim_hellocash_z_reports_v1(%L)::text', coalesce(p_date, ad.today()))) $$;
-- What the Worker does per closing: the PDF into Storage, then record_hellocash_z_report_v1.
create function ad.zreport(p_tenant int, p_doc int, p_id bigint, p_number int, p_closed text default '2026-11-12T22:41:07Z', p_store boolean default true,
  p_report jsonb default null) returns text language plpgsql as $$
begin
  if p_store then perform ad.store(p_tenant, p_doc); end if;
  return ad.svc(format('select public.record_hellocash_z_report_v1(%L,%L,%L,%L,%L,2048,%L,%L)::text', ad.t(p_tenant),
    coalesce(p_report, jsonb_build_object('id', p_id, 'number', p_number, 'closedAt', p_closed, 'totalCents', 234560, 'vatCents', 20482)),
    ad.d(p_doc), ad.path(p_tenant, p_doc), 'Z-Bericht ' || p_number || '.pdf', ad.sha(p_doc),
    E'Z-Bericht Nr. ' || p_number || E'\nUmsatz brutto (nach Stornos): 2.345,60 €'));
end $$;
create function ad.zrun(p_tenant int, p_code text default null, p_retry boolean default false) returns text language sql as $$
  select ad.svc(format('select public.record_hellocash_z_report_run_v1(%L,%L,%L,%L)::text', ad.t(p_tenant), p_code,
    case when p_code is null then null else 'Grund ' || p_code end, p_retry)) $$;
create function ad.zsettings(p_actor int, p_tenant int) returns jsonb language sql as $$
  select (ad.member(ad.u(p_actor), format('select public.get_accounting_document_settings_v1(%L)::text', ad.t(p_tenant)))::jsonb) -> 'zReports' $$;

-- Z-01 grants: Worker RPCs service role only; the tables are read-only through RLS.
do $$ declare f text; t text; begin
 foreach f in array array['public.claim_hellocash_z_reports_v1(date,integer)',
  'public.record_hellocash_z_report_v1(uuid,jsonb,uuid,text,text,integer,text,text)','public.record_hellocash_z_report_run_v1(uuid,text,text,boolean)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 foreach t in array array['public.hellocash_z_reports','public.hellocash_z_report_settings'] loop
  assert not has_table_privilege('anon',t,'select'),'anon reads '||t;
  assert has_table_privilege('authenticated',t,'select') and not has_table_privilege('authenticated',t,'insert,update,delete'),'member writes '||t;
  assert not has_table_privilege('service_role',t,'select,insert,update,delete'),'service role touches '||t||' directly';
  assert (select relrowsecurity from pg_class where oid = t::regclass),'RLS off on '||t;
 end loop;
 assert not has_function_privilege('authenticated','public.accounting_document_settings_json(uuid)','execute'),'settings json is internal';
 raise notice 'PASS Z-01 grants: claim, record and run RPCs service role only; Z-Bericht tables read-only through RLS';
end $$;

-- Z-02 scheduling: each connected tenant is claimed at most once per Berlin day; a run that failed for a
-- passing reason is claimed again an hour later, one that needs a human only the next day.
do $$ declare v jsonb; begin
 v := ad.claim()::jsonb;
 assert (select array_agg(e ->> 'tenantId' order by e ->> 'tenantId') from jsonb_array_elements(v) e) = (select array_agg(x order by x) from unnest(array[ad.t(4)::text, ad.t(5)::text]) x),
  'the connected tenants, not the one without HelloCash: ' || v::text;
 v := (select e from jsonb_array_elements(v) e where e ->> 'tenantId' = ad.t(4)::text);
 assert v ->> 'tenantName' = 'Z Four' and v -> 'alertEmail' = 'null'::jsonb and v -> 'lastClosedAt' = 'null'::jsonb and v -> 'knownReportIds' = '[]'::jsonb, v::text;
 assert (select run_date from public.hellocash_z_report_settings where tenant_id = ad.t(4)) = ad.today(), 'run date stored';
 assert ad.claim() = '[]', 'a second tick of the same day claims nothing';
 assert ad.claim(ad.today() + 1) = 'ERR:22023:invalid_input', 'no run for a future day';
 assert ad.claim(ad.today() - 2) = 'ERR:22023:invalid_input', 'no run for an old day';
 assert ad.claim(ad.today() - 1) = '[]', 'yesterday (a tick around midnight) is done as well';
 -- A passing failure gives the day back, after an hour.
 assert ad.zrun(4, 'hellocash_unavailable', true) not like 'ERR%', 'record retry';
 assert (select run_date is null and last_error_code = 'hellocash_unavailable' and last_error = 'Grund hellocash_unavailable' from public.hellocash_z_report_settings where tenant_id = ad.t(4)), 'retry recorded';
 assert ad.claim() = '[]', 'not again within the hour';
 update public.hellocash_z_report_settings set checked_at = now() - interval '61 minutes' where tenant_id = ad.t(4);
 assert jsonb_array_length(ad.claim()::jsonb) = 1, 'claimed again an hour later';
 -- A failure that needs a human keeps the day.
 assert ad.zrun(4, 'hellocash_forbidden', false) not like 'ERR%', 'record failure';
 update public.hellocash_z_report_settings set checked_at = now() - interval '2 hours' where tenant_id = ad.t(4);
 assert ad.claim() = '[]', 'a missing scope waits for the next day';
 assert ad.zrun(4, 'Bad Code', false) = 'ERR:22023:invalid_input', 'error codes are codes';
 assert ad.zrun(4) not like 'ERR%', 'clean run';
 assert (select last_error_code is null and last_error is null and checked_at is not null
  from public.hellocash_z_report_settings where tenant_id = ad.t(4)), 'a clean run clears the error';
 -- A suspended tenant or a disconnected HelloCash is not claimed.
 update public.hellocash_z_report_settings set run_date = null where tenant_id = ad.t(4);
 update public.tenants set is_active = false where id = ad.t(4);
 assert ad.claim() = '[]', 'suspended';
 update public.tenants set is_active = true where id = ad.t(4);
 update public.tenant_integrations set status = 'error' where tenant_id = ad.t(4) and provider = 'hellocash';
 assert ad.claim() = '[]', 'token rejected';
 update public.tenant_integrations set status = 'connected' where tenant_id = ad.t(4) and provider = 'hellocash';
 assert jsonb_array_length(ad.claim()::jsonb) = 1, 'claimed once connected again';
 raise notice 'PASS Z-02 scheduling: one claim per tenant and Berlin day (inactive or disconnected skipped); passing failures retried after an hour, others the next day';
end $$;

-- Z-03 a closing becomes an approved Beleg; without a Lexware address it is not sent; each closing at most once.
do $$ declare v jsonb; d public.accounting_documents%rowtype; v_count int; begin
 assert public.accounting_receipt_email(ad.t(4)) is null, 'tenant four has no Lexware address yet';
 v := ad.zreport(4, 401, 9001, 123)::jsonb;
 assert v = jsonb_build_object('duplicate', false, 'documentId', ad.d(401), 'queued', false), v::text;
 d := ad.doc(401);
 assert d.source = 'hellocash' and d.status = 'approved' and d.approved_at is not null and d.document_type = 'receipt' and d.category = 'Tageseinnahmen'
  and d.supplier_name = 'Z Four' and d.invoice_number = 'Z-123' and d.document_date = '2026-11-12' and d.total_cents = 234560 and d.vat_cents = 20482
  and d.mime_type = 'application/pdf' and d.file_name = 'Z-Bericht 123.pdf' and not d.sensitive, row_to_json(d)::text;
 assert d.send_state is null and d.send_no = 0 and d.text_status = 'done' and d.text_content like 'Z-Bericht Nr. 123%' and d.text_source = 'pdf_text'
  and d.text_engine = 'hellocash' and d.extraction_status = 'none', 'not sent, text kept, never queued for the AI';
 assert ad.jobs(401) = '', 'no mail or AI job without a Lexware address: ' || ad.jobs(401);
 assert (select string_agg(action || ':' || source, ',' order by action) from public.tenant_admin_audit_events where target = ad.d(401)::text)
  = 'document.approved:sync,document.received:sync', 'stored and approved, audited as automatic';
 assert (select next ->> 'automatic' from public.tenant_admin_audit_events where target = ad.d(401)::text and action = 'document.approved') = 'true', 'automatic approval';
 -- The same closing again (a second Worker, a repeated run): nothing new.
 v := ad.zreport(4, 402, 9001, 123)::jsonb;
 assert v = jsonb_build_object('duplicate', true, 'documentId', ad.d(401)), v::text;
 assert (ad.doc(402)).id is null, 'no second document';
 select count(*) into v_count from public.accounting_documents where tenant_id = ad.t(4) and invoice_number = 'Z-123';
 assert v_count = 1, 'one Beleg for Z-Bon 123: ' || v_count;
 begin
  insert into public.hellocash_z_reports(tenant_id, report_id, report_number, closed_at, document_id) values (ad.t(4), 9001, 123, now(), ad.d(401));
  assert false, 'the unique key lets a closing in twice';
 exception when unique_violation then null;
 end;
 -- Same number after a number-sequence reset, but another HelloCash closing: its own Beleg.
 v := ad.zreport(4, 403, 9500, 123, '2026-11-13T22:00:00Z')::jsonb;
 assert not (v ->> 'duplicate')::boolean and (ad.doc(403)).document_date = '2026-11-13', v::text;
 -- The admin sees it, and that it waits for an address.
 v := ad.zsettings(6, 4);
 assert (v ->> 'available')::boolean and not v ? 'enabled' and (v ->> 'unsent')::int = 2 and v -> 'last' ->> 'number' = '123'
  and v -> 'last' ->> 'documentId' = ad.d(403)::text and v ->> 'checkedAt' is not null, v::text;
 -- Refused input never stores anything: figures missing, PDF not in Storage.
 assert ad.zreport(4, 404, 9600, 125, p_report => '{"id":9600,"number":125,"closedAt":"2026-11-13T22:00:00Z","vatCents":0}') = 'ERR:22023:invalid_input', 'total missing';
 assert ad.zreport(4, 405, 9601, 126, p_report => '{"id":"x","number":126,"closedAt":"2026-11-13T22:00:00Z","totalCents":1,"vatCents":0}') = 'ERR:22023:invalid_input', 'id';
 assert ad.zreport(4, 406, 9602, 127, p_store => false) = 'ERR:22023:invalid_file', 'the PDF must be in Storage first';
 assert not exists (select 1 from public.hellocash_z_reports where report_id in (9600, 9601, 9602)), 'nothing recorded';
 -- The next morning's claim names where to start and what is stored already.
 update public.hellocash_z_report_settings set run_date = ad.today() - 1 where tenant_id = ad.t(4);
 insert into public.tenant_alert_settings(tenant_id, alert_email) values (ad.t(4), 'chef@z-four.example');
 v := ad.claim()::jsonb -> 0;
 assert (v ->> 'lastClosedAt')::timestamptz = '2026-11-13T22:00:00Z' and v -> 'knownReportIds' @> '[9001, 9500]'
  and v ->> 'alertEmail' = 'chef@z-four.example', v::text;
 raise notice 'PASS Z-03 a closing becomes an approved Beleg (source hellocash, kind receipt, Tageseinnahmen, Z-<n>, Berlin date, cents, text) without a mail while no Lexware address is set, at most once per HelloCash closing (also when repeated), shown as unsent in the settings';
end $$;

-- Z-04 with a Lexware address the closing is queued for Lexware right away through the existing send path (job
-- document.mail, send 1); a closing stored while no address was set is sent once an owner asks.
do $$ declare v jsonb; d public.accounting_documents%rowtype; begin
 assert ad.settings(6, 4, '{"receiptEmail":"z-four@inbox.lexware.example"}') not like 'ERR%', 'address set';
 v := ad.zreport(4, 410, 9700, 128, '2026-11-14T22:00:00Z')::jsonb;
 assert (v ->> 'queued')::boolean and not (v ->> 'duplicate')::boolean, v::text;
 d := ad.doc(410);
 assert d.status = 'approved' and d.send_state = 'queued' and d.send_no = 1 and d.sent_no = 0, row_to_json(d)::text;
 assert ad.jobs(410) = 'lexware_office:document.mail:pending:1', 'mail job: ' || ad.jobs(410);
 assert exists (select 1 from public.tenant_admin_audit_events where target = ad.d(410)::text and action = 'document.send_requested' and source = 'sync'
  and next ->> 'to' = 'z-four@inbox.lexware.example'), 'send request audited';
 -- Delivered: recorded like any other Beleg; the same closing again sends nothing.
 assert ad.svc(format('select public.record_accounting_document_sent_v1(%L,%L,1,%L)::text', ad.t(4), ad.d(410), 'z-four@inbox.lexware.example')) not like 'ERR%', 'sent';
 assert (ad.doc(410)).status = 'sent', 'status sent';
 assert (ad.zreport(4, 411, 9700, 128, '2026-11-14T22:00:00Z')::jsonb ->> 'duplicate')::boolean, 'duplicate';
 assert ad.jobs(410) = 'lexware_office:document.mail:pending:1' and (ad.doc(410)).send_no = 1, 'no second send';
 -- The one stored without an address: "An Lexware senden" by the owner (staff may not).
 assert ad.member(ad.u(7), format('select public.send_accounting_document_v1(%L,%L,false,%L)::text', ad.t(4), ad.d(401), 'admin_ui')) like 'ERR:42501%', 'staff';
 assert ad.member(ad.u(6), format('select public.send_accounting_document_v1(%L,%L,false,%L)::text', ad.t(4), ad.d(401), 'admin_ui')) not like 'ERR%', 'owner sends';
 assert (ad.doc(401)).send_state = 'queued' and ad.jobs(401) = 'lexware_office:document.mail:pending:1', 'queued';
 assert (ad.zsettings(6, 4) ->> 'unsent')::int = 1, 'one still unsent (the closing after the reset)';
 raise notice 'PASS Z-04 with a Lexware address a closing is approved and queued for Lexware in one step (job document.mail, send 1, audited), sent once; one stored without an address is sent on the owner''s request';
end $$;

-- Z-05 who sees what: owners and admins of the tenant read the Z-Berichte; staff and other tenants do not. There is no
-- switch: the settings refuse a zReports key, and a tenant without HelloCash shows them as not available.
do $$ begin
 assert ad.member(ad.u(6), format('select count(*)::text from public.hellocash_z_reports where tenant_id = %L', ad.t(4))) = '3', 'owner reads';
 assert ad.member(ad.u(7), format('select count(*)::text from public.hellocash_z_reports where tenant_id = %L', ad.t(4))) = '0', 'staff reads nothing';
 assert ad.member(ad.u(8), format('select count(*)::text from public.hellocash_z_reports where tenant_id = %L', ad.t(4))) = '0', 'other owner reads nothing';
 assert ad.member(ad.u(8), format('select count(*)::text from public.hellocash_z_report_settings where tenant_id = %L', ad.t(4))) = '0', 'other owner settings';
 assert ad.member(ad.u(6), format('select count(*)::text from public.hellocash_z_report_settings where tenant_id = %L', ad.t(4))) = '1', 'owner settings';
 assert ad.member(ad.u(7), format('select public.get_accounting_document_settings_v1(%L)::text', ad.t(4))) like 'ERR:42501%', 'staff settings';
 assert ad.settings(6, 4, '{"zReports":false}') = 'ERR:22023:invalid_settings', 'no switch';
 assert not ((public.accounting_document_settings_json(ad.t(6)) -> 'zReports' ->> 'available')::boolean), 'not available without HelloCash';
 raise notice 'PASS Z-05 owners and admins read the Z-Berichte (RLS, settings), staff and other tenants do not; no switch, not available without HelloCash';
end $$;
