// The restaurant's logo in its own shop (docs/SHOP_DESIGN.md, docs/MANDANTEN_LOGO.md): the shop Worker answers
// /brand/logo for the restaurant whose shop domain is the request's host (tenants.domain, active only).
//   upload  the current file of the private bucket tenant-logos (PNG, JPEG or WebP), read with the service role
//   url     a redirect to the https address the restaurant publishes itself (the shop uses that address directly)
//   none    404: the shop shows the restaurant's name instead
// Like the icon (icons.ts), a logo is public once set: the shop shows it to every visitor.
//
// Caching: the shop asks for /brand/logo?v=<file uuid>. With the current uuid the answer is immutable for a year (a new
// logo is a new file with a new uuid); without it, or with an old one, five minutes with an ETag.
export const LOGO_BUCKET = 'tenant-logos';
export const LOGO_ROUTE = '/brand/logo';

export type LogoConfig = {
  supabaseUrl?: string;
  serviceRoleKey?: string;
  // Cloudflare's edge cache (caches.default); logo files are cached by name, which never gets new content.
  cache?: { match(key: Request): Promise<Response | undefined>; put(key: Request, response: Response): Promise<void> };
};
export type LogoTenant = { logoPath: string | null; logoUrl: string | null };

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;
const OBJECT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(png|jpg|webp)$/;
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
const SHORT = 'public, max-age=300';
const IMMUTABLE = 'public, max-age=31536000, immutable';

const base = (config: LogoConfig) => config.supabaseUrl?.replace(/\/+$/, '');
const serviceHeaders = (config: LogoConfig) => ({ apikey: config.serviceRoleKey!, authorization: `Bearer ${config.serviceRoleKey}` });

// The logo of the restaurant this host is the shop of; null when there is none, undefined when the lookup failed.
export async function logoTenant(url: URL, config: LogoConfig): Promise<LogoTenant | null | undefined> {
  const root = base(config);
  if (!root || !config.serviceRoleKey) return undefined;
  if (!HOST.test(url.hostname)) return null;
  try {
    const res = await fetch(`${root}/rest/v1/tenants?domain=eq.${encodeURIComponent(url.hostname)}&is_active=eq.true&select=logo_path,logo_url&limit=1`,
      { headers: serviceHeaders(config) });
    if (!res.ok) return undefined;
    const row = (await res.json() as { logo_path: string | null; logo_url: string | null }[])[0];
    return row ? { logoPath: row.logo_path, logoUrl: row.logo_url } : null;
  } catch {
    return undefined;
  }
}

// The file's first bytes match its type: never serve something else under an image type.
function isImage(body: ArrayBuffer, type: string) {
  const b = new Uint8Array(body, 0, Math.min(12, body.byteLength));
  if (type === 'image/png') return [0x89, 0x50, 0x4e, 0x47].every((x, i) => b[i] === x);
  if (type === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  return String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP';
}

async function logoFile(config: LogoConfig, origin: string, name: string, type: string): Promise<ArrayBuffer | null> {
  const key = new Request(`${origin}/__tenant-logo-cache/${name}`);
  const cached = await config.cache?.match(key).catch(() => undefined);
  if (cached?.ok) return cached.arrayBuffer();
  try {
    const res = await fetch(`${base(config)}/storage/v1/object/authenticated/${LOGO_BUCKET}/${name}`, { headers: serviceHeaders(config) });
    if (!res.ok || res.headers.get('content-type')?.split(';')[0].trim() !== type) return null;
    const body = await res.arrayBuffer();
    if (!isImage(body, type)) return null;
    await config.cache?.put(key, new Response(body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=86400' } })).catch(() => {});
    return body;
  } catch {
    return null;
  }
}

const empty = (status: number, cacheControl: string, extra: Record<string, string> = {}) =>
  new Response(null, { status, headers: { 'cache-control': cacheControl, ...extra } });

// The answer for /brand/logo, or null for any other path (the Worker then goes on as before).
export async function logoResponse(req: Request, config: LogoConfig): Promise<Response | null> {
  const url = new URL(req.url);
  if (url.pathname !== LOGO_ROUTE) return null;
  if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  const tenant = await logoTenant(url, config);
  if (tenant === undefined) return empty(503, 'no-store');
  const object = tenant?.logoPath ? OBJECT.exec(tenant.logoPath) : null;
  if (object) {
    const [, version, ext] = object;
    const type = TYPES[ext];
    const body = await logoFile(config, url.origin, tenant!.logoPath!, type);
    if (body) {
      const etag = `"${version}"`;
      const headers = { 'content-type': type, etag, 'cache-control': url.searchParams.get('v') === version ? IMMUTABLE : SHORT, 'x-content-type-options': 'nosniff' };
      if (req.headers.get('if-none-match')?.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag)) return new Response(null, { status: 304, headers });
      return new Response(req.method === 'HEAD' ? null : body, { headers });
    }
    return empty(404, 'public, max-age=60');
  }
  if (tenant?.logoUrl && /^https:\/\//.test(tenant.logoUrl)) return empty(302, SHORT, { location: tenant.logoUrl });
  return empty(404, SHORT);
}
