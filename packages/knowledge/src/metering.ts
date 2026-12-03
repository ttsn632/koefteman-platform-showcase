// AI usage metering per restaurant (docs/KI_VERBRAUCH.md, migration 202611011501): the guard every caller asks BEFORE a
// model call on Vertex AI, and the recorder it reports the call's tokens to afterwards. The budget (30 EUR per month by
// default) and the pause at 100 % are backend policy in the database; this module only talks to its service-role RPCs.
// Only counts, model names and ids travel here, never text.

// receipt: the receipt reading of Belege (Anthropic API, docs/BELEGE.md "KI-Verbrauch", migration 202611012201).
// agent.orders / agent.sortiment / agent.import: the model calls of Usta, the agent of the admin panel, by area: questions
// in the orders, questions and menus as text in Sortiment, a menu from a photo, PDF or Word file (docs/KUECHEN_AGENT.md,
// migration 202611031301), agent.belege: questions about receipts in Belege (docs/USTA_BELEGE.md, migration 202612022101),
// agent.hours / agent.stats: Usta in Öffnungszeiten and Statistiken (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md, 202612022301),
// agent.staff / agent.haccp: questions in Arbeitszeiten and HACCP (docs/USTA_ARBEITSZEITEN_HACCP.md, 202612030101),
// agent.promotions / agent.loyalty / agent.delivery: Usta in Angebote, Treueprogramm and Liefergebiet (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md, 202612030201),
// agent.mail: Usta's mail summaries and drafts (docs/USTA_MAIL.md, migration 202612030231).
// 'agent' (202611021401) remains for the calls recorded before the split.
export type AiFeature = 'embedding' | 'chat' | 'receipt' | 'agent' | 'agent.orders' | 'agent.sortiment' | 'agent.import' | 'agent.belege' | 'agent.hours' | 'agent.stats'
  | 'agent.staff' | 'agent.haccp' | 'agent.promotions' | 'agent.loyalty' | 'agent.delivery' | 'agent.mail';

export type AiBudgetRefusal = 'budget_exhausted' | 'tenant_suspended' | 'unknown_tenant';

// ai_budget_allows_v1.
export interface AiBudgetDecision {
  allowed: boolean;
  reason: AiBudgetRefusal | null;
  // German, for the admin; set when refused.
  message?: string;
  usedEur?: number;
  budgetEur?: number;
  // End of the restaurant's budget month (ISO timestamp): the pause lifts then at the latest.
  resetsAt?: string;
}

export interface AiUsageRecord {
  tenantId: string;
  feature: AiFeature;
  // As stored with the call, e.g. 'vertex:gemini-embedding-001'.
  model: string;
  inputTokens: number;
  outputTokens?: number;
  // Cached input of an Anthropic call (cache_creation_input_tokens / cache_read_input_tokens), priced from the model's
  // cache prices in ai_price_table (migration 202611031301); sent only when given.
  cacheWriteTokens?: number;
  cacheReadTokens?: number;
  // Optional id of the call: a record repeated with the same id is stored once.
  requestId?: string;
}

export interface AiMeter {
  allows(tenantId: string): Promise<AiBudgetDecision>;
  record(usage: AiUsageRecord): Promise<void>;
}

const REFUSALS: ReadonlySet<string> = new Set(['budget_exhausted', 'tenant_suspended', 'unknown_tenant']);

// The meter over the service-role RPCs; rpc(name, args) calls PostgREST (the Worker passes its service-role helper) and
// answers the parsed JSON. An answer of unexpected shape counts as refused (fail closed); a failing rpc throws.
export function aiRpcMeter(rpc: (name: string, args: Record<string, unknown>) => Promise<unknown>): AiMeter {
  return {
    async allows(tenantId) {
      const answer = await rpc('ai_budget_allows_v1', { p_tenant_id: tenantId }) as Partial<AiBudgetDecision> | null;
      if (answer?.allowed === true) {
        return { allowed: true, reason: null, usedEur: answer.usedEur, budgetEur: answer.budgetEur, resetsAt: answer.resetsAt };
      }
      const reason = typeof answer?.reason === 'string' && REFUSALS.has(answer.reason) ? answer.reason as AiBudgetRefusal : 'budget_exhausted';
      return { allowed: false, reason, message: typeof answer?.message === 'string' ? answer.message : undefined,
        usedEur: answer?.usedEur, budgetEur: answer?.budgetEur, resetsAt: answer?.resetsAt };
    },
    async record(usage) {
      await rpc('record_ai_usage_v1', {
        p_tenant_id: usage.tenantId, p_feature: usage.feature, p_model: usage.model,
        p_input_tokens: Math.max(0, Math.round(usage.inputTokens)), p_output_tokens: Math.max(0, Math.round(usage.outputTokens ?? 0)),
        p_request_id: usage.requestId ?? null,
        ...(usage.cacheWriteTokens !== undefined || usage.cacheReadTokens !== undefined ? {
          p_cache_write_tokens: Math.max(0, Math.round(usage.cacheWriteTokens ?? 0)),
          p_cache_read_tokens: Math.max(0, Math.round(usage.cacheReadTokens ?? 0)),
        } : {}),
      });
    },
  };
}

// Seconds until a refused restaurant should be asked again: until its month ends, but at most `max` (so a raised budget
// is noticed soon) and at least a minute.
export function budgetRetrySeconds(decision: AiBudgetDecision, max: number, now: number = Date.now()): number {
  const until = decision.resetsAt ? Date.parse(decision.resetsAt) : NaN;
  const seconds = Number.isFinite(until) ? Math.ceil((until - now) / 1000) : max;
  return Math.min(Math.max(seconds, 60), max);
}

// The usage hook of the admin chat (KnowledgeUsageHook in usage.ts): allow() asks the guard, record() stores the chat
// model's tokens and, when the question was embedded, the embedding's tokens as a second call. A record without chat
// tokens (the model was not called, e.g. no hits) stores only the embedding. The admin Worker wires it as
// `usage: meteredUsage(aiRpcMeter((name, args) => serviceRpcJson(env, name, args)))`.
export interface ChatUsage {
  tenantId: string;
  feature: 'chat';
  model: string;
  inputTokens: number;
  outputTokens: number;
  embeddingModel?: string;
  embeddingTokens?: number;
}

export function meteredUsage(meter: AiMeter): { allow(tenantId: string): Promise<boolean>; record(usage: ChatUsage): Promise<void> } {
  return {
    async allow(tenantId) {
      return (await meter.allows(tenantId)).allowed;
    },
    async record(usage) {
      const records: AiUsageRecord[] = [];
      if (usage.inputTokens > 0 || usage.outputTokens > 0) {
        records.push({ tenantId: usage.tenantId, feature: 'chat', model: usage.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
      }
      if (usage.embeddingModel && usage.embeddingTokens && usage.embeddingTokens > 0) {
        records.push({ tenantId: usage.tenantId, feature: 'embedding', model: usage.embeddingModel, inputTokens: usage.embeddingTokens });
      }
      const failed = (await Promise.allSettled(records.map(r => meter.record(r)))).find(r => r.status === 'rejected');
      if (failed) throw failed.reason;
    },
  };
}
