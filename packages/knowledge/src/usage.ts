// Usage hook of the Wissenskern chat (docs/WISSENSKERN.md, admin chat step 5): the chat asks allow() before its first
// model call and reports record() for the paid calls, with token counts only (never text). The admin Worker passes the
// metered hook (meteredUsage in metering.ts: the per-tenant budget of docs/KI_VERBRAUCH.md); unmeteredUsage allows
// everything and records nothing (tests).

export interface KnowledgeUsage {
  tenantId: string;
  feature: 'chat';
  // e.g. 'vertex:claude-…'; the embedding model when the question was embedded.
  model: string;
  inputTokens: number;
  outputTokens: number;
  embeddingModel?: string;
  embeddingTokens?: number;
}

export interface KnowledgeUsageHook {
  // false: the tenant's budget is used up; the chat answers without calling the model.
  allow(tenantId: string): Promise<boolean>;
  record(usage: KnowledgeUsage): Promise<void>;
}

export const unmeteredUsage: KnowledgeUsageHook = {
  async allow() { return true; },
  async record() {},
};
