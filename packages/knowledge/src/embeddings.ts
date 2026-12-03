// Embedding providers of the Wissenskern (docs/WISSENSKERN.md). Provider-neutral: the indexer (indexer.ts) and later
// the search only see this interface; the Vertex AI client (vertex.ts) is the first implementation, tests use a fake.
// A provider never logs or keeps the texts it receives; errors carry a short code and the HTTP status, never content.

export type EmbeddingPurpose = 'document' | 'query';

export interface EmbeddingResult {
  // One vector per input text, in input order, each of `dimensions` finite numbers.
  vectors: number[][];
  // Tokens the model counted per input text (an estimate when the provider reports none).
  tokenCounts: number[];
}

export interface EmbeddingProvider {
  // Stored with every chunk, e.g. 'vertex:gemini-embedding-001'.
  readonly model: string;
  // Length of every vector; must match the column of knowledge_chunks (halfvec(3072)).
  readonly dimensions: number;
  embed(texts: string[], purpose: EmbeddingPurpose): Promise<EmbeddingResult>;
}

// Dimension of knowledge_chunks.embedding (202610311001).
export const KNOWLEDGE_DIMENSIONS = 3072;

export type EmbeddingErrorCode =
  | 'embedding_rate_limited' // the provider asks to slow down (retryAfterSeconds when it said so)
  | 'embedding_unavailable' // temporary: network, timeout, 5xx
  | 'embedding_auth' // credentials rejected or missing permission (a platform setting to fix)
  | 'embedding_rejected' // the request was refused as invalid (e.g. text too long)
  | 'embedding_invalid_response'; // the answer did not have the expected shape

export class EmbeddingError extends Error {
  readonly code: EmbeddingErrorCode;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  // Tokens of the model calls that completed (and are paid for) before the failure; metered by the caller.
  readonly billedTokens: number;
  constructor(code: EmbeddingErrorCode, options: { status?: number; retryAfterSeconds?: number; billedTokens?: number } = {}) {
    super(code);
    this.name = 'EmbeddingError';
    this.code = code;
    this.status = options.status;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.billedTokens = options.billedTokens ?? 0;
  }

  withBilledTokens(billedTokens: number): EmbeddingError {
    return new EmbeddingError(this.code, { status: this.status, retryAfterSeconds: this.retryAfterSeconds, billedTokens });
  }
}

// Sum of the valid token counts of an answer, whatever else is wrong with it.
export function billedTokens(result: EmbeddingResult | null | undefined): number {
  const counts = Array.isArray(result?.tokenCounts) ? result.tokenCounts : [];
  return counts.reduce((sum, t) => (Number.isInteger(t) && t > 0 ? sum + t : sum), 0);
}

// Checks an answer against the request: one vector per text, the promised length, finite numbers only.
export function checkEmbeddingResult(result: EmbeddingResult, count: number, dimensions: number): EmbeddingResult {
  const ok = Array.isArray(result?.vectors) && Array.isArray(result?.tokenCounts)
    && result.vectors.length === count && result.tokenCounts.length === count
    && result.vectors.every(v => Array.isArray(v) && v.length === dimensions && v.every(x => typeof x === 'number' && Number.isFinite(x)))
    && result.tokenCounts.every(t => Number.isInteger(t) && t >= 0);
  if (!ok) throw new EmbeddingError('embedding_invalid_response');
  return result;
}
