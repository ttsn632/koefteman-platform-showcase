-- Belege sequential SQL checks. Each block raises on failure and prints PASS on success.
-- Ids (01_fixtures.sql): ad.t(1..3) tenants one, two, three; ad.u(1) owner one, ad.u(2) admin one, ad.u(3) staff one,
-- ad.u(4) owner two, ad.u(5) owner three; ad.d(n) documents.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- B-01 grants: Worker RPCs service-role only, member RPCs authenticated only, internal helpers nobody, tables read-only
-- through RLS, the bucket private and closed to member writes.
do $$ declare f text; t text; begin
 foreach f in array array[
  'public.register_accounting_document_v1(uuid,uuid,uuid,text,text,text,integer,text,jsonb,text,boolean,boolean,text)','public.accounting_inbound_route_v1(text)',
  'public.receive_accounting_document_v1(uuid,uuid,text,text,text,integer,text,jsonb,jsonb,boolean,boolean)','public.accounting_document_job_context_v1(uuid,uuid)',
  'public.record_accounting_document_sent_v1(uuid,uuid,integer,text)','public.record_accounting_document_send_failed_v1(uuid,uuid,integer,text,boolean)',
  'public.record_accounting_document_extraction_v1(uuid,uuid,text,jsonb,text,integer,text,text)','public.save_tenant_integration_v1(uuid,uuid,text,text,text,jsonb,text,text)',
  'public.queue_waiting_accounting_documents_v1(integer)','public.knowledge_subject_v1(uuid,text,uuid)','public.knowledge_subjects_v1(text,uuid,uuid,integer)',
  'public.record_accounting_document_mail_v1(uuid,text,jsonb,uuid[],uuid,text)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 foreach f in array array['public.list_accounting_documents_v1(uuid,text,integer,timestamptz,uuid)','public.get_accounting_document_v1(uuid,uuid)',
  'public.set_accounting_document_text_v1(uuid,uuid,text,integer,text,text,text,text)',
  'public.accounting_documents_attention_v1(uuid)','public.update_accounting_document_v1(uuid,uuid,jsonb,text)',
  'public.approve_accounting_document_v1(uuid,uuid,boolean,boolean,text)','public.reject_accounting_document_v1(uuid,uuid,text,text)',
  'public.reopen_accounting_document_v1(uuid,uuid,text)','public.send_accounting_document_v1(uuid,uuid,boolean,text)',
  'public.request_accounting_document_extraction_v1(uuid,uuid,text)','public.get_accounting_document_settings_v1(uuid)',
  'public.set_accounting_document_settings_v1(uuid,jsonb,text)','public.list_accounting_document_mails_v1(uuid,integer,timestamptz,uuid)',
  'public.get_accounting_document_mail_v1(uuid,uuid)','public.set_accounting_document_mail_sensitive_v1(uuid,uuid,text)'] loop
  assert not has_function_privilege('anon',f,'execute') and has_function_privilege('authenticated',f,'execute'),'member RPC grants '||f;
 end loop;
 foreach f in array array['public.accounting_document_hints(public.accounting_documents)','public.accounting_document_json(public.accounting_documents,boolean)',
  'public.accounting_document_insert(uuid,uuid,text,text,text,text,integer,text,jsonb,uuid,jsonb,boolean,boolean,text)','public.accounting_receipt_email(uuid)',
  'public.accounting_document_queue_send(public.accounting_documents,public.user_role,text,boolean)','public.accounting_apply_suggestions(uuid)',
  'public.accounting_new_local_part(uuid)','public.accounting_document_duplicates(public.accounting_documents)',
  'public.accounting_clean_text(text)','public.accounting_document_not_indexable(public.accounting_documents)',
  'public.accounting_documents_knowledge_event()','public.accounting_documents_text_meta()',
  'public.accounting_document_mail_json(public.accounting_document_mails,boolean)','public.accounting_document_mail_audit(public.accounting_document_mails,uuid,public.user_role,text,text,jsonb)',
  'public.accounting_document_mail_for_update(uuid,uuid)','public.accounting_documents_mail_sensitive()'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'internal function callable '||f;
 end loop;
 foreach t in array array['public.accounting_documents','public.accounting_document_settings','public.accounting_document_mails'] loop
  assert not has_table_privilege('anon',t,'select,insert,update,delete,truncate'),'anon on '||t;
  assert has_table_privilege('authenticated',t,'select') and not has_table_privilege('authenticated',t,'insert,update,delete,truncate'),'authenticated on '||t;
  assert not has_table_privilege('service_role',t,'select,insert,update,delete,truncate'),'service_role table grant on '||t;
 end loop;
 assert (select not public and file_size_limit = 10485760 and allowed_mime_types @> array['application/pdf','image/jpeg'] and not allowed_mime_types && array['image/svg+xml','text/html']
  from storage.buckets where id = 'accounting-documents'),'bucket';
 assert (select string_agg(cmd, ',') from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'accounting_documents%') = 'SELECT',
  'only a select policy on the bucket';
 raise notice 'PASS B-01 grants: Worker RPCs service-role only, member RPCs authenticated only, helpers internal, tables read-only via RLS, private bucket without member writes';
end $$;

-- B-02 uploads: an owner or admin registers a stored original (audited, to be checked); staff, another tenant, a missing
-- or mismatching object and a foreign path are refused.
do $$ declare v text; begin
 v := ad.upload(1, 1, 1, 1);
 assert v::jsonb ->> 'status' = 'review' and v::jsonb ->> 'source' = 'upload' and v::jsonb ->> 'extractionStatus' = 'none', v;
 assert v::jsonb ->> 'createdBy' = 'owner-one@example.invalid', v;
 assert ad.upload(2, 1, 2, 2, p_type => null) not like 'ERR%', 'admin upload';
 assert ad.upload(3, 1, 3, 3) like 'ERR:42501%', 'staff upload';
 assert ad.upload(4, 1, 4, 4) like 'ERR:42501%', 'owner of another tenant';
 v := ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L)::text', ad.u(1), ad.t(1), ad.d(5), ad.path(1,5),
  'x.pdf', 'application/pdf', ad.sha(5), 'admin_ui'));
 assert v = 'ERR:22023:invalid_file', 'object missing: '||v;
 perform ad.store(1, 6, 'image/png', 'png');
 v := ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L)::text', ad.u(1), ad.t(1), ad.d(6), ad.path(1,6,'png'),
  'x.pdf', 'application/pdf', ad.sha(6), 'admin_ui'));
 assert v = 'ERR:22023:invalid_file', 'type mismatch: '||v;
 perform ad.store(2, 7);
 v := ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L)::text', ad.u(1), ad.t(1), ad.d(7), ad.path(2,7),
  'x.pdf', 'application/pdf', ad.sha(7), 'admin_ui'));
 assert v = 'ERR:22023:invalid_file', 'other tenant''s folder: '||v;
 assert (select count(*) from public.accounting_documents) = 2, 'documents';
 assert (select string_agg(action, ',' order by created_at) from public.tenant_admin_audit_events where target = ad.d(1)::text) = 'document.uploaded', 'audit';
 raise notice 'PASS B-02 uploads: owner/admin register a stored original (audited), staff, other tenants, missing or mismatching objects refused';
end $$;

-- B-03 reading: owners and admins of the tenant only (list, detail, RLS); staff and other tenants see nothing.
do $$ declare v text; begin
 v := ad.call(2, format('select public.list_accounting_documents_v1(%L)::text', ad.t(1)));
 assert jsonb_array_length(v::jsonb -> 'documents') = 2 and (v::jsonb #>> '{counts,review}')::int = 2, v;
 assert ad.call(3, format('select public.list_accounting_documents_v1(%L)::text', ad.t(1))) like 'ERR:42501%', 'staff list';
 assert ad.call(4, format('select public.get_accounting_document_v1(%L,%L)::text', ad.t(1), ad.d(1))) like 'ERR:42501%', 'other tenant detail';
 assert ad.call(4, format('select public.get_accounting_document_v1(%L,%L)::text', ad.t(2), ad.d(1))) = 'ERR:P0002:document_not_found', 'cross-tenant id';
 assert ad.call(3, 'select count(*)::text from public.accounting_documents') = '0', 'staff RLS';
 assert ad.call(4, 'select count(*)::text from public.accounting_documents') = '0', 'other tenant RLS';
 assert ad.call(1, 'select count(*)::text from public.accounting_documents') = '2', 'owner RLS';
 assert ad.run('anon', null, format('select public.list_accounting_documents_v1(%L)::text', ad.t(1))) like 'ERR:42501%', 'anon';
 assert ad.call(1, format('select public.list_accounting_documents_v1(%L,%L)::text', ad.t(1), 'bogus')) like 'ERR:22023%', 'filter';
 raise notice 'PASS B-03 reading: owners/admins of the tenant only; staff, other tenants and anon see nothing';
end $$;

-- B-04 corrections and plausibility hints: fields change only while "zu prüfen", input is validated, hints name missing
-- fields, an unusual VAT rate, a date in the future, and the change is audited.
do $$ declare v text; begin
 assert ad.hints(1) = 'missing_fields,type_missing', ad.hints(1);
 v := ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(1),
  '{"supplierName":"Metro AG","invoiceNumber":"R-100","documentDate":"2026-10-01","totalCents":11900,"vatCents":1900,"category":"Wareneinkauf","documentType":"invoice"}', 'admin_ui'));
 assert v::jsonb ->> 'supplierName' = 'Metro AG' and (v::jsonb ->> 'totalCents')::int = 11900 and v::jsonb ->> 'editedAt' is not null, v;
 assert ad.hints(1) = '', 'a plausible document has no hints: '||ad.hints(1);
 v := ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(1), '{"vatCents":500,"documentDate":"2099-01-01"}', 'admin_ui'));
 assert v like 'ERR:22023:invalid_fields', 'date too far: '||v;
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(1), jsonb_build_object('vatCents',500,'documentDate',(current_date+10)::text), 'admin_ui'));
 assert ad.hints(1) = 'date_future,vat_rate_unusual', ad.hints(1);
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(1), '{"vatCents":1200,"documentDate":"2026-10-01"}', 'admin_ui'));
 assert ad.hints(1) = 'vat_rate_mixed', ad.hints(1);
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(1), '{"vatCents":1900}', 'admin_ui'));
 foreach v in array array['{"totalCents":"12"}','{"totalCents":1.5}','{"documentDate":"2026-13-45"}','{"currency":"euro"}','{"documentType":"bill"}','{"color":"red"}'] loop
  assert ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(1), v, 'admin_ui')) = 'ERR:22023:invalid_fields', 'accepted '||v;
 end loop;
 assert ad.call(3, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(1), '{"note":"x"}', 'admin_ui')) like 'ERR:42501%', 'staff edit';
 assert (select count(*) from public.tenant_admin_audit_events where target = ad.d(1)::text and action = 'document.updated') = 4, 'edits audited';
 raise notice 'PASS B-04 corrections: validated, audited, hints for missing fields, unusual or mixed VAT and future dates';
end $$;

-- B-05 duplicates: the same file and the same supplier with the same number are flagged and block the approval until
-- a human confirms; rejected documents do not count.
do $$ declare v text; begin
 perform ad.upload(1, 1, 10, 1);
 assert ad.hints(10) like 'duplicate_file%', ad.hints(10);
 v := ad.call(1, format('select public.get_accounting_document_v1(%L,%L)::text', ad.t(1), ad.d(10)));
 assert v::jsonb #>> '{duplicates,0,id}' = ad.d(1)::text and v::jsonb #>> '{duplicates,0,reason}' = 'same_file', v;
 assert ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,false,false,%L)::text', ad.t(1), ad.d(10), 'admin_ui')) = 'ERR:55000:duplicate', 'duplicate approved';
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(2), '{"supplierName":"METRO-AG","invoiceNumber":"r-100"}', 'admin_ui'));
 assert ad.hints(2) like 'duplicate_invoice%', ad.hints(2);
 perform ad.call(1, format('select public.reject_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(10), 'Doppelt hochgeladen', 'admin_ui'));
 assert ad.hints(1) = 'duplicate_invoice' and ad.hints(10) like 'duplicate_file%', 'rejected copies do not count for others: '||ad.hints(1);
 v := ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,false,true,%L)::text', ad.t(1), ad.d(2), 'admin_ui'));
 assert v::jsonb ->> 'status' = 'approved', v;
 assert (select next ->> 'ignored_duplicate' from public.tenant_admin_audit_events where target = ad.d(2)::text and action = 'document.approved') = 'true', 'confirmation audited';
 raise notice 'PASS B-05 duplicates: same file and same supplier/number flagged, approval needs confirmation (audited), rejected copies ignored';
end $$;

-- B-06 settings: owners and admins set the receipt address (validated, audited, integration connected), the inbound
-- address needs an allowed sender and keeps its local part; staff and other tenants cannot.
do $$ declare v text; v_old text; begin
 v := ad.call(1, format('select public.get_accounting_document_settings_v1(%L)::text', ad.t(1)));
 assert v::jsonb ->> 'receiptEmail' is null and not (v::jsonb ->> 'sendingEnabled')::boolean and v::jsonb -> 'inbound' = 'null'::jsonb, v;
 assert ad.settings(1, 1, '{"receiptEmail":"kein-adresse"}') = 'ERR:22023:invalid_email', 'invalid address';
 assert ad.settings(1, 1, '{"unknown":1}') = 'ERR:22023:invalid_settings', 'unknown key';
 assert ad.settings(3, 1, '{"receiptEmail":"belege@example.invalid"}') like 'ERR:42501%', 'staff';
 assert ad.settings(4, 1, '{"receiptEmail":"belege@example.invalid"}') like 'ERR:42501%', 'other tenant';
 assert ad.settings(1, 1, '{"inboundEnabled":true}') = 'ERR:22023:senders_required', 'inbound without senders';
 assert ad.settings(1, 1, '{"inboundSenders":["kein sender"]}') = 'ERR:22023:invalid_senders', 'bad sender';
 v := ad.settings(1, 1, '{"inboundSenders":["Inhaber@Example.invalid","@lieferant.example"],"inboundEnabled":true}');
 assert (v::jsonb #>> '{inbound,enabled}')::boolean and v::jsonb #>> '{inbound,senders}' = '["@lieferant.example", "inhaber@example.invalid"]', v;
 v_old := v::jsonb #>> '{inbound,localPart}';
 assert v_old ~ '^belege-one-[0-9a-f]{12}$', v_old;
 assert ad.settings(2, 1, '{"renewInboundAddress":true}') = 'ERR:22023:invalid_settings', 'renewal is not a setting';
 v := ad.settings(2, 1, '{"inboundSenders":["inhaber@example.invalid","@lieferant.example","@neu.example"]}');
 assert v::jsonb #>> '{inbound,localPart}' = v_old and jsonb_array_length(v::jsonb #> '{inbound,senders}') = 3, v;
 assert ad.svc(format('select public.accounting_inbound_route_v1(%L)::text', v_old))::jsonb ->> 'tenantId' = ad.t(1)::text, 'route';
 assert (select count(*) from public.tenant_admin_audit_events where tenant_id = ad.t(1) and action = 'document_settings.updated') = 2, 'settings audited';
 raise notice 'PASS B-06 settings: validated, audited, inbound address needs a sender and keeps its local part, staff/other tenants refused';
end $$;

-- B-07 sending: without a receipt address nothing can be sent (clear refusal); with one, approve-and-send queues exactly
-- one mail job; a second send while queued and a reopen are refused; removing the target stops the send (job
-- cancelled, document failed and audited) and a send after a new address is set goes out once.
do $$ declare v text; v_jobs jsonb; begin
 assert ad.call(1, format('select public.send_accounting_document_v1(%L,%L,false,%L)::text', ad.t(1), ad.d(2), 'admin_ui')) = 'ERR:55000:not_sendable', 'send without a kind';
 perform ad.call(1, format('select public.reopen_accounting_document_v1(%L,%L,%L)', ad.t(1), ad.d(2), 'admin_ui'));
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(2), '{"documentType":"credit_note"}', 'admin_ui'));
 perform ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,false,true,%L)', ad.t(1), ad.d(2), 'admin_ui'));
 assert ad.call(1, format('select public.send_accounting_document_v1(%L,%L,false,%L)::text', ad.t(1), ad.d(2), 'admin_ui')) = 'ERR:55000:target_missing', 'send without address';
 assert ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,true,false,%L)::text', ad.t(1), ad.d(1), 'admin_ui')) = 'ERR:55000:target_missing', 'approve+send without address';
 assert (ad.doc(1)).status = 'review', 'refused approval left the document unchanged';
 v := ad.settings(1, 1, '{"receiptEmail":"Belege@Lexware.example"}');
 assert v::jsonb ->> 'receiptEmail' = 'belege@lexware.example' and (v::jsonb ->> 'sendingEnabled')::boolean, v;
 assert (select status from public.tenant_integrations where tenant_id = ad.t(1) and provider = 'lexware_office') = 'connected', 'integration connected';
 v := ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,true,true,%L)::text', ad.t(1), ad.d(1), 'admin_ui'));
 assert v::jsonb ->> 'status' = 'approved' and v::jsonb ->> 'sendState' = 'queued' and (v::jsonb ->> 'sendNo')::int = 1, v;
 assert ad.jobs(1) = 'lexware_office:document.mail:pending:1', ad.jobs(1);
 assert ad.call(1, format('select public.send_accounting_document_v1(%L,%L,true,%L)::text', ad.t(1), ad.d(1), 'admin_ui')) = 'ERR:55000:send_pending', 'second send while queued';
 assert ad.call(1, format('select public.reopen_accounting_document_v1(%L,%L,%L)::text', ad.t(1), ad.d(1), 'admin_ui')) = 'ERR:55000:send_pending', 'reopen while queued';
 assert ad.jobs(1) = 'lexware_office:document.mail:pending:1', 'still one job';
 -- The address removed: the send stops instead of waiting, nothing stays queued.
 perform ad.settings(1, 1, '{"receiptEmail":null}');
 assert (ad.doc(1)).send_state = 'failed' and (ad.doc(1)).send_error like '%Belege-Adresse%' and (ad.doc(1)).status = 'approved', 'send not stopped';
 assert ad.jobs(1) = 'lexware_office:document.mail:cancelled:1', ad.jobs(1);
 assert exists (select 1 from public.integration_sync_events where subject_id = ad.d(1) and outcome = 'cancelled' and error_code = 'target_missing'), 'cancellation not in the history';
 assert (select next ->> 'reason' from public.tenant_admin_audit_events where target = ad.d(1)::text and action = 'document.send_stopped') = 'target_missing', 'stop not audited';
 assert ad.call(1, format('select public.send_accounting_document_v1(%L,%L,false,%L)::text', ad.t(1), ad.d(1), 'admin_ui')) = 'ERR:55000:target_missing', 'retry without address';
 perform ad.settings(1, 1, '{"receiptEmail":"belege@lexware.example"}');
 v := ad.call(1, format('select public.send_accounting_document_v1(%L,%L,false,%L)::text', ad.t(1), ad.d(1), 'admin_ui'));
 assert v::jsonb ->> 'sendState' = 'queued' and v::jsonb ->> 'sendError' is null and (v::jsonb ->> 'sendNo')::int = 2, v;
 v_jobs := ad.svc(format('select public.claim_integration_jobs_v1(%L,10,120,%L)::text', 'lexware_office', ad.t(1)))::jsonb;
 assert jsonb_array_length(v_jobs) = 1 and v_jobs #>> '{0,subjectId}' = ad.d(1)::text and v_jobs #>> '{0,payload,sendNo}' = '2', v_jobs::text;
 v := ad.svc(format('select public.accounting_document_job_context_v1(%L,%L)::text', ad.t(1), ad.d(1)));
 assert v::jsonb ->> 'receiptEmail' = 'belege@lexware.example' and v::jsonb #>> '{document,path}' = ad.path(1,1) and v::jsonb ->> 'tenantName' = 'Belege One', v;
 -- The address removed while this job runs: a temporary failure reported afterwards does not queue the stopped send
 -- again; the mail still going out marks the document sent.
 perform ad.settings(1, 1, '{"receiptEmail":null}');
 assert (ad.doc(1)).send_state = 'failed', 'running send not stopped';
 v := ad.svc(format('select public.record_accounting_document_send_failed_v1(%L,%L,2,%L,false)::text', ad.t(1), ad.d(1), 'Resend nicht erreichbar'));
 assert v::jsonb ->> 'sendState' = 'failed' and v::jsonb ->> 'sendError' like '%Belege-Adresse%', 'stopped send queued again: '||v;
 -- Delivered.
 v := ad.svc(format('select public.record_accounting_document_sent_v1(%L,%L,2,%L)::text', ad.t(1), ad.d(1), 'belege@lexware.example'));
 assert v::jsonb ->> 'status' = 'sent' and v::jsonb ->> 'sendState' is null and (v::jsonb ->> 'sentNo')::int = 2 and v::jsonb ->> 'sentTo' = 'belege@lexware.example', v;
 perform ad.svc(format('select public.finish_integration_job_v1(%L,%L,%L)', v_jobs #>> '{0,id}', v_jobs #>> '{0,leaseToken}', 'succeeded'));
 perform ad.settings(1, 1, '{"receiptEmail":"belege@lexware.example"}');
 raise notice 'PASS B-07 sending: refused without receipt address, approve+send queues one job, no second send or reopen while queued, removing the target stops the send (a late temporary failure keeps it stopped), retried once an address is set, delivered once';
end $$;

-- B-08 no double sending: a sent document is sent again only on explicit request (new send number, new job); a
-- delivery report for an old send number does not touch the new one.
do $$ declare v text; begin
 assert ad.call(1, format('select public.send_accounting_document_v1(%L,%L,false,%L)::text', ad.t(1), ad.d(1), 'admin_ui')) = 'ERR:55000:already_sent', 'resent without asking';
 v := ad.call(2, format('select public.send_accounting_document_v1(%L,%L,true,%L)::text', ad.t(1), ad.d(1), 'admin_ui'));
 assert v::jsonb ->> 'status' = 'sent' and v::jsonb ->> 'sendState' = 'queued' and (v::jsonb ->> 'sendNo')::int = 3, v;
 assert ad.jobs(1) = 'lexware_office:document.mail:cancelled:1,lexware_office:document.mail:succeeded:2,lexware_office:document.mail:pending:3', ad.jobs(1);
 assert (select count(*) from public.tenant_admin_audit_events where target = ad.d(1)::text and action = 'document.resend_requested') = 1, 'resend audited';
 v := ad.svc(format('select public.record_accounting_document_send_failed_v1(%L,%L,1,%L,true)::text', ad.t(1), ad.d(1), 'old'));
 assert v::jsonb ->> 'sendState' = 'queued' and v::jsonb ->> 'sendError' is null, 'stale failure applied: '||v;
 v := ad.svc(format('select public.record_accounting_document_send_failed_v1(%L,%L,3,%L,false)::text', ad.t(1), ad.d(1), 'Resend nicht erreichbar'));
 assert v::jsonb ->> 'sendState' = 'queued' and v::jsonb ->> 'sendError' = 'Resend nicht erreichbar', v;
 v := ad.svc(format('select public.record_accounting_document_send_failed_v1(%L,%L,3,%L,true)::text', ad.t(1), ad.d(1), 'Adresse abgelehnt'));
 assert v::jsonb ->> 'sendState' = 'failed' and v::jsonb ->> 'status' = 'sent', v;
 assert ad.call(1, format('select public.accounting_documents_attention_v1(%L)::text', ad.t(1)))::jsonb = '{"review":0,"failed":1}'::jsonb,
  ad.call(1, format('select public.accounting_documents_attention_v1(%L)::text', ad.t(1)));
 assert ad.call(1, format('select public.send_accounting_document_v1(%L,%L,false,%L)::text', ad.t(1), ad.d(1), 'admin_ui')) = 'ERR:55000:already_sent', 'a stopped resend still needs the explicit request';
 v := ad.call(1, format('select public.send_accounting_document_v1(%L,%L,true,%L)::text', ad.t(1), ad.d(1), 'admin_ui'));
 assert (v::jsonb ->> 'sendNo')::int = 4 and v::jsonb ->> 'sendState' = 'queued', v;
 assert ad.svc(format('select public.record_accounting_document_sent_v1(%L,%L,5,%L)::text', ad.t(1), ad.d(1), 'x@example.invalid')) like 'ERR:22023%', 'unknown send number';
 raise notice 'PASS B-08 no double sending: resend only on explicit request with a new send number; stale reports ignored; stopped sends surface as failed';
end $$;

-- B-09 reject and reopen: rejection keeps the reason (audited), reopen brings approved or rejected documents back.
do $$ declare v text; begin
 assert (ad.doc(10)).status = 'rejected' and (ad.doc(10)).reject_reason = 'Doppelt hochgeladen', 'rejected with reason';
 assert ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,false,true,%L)::text', ad.t(1), ad.d(10), 'admin_ui')) = 'ERR:55000:invalid_status', 'approve rejected';
 v := ad.call(1, format('select public.reopen_accounting_document_v1(%L,%L,%L)::text', ad.t(1), ad.d(10), 'admin_ui'));
 assert v::jsonb ->> 'status' = 'review' and v::jsonb ->> 'rejectReason' is null, v;
 v := ad.call(1, format('select public.reopen_accounting_document_v1(%L,%L,%L)::text', ad.t(1), ad.d(2), 'admin_ui'));
 assert v::jsonb ->> 'status' = 'review', v;
 assert ad.call(1, format('select public.reopen_accounting_document_v1(%L,%L,%L)::text', ad.t(1), ad.d(1), 'admin_ui')) = 'ERR:55000:invalid_status', 'reopen sent';
 v := ad.call(1, format('select public.get_accounting_document_v1(%L,%L)::text', ad.t(1), ad.d(10)));
 assert (select string_agg(e ->> 'action', ',' order by e ->> 'at') from jsonb_array_elements(v::jsonb -> 'history') e) = 'document.uploaded,document.rejected,document.reopened', v;
 raise notice 'PASS B-09 reject/reopen: reason kept and audited, approved/rejected back to review, sent documents stay sent; history shown';
end $$;

-- B-10 AI extraction: opt-in per tenant; new PDFs and photos queue one extraction job; suggestions fill only empty fields
-- of an unedited document; bad suggestion values are dropped; an e-invoice XML brings its fields along.
do $$ declare v text; begin
 perform ad.upload(1, 1, 20, 20);
 assert (ad.doc(20)).extraction_status = 'none' and ad.jobs(20) = '', 'no AI without opt-in';
 assert ad.call(1, format('select public.request_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(20), 'admin_ui')) = 'ERR:55000:ai_disabled', 'request without opt-in';
 perform ad.settings(1, 1, '{"aiExtraction":true}');
 perform ad.upload(1, 1, 21, 21, 'image/jpeg', 'jpg');
 assert (ad.doc(21)).extraction_status = 'pending' and ad.jobs(21) = 'document_ai:document.extract:pending:-', ad.jobs(21);
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(21), 'done',
  '{"supplierName":"Bäckerei Schmidt","documentDate":"2026-10-12","totalCents":2140,"vatCents":140,"vatRates":[7],"category":"Wareneinkauf","documentType":"receipt","confidence":0.92,"currency":"EUR","provider":"anthropic","model":"claude-opus-5-5","evil":"<script>","invoiceNumber":42}'));
 assert v::jsonb ->> 'supplierName' = 'Bäckerei Schmidt' and (v::jsonb ->> 'totalCents')::int = 2140 and v::jsonb ->> 'documentType' = 'receipt' and v::jsonb ->> 'extractionStatus' = 'done', v;
 assert not (v::jsonb -> 'extraction' ? 'evil') and not (v::jsonb -> 'extraction' ? 'invoiceNumber') and v::jsonb #>> '{extraction,model}' = 'claude-opus-5-5', v;
 -- A human corrected the document: a later extraction keeps the human's values.
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(21), '{"supplierName":"Schmidt GmbH","totalCents":null}', 'admin_ui'));
 v := ad.call(1, format('select public.request_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(21), 'admin_ui'));
 assert v::jsonb ->> 'extractionStatus' = 'pending', v;
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(21), 'done', '{"supplierName":"Andere AG","totalCents":9999}'));
 assert v::jsonb ->> 'supplierName' = 'Schmidt GmbH' and v::jsonb ->> 'totalCents' is null and v::jsonb #>> '{extraction,supplierName}' = 'Andere AG', v;
 perform ad.call(1, format('select public.request_accounting_document_extraction_v1(%L,%L,%L)', ad.t(1), ad.d(21), 'admin_ui'));
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(21), 'failed'));
 assert v::jsonb ->> 'extractionStatus' = 'failed' and v::jsonb #>> '{extraction,supplierName}' = 'Andere AG', 'failure keeps the last suggestions';
 -- An XML e-invoice: fields come along, no AI job.
 v := ad.upload(1, 1, 22, 22, 'application/xml', 'xml', '{"supplierName":"Strom AG","invoiceNumber":"E-7","documentDate":"2026-09-30","totalCents":5950,"vatCents":950,"provider":"einvoice"}');
 assert v::jsonb ->> 'supplierName' = 'Strom AG' and v::jsonb ->> 'invoiceNumber' = 'E-7' and v::jsonb ->> 'extractionStatus' = 'done' and ad.jobs(22) = '', v;
 -- A date that does not exist is dropped, from the AI and from an e-invoice alike; the rest still comes along.
 perform ad.upload(1, 1, 23, 23, 'image/jpeg', 'jpg');
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(23), 'done', '{"documentDate":"2026-02-30","totalCents":500}'));
 assert v::jsonb ->> 'documentDate' is null and not (v::jsonb -> 'extraction' ? 'documentDate') and (v::jsonb ->> 'totalCents')::int = 500
  and v::jsonb ->> 'extractionStatus' = 'done', v;
 v := ad.upload(1, 1, 24, 24, 'application/xml', 'xml', '{"supplierName":"Wasser AG","documentDate":"2026-04-31","provider":"einvoice"}');
 assert v::jsonb ->> 'supplierName' = 'Wasser AG' and v::jsonb ->> 'documentDate' is null, v;
 -- A document that leaves "zu prüfen" before its extraction ran is no longer waiting for it.
 perform ad.upload(1, 1, 25, 25, 'image/jpeg', 'jpg');
 perform ad.upload(1, 1, 26, 26, 'image/jpeg', 'jpg');
 assert (ad.doc(25)).extraction_status = 'pending' and (ad.doc(26)).extraction_status = 'pending', 'pending before the decision';
 v := ad.call(1, format('select public.reject_accounting_document_v1(%L,%L,null,%L)::text', ad.t(1), ad.d(25), 'admin_ui'));
 assert v::jsonb ->> 'status' = 'rejected' and v::jsonb ->> 'extractionStatus' = 'none', v;
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(26), '{"documentType":"letter"}', 'admin_ui'));
 v := ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,false,false,%L)::text', ad.t(1), ad.d(26), 'admin_ui'));
 assert v::jsonb ->> 'status' = 'approved' and v::jsonb ->> 'extractionStatus' = 'none', v;
 v := ad.call(1, format('select public.reopen_accounting_document_v1(%L,%L,%L)::text', ad.t(1), ad.d(26), 'admin_ui'));
 assert v::jsonb ->> 'status' = 'review' and v::jsonb ->> 'extractionStatus' = 'none', v;
 -- Switching the AI off ends every open extraction of the tenant at once: nothing stays pending, no job waits.
 perform ad.upload(1, 1, 27, 27, 'image/jpeg', 'jpg');
 assert (ad.doc(27)).extraction_status = 'pending' and ad.jobs(27) = 'document_ai:document.extract:pending:-', ad.jobs(27);
 v := ad.settings(1, 1, '{"aiExtraction":false}');
 assert not (v::jsonb ->> 'aiExtraction')::boolean, v;
 assert (ad.doc(27)).extraction_status = 'none' and ad.jobs(27) = 'document_ai:document.extract:cancelled:-', ad.jobs(27);
 assert not exists (select 1 from public.accounting_documents where tenant_id = ad.t(1) and extraction_status = 'pending'), 'a document still pending';
 assert not exists (select 1 from public.integration_jobs where tenant_id = ad.t(1) and kind = 'document.extract' and status in ('pending','held')), 'an extraction job still open';
 assert exists (select 1 from public.integration_sync_events where subject_id = ad.d(27) and outcome = 'cancelled' and error_code = 'ai_disabled'), 'cancellation not in the history';
 perform ad.settings(1, 1, '{"aiExtraction":true}');
 raise notice 'PASS B-10 AI extraction: switching it off ends open extractions; opt-in, one job per new PDF/photo, suggestions only fill empty fields of unedited documents, bad values and impossible dates dropped, e-invoice fields without AI, no extraction left pending after approve/reject';
end $$;

-- B-11 inbound mail: only an enabled address of an active tenant takes documents; a redelivery adds nothing; at most
-- 100 inbound documents per tenant and day.
do $$ declare v text; v_route jsonb; v_local text; i int; begin
 v_local := (select inbound_local_part from public.accounting_document_settings where tenant_id = ad.t(1));
 v_route := ad.svc(format('select public.accounting_inbound_route_v1(%L)::text', upper(v_local)))::jsonb;
 assert (v_route ->> 'enabled')::boolean and (v_route ->> 'tenantActive')::boolean and v_route -> 'senders' ? 'inhaber@example.invalid', v_route::text;
 assert ad.svc(format('select public.accounting_inbound_route_v1(%L)::text', 'nobody-000000000000')) is null, 'unknown address';
 perform ad.store(1, 30);
 v := ad.svc(format('select public.receive_accounting_document_v1(%L,%L,%L,%L,%L,2048,%L,%L,null,false,true)::text', ad.t(1), ad.d(30), ad.path(1,30), 'Rechnung.pdf', 'application/pdf',
  ad.sha(30), '{"from":"inhaber@example.invalid","subject":"Fwd: Rechnung","messageId":"<m1@example.invalid>"}'));
 assert v::jsonb ->> 'source' = 'email' and v::jsonb ->> 'status' = 'review' and v::jsonb ->> 'emailFrom' = 'inhaber@example.invalid'
  and not (v::jsonb ->> 'duplicateDelivery')::boolean and v::jsonb ->> 'documentType' is null and v::jsonb ->> 'extractionStatus' = 'none' and ad.jobs(30) = '', v;
 perform ad.store(1, 31);
 v := ad.svc(format('select public.receive_accounting_document_v1(%L,%L,%L,%L,%L,2048,%L,%L,null,false,true)::text', ad.t(1), ad.d(31), ad.path(1,31), 'Rechnung.pdf', 'application/pdf',
  ad.sha(30), '{"from":"inhaber@example.invalid","subject":"Fwd: Rechnung","messageId":"<m1@example.invalid>"}'));
 assert v::jsonb ->> 'id' = ad.d(30)::text and (v::jsonb ->> 'duplicateDelivery')::boolean, 'redelivery: '||v;
 assert (select count(*) from public.accounting_documents where source = 'email') = 1, 'one document per attachment';
 assert (select action from public.tenant_admin_audit_events where target = ad.d(30)::text) = 'document.received', 'received audited';
 perform ad.settings(1, 1, '{"inboundEnabled":false}');
 perform ad.store(1, 32);
 v := ad.svc(format('select public.receive_accounting_document_v1(%L,%L,%L,%L,%L,2048,%L,%L,null,false,true)::text', ad.t(1), ad.d(32), ad.path(1,32), 'R.pdf', 'application/pdf',
  ad.sha(32), '{"from":"inhaber@example.invalid","messageId":"<m2@example.invalid>"}'));
 assert v = 'ERR:55000:inbound_disabled', v;
 perform ad.settings(1, 1, '{"inboundEnabled":true}');
 for i in 40..138 loop
  perform ad.store(1, i);
  insert into public.accounting_documents(id, tenant_id, source, file_path, file_name, mime_type, size_bytes, sha256, email_message_id)
  values (ad.d(i), ad.t(1), 'email', ad.path(1, i), 'x.pdf', 'application/pdf', 2048, ad.sha(i), '<bulk' || i || '@example.invalid>');
 end loop;
 v := ad.svc(format('select public.receive_accounting_document_v1(%L,%L,%L,%L,%L,2048,%L,%L,null,false,true)::text', ad.t(1), ad.d(32), ad.path(1,32), 'R.pdf', 'application/pdf',
  ad.sha(32), '{"from":"inhaber@example.invalid","messageId":"<m3@example.invalid>"}'));
 assert v = 'ERR:54000:daily_limit', v;
 delete from public.accounting_documents where id in (select ad.d(g) from generate_series(40, 138) g);
 raise notice 'PASS B-11 inbound mail: enabled address of an active tenant only, redelivery adds nothing, audited, 100 per day';
end $$;

-- B-12 a suspended tenant: documents stay readable, nothing changes, inbound mail is refused.
do $$ declare v text; begin
 perform ad.upload(5, 3, 50, 50);
 perform ad.settings(5, 3, '{"inboundSenders":["@example.invalid"],"inboundEnabled":true}');
 update public.tenants set is_active = false where id = ad.t(3);
 v := ad.member(ad.u(5), format('select public.list_accounting_documents_v1(%L)::text', ad.t(3)));
 assert jsonb_array_length(v::jsonb -> 'documents') = 1, v;
 assert ad.member(ad.u(5), format('select public.approve_accounting_document_v1(%L,%L,false,false,%L)::text', ad.t(3), ad.d(50), 'admin_ui')) like 'ERR:42501%', 'approve while suspended';
 assert ad.member(ad.u(5), format('select public.set_accounting_document_settings_v1(%L,%L,%L)::text', ad.t(3), '{"aiExtraction":true}', 'admin_ui')) like 'ERR:42501%', 'settings while suspended';
 assert ad.upload(5, 3, 51, 51) like 'ERR:42501%', 'upload while suspended';
 perform ad.store(3, 52);
 v := ad.svc(format('select public.receive_accounting_document_v1(%L,%L,%L,%L,%L,2048,%L,%L)::text', ad.t(3), ad.d(52), ad.path(3,52), 'R.pdf', 'application/pdf',
  ad.sha(52), '{"from":"a@example.invalid","messageId":"<s@example.invalid>"}'));
 assert v = 'ERR:55000:inbound_disabled', v;
 assert (ad.svc(format('select public.get_accounting_document_settings_v1(%L)::text', ad.t(3)))) like 'ERR:42501%', 'service role is no member';
 raise notice 'PASS B-12 suspended tenant: documents readable, approvals, settings, uploads and inbound mail refused';
end $$;

-- B-13 letters and other documents are filed, never sent; a kind that is not decided yet keeps a document from being
-- sent. Paging by (created_at, id) skips nothing when two documents share a timestamp.
do $$ declare v text; v_page jsonb; begin
 perform ad.upload(1, 1, 60, 60, p_type => null);
 assert ad.hints(60) = 'missing_fields,type_missing', ad.hints(60);
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(60), '{"documentType":"letter","supplierName":"Finanzamt"}', 'admin_ui'));
 assert ad.hints(60) = '', 'a letter needs no amounts: '||ad.hints(60);
 assert ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,true,false,%L)::text', ad.t(1), ad.d(60), 'admin_ui')) = 'ERR:55000:not_sendable', 'letter approve+send';
 v := ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,false,false,%L)::text', ad.t(1), ad.d(60), 'admin_ui'));
 assert v::jsonb ->> 'status' = 'approved' and v::jsonb ->> 'sendState' is null, v;
 assert ad.call(1, format('select public.send_accounting_document_v1(%L,%L,true,%L)::text', ad.t(1), ad.d(60), 'admin_ui')) = 'ERR:55000:not_sendable', 'letter sent';
 assert ad.jobs(60) not like '%lexware_office%', 'no mail job for a letter: '||ad.jobs(60);
 update public.accounting_documents set extraction_status = 'pending' where id = ad.d(21);
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(21), 'done', '{"documentType":"document"}'));
 assert v::jsonb #>> '{extraction,documentType}' = 'document', 'the AI may suggest a filed kind';
 assert public.accounting_document_sendable('invoice') and public.accounting_document_sendable('receipt') and public.accounting_document_sendable('credit_note')
  and not public.accounting_document_sendable('letter') and not public.accounting_document_sendable('document') and not public.accounting_document_sendable(null), 'sendable kinds';
 update public.accounting_documents set created_at = '2026-10-01T10:00:00Z' where id in (ad.d(1), ad.d(2), ad.d(60));
 v_page := ad.call(1, format('select public.list_accounting_documents_v1(%L,null,2,%L,%L)::text', ad.t(1), '2026-10-01T10:00:00Z',
  (select id from public.accounting_documents where id in (ad.d(1), ad.d(2), ad.d(60)) order by id limit 1)))::jsonb;
 assert jsonb_array_length(v_page -> 'documents') = 2, 'next page within the same timestamp: '||v_page;
 raise notice 'PASS B-13 letters and documents are filed, never sent; an undecided kind blocks sending; paging by (created_at, id)';
end $$;

-- B-14 sensitive letters (Art. 9 and 10 GDPR) are never read by the AI: marked on upload or by the inbound rule, no
-- extraction is queued; marking a document that waits for the AI cancels its job (audited, in the history); an answer
-- that arrives after the mark is dropped; a manual request is refused until a human lifts the mark.
do $$ declare v text; begin
 perform ad.settings(1, 1, '{"aiExtraction":true}');
 perform ad.store(1, 70);
 v := ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,true,true)::text', ad.u(1), ad.t(1), ad.d(70),
  ad.path(1, 70), 'AU-Bescheinigung.pdf', 'application/pdf', ad.sha(70), 'admin_ui'));
 assert (v::jsonb ->> 'sensitive')::boolean and v::jsonb ->> 'extractionStatus' = 'none' and ad.jobs(70) = '', v;
 assert exists (select 1 from public.tenant_admin_audit_events where target = ad.d(70)::text and action = 'document.uploaded' and (next ->> 'sensitive')::boolean),
  'sensitive upload not audited';
 assert ad.call(1, format('select public.request_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(70), 'admin_ui')) = 'ERR:55000:sensitive',
  'manual request on a sensitive document';
 -- A document already waiting for the AI.
 perform ad.upload(1, 1, 71, 71);
 assert (ad.doc(71)).extraction_status = 'pending' and not (ad.doc(71)).sensitive, 'pending, not sensitive';
 assert ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(71), '{"sensitive":"yes"}', 'admin_ui'))
  = 'ERR:22023:invalid_fields', 'sensitive must be a boolean';
 v := ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(71), '{"sensitive":true}', 'admin_ui'));
 assert (v::jsonb ->> 'sensitive')::boolean and v::jsonb ->> 'extractionStatus' = 'none' and ad.jobs(71) = 'document_ai:document.extract:cancelled:-', ad.jobs(71);
 assert exists (select 1 from public.integration_sync_events where subject_id = ad.d(71) and outcome = 'cancelled' and error_code = 'sensitive'), 'cancellation not in the history';
 assert exists (select 1 from public.tenant_admin_audit_events where target = ad.d(71)::text and action = 'document.updated'
  and not (previous ->> 'sensitive')::boolean and (next ->> 'sensitive')::boolean), 'mark not audited';
 -- The AI was already reading when the mark came: its answer is dropped.
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(71), 'done', '{"supplierName":"AOK","totalCents":100}'));
 assert v::jsonb ->> 'extractionStatus' = 'none' and v::jsonb ->> 'supplierName' is null and jsonb_typeof(v::jsonb -> 'extraction') = 'null', v;
 -- Lifting the mark (a human's decision) allows an explicit request again.
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(71), '{"sensitive":false}', 'admin_ui'));
 v := ad.call(1, format('select public.request_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(71), 'admin_ui'));
 assert v::jsonb ->> 'extractionStatus' = 'pending' and not (v::jsonb ->> 'sensitive')::boolean, v;
 -- Inbound mail the Worker's rule flagged: filed for review, no extraction.
 perform ad.settings(4, 2, '{"aiExtraction":true,"inboundSenders":["@example.invalid"],"inboundEnabled":true}');
 perform ad.store(2, 72);
 v := ad.svc(format('select public.receive_accounting_document_v1(%L,%L,%L,%L,%L,2048,%L,%L,null,true,true)::text', ad.t(2), ad.d(72), ad.path(2, 72), 'Bescheid.pdf',
  'application/pdf', ad.sha(72), '{"from":"a@example.invalid","subject":"Bußgeldbescheid","messageId":"<sensitive@example.invalid>"}'));
 assert v::jsonb ->> 'status' = 'review' and (v::jsonb ->> 'sensitive')::boolean and v::jsonb ->> 'extractionStatus' = 'none' and ad.jobs(72) = '', v;
 perform ad.store(2, 73);
 v := ad.svc(format('select public.receive_accounting_document_v1(%L,%L,%L,%L,%L,2048,%L,%L,null,false,true)::text', ad.t(2), ad.d(73), ad.path(2, 73), 'Rechnung.pdf',
  'application/pdf', ad.sha(73), '{"from":"a@example.invalid","subject":"Rechnung","messageId":"<plain@example.invalid>"}'));
 assert not (v::jsonb ->> 'sensitive')::boolean and v::jsonb ->> 'extractionStatus' = 'none' and ad.jobs(73) = '', 'an ordinary mail waits for its classification: '||v;
 -- The platform's AI is not set up (the Worker says so): nothing waits for it, the fields are filled in by hand.
 perform ad.store(1, 74);
 v := ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,false,%L)::text', ad.u(1), ad.t(1), ad.d(74),
  ad.path(1, 74), 'Rechnung.pdf', 'application/pdf', ad.sha(74), 'admin_ui', 'receipt'));
 assert v::jsonb ->> 'extractionStatus' = 'none' and ad.jobs(74) = '', 'no extraction without the platform AI: '||v;
 raise notice 'PASS B-14 sensitive letters: never read by the AI (upload, inbound rule, mark cancels the job, late answer dropped, request refused until the mark is lifted), audited; without the platform AI nothing waits for it';
end $$;

-- B-15 text (OCR): a new PDF or photo waits for its text unless the AI reads it anyway; the owner's device stores the
-- text it recognized (cleaned, pages by form feed, audited without content); the AI's text replaces a device text and
-- a device never replaces the AI's; sensitive letters keep no text and refuse one; e-invoices need none; waiting texts
-- are queued for the AI once it is set up and on, an unreadable one is not queued again; switching the AI off lets
-- pending texts wait again; a text job that was not asked for the fields leaves them alone; a text may cover only the
-- first pages of the document.
do $$ declare v text; v_list jsonb; begin
 -- Platform AI not set up (p_ai_ready false): the text waits, nothing is queued.
 perform ad.store(1, 80);
 v := ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,false,%L)::text', ad.u(1), ad.t(1), ad.d(80),
  ad.path(1, 80), 'Scan Stadtwerke.pdf', 'application/pdf', ad.sha(80), 'admin_ui', 'receipt'));
 assert v::jsonb ->> 'textStatus' = 'waiting_ai' and ad.jobs(80) = '' and v::jsonb ->> 'text' is null, v;
 -- The owner's device recognized it.
 v := ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,2,%L,%L)::text', ad.t(1), ad.d(80),
  E'Stadtwerke Musterstadt\r\nJahresabrechnung Strom 2026   \r\nKundennummer 4711-0815\x07\n\n\n\n\n\nNachzahlung 1.284,37 Euro\fSeite 2\nZählerstand neu: 120.750 kWh\n', 'device_ocr', 'admin_ui'));
 assert v::jsonb ->> 'textStatus' = 'done' and v::jsonb ->> 'textSource' = 'device_ocr' and (v::jsonb ->> 'textPages')::int = 2, v;
 assert v::jsonb ->> 'text' = E'Stadtwerke Musterstadt\nJahresabrechnung Strom 2026\nKundennummer 4711-0815\n\n\nNachzahlung 1.284,37 Euro\fSeite 2\nZählerstand neu: 120.750 kWh', v::jsonb ->> 'text';
 assert exists (select 1 from public.tenant_admin_audit_events where target = ad.d(80)::text and action = 'document.text_recognized'
  and next = '{"pages": 2, "method": "device_ocr", "characters": 138}'::jsonb), (select string_agg(next::text, ' ') from public.tenant_admin_audit_events where target = ad.d(80)::text and action = 'document.text_recognized');
 assert ad.call(3, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)::text', ad.t(1), ad.d(80), 'x', 'device_ocr', 'admin_ui')) like 'ERR:42501:%', 'staff stores text';
 assert ad.call(4, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)::text', ad.t(1), ad.d(80), 'x', 'device_ocr', 'admin_ui')) like 'ERR:42501:%', 'foreign owner stores text';
 assert ad.run('anon', null, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)::text', ad.t(1), ad.d(80), 'x', 'device_ocr', 'api')) like 'ERR:42501:%', 'anon stores text';
 assert ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)::text', ad.t(1), ad.d(80), 'x', 'magic', 'admin_ui')) = 'ERR:22023:invalid_fields', 'unknown method';
 -- The list carries the state, not the text.
 v_list := ad.call(1, format('select public.list_accounting_documents_v1(%L)::text', ad.t(1)))::jsonb;
 assert (select d ->> 'textStatus' = 'done' and not (d ? 'text') from jsonb_array_elements(v_list -> 'documents') d where d ->> 'id' = ad.d(80)::text), 'list entry';
 -- Only the first pages read (a long PDF): the pages of the document stay, and so do empty first and last pages.
 v := ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,45,%L,%L)::text', ad.t(1), ad.d(80), E'\fSeite 2\f\n', 'device_ocr', 'admin_ui'));
 assert v::jsonb ->> 'text' = E'\fSeite 2\f' and (v::jsonb ->> 'textPages')::int = 45, v;
 assert (ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,3,%L,%L)::text', ad.t(1), ad.d(80), E'\f \n\f', 'device_ocr', 'admin_ui'))::jsonb) ->> 'text' is null, 'pages without text';
 -- Sensitive: marking clears the text, a device text is refused, lifting the mark lets it be recognized again.
 v := ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(80), '{"sensitive":true}', 'admin_ui'));
 assert v::jsonb ->> 'textStatus' = 'none' and v::jsonb ->> 'text' is null and v::jsonb ->> 'textSource' is null and (ad.doc(80)).text_content is null, v;
 assert ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)::text', ad.t(1), ad.d(80), 'Krankmeldung', 'device_ocr', 'admin_ui'))
  = 'ERR:55000:sensitive', 'text for a sensitive letter';
 begin update public.accounting_documents set text_content = 'x' where id = ad.d(80); raise exception 'stored text on a sensitive letter';
 exception when check_violation then null; end;
 v := ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(80), '{"sensitive":false}', 'admin_ui'));
 assert v::jsonb ->> 'textStatus' = 'waiting_ai', v;
 -- With the AI on and set up, the text comes with the extraction; a device does not replace it, the AI replaces a device text.
 perform ad.settings(1, 1, '{"aiExtraction":true}');
 perform ad.upload(1, 1, 81, 81);
 assert (ad.doc(81)).text_status = 'pending' and ad.jobs(81) = 'document_ai:document.extract:pending:-', ad.jobs(81);
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L,%L,2)::text', ad.t(1), ad.d(81), 'done', '{"supplierName":"Stadtwerke"}', E'Seite eins\fSeite zwei'));
 assert v::jsonb ->> 'textStatus' = 'done' and v::jsonb ->> 'textSource' = 'ai' and (v::jsonb ->> 'textPages')::int = 2 and v::jsonb ->> 'supplierName' = 'Stadtwerke', v;
 v := ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)::text', ad.t(1), ad.d(81), 'Gerätetext', 'device_ocr', 'admin_ui'));
 assert v::jsonb ->> 'text' = E'Seite eins\fSeite zwei' and v::jsonb ->> 'textSource' = 'ai', 'device replaced the AI text: '||v;
 perform ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)', ad.t(1), ad.d(80), 'Gerätetext 80', 'pdf_text', 'admin_ui'));
 perform ad.call(1, format('select public.request_accounting_document_extraction_v1(%L,%L,%L)', ad.t(1), ad.d(80), 'admin_ui'));
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,null,%L,1)::text', ad.t(1), ad.d(80), 'done', 'KI-Text 80'));
 assert v::jsonb ->> 'textSource' = 'ai' and (ad.doc(80)).text_content = 'KI-Text 80', v;
 -- A decided document still gets its text, never suggestions.
 perform ad.store(1, 82);
 perform ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,false)', ad.u(1), ad.t(1), ad.d(82),
  ad.path(1, 82), 'Quittung.pdf', 'application/pdf', ad.sha(82), 'admin_ui'));
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(82), '{"documentType":"receipt","note":"abgelegt"}', 'admin_ui'));
 perform ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,false,false,%L)', ad.t(1), ad.d(82), 'admin_ui'));
 assert (ad.doc(82)).text_status = 'waiting_ai' and (ad.doc(82)).status = 'approved', 'approved receipt waits for its text';
 -- Filled in by hand before the AI was on: its text is read, its fields are not asked for and stay untouched.
 perform ad.store(1, 85);
 perform ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,false,%L)', ad.u(1), ad.t(1), ad.d(85),
  ad.path(1, 85), 'Hand.pdf', 'application/pdf', ad.sha(85), 'admin_ui', 'receipt'));
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(85), '{"supplierName":"Von Hand"}', 'admin_ui'));
 -- Waiting texts are queued for the AI (tenant one has it on); tenant two's AI is on too, its sensitive mail is not queued.
 v := ad.svc('select public.queue_waiting_accounting_documents_v1(100)::text');
 assert (ad.doc(85)).text_status = 'pending' and (ad.doc(85)).extraction_status = 'none', 'edited document: text only';
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L,%L,1)::text', ad.t(1), ad.d(85), 'done', '{"supplierName":"KI"}', 'Handtext'));
 assert v::jsonb ->> 'textStatus' = 'done' and v::jsonb ->> 'extractionStatus' = 'none' and v::jsonb ->> 'extraction' is null and v::jsonb ->> 'supplierName' = 'Von Hand', v;
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(85), 'failed'));
 assert v::jsonb ->> 'textStatus' = 'done' and v::jsonb ->> 'extractionStatus' = 'none', v;
 assert (ad.doc(82)).text_status = 'pending' and (ad.doc(82)).extraction_status = 'none' and ad.jobs(82) = 'document_ai:document.extract:pending:-', ad.jobs(82);
 assert (ad.doc(74)).text_status = 'pending' and (ad.doc(74)).extraction_status = 'pending', 'unedited review document also gets suggestions';
 assert (ad.doc(72)).text_status = 'none' and ad.jobs(72) = '', 'sensitive mail queued';
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L,%L,1)::text', ad.t(1), ad.d(82), 'done', '{"supplierName":"Finanzamt"}', 'Bescheid über'));
 assert v::jsonb ->> 'textStatus' = 'done' and v::jsonb ->> 'supplierName' is null and v::jsonb ->> 'extraction' is null and v::jsonb ->> 'status' = 'approved', v;
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(74), 'unsupported'));
 assert v::jsonb ->> 'textStatus' = 'failed' and v::jsonb ->> 'extractionStatus' = 'unavailable', v;
 perform ad.svc('select public.queue_waiting_accounting_documents_v1(100)');
 assert (ad.doc(74)).text_status = 'failed', 'an unreadable document is queued again';
 -- The platform's AI went away while queued: the text waits again. Switching the AI off: pending texts wait.
 perform ad.store(1, 83);
 perform ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,true,%L)', ad.u(1), ad.t(1), ad.d(83),
  ad.path(1, 83), 'Scan.pdf', 'application/pdf', ad.sha(83), 'admin_ui', 'receipt'));
 assert (ad.doc(83)).text_status = 'pending', 'queued with the AI';
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(83), 'unavailable'));
 assert v::jsonb ->> 'textStatus' = 'waiting_ai' and v::jsonb ->> 'extractionStatus' = 'none', v;
 -- Same while the device recognized the text meanwhile: the fields still wait for the AI and are read once it is back.
 perform ad.store(1, 87);
 perform ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,true,%L)', ad.u(1), ad.t(1), ad.d(87),
  ad.path(1, 87), 'Brief2.pdf', 'application/pdf', ad.sha(87), 'admin_ui', 'receipt'));
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(87), 'unavailable'));
 assert v::jsonb ->> 'extractionStatus' = 'none' and v::jsonb ->> 'textStatus' = 'waiting_ai', v;
 perform ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)', ad.t(1), ad.d(87), 'Sehr geehrte', 'device_ocr', 'admin_ui'));
 perform ad.svc('select public.queue_waiting_accounting_documents_v1(100)');
 assert (ad.doc(83)).text_status = 'pending' and (ad.doc(83)).extraction_status = 'pending', 'waiting again, queued again';
 assert (ad.doc(87)).text_status = 'done' and (ad.doc(87)).extraction_status = 'pending', 'device text, fields queued again';
 perform ad.settings(1, 1, '{"aiExtraction":false}');
 assert (ad.doc(83)).text_status = 'waiting_ai' and ad.jobs(83) like '%cancelled%', ad.jobs(83);
 v := ad.svc('select public.queue_waiting_accounting_documents_v1(100)::text');
 assert (ad.doc(83)).text_status = 'waiting_ai', 'queued with the AI switched off';
 -- Uploaded while the AI was off, text recognized on the device, nobody typed anything: once the AI is on again its fields
 -- are read for it (no typing needed); the device text stays until the AI's replaces it.
 perform ad.store(1, 86);
 perform ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,true,%L)', ad.u(1), ad.t(1), ad.d(86),
  ad.path(1, 86), 'Foto.pdf', 'application/pdf', ad.sha(86), 'admin_ui', 'receipt'));
 perform ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)', ad.t(1), ad.d(86), 'Bäckerei Schmidt 21,40', 'device_ocr', 'admin_ui'));
 assert (ad.doc(86)).extraction_status = 'none' and (ad.doc(86)).text_status = 'done' and ad.jobs(86) = '', 'AI off: nothing queued';
 perform ad.svc('select public.queue_waiting_accounting_documents_v1(100)');
 assert ad.jobs(86) = '', 'not queued while the tenant has the AI off';
 perform ad.settings(1, 1, '{"aiExtraction":true}');
 perform ad.svc('select public.queue_waiting_accounting_documents_v1(100)');
 assert (ad.doc(86)).extraction_status = 'pending' and (ad.doc(86)).text_status = 'done' and ad.jobs(86) = 'document_ai:document.extract:pending:-', ad.jobs(86);
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L,%L,1)::text', ad.t(1), ad.d(86), 'done',
  '{"supplierName":"Bäckerei Schmidt","totalCents":2140,"documentType":"receipt"}', 'Bäckerei Schmidt Summe 21,40'));
 assert v::jsonb ->> 'supplierName' = 'Bäckerei Schmidt' and (v::jsonb ->> 'totalCents')::int = 2140 and v::jsonb ->> 'documentType' = 'receipt'
  and v::jsonb ->> 'textSource' = 'ai' and v::jsonb ->> 'extractionStatus' = 'done', v;
 perform ad.svc('select public.queue_waiting_accounting_documents_v1(100)');
 assert ad.jobs(86) like 'document_ai:document.extract:pending:-', 'read once, not queued again: '||ad.jobs(86);
 assert (ad.doc(85)).extraction_status = 'none', 'an edited document is not read for fields';
 -- E-invoices carry their data.
 v := ad.upload(1, 1, 84, 84, 'application/xml', 'xml', '{"supplierName":"Strom AG","provider":"einvoice"}');
 assert v::jsonb ->> 'textStatus' = 'none', v;
 assert ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)::text', ad.t(1), ad.d(84), 'x', 'device_ocr', 'admin_ui')) = 'ERR:55000:invalid_status', 'text for XML';
 assert ad.svc(format('select public.queue_waiting_accounting_documents_v1(%s)::text', 0)) = 'ERR:22023:', 'queue limit';
 raise notice 'PASS B-15 text: waits, device text stored and audited without content, AI text wins, sensitive letters keep none, backlog queued for the AI (texts and never-read fields of unedited documents), text-only jobs leave the fields, partial texts';
end $$;

-- B-15b receipts only (202611011901): the uploader's type is stored; a Brief and a document without a type are never
-- queued for the AI (at registration, by the backlog, on request); an inbound attachment is queued once someone
-- classifies it as a receipt; a letter never; an upload's generic Beleg takes the AI's finer kind.
do $$ declare v text; begin
 perform ad.settings(1, 1, '{"aiExtraction":true}');
 v := ad.upload(1, 1, 88, 88, p_type => 'letter');
 assert v::jsonb ->> 'documentType' = 'letter' and v::jsonb ->> 'extractionStatus' = 'none' and v::jsonb ->> 'textStatus' = 'waiting_ai' and ad.jobs(88) = '', v;
 assert exists (select 1 from public.tenant_admin_audit_events where target = ad.d(88)::text and action = 'document.uploaded' and next ->> 'document_type' = 'letter'), 'type not audited';
 assert ad.upload(1, 1, 94, 94, p_type => 'bill') = 'ERR:22023:invalid_input', 'unknown type';
 perform ad.svc('select public.queue_waiting_accounting_documents_v1(100)');
 assert ad.jobs(88) = '' and ad.jobs(30) = '' and ad.jobs(73) = '' and ad.jobs(60) = '', 'a letter or unclassified document was queued';
 assert ad.call(1, format('select public.request_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(88), 'admin_ui')) = 'ERR:22023:not_receipt', 'letter on request';
 assert ad.call(1, format('select public.request_accounting_document_extraction_v1(%L,%L,%L)::text', ad.t(1), ad.d(30), 'admin_ui')) = 'ERR:22023:not_receipt', 'unclassified on request';
 -- The inbound attachment is classified as an invoice by its type alone: it stays unedited and its one reading of text and
 -- fields is queued at once; the backlog adds no second one; the answer fills its fields (no second reading needed).
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(30), '{"documentType":"invoice"}', 'admin_ui'));
 assert (ad.doc(30)).edited_at is null and (ad.doc(30)).document_type = 'invoice', 'classification alone is no edit';
 assert (ad.doc(30)).text_status = 'pending' and (ad.doc(30)).extraction_status = 'pending' and ad.jobs(30) = 'document_ai:document.extract:pending:-', ad.jobs(30);
 perform ad.svc('select public.queue_waiting_accounting_documents_v1(100)');
 assert ad.jobs(30) = 'document_ai:document.extract:pending:-', 'one reading only: '||ad.jobs(30);
 -- More inbound attachments without a type: as an open Beleg it is queued with its fields; as a letter nothing; one whose
 -- fields a person already edited keeps them (no field reading queued).
 for i in 95..97 loop
  perform ad.store(1, i);
  perform ad.svc(format('select public.receive_accounting_document_v1(%L,%L,%L,%L,%L,2048,%L,%L,null,false,true)', ad.t(1), ad.d(i), ad.path(1, i), 'Anhang.pdf',
   'application/pdf', ad.sha(i), jsonb_build_object('from', 'inhaber@example.invalid', 'messageId', '<classify' || i || '@example.invalid>')));
  assert (ad.doc(i)).document_type is null and ad.jobs(i) = '', 'inbound queued: '||ad.jobs(i);
 end loop;
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(95), '{"documentType":"receipt_unspecified"}', 'admin_ui'));
 assert (ad.doc(95)).extraction_status = 'pending' and (ad.doc(95)).text_status = 'pending' and (ad.doc(95)).edited_at is null
  and ad.jobs(95) = 'document_ai:document.extract:pending:-', ad.jobs(95);
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(96), '{"documentType":"letter"}', 'admin_ui'));
 assert (ad.doc(96)).extraction_status = 'none' and (ad.doc(96)).edited_at is not null and ad.jobs(96) = '', 'a letter classification queued: '||ad.jobs(96);
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(97), '{"supplierName":"Von Hand"}', 'admin_ui'));
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(97), '{"documentType":"receipt"}', 'admin_ui'));
 assert (ad.doc(97)).extraction_status = 'none' and ad.jobs(97) = '', 'edited document read for fields: '||ad.jobs(97);
 perform ad.svc('select public.queue_waiting_accounting_documents_v1(100)');
 assert (ad.doc(97)).text_status = 'pending' and (ad.doc(97)).extraction_status = 'none', 'edited document: text only';
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L,%L,1)::text', ad.t(1), ad.d(97), 'done', '{"supplierName":"KI AG"}', 'Text'));
 assert v::jsonb ->> 'supplierName' = 'Von Hand', 'the person''s field stays: '||v;
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L,%L,1)::text', ad.t(1), ad.d(30), 'done',
  '{"supplierName":"Metro AG","totalCents":11900,"documentType":"receipt"}', 'Metro Rechnung'));
 assert v::jsonb ->> 'supplierName' = 'Metro AG' and v::jsonb ->> 'documentType' = 'invoice' and v::jsonb ->> 'textSource' = 'ai', v;
 assert ad.jobs(88) = '', 'a letter is never queued';
 -- Classifying as a letter, or changing another field, is an edit.
 perform ad.member(ad.u(4), format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(2), ad.d(73), '{"documentType":"letter"}', 'admin_ui'));
 assert (ad.doc(73)).edited_at is not null, 'a letter classification is an edit';
 -- A Beleg upload: its kind is open, the AI reads it and sets the kind while nobody has edited it; until then it is not sent.
 perform ad.upload(1, 1, 89, 89);
 assert (ad.doc(89)).document_type = 'receipt_unspecified' and ad.jobs(89) = 'document_ai:document.extract:pending:-', ad.jobs(89);
 assert ad.hints(89) = 'missing_fields,type_missing', ad.hints(89);
 assert ad.call(1, format('select public.approve_accounting_document_v1(%L,%L,true,false,%L)::text', ad.t(1), ad.d(89), 'admin_ui')) = 'ERR:55000:not_sendable', 'open kind sent';
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(89), 'done', '{"documentType":"invoice"}'));
 assert v::jsonb ->> 'documentType' = 'invoice', v;
 assert ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(1), ad.d(89), '{"documentType":"receipt_unspecified"}', 'admin_ui')) not like 'ERR%', 'a person may set the open kind';
 raise notice 'PASS B-15b receipts only: the upload''s type is stored and audited, letters and unclassified documents are never queued (registration, backlog, request), classified inbound mail is read once with its fields, a Beleg with an open kind is read by the AI, refined and not sent before';
end $$;

-- B-16 ready for a knowledge store: language and reader stored with the text (AI and device; old calls still work);
-- an outbox event (provider knowledge, document.indexable, no content, one open job per document) when a text becomes
-- final or changes and when a document must leave the store (sensitive, rejected, deleted); knowledge_subject_v1
-- answers the current content page by page or only why not; knowledge_subjects_v1 lists the indexable documents for a
-- backfill; both service role only; a tenant's deletion is not blocked.
do $$ declare v text; v_list jsonb; begin
 -- The AI's text with language and reader (tenant one has the AI on).
 perform ad.upload(1, 1, 90, 90);
 assert ad.knowledge(90) = '', 'no event before there is text: '||ad.knowledge(90);
 v := ad.svc(format('select public.record_accounting_document_extraction_v1(%L,%L,%L,%L,%L,2,%L,%L)::text', ad.t(1), ad.d(90), 'done', '{"supplierName":"Metro"}',
  E'Metro Deutschland\nRechnung 4711\fSumme 119,00 EUR', 'DE', 'bedrock:anthropic.claude-opus-5-5'));
 assert (ad.doc(90)).text_language = 'de' and (ad.doc(90)).text_engine = 'bedrock:anthropic.claude-opus-5-5', row_to_json(ad.doc(90))::text;
 assert ad.knowledge(90) = 'true', 'event when the text is final: '||ad.knowledge(90);
 -- Edits while it has text fold into the one open event.
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(90), '{"category":"Lebensmittel","documentType":"invoice"}', 'admin_ui'));
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(90), '{"note":"geprüft"}', 'admin_ui'));
 assert ad.knowledge(90) = 'true' and (select count(*) from public.integration_jobs where provider = 'knowledge' and subject_id = ad.d(90)) = 1, 'folded';
 -- The current state, page by page, with a text hash.
 v := ad.svc(format('select public.knowledge_subject_v1(%L,%L,%L)::text', ad.t(1), 'accounting_document', ad.d(90)));
 assert (v::jsonb ->> 'indexable')::boolean and v::jsonb #>> '{subject,language}' = 'de' and v::jsonb #>> '{subject,category}' = 'Lebensmittel'
  and v::jsonb #>> '{subject,documentType}' = 'invoice' and (v::jsonb #>> '{subject,pageCount}')::int = 2
  and v::jsonb #> '{subject,pages}' = '[{"page":1,"text":"Metro Deutschland\nRechnung 4711"},{"page":2,"text":"Summe 119,00 EUR"}]'::jsonb
  and v::jsonb #>> '{subject,textHash}' = encode(sha256(convert_to(E'Metro Deutschland\nRechnung 4711\fSumme 119,00 EUR', 'UTF8')), 'hex')
  and v::jsonb #>> '{subject,textEngine}' = 'bedrock:anthropic.claude-opus-5-5', v;
 -- A device's text with language and reader; the old call (no language) stores the method as reader.
 perform ad.store(1, 91);
 perform ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,false)', ad.u(1), ad.t(1), ad.d(91),
  ad.path(1, 91), 'Kassenbon.pdf', 'application/pdf', ad.sha(91), 'admin_ui'));
 v := ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L,%L,%L)::text', ad.t(1), ad.d(91), 'Bäckerei Schmidt Summe 4,20', 'device_ocr', 'admin_ui', 'de', 'tesseract:deu'));
 assert (ad.doc(91)).text_language = 'de' and (ad.doc(91)).text_engine = 'tesseract:deu' and ad.knowledge(91) = 'true', row_to_json(ad.doc(91))::text;
 v := ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L)::text', ad.t(1), ad.d(91), 'Bäckerei Schmidt Summe 4,20 EUR', 'pdf_text', 'admin_ui'));
 assert (ad.doc(91)).text_language is null and (ad.doc(91)).text_engine = 'pdf_text', row_to_json(ad.doc(91))::text;
 assert ad.call(1, format('select public.set_accounting_document_text_v1(%L,%L,%L,1,%L,%L,%L,%L)::text', ad.t(1), ad.d(91), 'x', 'device_ocr', 'admin_ui', 'deutsch', 'Tesseract DEU!'))
  not like 'ERR%' and (ad.doc(91)).text_language is null and (ad.doc(91)).text_engine = 'device_ocr', 'bad language and reader are dropped';
 -- Backfill list: indexable documents of tenant one in id order, paged; never sensitive ones.
 v_list := ad.svc(format('select public.knowledge_subjects_v1(%L,%L,null,1000)::text', 'accounting_document', ad.t(1)))::jsonb;
 assert v_list @> jsonb_build_array(jsonb_build_object('subjectId', ad.d(90)), jsonb_build_object('subjectId', ad.d(91))), v_list::text;
 assert not exists (select 1 from jsonb_array_elements(v_list) e join public.accounting_documents d on d.id = (e ->> 'subjectId')::uuid
  where d.sensitive or d.text_status <> 'done' or d.status = 'rejected'), 'only indexable documents listed';
 assert (select array_agg(e ->> 'subjectId' order by n) = array_agg(e ->> 'subjectId' order by e ->> 'subjectId') from jsonb_array_elements(v_list) with ordinality x(e, n)), 'id order';
 v := ad.svc(format('select public.knowledge_subjects_v1(%L,%L,%L,1)::text', 'accounting_document', ad.t(1), ad.d(90)));
 assert v::jsonb -> 0 ->> 'subjectId' = ad.d(91)::text, 'page after 90: '||v;
 -- Marked sensitive: text, language and reader gone; the event says it must leave; the answer names no content.
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(90), '{"sensitive":true}', 'admin_ui'));
 assert (ad.doc(90)).text_content is null and (ad.doc(90)).text_language is null and (ad.doc(90)).text_engine is null, row_to_json(ad.doc(90))::text;
 assert ad.knowledge(90) = 'false', 'withdrawal event: '||ad.knowledge(90);
 v := ad.svc(format('select public.knowledge_subject_v1(%L,%L,%L)::text', ad.t(1), 'accounting_document', ad.d(90)));
 assert v::jsonb = jsonb_build_object('indexable', false, 'reason', 'sensitive', 'subjectType', 'accounting_document', 'subjectId', ad.d(90)), v;
 assert not (ad.svc(format('select public.knowledge_subjects_v1(%L,%L,null,1000)::text', 'accounting_document', ad.t(1)))::jsonb
  @> jsonb_build_array(jsonb_build_object('subjectId', ad.d(90)))), 'sensitive document listed';
 -- Rejected: leaves the store; reopened with its text: back in.
 perform ad.call(1, format('select public.reject_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(91), 'privat', 'admin_ui'));
 assert ad.knowledge(91) = 'false' and ad.svc(format('select public.knowledge_subject_v1(%L,%L,%L) ->> %L', ad.t(1), 'accounting_document', ad.d(91), 'reason')) = 'rejected', ad.knowledge(91);
 perform ad.call(1, format('select public.reopen_accounting_document_v1(%L,%L,%L)', ad.t(1), ad.d(91), 'admin_ui'));
 assert ad.knowledge(91) = 'true', 'reopened: '||ad.knowledge(91);
 -- Deleted (no RPC deletes documents today; a later one, or a tenant's deletion): the event stays, the answer is 'missing'.
 delete from public.accounting_documents where id = ad.d(91);
 assert ad.knowledge(91) = 'false' and ad.svc(format('select public.knowledge_subject_v1(%L,%L,%L) ->> %L', ad.t(1), 'accounting_document', ad.d(91), 'reason')) = 'missing', ad.knowledge(91);
 -- No content changes, no event: a document without text, and the job of another provider, leave it alone.
 perform ad.store(1, 92);
 perform ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,false)', ad.u(1), ad.t(1), ad.d(92),
  ad.path(1, 92), 'Leer.pdf', 'application/pdf', ad.sha(92), 'admin_ui'));
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(92), '{"supplierName":"Ohne Text"}', 'admin_ui'));
 assert ad.knowledge(92) = '', 'event without text';
 -- Only the service role reads; unknown subject types and limits are refused.
 assert ad.call(1, format('select public.knowledge_subject_v1(%L,%L,%L)::text', ad.t(1), 'accounting_document', ad.d(80))) like 'ERR:42501:%', 'owner reads knowledge subject';
 assert ad.run('anon', null, format('select public.knowledge_subjects_v1(%L)::text', 'accounting_document')) like 'ERR:42501:%', 'anon lists knowledge subjects';
 assert ad.svc(format('select public.knowledge_subject_v1(%L,%L,%L)::text', ad.t(1), 'order', ad.d(80))) like 'ERR:22023:%', 'unknown subject type';
 assert ad.svc(format('select public.knowledge_subjects_v1(%L,null,null,0)::text', 'accounting_document')) like 'ERR:22023:%', 'limit';
 assert ad.svc(format('select public.knowledge_subject_v1(%L,%L,%L) ->> %L', ad.t(2), 'accounting_document', ad.d(80), 'reason')) = 'missing', 'another tenant''s document';
 -- A tenant's deletion takes its documents and their events along.
 insert into public.tenants(id, name, slug, is_active) values ('dd000000-0000-4000-8000-000000000009', 'Belege Nine', 'belege-nine', true);
 insert into public.tenant_users(tenant_id, user_id, role) values (ad.t(9), ad.u(1), 'owner');
 perform ad.store(9, 93);
 v := ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,false)::text', ad.u(1), ad.t(9), ad.d(93),
  ad.path(9, 93), 'Neun.pdf', 'application/pdf', ad.sha(93), 'admin_ui'));
 assert v not like 'ERR%', v;
 update public.accounting_documents set text_content = 'Neun', text_status = 'done', text_source = 'device_ocr' where id = ad.d(93);
 assert ad.knowledge(93) = 'true', 'event of tenant nine';
 delete from public.tenants where id = ad.t(9);
 assert not exists (select 1 from public.integration_jobs where subject_id = ad.d(93)) and ad.doc(93) is null, 'tenant deletion';
 raise notice 'PASS B-16 knowledge store ready: language and reader with the text, document.indexable events (final text, changes, withdrawal on sensitive, rejected, deleted), current state and backfill list for the service role only';
end $$;

-- B-17 Wissenskern part 1 (202610311001): chunks with embeddings strictly per tenant. Only the service role writes,
-- through replace_knowledge_chunks_v1 (owners and admins read their own tenant via RLS); only indexable documents of an
-- admitted kind (invoice, receipt, credit_note; no letters yet, never sensitive ones) with the text the chunks were
-- cut from; every chunk is part of its page; the chunks go with the source (deleted, rejected, marked sensitive, text
-- changed, kind no longer admitted) and with the tenant.
create function ad.vec(p_value numeric default 0.01, p_dims int default 3072) returns jsonb language sql immutable as $$
  select jsonb_agg(p_value) from generate_series(1, p_dims) $$;
create function ad.chunk(p_page int, p_index int, p_content text, p_vec jsonb default ad.vec()) returns jsonb language sql immutable as $$
  select jsonb_build_object('page', p_page, 'index', p_index, 'content', p_content, 'tokenCount', 7, 'embedding', p_vec) $$;
create function ad.text_hash(n int) returns text language sql as $$ select encode(sha256(convert_to((ad.doc(n)).text_content, 'UTF8')), 'hex') $$;
create function ad.replace(p_tenant int, n int, p_chunks jsonb, p_hash text default null) returns text language sql as $$
  select ad.svc(format('select public.replace_knowledge_chunks_v1(%L,%L,%L,%L,%L,1,%L)::text', ad.t(p_tenant), 'accounting_document', ad.d(n),
    coalesce(p_hash, ad.text_hash(n)), 'vertex:gemini-embedding-001', p_chunks)) $$;
create function ad.chunks(n int) returns int language sql as $$ select count(*)::int from public.knowledge_chunks where document_id = ad.d(n) $$;
do $$ declare f text; v text; v_two jsonb; begin
 -- Grants: indexer RPCs service role only, helpers nobody, the table read-only for authenticated, nothing for anon.
 foreach f in array array['public.replace_knowledge_chunks_v1(uuid,text,uuid,text,text,integer,jsonb)',
  'public.delete_knowledge_chunks_v1(uuid,text,uuid)','public.knowledge_chunk_state_v1(uuid,text,uuid)'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'API role may execute '||f;
  assert has_function_privilege('service_role',f,'execute'),'service role may not execute '||f;
 end loop;
 foreach f in array array['public.knowledge_admitted_document_type(text)','public.knowledge_chunks_guard()','public.knowledge_chunks_text_hash()',
  'public.accounting_documents_knowledge_cleanup()'] loop
  assert not has_function_privilege('anon',f,'execute') and not has_function_privilege('authenticated',f,'execute'),'internal function callable '||f;
 end loop;
 assert not has_table_privilege('anon','public.knowledge_chunks','select,insert,update,delete,truncate'),'anon on knowledge_chunks';
 assert has_table_privilege('authenticated','public.knowledge_chunks','select')
  and not has_table_privilege('authenticated','public.knowledge_chunks','insert,update,delete,truncate'),'authenticated on knowledge_chunks';
 assert not has_table_privilege('service_role','public.knowledge_chunks','select,insert,update,delete,truncate'),'service_role table grant on knowledge_chunks';
 assert (select relrowsecurity from pg_class where oid = 'public.knowledge_chunks'::regclass), 'RLS on knowledge_chunks';
 assert (select extnamespace = 'extensions'::regnamespace from pg_extension where extname = 'vector'), 'pgvector in schema extensions';
 assert (select indexdef ~ 'USING hnsw \(embedding (extensions\.)?halfvec_cosine_ops\)' from pg_indexes where indexname = 'knowledge_chunks_embedding_idx'), 'HNSW index';

 -- An invoice of tenant one with two pages of final text.
 perform ad.upload(1, 1, 100, 100);
 update public.accounting_documents set text_content = E'Metro Deutschland GmbH\nRechnung 4711\n\nTomaten 12,00 EUR\fSumme 119,00 EUR\nDanke für Ihren Einkauf.',
  text_status = 'done', text_source = 'device_ocr', document_type = 'invoice' where id = ad.d(100);
 v := ad.replace(1, 100, jsonb_build_array(ad.chunk(1, 0, E'Metro Deutschland GmbH\nRechnung 4711'), ad.chunk(1, 1, 'Tomaten 12,00 EUR'),
  ad.chunk(2, 2, E'Summe 119,00 EUR\nDanke für Ihren Einkauf.')));
 assert v::jsonb = '{"stored":true,"chunks":3}'::jsonb, v;
 assert (select bool_and(text_hash = encode(sha256(convert_to(content, 'UTF8')), 'hex') and source_text_hash = ad.text_hash(100) and tenant_id = ad.t(1)
  and embedding_model = 'vertex:gemini-embedding-001' and chunker_version = 1 and token_count = 7 and extensions.vector_dims(embedding) = 3072)
  from public.knowledge_chunks where document_id = ad.d(100)), 'stored chunk fields';
 v := ad.svc(format('select public.knowledge_chunk_state_v1(%L,%L,%L)::text', ad.t(1), 'accounting_document', ad.d(100)));
 assert v::jsonb = jsonb_build_object('chunks', 3, 'sourceTextHash', ad.text_hash(100), 'embeddingModel', 'vertex:gemini-embedding-001', 'chunkerVersion', 1, 'consistent', true), v;
 -- Replacing swaps all chunks of the document in one go.
 v := ad.replace(1, 100, jsonb_build_array(ad.chunk(1, 0, 'Rechnung 4711'), ad.chunk(2, 1, 'Summe 119,00 EUR')));
 assert v::jsonb ->> 'chunks' = '2' and ad.chunks(100) = 2, v;

 -- RLS: owners and admins of tenant one read them; staff and other tenants do not.
 assert ad.call(1, format('select count(*)::text from public.knowledge_chunks where document_id = %L', ad.d(100))) = '2', 'owner reads';
 assert ad.call(2, format('select count(*)::text from public.knowledge_chunks where document_id = %L', ad.d(100))) = '2', 'admin reads';
 assert ad.call(3, 'select count(*)::text from public.knowledge_chunks') = '0', 'staff reads chunks';
 assert ad.member(ad.u(4), 'select count(*)::text from public.knowledge_chunks') = '0', 'other tenant reads chunks';
 assert ad.run('anon', null, 'select count(*)::text from public.knowledge_chunks') like 'ERR:42501:%', 'anon reads chunks';
 assert ad.call(1, format('delete from public.knowledge_chunks where document_id = %L returning 1', ad.d(100))) like 'ERR:42501:%', 'owner deletes chunks';
 assert ad.call(1, format('select public.replace_knowledge_chunks_v1(%L,%L,%L,%L,%L,1,%L)::text', ad.t(1), 'accounting_document', ad.d(100), ad.text_hash(100),
  'x', jsonb_build_array(ad.chunk(1, 0, 'Rechnung 4711')))) like 'ERR:42501:%', 'owner writes chunks';

 -- Strictly per tenant: tenant two cannot store chunks for (or remove those of) tenant one's document.
 v := ad.replace(2, 100, jsonb_build_array(ad.chunk(1, 0, 'Rechnung 4711')));
 assert v::jsonb = '{"stored":false,"reason":"not_indexable"}'::jsonb and ad.chunks(100) = 2, v;
 v := ad.svc(format('select public.delete_knowledge_chunks_v1(%L,%L,%L)::text', ad.t(2), 'accounting_document', ad.d(100)));
 assert v::jsonb = '{"deleted":0}'::jsonb and ad.chunks(100) = 2, v;
 begin
  insert into public.knowledge_chunks(tenant_id, document_id, page, chunk_index, content, text_hash, source_text_hash, token_count, embedding, embedding_model, chunker_version)
   values (ad.t(2), ad.d(100), 1, 9, 'Rechnung 4711', repeat('0', 64), ad.text_hash(100), 1, ad.vec()::text::extensions.halfvec(3072), 'x', 1);
  raise exception 'cross-tenant chunk stored';
 exception when foreign_key_violation or check_violation then null; -- the guard (or the tenant-bound foreign key) refuses it
 end;

 -- Refused without storing: a text hash that is not the current text (stale), a chunk that is not on its page, a
 -- vector of another dimension, an empty list, an unknown subject type.
 v := ad.replace(1, 100, jsonb_build_array(ad.chunk(1, 0, 'Rechnung 4711')), repeat('a', 64));
 assert v::jsonb = '{"stored":false,"reason":"stale"}'::jsonb and ad.chunks(100) = 2, v;
 assert ad.replace(1, 100, jsonb_build_array(ad.chunk(1, 0, 'Summe 119,00 EUR'))) = 'ERR:23514:invalid_chunk', 'chunk from another page';
 assert ad.replace(1, 100, jsonb_build_array(ad.chunk(1, 0, 'Frei erfunden'))) = 'ERR:23514:invalid_chunk', 'chunk not in the text';
 assert ad.replace(1, 100, jsonb_build_array(ad.chunk(3, 0, 'Rechnung 4711'))) = 'ERR:23514:invalid_chunk', 'page beyond the text';
 assert ad.replace(1, 100, jsonb_build_array(ad.chunk(1, 0, 'Rechnung 4711', ad.vec(0.01, 768)))) like 'ERR:22000:%', 'dimension';
 assert ad.replace(1, 100, '[]') like 'ERR:22023:%', 'empty chunk list';
 assert ad.svc(format('select public.knowledge_chunk_state_v1(%L,%L,%L)::text', ad.t(1), 'order', ad.d(100))) like 'ERR:22023:%', 'unknown subject type';
 assert ad.chunks(100) = 2, 'refusals stored nothing and kept the chunks';

 -- Leaves the store at once: kind no longer admitted (a letter: not in part 1), and it cannot be stored then.
 update public.accounting_documents set document_type = 'letter' where id = ad.d(100);
 assert ad.chunks(100) = 0, 'letter keeps chunks';
 v := ad.replace(1, 100, jsonb_build_array(ad.chunk(1, 0, 'Rechnung 4711')));
 assert v::jsonb = '{"stored":false,"reason":"not_indexable"}'::jsonb and ad.chunks(100) = 0, v;
 -- A receipt again; then marked sensitive: chunks gone, and a sensitive document is refused even by a direct insert.
 update public.accounting_documents set document_type = 'receipt' where id = ad.d(100);
 assert ad.replace(1, 100, jsonb_build_array(ad.chunk(1, 0, 'Rechnung 4711'))) not like 'ERR%' and ad.chunks(100) = 1, 'receipt stored';
 v_two := jsonb_build_object('hash', ad.text_hash(100));
 perform ad.call(1, format('select public.update_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(100), '{"sensitive":true}', 'admin_ui'));
 assert (ad.doc(100)).sensitive and ad.chunks(100) = 0, 'sensitive keeps chunks';
 begin
  insert into public.knowledge_chunks(tenant_id, document_id, page, chunk_index, content, text_hash, source_text_hash, token_count, embedding, embedding_model, chunker_version)
   values (ad.t(1), ad.d(100), 1, 0, 'Rechnung 4711', repeat('0', 64), v_two ->> 'hash', 1, ad.vec()::text::extensions.halfvec(3072), 'x', 1);
  raise exception 'chunk of a sensitive document stored';
 exception when check_violation then null;
 end;

 -- Text changed: the old chunks go (the event rebuilds them); rejected: gone; deleted: gone by the foreign key.
 perform ad.upload(1, 1, 101, 101);
 update public.accounting_documents set text_content = 'Kassenbon Bäckerei Summe 4,20', text_status = 'done', text_source = 'device_ocr', document_type = 'receipt' where id = ad.d(101);
 assert ad.replace(1, 101, jsonb_build_array(ad.chunk(1, 0, 'Kassenbon Bäckerei'))) not like 'ERR%' and ad.chunks(101) = 1, 'stored 101';
 update public.accounting_documents set text_content = 'Kassenbon Bäckerei Summe 4,30' where id = ad.d(101);
 assert ad.chunks(101) = 0, 'changed text keeps old chunks';
 assert ad.replace(1, 101, jsonb_build_array(ad.chunk(1, 0, 'Kassenbon Bäckerei'))) not like 'ERR%' and ad.chunks(101) = 1, 'stored again';
 update public.accounting_documents set note = 'nur eine Notiz' where id = ad.d(101);
 assert ad.chunks(101) = 1, 'a note does not touch the chunks';
 perform ad.call(1, format('select public.reject_accounting_document_v1(%L,%L,%L,%L)', ad.t(1), ad.d(101), 'privat', 'admin_ui'));
 assert ad.chunks(101) = 0, 'rejected keeps chunks';
 perform ad.call(1, format('select public.reopen_accounting_document_v1(%L,%L,%L)', ad.t(1), ad.d(101), 'admin_ui'));
 assert ad.replace(1, 101, jsonb_build_array(ad.chunk(1, 0, 'Kassenbon Bäckerei'))) not like 'ERR%' and ad.chunks(101) = 1, 'stored after reopening';
 v := ad.svc(format('select public.delete_knowledge_chunks_v1(%L,%L,%L)::text', ad.t(1), 'accounting_document', ad.d(101)));
 assert v::jsonb = '{"deleted":1}'::jsonb and ad.chunks(101) = 0, v;
 assert ad.replace(1, 101, jsonb_build_array(ad.chunk(1, 0, 'Kassenbon Bäckerei'))) not like 'ERR%' and ad.chunks(101) = 1, 'stored before deletion';
 delete from public.accounting_documents where id = ad.d(101);
 assert ad.chunks(101) = 0, 'deleted document keeps chunks';

 -- A tenant's deletion takes its chunks along.
 insert into public.tenants(id, name, slug, is_active) values (ad.t(8), 'Belege Eight', 'belege-eight', true);
 insert into public.tenant_users(tenant_id, user_id, role) values (ad.t(8), ad.u(1), 'owner');
 perform ad.store(8, 102);
 perform ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,false)', ad.u(1), ad.t(8), ad.d(102),
  ad.path(8, 102), 'Acht.pdf', 'application/pdf', ad.sha(102), 'admin_ui'));
 update public.accounting_documents set text_content = 'Acht Rechnung', text_status = 'done', text_source = 'device_ocr', document_type = 'invoice' where id = ad.d(102);
 v := ad.replace(8, 102, jsonb_build_array(ad.chunk(1, 0, 'Acht Rechnung')));
 assert v not like 'ERR%' and ad.chunks(102) = 1, 'stored for tenant eight: '||v;
 delete from public.tenants where id = ad.t(8);
 assert ad.chunks(102) = 0, 'tenant deletion keeps chunks';
 raise notice 'PASS B-17 Wissenskern chunks: per tenant (RLS, tenant-bound foreign key), service-role writes only, admitted kinds only (no letters, never sensitive), current text and page checked, removed with the source and the tenant';
end $$;

-- B-18 Wissenskern part 2 (202611011301): the search. Owners and admins of the tenant only (staff, other tenants, anon
-- and the service role refused), strictly per tenant, only indexable documents of an admitted kind (never a sensitive
-- or rejected one, no letters), nearest chunks of the same embedding model by cosine distance; a query embedding and its
-- model are required; every hit names chunk, document, page and the document's metadata.
create function ad.vec2(p_first numeric, p_second numeric) returns jsonb language sql immutable as $$
  select jsonb_agg(case when i <= 1536 then p_first else p_second end order by i) from generate_series(1, 3072) i $$;
create function ad.search(p_actor int, p_tenant int, p_vec jsonb, p_model text default 'vertex:gemini-embedding-001', p_limit int default 8) returns text
language sql as $$
  select ad.call(p_actor, format('select public.search_knowledge_chunks_v1(%L,%L,%L,%L)::text', ad.t(p_tenant), p_vec, p_model, p_limit)) $$;
do $$ declare f text := 'public.search_knowledge_chunks_v1(uuid,jsonb,text,integer)'; v jsonb; begin
 assert has_function_privilege('authenticated', f, 'execute'), 'authenticated may not search';
 assert not has_function_privilege('anon', f, 'execute') and not has_function_privilege('service_role', f, 'execute'), 'anon or service role may search';
 assert (select prosecdef from pg_proc where oid = f::regprocedure), 'search is not security definer';

 -- Two invoices of tenant one (tomatoes on page 2 of the first; flour on the second), one of tenant two.
 perform ad.upload(1, 1, 110, 110);
 update public.accounting_documents set text_content = E'Metro Deutschland GmbH Rechnung 9001\fTomaten 24,00 EUR Lieferung Oktober',
  text_status = 'done', text_source = 'device_ocr', document_type = 'invoice', supplier_name = 'Metro', document_date = '2026-10-03' where id = ad.d(110);
 assert ad.replace(1, 110, jsonb_build_array(ad.chunk(1, 0, 'Metro Deutschland GmbH Rechnung 9001', ad.vec2(0, 1)),
  ad.chunk(2, 1, 'Tomaten 24,00 EUR Lieferung Oktober', ad.vec2(1, 0)))) not like 'ERR%', 'stored 110';
 perform ad.upload(1, 1, 111, 111);
 update public.accounting_documents set text_content = 'Mühle Nord Mehl 25 kg 18,50 EUR', text_status = 'done', text_source = 'device_ocr',
  document_type = 'receipt' where id = ad.d(111);
 assert ad.replace(1, 111, jsonb_build_array(ad.chunk(1, 0, 'Mühle Nord Mehl 25 kg 18,50 EUR', ad.vec2(1, 0.2)))) not like 'ERR%', 'stored 111';
 perform ad.store(2, 112);
 perform ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,null,%L,false,false)', ad.u(4), ad.t(2), ad.d(112),
  ad.path(2, 112), 'Zwei.pdf', 'application/pdf', ad.sha(112), 'admin_ui'));
 update public.accounting_documents set text_content = 'Tomaten Großhandel Zwei', text_status = 'done', text_source = 'device_ocr', document_type = 'invoice' where id = ad.d(112);
 assert ad.replace(2, 112, jsonb_build_array(ad.chunk(1, 0, 'Tomaten Großhandel Zwei', ad.vec2(1, 0)))) not like 'ERR%', 'stored 112';

 -- Vector search: nearest first, citation fields, only the tenant's own chunks and only of the same model.
 v := ad.search(1, 1, ad.vec2(1, 0))::jsonb;
 assert jsonb_array_length(v -> 'hits') = 3 and not (v ? 'mode'), v::text;
 assert v -> 'hits' -> 0 ->> 'documentId' = ad.d(110)::text and (v -> 'hits' -> 0 ->> 'page')::int = 2 and (v -> 'hits' -> 0 ->> 'chunkIndex')::int = 1
  and v -> 'hits' -> 0 ->> 'content' = 'Tomaten 24,00 EUR Lieferung Oktober' and (v -> 'hits' -> 0 ->> 'score')::numeric > 0.99
  and v -> 'hits' -> 0 -> 'document' ->> 'type' = 'invoice' and v -> 'hits' -> 0 -> 'document' ->> 'supplierName' = 'Metro'
  and v -> 'hits' -> 0 -> 'document' ->> 'documentDate' = '2026-10-03' and v -> 'hits' -> 0 -> 'document' ? 'fileName', v::text;
 assert v -> 'hits' -> 1 ->> 'documentId' = ad.d(111)::text and v -> 'hits' -> 2 ->> 'documentId' = ad.d(110)::text, 'vector order '||v::text;
 assert (v -> 'hits' -> 0 ->> 'chunkId')::uuid = (select id from public.knowledge_chunks where document_id = ad.d(110) and chunk_index = 1), 'chunk id';
 assert not (v::text like '%' || ad.d(112)::text || '%'), 'other tenant in the hits';
 assert jsonb_array_length((ad.search(2, 1, ad.vec2(1, 0), 'vertex:gemini-embedding-001', 1)::jsonb) -> 'hits') = 1, 'admin searches with a limit';
 assert jsonb_array_length((ad.search(1, 1, ad.vec2(1, 0), 'vertex:other-model')::jsonb) -> 'hits') = 0, 'chunks of another model compared';
 v := ad.search(4, 2, ad.vec2(1, 0))::jsonb;
 assert jsonb_array_length(v -> 'hits') = 1 and v -> 'hits' -> 0 ->> 'documentId' = ad.d(112)::text, 'tenant two sees its own only '||v::text;

 -- Refused: staff, another tenant's owner, anon, the service role; invalid input.
 assert ad.search(3, 1, ad.vec2(1, 0)) = 'ERR:42501:', 'staff searches';
 assert ad.search(4, 1, ad.vec2(1, 0)) = 'ERR:42501:', 'other tenant searches';
 assert ad.run('anon', null, format('select public.search_knowledge_chunks_v1(%L,%L,%L)::text', ad.t(1), ad.vec2(1, 0), 'vertex:gemini-embedding-001')) like 'ERR:42501:%', 'anon searches';
 assert ad.svc(format('select public.search_knowledge_chunks_v1(%L,%L,%L)::text', ad.t(1), ad.vec2(1, 0), 'vertex:gemini-embedding-001')) like 'ERR:42501:%', 'service role searches';
 assert ad.search(1, 1, null) like 'ERR:22023:%', 'search without embedding';
 assert ad.search(1, 1, ad.vec(0.01, 768)) like 'ERR:22023:%', 'wrong dimension';
 assert ad.search(1, 1, ad.vec2(1, 0), null) like 'ERR:22023:%', 'embedding without model';

 -- Never a rejected or not admitted document, even if its chunks were still there (cleanup trigger off for the test).
 -- A sensitive document cannot keep text (accounting_documents_sensitive_no_text), so it is never indexable at all.
 alter table public.accounting_documents disable trigger accounting_documents_knowledge_cleanup;
 update public.accounting_documents set document_type = 'letter' where id = ad.d(110);
 assert ad.chunks(110) = 2, 'test setup: chunks kept';
 assert not (ad.search(1, 1, ad.vec2(1, 0)) like '%' || ad.d(110)::text || '%'), 'letter found';
 update public.accounting_documents set document_type = 'invoice', status = 'rejected' where id = ad.d(110);
 assert not (ad.search(1, 1, ad.vec2(1, 0)) like '%' || ad.d(110)::text || '%'), 'rejected document found';
 alter table public.accounting_documents enable trigger accounting_documents_knowledge_cleanup;
 raise notice 'PASS B-18 Wissenskern search: owners and admins of the tenant only, strictly per tenant, same model by cosine distance with a required query embedding, never rejected documents or letters, chunk/document/page for citations';
end $$;

-- B-19 e-mails as their own record (202611030301): an inbound mail or an uploaded Outlook file keeps subject, sender,
-- date and text and links the documents it brought; once per Message-ID; owners and admins of the tenant read it; a
-- sensitive mail (Worker rule, upload mark, sensitive attachment, marked later) keeps no text; no knowledge event.
create function ad.mail(p_tenant int, p_doc_ids int[], p_mail jsonb, p_source text default 'email', p_actor int default null) returns text language sql as $$
  select ad.svc(format('select public.record_accounting_document_mail_v1(%L,%L,%L,%L,%L,%L)::text', ad.t(p_tenant), p_source, p_mail,
    (select array_agg(ad.d(i)) from unnest(p_doc_ids) i), case when p_actor is not null then ad.u(p_actor) end, 'admin_ui')) $$;
create function ad.receive(p_tenant int, p_doc int, p_message_id text, p_sensitive boolean default false) returns text language plpgsql as $$
begin
  perform ad.store(p_tenant, p_doc);
  return ad.svc(format('select public.receive_accounting_document_v1(%L,%L,%L,%L,%L,2048,%L,%L,null,%L,false)::text', ad.t(p_tenant), ad.d(p_doc),
    ad.path(p_tenant, p_doc), 'Anhang ' || p_doc || '.pdf', 'application/pdf', ad.sha(p_doc),
    jsonb_build_object('from', 'buchhaltung@lieferant.example', 'subject', 'Rechnung', 'messageId', p_message_id), p_sensitive));
end $$;

do $$ declare v text; m jsonb; v_mail uuid; v_count int; begin
 perform ad.settings(4, 2, '{"inboundSenders":["@lieferant.example"],"inboundEnabled":true}');
 assert ad.receive(2, 201, '<mail1@lieferant.example>') not like 'ERR%' and ad.receive(2, 202, '<mail1@lieferant.example>') not like 'ERR%', 'attachments received';
 perform ad.receive(2, 203, '<other@lieferant.example>');

 -- Recorded with its text; only this tenant's documents of the same mail are linked (not another mail's, not tenant one's).
 v := ad.mail(2, array[201, 202, 203, 30], ('{"messageId":"<mail1@lieferant.example>","subject":"Rechnung\nOktober","from":"Buchhaltung@Lieferant.example",'
  || '"fromName":"Dilek Ünal","date":"2026-10-29T09:14:00+01:00","text":"Sehr geehrter Herr Mustermann,\r\n\r\nanbei die Rechnung.\u0007","sensitive":false}')::jsonb);
 m := v::jsonb;
 v_mail := (m ->> 'id')::uuid;
 assert m ->> 'source' = 'email' and m ->> 'subject' = 'Rechnung Oktober' and m ->> 'fromAddress' = 'buchhaltung@lieferant.example' and m ->> 'fromName' = 'Dilek Ünal'
  and (m ->> 'sentAt')::timestamptz = '2026-10-29 08:14:00+00' and (m ->> 'hasText')::boolean and not (m ->> 'sensitive')::boolean
  and not (m ->> 'duplicateDelivery')::boolean and (m ->> 'linked')::int = 2 and jsonb_array_length(m -> 'attachments') = 2 and not m ? 'text', v;
 assert (select text_content from public.accounting_document_mails where id = v_mail) = E'Sehr geehrter Herr Mustermann,\n\nanbei die Rechnung.', 'text cleaned';
 assert (select mail_id from public.accounting_documents where id = ad.d(203)) is null and (select mail_id from public.accounting_documents where id = ad.d(30)) is null,
  'foreign documents linked';
 assert (select action || ':' || (next ->> 'attachments') || ':' || (next ->> 'characters') from public.tenant_admin_audit_events where target = v_mail::text) = 'mail.received:2:51',
  'received audited with counts only';
 assert not exists (select 1 from public.tenant_admin_audit_events where target = v_mail::text and (next::text like '%Rechnung%' or next::text like '%lieferant%')),
  'no content in the audit';
 -- The mail is no Beleg: no status, no job, nothing for the knowledge store.
 assert not exists (select 1 from public.integration_jobs where subject_id = v_mail), 'job for a mail';
 assert ad.svc(format('select public.knowledge_subject_v1(%L,%L,%L)::text', ad.t(2), 'accounting_document_mail', v_mail)) like 'ERR:22023:%', 'mails are no knowledge subject';

 -- Redelivery: one mail, text kept, unlinked documents of the same mail linked now.
 assert ad.receive(2, 204, '<mail1@lieferant.example>') not like 'ERR%', 'third attachment';
 m := ad.mail(2, array[204], '{"messageId":"<mail1@lieferant.example>","text":"anders"}')::jsonb;
 assert (m ->> 'id')::uuid = v_mail and (m ->> 'duplicateDelivery')::boolean and (m ->> 'linked')::int = 1 and jsonb_array_length(m -> 'attachments') = 3, m::text;
 assert (select count(*) from public.accounting_document_mails where tenant_id = ad.t(2)) = 1
  and (select text_content from public.accounting_document_mails where id = v_mail) like 'Sehr geehrter%', 'redelivery changed the mail';

 -- Reading: owners and admins of the tenant (list with counts, detail with text and history, the document's detail names its mail).
 v := ad.member(ad.u(4), format('select public.list_accounting_document_mails_v1(%L)::text', ad.t(2)));
 assert (v::jsonb ->> 'count')::int = 1 and v::jsonb -> 'mails' -> 0 ->> 'id' = v_mail::text and not (v::jsonb -> 'mails' -> 0) ? 'text', v;
 v := ad.member(ad.u(4), format('select public.get_accounting_document_mail_v1(%L,%L)::text', ad.t(2), v_mail));
 assert v::jsonb ->> 'text' like 'Sehr geehrter%' and v::jsonb -> 'history' -> 0 ->> 'action' = 'mail.received' and v::jsonb ->> 'messageId' = '<mail1@lieferant.example>', v;
 v := ad.member(ad.u(4), format('select public.get_accounting_document_v1(%L,%L)::text', ad.t(2), ad.d(201)));
 assert v::jsonb ->> 'mailId' = v_mail::text and v::jsonb -> 'mail' ->> 'subject' = 'Rechnung Oktober' and jsonb_array_length(v::jsonb -> 'mail' -> 'attachments') = 3
  and not (v::jsonb -> 'mail') ? 'text', v;
 v := ad.member(ad.u(4), format('select public.list_accounting_documents_v1(%L)::text', ad.t(2)));
 assert (v::jsonb -> 'counts' ->> 'mails')::int = 1 and (select bool_or(d ->> 'mailId' = v_mail::text) from jsonb_array_elements(v::jsonb -> 'documents') d), v;
 assert ad.call(1, format('select public.get_accounting_document_mail_v1(%L,%L)::text', ad.t(2), v_mail)) = 'ERR:42501:', 'other tenant reads';
 assert ad.call(3, format('select public.list_accounting_document_mails_v1(%L)::text', ad.t(1))) = 'ERR:42501:', 'staff reads';
 assert ad.run('anon', null, format('select public.list_accounting_document_mails_v1(%L)::text', ad.t(2))) like 'ERR:42501:%', 'anon reads';
 assert ad.member(ad.u(4), format('select public.get_accounting_document_mail_v1(%L,%L)::text', ad.t(2), gen_random_uuid())) = 'ERR:P0002:mail_not_found', 'unknown mail';
 assert ad.member(ad.u(1), format('select count(*)::text from public.accounting_document_mails where tenant_id = %L', ad.t(2))) = '0', 'RLS: other tenant';
 assert ad.member(ad.u(4), format('select count(*)::text from public.accounting_document_mails where tenant_id = %L', ad.t(2))) = '1', 'RLS: own tenant';
 assert ad.member(ad.u(4), format('update public.accounting_document_mails set text_content = null where id = %L', v_mail)) like 'ERR:42501:%', 'member writes the table';

 -- An attachment marked sensitive takes the mail's text with it (audited without content); the mail keeps no text.
 v := ad.member(ad.u(4), format('select public.update_accounting_document_v1(%L,%L,%L,%L)::text', ad.t(2), ad.d(202), '{"sensitive":true}', 'admin_ui'));
 assert v not like 'ERR%', v;
 assert (select sensitive and text_content is null from public.accounting_document_mails where id = v_mail), 'mail text kept after a sensitive attachment';
 assert (select next ->> 'reason' from public.tenant_admin_audit_events where target = v_mail::text and action = 'mail.sensitive') = 'attachment_sensitive', 'cascade audited';
 begin
  update public.accounting_document_mails set text_content = 'x' where id = v_mail;
  raise exception 'sensitive mail took text';
 exception when check_violation then null;
 end;

 -- A new mail marked sensitive by the Worker's rule, or with a sensitive attachment, never stores its text.
 perform ad.receive(2, 205, '<krank@lieferant.example>', true);
 m := ad.mail(2, array[205], '{"messageId":"<krank@lieferant.example>","subject":"AU","text":"Diagnose ..."}')::jsonb;
 assert (m ->> 'sensitive')::boolean and not (m ->> 'hasText')::boolean, m::text;
 m := ad.mail(2, array[]::int[], '{"messageId":"<regel@lieferant.example>","text":"Diagnose ...","sensitive":true}')::jsonb;
 assert (m ->> 'sensitive')::boolean and not (m ->> 'hasText')::boolean, m::text;

 -- A member marks a mail sensitive: the text goes at once and the mark stays (it cannot be lifted). Staff and other tenants refused.
 m := ad.mail(2, array[203], '{"messageId":"<other@lieferant.example>","text":"Bitte Lieferschein beachten","date":"kein Datum","from":"kein absender"}')::jsonb;
 assert (m ->> 'hasText')::boolean and m ->> 'sentAt' is null and m ->> 'fromAddress' is null and (m ->> 'linked')::int = 1, m::text;
 assert ad.call(1, format('select public.set_accounting_document_mail_sensitive_v1(%L,%L,%L)::text', ad.t(2), m ->> 'id', 'admin_ui')) = 'ERR:42501:', 'other tenant marks';
 v := ad.member(ad.u(4), format('select public.set_accounting_document_mail_sensitive_v1(%L,%L,%L)::text', ad.t(2), m ->> 'id', 'admin_ui'));
 -- (One transaction here: all history entries share a time, so they are found by content, not position.)
 assert (v::jsonb ->> 'sensitive')::boolean and v::jsonb ->> 'text' is null
  and v::jsonb -> 'history' @> '[{"action":"mail.sensitive","source":"admin_ui","detail":{"reason":"marked","charactersRemoved":27}}]', v;
 v := ad.member(ad.u(4), format('select public.set_accounting_document_mail_sensitive_v1(%L,%L,%L)::text', ad.t(2), m ->> 'id', 'admin_ui'));
 assert (v::jsonb ->> 'sensitive')::boolean and v::jsonb ->> 'text' is null, v;
 assert (select count(*) from public.tenant_admin_audit_events where target = m ->> 'id' and action = 'mail.sensitive') = 1, 'marking again is no new event';

 -- An uploaded Outlook file: owners and admins of an active tenant; only uploaded documents are linked; who uploaded it is kept.
 assert ad.upload(4, 2, 206, 206) not like 'ERR%', 'upload 206';
 m := ad.mail(2, array[206, 201], '{"messageId":"<outlook@steuer.example>","subject":"Unterlagen","text":"Hallo"}', 'upload', 4)::jsonb;
 assert m ->> 'source' = 'upload' and m ->> 'createdBy' = 'owner-two@example.invalid' and (m ->> 'linked')::int = 1, m::text;
 assert (select action || ':' || source || ':' || actor_role from public.tenant_admin_audit_events where target = m ->> 'id') = 'mail.uploaded:admin_ui:owner', 'upload audited';
 assert ad.mail(2, array[]::int[], '{"messageId":"<x@steuer.example>"}', 'upload', 1) = 'ERR:42501:', 'upload by another tenant''s owner';
 assert ad.mail(3, array[]::int[], '{"messageId":"<x@steuer.example>"}', 'upload', 5) = 'ERR:42501:', 'upload while suspended';

 -- Refused: no Message-ID, unknown source, too many documents, inbound address off.
 assert ad.mail(2, array[]::int[], '{"subject":"ohne Id"}') = 'ERR:22023:invalid_input', 'no message id';
 assert ad.mail(2, array[]::int[], '{"messageId":"<a@b>"}', 'fax') = 'ERR:22023:invalid_input', 'source';
 assert ad.mail(2, (select array_agg(g) from generate_series(1, 51) g), '{"messageId":"<a@b>"}') = 'ERR:22023:invalid_input', 'too many documents';
 perform ad.settings(4, 2, '{"inboundEnabled":false}');
 assert ad.mail(2, array[]::int[], '{"messageId":"<late@lieferant.example>"}') = 'ERR:55000:inbound_disabled', 'inbound off';
 assert ad.run('authenticated', ad.u(4), format('select public.record_accounting_document_mail_v1(%L,%L,%L)::text', ad.t(2), 'email', '{"messageId":"<a@b>"}')) like 'ERR:42501:%',
  'member calls the Worker RPC';

 -- Gone with the tenant.
 select count(*) into v_count from public.accounting_document_mails where tenant_id = ad.t(2);
 assert v_count = 5, 'mails of tenant two: ' || v_count;
 raise notice 'PASS B-19 e-mails: recorded once per Message-ID with cleaned text, linked to the same mail''s documents of the tenant only, read by owners/admins of the tenant (RLS, list, detail, the document''s mail), sensitive mails keep no text (rule, upload mark, sensitive attachment, marked later; lifting keeps it gone), uploads by managers of an active tenant, audited without content, no job or knowledge subject';
end $$;
