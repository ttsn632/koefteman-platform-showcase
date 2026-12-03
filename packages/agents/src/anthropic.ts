// Claude through the Anthropic API as the model of an agent (docs/KUECHEN_AGENT.md): the fallback to Claude on Vertex AI
// in the EU (vertex.ts), with the same request (messages.ts). Only config.ts creates the configuration, and only the agent code calls it,
// after pseudonymisation (@koefteman/privacy): no name, phone, e-mail, address or free-text note of a customer is part
// of a request; every call passes the gate of privacyGate.ts first (a value in clear text: model_input_not_pseudonymised,
// no request sent). Anthropic processes the request outside the EU (the Messages API offers no EU-only processing) under
// the owner's commercial terms and DPA; API data is not used for training. The key is the Worker secret
// ANTHROPIC_API_KEY; it is never logged or stored, and the base URL is fixed.
// One request per call, no SDK retries; streamed when the agent code asks for the text as it arrives (onText, Usta's
// chats), else one answer. Only the configured model (AGENT_AI_MODEL) answers and is billed; a refusal
// surfaces as model_refused. The billed tokens are reported as the API counts them: uncached input, output, cache writes
// and cache reads; record_ai_usage_v1 prices each with the model's row of ai_price_table.
import Anthropic, {
  APIConnectionError, APIError, AuthenticationError, BadRequestError, NotFoundError, PermissionDeniedError, RateLimitError,
  UnprocessableEntityError,
} from '@anthropic-ai/sdk';
import type { AnthropicAgentConfig } from './config';
import { assertModelInput, billedTokens, completionOf, messagesBody, type AgentEffort } from './messages';
import { AgentModelError, type AgentModel, type ProviderFailure } from './model';

// Fixed: no environment variable or setting can point the client (and the key) elsewhere.
export const ANTHROPIC_API_URL = 'https://api.anthropic.com';
export const AGENT_TIMEOUT_MS = 60000;

// effort: 'low' for Usta's questions; the import of a menu from a photo or PDF (menuImport.ts) reads with 'medium'.
// onProviderError: called once per failed request (any provider error but a rate limit) with the provider's detail
// (ProviderFailure, model.ts), before the error is thrown.
export function createAnthropicAgentModel(config: AnthropicAgentConfig, options: { fetch?: typeof fetch; timeoutMs?: number; effort?: AgentEffort;
  onProviderError?: (failure: ProviderFailure) => void } = {}): AgentModel {
  const timeout = options.timeoutMs ?? AGENT_TIMEOUT_MS;
  const client = new Anthropic({ apiKey: config.apiKey, authToken: null, baseURL: ANTHROPIC_API_URL, maxRetries: 0, timeout,
    ...(options.fetch ? { fetch: options.fetch } : {}) });
  const name = `anthropic:${config.model}`;
  return {
    model: name,
    async complete({ system, messages, tools, maxTokens, allowTruncated, onText }) {
      assertModelInput(messages);
      const body = { model: config.model, ...messagesBody({ system, messages, tools, maxTokens }, options.effort ?? 'low') };
      let response;
      let reported: (() => Parameters<typeof billedTokens>[0]) | undefined;
      try {
        if (onText) {
          // Streamed: the same request, its text handed over piece by piece; the final message is the one create returns.
          const stream = client.messages.stream(body);
          reported = () => stream.currentMessage?.usage;
          stream.on('text', delta => { try { onText(delta); } catch { /* a failed listener never changes the answer */ } });
          response = await stream.finalMessage();
        } else {
          response = await client.messages.create(body);
        }
      } catch (error) {
        let mapped = agentModelError(error);
        if (mapped.code !== 'model_rate_limited' && options.onProviderError) {
          try { options.onProviderError({ code: mapped.code, ...providerDetail(error) }); } catch { /* a failed log line never changes the answer */ }
        }
        // A stream that fails after it began (an error event, cut off) may already be billed: what it reported counts.
        const sofar = reported?.();
        if (sofar) mapped = new AgentModelError(mapped.code, { ...(mapped.status ? { status: mapped.status } : {}),
          ...(mapped.retryAfterSeconds ? { retryAfterSeconds: mapped.retryAfterSeconds } : {}), model: name, ...billedTokens(sofar) });
        throw mapped;
      }
      const billed = { model: `anthropic:${response.model || config.model}`, ...billedTokens(response.usage) };
      return completionOf(response, billed, allowTruncated);
    },
  };
}

// The provider's detail of a failed request (ProviderFailure). The body is {type: 'error', error: {type, message}}; a
// network error or timeout has no status, its type is the SDK's error name.
export function providerDetail(error: unknown): Omit<ProviderFailure, 'code'> {
  if (!(error instanceof APIError)) return {};
  if (error instanceof APIConnectionError) return { type: error.name };
  const body = (error.error ?? {}) as { error?: { type?: unknown } };
  const type = typeof body.error?.type === 'string' ? body.error.type : error.type ?? undefined;
  return { ...(error.status !== undefined ? { status: error.status } : {}), ...(type ? { type } : {}),
    ...(error.requestID ? { requestId: error.requestID } : {}) };
}

// The SDK's typed errors, most specific first. Codes and status only, never the message (it can quote the request); the
// detail of a failure goes to onProviderError only (providerDetail).
function agentModelError(error: unknown): AgentModelError {
  if (error instanceof AgentModelError) return error;
  if (error instanceof RateLimitError) {
    const wait = Number(error.headers?.get?.('retry-after'));
    return new AgentModelError('model_rate_limited', { status: 429, retryAfterSeconds: Number.isFinite(wait) && wait > 0 ? Math.min(Math.ceil(wait), 3600) : 60 });
  }
  if (error instanceof AuthenticationError || error instanceof PermissionDeniedError) return new AgentModelError('model_auth', { status: error.status });
  // 402: the organisation's credit or the spend limit set in the Console is used up; the owner has to act.
  if (error instanceof APIError && error.status === 402) return new AgentModelError('model_auth', { status: 402 });
  if (error instanceof BadRequestError || error instanceof UnprocessableEntityError || error instanceof NotFoundError) {
    return new AgentModelError('model_rejected', { status: error.status });
  }
  if (error instanceof APIConnectionError) return new AgentModelError('model_unavailable');
  if (error instanceof APIError) return new AgentModelError('model_unavailable', { status: error.status });
  return new AgentModelError('model_unavailable');
}
