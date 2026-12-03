// The model of an agent for the platform's switch (config.ts): Claude on Vertex AI in the EU (vertex.ts) or Claude through
// the Anthropic API (anthropic.ts), with the same options. The caller never picks a provider itself; whichever answers,
// the request, the errors, the billed tokens (as '<provider>:<model>', priced in ai_price_table) and the log detail of a
// failure are the same.
import { createAnthropicAgentModel } from './anthropic';
import type { AgentAiConfig } from './config';
import type { AgentEffort } from './messages';
import type { AgentModel, ProviderFailure } from './model';
import { createVertexAgentModel } from './vertex';

export interface AgentModelOptions {
  // Per request, from the agent: Sortiment and the import wait longer than a question about orders.
  timeoutMs?: number;
  // 'low' for Usta's questions (default); the import of a menu from a photo or PDF reads with 'medium'.
  effort?: AgentEffort;
  // Called once per failed request (any provider error but a rate limit) with the provider's detail, for the log.
  onProviderError?: (failure: ProviderFailure) => void;
  // Tests only: a mocked fetch (the Vertex model also gets its access token through it).
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
}

export function createAgentModel(config: AgentAiConfig, options: AgentModelOptions = {}): AgentModel {
  if (config.provider === 'vertex') return createVertexAgentModel(config, options);
  const { fetch: mockedFetch, ...rest } = options;
  return createAnthropicAgentModel(config, { ...rest, ...(mockedFetch ? { fetch: mockedFetch as typeof fetch } : {}) });
}
