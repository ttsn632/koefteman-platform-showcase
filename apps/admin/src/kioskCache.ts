// The kiosk's kept copies (docs/KIOSK.md "Schnell starten"): the Supabase address (/api/config), what the kiosk is
// (get_kiosk_v1: business, name, card ready), the assortment (the same public catalogue the shop shows, read as in
// thekeCatalog.ts) and its allergen information (the line under an option's name), in this browser's localStorage.
// Every start shows them at once and reads them again in the background (stale-while-revalidate), so "Einen Moment"
// shows only on the very first start. The copy is only for showing: the database prices and checks every
// order again (place_kiosk_order_v1, kiosk_claim_checkout_v1) and refuses a changed price or an unavailable product;
// the kiosk then reads the assortment again. No personal or order data. Pure helpers with injected storage and clock.
import { CATALOG_MAX_AGE_MS, parseCatalog, type ThekeCatalogRows } from './thekeCatalog';
import { parseKioskView, type KioskView } from './kioskModel';
import { normalizeStorefrontFoodInfo, type StorefrontFoodInfo } from '@koefteman/orders/food';

type KeyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { readonly length?: number; key?(index: number): string | null };

export const KIOSK_CACHE_PREFIX = 'koefteman.kiosk.';
export const KIOSK_VIEW_STORAGE = `${KIOSK_CACHE_PREFIX}view.v1`;
export const KIOSK_CONFIG_STORAGE = `${KIOSK_CACHE_PREFIX}config.v1`;
export const kioskCatalogKey = (tenantId: string) => `${KIOSK_CACHE_PREFIX}catalog.v1.${tenantId}`;
export const kioskFoodKey = (tenantId: string) => `${KIOSK_CACHE_PREFIX}food.v1.${tenantId}`;

function browserStorage(): KeyStorage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}
function readJson(storage: KeyStorage | null, key: string): unknown {
  try { const text = storage?.getItem(key); return text ? JSON.parse(text) : null; } catch { return null; }
}
function writeJson(storage: KeyStorage | null, key: string, value: unknown) {
  try { storage?.setItem(key, JSON.stringify(value)); } catch { /* full or blocked: not kept */ }
}

// The copy belongs to one pairing: it carries the first characters of the kiosk token (not the token).
const tokenTag = (token: string) => token.slice(0, 12);

// The kept kiosk of this pairing, or null.
export function readKioskView(token: string, storage: KeyStorage | null = browserStorage()): KioskView | null {
  const raw = readJson(storage, KIOSK_VIEW_STORAGE) as { tag?: unknown; view?: unknown } | null;
  return raw && typeof raw === 'object' && raw.tag === tokenTag(token) ? parseKioskView(raw.view) : null;
}
export function writeKioskView(token: string, view: KioskView, storage: KeyStorage | null = browserStorage()) {
  writeJson(storage, KIOSK_VIEW_STORAGE, { tag: tokenTag(token), view });
}

// The Supabase address and public anon key from the Worker's /api/config (kioskMain.tsx), so a start does not wait for
// it; the page reads /api/config again in the background and takes a changed answer at once.
export type KioskRestConfig = { supabaseUrl: string; anonKey: string };
export function readKioskConfig(storage: KeyStorage | null = browserStorage()): KioskRestConfig | null {
  const raw = readJson(storage, KIOSK_CONFIG_STORAGE) as { supabaseUrl?: unknown; anonKey?: unknown } | null;
  return raw && typeof raw === 'object' && typeof raw.supabaseUrl === 'string' && /^https?:\/\//.test(raw.supabaseUrl)
    && typeof raw.anonKey === 'string' && raw.anonKey ? { supabaseUrl: raw.supabaseUrl, anonKey: raw.anonKey } : null;
}
export function writeKioskConfig(config: KioskRestConfig, storage: KeyStorage | null = browserStorage()) {
  writeJson(storage, KIOSK_CONFIG_STORAGE, { supabaseUrl: config.supabaseUrl, anonKey: config.anonKey });
}

export type KioskCatalogCopy = ThekeCatalogRows & { savedAt: number };
// The kept assortment of a business, or null: none, malformed or older than 7 days.
export function readKioskCatalog(tenantId: string, now = Date.now(), storage: KeyStorage | null = browserStorage()): KioskCatalogCopy | null {
  const catalog = parseCatalog(readJson(storage, kioskCatalogKey(tenantId)));
  if (!catalog || now - catalog.savedAt > CATALOG_MAX_AGE_MS) return null;
  return { categories: catalog.categories, products: catalog.products, menus: catalog.menus, savedAt: catalog.savedAt };
}
export function writeKioskCatalog(tenantId: string, rows: ThekeCatalogRows, now = Date.now(), storage: KeyStorage | null = browserStorage()) {
  writeJson(storage, kioskCatalogKey(tenantId), { categories: rows.categories, products: rows.products, menus: rows.menus, savedAt: now });
}

// The kept allergen information of a business (get_storefront_food_info_v1, public like the shop's), or null: none,
// malformed or older than 7 days. Only for the line under an option's name; nothing is decided by it.
export function readKioskFood(tenantId: string, now = Date.now(), storage: KeyStorage | null = browserStorage()): StorefrontFoodInfo | null {
  const raw = readJson(storage, kioskFoodKey(tenantId)) as { info?: unknown; savedAt?: unknown } | null;
  if (!raw || typeof raw !== 'object' || typeof raw.savedAt !== 'number' || now - raw.savedAt > CATALOG_MAX_AGE_MS) return null;
  return normalizeStorefrontFoodInfo(raw.info);
}
export function writeKioskFood(tenantId: string, info: StorefrontFoodInfo, now = Date.now(), storage: KeyStorage | null = browserStorage()) {
  writeJson(storage, kioskFoodKey(tenantId), { info, savedAt: now });
}

// Every kept copy goes (the kiosk was disconnected; a new pairing starts empty). The token is removed by the page.
export function clearKioskCache(storage: KeyStorage | null = browserStorage()) {
  if (!storage || typeof storage.key !== 'function' || typeof storage.length !== 'number') return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k?.startsWith(KIOSK_CACHE_PREFIX)) keys.push(k); }
    for (const k of keys) storage.removeItem(k);
  } catch { /* blocked: nothing kept anyway */ }
}

// Pictures loaded ahead into the browser's cache (the tiles of the order screen while the start screen shows), each
// once per page, at most `limit` new ones per call.
const preloaded = new Set<string>();
export function preloadImages(urls: readonly string[], limit = 120) {
  if (typeof Image === 'undefined') return;
  let started = 0;
  for (const url of urls) {
    if (started >= limit) return;
    if (!url || preloaded.has(url)) continue;
    preloaded.add(url);
    started++;
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
  }
}
