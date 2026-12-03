// The model behind an agent of Usta (docs/KUECHEN_AGENT.md), provider-neutral: the agent code builds the request
// (system prompt, turns, the tools it offers) and reads back text, proposed tool calls and token counts. Which provider
// answers is the platform's choice (config.ts, provider.ts): Claude on Vertex AI in the EU (vertex.ts) or Claude through
// the Anthropic API (anthropic.ts), both with the same request (messages.ts). A provider never executes a
// tool: the agent code runs a read tool itself (under the person's JWT, its own allow-list) and passes the result back
// in the next call; a proposal is checked against the allow-list and confirmed by a person.
// Errors carry a code, the HTTP status and billed token counts only, never the prompt or the answer.

export interface AgentTurn {
  role: 'user' | 'assistant';
  content: string;
  // assistant: the model's own answer of an earlier call of this question, echoed back unchanged (thinking and tool
  // calls included, as the provider requires within a tool loop). Opaque to the agent code.
  replay?: unknown;
  // user: the results of the read tools the model called in the turn before (instead of content).
  toolResults?: AgentToolResult[];
  // user: files the model reads before content (S3, menuImport.ts: a menu as photo or PDF pages), in order.
  attachments?: AgentAttachment[];
}

// A file for the model, base64-encoded: a photo (or one page image of a scanned PDF) or a whole PDF. The caller checks
// type and size (the Worker by the bytes, @koefteman/documents/files); a provider passes it on unchanged.
export type AgentAttachment =
  | { kind: 'image'; mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string; label?: string }
  | { kind: 'pdf'; data: string };

export interface AgentToolResult {
  // The id of the tool call (AgentToolCall.id) this answers.
  id: string;
  content: string;
  isError?: boolean;
}

export interface AgentTool {
  name: string;
  description: string;
  // JSON Schema of the input (an object with additionalProperties false).
  inputSchema: Record<string, unknown>;
  // false: offered without strict schema (the agent code checks the input anyway). The provider compiles strict schemas
  // into one grammar per request and refuses the whole request at its limit of 24 optional parameters (400, model_rejected).
  strict?: false;
}

export interface AgentToolCall {
  // The provider's id of the call, to answer it with an AgentToolResult.
  id?: string;
  name: string;
  input: unknown;
}

export interface AgentCompletion {
  text: string;
  toolCalls: AgentToolCall[];
  // The answer as the provider sent it, to echo back as AgentTurn.replay when the agent code answers a tool call.
  replay?: unknown;
  // e.g. 'anthropic:claude-opus-5-5' (the model that answered), for the AI budget.
  model: string;
  // The billed tokens of the call: uncached input, output, cache writes and cache reads, each priced with its own
  // price of the model's row in ai_price_table (record_ai_usage_v1), so the budget sees what the call costs.
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  // The answer hit max_tokens and the caller allowed that (allowTruncated): text and the tool calls before the cut are
  // kept, the tool call the cut went through is left out (its input is incomplete).
  truncated?: boolean;
  // With truncated: the name of the tool call the cut went through, if any.
  cut?: string;
}

// The billed tokens of one call as an agent records them (counts and model only).
export interface AgentUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
}

export interface AgentModel {
  // e.g. 'anthropic:claude-opus-5-5'.
  readonly model: string;
  // allowTruncated: an answer that hits max_tokens comes back with truncated (else it is the error model_truncated).
  // onText: the request streams, and every piece of answer text is handed over as it arrives (the agent code checks it
  // before anyone sees it, answerStream.ts); the completion is the same as without it. A throwing onText is ignored.
  complete(input: AgentCompleteInput): Promise<AgentCompletion>;
}

export interface AgentCompleteInput {
  system: string;
  messages: AgentTurn[];
  tools: AgentTool[];
  maxTokens: number;
  allowTruncated?: boolean;
  onText?: (delta: string) => void;
}

export type AgentModelErrorCode =
  | 'model_rate_limited' // the provider asks to slow down
  | 'model_unavailable' // temporary: network, timeout, 5xx
  | 'model_auth' // key rejected or missing permission (a platform setting to fix)
  | 'model_rejected' // the request was refused (4xx)
  | 'model_refused' // the model declined to answer (stop_reason refusal)
  | 'model_truncated' // the answer hit max_tokens
  | 'model_invalid_response' // the answer did not have the expected shape
  | 'model_input_not_pseudonymised'; // the request still held a value in clear text (privacyGate.ts); never sent

export class AgentModelError extends Error {
  readonly code: AgentModelErrorCode;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  // Tokens of an answer the provider already billed before it was rejected here; counts only, never text.
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheWriteTokens: number;
  readonly cacheReadTokens: number;
  readonly model?: string;
  constructor(code: AgentModelErrorCode, options: { status?: number; retryAfterSeconds?: number; inputTokens?: number; outputTokens?: number;
    cacheWriteTokens?: number; cacheReadTokens?: number; model?: string } = {}) {
    super(code);
    this.name = 'AgentModelError';
    this.code = code;
    this.status = options.status;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.inputTokens = options.inputTokens ?? 0;
    this.outputTokens = options.outputTokens ?? 0;
    this.cacheWriteTokens = options.cacheWriteTokens ?? 0;
    this.cacheReadTokens = options.cacheReadTokens ?? 0;
    this.model = options.model;
  }
}

// What the provider said when a request failed for a platform reason (model_rejected, model_auth, model_unavailable; not
// a rate limit), for the Worker's log line: our code, the HTTP status, the error type and the request id for the
// provider's support. Never the message (it can quote the request), never the request body, never a key or token.
export interface ProviderFailure { code: AgentModelErrorCode; status?: number; type?: string; requestId?: string }

// What the person reads after such a failure (the admin Worker's answer for these codes; the Usta-Testküche checks the
// same text): one plain line, the details go to the log. Budget and rate limit keep their own text.
export const USTA_TECHNICAL_ERROR = 'Usta hat gerade einen technischen Fehler, wir sind informiert.';
export const TECHNICAL_FAILURE_CODES = ['model_rejected', 'model_auth', 'model_unavailable'] as const satisfies readonly AgentModelErrorCode[];
export type TechnicalFailureCode = (typeof TECHNICAL_FAILURE_CODES)[number];
