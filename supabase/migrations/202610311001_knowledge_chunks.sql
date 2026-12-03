-- Wissenskern, part 1: where the knowledge store keeps the sections (chunks) of a document and their embeddings
-- (docs/WISSENSKERN.md). Builds on 202610221701 (knowledge_subject_v1, knowledge_subjects_v1, the outbox event
-- 'document.indexable'). Nothing here embeds or searches: the indexer (packages/knowledge) chunks the text, has it
-- pseudonymised and embedded, and stores the result through replace_knowledge_chunks_v1. Search comes with part 2.
-- * pgvector in schema extensions; one table knowledge_chunks, strictly per tenant: tenant_id on every row, a foreign
--   key (tenant_id, document_id) to the source document, so a chunk can never point at another tenant's document,
--   RLS for reading (owners and admins of that tenant), writes only through the service-role RPCs below.
-- * Deleted with their source: the foreign key cascades when the document (or the tenant) is deleted; a trigger on
--   accounting_documents removes a document's chunks at once when it stops being indexable (marked sensitive,
--   rejected, text gone), when its text changes, or when its kind is no longer admitted. The outbox event still
--   follows and the indexer then rebuilds or confirms the removal.
-- * Exclusion: sensitive letters (Art. 9/10 GDPR) never get chunks; a guard on the table refuses every row whose
--   document is not indexable, not of an admitted kind or whose text changed since it was read. Admitted kinds today:
--   invoice, receipt, credit_note (the Belege). Letters and other documents join with a later migration.
-- * Embedding: halfvec(3072), the full output of Vertex AI gemini-embedding-001 (docs/WISSENSKERN.md), HNSW index for
--   cosine distance. Every row names the model and the chunker version that produced it.
-- Explicit grants (docs/DATA_API_GRANTS.md). The provider 'knowledge' stays disallowed in tenant_integrations, so the
-- waiting document.indexable jobs are not claimed yet (part 2 connects it together with pseudonymisation).

create extension if not exists vector with schema extensions;

-- Target of the tenant-consistent foreign key below (id is unique already; the pair makes the tenant part of it).
alter table public.accounting_documents add constraint accounting_documents_tenant_id_id_key unique (tenant_id, id);

-- Kinds of documents the knowledge store admits. Part 1: the Belege. Letters ('letter') and other documents
-- ('document') are added by a later migration; a document without a kind yet is not admitted.
create function public.knowledge_admitted_document_type(p_document_type text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(p_document_type in ('invoice','receipt','credit_note'), false);
$$;
revoke all on function public.knowledge_admitted_document_type(text) from public, anon, authenticated;

create table public.knowledge_chunks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- The source. Today always an accounting document; later sources get their own column and foreign key.
  subject_type text not null default 'accounting_document' check (subject_type = 'accounting_document'),
  document_id uuid not null,
  -- Page of the source (1-based, as in knowledge_subject_v1) and position of the chunk in the document (0-based).
  page integer not null check (page between 1 and 500),
  chunk_index integer not null check (chunk_index between 0 and 9999),
  -- The chunk exactly as it stands on that page (a substring of the page text, checked when stored).
  content text not null check (length(content) between 1 and 8000),
  -- SHA-256 (hex) of content, and of the whole document text the chunk was cut from (knowledge_subject_v1 textHash).
  text_hash text not null check (text_hash ~ '^[0-9a-f]{64}$'),
  source_text_hash text not null check (source_text_hash ~ '^[0-9a-f]{64}$'),
  -- Tokens the embedding model counted for the text it received.
  token_count integer not null check (token_count between 0 and 100000),
  embedding extensions.halfvec(3072) not null,
  -- e.g. 'vertex:gemini-embedding-001'; the chunker version (packages/knowledge CHUNKER_VERSION).
  embedding_model text not null check (embedding_model ~ '^[a-z0-9][a-z0-9_.:@/-]{0,99}$'),
  chunker_version integer not null check (chunker_version between 1 and 1000),
  created_at timestamptz not null default now(),
  foreign key (tenant_id, document_id) references public.accounting_documents(tenant_id, id) on delete cascade,
  unique (document_id, chunk_index)
);
create index knowledge_chunks_tenant_document_idx on public.knowledge_chunks(tenant_id, document_id);
-- Nearest neighbours by cosine distance (search in part 2 filters by tenant_id).
create index knowledge_chunks_embedding_idx on public.knowledge_chunks using hnsw (embedding extensions.halfvec_cosine_ops);
alter table public.knowledge_chunks enable row level security;
create policy knowledge_chunks_select_manager on public.knowledge_chunks for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
-- Owners and admins read their own tenant through RLS; every write goes through the service-role functions below.
revoke all on public.knowledge_chunks from public, anon, authenticated, service_role;
grant select on public.knowledge_chunks to authenticated;
comment on table public.knowledge_chunks is
  'Wissenskern: sections of a tenant''s documents with their embeddings (docs/WISSENSKERN.md). Deleted with the source document; written by replace_knowledge_chunks_v1 only.';

-- ---------------------------------------------------------------------------------------------
-- Guards: no chunk of a document that must not be in the store
-- ---------------------------------------------------------------------------------------------
-- Every new or changed row: its document exists in the same tenant, is indexable (not sensitive, not rejected, with
-- final text), of an admitted kind, its text is still the one the chunk was cut from, and the chunk stands on that
-- page. Refused otherwise, whoever writes. Checked once per statement and document (the text is hashed and split into
-- pages once, not per row); text_hash is always set from the content.
create function public.knowledge_chunks_text_hash() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  new.text_hash := encode(sha256(convert_to(new.content, 'UTF8')), 'hex');
  return new;
end $$;
revoke all on function public.knowledge_chunks_text_hash() from public, anon, authenticated;
create trigger knowledge_chunks_text_hash before insert or update on public.knowledge_chunks
  for each row execute function public.knowledge_chunks_text_hash();

create function public.knowledge_chunks_guard() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_doc record; d public.accounting_documents%rowtype; v_hash text; v_pages text[]; begin
  for v_doc in select distinct c.tenant_id, c.document_id from new_chunks c loop
    select * into d from public.accounting_documents where id = v_doc.document_id and tenant_id = v_doc.tenant_id;
    if not found or public.accounting_document_not_indexable(d) is not null or not public.knowledge_admitted_document_type(d.document_type) then
      raise exception 'Document is not admitted to the knowledge store' using errcode = '23514', hint = 'not_indexable';
    end if;
    v_hash := encode(sha256(convert_to(d.text_content, 'UTF8')), 'hex');
    if exists (select 1 from new_chunks c where c.tenant_id = v_doc.tenant_id and c.document_id = v_doc.document_id
        and c.source_text_hash <> v_hash) then
      raise exception 'Document text changed' using errcode = '23514', hint = 'stale';
    end if;
    v_pages := string_to_array(d.text_content, E'\f');
    if exists (select 1 from new_chunks c where c.tenant_id = v_doc.tenant_id and c.document_id = v_doc.document_id
        and coalesce(strpos(v_pages[c.page], c.content), 0) = 0) then
      raise exception 'Chunk is not part of its page' using errcode = '23514', hint = 'invalid_chunk';
    end if;
  end loop;
  return null;
end $$;
revoke all on function public.knowledge_chunks_guard() from public, anon, authenticated;
create trigger knowledge_chunks_guard_insert after insert on public.knowledge_chunks
  referencing new table as new_chunks for each statement execute function public.knowledge_chunks_guard();
create trigger knowledge_chunks_guard_update after update on public.knowledge_chunks
  referencing new table as new_chunks for each statement execute function public.knowledge_chunks_guard();

-- After a change of a document: its chunks go at once when it is no longer indexable or admitted, or its text
-- changed (the indexer rebuilds them from the event). A deletion is handled by the foreign key.
create function public.accounting_documents_knowledge_cleanup() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if public.accounting_document_not_indexable(new) is not null or not public.knowledge_admitted_document_type(new.document_type)
      or new.text_content is distinct from old.text_content then
    delete from public.knowledge_chunks where document_id = new.id;
  end if;
  return null;
end $$;
revoke all on function public.accounting_documents_knowledge_cleanup() from public, anon, authenticated;
create trigger accounting_documents_knowledge_cleanup after update on public.accounting_documents
  for each row execute function public.accounting_documents_knowledge_cleanup();

-- ---------------------------------------------------------------------------------------------
-- Service-role RPCs of the indexer
-- ---------------------------------------------------------------------------------------------
-- What the store holds of one subject: number of chunks and, when there are any, the text hash, model and chunker
-- version they were made with (the indexer skips a document whose text, model and chunker are unchanged).
create function public.knowledge_chunk_state_v1(p_tenant_id uuid, p_subject_type text, p_subject_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_subject_type is distinct from 'accounting_document' then raise exception 'Unknown subject type' using errcode = '22023'; end if;
  return (select jsonb_build_object('chunks', count(*), 'sourceTextHash', min(c.source_text_hash),
      'embeddingModel', min(c.embedding_model), 'chunkerVersion', min(c.chunker_version),
      'consistent', count(distinct (c.source_text_hash, c.embedding_model, c.chunker_version)) <= 1)
    from public.knowledge_chunks c where c.tenant_id = p_tenant_id and c.document_id = p_subject_id);
end $$;
revoke all on function public.knowledge_chunk_state_v1(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.knowledge_chunk_state_v1(uuid, text, uuid) to service_role;

-- Replaces all chunks of one subject in one transaction. p_text_hash is the textHash of the knowledge_subject_v1
-- answer the chunks were cut from; p_chunks: [{page, index, content, tokenCount, embedding: [3072 numbers]}].
-- Answers {stored: true, chunks} or, without storing anything, {stored: false, reason}: not_indexable (the document
-- must not be in the store; its chunks are removed) or stale (its text changed since; a newer event follows).
create function public.replace_knowledge_chunks_v1(p_tenant_id uuid, p_subject_type text, p_subject_id uuid, p_text_hash text,
  p_embedding_model text, p_chunker_version integer, p_chunks jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_count integer; begin
  if p_subject_type is distinct from 'accounting_document' then raise exception 'Unknown subject type' using errcode = '22023'; end if;
  if jsonb_typeof(p_chunks) is distinct from 'array' or jsonb_array_length(p_chunks) not between 1 and 2000 then
    raise exception 'Invalid chunks' using errcode = '22023';
  end if;
  -- The document row stays locked until commit: it cannot be marked sensitive or change its text in between.
  select * into d from public.accounting_documents where id = p_subject_id and tenant_id = p_tenant_id for update;
  if not found or public.accounting_document_not_indexable(d) is not null or not public.knowledge_admitted_document_type(d.document_type) then
    delete from public.knowledge_chunks where tenant_id = p_tenant_id and document_id = p_subject_id;
    return jsonb_build_object('stored', false, 'reason', 'not_indexable');
  end if;
  if p_text_hash is distinct from encode(sha256(convert_to(d.text_content, 'UTF8')), 'hex') then
    return jsonb_build_object('stored', false, 'reason', 'stale');
  end if;
  delete from public.knowledge_chunks where tenant_id = p_tenant_id and document_id = p_subject_id;
  insert into public.knowledge_chunks(tenant_id, subject_type, document_id, page, chunk_index, content, text_hash, source_text_hash,
      token_count, embedding, embedding_model, chunker_version)
    select p_tenant_id, p_subject_type, p_subject_id, (c ->> 'page')::integer, (c ->> 'index')::integer, c ->> 'content',
      -- Set from the content by knowledge_chunks_text_hash.
      repeat('0', 64), p_text_hash, (c ->> 'tokenCount')::integer, (c -> 'embedding')::text::extensions.halfvec(3072),
      p_embedding_model, p_chunker_version
    from jsonb_array_elements(p_chunks) c;
  get diagnostics v_count = row_count;
  return jsonb_build_object('stored', true, 'chunks', v_count);
end $$;
revoke all on function public.replace_knowledge_chunks_v1(uuid, text, uuid, text, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.replace_knowledge_chunks_v1(uuid, text, uuid, text, text, integer, jsonb) to service_role;

-- Removes all chunks of one subject (the event said it must leave, or the indexer may not index it). Answers {deleted}.
create function public.delete_knowledge_chunks_v1(p_tenant_id uuid, p_subject_type text, p_subject_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_count integer; begin
  if p_subject_type is distinct from 'accounting_document' then raise exception 'Unknown subject type' using errcode = '22023'; end if;
  delete from public.knowledge_chunks where tenant_id = p_tenant_id and document_id = p_subject_id;
  get diagnostics v_count = row_count;
  return jsonb_build_object('deleted', v_count);
end $$;
revoke all on function public.delete_knowledge_chunks_v1(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.delete_knowledge_chunks_v1(uuid, text, uuid) to service_role;
