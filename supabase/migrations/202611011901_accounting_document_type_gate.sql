-- Only documents classified as receipts go to the AI (owner decision 01.11.2026, docs/BELEGE.md "KI-Auslesen"): an upload
-- or scan says what it is (Beleg, the default, stored as 'receipt'; or Brief, stored as 'letter') and the type is stored
-- at registration. A document without a type (an inbound mail attachment) is not read by the AI until someone classifies
-- it in the admin; then a receipt, invoice or credit note is read, a letter or other document never. The Worker's gate
-- (receiptGate) refuses the same documents.

-- As in 202610221101, with the document's type: the AI reads only a receipt, invoice or credit note.
drop function public.accounting_document_insert(uuid, uuid, text, text, text, text, integer, text, jsonb, uuid, jsonb, boolean, boolean);
create function public.accounting_document_insert(
  p_tenant_id uuid, p_document_id uuid, p_source text, p_path text, p_file_name text, p_mime_type text, p_size_bytes integer,
  p_sha256 text, p_extraction jsonb, p_actor uuid, p_email jsonb, p_sensitive boolean, p_ai_ready boolean, p_document_type text
) returns public.accounting_documents language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_meta jsonb; v_extraction jsonb := public.accounting_clean_extraction(p_extraction); v_ai boolean; begin
  if p_document_id is null or public.accounting_document_object_tenant('accounting-documents', p_path) is distinct from p_tenant_id
     or split_part(split_part(p_path, '/', 2), '.', 1) <> p_document_id::text then
    raise exception 'Path must be <tenant id>/<document id>.<ext>' using errcode = '22023', hint = 'invalid_file';
  end if;
  if p_document_type is not null and p_document_type not in ('invoice','receipt','credit_note','letter','document') then
    raise exception 'Unknown document type' using errcode = '22023', hint = 'invalid_input';
  end if;
  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'accounting-documents' and o.name = p_path;
  if not found or coalesce(v_meta ->> 'mimetype', '') <> p_mime_type or coalesce((v_meta ->> 'size')::bigint, -1) <> p_size_bytes then
    raise exception 'Store the original in Storage first' using errcode = '22023', hint = 'invalid_file';
  end if;
  v_ai := v_extraction is null and p_mime_type <> 'application/xml' and not coalesce(p_sensitive, false) and coalesce(p_ai_ready, false)
    and public.accounting_document_sendable(p_document_type) and public.accounting_ai_enabled(p_tenant_id);
  insert into public.accounting_documents(id, tenant_id, source, file_path, file_name, mime_type, size_bytes, sha256, extraction, extraction_status,
    email_from, email_subject, email_message_id, received_at, created_by, sensitive, text_status, document_type)
  values (p_document_id, p_tenant_id, p_source, p_path, left(btrim(regexp_replace(p_file_name, '[[:cntrl:]/\\]', '_', 'g')), 200), p_mime_type,
    p_size_bytes, p_sha256, v_extraction, case when v_extraction is not null then 'done' when v_ai then 'pending' else 'none' end,
    left(p_email ->> 'from', 254), left(p_email ->> 'subject', 300), left(p_email ->> 'messageId', 300), case when p_email is not null then now() end, p_actor,
    coalesce(p_sensitive, false),
    case when coalesce(p_sensitive, false) or p_mime_type = 'application/xml' then 'none' when v_ai then 'pending' else 'waiting_ai' end,
    p_document_type)
  returning * into d;
  if v_extraction is not null then
    perform public.accounting_apply_suggestions(d.id);
    select * into d from public.accounting_documents where id = d.id;
  elsif v_ai then
    perform public.enqueue_integration_job(p_tenant_id, 'document_ai', 'document.extract', 'accounting_document', d.id, '{}'::jsonb, true);
  end if;
  return d;
end $$;
revoke all on function public.accounting_document_insert(uuid, uuid, text, text, text, text, integer, text, jsonb, uuid, jsonb, boolean, boolean, text) from public, anon, authenticated;

-- As in 202610211001, with the type the uploader chose (p_document_type: 'receipt' for a Beleg, 'letter' for a Brief).
drop function public.register_accounting_document_v1(uuid, uuid, uuid, text, text, text, integer, text, jsonb, text, boolean, boolean);
create function public.register_accounting_document_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_document_id uuid, p_path text, p_file_name text, p_mime_type text, p_size_bytes integer,
  p_sha256 text, p_extraction jsonb default null, p_source text default 'api', p_sensitive boolean default false, p_ai_ready boolean default false,
  p_document_type text default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  d := public.accounting_document_insert(p_tenant_id, p_document_id, 'upload', p_path, p_file_name, p_mime_type, p_size_bytes, p_sha256,
    p_extraction, p_actor_user_id, null, p_sensitive, p_ai_ready, p_document_type);
  perform public.accounting_document_audit(d, p_actor_user_id, v_role, p_source, 'document.uploaded', null,
    jsonb_build_object('file_name', d.file_name, 'mime_type', d.mime_type, 'size_bytes', d.size_bytes, 'sensitive', d.sensitive, 'document_type', d.document_type));
  return public.accounting_document_json(d, true);
end $$;
revoke all on function public.register_accounting_document_v1(uuid, uuid, uuid, text, text, text, integer, text, jsonb, text, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.register_accounting_document_v1(uuid, uuid, uuid, text, text, text, integer, text, jsonb, text, boolean, boolean, text) to service_role;

-- As in 202610211001; an inbound attachment has no type yet, so the AI does not read it until someone classifies it.
create or replace function public.receive_accounting_document_v1(
  p_tenant_id uuid, p_document_id uuid, p_path text, p_file_name text, p_mime_type text, p_size_bytes integer, p_sha256 text,
  p_email jsonb, p_extraction jsonb default null, p_sensitive boolean default false, p_ai_ready boolean default false
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_settings public.accounting_document_settings%rowtype; begin
  if p_email is null or jsonb_typeof(p_email) <> 'object' or coalesce(p_email ->> 'messageId', '') = '' then
    raise exception 'Inbound mail needs a message id' using errcode = '22023', hint = 'invalid_input';
  end if;
  select s.* into v_settings from public.accounting_document_settings s join public.tenants t on t.id = s.tenant_id and t.is_active
  where s.tenant_id = p_tenant_id for update of s;
  if not found or not v_settings.inbound_enabled then
    raise exception 'Inbound address is switched off' using errcode = '55000', hint = 'inbound_disabled';
  end if;
  select * into d from public.accounting_documents where tenant_id = p_tenant_id and email_message_id = left(p_email ->> 'messageId', 300) and sha256 = p_sha256;
  if found then return public.accounting_document_json(d) || jsonb_build_object('duplicateDelivery', true); end if;
  if (select count(*) from public.accounting_documents where tenant_id = p_tenant_id and source = 'email' and created_at > now() - interval '1 day') >= 100 then
    raise exception 'Too many inbound documents today' using errcode = '54000', hint = 'daily_limit';
  end if;
  d := public.accounting_document_insert(p_tenant_id, p_document_id, 'email', p_path, p_file_name, p_mime_type, p_size_bytes, p_sha256,
    p_extraction, null, p_email, p_sensitive, p_ai_ready, null);
  perform public.accounting_document_audit(d, null, null, 'api', 'document.received', null,
    jsonb_build_object('file_name', d.file_name, 'email_from', d.email_from, 'sensitive', d.sensitive));
  return public.accounting_document_json(d) || jsonb_build_object('duplicateDelivery', false);
end $$;

-- As in 202610211001; an upload's generic Beleg ('receipt') takes the AI's finer kind (invoice or credit note) while
-- nobody has edited the document.
create or replace function public.accounting_apply_suggestions(p_document_id uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.accounting_documents d set
    supplier_name = coalesce(d.supplier_name, d.extraction ->> 'supplierName'),
    invoice_number = coalesce(d.invoice_number, d.extraction ->> 'invoiceNumber'),
    document_date = coalesce(d.document_date, (d.extraction ->> 'documentDate')::date),
    total_cents = coalesce(d.total_cents, (d.extraction ->> 'totalCents')::bigint),
    vat_cents = coalesce(d.vat_cents, (d.extraction ->> 'vatCents')::bigint),
    currency = coalesce(d.extraction ->> 'currency', d.currency),
    category = coalesce(d.category, d.extraction ->> 'category'),
    document_type = case when d.document_type = 'receipt' and d.extraction ->> 'documentType' in ('invoice','credit_note') then d.extraction ->> 'documentType'
      else coalesce(d.document_type, d.extraction ->> 'documentType') end,
    updated_at = now()
  where d.id = p_document_id and d.status = 'review' and d.edited_at is null and d.extraction is not null;
$$;

-- As in 202610221101, receipts only: a document without a type or of a filed kind waits (its text is recognized on a
-- device) until someone classifies it as a receipt, invoice or credit note.
create or replace function public.queue_waiting_accounting_documents_v1(p_limit integer default 20) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_count integer := 0; begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid limit' using errcode = '22023'; end if;
  for d in select x.* from public.accounting_documents x join public.tenants t on t.id = x.tenant_id and t.is_active
      where (x.text_status = 'waiting_ai' or (x.status = 'review' and x.edited_at is null and x.extraction_status = 'none'))
        and not x.sensitive and x.mime_type <> 'application/xml' and public.accounting_document_sendable(x.document_type)
        and public.accounting_ai_enabled(x.tenant_id)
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

-- As in 202610211001; only a receipt, invoice or credit note is read again.
create or replace function public.request_accounting_document_extraction_v1(p_tenant_id uuid, p_document_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if not public.accounting_ai_enabled(p_tenant_id) then perform public.accounting_document_refuse('ai_disabled', 'AI extraction is switched off for this tenant'); end if;
  if d.sensitive then perform public.accounting_document_refuse('sensitive', 'A sensitive document is not read by the AI; lift the mark first'); end if;
  if d.mime_type = 'application/xml' or d.status <> 'review' then perform public.accounting_document_refuse('invalid_status', 'Only a document to be checked (PDF or image) can be read again'); end if;
  if not public.accounting_document_sendable(d.document_type) then perform public.accounting_document_refuse('not_receipt', 'Only a receipt, invoice or credit note is read by the AI; set the type first'); end if;
  update public.accounting_documents set extraction_status = 'pending', updated_at = now() where id = d.id returning * into d;
  perform public.enqueue_integration_job(p_tenant_id, 'document_ai', 'document.extract', 'accounting_document', d.id, '{}'::jsonb, true);
  perform public.accounting_document_audit(d, auth.uid(), v_role, p_source, 'document.extraction_requested', null, null);
  return public.accounting_document_json(d, true);
end $$;
