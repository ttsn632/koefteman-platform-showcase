// Google Vertex AI ("Gemini Enterprise Agent Platform, formerly Vertex AI") text embeddings for the Wissenskern
// (docs/WISSENSKERN.md). REST from a Cloudflare Worker, no SDK. Off unless the platform switches it on.
// Verified in Google's documentation (read 31.10.2026, sources in docs/WISSENSKERN.md):
// * endpoint POST https://{host}/v1/projects/{project}/locations/{location}/publishers/google/models/{model}:predict
//   with body {instances: [{content, task_type}], parameters: {autoTruncate, outputDimensionality}} and answer
//   {predictions: [{embeddings: {values: [...], statistics: {token_count, truncated}}}]};
// * the EU multi-region endpoint `eu` (host aiplatform.eu.rep.googleapis.com) keeps ML processing of customer data
//   inside the EU member states; regional endpoints (europe-west1/3/4) "don't guarantee data residency or in-region
//   ML processing", so only `eu` is accepted;
// * gemini-embedding-001: up to 3072 dimensions, 2048 tokens per text, one input text per request; documents are
//   embedded with task_type RETRIEVAL_DOCUMENT, questions with RETRIEVAL_QUERY. autoTruncate false: a text that is
//   too long is refused instead of silently cut;
// * request-response logging is off by default and Google does not train on customer data.
// Project, location, model and the service account key come from the Worker's settings and secrets, never from code.
// Nothing is logged here; errors carry a code and the HTTP status only.

import { EmbeddingError, billedTokens, checkEmbeddingResult, type EmbeddingProvider, type EmbeddingPurpose, type EmbeddingResult } from './embeddings';

export interface VertexEmbeddingEnv {
  // Platform switch: embeddings are only created when this is exactly "true".
  KNOWLEDGE_EMBEDDINGS_ENABLED?: string;
  KNOWLEDGE_VERTEX_PROJECT?: string;
  // Must be "eu" (see above).
  KNOWLEDGE_VERTEX_LOCATION?: string;
  // Must be a model listed in VERTEX_EMBEDDING_MODELS.
  KNOWLEDGE_VERTEX_MODEL?: string;
  // Secret: the JSON key of a Google service account with permission to call the model.
  KNOWLEDGE_VERTEX_CREDENTIALS?: string;
}

export interface ServiceAccount {
  clientEmail: string;
  privateKeyPem: string;
}

export interface VertexEmbeddingConfig {
  project: string;
  location: string;
  host: string;
  model: string;
  dimensions: number;
  serviceAccount: ServiceAccount;
}

export type VertexConfigRefusal = 'disabled' | 'not_configured' | 'location_not_allowed' | 'model_not_allowed' | 'invalid_project' | 'invalid_credentials';

// Locations with a contractual EU processing boundary, and their hosts.
export const VERTEX_EMBEDDING_LOCATIONS: Readonly<Record<string, string>> = { eu: 'aiplatform.eu.rep.googleapis.com' };
// A Google Cloud project id as Google allows it (6 to 30 characters); also checked by the chat and Usta on Vertex.
export const VERTEX_PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
// Models the store accepts, with the dimension knowledge_chunks.embedding holds.
export const VERTEX_EMBEDDING_MODELS: Readonly<Record<string, { dimensions: number }>> = { 'gemini-embedding-001': { dimensions: 3072 } };

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CLOUD_PLATFORM_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

function retryAfter(res: Response): number | undefined {
  const value = Number(res.headers.get('retry-after'));
  return Number.isFinite(value) && value > 0 ? Math.min(Math.ceil(value), 3600) : undefined;
}

// A Google service account key (JSON) reduced to what the token source needs, or null; also used by the chat model.
export function parseServiceAccount(raw: string): ServiceAccount | null {
  try {
    const key = JSON.parse(raw) as Record<string, unknown>;
    const clientEmail = key.client_email;
    const privateKeyPem = key.private_key;
    if (key.type !== 'service_account' || typeof clientEmail !== 'string' || !/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(clientEmail)) return null;
    if (typeof privateKeyPem !== 'string' || !privateKeyPem.includes('-----BEGIN PRIVATE KEY-----')) return null;
    return { clientEmail, privateKeyPem };
  } catch {
    return null;
  }
}

// The configuration, or why embeddings stay off. Never throws; the key itself is never part of a refusal.
export function vertexEmbeddingConfig(env: VertexEmbeddingEnv): { config: VertexEmbeddingConfig } | { refused: VertexConfigRefusal } {
  if (env.KNOWLEDGE_EMBEDDINGS_ENABLED !== 'true') return { refused: 'disabled' };
  const project = env.KNOWLEDGE_VERTEX_PROJECT?.trim();
  const location = env.KNOWLEDGE_VERTEX_LOCATION?.trim();
  const model = env.KNOWLEDGE_VERTEX_MODEL?.trim();
  if (!project || !location || !model || !env.KNOWLEDGE_VERTEX_CREDENTIALS) return { refused: 'not_configured' };
  if (!Object.hasOwn(VERTEX_EMBEDDING_LOCATIONS, location)) return { refused: 'location_not_allowed' };
  if (!Object.hasOwn(VERTEX_EMBEDDING_MODELS, model)) return { refused: 'model_not_allowed' };
  if (!VERTEX_PROJECT_ID.test(project)) return { refused: 'invalid_project' };
  const serviceAccount = parseServiceAccount(env.KNOWLEDGE_VERTEX_CREDENTIALS);
  if (!serviceAccount) return { refused: 'invalid_credentials' };
  return { config: { project, location, host: VERTEX_EMBEDDING_LOCATIONS[location], model, dimensions: VERTEX_EMBEDDING_MODELS[model].dimensions, serviceAccount } };
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToDer(pem: string) {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  const binary = atob(body);
  const der = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) der[i] = binary.charCodeAt(i);
  return der;
}

// OAuth 2.0 access tokens for a service account (JWT bearer grant, RS256), cached until shortly before they expire.
// The assertion only ever goes to Google's token endpoint, whatever the key file names.
export function serviceAccountTokenSource(account: ServiceAccount, options: { fetch?: Fetch; now?: () => number } = {}) {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? Date.now;
  let cached: { token: string; until: number } | null = null;
  let key: Promise<CryptoKey> | null = null;
  const signedAssertion = async (): Promise<string> => {
    try {
      key ??= crypto.subtle.importKey('pkcs8', pemToDer(account.privateKeyPem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
      const signingKey = await key;
      const iat = Math.floor(now() / 1000);
      const encode = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));
      const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: account.clientEmail, scope: CLOUD_PLATFORM_SCOPE, aud: GOOGLE_TOKEN_URL, iat, exp: iat + 3600 })}`;
      const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, new TextEncoder().encode(unsigned)));
      return `${unsigned}.${base64url(signature)}`;
    } catch {
      key = null;
      throw new EmbeddingError('embedding_auth');
    }
  };
  const source = async (): Promise<string> => {
    if (cached && now() < cached.until) return cached.token;
    const assertion = await signedAssertion();
    let res: Response;
    try {
      res = await doFetch(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new EmbeddingError('embedding_unavailable');
    }
    if (res.status === 429) throw new EmbeddingError('embedding_rate_limited', { status: 429, retryAfterSeconds: retryAfter(res) });
    if (res.status >= 500) throw new EmbeddingError('embedding_unavailable', { status: res.status });
    if (!res.ok) throw new EmbeddingError('embedding_auth', { status: res.status });
    const body = await res.json().catch(() => null) as { access_token?: unknown; expires_in?: unknown } | null;
    if (typeof body?.access_token !== 'string' || !body.access_token) throw new EmbeddingError('embedding_auth', { status: res.status });
    const lifetime = typeof body.expires_in === 'number' && body.expires_in > 120 ? body.expires_in : 300;
    cached = { token: body.access_token, until: now() + (lifetime - 60) * 1000 };
    return cached.token;
  };
  return Object.assign(source, { invalidate: () => { cached = null; } });
}

// The embedder. Texts are sent one per request (the model takes a single input text) and one after the other.
export function createVertexEmbedder(config: VertexEmbeddingConfig, options: {
  fetch?: Fetch;
  accessToken?: (() => Promise<string>) & { invalidate?: () => void };
  timeoutMs?: number;
} = {}): EmbeddingProvider {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const accessToken = options.accessToken ?? serviceAccountTokenSource(config.serviceAccount, { fetch: doFetch });
  const url = `https://${config.host}/v1/projects/${encodeURIComponent(config.project)}/locations/${encodeURIComponent(config.location)}`
    + `/publishers/google/models/${encodeURIComponent(config.model)}:predict`;
  const timeoutMs = options.timeoutMs ?? 20000;

  async function embedOne(text: string, purpose: EmbeddingPurpose): Promise<{ vector: number[]; tokens: number }> {
    const token = await accessToken();
    let res: Response;
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          instances: [{ content: text, task_type: purpose === 'document' ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY' }],
          parameters: { autoTruncate: false, outputDimensionality: config.dimensions },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new EmbeddingError('embedding_unavailable');
    }
    if (res.status === 429) throw new EmbeddingError('embedding_rate_limited', { status: 429, retryAfterSeconds: retryAfter(res) });
    if (res.status === 401 || res.status === 403) {
      accessToken.invalidate?.();
      throw new EmbeddingError('embedding_auth', { status: res.status });
    }
    if (res.status >= 500 || res.status === 408) throw new EmbeddingError('embedding_unavailable', { status: res.status });
    if (!res.ok) throw new EmbeddingError('embedding_rejected', { status: res.status });
    const body = await res.json().catch(() => null) as { predictions?: Array<{ embeddings?: { values?: unknown; statistics?: { token_count?: unknown; truncated?: unknown } } }> } | null;
    const embeddings = body?.predictions?.length === 1 ? body.predictions[0].embeddings : undefined;
    if (!embeddings || !Array.isArray(embeddings.values) || embeddings.statistics?.truncated === true) {
      throw new EmbeddingError('embedding_invalid_response', { status: res.status });
    }
    const tokens = embeddings.statistics?.token_count;
    return { vector: embeddings.values as number[], tokens: Number.isInteger(tokens) ? tokens as number : Math.ceil(text.length / 4) };
  }

  return {
    model: `vertex:${config.model}`,
    dimensions: config.dimensions,
    async embed(texts: string[], purpose: EmbeddingPurpose): Promise<EmbeddingResult> {
      const result: EmbeddingResult = { vectors: [], tokenCounts: [] };
      try {
        for (const text of texts) {
          if (typeof text !== 'string' || !text.trim()) throw new EmbeddingError('embedding_rejected');
          const { vector, tokens } = await embedOne(text, purpose);
          result.vectors.push(vector);
          result.tokenCounts.push(tokens);
        }
        return checkEmbeddingResult(result, texts.length, config.dimensions);
      } catch (error) {
        if (error instanceof EmbeddingError) throw error.withBilledTokens(billedTokens(result));
        throw error;
      }
    },
  };
}
