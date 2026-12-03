// The shop's start data in one answer (docs/SHOP_LADEZEIT.md): the Supabase address and key, the business's name, logo
// and design, its tracking configuration, the order acceptance, the header info and the catalog (categories, products,
// menus). The ordering Worker builds it with the anon key, keeps it at Cloudflare's edge for a short while and answers
// GET /api/storefront; index.html asks for it while the app's code is still loading, and the shop renders the products
// from it without the loading state. A returning visitor's browser keeps the last answer (localStorage) and the shop
// renders from that at once while it asks again. Everything here is public storefront data, the same rows the shop
// reads with the anon key. Prices and availability are only shown from it: the cart quote and the order RPC price
// every line on the server, and a stale answer is replaced by fresh rows a moment after the first paint.
//
// Shared by the Worker (worker.ts) and the shop (main.tsx, OrderingApp.tsx): no DOM, no Supabase client of its own.
import { catalogSections, loadCatalogMenus, type StorefrontMenu } from './shopMenus';
import { CARD_SIZES, PRODUCT_PHOTO_COLUMNS, ROW_MEDIA, WIDE_MEDIA, photoSrcSet, productPhoto, type ProductPhoto } from './productPhotos';
import { PRODUCT_VIDEO_COLUMNS, productVideo, type ProductVideo } from './productVideos';
import type { ShopInfo } from './shopInfo';
import type { BrandRow } from './shopBrand';
import type { OrderAcceptanceStatus } from './orderAcceptance';

export type CatalogTenant = { id: string; name: string; currency: string; domain: string | null };
export type CatalogCategory = { id: string; name: string; slug: string; sort_order: number };
export type CatalogProduct = { id: string; category_id: string | null; name: string; description: string | null; price_cents: number; selling_price_gross_cents: number | null; deposit_cents?: number | null; tax_rate?: number | string | null; image_url: string | null; sort_order: number; image_wide_path?: string | null; image_small_path?: string | null; video_path?: string | null; video_poster_path?: string | null; coming_soon?: boolean | null; available_from?: string | null };
export type CatalogData = { categories: CatalogCategory[]; products: CatalogProduct[]; menus: StorefrontMenu[] };

type Supabase = any;

// The shop's products with their photo columns and "Bald verfügbar"; before the coming-soon (202611032001) or the photo
// migration (202610311301) is in, without them. Pfand (deposit_cents, migration 202611032301): before that migration the
// products load without it. Sold-out and switched-off products are not loaded.
async function loadProducts(supabase: Supabase, tenantId: string) {
  const query = (columns: string) => supabase.from('products').select(columns).eq('tenant_id', tenantId).eq('is_available', true).eq('is_sold_out', false).order('sort_order').order('name');
  const base = 'id, category_id, name, description, price_cents, selling_price_gross_cents, tax_rate, image_url, sort_order';
  let deposit = ', deposit_cents';
  const run = async (columns: string) => {
    const result = await query(`${base}${deposit}${columns}`);
    if (deposit && result.error?.code === '42703' && /deposit_cents/.test(String(result.error.message ?? ''))) { deposit = ''; return query(`${base}${columns}`); }
    return result;
  };
  const withSoon = await run(`, ${PRODUCT_PHOTO_COLUMNS}, ${PRODUCT_VIDEO_COLUMNS}, coming_soon, available_from`);
  if (withSoon.error?.code !== '42703') return withSoon;
  const withVideo = await run(`, ${PRODUCT_PHOTO_COLUMNS}, ${PRODUCT_VIDEO_COLUMNS}`);
  if (withVideo.error?.code !== '42703') return withVideo;
  const result = await run(`, ${PRODUCT_PHOTO_COLUMNS}`);
  return result.error?.code === '42703' ? run('') : result;
}

// The catalog of one business: its active categories, its orderable products (a menu product only with its menu
// config, shopMenus.ts) and its menus. Any failed read fails the catalog, as the shop shows no half catalog.
export async function loadCatalogData(supabase: Supabase, tenantId: string): Promise<{ data: CatalogData } | { error: string }> {
  const [categoryResult, productResult, menuResult] = await Promise.all([
    supabase.from('categories').select('id, name, slug, sort_order').eq('tenant_id', tenantId).eq('is_active', true).order('sort_order').order('name'),
    loadProducts(supabase, tenantId),
    loadCatalogMenus(supabase, tenantId).catch((e: Error) => e),
  ]);
  if (menuResult instanceof Error) return { error: menuResult.message };
  const error = productResult.error?.message ?? categoryResult.error?.message;
  if (error) return { error: String(error) };
  const products = ((productResult.data ?? []) as CatalogProduct[]).filter(p => !menuResult.hiddenIds.has(p.id));
  return { data: { categories: (categoryResult.data ?? []) as CatalogCategory[], products, menus: menuResult.menus } };
}

// The image a card shows: the product photo from the media library (productPhotos.ts, docs/PRODUKTFOTOS.md) with both
// crops for srcset, else the image address the restaurant set, else the poster of its video (productVideos.ts,
// docs/PRODUKTVIDEOS.md), else none: a picture of the product always comes before the video's still frame.
export type ShownImage = { src: string; photo: ProductPhoto | null };
export function shownImage(product: CatalogProduct, photo: ProductPhoto | null, video: ProductVideo | null, large = false): ShownImage | null {
  if (photo) return { src: large ? photo.wide : photo.small, photo };
  const url = product.image_url?.trim(); if (url) return { src: url, photo: null };
  return video ? { src: video.poster, photo: null } : null;
}
// Toppings and sauces are mini cards without an image: a large photo of "Butter 0,50 €" helps nobody.
export function isMiniSection(name: string) { return /topping|sauce|soße|sosse|dip/i.test(name); }

// The pictures the first screen of the shop shows: the first two cards of the first section (on a phone the menu tiles
// and a product grid two per row). index.html preloads them as soon as the answer
// is in, before the app has rendered; a library photo with its srcset, so the browser fetches the copy the card uses.
// media: only where it holds (a menu banner: the card crop on a phone, the carousel crop elsewhere); lead: the first
// screen's very first picture where index.html would not see it as the first entry (high fetch priority).
export type PreloadImage = { href: string; srcset?: string; sizes?: string; media?: string; lead?: boolean };
export const PRELOAD_IMAGES = 2;
type PublicUrls = { photo?: (path: string) => string; video?: (path: string) => string };
export function aboveTheFoldImages(catalog: CatalogData, urls: PublicUrls): PreloadImage[] {
  const menuIds = new Set(catalog.menus.map(m => m.productId));
  const first = catalogSections(catalog.categories, catalog.products, menuIds).find(s => s.products.length > 0);
  if (!first || (!first.menus && isMiniSection(first.name))) return [];
  return first.products.slice(0, PRELOAD_IMAGES).flatMap((product): PreloadImage[] => {
    const banner = first.menus ? catalog.menus.find(m => m.productId === product.id)?.banner : null;
    if (banner) return [{ href: banner.card, media: ROW_MEDIA }, { href: banner.carousel, media: WIDE_MEDIA, ...(product === first.products[0] ? { lead: true } : {}) }];
    const image = shownImage(product, productPhoto(product, urls.photo), productVideo(product, urls.video));
    if (!image) return [];
    return image.photo ? [{ href: image.src, srcset: photoSrcSet(image.photo), sizes: CARD_SIZES }] : [{ href: image.src }];
  });
}

// ---------------------------------------------------------------------------------------------
// The answer of GET /api/storefront.
// ---------------------------------------------------------------------------------------------
export const STOREFRONT_PATH = '/api/storefront';
export const STOREFRONT_VERSION = 1;
// The Worker sends the answer's age (ms since it was built) in this header. Up to STOREFRONT_FRESH_MS the shop takes it
// as current; an older one (the edge serves it while it builds a new one) is shown and then replaced by fresh rows.
export const STOREFRONT_AGE_HEADER = 'x-storefront-age';
export const STOREFRONT_FRESH_MS = 30_000;
export type StorefrontConfig = { supabaseUrl: string; supabaseAnonKey: string; authProviders: string[] };
export type Storefront = {
  v: typeof STOREFRONT_VERSION;
  generatedAt: number;
  config: StorefrontConfig;
  tenant: CatalogTenant;
  brand: BrandRow;
  // get_shop_tracking_config_v1 as the database answers it; consent.ts checks it (parseTrackingConfig).
  tracking: unknown;
  // get_order_acceptance_status_v1; used only from a current answer (open or closed changes by the minute).
  acceptance: OrderAcceptanceStatus | null;
  shopInfo: ShopInfo;
  catalog: CatalogData;
  preload: PreloadImage[];
};

const isObject = (v: unknown): v is Record<string, any> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
// A storefront answer of this version with the parts the shop renders from; anything else is no answer (the shop
// then loads the way it always did).
export function parseStorefront(raw: unknown): Storefront | null {
  if (!isObject(raw) || raw.v !== STOREFRONT_VERSION || !Number.isFinite(raw.generatedAt)) return null;
  const { config, tenant, catalog } = raw;
  if (!isObject(config) || !isText(config.supabaseUrl) || !isText(config.supabaseAnonKey) || !Array.isArray(config.authProviders)) return null;
  if (!isObject(tenant) || !isText(tenant.id) || typeof tenant.name !== 'string' || !isText(tenant.currency)) return null;
  if (!isObject(catalog) || !Array.isArray(catalog.categories) || !Array.isArray(catalog.products) || !Array.isArray(catalog.menus)) return null;
  if (!isObject(raw.brand) || !isObject(raw.shopInfo) || !Array.isArray(raw.shopInfo.hours)) return null;
  return {
    ...(raw as Storefront),
    acceptance: isObject(raw.acceptance) ? raw.acceptance as OrderAcceptanceStatus : null,
    preload: Array.isArray(raw.preload) ? raw.preload.filter((p: any) => isObject(p) && isText(p.href)) : [],
  };
}

// How long a first visit waits for this visit's answer before the shop loads the way it always did.
export const STOREFRONT_WAIT_MS = 6000;
// This visit's answer: the storefront, its age when the Worker sent it and when it arrived (the browser's clock is
// never compared with the server's). index.html hands the body and the age header to the app (window.__storefront).
export type StorefrontAnswer = { data: Storefront; ageMs: number; receivedAt: number };
export type EarlyStorefront = { data: unknown; age: string | null } | null;
export const isCurrent = (answer: StorefrontAnswer, now = Date.now()) => answer.ageMs + Math.max(0, now - answer.receivedAt) <= STOREFRONT_FRESH_MS;
export function storefrontAnswer(raw: unknown, ageHeader: string | null, receivedAt = Date.now()): StorefrontAnswer | null {
  const data = parseStorefront(raw);
  const age = ageHeader === null || ageHeader === '' ? NaN : Number(ageHeader);
  return data ? { data, ageMs: Number.isFinite(age) && age >= 0 ? age : Infinity, receivedAt } : null;
}
// The order acceptance to show before the live check (watchOrderAcceptance) answers: a current answer's as it is; from
// an older one or the browser's copy only "closed" or "paused" while the time it named for orders again is still ahead
// (it most likely still holds, and the notice then does not push the menu down a moment later). Never "open" from it.
export function initialAcceptance(storefront: Storefront | null, current: boolean, now = Date.now()): OrderAcceptanceStatus | null {
  const status = storefront?.acceptance ?? null;
  if (!status || current) return status;
  const until = Date.parse((status.state === 'paused' ? status.paused_until ?? status.next_opening_at : status.next_opening_at) ?? '');
  return status.accepting_orders === false && Number.isFinite(until) && until > now ? status : null;
}
// The address index.html and the shop ask: a build for one restaurant (VITE_TENANT_SLUG, tenantFetch.ts) by its slug,
// otherwise the business whose shop domain the page's host is.
export const storefrontUrl = (slug?: string | null) => slug ? `${STOREFRONT_PATH}?slug=${encodeURIComponent(slug)}` : STOREFRONT_PATH;

// ---------------------------------------------------------------------------------------------
// The browser's copy of the last answer (localStorage, listed in STORAGE_INVENTORY, legal.ts).
// ---------------------------------------------------------------------------------------------
export const STOREFRONT_STORAGE_KEY = 'koefteman.ordering.storefront.v1';
type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
// scope: the slug or the host the answer belongs to, so a copy never shows on another shop.
export function readStoredStorefront(storage: StorageLike | null, scope: string): Storefront | null {
  try {
    const saved = JSON.parse(storage?.getItem(STOREFRONT_STORAGE_KEY) ?? 'null');
    return isObject(saved) && saved.scope === scope ? parseStorefront(saved.data) : null;
  } catch { return null; }
}
export function saveStorefront(storage: StorageLike | null, scope: string, data: Storefront) {
  try { storage?.setItem(STOREFRONT_STORAGE_KEY, JSON.stringify({ scope, data })); } catch { /* full or private mode: the next visit loads as usual */ }
}

// How the shop starts its catalog view (OrderingApp): the storefront it renders first; answer when that is this
// visit's answer (current while young enough), and, when it is the browser's copy, the answer still on its way (next).
export type StorefrontStart = { storefront: Storefront; answer: StorefrontAnswer | null; next: Promise<StorefrontAnswer | null> | null };
