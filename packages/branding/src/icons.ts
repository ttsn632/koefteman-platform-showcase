// The restaurant's icon on its own domains (docs/MANDANTEN_ICON.md, migration 202610221001_tenant_icon.sql): the shop
// and admin Workers answer the icon routes below with this module, so the browser tab, the home screen and (shop only)
// the web app manifest show the restaurant's icon, or the neutral platform icon when it has none.
//   shop   the restaurant whose shop domain is the request's host (tenants.domain, active only)
//   admin  the restaurant named by ?tenant=<uuid> (the admin knows it only after sign-in); without it the platform icon
// The icon files stay in the private bucket tenant-icons; the Worker reads them with the service role. An icon is public
// once set: anyone who can open the shop or knows the restaurant's id can load it.
//
// Caching: a URL with ?v=<version> (the set's uuid, or the platform icon's version) that matches the current icon is
// immutable for a year, so a new icon gets new URLs (the shop manifest and the admin use them). The plain URLs in
// index.html are revalidated after five minutes with an ETag, so a new icon also reaches open shop tabs soon.
import { PLATFORM_ICONS, PLATFORM_ICON_VERSION } from './platformIcons';

export const ICON_BUCKET = 'tenant-icons';
export const ICON_SIZES = [32, 180, 192, 512] as const;
export type IconSize = (typeof ICON_SIZES)[number];
// Each stored file; the RPC accepts sets with at least the 512 file, so a missing size is served from it.
export const ICON_MAX_BYTES = 1048576;
export const iconObjectName = (iconPath: string, size: IconSize) => `${iconPath}-${size}.png`;

// What the Worker answers (index.html links the first three, the manifest names 192 and 512).
//   /icons/icon-32.png  tab   /icons/icon-180.png  apple-touch-icon   /icons/icon-192.png, -512.png  manifest
//   /favicon.ico        the 32 icon, for clients that ask for it without reading the page
//   /manifest.webmanifest  shop only: the admin has no manifest, so its home-screen app keeps opening standalone
export const ICON_ROUTES = ['/favicon.ico', ...ICON_SIZES.map(size => `/icons/icon-${size}.png`), '/manifest.webmanifest'];

export type IconRoute = { kind: 'icon'; size: IconSize } | { kind: 'manifest' };
export function iconRoute(pathname: string): IconRoute | null {
  if (pathname === '/favicon.ico') return { kind: 'icon', size: 32 };
  if (pathname === '/manifest.webmanifest') return { kind: 'manifest' };
  const size = Number(pathname.match(/^\/icons\/icon-(\d+)\.png$/)?.[1]);
  return (ICON_SIZES as readonly number[]).includes(size) ? { kind: 'icon', size: size as IconSize } : null;
}

export type IconTenant = { id: string; name: string; iconPath: string | null };
export type IconConfig = {
  app: 'shop' | 'admin';
  supabaseUrl?: string;
  serviceRoleKey?: string;
  // Cloudflare's edge cache (caches.default); icon files are cached by name, which never gets new content.
  cache?: { match(key: Request): Promise<Response | undefined>; put(key: Request, response: Response): Promise<void> };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const SHORT = 'public, max-age=300';
const IMMUTABLE = 'public, max-age=31536000, immutable';

const base = (config: IconConfig) => config.supabaseUrl?.replace(/\/+$/, '');
const serviceHeaders = (config: IconConfig) => ({ apikey: config.serviceRoleKey!, authorization: `Bearer ${config.serviceRoleKey}` });

// The restaurant the request is for, null when there is none, undefined when the lookup failed (platform icon, short cache).
export async function iconTenant(url: URL, config: IconConfig): Promise<IconTenant | null | undefined> {
  const root = base(config);
  if (!root || !config.serviceRoleKey) return undefined;
  let filter: string;
  if (config.app === 'shop') {
    if (!HOST.test(url.hostname)) return null;
    filter = `domain=eq.${encodeURIComponent(url.hostname)}&is_active=eq.true`;
  } else {
    const id = url.searchParams.get('tenant');
    if (!id || !UUID.test(id)) return null;
    filter = `id=eq.${id}`;
  }
  try {
    const res = await fetch(`${root}/rest/v1/tenants?${filter}&select=id,name,icon_path&limit=1`, { headers: serviceHeaders(config) });
    if (!res.ok) return undefined;
    const row = (await res.json() as { id: string; name: string | null; icon_path: string | null }[])[0];
    return row ? { id: row.id, name: row.name?.trim() || '', iconPath: row.icon_path } : null;
  } catch {
    return undefined;
  }
}

async function iconFile(config: IconConfig, origin: string, name: string): Promise<ArrayBuffer | null> {
  const key = new Request(`${origin}/__tenant-icon-cache/${name}`);
  const cached = await config.cache?.match(key).catch(() => undefined);
  if (cached?.ok) return cached.arrayBuffer();
  try {
    const res = await fetch(`${base(config)}/storage/v1/object/authenticated/${ICON_BUCKET}/${name}`, { headers: serviceHeaders(config) });
    if (!res.ok || res.headers.get('content-type')?.split(';')[0].trim() !== 'image/png') return null;
    const body = await res.arrayBuffer();
    await config.cache?.put(key, new Response(body, { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' } })).catch(() => {});
    return body;
  } catch {
    return null;
  }
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (body: ArrayBuffer) => body.byteLength > 8 && PNG_SIGNATURE.every((byte, i) => new Uint8Array(body, 0, 8)[i] === byte);
const platformIcon = (size: IconSize) => Uint8Array.from(atob(PLATFORM_ICONS[size]), c => c.charCodeAt(0)).buffer;

// The version in icon and manifest URLs: the set's uuid, or the platform icon's version.
export const iconVersion = (iconPath: string | null | undefined) => iconPath?.split('/')[1] ?? PLATFORM_ICON_VERSION;

function answer(req: Request, body: BodyInit, type: string, etag: string, cacheControl: string) {
  const headers = { 'content-type': type, etag, 'cache-control': cacheControl, 'x-content-type-options': 'nosniff' };
  if (req.headers.get('if-none-match')?.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag)) return new Response(null, { status: 304, headers });
  return new Response(req.method === 'HEAD' ? null : body, { headers });
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('');
}

// The shop's web app manifest: the restaurant's name and its icon in 192 and 512, at versioned URLs. display "browser"
// keeps a home-screen shortcut opening in the browser, as without a manifest (sign-in and payment redirects).
export function iconManifest(tenant: IconTenant | null | undefined) {
  const name = tenant?.name || 'Bestellen';
  const query = new URLSearchParams({ v: iconVersion(tenant?.iconPath) }).toString();
  return {
    name, short_name: name, start_url: '/', scope: '/', display: 'browser', background_color: '#ffffff', theme_color: '#ffffff',
    icons: ([192, 512] as const).map(size => ({ src: `/icons/icon-${size}.png?${query}`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' })),
  };
}

// The answer for an icon route, or null when the path is not one (the Worker then serves the app as before).
export async function iconResponse(req: Request, config: IconConfig): Promise<Response | null> {
  const url = new URL(req.url);
  const route = iconRoute(url.pathname);
  if (!route || (route.kind === 'manifest' && config.app !== 'shop')) return null;
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  const tenant = await iconTenant(url, config);
  // Without a working lookup the answer is a guess: never cache it for long.
  const shortCache = tenant === undefined ? 'public, max-age=60' : SHORT;
  if (route.kind === 'manifest') {
    const body = JSON.stringify(iconManifest(tenant));
    return answer(req, body, 'application/manifest+json', `"${await sha256(body)}"`, shortCache);
  }
  const requested = url.searchParams.get('v');
  if (tenant?.iconPath) {
    const version = iconVersion(tenant.iconPath);
    for (const size of route.size === 512 ? [512] as const : [route.size, 512] as const) {
      const body = await iconFile(config, url.origin, iconObjectName(tenant.iconPath, size));
      if (body && isPng(body)) return answer(req, body, 'image/png', `"${version}-${route.size}"`, requested === version ? IMMUTABLE : shortCache);
    }
  }
  return answer(req, platformIcon(route.size), 'image/png', `"${PLATFORM_ICON_VERSION}-${route.size}"`,
    requested === PLATFORM_ICON_VERSION && tenant !== undefined && !tenant?.iconPath ? IMMUTABLE : shortCache);
}
