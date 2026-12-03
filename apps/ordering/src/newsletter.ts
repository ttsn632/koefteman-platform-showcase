// Newsletter with double opt-in in the shop (docs/KUNDEN_NEWSLETTER.md): the sign-up text of the restaurant
// (get_newsletter_signup_v1), the sign-up at checkout or on /newsletter, and the pages the e-mail links open:
// /newsletter/bestaetigen (confirm) and /newsletter/abmelden (unsubscribe), each with the token in the URL fragment.
// The ordering Worker does the rest (POST /api/newsletter/subscribe, /confirm, /unsubscribe). The tab Newsletter of the
// customer account reads the account's own status (get_my_newsletter_v1), signs up through the same Worker route with
// source "account" and the customer's access token, and unsubscribes with one click (unsubscribe_my_newsletter_v1).

export type NewsletterSignup = { enabled: false } | { enabled: true; consentVersion: string; consentText: string };
export type NewsletterRoute = 'form' | 'confirm' | 'unsubscribe';
export type NewsletterSource = 'checkout' | 'shop_form' | 'account';
export type MyNewsletterStatus = 'none' | 'pending' | 'confirmed' | 'unsubscribed';
export type MyNewsletter = { enabled: false } | { enabled: true; consentVersion: string; consentText: string; email: string | null; status: MyNewsletterStatus; expired: boolean };
export type MyUnsubscribeResult = { ok: true } | { ok: false; error: string };
export type SubscribeResult = { ok: true } | { ok: false; error: string };
export type TokenStatus = 'confirmed' | 'already_confirmed' | 'expired' | 'unsubscribed' | 'already_unsubscribed' | 'invalid' | 'unavailable';
export type TokenResult = { status: TokenStatus; tenantName: string | null };

export const NEWSLETTER_PATH = '/newsletter';
const ROUTES: Record<string, NewsletterRoute> = { '/newsletter': 'form', '/newsletter/bestaetigen': 'confirm', '/newsletter/abmelden': 'unsubscribe' };
const CONFIRM_TOKEN = /^[0-9a-f]{64}$/;
const UNSUBSCRIBE_TOKEN = /^[0-9a-f]{96}$/;
export const NEWSLETTER_UNAVAILABLE = 'Die Newsletter-Anmeldung ist gerade nicht verfügbar. Bitte versuche es später erneut.';
export const CHECK_MAIL = 'Fast geschafft: Wir haben dir eine E-Mail geschickt. Bitte bestätige deine Anmeldung über den Link darin.';

export function newsletterRoute(pathname: string): NewsletterRoute | null {
  return ROUTES[pathname.replace(/\/+$/, '').toLowerCase()] ?? null;
}

// The token of the e-mail link (#token=…); null when it is missing or malformed.
export function newsletterToken(hash: string, route: Exclude<NewsletterRoute, 'form'>): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  return token && (route === 'confirm' ? CONFIRM_TOKEN : UNSUBSCRIBE_TOKEN).test(token) ? token : null;
}

export async function loadNewsletterSignup(supabase: any, tenantId: string): Promise<NewsletterSignup> {
  try {
    const { data, error } = await supabase.rpc('get_newsletter_signup_v1', { p_tenant_id: tenantId });
    if (error || data?.enabled !== true || typeof data.consentVersion !== 'string' || typeof data.consentText !== 'string') return { enabled: false };
    return { enabled: true, consentVersion: data.consentVersion, consentText: data.consentText };
  } catch { return { enabled: false }; }
}

// keepalive: the checkout sends the sign-up right before it leaves for Stripe or PayPal. accessToken: the customer's
// session for source "account"; the Worker then signs up the account's confirmed address, whatever email says.
export async function subscribeNewsletter(fetchImpl: typeof fetch, request: { tenantId: string; email: string; source: NewsletterSource; consentVersion: string; accessToken?: string },
  keepalive = false): Promise<SubscribeResult> {
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (request.accessToken) headers.authorization = `Bearer ${request.accessToken}`;
    const response = await fetchImpl('/api/newsletter/subscribe', { method: 'POST', keepalive, headers,
      body: JSON.stringify({ tenantId: request.tenantId, email: request.email.trim(), source: request.source, consentVersion: request.consentVersion }) });
    const payload = await response.json().catch(() => null) as { status?: unknown; error?: unknown } | null;
    if (response.ok && payload?.status === 'check_mail') return { ok: true };
    return { ok: false, error: typeof payload?.error === 'string' ? payload.error : NEWSLETTER_UNAVAILABLE };
  } catch { return { ok: false, error: NEWSLETTER_UNAVAILABLE }; }
}

// The account's own status; {enabled: false} (the tab stays hidden) when the restaurant offers no newsletter or the
// status cannot be read.
const MY_STATUSES: MyNewsletterStatus[] = ['none', 'pending', 'confirmed', 'unsubscribed'];
export async function loadMyNewsletter(supabase: any, tenantId: string): Promise<MyNewsletter> {
  try {
    const { data, error } = await supabase.rpc('get_my_newsletter_v1', { p_tenant_id: tenantId });
    if (error || data?.enabled !== true || typeof data.consentVersion !== 'string' || typeof data.consentText !== 'string') return { enabled: false };
    const status = MY_STATUSES.find(s => s === data.status) ?? 'none';
    return { enabled: true, consentVersion: data.consentVersion, consentText: data.consentText,
      email: typeof data.email === 'string' && data.email ? data.email : null, status, expired: status === 'pending' && data.expired === true };
  } catch { return { enabled: false }; }
}

export const UNSUBSCRIBE_UNAVAILABLE = 'Die Abmeldung hat gerade nicht geklappt. Bitte versuche es später erneut.';
export async function unsubscribeMyNewsletter(supabase: any, tenantId: string): Promise<MyUnsubscribeResult> {
  try {
    const { data, error } = await supabase.rpc('unsubscribe_my_newsletter_v1', { p_tenant_id: tenantId });
    if (error) return { ok: false, error: UNSUBSCRIBE_UNAVAILABLE };
    if (data?.status === 'unsubscribed' || data?.status === 'already_unsubscribed') return { ok: true };
    if (data?.status === 'no_email') return { ok: false, error: 'Bitte bestätige zuerst die E-Mail-Adresse deines Kontos.' };
    return { ok: false, error: UNSUBSCRIBE_UNAVAILABLE };
  } catch { return { ok: false, error: UNSUBSCRIBE_UNAVAILABLE }; }
}

const TOKEN_STATUSES: TokenStatus[] = ['confirmed', 'already_confirmed', 'expired', 'unsubscribed', 'already_unsubscribed', 'invalid'];
async function postToken(fetchImpl: typeof fetch, path: string, token: string): Promise<TokenResult> {
  try {
    const response = await fetchImpl(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    const payload = await response.json().catch(() => null) as { status?: unknown; tenantName?: unknown } | null;
    const status = TOKEN_STATUSES.find(s => s === payload?.status);
    return { status: status ?? 'unavailable', tenantName: typeof payload?.tenantName === 'string' ? payload.tenantName : null };
  } catch { return { status: 'unavailable', tenantName: null }; }
}
export const confirmNewsletter = (fetchImpl: typeof fetch, token: string) => postToken(fetchImpl, '/api/newsletter/confirm', token);
export const unsubscribeNewsletter = (fetchImpl: typeof fetch, token: string) => postToken(fetchImpl, '/api/newsletter/unsubscribe', token);

export function tokenMessage(result: TokenResult): { title: string; text: string } {
  const name = result.tenantName ?? 'dem Restaurant';
  switch (result.status) {
    case 'confirmed': return { title: 'Anmeldung bestätigt.', text: `Danke! Du bekommst ab jetzt den Newsletter von ${name}. Abmelden kannst du dich jederzeit über den Link in jeder E-Mail.` };
    case 'already_confirmed': return { title: 'Schon bestätigt.', text: `Deine Anmeldung für den Newsletter von ${name} ist bereits bestätigt.` };
    case 'expired': return { title: 'Link abgelaufen.', text: 'Der Bestätigungslink ist nicht mehr gültig. Bitte melde dich erneut an, dann schicken wir dir einen neuen.' };
    case 'unsubscribed': return { title: 'Abgemeldet.', text: `Du bekommst keinen Newsletter von ${name} mehr.` };
    case 'already_unsubscribed': return { title: 'Bereits abgemeldet.', text: `Du bekommst keinen Newsletter von ${name}.` };
    case 'invalid': return { title: 'Link ungültig.', text: 'Dieser Link ist ungültig oder wurde durch einen neueren ersetzt. Bitte nutze den Link aus der neuesten E-Mail.' };
    default: return { title: 'Gerade nicht möglich.', text: 'Das hat gerade nicht geklappt. Bitte versuche es später erneut.' };
  }
}
