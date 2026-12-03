// Sign in with Google or Apple for shop customers (docs/SOCIAL_LOGIN.md). Supabase Auth runs the OAuth flow and keeps
// one auth user per verified e-mail; the shop only decides which providers to offer, where the provider sends the
// customer back, and what to reopen there. The customer row comes from ensure_customer_account, as for e-mail logins.

export type SocialProvider = 'google' | 'apple';
export const SOCIAL_PROVIDERS: readonly SocialProvider[] = ['google', 'apple'];
export const SOCIAL_LABELS: Record<SocialProvider, string> = { google: 'Mit Google fortfahren', apple: 'Mit Apple fortfahren' };
const PROVIDER_NAMES: Record<SocialProvider, string> = { google: 'Google', apple: 'Apple' };

export const SOCIAL_TEXTS = {
  failed: 'Die Anmeldung wurde abgebrochen oder hat nicht geklappt. Bitte versuche es noch einmal oder melde dich mit E-Mail und Passwort an.',
  offline: 'Keine Verbindung. Bitte prüfe deine Internetverbindung und versuche es erneut.',
  divider: 'oder mit E-Mail',
} as const;

// Where the sign-in started: the account page, the shop checkout, or the checkout opened from the account page.
export type SocialStart = 'account' | 'checkout' | 'account-checkout';
// Marks a return from Google or Apple on the shop URL and names what to reopen ('account' or 'checkout').
export const SOCIAL_RETURN_PARAM = 'auth_return';

// The operator's switch: AUTH_OAUTH_PROVIDERS on the Worker (served by /api/config), or VITE_AUTH_OAUTH_PROVIDERS for
// a local build, e.g. "google,apple". Unknown names are ignored; nothing set means no buttons.
export function parseSocialProviders(value: unknown): SocialProvider[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : [];
  const wanted = new Set(list.map(item => String(item).trim().toLowerCase()));
  return SOCIAL_PROVIDERS.filter(provider => wanted.has(provider));
}

// A switched-on provider is offered only while the Supabase project has it enabled (GET /auth/v1/settings), so a
// button never ends in "provider is not enabled" when the credentials are missing or were switched off.
export function offeredSocialProviders(configured: SocialProvider[], settings: unknown): SocialProvider[] {
  const external = (settings as { external?: Record<string, unknown> } | null)?.external;
  return configured.filter(provider => external?.[provider] === true);
}

type Fetch = (input: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

// Asks Supabase which providers are enabled; any failure offers none (the e-mail login stays available).
export async function loadOfferedSocialProviders(fetchImpl: Fetch, supabaseUrl: string, anonKey: string, configured: SocialProvider[]): Promise<SocialProvider[]> {
  if (!configured.length) return [];
  try {
    const response = await fetchImpl(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/settings`, { headers: { apikey: anonKey } });
    return response.ok ? offeredSocialProviders(configured, await response.json()) : [];
  } catch {
    return [];
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const normalizeDomain = (domain: string | null | undefined) => (domain ?? '').trim().toLowerCase().replace(/\.$/, '');

// The provider may only send the customer back to the restaurant's own shop: https on the host stored in
// tenants.domain, which must also be the host this page runs on (Supabase keeps the session per origin).
// Local development on http(s)://localhost is the only exception. Supabase's Redirect URLs list checks it again.
export function isTenantShopUrl(url: URL, tenantDomain: string | null | undefined, pageOrigin: string): boolean {
  let page: string;
  try { page = new URL(pageOrigin).origin; } catch { return false; }
  if (url.origin !== page || url.username || url.password) return false;
  if (LOCAL_HOSTS.has(url.hostname)) return url.protocol === 'http:' || url.protocol === 'https:';
  const domain = normalizeDomain(tenantDomain);
  return Boolean(domain) && url.protocol === 'https:' && url.port === '' && url.hostname === domain;
}

// The URL Google or Apple (through Supabase) returns to. null when this page is not the restaurant's shop domain,
// then no button is shown.
export function socialRedirectUrl(pageOrigin: string, tenantDomain: string | null | undefined, start: SocialStart): string | null {
  let url: URL;
  try { url = new URL('/', pageOrigin); } catch { return null; }
  if (start !== 'checkout') url.searchParams.set('account', '1');
  url.searchParams.set(SOCIAL_RETURN_PARAM, start === 'account' ? 'account' : 'checkout');
  return isTenantShopUrl(url, tenantDomain, pageOrigin) ? url.toString() : null;
}

export type SocialReturn = { reopen: 'account' | 'checkout'; failed: boolean };
type UrlParts = { search: string; hash: string };

// Read once at boot, before the Supabase client consumes the URL. failed: Supabase came back with an error
// (cancelled at Google or Apple, provider switched off, redirect refused).
export function readSocialReturn({ search, hash }: UrlParts): SocialReturn | null {
  const query = new URLSearchParams(search);
  const reopen = query.get(SOCIAL_RETURN_PARAM);
  if (reopen !== 'account' && reopen !== 'checkout') return null;
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  const failed = [query, fragment].some(params => params.has('error') || params.has('error_code') || params.has('error_description'));
  return { reopen, failed };
}

// The shop URL once the return is handled: the sign-in leftovers go, ?account=1 stays.
export function urlAfterSocialReturn(href: string): string {
  const url = new URL(href);
  for (const key of [SOCIAL_RETURN_PARAM, 'error', 'error_code', 'error_description', 'code', 'sb_flow_id']) url.searchParams.delete(key);
  return `${url.pathname}${url.search}`;
}

// Shown under the buttons, naming only the providers on offer; the shop links the Datenschutzerklärung after it.
export function socialPrivacyNote(providers: SocialProvider[]) {
  const names = providers.map(provider => PROVIDER_NAMES[provider]).join(' oder ');
  return `Wenn du mit ${names} fortfährst, erhalten wir von dort deinen Namen und deine E-Mail-Adresse und legen damit dein Kundenkonto an.`;
}

type OAuthAuth = { signInWithOAuth(credentials: { provider: SocialProvider; options: { redirectTo: string } }): Promise<{ error: { name?: string; message?: string; status?: number } | null }> };

// Hands the browser to Supabase, which forwards it to Google or Apple. Returns a message only when that fails.
export async function startSocialSignIn(auth: OAuthAuth, provider: SocialProvider, redirectTo: string): Promise<string | null> {
  try {
    const { error } = await auth.signInWithOAuth({ provider, options: { redirectTo } });
    if (!error) return null;
    return error.name === 'AuthRetryableFetchError' || error.status === 0 ? SOCIAL_TEXTS.offline : SOCIAL_TEXTS.failed;
  } catch {
    return SOCIAL_TEXTS.offline;
  }
}
