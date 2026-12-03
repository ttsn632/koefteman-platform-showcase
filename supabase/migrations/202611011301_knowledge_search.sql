-- Wissenskern, part 2: the search (retrieval) over a tenant's chunks (docs/WISSENSKERN.md). Builds on 202610311001
-- (knowledge_chunks). The admin Worker's chat (POST /api/knowledge/chat) calls it under the signed-in user's JWT; the
-- admin UI may call it directly as well.
-- * Strictly per tenant: owners and admins of p_tenant_id only (has_tenant_role under the caller's JWT, like the RLS on
--   knowledge_chunks), every row filtered by tenant_id and joined to its source document in the same tenant.
-- * Exclusion: only chunks whose document is still indexable (not sensitive, not rejected, with final text) and of an
--   admitted kind; sensitive letters never appear, even if a chunk survived somewhere.
-- * Vector search only: a query embedding (3072 numbers from the same model as the stored chunks, made from the
--   pseudonymised question) finds the nearest chunks by cosine distance. The clear question never reaches this function.
-- * Answers chunk id, document id, page and the document's metadata for the citation; read live from the document, so a
--   correction of the document shows at once. The chunk text is the original wording: the caller pseudonymises it
--   before it goes to any model.
-- The vector search is exact per tenant (no HNSW shortcut): a tenant's receipts are a few thousand chunks, and an
-- approximate index scan filtered by tenant can silently miss results. Explicit grants (docs/DATA_API_GRANTS.md).

-- p_query_embedding: a JSON array of 3072 numbers; p_embedding_model: the model that made it (only chunks of that model
-- are compared). Both required. p_limit: 1 to 20 (default 8).
-- Answers {hits: [{chunkId, documentId, page, chunkIndex, content, score,
--   document: {type, supplierName, documentDate, invoiceNumber, fileName}}]}, best first.
create function public.search_knowledge_chunks_v1(p_tenant_id uuid, p_query_embedding jsonb, p_embedding_model text,
  p_limit integer default 8) returns jsonb
language plpgsql stable security definer set search_path = public, extensions, pg_temp as $$
declare v_limit integer := least(greatest(coalesce(p_limit, 8), 1), 20); v_vec extensions.halfvec(3072); v_hits jsonb; begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_query_embedding is null or p_embedding_model is null or jsonb_typeof(p_query_embedding) is distinct from 'array'
    or jsonb_array_length(p_query_embedding) <> 3072 then
    raise exception 'Invalid query embedding' using errcode = '22023';
  end if;
  v_vec := p_query_embedding::text::extensions.halfvec(3072);
  with candidates as materialized (
    select c.id, c.document_id, c.page, c.chunk_index, c.content, (c.embedding <=> v_vec)::float8 as distance,
      d.document_type, d.supplier_name, d.document_date, d.invoice_number, d.file_name
    from public.knowledge_chunks c
    join public.accounting_documents d on d.tenant_id = c.tenant_id and d.id = c.document_id
    where c.tenant_id = p_tenant_id and c.embedding_model = p_embedding_model
      and public.accounting_document_not_indexable(d) is null and public.knowledge_admitted_document_type(d.document_type)
  ), best as (
    select * from candidates order by distance, document_id, chunk_index limit v_limit
  )
  select coalesce(jsonb_agg(jsonb_build_object('chunkId', b.id, 'documentId', b.document_id, 'page', b.page, 'chunkIndex', b.chunk_index,
      'content', b.content, 'score', round((1 - b.distance)::numeric, 6),
      'document', jsonb_build_object('type', b.document_type, 'supplierName', b.supplier_name, 'documentDate', b.document_date,
        'invoiceNumber', b.invoice_number, 'fileName', b.file_name))
      order by b.distance, b.document_id, b.chunk_index), '[]'::jsonb)
    into v_hits from best b;
  return jsonb_build_object('hits', v_hits);
end $$;
revoke all on function public.search_knowledge_chunks_v1(uuid, jsonb, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.search_knowledge_chunks_v1(uuid, jsonb, text, integer) to authenticated;
comment on function public.search_knowledge_chunks_v1(uuid, jsonb, text, integer) is
  'Wissenskern search (docs/WISSENSKERN.md): owners and admins of the tenant, admitted and indexable documents only, chunk ids with document and page for citations.';
