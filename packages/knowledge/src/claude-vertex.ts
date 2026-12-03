// Claude through Google Vertex AI in the EU, the chat model of the Wissenskern (docs/WISSENSKERN.md). REST from a
// Cloudflare Worker with the service-account token source of vertex.ts; the Anthropic Vertex SDK needs Google's Node
// auth library, which does not run in a Worker. Off unless the platform switches it on.
// From Google's "Request predictions with Claude models" (read 01.11.2026):
// * POST https://{host}/v1/projects/{project}/locations/{location}/publishers/anthropic/models/{model}:rawPredict
//   with the Anthropic Messages body and "anthropic_version": "vertex-2023-10-16"; the model goes in the URL, not the
//   body; answer {content: [{type: 'text', text}], stop_reason, usage: {input_tokens, output_tokens}}.
// * Location: only the EU multi-region `eu` (host aiplatform.eu.rep.googleapis.com), the same boundary the embeddings
//   use (vertex.ts). Whether the chosen Claude model is offered in `eu` is checked in the Google project before
//   switching on (docs/WISSENSKERN.md "Vor dem Einschalten"); a model that is not offered answers 404 and stays off.
// Project, location, model and key come from the Worker's settings and secrets, never from code. Nothing is logged here;
// errors carry a code and the HTTP status only, never the prompt or the answer.

import { EmbeddingError } from './embeddings';
import { parseServiceAccount, serviceAccountTokenSource, VERTEX_PROJECT_ID, type ServiceAccount } from './vertex';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatCompletion {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface ChatModel {
  // e.g. 'vertex:claude-sonnet-5-5'.
  readonly model: string;
  complete(input: { system: string; messages: ChatMessage[]; maxTokens: number }): Promise<ChatCompletion>;
}

export type ChatModelErrorCode =
  | 'chat_rate_limited' // the provider asks to slow down
  | 'chat_unavailable' // temporary: network, timeout, 5xx
  | 'chat_auth' // credentials rejected or missing permission (a platform setting to fix)
  | 'chat_rejected' // the request was refused (4xx), e.g. the model is not offered in the location
  | 'chat_refused' // the model declined to answer (stop_reason refusal)
  | 'chat_truncated' // the answer hit max_tokens
  | 'chat_invalid_response'; // the answer did not have the expected shape

export class ChatModelError extends Error {
  readonly code: ChatModelErrorCode;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  // Tokens of an answer the provider already billed (HTTP 200) before it was rejected here; counts only, never text.
  readonly inputTokens: number;
  readonly outputTokens: number;
  constructor(code: ChatModelErrorCode, options: { status?: number; retryAfterSeconds?: number; inputTokens?: number; outputTokens?: number } = {}) {
    super(code);
    this.name = 'ChatModelError';
    this.code = code;
    this.status = options.status;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.inputTokens = options.inputTokens ?? 0;
    this.outputTokens = options.outputTokens ?? 0;
  }
}

export interface VertexChatEnv {
  // Platform switch of the chat: only exactly "true" creates a chat model.
  KNOWLEDGE_CHAT_ENABLED?: string;
  // Claude model id as Vertex names it (e.g. claude-sonnet-5-5); never defaulted in code.
  KNOWLEDGE_CHAT_MODEL?: string;
  // Shared with the embeddings (vertex.ts): project, location ("eu") and the service account key (secret).
  KNOWLEDGE_VERTEX_PROJECT?: string;
  KNOWLEDGE_VERTEX_LOCATION?: string;
  KNOWLEDGE_VERTEX_CREDENTIALS?: string;
}

export interface VertexChatConfig {
  project: string;
  location: string;
  host: string;
  model: string;
  serviceAccount: ServiceAccount;
}

export type VertexChatRefusal = 'disabled' | 'not_configured' | 'location_not_allowed' | 'model_not_allowed' | 'invalid_project' | 'invalid_credentials';

// Locations with a contractual EU processing boundary, and their hosts (as VERTEX_EMBEDDING_LOCATIONS).
export const VERTEX_CHAT_LOCATIONS: Readonly<Record<string, string>> = { eu: 'aiplatform.eu.rep.googleapis.com' };
export const ANTHROPIC_VERTEX_VERSION = 'vertex-2023-10-16';
const CLAUDE_MODEL = /^claude-[a-z0-9][a-z0-9.-]{0,60}(@\d{8})?$/;

// The configuration, or why the chat stays off. Never throws; the key itself is never part of a refusal.
export function vertexChatConfig(env: VertexChatEnv): { config: VertexChatConfig } | { refused: VertexChatRefusal } {
  if (env.KNOWLEDGE_CHAT_ENABLED !== 'true') return { refused: 'disabled' };
  const project = env.KNOWLEDGE_VERTEX_PROJECT?.trim();
  const location = env.KNOWLEDGE_VERTEX_LOCATION?.trim();
  const model = env.KNOWLEDGE_CHAT_MODEL?.trim();
  if (!project || !location || !model || !env.KNOWLEDGE_VERTEX_CREDENTIALS) return { refused: 'not_configured' };
  if (!Object.hasOwn(VERTEX_CHAT_LOCATIONS, location)) return { refused: 'location_not_allowed' };
  if (!CLAUDE_MODEL.test(model)) return { refused: 'model_not_allowed' };
  if (!VERTEX_PROJECT_ID.test(project)) return { refused: 'invalid_project' };
  const serviceAccount = parseServiceAccount(env.KNOWLEDGE_VERTEX_CREDENTIALS);
  if (!serviceAccount) return { refused: 'invalid_credentials' };
  return { config: { project, location, host: VERTEX_CHAT_LOCATIONS[location], model, serviceAccount } };
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

function retryAfter(res: Response): number | undefined {
  const value = Number(res.headers.get('retry-after'));
  return Number.isFinite(value) && value > 0 ? Math.min(Math.ceil(value), 3600) : undefined;
}

// The token source speaks in embedding codes; the chat reports its own.
function fromTokenError(error: unknown): never {
  if (error instanceof EmbeddingError) {
    const code: ChatModelErrorCode = error.code === 'embedding_rate_limited' ? 'chat_rate_limited'
      : error.code === 'embedding_unavailable' ? 'chat_unavailable' : 'chat_auth';
    throw new ChatModelError(code, { status: error.status, retryAfterSeconds: error.retryAfterSeconds });
  }
  throw error;
}

export function createVertexChatModel(config: VertexChatConfig, options: {
  fetch?: Fetch;
  accessToken?: (() => Promise<string>) & { invalidate?: () => void };
  timeoutMs?: number;
} = {}): ChatModel {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const accessToken = options.accessToken ?? serviceAccountTokenSource(config.serviceAccount, { fetch: doFetch });
  const url = `https://${config.host}/v1/projects/${encodeURIComponent(config.project)}/locations/${encodeURIComponent(config.location)}`
    + `/publishers/anthropic/models/${encodeURIComponent(config.model)}:rawPredict`;
  const timeoutMs = options.timeoutMs ?? 60000;

  return {
    model: `vertex:${config.model}`,
    async complete({ system, messages, maxTokens }) {
      const token = await accessToken().catch(fromTokenError);
      let res: Response;
      try {
        res = await doFetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ anthropic_version: ANTHROPIC_VERTEX_VERSION, max_tokens: maxTokens, system, messages }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new ChatModelError('chat_unavailable');
      }
      if (res.status === 429) throw new ChatModelError('chat_rate_limited', { status: 429, retryAfterSeconds: retryAfter(res) });
      if (res.status === 401 || res.status === 403) {
        accessToken.invalidate?.();
        throw new ChatModelError('chat_auth', { status: res.status });
      }
      if (res.status >= 500 || res.status === 408) throw new ChatModelError('chat_unavailable', { status: res.status });
      if (!res.ok) throw new ChatModelError('chat_rejected', { status: res.status });
      const body = await res.json().catch(() => null) as {
        content?: Array<{ type?: unknown; text?: unknown }>; stop_reason?: unknown; usage?: { input_tokens?: unknown; output_tokens?: unknown };
      } | null;
      const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? v as number : 0);
      const billed = { status: res.status, inputTokens: count(body?.usage?.input_tokens), outputTokens: count(body?.usage?.output_tokens) };
      if (!body || !Array.isArray(body.content)) throw new ChatModelError('chat_invalid_response', billed);
      if (body.stop_reason === 'refusal') throw new ChatModelError('chat_refused', billed);
      if (body.stop_reason === 'max_tokens') throw new ChatModelError('chat_truncated', billed);
      const text = body.content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text as string).join('').trim();
      if (!text) throw new ChatModelError('chat_invalid_response', billed);
      return { text, inputTokens: billed.inputTokens, outputTokens: billed.outputTokens };
    },
  };
}
