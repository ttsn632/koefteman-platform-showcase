-- Classifying a document without a kind (an inbound attachment) or a Beleg whose kind is open by its type alone, into a
-- kind the AI reads, queues its one AI reading at once: fields and text, while nobody has edited the document and its
-- fields were never read (docs/BELEGE.md "Felder ohne Tippen"). A letter or other document queues nothing; a document
-- with fields edited by a person keeps them (the backlog reads only its text).

-- As in 202611012001, with the reading queued on such a classification.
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
  if v_classified and d.edited_at is null and (d.document_type is null or d.document_type = 'receipt_unspecified') and v_next.status = 'review'
     and not v_next.sensitive and v_next.mime_type <> 'application/xml' and v_next.extraction_status = 'none' and public.accounting_ai_enabled(p_tenant_id) then
    update public.accounting_documents set extraction_status = 'pending',
      text_status = case when text_status = 'waiting_ai' then 'pending' else text_status end, updated_at = now()
    where id = d.id returning * into v_next;
    perform public.enqueue_integration_job(p_tenant_id, 'document_ai', 'document.extract', 'accounting_document', d.id, '{}'::jsonb, true);
  end if;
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
