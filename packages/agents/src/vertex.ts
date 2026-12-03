// Claude on Google Vertex AI in the EU as the model of an agent (docs/KUECHEN_AGENT.md): the owner's target of
// 18.11.2026, Claude Haiku 5.5 for Usta's questions (Sonnet 5.5 for the import of a menu). REST from the Worker with the
// Wissenskern's Google project, location and service account (docs/WISSENSKERN.md; the token source of
// @koefteman/knowledge/vertex, the endpoint of @koefteman/knowledge/claude-vertex); the Anthropic Vertex SDK needs
// Google's Node auth library, which does not run in a Worker.
// From Google's "Request predictions with Claude models" and the Claude on Vertex AI page (read 18.11.2026):
// * POST https://aiplatform.eu.rep.googleapis.com/v1/projects/{project}/locations/eu/publishers/anthropic/models/{model}:rawPredict
//   with the Messages API body plus "anthropic_version"; the model goes in the URL, not the body.
// * Only the EU multi-region `eu`: ML processing stays inside the EU member states. Claude Haiku 5.5 (claude-haiku-5-5,
//   GA) and Sonnet 5.5 are offered there; prompt caching, effort, strict tool use, image and PDF input (base64 only)
//   are supported, so the request is exactly the one of the Anthropic API (messages.ts).
// Only config.ts creates the configuration, and only the agent code calls it, after pseudonymisation
// (@koefteman/privacy); every call passes the gate of privacyGate.ts first. One request per call, no retries; only the
// configured model answers and is billed as 'vertex:<model>' (priced in ai_price_table at the EU multi-region price).
// Nothing is logged here; errors carry codes, the HTTP status and billed token counts only, never the prompt, the
// answer, the key or the access token.
import { MessageStream } from '@anthropic-ai/sdk/lib/MessageStream';
import { Stream } from '@anthropic-ai/sdk/streaming';
import { EmbeddingError } from '@koefteman/knowledge/embeddings';
import { ANTHROPIC_VERTEX_VERSION } from '@koefteman/knowledge/claude-vertex';
import { serviceAccountTokenSource, type ServiceAccount } from '@koefteman/knowledge/vertex';
import type { VertexAgentConfig } from './config';
import { assertModelInput, billedTokens, completionOf, messagesBody, type AgentEffort } from './messages';
import { AgentModelError, type AgentModel, type ProviderFailure } from './model';

export const VERTEX_AGENT_TIMEOUT_MS = 60000;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
type AccessToken = (() => Promise<string>) & { invalidate?: () => void };

// The Worker builds a model per request (its log hook names the restaurant); the service account's OAuth token is kept
// per isolate instead, so a question does not wait for Google's token endpoint each time. A changed key starts afresh.
let isolateToken: { account: string; source: AccessToken } | null = null;
function isolateTokenSource(serviceAccount: ServiceAccount): AccessToken {
  const account = `${serviceAccount.clientEmail}\n${serviceAccount.privateKeyPem}`;
  if (isolateToken?.account !== account) isolateToken = { account, source: serviceAccountTokenSource(serviceAccount) };
  return isolateToken.source;
}

// effort: 'low' for Usta's questions; the import of a menu from a photo or PDF reads with 'medium'.
// onProviderError: called once per failed request (any provider error but a rate limit) with the provider's detail,
// before the error is thrown (as anthropic.ts).
export function createVertexAgentModel(config: VertexAgentConfig, options: { fetch?: Fetch; accessToken?: AccessToken; timeoutMs?: number;
  effort?: AgentEffort; onProviderError?: (failure: ProviderFailure) => void } = {}): AgentModel {
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
  // A mocked fetch (tests) gets its own token source through that fetch; the Worker shares the isolate's.
  const accessToken = options.accessToken
    ?? (options.fetch ? serviceAccountTokenSource(config.serviceAccount, { fetch: doFetch }) : isolateTokenSource(config.serviceAccount));
  const base = `https://${config.host}/v1/projects/${encodeURIComponent(config.project)}/locations/${encodeURIComponent(config.location)}`
    + `/publishers/anthropic/models/${encodeURIComponent(config.model)}`;
  const timeoutMs = options.timeoutMs ?? VERTEX_AGENT_TIMEOUT_MS;
  const name = `vertex:${config.model}`;
  const report = (failure: ProviderFailure) => {
    if (failure.code === 'model_rate_limited' || !options.onProviderError) return;
    try { options.onProviderError(failure); } catch { /* a failed log line never changes the answer */ }
  };
  const fail = (error: AgentModelError, detail: Omit<ProviderFailure, 'code'> = {}): never => {
    report({ code: error.code, ...detail });
    throw error;
  };

  return {
    model: name,
    async complete({ system, messages, tools, maxTokens, allowTruncated, onText }) {
      assertModelInput(messages);
      let token: string;
      try {
        token = await accessToken();
      } catch (error) {
        return fail(tokenError(error), { type: 'google_token' });
      }
      let res: Response;
      // Streamed (onText): :streamRawPredict with stream true answers as server-sent events in the Messages API's shape.
      const body = { anthropic_version: ANTHROPIC_VERTEX_VERSION, ...messagesBody({ system, messages, tools, maxTokens }, options.effort ?? 'low'),
        ...(onText ? { stream: true } : {}) };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), timeoutMs);
      try {
        res = await doFetch(`${base}:${onText ? 'streamRawPredict' : 'rawPredict'}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (error) {
        clearTimeout(timer);
        return fail(new AgentModelError('model_unavailable'), { type: error instanceof Error ? error.name : 'network' });
      }
      if (!res.ok) {
        clearTimeout(timer);
        const detail = await errorDetail(res);
        if (res.status === 429) {
          const wait = Number(res.headers.get('retry-after'));
          throw new AgentModelError('model_rate_limited', { status: 429, retryAfterSeconds: Number.isFinite(wait) && wait > 0 ? Math.min(Math.ceil(wait), 3600) : 60 });
        }
        if (res.status === 401 || res.status === 403) {
          accessToken.invalidate?.();
          return fail(new AgentModelError('model_auth', { status: res.status }), detail);
        }
        if (res.status === 408 || res.status >= 500) return fail(new AgentModelError('model_unavailable', { status: res.status }), detail);
        // 400 (the request), 404 (the model is not offered in `eu` or not enabled in the project).
        return fail(new AgentModelError('model_rejected', { status: res.status }), detail);
      }
      let answer: { content?: unknown; stop_reason?: unknown; usage?: Parameters<typeof billedTokens>[0] } | null;
      const sofar: StreamUsage = {};
      try {
        answer = onText ? await streamedAnswer(res, controller, onText, sofar) : await res.json().catch(() => null);
      } catch (error) {
        // An error event within the stream (e.g. overloaded) or the stream cut off: temporary, like a 5xx. What the
        // stream already reported (the input from message_start, the output so far) may be billed: it is counted.
        return fail(new AgentModelError('model_unavailable', { status: res.status, model: name, ...billedTokens(sofar.usage?.()) }),
          { type: error instanceof Error ? error.name.slice(0, 80) : 'stream' });
      } finally {
        clearTimeout(timer);
      }
      // Billed as the configured model: its row of ai_price_table, whatever name the answer carries.
      const billed = { model: name, ...billedTokens(answer?.usage) };
      if (!answer) throw new AgentModelError('model_invalid_response', { status: res.status, ...billed });
      return completionOf(answer, billed, allowTruncated);
    },
  };
}

// The server-sent events of :streamRawPredict, read with the SDK's own parser and accumulator (the same events as the
// Anthropic API's stream): every text delta goes to onText, the result is the whole message as rawPredict returns it.
// sofar.usage gives the usage the stream has reported up to now (for a stream that fails before its end).
type StreamUsage = { usage?: () => Parameters<typeof billedTokens>[0] };
async function streamedAnswer(res: Response, controller: AbortController, onText: (delta: string) => void, sofar: StreamUsage) {
  const stream = MessageStream.fromReadableStream(Stream.fromSSEResponse(res, controller).toReadableStream());
  sofar.usage = () => stream.currentMessage?.usage;
  stream.on('text', delta => { try { onText(delta); } catch { /* a failed listener never changes the answer */ } });
  return await stream.finalMessage() as { content?: unknown; stop_reason?: unknown; usage?: Parameters<typeof billedTokens>[0] };
}

// The token source speaks in the Wissenskern's embedding codes; a key Google refuses is a setting to fix (model_auth).
function tokenError(error: unknown): AgentModelError {
  if (error instanceof EmbeddingError) {
    if (error.code === 'embedding_rate_limited') return new AgentModelError('model_rate_limited', { status: 429, retryAfterSeconds: error.retryAfterSeconds ?? 60 });
    if (error.code === 'embedding_unavailable') return new AgentModelError('model_unavailable', { status: error.status });
    return new AgentModelError('model_auth', { status: error.status });
  }
  return new AgentModelError('model_unavailable');
}

// The provider's detail of a failed request (ProviderFailure): the status, the error type and the request id, never the
// message (it can quote the request). Claude on Vertex answers in the Messages API's shape {type: 'error', error: {type}};
// Google's own errors (permission, quota, a model not offered) as {error: {code, status: 'PERMISSION_DENIED'}}.
async function errorDetail(res: Response): Promise<Omit<ProviderFailure, 'code'>> {
  const body = await res.json().catch(() => null) as { error?: { type?: unknown; status?: unknown } } | null;
  const type = typeof body?.error?.type === 'string' ? body.error.type : typeof body?.error?.status === 'string' ? body.error.status : undefined;
  const requestId = res.headers.get('request-id') ?? res.headers.get('x-request-id') ?? undefined;
  return { status: res.status, ...(type ? { type: type.slice(0, 80) } : {}), ...(requestId ? { requestId: requestId.slice(0, 120) } : {}) };
}
