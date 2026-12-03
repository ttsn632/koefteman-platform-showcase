// Which AI reads receipts, and what it may read (docs/BELEGE.md "KI-Auslesen").
// * The switch DOCUMENT_AI_PROVIDER: off (default, also when unset), anthropic (Claude through the Anthropic API, the
//   owner's exception for receipts, anthropic.ts) or vertex (planned, not available yet: stays off). Anything else, e.g.
//   the former "bedrock", is refused and the AI stays off. Nothing here calls AWS.
// * The receipt gate: only receipts leave the platform. A sensitive letter (marked, or its file name points at one), a
//   letter or other document, and a document nobody has classified yet (an inbound mail attachment) are never sent; an
//   upload or scan says whether it is a Beleg (kind open: 'receipt_unspecified', refined by the AI) or a Brief. Whatever is not read by the AI keeps the on-device text
//   recognition (Tesseract/pdf.js in the admin) and is filled in by hand.
// * The metering: every reading asks the tenant's AI budget first and reports the billed tokens afterwards
//   (docs/KI_VERBRAUCH.md; the Worker passes the platform meter); only counts and ids, never text.
import { anthropicConfig, createAnthropicExtractor, type AnthropicConfig, type AnthropicConfigProblem } from './anthropic';
import type { ExtractionProvider } from './extraction';
import { looksSensitive } from './sensitive';

export const DOCUMENT_AI_PROVIDERS = ['off', 'anthropic', 'vertex'] as const;
export type DocumentAiProvider = typeof DOCUMENT_AI_PROVIDERS[number];

export type DocumentAiConfig = { provider: 'anthropic'; anthropic: AnthropicConfig };
// vertex_not_available: Vertex AI is chosen but does not read receipts yet; unknown_provider: any other value.
export type DocumentAiProblem = AnthropicConfigProblem | 'vertex_not_available' | 'unknown_provider';

// The platform's AI for receipts from the Worker's settings: null when off, a problem when the setting is refused (the
// AI stays off and the cron logs why).
export function documentAiConfig(input: { provider?: string; model?: string; anthropicApiKey?: string }):
  { config: DocumentAiConfig } | { problem: DocumentAiProblem } | null {
  const provider = input.provider?.trim().toLowerCase();
  if (!provider || provider === 'off') return null;
  if (provider === 'vertex') return { problem: 'vertex_not_available' };
  if (provider !== 'anthropic') return { problem: 'unknown_provider' };
  const result = anthropicConfig({ apiKey: input.anthropicApiKey, model: input.model });
  return result.ok ? { config: { provider: 'anthropic', anthropic: result.config } } : { problem: result.problem };
}

export function createReceiptExtractor(config: DocumentAiConfig, categories: readonly string[], options: { fetch?: typeof fetch; budgetMs?: number } = {}): ExtractionProvider {
  return createAnthropicExtractor({ config: config.anthropic, categories, ...options });
}

// What the admin shows about the AI service (no key, of course).
export function documentAiDescription(config: DocumentAiConfig) {
  return { provider: config.provider, service: 'Claude (Anthropic API)', model: config.anthropic.model, location: 'außerhalb der EU (Anthropic, global)' };
}

// Belege the AI reads: bookkeeping documents and a Beleg whose kind is still open; letters and other documents are only
// filed and never go to the AI.
export const RECEIPT_TYPES: readonly string[] = ['invoice', 'receipt', 'credit_note', 'receipt_unspecified'];
// unclassified: no type yet, waits until someone classifies it; not_receipt: a letter or other document, never read.
export type ReceiptGateRefusal = 'sensitive' | 'unclassified' | 'not_receipt';

// Whether a document may go to the AI: not sensitive (marked, or its file name points at a sensitive letter), and
// classified as a Beleg (receipt, invoice, credit note, or a Beleg whose kind is open).
export function receiptGate(document: { sensitive: boolean; documentType: string | null; fileName?: string | null }):
  { ok: true } | { ok: false; refusal: ReceiptGateRefusal } {
  if (document.sensitive || looksSensitive(document.fileName)) return { ok: false, refusal: 'sensitive' };
  if (document.documentType === null) return { ok: false, refusal: 'unclassified' };
  if (!RECEIPT_TYPES.includes(document.documentType)) return { ok: false, refusal: 'not_receipt' };
  return { ok: true };
}

// The AI metering a reading needs (satisfied by AiMeter of @koefteman/knowledge/metering, docs/KI_VERBRAUCH.md):
// allows() before a document is sent, record() with the billed tokens afterwards.
export interface ReceiptBudgetDecision { allowed: boolean; reason?: string | null; message?: string; resetsAt?: string }
export interface ReceiptUsageRecord {
  tenantId: string;
  feature: 'receipt';
  // e.g. 'anthropic:claude-sonnet-5-5'.
  model: string;
  inputTokens: number;
  outputTokens: number;
  // The job attempt: a repeated record of the same attempt is stored once.
  requestId: string;
}
export interface ReceiptMeter {
  allows(tenantId: string): Promise<ReceiptBudgetDecision>;
  record(usage: ReceiptUsageRecord): Promise<void>;
}
// How long a document waits when the budget refused it: until the tenant's budget month ends, at most an hour (a raised
// budget is noticed soon), at least a minute.
export function budgetRetrySeconds(decision: ReceiptBudgetDecision, now: number = Date.now()): number {
  const until = decision.resetsAt ? Math.ceil((Date.parse(decision.resetsAt) - now) / 1000) : NaN;
  return Number.isFinite(until) ? Math.min(Math.max(until, 60), 3600) : 3600;
}
