// The Messages API request and answer of an agent call, shared by both providers of Claude: the Anthropic API
// (anthropic.ts, body with the model) and Claude on Vertex AI in the EU (vertex.ts, the same body without the model,
// which goes in the URL). One place, so both send exactly the same request and read the answer the same way.
// The request: tools with strict schemas and tool_choice auto (the model may answer without calling one), the effort
// asked for, and prompt caching: the fixed part (tool definitions and system prompt) carries a cache breakpoint, and the
// request as a whole another one (automatic caching), so a second call of the same question (after a read tool) reads
// the first call's prompt from the cache. Every call passes the gate of privacyGate.ts first (a value in clear text:
// model_input_not_pseudonymised, no request sent). Nothing here logs; errors carry codes and token counts only.
import type Anthropic from '@anthropic-ai/sdk';
import { AgentModelError, type AgentCompletion, type AgentTool, type AgentToolCall, type AgentTurn, type AgentUsage } from './model';
import { assertPseudonymised, NotPseudonymisedError } from './privacyGate';

// 'low' for Usta's questions; the import of a menu from a photo or PDF (menuImport.ts) reads with 'medium'.
export type AgentEffort = 'low' | 'medium';

export interface AgentRequest {
  system: string;
  messages: AgentTurn[];
  tools: AgentTool[];
  maxTokens: number;
}

// Every area, every call: nothing in clear text leaves the Worker (privacyGate.ts); refused before any request.
export function assertModelInput(messages: AgentTurn[]): void {
  try {
    assertPseudonymised(messages);
  } catch (error) {
    if (error instanceof NotPseudonymisedError) throw new AgentModelError('model_input_not_pseudonymised');
    throw error;
  }
}

// The Messages API body of a call without the model.
export function messagesBody(request: AgentRequest, effort: AgentEffort): Omit<Anthropic.MessageCreateParamsNonStreaming, 'model'> {
  return {
    max_tokens: request.maxTokens,
    // Tools render before the system prompt: one breakpoint here caches both.
    system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
    messages: request.messages.map(messageParam),
    tools: request.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Tool.InputSchema, strict: t.strict !== false })),
    tool_choice: { type: 'auto' },
    output_config: { effort },
    // The whole prompt up to its last block: what a follow-up call of the same question (after a tool) reuses.
    cache_control: { type: 'ephemeral' },
  };
}

// A turn of the agent code as the Messages API takes it: tool results answer the tool calls of the turn before; an
// earlier answer of the model goes back unchanged (its thinking blocks are required within a tool loop); files of a user
// turn (a menu as photo or PDF) go before its text, as image and document blocks.
function messageParam(m: AgentTurn): Anthropic.MessageParam {
  if (m.role === 'user' && m.toolResults) {
    return { role: 'user', content: m.toolResults.map(r => ({ type: 'tool_result' as const, tool_use_id: r.id, content: r.content, ...(r.isError ? { is_error: true } : {}) })) };
  }
  if (m.role === 'assistant' && Array.isArray(m.replay)) return { role: 'assistant', content: m.replay as Anthropic.ContentBlockParam[] };
  if (m.role === 'user' && m.attachments?.length) {
    const files = m.attachments.flatMap((a): Anthropic.ContentBlockParam[] => a.kind === 'pdf'
      ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data } }]
      : [...(a.label ? [{ type: 'text' as const, text: a.label }] : []), { type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } }]);
    return { role: 'user', content: [...files, { type: 'text', text: m.content }] };
  }
  return { role: m.role, content: m.content };
}

// The billed tokens of an answer, each kind on its own (the database prices them: ai_price_table). A count that is not
// a whole number of at least 0 counts as 0.
export function billedTokens(usage: { input_tokens?: unknown; output_tokens?: unknown; cache_creation_input_tokens?: unknown;
  cache_read_input_tokens?: unknown } | null | undefined) {
  const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? v as number : 0);
  return { inputTokens: count(usage?.input_tokens), outputTokens: count(usage?.output_tokens),
    cacheWriteTokens: count(usage?.cache_creation_input_tokens), cacheReadTokens: count(usage?.cache_read_input_tokens) };
}

type Block = { type?: unknown; text?: unknown; id?: unknown; name?: unknown; input?: unknown } | null | undefined;

// The completion of an answer (its content, stop reason and billed tokens as `billed`): a refusal is model_refused, an
// answer cut at max_tokens model_truncated unless the caller allows it; both carry the billed tokens.
export function completionOf(answer: { content?: unknown; stop_reason?: unknown }, billed: AgentUsage, allowTruncated?: boolean): AgentCompletion {
  if (answer.stop_reason === 'refusal') throw new AgentModelError('model_refused', billed);
  const truncated = answer.stop_reason === 'max_tokens';
  if (truncated && !allowTruncated) throw new AgentModelError('model_truncated', billed);
  if (!Array.isArray(answer.content)) throw new AgentModelError('model_invalid_response', billed);
  const blocks = answer.content as Block[];
  // Cut off (allowTruncated): the last block is where the cut went through; a tool call there is incomplete and left
  // out, and the answer is not replayed (a later call starts from the question again, sortiment.ts).
  const lastBlock = blocks.at(-1);
  const cut = truncated && lastBlock?.type === 'tool_use' ? String(lastBlock.name) : undefined;
  const content = cut !== undefined ? blocks.slice(0, -1) : blocks;
  const text = content.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b!.text as string).join('').trim();
  const toolCalls: AgentToolCall[] = content.filter(b => b?.type === 'tool_use')
    .map(b => ({ id: b!.id as string, name: b!.name as string, input: b!.input }));
  return truncated ? { text, toolCalls, truncated: true, ...(cut !== undefined ? { cut } : {}), ...billed } : { text, toolCalls, replay: answer.content, ...billed };
}
