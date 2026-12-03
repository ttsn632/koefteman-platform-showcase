-- Belege, ready for a later knowledge store (docs/BELEGE.md "Für einen späteren Wissensspeicher"). Who builds the
-- knowledge store (search over all documents, RAG) is still open; nothing here embeds, chunks or stores vectors. What
-- this adds is what such a store needs from the documents, so it can start at any time without reading files again:
-- * per document, besides the cleaned text (pages separated by a form feed, lines by a line feed) and its page count:
--   the text's main language (text_language, ISO 639-1) and which reader produced it (text_engine, e.g.
--   'bedrock:anthropic.claude-opus-5-5', 'textract:analyze-expense', 'tesseract:deu', 'pdf_text');
-- * an outbox event whenever what a store would hold changes: the integration job 'document.indexable' of provider
--   'knowledge' (docs/INTEGRATION_OUTBOX.md), when a document's text is final or changes, when its kind, category,
--   supplier, date, number, amount, name or status change while it has text, and when it must leave the store
--   (marked sensitive, rejected, text gone, deleted). The job carries no content: the consumer always reads the
--   current state with knowledge_subject_v1, which answers either the indexable content or that it must be removed.
--   Jobs fold per document (one open job), and wait until a tenant connects the 'knowledge' integration (that
--   provider is not allowed in tenant_integrations yet, so nothing claims them before the store exists);
-- * knowledge_subject_v1 (one document, current state) and knowledge_subjects_v1 (all indexable documents, paged, for
--   the backfill and for reconciling deletions), service role only.
-- Sensitive letters (Art. 9/10 GDPR) are never indexable: they keep no text (constraint since 202610221101) and the
-- answer for them names no content. A document marked sensitive later sends the event so the store removes it.
-- Changes: two columns, a trigger that clears them with the sensitive mark, new signatures (added optional parameters,
-- old calls keep working) for record_accounting_document_extraction_v1 and set_accounting_document_text_v1, the event
-- trigger, two service RPCs. Explicit grants; no table is added.

-- ---------------------------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------------------------
alter table public.accounting_documents
  add column text_language text check (text_language is null or text_language ~ '^[a-z]{2}$'),
  add column text_engine text check (text_engine is null or text_engine ~ '^[a-z0-9][a-z0-9_.:-]{0,79}$');
-- Texts recognized so far: the reader is the method they were stored with (the language stays unknown).
update public.accounting_documents set text_engine = text_source where text_status = 'done' and text_content is not null;

-- The text's language and reader go with the text: a sensitive letter keeps neither, a document without text neither.
create function public.accounting_documents_text_meta() returns trigger
language plpgsql set search_path = public, pg_temp as $$ begin
  if new.sensitive or new.text_content is null then new.text_language := null; end if;
  if new.sensitive or new.text_status <> 'done' then new.text_engine := null; end if;
  return new;
end $$;
revoke all on function public.accounting_documents_text_meta() from public, anon, authenticated;
create trigger accounting_documents_text_meta before insert or update on public.accounting_documents
  for each row execute function public.accounting_documents_text_meta();

-- ---------------------------------------------------------------------------------------------
-- The readers report language and engine
-- ---------------------------------------------------------------------------------------------
drop function public.record_accounting_document_extraction_v1(uuid, uuid, text, jsonb, text, integer);
-- As in 202610221101; in addition the language of the text (ISO 639-1) and the reader ('bedrock:<model>',
-- 'textract:analyze-expense'), stored with a new text.
create function public.record_accounting_document_extraction_v1(p_tenant_id uuid, p_document_id uuid, p_status text, p_result jsonb default null,
  p_text text default null, p_text_pages integer default null, p_text_language text default null, p_text_engine text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_text text := public.accounting_clean_text(p_text); v_fields boolean; v_new_text boolean; begin
  if p_status is null or p_status not in ('done','failed','unavailable','unsupported') then raise exception 'Invalid status' using errcode = '22023'; end if;
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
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
    text_language = case when v_new_text then case when lower(p_text_language) ~ '^[a-z]{2}$' then lower(p_text_language) end else text_language end,
    text_engine = case when v_new_text then case when lower(p_text_engine) ~ '^[a-z0-9][a-z0-9_.:-]{0,79}$' then lower(p_text_engine) else 'ai' end else text_engine end,
    text_status = case when d.sensitive then 'none' when v_new_text then 'done' when d.text_status <> 'pending' then d.text_status
      when p_status = 'done' then 'done' when p_status = 'unavailable' then 'waiting_ai' else 'failed' end
  where id = d.id;
  if v_fields and p_status = 'done' then perform public.accounting_apply_suggestions(d.id); end if;
  select * into d from public.accounting_documents where id = d.id;
  return public.accounting_document_json(d);
end $$;
revoke all on function public.record_accounting_document_extraction_v1(uuid, uuid, text, jsonb, text, integer, text, text) from public, anon, authenticated;
grant execute on function public.record_accounting_document_extraction_v1(uuid, uuid, text, jsonb, text, integer, text, text) to service_role;

drop function public.set_accounting_document_text_v1(uuid, uuid, text, integer, text, text);
-- As in 202610221101; in addition the language the device found (ISO 639-1) and its reader ('tesseract:deu',
-- 'pdf_text'; default: the method).
create function public.set_accounting_document_text_v1(p_tenant_id uuid, p_document_id uuid, p_text text, p_pages integer default null,
  p_method text default 'device_ocr', p_source text default 'api', p_language text default null, p_engine text default null)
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
    text_pages = case when p_pages between 1 and 500 then p_pages end, text_at = now(), updated_at = now(),
    text_language = case when lower(p_language) ~ '^[a-z]{2}$' then lower(p_language) end,
    text_engine = case when lower(p_engine) ~ '^[a-z0-9][a-z0-9_.:-]{0,79}$' then lower(p_engine) else p_method end
  where id = d.id returning * into d;
  perform public.accounting_document_audit(d, auth.uid(), v_role, p_source, 'document.text_recognized', null,
    jsonb_build_object('method', p_method, 'pages', d.text_pages, 'characters', coalesce(length(v_text), 0)));
  return public.accounting_document_json(d, true);
end $$;
revoke all on function public.set_accounting_document_text_v1(uuid, uuid, text, integer, text, text, text, text) from public, anon;
grant execute on function public.set_accounting_document_text_v1(uuid, uuid, text, integer, text, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- What a knowledge store may hold of a document, and the event when that changes
-- ---------------------------------------------------------------------------------------------
-- Null when the document is indexable; otherwise why not: sensitive (never), rejected (private, duplicate,
-- unreadable), no_text (no final text yet, or none).
create function public.accounting_document_not_indexable(d public.accounting_documents) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when d.sensitive then 'sensitive' when d.status = 'rejected' then 'rejected'
    when d.text_status <> 'done' or d.text_content is null then 'no_text' end;
$$;
revoke all on function public.accounting_document_not_indexable(public.accounting_documents) from public, anon, authenticated;

-- After every change: an event when the document is or was indexable and what a store holds of it changed. The job
-- folds with an open one for the same document; the consumer reads the current state. During a tenant's deletion
-- (its documents go by cascade) nothing is queued: the tenant's jobs go with it.
create function public.accounting_documents_knowledge_event() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_was boolean; v_is boolean; v_row public.accounting_documents%rowtype; begin
  v_was := tg_op <> 'INSERT' and public.accounting_document_not_indexable(old) is null;
  v_is := tg_op <> 'DELETE' and public.accounting_document_not_indexable(new) is null;
  if not (v_was or v_is) then return null; end if;
  if tg_op = 'UPDATE' and v_was = v_is and (old.text_content, old.text_pages, old.text_language, old.document_type, old.category, old.supplier_name,
      old.document_date, old.invoice_number, old.total_cents, old.currency, old.status, old.file_name)
      is not distinct from (new.text_content, new.text_pages, new.text_language, new.document_type, new.category, new.supplier_name,
      new.document_date, new.invoice_number, new.total_cents, new.currency, new.status, new.file_name) then
    return null;
  end if;
  v_row := case when tg_op = 'DELETE' then old else new end;
  if not exists (select 1 from public.tenants where id = v_row.tenant_id) then return null; end if;
  perform public.enqueue_integration_job(v_row.tenant_id, 'knowledge', 'document.indexable', 'accounting_document', v_row.id,
    jsonb_build_object('indexable', v_is), true);
  return null;
end $$;
revoke all on function public.accounting_documents_knowledge_event() from public, anon, authenticated;
create trigger accounting_documents_knowledge_event after insert or update or delete on public.accounting_documents
  for each row execute function public.accounting_documents_knowledge_event();

-- One subject as a knowledge store would hold it, read at the time of the call: {indexable: true, subject: {...}} with
-- the fields, the language and the text page by page (lines separated by a line feed) and a hash of the text (to skip
-- unchanged texts), or {indexable: false, reason} with no content (missing: deleted; sensitive; rejected; no_text).
-- Subject types: accounting_document (more sources join here later). Service role only.
create function public.knowledge_subject_v1(p_tenant_id uuid, p_subject_type text, p_subject_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_reason text; begin
  if p_subject_type is distinct from 'accounting_document' then raise exception 'Unknown subject type' using errcode = '22023'; end if;
  select * into d from public.accounting_documents where id = p_subject_id and tenant_id = p_tenant_id;
  if not found then return jsonb_build_object('indexable', false, 'reason', 'missing', 'subjectType', p_subject_type, 'subjectId', p_subject_id); end if;
  v_reason := public.accounting_document_not_indexable(d);
  if v_reason is not null then return jsonb_build_object('indexable', false, 'reason', v_reason, 'subjectType', p_subject_type, 'subjectId', p_subject_id); end if;
  return jsonb_build_object('indexable', true, 'subjectType', p_subject_type, 'subjectId', d.id, 'subject', jsonb_build_object(
    'tenantId', d.tenant_id, 'title', d.file_name, 'documentType', d.document_type, 'category', d.category, 'status', d.status,
    'supplierName', d.supplier_name, 'invoiceNumber', d.invoice_number, 'documentDate', d.document_date, 'totalCents', d.total_cents,
    'vatCents', d.vat_cents, 'currency', d.currency, 'source', d.source, 'createdAt', d.created_at, 'updatedAt', d.updated_at,
    'language', d.text_language, 'textSource', d.text_source, 'textEngine', d.text_engine, 'textAt', d.text_at,
    'textHash', encode(sha256(convert_to(d.text_content, 'UTF8')), 'hex'),
    'pageCount', coalesce(d.text_pages, cardinality(string_to_array(d.text_content, E'\f'))),
    'pages', (select jsonb_agg(jsonb_build_object('page', n, 'text', t) order by n)
      from unnest(string_to_array(d.text_content, E'\f')) with ordinality p(t, n))));
end $$;
revoke all on function public.knowledge_subject_v1(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.knowledge_subject_v1(uuid, text, uuid) to service_role;

-- All indexable subjects of a tenant (or of all active tenants), in id order, p_limit after p_after: id, the time it
-- last changed and the text hash. A new store backfills from this list; a running one compares it with what it holds
-- and removes what is no longer listed (deletions it missed). Service role only.
create function public.knowledge_subjects_v1(p_subject_type text, p_tenant_id uuid default null, p_after uuid default null, p_limit integer default 100)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_subject_type is distinct from 'accounting_document' then raise exception 'Unknown subject type' using errcode = '22023'; end if;
  if p_limit is null or p_limit not between 1 and 1000 then raise exception 'Invalid limit' using errcode = '22023'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('tenantId', x.tenant_id, 'subjectId', x.id, 'updatedAt', x.updated_at,
      'textHash', encode(sha256(convert_to(x.text_content, 'UTF8')), 'hex')) order by x.id), '[]'::jsonb)
    from (select d.* from public.accounting_documents d join public.tenants t on t.id = d.tenant_id and t.is_active
      where (p_tenant_id is null or d.tenant_id = p_tenant_id) and (p_after is null or d.id > p_after)
        -- accounting_document_not_indexable(d) is null, spelled out for the index below.
        and not d.sensitive and d.status <> 'rejected' and d.text_status = 'done' and d.text_content is not null
      order by d.id limit p_limit) x);
end $$;
revoke all on function public.knowledge_subjects_v1(text, uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.knowledge_subjects_v1(text, uuid, uuid, integer) to service_role;

-- Lists of indexable documents per tenant in id order (knowledge_subjects_v1).
create index accounting_documents_indexable_idx on public.accounting_documents(tenant_id, id)
  where not sensitive and status <> 'rejected' and text_status = 'done' and text_content is not null;
