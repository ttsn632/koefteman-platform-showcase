-- "Beleg" without a finer kind (owner decision 01.11.2026, docs/BELEGE.md "Art"): an upload or scan marked Beleg is
-- stored as 'receipt_unspecified'. The AI may read it (when switched on) and refines it to an invoice, receipt or credit
-- note; it is not sent to Lexware until the AI or a person sets the finer kind, so the kind is still asked for. A Brief
-- ('letter') and a document without a type are never read by the AI. Classifying a document by its type alone keeps it
-- unedited, so the AI's one reading after the classification also fills its field suggestions.

alter table public.accounting_documents drop constraint accounting_documents_document_type_check;
alter table public.accounting_documents add constraint accounting_documents_document_type_check
  check (document_type is null or document_type in ('invoice','receipt','credit_note','receipt_unspecified','letter','document'));

-- Whether the AI may read a document of this kind: a Beleg (invoice, receipt, credit note, or one whose kind is open).
create function public.accounting_document_ai_readable(p_type text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(p_type in ('invoice','receipt','credit_note','receipt_unspecified'), false);
$$;
revoke all on function public.accounting_document_ai_readable(text) from public, anon, authenticated;

-- As in 202611011901, for a Beleg whose kind is open as well.
create or replace function public.accounting_document_insert(
  p_tenant_id uuid, p_document_id uuid, p_source text, p_path text, p_file_name text, p_mime_type text, p_size_bytes integer,
  p_sha256 text, p_extraction jsonb, p_actor uuid, p_email jsonb, p_sensitive boolean, p_ai_ready boolean, p_document_type text
) returns public.accounting_documents language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_meta jsonb; v_extraction jsonb := public.accounting_clean_extraction(p_extraction); v_ai boolean; begin
  if p_document_id is null or public.accounting_document_object_tenant('accounting-documents', p_path) is distinct from p_tenant_id
     or split_part(split_part(p_path, '/', 2), '.', 1) <> p_document_id::text then
    raise exception 'Path must be <tenant id>/<document id>.<ext>' using errcode = '22023', hint = 'invalid_file';
  end if;
  if p_document_type is not null and p_document_type not in ('invoice','receipt','credit_note','receipt_unspecified','letter','document') then
    raise exception 'Unknown document type' using errcode = '22023', hint = 'invalid_input';
  end if;
  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'accounting-documents' and o.name = p_path;
  if not found or coalesce(v_meta ->> 'mimetype', '') <> p_mime_type or coalesce((v_meta ->> 'size')::bigint, -1) <> p_size_bytes then
    raise exception 'Store the original in Storage first' using errcode = '22023', hint = 'invalid_file';
  end if;
  v_ai := v_extraction is null and p_mime_type <> 'application/xml' and not coalesce(p_sensitive, false) and coalesce(p_ai_ready, false)
    and public.accounting_document_ai_readable(p_document_type) and public.accounting_ai_enabled(p_tenant_id);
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

-- As in 202611011901: a Beleg whose kind is open takes the AI's bookkeeping kind while nobody has edited the document.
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
    document_type = case when d.document_type = 'receipt_unspecified' and public.accounting_document_sendable(d.extraction ->> 'documentType') then d.extraction ->> 'documentType'
      else coalesce(d.document_type, d.extraction ->> 'documentType') end,
    updated_at = now()
  where d.id = p_document_id and d.status = 'review' and d.edited_at is null and d.extraction is not null;
$$;

-- As in 202611011901, for a Beleg whose kind is open as well.
create or replace function public.queue_waiting_accounting_documents_v1(p_limit integer default 20) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_count integer := 0; begin
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'Invalid limit' using errcode = '22023'; end if;
  for d in select x.* from public.accounting_documents x join public.tenants t on t.id = x.tenant_id and t.is_active
      where (x.text_status = 'waiting_ai' or (x.status = 'review' and x.edited_at is null and x.extraction_status = 'none'))
        and not x.sensitive and x.mime_type <> 'application/xml' and public.accounting_document_ai_readable(x.document_type)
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

-- As in 202611011901, for a Beleg whose kind is open as well.
create or replace function public.request_accounting_document_extraction_v1(p_tenant_id uuid, p_document_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if not public.accounting_ai_enabled(p_tenant_id) then perform public.accounting_document_refuse('ai_disabled', 'AI extraction is switched off for this tenant'); end if;
  if d.sensitive then perform public.accounting_document_refuse('sensitive', 'A sensitive document is not read by the AI; lift the mark first'); end if;
  if d.mime_type = 'application/xml' or d.status <> 'review' then perform public.accounting_document_refuse('invalid_status', 'Only a document to be checked (PDF or image) can be read again'); end if;
  if not public.accounting_document_ai_readable(d.document_type) then perform public.accounting_document_refuse('not_receipt', 'Only a Beleg (receipt, invoice, credit note or one whose kind is open) is read by the AI; set the type first'); end if;
  update public.accounting_documents set extraction_status = 'pending', updated_at = now() where id = d.id returning * into d;
  perform public.enqueue_integration_job(p_tenant_id, 'document_ai', 'document.extract', 'accounting_document', d.id, '{}'::jsonb, true);
  perform public.accounting_document_audit(d, auth.uid(), v_role, p_source, 'document.extraction_requested', null, null);
  return public.accounting_document_json(d, true);
end $$;

-- As in 202610211001; a Beleg whose kind is open still asks for its kind.
create or replace function public.accounting_document_hints(d public.accounting_documents) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with dup as (select coalesce(jsonb_agg(distinct e ->> 'reason'), '[]'::jsonb) reasons from jsonb_array_elements(public.accounting_document_duplicates(d)) e),
  rate as (select case when d.vat_cents > 0 and d.total_cents > d.vat_cents
    then round(d.vat_cents::numeric * 100 / (d.total_cents - d.vat_cents), 1) end as pct),
  missing as (select array_remove(array[
    case when d.supplier_name is null then 'Lieferant' end, case when d.document_date is null then 'Datum' end,
    case when d.total_cents is null then 'Betrag' end], null) as labels)
  select coalesce(jsonb_agg(h order by ord), '[]'::jsonb) from (
    select 1 ord, jsonb_build_object('code', 'duplicate_file', 'severity', 'danger',
      'message', 'Diese Datei gibt es schon als Beleg. Doppelt gesendet wäre sie doppelt gebucht.') h
      from dup where dup.reasons ? 'same_file'
    union all select 2, jsonb_build_object('code', 'duplicate_invoice', 'severity', 'danger',
      'message', 'Von diesem Lieferanten gibt es schon einen Beleg mit derselben Rechnungsnummer.')
      from dup where dup.reasons ? 'same_number'
    union all select 3, jsonb_build_object('code', 'possible_duplicate', 'severity', 'warn',
      'message', 'Ein anderer Beleg hat denselben Lieferanten, dasselbe Datum und denselben Betrag.')
      from dup where dup.reasons ? 'same_amount'
    union all select 4, jsonb_build_object('code', 'vat_exceeds_total', 'severity', 'warn',
      'message', 'Die Umsatzsteuer ist höher als der Gesamtbetrag.')
      where d.vat_cents is not null and d.total_cents is not null and abs(d.vat_cents) > abs(d.total_cents)
    union all select 5, jsonb_build_object('code', 'vat_rate_unusual', 'severity', 'warn',
      'message', format('Die Umsatzsteuer entspricht %s %% vom Nettobetrag, weder 7 %% noch 19 %%.', replace(rate.pct::text, '.', ',')))
      from rate where rate.pct is not null and (rate.pct < 6.5 or rate.pct > 19.5)
    union all select 6, jsonb_build_object('code', 'vat_rate_mixed', 'severity', 'info',
      'message', 'Die Umsatzsteuer liegt zwischen 7 % und 19 %: gemischte Steuersätze? Bitte prüfen.')
      from rate where rate.pct is not null and rate.pct between 7.6 and 18.4
    union all select 7, jsonb_build_object('code', 'date_future', 'severity', 'warn', 'message', 'Das Belegdatum liegt in der Zukunft.')
      where d.document_date > current_date + 1
    union all select 8, jsonb_build_object('code', 'date_old', 'severity', 'warn', 'message', 'Der Beleg ist älter als ein Jahr.')
      where d.document_date < current_date - 365
    union all select 9, jsonb_build_object('code', 'amount_zero', 'severity', 'warn', 'message', 'Der Gesamtbetrag ist 0.')
      where d.total_cents = 0
    union all select 10, jsonb_build_object('code', 'credit_note', 'severity', 'info', 'message', 'Negativer Betrag: eine Gutschrift?')
      where d.total_cents < 0 and coalesce(d.document_type, '') <> 'credit_note'
    union all select 11, jsonb_build_object('code', 'foreign_currency', 'severity', 'info', 'message', format('Der Beleg ist in %s, nicht in Euro.', d.currency))
      where d.currency <> 'EUR'
    union all select 12, jsonb_build_object('code', 'low_confidence', 'severity', 'info',
      'message', 'Die KI war sich beim Auslesen unsicher. Bitte die Felder besonders genau prüfen.')
      where d.status = 'review' and d.extraction ? 'confidence' and jsonb_typeof(d.extraction -> 'confidence') = 'number'
        and (d.extraction ->> 'confidence')::numeric < 0.6
    union all select 13, jsonb_build_object('code', 'type_missing', 'severity', 'info',
      'message', 'Art noch offen: Rechnungen, Kassenbons und Gutschriften gehen an Lexware, Briefe und Dokumente werden nur abgelegt.')
      where d.status = 'review' and (d.document_type is null or d.document_type = 'receipt_unspecified')
    union all select 14, jsonb_build_object('code', 'missing_fields', 'severity', 'info',
      'message', 'Noch leer: ' || array_to_string(missing.labels, ', ') || '. Lexware liest den Beleg selbst aus; die Felder helfen beim Prüfen.')
      from missing where d.status = 'review' and cardinality(missing.labels) > 0
        and (d.document_type is null or public.accounting_document_ai_readable(d.document_type))
  ) x;
$$;

-- As in 202610221101; also takes 'receipt_unspecified'. A change of the type alone into a kind the AI reads keeps the
-- document unedited (an inbound attachment classified as a Beleg is then read once, fields included).
create or replace function public.update_accounting_document_v1(p_tenant_id uuid, p_document_id uuid, p_fields jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; v_next public.accounting_documents%rowtype; v_key text; v_text text;
  v_job public.integration_jobs%rowtype; v_classified boolean; begin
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
        if v_text is not null and v_text not in ('invoice','receipt','credit_note','receipt_unspecified','letter','document') then perform public.accounting_document_refuse('invalid_fields', 'unknown documentType'); end if;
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
  v_classified := (select array_agg(k) from jsonb_object_keys(p_fields) k) = array['documentType']
    and public.accounting_document_ai_readable(v_next.document_type);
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
    edited_at = case when v_classified then d.edited_at else now() end,
    edited_by = case when v_classified then d.edited_by else auth.uid() end, updated_at = now()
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
