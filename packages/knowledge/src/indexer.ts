// Indexer of the Wissenskern (docs/WISSENSKERN.md): the handler of the outbox job 'document.indexable' (provider
// 'knowledge', docs/INTEGRATION_OUTBOX.md). The job carries no content; the handler reads the document's current
// state (knowledge_subject_v1) and brings the store in line with it:
// * not indexable (deleted, sensitive, rejected, no text) or of a kind the store does not admit yet (letters, other
//   documents): all chunks and embeddings of the document are removed;
// * unchanged (same text hash, model and chunker version as stored): nothing to do;
// * otherwise the text is cut into chunks (chunker.ts), every chunk is pseudonymised, embedded and the document's
//   chunks are replaced in one transaction (replace_knowledge_chunks_v1, which checks the document again).
// Nothing leaves for an external model unless both an embedding provider (platform switch, vertex.ts) and a
// pseudonymisation hook are there: by default the hook is @koefteman/privacy (privacy.ts); without an embedder, or with
// the hook explicitly switched off (null), the job waits (deferred, not counted) and only removals run.
// Every model call is metered (metering.ts, docs/KI_VERBRAUCH.md): the restaurant's AI budget is asked right before the
// embedding and the tokens are recorded after it; without a meter, or with the budget used up, the job waits too.
// The stored chunk keeps the original wording (for citations in the admin); only the pseudonymised text is embedded.
// Never logs or reports content: results carry counts and short codes only.

import { CHUNKER_VERSION, chunkPages, type ChunkOptions, type ChunkPage } from './chunker';
import { EmbeddingError, billedTokens, checkEmbeddingResult, KNOWLEDGE_DIMENSIONS, type EmbeddingProvider, type EmbeddingResult } from './embeddings';
import { budgetRetrySeconds, type AiMeter } from './metering';
import { privacyPseudonymizeHook } from './privacy';

export const DOCUMENT_INDEXABLE = 'document.indexable';
export const KNOWLEDGE_PROVIDER = 'knowledge';
// Kinds of accounting documents the store admits (as knowledge_admitted_document_type in 202610311001).
export const ADMITTED_DOCUMENT_TYPES: ReadonlySet<string> = new Set(['invoice', 'receipt', 'credit_note']);
// A disabled indexer looks again after this long (deferred jobs do not count as attempts).
export const DISABLED_RETRY_SECONDS = 6 * 3600;
// Same upper bound as replace_knowledge_chunks_v1 (202610311001); refuse before any model call.
export const MAX_CHUNKS_PER_DOCUMENT = 2000;
// A restaurant whose AI budget is used up is asked again after this long at most (a raised budget is noticed then),
// at the latest when its budget month ends.
export const BUDGET_RETRY_SECONDS = 6 * 3600;

// Structurally the outbox's ClaimedJob and JobResult (packages/integrations/src/outbox.ts).
export interface IndexJob {
  tenantId: string;
  kind: string;
  subjectType: string;
  subjectId: string | null;
  attempts: number;
  maxAttempts: number;
}

export interface IndexResult {
  outcome: 'succeeded' | 'skipped' | 'retry' | 'deferred' | 'held' | 'failed' | 'cancelled';
  errorCode?: string;
  message?: string;
  retryAfterSeconds?: number;
  detail?: Record<string, unknown>;
  pauseTenant?: boolean;
}

// knowledge_subject_v1, as far as the indexer reads it.
export type KnowledgeSubject =
  | { indexable: false; reason: string }
  | { indexable: true; subject: { documentType: string | null; textHash: string; pages: ChunkPage[] } };

export interface ChunkState {
  chunks: number;
  sourceTextHash: string | null;
  embeddingModel: string | null;
  chunkerVersion: number | null;
  consistent: boolean;
}

export interface StoredChunk {
  page: number;
  index: number;
  content: string;
  tokenCount: number;
  embedding: number[];
}

export interface KnowledgeStore {
  subject(tenantId: string, subjectType: string, subjectId: string): Promise<KnowledgeSubject>;
  state(tenantId: string, subjectType: string, subjectId: string): Promise<ChunkState>;
  replace(input: { tenantId: string; subjectType: string; subjectId: string; textHash: string; embeddingModel: string; chunkerVersion: number;
    chunks: StoredChunk[] }): Promise<{ stored: true; chunks: number } | { stored: false; reason: string }>;
  remove(tenantId: string, subjectType: string, subjectId: string): Promise<number>;
}

// The pseudonymisation step before any text leaves for a model (docs/WISSENSKERN.md; default privacyPseudonymizeHook).
// It answers the text to embed, or refuses (e.g. it cannot make the text safe), then nothing of the document is
// embedded.
export type PseudonymizeHook = (input: { tenantId: string; subjectType: string; subjectId: string; page: number; text: string })
  => Promise<{ text: string } | { refused: string }>;

export interface IndexerOptions {
  store: KnowledgeStore;
  // Absent while the platform switch is off or the Vertex settings are incomplete.
  embedder?: EmbeddingProvider | null;
  // Defaults to @koefteman/privacy (privacyPseudonymizeHook); null switches it off, then nothing is embedded.
  pseudonymize?: PseudonymizeHook | null;
  chunkOptions?: ChunkOptions;
  // The AI budget guard and recorder (metering.ts); absent means no model is called.
  meter?: AiMeter | null;
}

const MESSAGES = {
  embeddings_disabled: 'Der Wissenskern ist auf der Plattform noch nicht eingeschaltet; der Beleg wird später aufgenommen.',
  pseudonymization_missing: 'Ohne Pseudonymisierung geht kein Text an ein KI-Modell; der Beleg wird später aufgenommen.',
  ai_metering_missing: 'Ohne Verbrauchsmessung geht kein Text an ein KI-Modell; der Beleg wird später aufgenommen.',
  ai_budget_exhausted: 'Das KI-Budget dieses Betriebs ist aufgebraucht; der Beleg wird aufgenommen, sobald wieder Budget da ist.',
  embedding_rate_limited: 'Der Dienst für den Wissenskern bremst gerade; es geht gleich weiter.',
  embedding_unavailable: 'Der Dienst für den Wissenskern ist gerade nicht erreichbar. Es wird automatisch erneut versucht.',
  embedding_auth: 'Der Zugang zum Dienst für den Wissenskern wurde abgelehnt (Plattform-Einstellung).',
  embedding_rejected: 'Der Dienst für den Wissenskern hat einen Abschnitt nicht angenommen.',
  embedding_invalid_response: 'Der Dienst für den Wissenskern hat unerwartet geantwortet. Es wird automatisch erneut versucht.',
  too_many_chunks: 'Der Beleg hat zu viele Abschnitte für den Wissenskern und wird nicht aufgenommen.',
} as const;

function embeddingFailure(error: EmbeddingError, usageRecorded: boolean): IndexResult {
  const usage = usageRecorded ? {} : { usageRecorded };
  switch (error.code) {
    case 'embedding_rate_limited':
      return { outcome: 'deferred', errorCode: error.code, message: MESSAGES[error.code], retryAfterSeconds: error.retryAfterSeconds ?? 60, pauseTenant: true,
        ...(usageRecorded ? {} : { detail: { usageRecorded } }) };
    case 'embedding_rejected':
      return { outcome: 'failed', errorCode: error.code, message: MESSAGES[error.code], detail: { status: error.status ?? null, ...usage } };
    default:
      return { outcome: 'retry', errorCode: error.code, message: MESSAGES[error.code], detail: { status: error.status ?? null, ...usage } };
  }
}

async function removeAll(store: KnowledgeStore, job: IndexJob, subjectId: string, reason: string): Promise<IndexResult> {
  const removed = await store.remove(job.tenantId, job.subjectType, subjectId);
  return { outcome: removed > 0 ? 'succeeded' : 'skipped', detail: { action: 'removed', reason, chunks: removed } };
}

export function knowledgeIndexHandler(options: IndexerOptions): (job: IndexJob) => Promise<IndexResult> {
  const { store, embedder, chunkOptions, meter } = options;
  const pseudonymize = options.pseudonymize === undefined ? privacyPseudonymizeHook() : options.pseudonymize;
  return async job => {
    if (job.subjectType !== 'accounting_document' || !job.subjectId) {
      return { outcome: 'failed', errorCode: 'unknown_subject', message: 'Diese Art von Quelle kennt der Wissenskern nicht.' };
    }
    const subjectId = job.subjectId;
    const current = await store.subject(job.tenantId, job.subjectType, subjectId);
    if (!current.indexable) return removeAll(store, job, subjectId, current.reason);
    const { documentType, textHash, pages } = current.subject;
    if (!documentType || !ADMITTED_DOCUMENT_TYPES.has(documentType)) return removeAll(store, job, subjectId, 'not_admitted');

    // The gate: no embedding provider or no pseudonymisation, no text goes out. Stored chunks stay as they are (the
    // database removed them already if the text changed).
    if (!embedder) return { outcome: 'deferred', errorCode: 'embeddings_disabled', message: MESSAGES.embeddings_disabled, retryAfterSeconds: DISABLED_RETRY_SECONDS };
    if (!pseudonymize) return { outcome: 'deferred', errorCode: 'pseudonymization_missing', message: MESSAGES.pseudonymization_missing, retryAfterSeconds: DISABLED_RETRY_SECONDS };
    if (!meter) return { outcome: 'deferred', errorCode: 'ai_metering_missing', message: MESSAGES.ai_metering_missing, retryAfterSeconds: DISABLED_RETRY_SECONDS };
    if (embedder.dimensions !== KNOWLEDGE_DIMENSIONS) {
      return { outcome: 'failed', errorCode: 'embedding_dimensions', message: 'Das eingestellte Modell passt nicht zum Wissenskern (Plattform-Einstellung).' };
    }

    const state = await store.state(job.tenantId, job.subjectType, subjectId);
    if (state.chunks > 0 && state.consistent && state.sourceTextHash === textHash && state.embeddingModel === embedder.model
        && state.chunkerVersion === CHUNKER_VERSION) {
      return { outcome: 'skipped', detail: { action: 'unchanged', chunks: state.chunks } };
    }

    const chunks = chunkPages(pages, chunkOptions);
    if (!chunks.length) return removeAll(store, job, subjectId, 'empty');
    if (chunks.length > MAX_CHUNKS_PER_DOCUMENT) {
      return { outcome: 'failed', errorCode: 'too_many_chunks', message: MESSAGES.too_many_chunks };
    }

    const texts: string[] = [];
    for (const chunk of chunks) {
      const safe = await pseudonymize({ tenantId: job.tenantId, subjectType: job.subjectType, subjectId, page: chunk.page, text: chunk.content });
      if ('refused' in safe || typeof safe.text !== 'string' || !safe.text.trim()) {
        const removed = await store.remove(job.tenantId, job.subjectType, subjectId);
        return { outcome: 'skipped', errorCode: 'pseudonymization_refused', message: 'Der Beleg wird nicht in den Wissenskern aufgenommen, weil er sich nicht sicher pseudonymisieren lässt.',
          detail: { action: 'refused', chunks: removed } };
      }
      texts.push(safe.text);
    }

    // The budget guard, right before the model call. Refused (budget used up, restaurant suspended): the job waits
    // without counting, and so do the restaurant's other jobs in this run.
    const budget = await meter.allows(job.tenantId);
    if (!budget.allowed) {
      return { outcome: 'deferred', errorCode: `ai_${budget.reason ?? 'budget_exhausted'}`, message: budget.message ?? MESSAGES.ai_budget_exhausted,
        retryAfterSeconds: budgetRetrySeconds(budget, BUDGET_RETRY_SECONDS), pauseTenant: true };
    }

    // Every paid call is recorded, also those that completed before a failure. A failed record does not undo the work;
    // the result says so (usageRecorded: false) and the job goes on.
    const record = async (inputTokens: number): Promise<boolean> => {
      try {
        await meter.record({ tenantId: job.tenantId, feature: 'embedding', model: embedder.model, inputTokens });
        return true;
      } catch {
        return false;
      }
    };
    let answer: EmbeddingResult | undefined;
    let embedded: EmbeddingResult;
    try {
      answer = await embedder.embed(texts, 'document');
      embedded = checkEmbeddingResult(answer, texts.length, KNOWLEDGE_DIMENSIONS);
    } catch (error) {
      if (!(error instanceof EmbeddingError)) throw error;
      const billed = answer ? billedTokens(answer) : error.billedTokens;
      return embeddingFailure(error, billed > 0 ? await record(billed) : true);
    }
    const tokens = embedded.tokenCounts.reduce((a, b) => a + b, 0);
    const usageRecorded = await record(tokens);

    const result = await store.replace({
      tenantId: job.tenantId, subjectType: job.subjectType, subjectId, textHash, embeddingModel: embedder.model, chunkerVersion: CHUNKER_VERSION,
      chunks: chunks.map((chunk, i) => ({ page: chunk.page, index: chunk.index, content: chunk.content, tokenCount: embedded.tokenCounts[i], embedding: embedded.vectors[i] })),
    });
    if (!result.stored) {
      // not_indexable: it left the store meanwhile (the database removed its chunks); stale: its text changed and a newer
      // event follows. Either way nothing is left to do for this job.
      return { outcome: 'skipped', detail: { action: result.reason, chunks: 0, ...(usageRecorded ? {} : { usageRecorded }) } };
    }
    return { outcome: 'succeeded', detail: { action: 'indexed', chunks: result.chunks, pages: new Set(chunks.map(c => c.page)).size,
      tokens, ...(usageRecorded ? {} : { usageRecorded }) } };
  };
}

// The store over the service-role RPCs of 202610221701 and 202610311001; rpc(name, args) calls PostgREST (the Worker
// passes its service-role helper) and answers the parsed JSON.
export function knowledgeRpcStore(rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>): KnowledgeStore {
  return {
    async subject(tenantId, subjectType, subjectId) {
      return await rpc('knowledge_subject_v1', { p_tenant_id: tenantId, p_subject_type: subjectType, p_subject_id: subjectId }) as KnowledgeSubject;
    },
    async state(tenantId, subjectType, subjectId) {
      return await rpc('knowledge_chunk_state_v1', { p_tenant_id: tenantId, p_subject_type: subjectType, p_subject_id: subjectId }) as ChunkState;
    },
    async replace(input) {
      return await rpc('replace_knowledge_chunks_v1', {
        p_tenant_id: input.tenantId, p_subject_type: input.subjectType, p_subject_id: input.subjectId, p_text_hash: input.textHash,
        p_embedding_model: input.embeddingModel, p_chunker_version: input.chunkerVersion, p_chunks: input.chunks,
      }) as { stored: true; chunks: number } | { stored: false; reason: string };
    },
    async remove(tenantId, subjectType, subjectId) {
      const result = await rpc('delete_knowledge_chunks_v1', { p_tenant_id: tenantId, p_subject_type: subjectType, p_subject_id: subjectId }) as { deleted?: number };
      return typeof result?.deleted === 'number' ? result.deleted : 0;
    },
  };
}
