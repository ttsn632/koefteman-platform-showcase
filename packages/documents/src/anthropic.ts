// Claude through the Anthropic API as the reader of receipts (docs/BELEGE.md "KI-Auslesen"): the owner's deliberate
// exception for receipts only, as a transition until the platform's Vertex AI setup reads them. Only the switch in
// receiptAi.ts creates it, and only for documents that pass its receipt gate (never a sensitive letter, never a letter or
// other document). What leaves: the receipt's file (PDF pages or photo) and the fixed instructions; no file name, no
// tenant, no customer data, no metadata. Anthropic processes the request outside the EU (inference "global"; the
// Messages API offers no EU-only processing) under the owner's commercial terms and DPA; API data is not used for
// training. The key is the admin Worker's secret ANTHROPIC_API_KEY, set by the owner; it is never logged or stored.
import Anthropic, {
  APIConnectionError, APIConnectionTimeoutError, APIError, AuthenticationError, BadRequestError, NotFoundError, PermissionDeniedError, RateLimitError,
  UnprocessableEntityError,
} from '@anthropic-ai/sdk';
import type { Message, TextBlock } from '@anthropic-ai/sdk/resources/messages';
import { EXTRACTION_SYSTEM, EXTRACT_BUDGET_MS, ExtractionError, extractionSchema, normalizePages, normalizeSuggestion, type ExtractionProvider, type ExtractionUsage } from './extraction';
import { toBase64 } from './files';
import { languageCode } from './language';
import { scanPageImages } from './pages';

// Fixed: no environment variable or setting can point the client (and the key) elsewhere.
export const ANTHROPIC_API_URL = 'https://api.anthropic.com';
// The model when DOCUMENT_AI_MODEL is not set: the current Claude Sonnet (docs/BELEGE.md lists how to change it).
export const ANTHROPIC_DEFAULT_MODEL = 'claude-sonnet-5-5';
// A first-party model id as Anthropic publishes it (e.g. claude-sonnet-5-5); provider-prefixed ids (anthropic.…, …@date)
// belong to other platforms.
const MODEL = /^claude-[a-z0-9-]{1,60}$/;

export interface AnthropicConfig { apiKey: string; model: string }
// missing_key: the secret is not set (AI stays off); model_not_allowed: DOCUMENT_AI_MODEL is not a first-party model id.
export type AnthropicConfigProblem = 'missing_key' | 'model_not_allowed';

export function anthropicConfig(input: { apiKey?: string; model?: string }):
  { ok: true; config: AnthropicConfig } | { ok: false; problem: AnthropicConfigProblem } {
  const apiKey = input.apiKey?.trim() ?? '';
  const model = input.model?.trim() || ANTHROPIC_DEFAULT_MODEL;
  if (!apiKey) return { ok: false, problem: 'missing_key' };
  if (!MODEL.test(model)) return { ok: false, problem: 'model_not_allowed' };
  return { ok: true, config: { apiKey, model } };
}

// Request limits of the Messages API: a PDF up to 32 MB (ours are at most 10 MB), an image up to 5 MB once
// base64-encoded (also the limit of a menu photo for Usta, docs/USTA_SORTIMENT.md S3).
export const IMAGE_BYTES = Math.floor(5 * 1024 * 1024 * 3 / 4);
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
// A scan of up to this many pages goes to the model as its page images (the straightened, cleaned pages at full
// resolution) instead of as a PDF; above it, image and document blocks of one request have stricter size rules.
const SCAN_IMAGE_PAGES = 20;
// The answer carries the text of every page. When it does not fit (max_tokens) or does not arrive within its share of
// the budget, the document is asked again, in the time left, for the fields and the text of its first pages only (the
// document then shows that its text is partial); that answer is small enough to arrive in time.
const MAX_OUTPUT_TOKENS = 48000;
const FULL_TEXT_SHARE = 0.55;
const TEXT_PAGES_WHEN_LONG = 3;
const MAX_OUTPUT_TOKENS_WHEN_LONG = 8000;

export function createAnthropicExtractor({ config, categories, fetch: fetchImpl, budgetMs = EXTRACT_BUDGET_MS }: {
  config: AnthropicConfig; categories: readonly string[]; fetch?: typeof fetch; budgetMs?: number;
}): ExtractionProvider {
  // No SDK retries (the integration outbox retries with backoff and records every attempt); key and base URL always
  // given, never read from the environment.
  const client = new Anthropic({ apiKey: config.apiKey, authToken: null, baseURL: ANTHROPIC_API_URL, maxRetries: 0, timeout: budgetMs,
    ...(fetchImpl ? { fetch: fetchImpl } : {}) });

  return {
    id: 'anthropic',
    accepts: (mimeType, bytes) => mimeType === 'application/pdf' ? bytes <= 10 * 1024 * 1024 : IMAGE_TYPES.includes(mimeType) && bytes <= IMAGE_BYTES,
    async extract({ bytes, mimeType }) {
      const deadline = Date.now() + budgetMs;
      // Tokens of every answer that arrived, billed whether or not it could be used.
      const usage: ExtractionUsage = { model: config.model, inputTokens: 0, outputTokens: 0 };
      const count = (response: Message) => {
        usage.model = response.model || config.model;
        usage.inputTokens += (response.usage.input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0) + (response.usage.cache_read_input_tokens ?? 0);
        usage.outputTokens += response.usage.output_tokens ?? 0;
        return response;
      };
      const fail = (error: ExtractionError) => {
        if (usage.inputTokens || usage.outputTokens) error.usage = { ...usage };
        return error;
      };
      // A scanned PDF as its page images, in order; any other PDF as a document (the model sees each page's image and
      // its text layer); a photo as it is.
      const scan = mimeType === 'application/pdf' ? await scanPageImages(bytes, SCAN_IMAGE_PAGES) : null;
      const image = (data: Uint8Array, type: string) => ({ type: 'image' as const,
        source: { type: 'base64' as const, media_type: type as 'image/jpeg' | 'image/png' | 'image/webp', data: toBase64(data) } });
      const source = scan && scan.every(p => p.jpeg.length <= IMAGE_BYTES)
        ? scan.flatMap((p, i) => [{ type: 'text' as const, text: `Page ${i + 1} of ${scan.length}:` }, image(p.jpeg, 'image/jpeg')])
        : mimeType === 'application/pdf'
          ? [{ type: 'document' as const, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data: toBase64(bytes) } }]
          : [image(bytes, mimeType)];
      const ask = (timeout: number, textPages?: number) => client.messages.create({
        model: config.model,
        max_tokens: textPages ? MAX_OUTPUT_TOKENS_WHEN_LONG : MAX_OUTPUT_TOKENS,
        system: EXTRACTION_SYSTEM,
        output_config: { effort: textPages ? 'low' : 'medium', format: { type: 'json_schema', schema: extractionSchema(categories, textPages) } },
        messages: [{ role: 'user', content: [...source, { type: 'text', text: textPages
          ? `Report the fields of this document and the text of its first ${textPages} pages only.`
          : 'Report the fields and the text of each page of this document.' }] }],
      }, { timeout: Math.max(1, Math.floor(timeout)) }).then(count);
      let response: Message | null;
      try {
        response = await ask(Math.min(budgetMs * FULL_TEXT_SHARE, deadline - Date.now()));
      } catch (error) {
        if (!(error instanceof APIConnectionTimeoutError)) throw fail(anthropicError(error));
        response = null;
      }
      if (!response || response.stop_reason === 'max_tokens') {
        try {
          response = await ask(deadline - Date.now(), TEXT_PAGES_WHEN_LONG);
        } catch (error) {
          throw fail(anthropicError(error));
        }
      }
      if (response.stop_reason === 'refusal') throw fail(new ExtractionError('rejected', 'refusal'));
      if (response.stop_reason === 'max_tokens') throw fail(new ExtractionError('rejected', 'max_tokens'));
      const text = response.content.find((b): b is TextBlock => b.type === 'text')?.text;
      let raw: unknown;
      try { raw = JSON.parse(text ?? ''); } catch { throw fail(new ExtractionError('temporary', 'invalid_json')); }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw fail(new ExtractionError('temporary', 'invalid_json'));
      const fields = raw as Record<string, unknown>;
      const language = languageCode(fields.language);
      return { suggestion: normalizeSuggestion(fields, 'anthropic', response.model, categories), ...normalizePages(fields.pages, fields.pageCount),
        ...(language ? { language } : {}), usage };
    },
  };
}

// The SDK's typed errors, most specific first, mapped to what the outbox should do. Codes only, never the message (it
// can quote the request).
function anthropicError(error: unknown): ExtractionError {
  if (error instanceof ExtractionError) return error;
  if (error instanceof RateLimitError) {
    const wait = Number(error.headers?.get?.('retry-after'));
    return new ExtractionError('rate_limited', 'rate_limited', Number.isFinite(wait) && wait > 0 ? Math.ceil(wait) : 60);
  }
  if (error instanceof AuthenticationError || error instanceof PermissionDeniedError || error instanceof NotFoundError) {
    return new ExtractionError('unavailable', `anthropic_${error.status}`);
  }
  // 402: the organisation's credit or the spend limit set in the Console is used up; the owner has to act.
  if (error instanceof APIError && error.status === 402) return new ExtractionError('unavailable', 'anthropic_402');
  if (error instanceof BadRequestError || error instanceof UnprocessableEntityError) return new ExtractionError('rejected', `anthropic_${error.status}`);
  if (error instanceof APIConnectionError) return new ExtractionError('temporary', 'anthropic_unreachable');
  if (error instanceof APIError) return new ExtractionError('temporary', `anthropic_${error.status ?? 'error'}`);
  return new ExtractionError('temporary', error instanceof Error ? error.name : 'unknown');
}
