// What the shop starts with: the Supabase URL and anon key, and the Google/Apple providers the operator switched on.
// The URL and key may be baked into the build (VITE_SUPABASE_URL/VITE_SUPABASE_ANON_KEY, e.g. a Workers Builds build
// variable) or come from the Worker's /api/config. The switch is the Worker's AUTH_OAUTH_PROVIDERS in both cases
// (docs/SOCIAL_LOGIN.md, section 6); VITE_AUTH_OAUTH_PROVIDERS is used only when no Worker answers, as under `vite dev`.
import { parseSocialProviders, type SocialProvider } from './socialSignIn';

export type ShopBuildEnv = { VITE_SUPABASE_URL?: string; VITE_SUPABASE_ANON_KEY?: string; VITE_AUTH_OAUTH_PROVIDERS?: string };
export type ShopConfig = { url?: string; anonKey?: string; socialProviders: Promise<SocialProvider[]> };

type Fetch = (input: string) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
type WorkerConfig = { supabaseUrl?: unknown; supabaseAnonKey?: unknown; authProviders?: unknown };

async function fetchWorkerConfig(fetchImpl: Fetch): Promise<WorkerConfig | null> {
  try {
    const response = await fetchImpl('/api/config');
    if (!response.ok) return null;
    const config = await response.json();
    return config && typeof config === 'object' ? config as WorkerConfig : null;
  } catch {
    return null;
  }
}

// The Worker's switch, or the build's when the answer is not a Worker config (no Worker, HTML fallback, offline).
function switchedOn(config: WorkerConfig | null, buildProviders: SocialProvider[]): SocialProvider[] {
  return Array.isArray(config?.authProviders) ? parseSocialProviders(config.authProviders) : buildProviders;
}

const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;

// With the URL and key in the build, the shop renders at once and asks /api/config for the switch alongside; a slow
// or failing answer only keeps the buttons hidden. Without them, the shop waits for /api/config as before.
export async function loadShopConfig(env: ShopBuildEnv, fetchImpl: Fetch): Promise<ShopConfig> {
  const buildProviders = parseSocialProviders(env.VITE_AUTH_OAUTH_PROVIDERS);
  if (env.VITE_SUPABASE_URL && env.VITE_SUPABASE_ANON_KEY) {
    return { url: env.VITE_SUPABASE_URL, anonKey: env.VITE_SUPABASE_ANON_KEY, socialProviders: fetchWorkerConfig(fetchImpl).then(config => switchedOn(config, buildProviders)) };
  }
  const config = await fetchWorkerConfig(fetchImpl);
  return { url: text(config?.supabaseUrl), anonKey: text(config?.supabaseAnonKey), socialProviders: Promise.resolve(switchedOn(config, buildProviders)) };
}
