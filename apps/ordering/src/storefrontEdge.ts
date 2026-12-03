// GET /api/storefront in the ordering Worker (storefront.ts, docs/SHOP_LADEZEIT.md): builds the shop's start data with
// the anon key (the same public reads the shop makes itself) and keeps it in Cloudflare's edge cache (caches.default).
// Up to STOREFRONT_FRESH_MS an answer is served as it is; up to STOREFRONT_EDGE_MS the old one is served at once while
// a new one is built in the background (stale-while-revalidate), and the shop replaces it with fresh rows itself a
// moment after the first paint; after that (or when the edge has none) the request waits for a new build, which takes
// as long as the slowest read (get_storefront_menus_v1). The long window keeps that wait rare on a quiet shop. A failed build is never kept. The Supabase address, the anon key and
// the sign-in switch are not part of the kept answer: every response gets the Worker's current ones.
import { createClient } from '@supabase/supabase-js';
import { aboveTheFoldImages, loadCatalogData, STOREFRONT_AGE_HEADER, STOREFRONT_FRESH_MS, STOREFRONT_PATH, STOREFRONT_VERSION, type CatalogTenant, type Storefront, type StorefrontConfig } from './storefront';
import { loadShopInfo } from './shopInfo';
import { loadOrderAcceptance } from './orderAcceptance';
import { photoAddresses } from './productPhotos';
import { videoAddresses } from './productVideos';
import type { BrandRow } from './shopBrand';

export const STOREFRONT_EDGE_MS = 24 * 60 * 60 * 1000;
// A tenant slug as the shop's build names it (VITE_TENANT_SLUG).
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const AT_HEADER = 'x-storefront-at';

export type EdgeCache = { match(request: Request): Promise<Response | undefined>; put(request: Request, response: Response): Promise<void> };
export type WaitUntil = { waitUntil(promise: Promise<unknown>): void };
export type StorefrontEdgeConfig = { supabaseUrl: string; anonKey: string; authProviders: string[]; cache?: EdgeCache | null; ctx?: WaitUntil | null; now?: () => number };
// The kept answer: everything but the config.
type Kept = Omit<Storefront, 'config'>;
type Built = { kept: Kept } | { status: 404 | 503 };

const BRAND_COLUMNS = 'logo_url, logo_path';
async function findTenant(supabase: any, by: { slug: string } | { domain: string }) {
  const column = 'slug' in by ? 'slug' : 'domain', value = 'slug' in by ? by.slug : by.domain;
  const row = (columns: string) => supabase.from('tenants').select(columns).eq(column, value).eq('is_active', true).maybeSingle();
  // Before the shop-theme migration (202611021201) the column is missing (42703): the business keeps the default look.
  let result = await row(`id, name, currency, domain, ${BRAND_COLUMNS}, shop_theme`);
  if (result.error?.code === '42703') result = await row(`id, name, currency, domain, ${BRAND_COLUMNS}`);
  return result as { data: Record<string, any> | null; error: { message?: string } | null };
}

export async function buildStorefront(config: Pick<StorefrontEdgeConfig, 'supabaseUrl' | 'anonKey'>, by: { slug: string } | { domain: string }, now: number): Promise<Built> {
  // Untyped like the shop's own client (no generated database types).
  const supabase: any = createClient(config.supabaseUrl, config.anonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, init) },
  });
  const tenantResult = await findTenant(supabase, by);
  if (tenantResult.error) return { status: 503 };
  const row = tenantResult.data;
  if (!row || typeof row.id !== 'string') return { status: 404 };
  const tenant: CatalogTenant = { id: row.id, name: row.name, currency: row.currency, domain: row.domain ?? null };
  const brand: BrandRow = { name: row.name, logo_url: row.logo_url ?? null, logo_path: row.logo_path ?? null, shop_theme: row.shop_theme ?? null };
  const [catalog, tracking, acceptance, shopInfo] = await Promise.all([
    loadCatalogData(supabase, tenant.id),
    supabase.rpc('get_shop_tracking_config_v1', { p_tenant_id: tenant.id }),
    loadOrderAcceptance(supabase, tenant.id).catch(() => null),
    loadShopInfo(supabase, tenant.id),
  ]);
  // Without its catalog or its tracking configuration (the consent banner depends on it) nothing is kept: the shop
  // then loads the way it always did.
  if ('error' in catalog || tracking.error) return { status: 503 };
  const preload = aboveTheFoldImages(catalog.data, { photo: photoAddresses(supabase), video: videoAddresses(supabase) });
  return { kept: { v: STOREFRONT_VERSION, generatedAt: now, tenant, brand, tracking: tracking.data ?? null, acceptance, shopInfo, catalog: catalog.data, preload } };
}

function answer(kept: Kept, storefrontConfig: StorefrontConfig, ageMs: number, head: boolean) {
  const body: Storefront = { ...kept, config: storefrontConfig };
  return new Response(head ? null : JSON.stringify(body), { headers: {
    'content-type': 'application/json; charset=utf-8',
    // The browser keeps its own copy (localStorage) and always asks again; the edge cache is the Worker's.
    'cache-control': 'no-store',
    [STOREFRONT_AGE_HEADER]: String(Math.max(0, Math.round(ageMs))),
  } });
}
const failure = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

// One background build per answer and Worker instance, however many visitors get the old one meanwhile.
const refreshing = new Map<string, Promise<unknown>>();

export async function storefrontResponse(req: Request, config: StorefrontEdgeConfig): Promise<{ response: Response; tenantId?: string }> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return { response: failure(405, 'method_not_allowed') };
  const url = new URL(req.url);
  const slug = url.searchParams.get('slug');
  if (slug !== null && !SLUG.test(slug)) return { response: failure(400, 'invalid_slug') };
  const by = slug !== null ? { slug } : { domain: url.hostname };
  const now = config.now ?? Date.now;
  const head = req.method === 'HEAD';
  const storefrontConfig: StorefrontConfig = { supabaseUrl: config.supabaseUrl, supabaseAnonKey: config.anonKey, authProviders: config.authProviders };
  const key = new Request(`${url.origin}${STOREFRONT_PATH}?${slug !== null ? `slug=${encodeURIComponent(slug)}` : 'host'}`);

  const keep = async (kept: Kept) => {
    await config.cache?.put(key, new Response(JSON.stringify(kept), { headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': `public, max-age=${STOREFRONT_EDGE_MS / 1000}`,
      [AT_HEADER]: String(kept.generatedAt),
    } })).catch(() => {});
  };
  const cached = await config.cache?.match(key).catch(() => undefined);
  const at = Number(cached?.headers.get(AT_HEADER));
  if (cached && Number.isFinite(at)) {
    const kept = await cached.json().catch(() => null) as Kept | null;
    const age = now() - at;
    if (kept?.v === STOREFRONT_VERSION && age <= STOREFRONT_EDGE_MS) {
      if (age > STOREFRONT_FRESH_MS && !refreshing.has(key.url)) {
        const refresh = buildStorefront(config, by, now()).then(built => 'kept' in built ? keep(built.kept) : undefined)
          .catch(() => {}).finally(() => refreshing.delete(key.url));
        refreshing.set(key.url, refresh);
        config.ctx?.waitUntil(refresh);
      }
      return { response: answer(kept, storefrontConfig, age, head), tenantId: kept.tenant?.id };
    }
  }
  const built = await buildStorefront(config, by, now());
  if (!('kept' in built)) return { response: failure(built.status, built.status === 404 ? 'tenant_not_found' : 'storefront_unavailable') };
  const stored = keep(built.kept);
  if (config.ctx) config.ctx.waitUntil(stored); else await stored;
  return { response: answer(built.kept, storefrontConfig, 0, head), tenantId: built.kept.tenant.id };
}
