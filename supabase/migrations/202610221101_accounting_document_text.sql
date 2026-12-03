-- Belege: the text of a document (docs/BELEGE.md "Text erkennen"). Every PDF and photo gets its text recognized right
-- after the upload, for filing and for a later filing assistant:
-- * with the platform's AI (Claude in Amazon Bedrock, EU region, retention none) when it is set up and the tenant
--   switched it on: the extraction job returns the text of each page together with the field suggestions;
-- * otherwise on the uploader's device (text recognition in the browser, the file does not leave the device for it)
--   through set_accounting_document_text_v1;
-- * if neither happened, the document waits ('waiting_ai': "Text wird ausgelesen, sobald KI eingerichtet ist") and the
--   Worker's cron queues it for the AI once that is set up and switched on (queue_waiting_accounting_documents_v1),
--   together with unedited documents whose fields were never read, so nobody has to type the fields.
-- Sensitive letters (Art. 9/10 GDPR) keep no text and are never recognized; marking one clears its text. E-invoices
-- (XML) carry their data already. text_pages counts the pages of the document; a text with fewer pages (form feeds)
-- covers only the first of them (a long PDF read on a device, or by the AI when its full text does not fit).
-- Changes: new columns, create or replace of accounting_document_insert, accounting_document_json,
-- update_accounting_document_v1 and set_accounting_document_settings_v1 (same signatures, same grants), a new signature
-- for record_accounting_document_extraction_v1 (added optional parameters; the old calls keep working), new functions
-- with explicit grants. No table is added.

-- ---------------------------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------------------------
alter table public.accounting_documents
  -- Recognized text, pages separated by a form feed (\f).
  add column text_content text check (text_content is null or length(text_content) <= 200000),
  -- none: no text is recognized (sensitive letter, e-invoice); pending: the AI reads it; waiting_ai: waits for the AI
  -- (or a device); done: recognized (text_content may be null for a page without legible text); failed: not readable.
  add column text_status text not null default 'none' check (text_status in ('none','pending','waiting_ai','done','failed')),
  -- device_ocr: text recognition on the uploader's device; pdf_text: the text layer of a PDF, read on the device; ai.
  add column text_source text check (text_source is null or text_source in ('device_ocr','pdf_text','ai')),
  -- Pages of the document (the text may cover only the first of them).
  add column text_pages integer check (text_pages is null or text_pages between 1 and 500),
  add column text_at timestamptz,
  add constraint accounting_documents_sensitive_no_text check (not sensitive or text_content is null);

update public.accounting_documents set text_status = case when sensitive or mime_type = 'application/xml' then 'none'
  when extraction_status = 'pending' then 'pending' else 'waiting_ai' end;

-- What waits for the AI (queue_waiting_accounting_documents_v1).
create index accounting_documents_ai_waiting_idx on public.accounting_documents(created_at)
  where text_status = 'waiting_ai' or (status = 'review' and edited_at is null and extraction_status = 'none');

-- Recognized text as stored: line ends normalized, control characters other than tab, line feed and form feed (page
-- break) removed, trailing spaces and long runs of empty lines cut, at most 200000 characters; null when no page has
-- text. Empty first or last pages keep their page break.
create function public.accounting_clean_text(p text) returns text
language sql immutable set search_path = pg_catalog, pg_temp as $$
  select case when btrim(t, E' \n\t\f') <> '' then btrim(t, E' \n\t') end
  from (select left(regexp_replace(regexp_replace(regexp_replace(replace(replace(p, E'\r\n', E'\n'), E'\r', E'\n'),
    '[\x01-\x08\x0b\x0e-\x1f\x7f]', '', 'g'), '[ \t]+\n', E'\n', 'g'), '\n{4,}', E'\n\n\n', 'g'), 200000) as t) x;
$$;
revoke all on function public.accounting_clean_text(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- New documents start with their text state; the JSON carries it (the detail also the text)
-- ---------------------------------------------------------------------------------------------
create or replace function public.accounting_document_insert(
  p_tenant_id uuid, p_document_id uuid, p_source text, p_path text, p_file_name text, p_mime_type text, p_size_bytes integer,
  p_sha256 text, p_extraction jsonb, p_actor uuid, p_email jsonb, p_sensitive boolean, p_ai_ready boolean
) returns public.accounting_documents language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_meta jsonb; v_extraction jsonb := public.accounting_clean_extraction(p_extraction); v_ai boolean; begin
  if p_document_id is null or public.accounting_document_object_tenant('accounting-documents', p_path) is distinct from p_tenant_id
     or split_part(split_part(p_path, '/', 2), '.', 1) <> p_document_id::text then
    raise exception 'Path must be <tenant id>/<document id>.<ext>' using errcode = '22023', hint = 'invalid_file';
  end if;
  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'accounting-documents' and o.name = p_path;
  if not found or coalesce(v_meta ->> 'mimetype', '') <> p_mime_type or coalesce((v_meta ->> 'size')::bigint, -1) <> p_size_bytes then
    raise exception 'Store the original in Storage first' using errcode = '22023', hint = 'invalid_file';
  end if;
  v_ai := v_extraction is null and p_mime_type <> 'application/xml' and not coalesce(p_sensitive, false) and coalesce(p_ai_ready, false)
    and public.accounting_ai_enabled(p_tenant_id);
  insert into public.accounting_documents(id, tenant_id, source, file_path, file_name, mime_type, size_bytes, sha256, extraction, extraction_status,
    email_from, email_subject, email_message_id, received_at, created_by, sensitive, text_status)
  values (p_document_id, p_tenant_id, p_source, p_path, left(btrim(regexp_replace(p_file_name, '[[:cntrl:]/\\]', '_', 'g')), 200), p_mime_type,
    p_size_bytes, p_sha256, v_extraction, case when v_extraction is not null then 'done' when v_ai then 'pending' else 'none' end,
    left(p_email ->> 'from', 254), left(p_email ->> 'subject', 300), left(p_email ->> 'messageId', 300), case when p_email is not null then now() end, p_actor,
    coalesce(p_sensitive, false),
    -- The text: none for a sensitive letter or an e-invoice; read with the AI together with the fields when the AI reads the
    -- document; otherwise it waits for the AI (the admin recognizes it on the device right after the upload).
    case when coalesce(p_sensitive, false) or p_mime_type = 'application/xml' then 'none' when v_ai then 'pending' else 'waiting_ai' end)
  returning * into d;
  if v_extraction is not null then
    perform public.accounting_apply_suggestions(d.id);
    select * into d from public.accounting_documents where id = d.id;
  elsif v_ai then
    perform public.enqueue_integration_job(p_tenant_id, 'document_ai', 'document.extract', 'accounting_document', d.id, '{}'::jsonb, true);
  end if;
  return d;
end $$;
revoke all on function public.accounting_document_insert(uuid, uuid, text, text, text, text, integer, text, jsonb, uuid, jsonb, boolean, boolean) from public, anon, authenticated;

create or replace function public.accounting_document_json(d public.accounting_documents, p_detail boolean default false) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', d.id, 'source', d.source, 'status', d.status, 'sendState', d.send_state, 'sendError', d.send_error,
    'fileName', d.file_name, 'mimeType', d.mime_type, 'sizeBytes', d.size_bytes, 'path', d.file_path,
    'supplierName', d.supplier_name, 'invoiceNumber', d.invoice_number, 'documentDate', d.document_date,
    'totalCents', d.total_cents, 'vatCents', d.vat_cents, 'currency', d.currency, 'category', d.category,
    'documentType', d.document_type, 'note', d.note, 'sensitive', d.sensitive, 'extraction', d.extraction, 'extractionStatus', d.extraction_status,
    'textStatus', d.text_status, 'textSource', d.text_source, 'textPages', d.text_pages, 'textAt', d.text_at,
    'emailFrom', d.email_from, 'emailSubject', d.email_subject, 'receivedAt', d.received_at,
    'createdAt', d.created_at, 'updatedAt', d.updated_at, 'editedAt', d.edited_at,
    'createdBy', (select email from auth.users where id = d.created_by),
    'reviewedAt', d.reviewed_at, 'reviewedBy', (select email from auth.users where id = d.reviewed_by), 'rejectReason', d.reject_reason,
    'approvedAt', d.approved_at, 'sentAt', d.sent_at, 'sentTo', d.sent_to, 'sendNo', d.send_no, 'sentNo', d.sent_no,
    'hints', public.accounting_document_hints(d))
  || case when not p_detail then '{}'::jsonb else jsonb_build_object(
    'text', d.text_content,
    'duplicates', public.accounting_document_duplicates(d),
    -- Newest first; within one transaction (same time) a send request comes after the approval it belongs to.
    'history', (select coalesce(jsonb_agg(e order by e ->> 'at' desc, rank desc), '[]'::jsonb) from (select u.e,
        case when u.e ->> 'action' in ('document.send_requested','document.resend_requested') then 1 else 0 end as rank from (
      select jsonb_build_object('at', a.created_at, 'kind', 'action', 'action', a.action, 'source', a.source,
        'actor', (select email from auth.users where id = a.actor_user_id), 'detail', a.next) e
      from public.tenant_admin_audit_events a where a.tenant_id = d.tenant_id and a.target = d.id::text
      union all
      select jsonb_build_object('at', s.created_at, 'kind', 'job', 'action', s.kind, 'outcome', s.outcome, 'message', s.message, 'errorCode', s.error_code)
      from public.integration_sync_events s where s.tenant_id = d.tenant_id and s.subject_id = d.id) u(e)
      order by u.e ->> 'at' desc limit 50) h)) end;
$$;
revoke all on function public.accounting_document_json(public.accounting_documents, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The AI's answer: field suggestions (documents to be checked) and the text of each page
-- ---------------------------------------------------------------------------------------------
drop function public.record_accounting_document_extraction_v1(uuid, uuid, text, jsonb);
-- Result of an extraction job: suggestions and text (status done) or why there are none (failed: unreadable;
-- unavailable: the platform's AI is not set up, the text and the fields wait for it (extraction back to 'none', queued
-- again once it is); unsupported: too large or a format the AI does not read, stored as extraction 'unavailable'). Only a job that was asked for the fields (extraction pending on a document still to be checked) changes
-- them: its suggestions fill the empty fields of a document nobody has edited yet. The text (pages in p_text separated
-- by a form feed, p_text_pages the pages of the document) replaces a text recognized on a device. A sensitive letter
-- keeps nothing.
create function public.record_accounting_document_extraction_v1(p_tenant_id uuid, p_document_id uuid, p_status text, p_result jsonb default null,
  p_text text default null, p_text_pages integer default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_text text := public.accounting_clean_text(p_text); v_fields boolean; v_new_text boolean; begin
  if p_status is null or p_status not in ('done','failed','unavailable','unsupported') then raise exception 'Invalid status' using errcode = '22023'; end if;
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  -- Marked sensitive while the AI was reading: its answer is dropped.
  -- Suggestions only when they were asked for and the document is still to be checked; a decided one only gets its text.
  v_fields := not d.sensitive and d.status = 'review' and d.extraction_status = 'pending';
  v_new_text := not d.sensitive and p_status = 'done' and v_text is not null;
  update public.accounting_documents set updated_at = now(),
    extraction_status = case when d.sensitive or d.extraction_status = 'pending' and d.status <> 'review' then 'none'
      when not v_fields then d.extraction_status when p_status = 'unsupported' then 'unavailable' when p_status = 'unavailable' then 'none' else p_status end,
    extraction = case when v_fields and p_status = 'done' then public.accounting_clean_extraction(p_result) else extraction end,
    text_content = case when d.sensitive then null when v_new_text then v_text else text_content end,
    text_source = case when d.sensitive then null when v_new_text then 'ai' else text_source end,
    text_pages = case when d.sensitive then null when v_new_text then case when p_text_pages between 1 and 500 then p_text_pages end else text_pages end,
    text_at = case when d.sensitive then null when v_new_text then now() else text_at end,
    text_status = case when d.sensitive then 'none' when v_new_text then 'done' when d.text_status <> 'pending' then d.text_status
      when p_status = 'done' then 'done' when p_status = 'unavailable' then 'waiting_ai' else 'failed' end
  where id = d.id;
  if v_fields and p_status = 'done' then perform public.accounting_apply_suggestions(d.id); end if;
  select * into d from public.accounting_documents where id = d.id;
  return public.accounting_document_json(d);
end $$;
revoke all on function public.record_accounting_document_extraction_v1(uuid, uuid, text, jsonb, text, integer) from public, anon, authenticated;
grant execute on function public.record_accounting_document_extraction_v1(uuid, uuid, text, jsonb, text, integer) to service_role;

-- Documents waiting for the AI, of active tenants that switched it on: their text waits for it, or they are still to be
-- checked, nobody has edited them and their fields were never read (uploaded while the AI was not set up or off; the
-- device may have recognized the text meanwhile). Queued for reading: the text where it waits, field suggestions for
-- unedited documents still to be checked, so nobody has to type the fields. Never sensitive letters or e-invoices; a
-- file the AI cannot read (extraction 'unavailable', text 'failed') is not queued again. Called by the Worker's cron once
-- the platform's AI is set up. Returns how many were queued.
create function public.queue_waiting_accounting_documents_v1(p_limit integer default 20) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_count integer := 0; begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid limit' using errcode = '22023'; end if;
  for d in select x.* from public.accounting_documents x join public.tenants t on t.id = x.tenant_id and t.is_active
      where (x.text_status = 'waiting_ai' or (x.status = 'review' and x.edited_at is null and x.extraction_status = 'none'))
        and not x.sensitive and x.mime_type <> 'application/xml' and public.accounting_ai_enabled(x.tenant_id)
      order by x.created_at limit p_limit for update of x skip locked loop
    update public.accounting_documents set updated_at = now(),
      text_status = case when text_status = 'waiting_ai' then 'pending' else text_status end,
      extraction_status = case when status = 'review' and edited_at is null and extraction_status = 'none' then 'pending' else extraction_status end
    where id = d.id;
    perform public.enqueue_integration_job(d.tenant_id, 'document_ai', 'document.extract', 'accounting_document', d.id, '{}'::jsonb, true);
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;
revoke all on function public.queue_waiting_accounting_documents_v1(integer) from public, anon, authenticated;
grant execute on function public.queue_waiting_accounting_documents_v1(integer) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Members (owners and admins): the text recognized on their device
-- ---------------------------------------------------------------------------------------------
-- Stores the text an owner's or admin's device recognized (p_method device_ocr: text recognition of the page images;
-- pdf_text: the text layer of a PDF). Pages separated by a form feed; p_pages the pages of the document (more than the
-- text has when only the first pages were read). Refused for a sensitive letter and an e-invoice;
-- a text the AI read stays (answered unchanged). Any status: filing a letter does not stop its text from arriving.
create function public.set_accounting_document_text_v1(p_tenant_id uuid, p_document_id uuid, p_text text, p_pages integer default null,
  p_method text default 'device_ocr', p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; v_text text := public.accounting_clean_text(p_text); begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if d.sensitive then perform public.accounting_document_refuse('sensitive', 'A sensitive document keeps no recognized text; lift the mark first'); end if;
  if d.mime_type = 'application/xml' then perform public.accounting_document_refuse('invalid_status', 'An e-invoice carries its data already'); end if;
  if p_method is null or p_method not in ('device_ocr','pdf_text') then perform public.accounting_document_refuse('invalid_fields', 'method must be device_ocr or pdf_text'); end if;
  if length(p_text) > 400000 then perform public.accounting_document_refuse('invalid_fields', 'text is too long'); end if;
  if d.text_status = 'done' and d.text_source = 'ai' then return public.accounting_document_json(d, true); end if;
  update public.accounting_documents set text_content = v_text, text_status = 'done', text_source = p_method,
    text_pages = case when p_pages between 1 and 500 then p_pages end, text_at = now(), updated_at = now()
  where id = d.id returning * into d;
  perform public.accounting_document_audit(d, auth.uid(), v_role, p_source, 'document.text_recognized', null,
    jsonb_build_object('method', p_method, 'pages', d.text_pages, 'characters', coalesce(length(v_text), 0)));
  return public.accounting_document_json(d, true);
end $$;
revoke all on function public.set_accounting_document_text_v1(uuid, uuid, text, integer, text, text) from public, anon;
grant execute on function public.set_accounting_document_text_v1(uuid, uuid, text, integer, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Marking a letter sensitive clears its text; switching the AI off lets waiting texts wait again
-- ---------------------------------------------------------------------------------------------
create or replace function public.update_accounting_document_v1(p_tenant_id uuid, p_document_id uuid, p_fields jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; v_next public.accounting_documents%rowtype; v_key text; v_text text;
  v_job public.integration_jobs%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if d.status <> 'review' then perform public.accounting_document_refuse('invalid_status', 'Only a document to be checked can be changed; reopen it first'); end if;
  if p_fields is null or jsonb_typeof(p_fields) <> 'object' then perform public.accounting_document_refuse('invalid_fields', 'fields must be an object'); end if;
  v_next := d;
  for v_key in select jsonb_object_keys(p_fields) loop
    v_text := nullif(btrim(p_fields ->> v_key), '');
    case v_key
      when 'supplierName' then v_next.supplier_name := v_text;
      when 'invoiceNumber' then v_next.invoice_number := v_text;
      when 'category' then v_next.category := v_text;
      when 'note' then v_next.note := v_text;
      when 'documentDate' then
        begin
          v_next.document_date := case when v_text is null then null when v_text ~ '^\d{4}-\d{2}-\d{2}$' then v_text::date end;
        exception when others then v_next.document_date := null;
        end;
        if v_text is not null and (v_next.document_date is null or v_next.document_date not between date '2000-01-01' and current_date + 366) then
          perform public.accounting_document_refuse('invalid_fields', 'documentDate must be a date (YYYY-MM-DD)');
        end if;
      when 'totalCents', 'vatCents' then
        if v_text is not null and (jsonb_typeof(p_fields -> v_key) <> 'number' or v_text !~ '^-?\d{1,11}$') then
          perform public.accounting_document_refuse('invalid_fields', v_key || ' must be a whole number of cents');
        end if;
        if v_key = 'totalCents' then v_next.total_cents := v_text::bigint; else v_next.vat_cents := v_text::bigint; end if;
      when 'currency' then
        if coalesce(v_text, '') !~ '^[A-Z]{3}$' then perform public.accounting_document_refuse('invalid_fields', 'currency must be an ISO code such as EUR'); end if;
        v_next.currency := v_text;
      when 'documentType' then
        if v_text is not null and v_text not in ('invoice','receipt','credit_note','letter','document') then perform public.accounting_document_refuse('invalid_fields', 'unknown documentType'); end if;
        v_next.document_type := v_text;
      when 'sensitive' then
        if jsonb_typeof(p_fields -> v_key) <> 'boolean' then perform public.accounting_document_refuse('invalid_fields', 'sensitive must be true or false'); end if;
        v_next.sensitive := (p_fields ->> v_key)::boolean;
      else perform public.accounting_document_refuse('invalid_fields', 'unknown field ' || v_key);
    end case;
  end loop;
  if (length(v_next.supplier_name) > 200 or length(v_next.invoice_number) > 100 or length(v_next.category) > 60 or length(v_next.note) > 1000) then
    perform public.accounting_document_refuse('invalid_fields', 'a field is too long');
  end if;
  update public.accounting_documents set supplier_name = v_next.supplier_name, invoice_number = v_next.invoice_number, document_date = v_next.document_date,
    total_cents = v_next.total_cents, vat_cents = v_next.vat_cents, currency = v_next.currency, category = v_next.category,
    document_type = v_next.document_type, note = v_next.note, sensitive = v_next.sensitive,
    extraction_status = case when v_next.sensitive and extraction_status = 'pending' then 'none' else extraction_status end,
    -- A sensitive letter keeps no recognized text; lifting the mark lets it be recognized again.
    text_content = case when v_next.sensitive then null else text_content end,
    text_source = case when v_next.sensitive then null else text_source end,
    text_pages = case when v_next.sensitive then null else text_pages end,
    text_at = case when v_next.sensitive then null else text_at end,
    text_status = case when v_next.sensitive then 'none' when d.sensitive and mime_type <> 'application/xml' then 'waiting_ai' else text_status end,
    edited_at = now(), edited_by = auth.uid(), updated_at = now()
  where id = d.id returning * into v_next;
  -- Marked sensitive: an extraction that has not started yet is cancelled (one that is running drops its answer).
  if v_next.sensitive and not d.sensitive then
    for v_job in update public.integration_jobs set status = 'cancelled', last_error_code = 'sensitive', completed_at = now(), updated_at = now()
        where tenant_id = p_tenant_id and provider = 'document_ai' and kind = 'document.extract' and subject_id = d.id and status in ('pending','held') returning * loop
      perform public.log_integration_event(v_job.tenant_id, v_job.provider, v_job.kind, 'cancelled', v_job.subject_type, v_job.subject_id,
        'sensitive', 'Als sensibel markiert: nicht mit KI auslesen.', jsonb_build_object('source', p_source), v_job.id, auth.uid());
    end loop;
  end if;
  perform public.accounting_document_audit(v_next, auth.uid(), v_role, p_source, 'document.updated',
    jsonb_strip_nulls(jsonb_build_object('supplier_name', d.supplier_name, 'invoice_number', d.invoice_number, 'document_date', d.document_date,
      'total_cents', d.total_cents, 'vat_cents', d.vat_cents, 'category', d.category, 'sensitive', d.sensitive)),
    jsonb_strip_nulls(jsonb_build_object('supplier_name', v_next.supplier_name, 'invoice_number', v_next.invoice_number, 'document_date', v_next.document_date,
      'total_cents', v_next.total_cents, 'vat_cents', v_next.vat_cents, 'category', v_next.category, 'sensitive', v_next.sensitive)));
  return public.accounting_document_json(v_next, true);
end $$;
revoke all on function public.update_accounting_document_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.update_accounting_document_v1(uuid, uuid, jsonb, text) to authenticated;

create or replace function public.set_accounting_document_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb; v_after jsonb; v_email text; v_senders text[]; v_job public.integration_jobs%rowtype; v_doc public.accounting_documents%rowtype; v_row public.accounting_document_settings%rowtype;
  v_email_re text := '^[^@\s<>"(),;:\\\[\]]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' or exists (select 1 from jsonb_object_keys(p_settings) k
      where k not in ('receiptEmail','aiExtraction','inboundEnabled','inboundSenders')) then
    perform public.accounting_document_refuse('invalid_settings', 'unknown settings key');
  end if;
  perform 1 from public.tenants where id = p_tenant_id for update;
  v_before := public.accounting_document_settings_json(p_tenant_id) - 'canEdit';

  if p_settings ? 'receiptEmail' then
    v_email := lower(nullif(btrim(p_settings ->> 'receiptEmail'), ''));
    if v_email is not null and (length(v_email) > 254 or v_email !~ v_email_re) then
      perform public.accounting_document_refuse('invalid_email', 'receiptEmail must be an e-mail address');
    end if;
    perform public.save_tenant_integration_v1(auth.uid(), p_tenant_id, 'lexware_office', null,
      case when v_email is null then 'not_connected' else 'connected' end,
      jsonb_build_object('mode', 'receipt_email', 'receipt_email', v_email), null, p_source);
    if v_email is null then
      for v_job in update public.integration_jobs set status = 'cancelled', last_error_code = 'target_missing', completed_at = now(), updated_at = now()
          where tenant_id = p_tenant_id and provider = 'lexware_office' and kind = 'document.mail' and status in ('pending','held') returning * loop
        perform public.log_integration_event(v_job.tenant_id, v_job.provider, v_job.kind, 'cancelled', v_job.subject_type, v_job.subject_id,
          'target_missing', 'Belege-Adresse entfernt.', jsonb_build_object('source', p_source), v_job.id, auth.uid());
      end loop;
      for v_doc in update public.accounting_documents set send_state = 'failed', updated_at = now(),
            send_error = 'Nicht gesendet: die Belege-Adresse von Lexware wurde entfernt. Nach dem Eintragen einer Adresse erneut senden.'
          where tenant_id = p_tenant_id and send_state = 'queued' returning * loop
        perform public.accounting_document_audit(v_doc, auth.uid(), v_role, p_source, 'document.send_stopped', jsonb_build_object('send_state', 'queued'),
          jsonb_build_object('send_state', 'failed', 'send_no', v_doc.send_no, 'reason', 'target_missing'));
      end loop;
    end if;
  end if;
  if p_settings ? 'aiExtraction' then
    if jsonb_typeof(p_settings -> 'aiExtraction') <> 'boolean' then perform public.accounting_document_refuse('invalid_settings', 'aiExtraction must be true or false'); end if;
    perform public.save_tenant_integration_v1(auth.uid(), p_tenant_id, 'document_ai', null,
      case when (p_settings ->> 'aiExtraction')::boolean then 'connected' else 'not_connected' end, null, null, p_source);
    if not (p_settings ->> 'aiExtraction')::boolean then
      update public.accounting_documents set extraction_status = 'none', updated_at = now()
      where tenant_id = p_tenant_id and extraction_status = 'pending';
      update public.accounting_documents set text_status = 'waiting_ai', updated_at = now()
      where tenant_id = p_tenant_id and text_status = 'pending';
      for v_job in update public.integration_jobs set status = 'cancelled', last_error_code = 'ai_disabled', completed_at = now(), updated_at = now()
          where tenant_id = p_tenant_id and provider = 'document_ai' and kind = 'document.extract' and status in ('pending','held') returning * loop
        perform public.log_integration_event(v_job.tenant_id, v_job.provider, v_job.kind, 'cancelled', v_job.subject_type, v_job.subject_id,
          'ai_disabled', 'KI-Auslesen ausgeschaltet.', jsonb_build_object('source', p_source), v_job.id, auth.uid());
      end loop;
    end if;
  end if;

  insert into public.accounting_document_settings(tenant_id, inbound_local_part) values (p_tenant_id, public.accounting_new_local_part(p_tenant_id))
  on conflict (tenant_id) do nothing;
  select * into v_row from public.accounting_document_settings where tenant_id = p_tenant_id for update;
  if p_settings ? 'inboundSenders' then
    if jsonb_typeof(p_settings -> 'inboundSenders') <> 'array' or jsonb_array_length(p_settings -> 'inboundSenders') > 20 then
      perform public.accounting_document_refuse('invalid_senders', 'inboundSenders must be a list of at most 20 addresses or domains');
    end if;
    select coalesce(array_agg(distinct lower(btrim(e))), '{}') into v_senders from jsonb_array_elements_text(p_settings -> 'inboundSenders') e where btrim(e) <> '';
    if exists (select 1 from unnest(v_senders) s where length(s) > 254 or not (s ~ v_email_re or ('x' || s) ~ v_email_re)) then
      perform public.accounting_document_refuse('invalid_senders', 'each sender must be name@domain or @domain');
    end if;
    v_row.inbound_senders := v_senders;
  end if;
  if p_settings ? 'inboundEnabled' then
    if jsonb_typeof(p_settings -> 'inboundEnabled') <> 'boolean' then perform public.accounting_document_refuse('invalid_settings', 'inboundEnabled must be true or false'); end if;
    v_row.inbound_enabled := (p_settings ->> 'inboundEnabled')::boolean;
  end if;
  if v_row.inbound_enabled and cardinality(v_row.inbound_senders) = 0 then
    perform public.accounting_document_refuse('senders_required', 'name at least one allowed sender before switching the inbound address on');
  end if;
  update public.accounting_document_settings set inbound_enabled = v_row.inbound_enabled, inbound_senders = v_row.inbound_senders,
    updated_at = now() where tenant_id = p_tenant_id;

  v_after := public.accounting_document_settings_json(p_tenant_id) - 'canEdit';
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'document_settings.updated', 'accounting_documents', v_before, v_after);
  end if;
  return public.accounting_document_settings_json(p_tenant_id);
end $$;
revoke all on function public.set_accounting_document_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.set_accounting_document_settings_v1(uuid, jsonb, text) to authenticated;
