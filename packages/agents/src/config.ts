// The platform switch of the agents' model (docs/KUECHEN_AGENT.md "Schalter"): a Worker setting, off unless set.
//   AGENT_AI_PROVIDER  "vertex": Claude on Google Vertex AI in the EU multi-region `eu` (vertex.ts), with the Google
//                      project, location and service account of the Wissenskern (KNOWLEDGE_VERTEX_PROJECT,
//                      KNOWLEDGE_VERTEX_LOCATION "eu", the secret KNOWLEDGE_VERTEX_CREDENTIALS; docs/WISSENSKERN.md), the
//                      owner's target of 18.11.2026; "anthropic": Claude through the Anthropic API (anthropic.ts), only
//                      with the Worker secret ANTHROPIC_API_KEY (set by the owner with wrangler, never in a file), the
//                      fallback to switch back to; anything else or unset: off.
//   AGENT_AI_MODEL     first-party model id; set as a var in apps/admin/wrangler.jsonc (default: Claude Haiku 5.5, the
//                      owner's cheaper model of 02.11.2026). Vertex names Claude 5.5 models the same (no @date suffix),
//                      so the one value serves both providers; priced per provider in ai_price_table
//                      ('anthropic:…' by migration 202611031301, 'vertex:…' by migration 202611182001).
//   AGENT_IMPORT_MODEL the model that reads a menu from a photo or PDF in Usta's Sortiment chat (docs/USTA_SORTIMENT.md
//                      S3; a var in apps/admin/wrangler.jsonc, default Claude Sonnet 5.5, the owner's word of 02.11.2026:
//                      Sonnet only for the import, the chat stays AGENT_AI_MODEL). Same switch and credentials as the chat.
// The switch only says which model would answer. Whether a restaurant and a role may use the agent at all is decided
// in the database (kitchen_agent_access_v1), never here. Never throws; a refusal never carries a key.
import { VERTEX_CHAT_LOCATIONS } from '@koefteman/knowledge/claude-vertex';
import { parseServiceAccount, VERTEX_PROJECT_ID, type ServiceAccount } from '@koefteman/knowledge/vertex';

export const AGENT_AI_PROVIDERS = ['off', 'anthropic', 'vertex'] as const;
export type AgentAiProvider = typeof AGENT_AI_PROVIDERS[number];
export const AGENT_DEFAULT_MODEL = 'claude-haiku-5-5';
export const AGENT_IMPORT_DEFAULT_MODEL = 'claude-sonnet-5-5';
// A model id as Anthropic publishes it (and Vertex names the 5.5 models); provider-prefixed ids (anthropic.…) and
// dated Vertex ids (…@date) are refused, so the billed model always matches a row of ai_price_table.
const MODEL = /^claude-[a-z0-9-]{1,60}$/;

export interface AgentAiEnv {
  AGENT_AI_PROVIDER?: string;
  AGENT_AI_MODEL?: string;
  AGENT_IMPORT_MODEL?: string;
  ANTHROPIC_API_KEY?: string;
  // Shared with the Wissenskern (docs/WISSENSKERN.md): one Google project, the location "eu" and one service account.
  KNOWLEDGE_VERTEX_PROJECT?: string;
  KNOWLEDGE_VERTEX_LOCATION?: string;
  KNOWLEDGE_VERTEX_CREDENTIALS?: string;
}

export interface AnthropicAgentConfig {
  provider: 'anthropic';
  apiKey: string;
  model: string;
}

export interface VertexAgentConfig {
  provider: 'vertex';
  project: string;
  location: string;
  host: string;
  model: string;
  serviceAccount: ServiceAccount;
}

export type AgentAiConfig = AnthropicAgentConfig | VertexAgentConfig;

// missing_key: anthropic without ANTHROPIC_API_KEY. vertex_not_configured: vertex without project, location or service
// account; vertex_location_not_allowed: a location other than the EU multi-region; vertex_invalid_project /
// vertex_invalid_credentials: a project id or key Google would never accept.
export type AgentAiRefusal = 'off' | 'missing_key' | 'model_not_allowed' | 'unknown_provider' | 'vertex_not_configured'
  | 'vertex_location_not_allowed' | 'vertex_invalid_project' | 'vertex_invalid_credentials';

export function agentAiConfig(env: AgentAiEnv): { config: AgentAiConfig } | { refused: AgentAiRefusal } {
  const provider = (env.AGENT_AI_PROVIDER ?? '').trim().toLowerCase();
  if (provider === '' || provider === 'off') return { refused: 'off' };
  if (provider !== 'anthropic' && provider !== 'vertex') return { refused: 'unknown_provider' };
  const model = env.AGENT_AI_MODEL?.trim() || AGENT_DEFAULT_MODEL;
  if (provider === 'vertex') return vertexConfig(env, model);
  const apiKey = env.ANTHROPIC_API_KEY?.trim() ?? '';
  if (!apiKey) return { refused: 'missing_key' };
  if (!MODEL.test(model)) return { refused: 'model_not_allowed' };
  return { config: { provider: 'anthropic', apiKey, model } };
}

// Claude on Vertex AI: the checks of the Wissenskern's chat (vertexChatConfig), with the agent's own model.
function vertexConfig(env: AgentAiEnv, model: string): { config: VertexAgentConfig } | { refused: AgentAiRefusal } {
  const project = env.KNOWLEDGE_VERTEX_PROJECT?.trim();
  const location = env.KNOWLEDGE_VERTEX_LOCATION?.trim();
  if (!project || !location || !env.KNOWLEDGE_VERTEX_CREDENTIALS?.trim()) return { refused: 'vertex_not_configured' };
  if (!Object.hasOwn(VERTEX_CHAT_LOCATIONS, location)) return { refused: 'vertex_location_not_allowed' };
  if (!MODEL.test(model)) return { refused: 'model_not_allowed' };
  if (!VERTEX_PROJECT_ID.test(project)) return { refused: 'vertex_invalid_project' };
  const serviceAccount = parseServiceAccount(env.KNOWLEDGE_VERTEX_CREDENTIALS);
  if (!serviceAccount) return { refused: 'vertex_invalid_credentials' };
  return { config: { provider: 'vertex', project, location, host: VERTEX_CHAT_LOCATIONS[location], model, serviceAccount } };
}

// The import of a menu from a photo or PDF: the same switch and credentials as agentAiConfig, the model AGENT_IMPORT_MODEL.
export function agentImportConfig(env: AgentAiEnv): { config: AgentAiConfig } | { refused: AgentAiRefusal } {
  return agentAiConfig({ ...env, AGENT_AI_MODEL: env.AGENT_IMPORT_MODEL?.trim() || AGENT_IMPORT_DEFAULT_MODEL });
}
