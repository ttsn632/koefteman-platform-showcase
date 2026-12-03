// Search (retrieval) of the Wissenskern (docs/WISSENSKERN.md): search_knowledge_chunks_v1 (202611011301) under the
// signed-in owner's or admin's JWT. Strictly per tenant, only indexable documents of an admitted kind, never sensitive
// letters (the database decides). The nearest chunks of the same embedding model to the pseudonymised question's
// embedding; the clear question never goes to the search. Every hit carries chunk id, document id and page for the
// citation. The hit's content is the original wording: whoever sends it to a model pseudonymises it first (chat.ts).

export const MAX_QUERY_LENGTH = 1000;
export const DEFAULT_SEARCH_LIMIT = 8;

export interface KnowledgeHit {
  chunkId: string;
  documentId: string;
  page: number;
  chunkIndex: number;
  content: string;
  score: number;
  document: { type: string | null; supplierName: string | null; documentDate: string | null; invoiceNumber: string | null; fileName: string | null };
}

export interface KnowledgeSearchRequest {
  tenantId: string;
  // From the pseudonymised question, with the model that made it.
  embedding: number[];
  embeddingModel: string;
  limit?: number;
}

export interface KnowledgeSearchResult {
  hits: KnowledgeHit[];
}

export type KnowledgeSearch = (request: KnowledgeSearchRequest) => Promise<KnowledgeSearchResult>;

export class KnowledgeSearchError extends Error {
  constructor(readonly code: 'search_invalid_response') {
    super(code);
    this.name = 'KnowledgeSearchError';
  }
}

const isString = (v: unknown): v is string => typeof v === 'string';
const nullableString = (v: unknown) => v === null || typeof v === 'string';

function checkHit(hit: unknown): KnowledgeHit {
  const h = hit as KnowledgeHit;
  const d = h?.document;
  const ok = h && isString(h.chunkId) && isString(h.documentId) && Number.isInteger(h.page) && Number.isInteger(h.chunkIndex)
    && isString(h.content) && typeof h.score === 'number' && d && typeof d === 'object'
    && nullableString(d.type) && nullableString(d.supplierName) && nullableString(d.documentDate) && nullableString(d.invoiceNumber) && nullableString(d.fileName);
  if (!ok) throw new KnowledgeSearchError('search_invalid_response');
  return h;
}

// rpc(name, args) calls PostgREST under the caller's JWT and answers the parsed JSON (it throws on an HTTP error).
export function knowledgeRpcSearch(rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>): KnowledgeSearch {
  return async request => {
    const answer = await rpc('search_knowledge_chunks_v1', {
      p_tenant_id: request.tenantId,
      p_query_embedding: request.embedding,
      p_embedding_model: request.embeddingModel,
      p_limit: request.limit ?? DEFAULT_SEARCH_LIMIT,
    }) as { hits?: unknown };
    if (!Array.isArray(answer?.hits)) throw new KnowledgeSearchError('search_invalid_response');
    return { hits: answer.hits.map(checkHit) };
  };
}
