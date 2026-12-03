// The kitchen host (docs/KUECHE_SUBDOMAIN.md): kueche.koefteman.example is a second custom domain of the admin Worker that is
// NOT behind Cloudflare Access. On that host the Worker answers an allowlist only: the kitchen page, the static build
// files, the restaurant icons, the public configuration, the kitchen sign-in, the receipt kick (board and Theke sale) and
// the receipt print URL (Bestellungen and Theke, PassPRNT) and the Theke's Solo checkout (SumUp Cloud API: reader
// status, start, status, cancel), the Kundendisplay, the self-service kiosk (docs/KIOSK.md: its page and its card
// payment on its own Solo, start, status, cancel) and the TV-Speisekarte (docs/TV_SPEISEKARTE.md: its page only). Every other path (the admin page, /plattform, the network printer path, the other
// SumUp routes (credentials, pairing, the on/off switch, the detailed status, the webhook), staff, agent and every other
// /api route) is refused with 404 before any admin code runs. The data itself is
// protected by the database (RLS of the kitchen role); the sign-in hands out a session only to accounts that are kitchen
// in every business (kitchenOnly).
import { KITCHEN_LOGIN_PATH, KITCHEN_LOGIN_TEXTS, kitchenOnly, lockoutText } from './kitchenHostModel';
import { CUSTOMER_DISPLAY_MANIFEST_PATH, CUSTOMER_DISPLAY_PATH, displayManifest } from './customerDisplayModel';
import { KIOSK_CHECKOUT_PATHS, KIOSK_MANIFEST_PATH, KIOSK_PATH, kioskManifestBody } from './kioskModel';
import { MENU_BOARD_MANIFEST_PATH, MENU_BOARD_PATH, menuBoardManifestBody } from './menuBoardPaths';

export { KITCHEN_LOGIN_PATH };

type Assets = { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
export type KitchenHostEnv = {
  ASSETS: Assets;
  // Comma-separated host names served as the kitchen host (wrangler.jsonc var). Unset or empty: no kitchen host.
  KITCHEN_HOSTS?: string;
  VITE_SUPABASE_URL: string;
  VITE_SUPABASE_ANON_KEY: string;
  SUPABASE_SERVICE_ROLE_KEY: string;
};
type Json = (body: unknown, status?: number, errorClass?: string, reason?: string) => Response;

// The kitchen page in the build (dist/kueche.html; the asset server answers it under /kueche).
export const KITCHEN_PAGE_PATH = '/kueche';
// The page paths of the kitchen entry. On the admin host they open the admin as before (nothing changes there).
const KITCHEN_PAGE_PATHS = /^\/kueche(?:\.html|\/(?:index\.html)?)?$/;

export function isKitchenHost(env: { KITCHEN_HOSTS?: string }, url: URL): boolean {
  const hosts = (env.KITCHEN_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
  return hosts.includes(url.hostname.toLowerCase());
}

// page: the kitchen page; asset: a hashed build file; icon: favicon and home-screen icons of the restaurant; config:
// the public Supabase URL and anon key; login: the kitchen sign-in; kitchenApi: a kitchen action (receipt kick, receipt
// print URL), only for a kitchen session; printFile: the receipt HTML PassPRNT fetches, authorized by its own short-lived signed token;
// kitchenSumUp: the Theke's Solo checkout, only for a kitchen session and rate-limited per client network.
// displayPage, displayManifest: the Kundendisplay (docs/KUNDENDISPLAY.md), the read-only page on the customer's iPad and
// its web app manifest; the page talks to Supabase itself with the anon key (pairing code, display token), no Worker route.
// kioskPage, kioskManifest: the self-service kiosk (docs/KIOSK.md); kioskCheckout: its card payment on its own Solo,
// authorized by the kiosk token in the body (no session) and rate-limited per client network.
// boardPage, boardManifest: the TV-Speisekarte (docs/TV_SPEISEKARTE.md); the page talks to Supabase itself with the anon
// key (pairing code, TV token), no Worker route.
export type KitchenRoute = 'page' | 'asset' | 'icon' | 'config' | 'login' | 'kitchenApi' | 'printFile' | 'kitchenSumUp' | 'displayPage' | 'displayManifest'
  | 'kioskPage' | 'kioskManifest' | 'kioskCheckout' | 'boardPage' | 'boardManifest';

// The SumUp routes the Theke needs for a card payment on the Solo (Counter.tsx, docs/SUMUP.md): whether the Solo is
// ready (the Cloud API switched on and a reader paired), start a checkout, ask its status (also to resume it after a
// reload) and cancel it. The same handlers as on the admin host (sumupApi.ts). Credentials, pairing, the on/off switch,
// the detailed status and the webhook are not among them.
export const KITCHEN_SUMUP_PATHS = ['/api/sumup/theke-status', '/api/sumup/checkout', '/api/sumup/checkout/status', '/api/sumup/checkout/cancel'] as const;
export type KitchenSumUpPath = typeof KITCHEN_SUMUP_PATHS[number];

// The allowlist. Anything not listed here (path and method) does not exist on the kitchen host.
export const KITCHEN_API_ROUTES: Record<string, { method: string; route: KitchenRoute }> = {
  '/api/config': { method: 'GET', route: 'config' },
  [KITCHEN_LOGIN_PATH]: { method: 'POST', route: 'login' },
  // Accepting an order on the board or booking a Theke sale books a cash-register receipt that became due
  // (orderActions.ts kickReceipts).
  '/api/hellocash/receipts/run': { method: 'POST', route: 'kitchenApi' },
  // "Bon drucken" on Bestellungen and the receipt of a Theke sale (thekePrint.ts requestThekePrintUrl): the short-lived
  // URL of the booked receipt.
  '/api/hellocash/receipts/print': { method: 'POST', route: 'kitchenApi' },
  // PassPRNT on the tablet fetches that URL without a session; the HMAC token in ?t= is the only authorization.
  '/api/hellocash/receipts/print-file': { method: 'GET', route: 'printFile' },
  ...Object.fromEntries(KITCHEN_SUMUP_PATHS.map(path => [path, { method: 'POST', route: 'kitchenSumUp' as const }])),
  // The kiosk's card payment (kioskApi.ts): start, status, cancel. Its Solo is paired only in the admin.
  ...Object.fromEntries(KIOSK_CHECKOUT_PATHS.map(path => [path, { method: 'POST', route: 'kioskCheckout' as const }])),
  // The Theke's strip of kiosk payments left paid-but-unbooked or unclear (KioskOpenOrders.tsx): ask SumUp again, book.
  '/api/kiosk/checkout/resolve': { method: 'POST', route: 'kitchenApi' },
};

export function kitchenRouteOf(method: string, pathname: string): KitchenRoute | null {
  const read = method === 'GET' || method === 'HEAD';
  if (pathname === '/') return read ? 'page' : null;
  if (pathname === CUSTOMER_DISPLAY_PATH || pathname === `${CUSTOMER_DISPLAY_PATH}/`) return read ? 'displayPage' : null;
  if (pathname === CUSTOMER_DISPLAY_MANIFEST_PATH) return read ? 'displayManifest' : null;
  if (pathname === KIOSK_PATH || pathname === `${KIOSK_PATH}/`) return read ? 'kioskPage' : null;
  if (pathname === KIOSK_MANIFEST_PATH) return read ? 'kioskManifest' : null;
  if (pathname === MENU_BOARD_PATH || pathname === `${MENU_BOARD_PATH}/`) return read ? 'boardPage' : null;
  if (pathname === MENU_BOARD_MANIFEST_PATH) return read ? 'boardManifest' : null;
  if (/^\/assets\/[A-Za-z0-9._-]+$/.test(pathname)) return read ? 'asset' : null;
  if (pathname === '/favicon.ico' || /^\/icons\/[A-Za-z0-9._-]+$/.test(pathname)) return read ? 'icon' : null;
  const api = Object.prototype.hasOwnProperty.call(KITCHEN_API_ROUTES, pathname) ? KITCHEN_API_ROUTES[pathname] : undefined;
  return api && api.method === method ? api.route : null;
}

const PAGE_HEADERS: Record<string, string> = {
  // The sign-in is public: no other site may frame it, and the page is not indexed.
  'content-security-policy': "frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
  'cache-control': 'no-cache',
};

export function kitchenNotFound(): Response {
  return new Response('Nicht gefunden.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
}

// The kitchen page (GET /) and the build files (GET /assets/...). A build file that does not exist is a 404, never the
// admin page the asset server falls back to. A 304 (the browser revalidating its copy on reload) is passed on as 304.
export async function kitchenAsset(req: Request, env: KitchenHostEnv, url: URL, route: 'page' | 'asset' | 'displayPage' | 'kioskPage' | 'boardPage'): Promise<Response> {
  if (route === 'asset') {
    const res = await env.ASSETS.fetch(req);
    if (res.status === 304) return res;
    return !res.ok || (res.headers.get('content-type') ?? '').includes('text/html') ? kitchenNotFound() : res;
  }
  const page = route === 'displayPage' ? CUSTOMER_DISPLAY_PATH : route === 'kioskPage' ? KIOSK_PATH : route === 'boardPage' ? MENU_BOARD_PATH : KITCHEN_PAGE_PATH;
  const res = await env.ASSETS.fetch(new Request(new URL(page, url), { method: req.method, headers: req.headers }));
  if (!res.ok && res.status !== 304) return kitchenNotFound();
  const headers = new Headers(res.headers);
  for (const [name, value] of Object.entries(PAGE_HEADERS)) headers.set(name, value);
  if (res.status === 304) return new Response(null, { status: 304, headers });
  return new Response(req.method === 'HEAD' ? null : res.body, { status: 200, headers });
}

// The Kundendisplay's web app manifest (Zum Home-Bildschirm), on both hosts.
export function customerDisplayManifest(req: Request): Response {
  return new Response(req.method === 'HEAD' ? null : JSON.stringify(displayManifest()), {
    headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-robots-tag': 'noindex' },
  });
}

// The kiosk's web app manifest (installed app, Chrome kiosk mode), on both hosts.
export function kioskManifest(req: Request): Response {
  return new Response(req.method === 'HEAD' ? null : JSON.stringify(kioskManifestBody()), {
    headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-robots-tag': 'noindex' },
  });
}

// The TV-Speisekarte's web app manifest (installed app, full screen), on both hosts.
export function menuBoardManifest(req: Request): Response {
  return new Response(req.method === 'HEAD' ? null : JSON.stringify(menuBoardManifestBody()), {
    headers: { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-robots-tag': 'noindex' },
  });
}

// The admin host: the kitchen entry's page paths open the admin page, as any unknown path did before.
export function adminAsset(req: Request, env: { ASSETS: Assets }, url: URL): Promise<Response> {
  if (!KITCHEN_PAGE_PATHS.test(url.pathname)) return env.ASSETS.fetch(req);
  return env.ASSETS.fetch(new Request(new URL('/', url), { method: req.method, headers: req.headers }));
}

const MAX_EMAIL = 254;
const MAX_PASSWORD = 256;
const MAX_MEMBERSHIPS = 50;

// POST /api/kitchen/login {email, password} on the kitchen host only.
// 1. The attempt counts against the limiter (per client network and per e-mail, consume_kitchen_login_limit_v1) before
//    the password goes anywhere; a locked network or address gets 429 with the wait. The limiter fails closed: without
//    it nobody signs in here (the admin host is unaffected).
// 2. Supabase Auth checks the password (its own sign-in rate limit applies behind ours).
// 3. The account's role in every business it belongs to is read under its own token (tenant_users, get_tenant_access_v1).
//    Not kitchen everywhere: the new session is revoked at once and 403 is returned, so no token leaves the Worker.
// 4. Kitchen: the session tokens go to the page, which keeps them (Supabase refreshes them; the tablet stays signed in).
// The e-mail and the password are never logged.
export function createKitchenLogin(json: Json) {
  const noStore = (res: Response) => { res.headers.set('cache-control', 'no-store'); return res; };

  async function limit(env: KitchenHostEnv, ip: string | null, email: string): Promise<Response | null> {
    type Verdict = { allowed?: unknown; retryAfterSeconds?: unknown };
    let verdict = null as Verdict | null;
    try {
      const res = await fetch(`${env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/rest/v1/rpc/consume_kitchen_login_limit_v1`, {
        method: 'POST',
        headers: { apikey: env.SUPABASE_SERVICE_ROLE_KEY, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ p_client_ip: ip, p_email: email }),
      });
      if (res.ok) verdict = await res.json() as Verdict | null;
    } catch { verdict = null; }
    if (!verdict || typeof verdict.allowed !== 'boolean') {
      return json({ error: KITCHEN_LOGIN_TEXTS.unavailable }, 503, 'upstream_error', 'kitchen_login_limiter');
    }
    if (verdict.allowed) return null;
    const wait = Number.isInteger(verdict.retryAfterSeconds) && (verdict.retryAfterSeconds as number) > 0 ? verdict.retryAfterSeconds as number : 60;
    const response = json({ error: lockoutText(wait), code: 'rate_limited', retryAfterSeconds: wait }, 429, 'rate_limited', 'kitchen_login');
    response.headers.set('retry-after', String(wait));
    return response;
  }

  // The roles of the account in each business it belongs to, read under its own token (null: could not be read).
  async function rolesOf(env: KitchenHostEnv, token: string, userId: string): Promise<(string | null)[] | null> {
    const base = env.VITE_SUPABASE_URL.replace(/\/+$/, '');
    const headers = { apikey: env.VITE_SUPABASE_ANON_KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const list = await fetch(`${base}/rest/v1/tenant_users?select=tenant_id&user_id=eq.${encodeURIComponent(userId)}&limit=${MAX_MEMBERSHIPS + 1}`, { headers });
    if (!list.ok) return null;
    const rows = await list.json() as { tenant_id?: unknown }[];
    if (!Array.isArray(rows) || rows.length > MAX_MEMBERSHIPS) return null;
    const ids = [...new Set(rows.map(row => row.tenant_id).filter((id): id is string => typeof id === 'string'))];
    const roles: (string | null)[] = [];
    for (const id of ids) {
      const access = await fetch(`${base}/rest/v1/rpc/get_tenant_access_v1`, { method: 'POST', headers, body: JSON.stringify({ p_tenant_id: id }) });
      if (!access.ok) return null;
      const body = await access.json() as { role?: unknown } | null;
      roles.push(typeof body?.role === 'string' ? body.role : null);
    }
    return roles;
  }

  async function revoke(env: KitchenHostEnv, token: string) {
    await fetch(`${env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/logout?scope=local`, {
      method: 'POST', headers: { apikey: env.VITE_SUPABASE_ANON_KEY, authorization: `Bearer ${token}` },
    }).catch(() => null);
  }

  return async function kitchenLogin(req: Request, env: KitchenHostEnv): Promise<Response> {
    if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, 'method_not_allowed');
    const body = await req.json().catch(() => null) as { email?: unknown; password?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';
    if (!email || email.length > MAX_EMAIL || !email.includes('@') || !password || password.length > MAX_PASSWORD) {
      return json({ error: KITCHEN_LOGIN_TEXTS.invalid }, 400, 'invalid_input');
    }
    if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY || !env.SUPABASE_SERVICE_ROLE_KEY) {
      return json({ error: KITCHEN_LOGIN_TEXTS.unavailable }, 503, 'config_missing');
    }
    const limited = await limit(env, req.headers.get('cf-connecting-ip'), email.toLowerCase());
    if (limited) return limited;

    let auth: Response;
    try {
      auth = await fetch(`${env.VITE_SUPABASE_URL.replace(/\/+$/, '')}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { apikey: env.VITE_SUPABASE_ANON_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
    } catch {
      return json({ error: KITCHEN_LOGIN_TEXTS.unavailable }, 503, 'upstream_error', 'auth_unreachable');
    }
    if (auth.status === 429) {
      const response = json({ error: lockoutText(60), code: 'rate_limited', retryAfterSeconds: 60 }, 429, 'rate_limited', 'auth_rate_limited');
      response.headers.set('retry-after', '60');
      return response;
    }
    if (auth.status === 400 || auth.status === 401) return json({ error: KITCHEN_LOGIN_TEXTS.wrongCredentials }, 401, 'unauthorized', 'wrong_credentials');
    if (!auth.ok) return json({ error: KITCHEN_LOGIN_TEXTS.unavailable }, 502, 'upstream_error', `auth_${auth.status}`);
    const session = await auth.json().catch(() => null) as { access_token?: unknown; refresh_token?: unknown; user?: { id?: unknown } } | null;
    const accessToken = typeof session?.access_token === 'string' ? session.access_token : '';
    const refreshToken = typeof session?.refresh_token === 'string' ? session.refresh_token : '';
    const userId = typeof session?.user?.id === 'string' ? session.user.id : '';
    if (!accessToken || !refreshToken || !userId) return json({ error: KITCHEN_LOGIN_TEXTS.unavailable }, 502, 'upstream_error', 'auth_session');

    const roles = await rolesOf(env, accessToken, userId).catch(() => null);
    if (!roles || !kitchenOnly(roles)) {
      await revoke(env, accessToken);
      return roles
        ? json({ error: KITCHEN_LOGIN_TEXTS.refused }, 403, 'forbidden', 'not_kitchen')
        : json({ error: KITCHEN_LOGIN_TEXTS.unavailable }, 503, 'upstream_error', 'kitchen_roles');
    }
    return noStore(json({ accessToken, refreshToken }));
  };
}
