// The Theke's assortment (docs/THEKE.md "Sortiment laden"): loaded once, kept in memory and in this browser's
// localStorage per restaurant, shown at once on every later opening (view switch, reload, kitchen tab), and refreshed in
// the background (stale-while-revalidate). The rows are the same public catalogue the shop shows; the order RPC
// (create_counter_order_v1) prices and checks every line on the server again, so a stale copy can never sell at a wrong
// price, it can only be refused. Tile pictures are small variants from Supabase Storage's image transformation of the
// same files (no other service). Pure helpers with injected storage and clock, so the rules stay testable.
import type { CounterCategory, CounterProduct, CounterTileImage } from './counterModel';
import { BANNER_BUCKET } from './menuBanner';
import { PHOTO_BUCKET } from './productImage';

// The rows as the RPCs return them; menus stay raw (Counter parses them with parseMenuConfig/menuBannerCard).
// offer: the menu's price, its single prices and the saving as the server computes them (menu_offer), as the shop shows them.
export type ThekeMenuRow = { productId: string; config: unknown; banner: unknown; offer?: unknown };
export type ThekeCatalogRows = { categories: CounterCategory[]; products: CounterProduct[]; menus: ThekeMenuRow[] };
// A product's option config (get_product_options_v1, raw) and when it was read.
export type ThekeOptionEntry = { config: unknown; at: number };
export type ThekeCatalog = ThekeCatalogRows & { savedAt: number; options: Record<string, ThekeOptionEntry> };
// Rows as fetchThekeCatalog resolves them: with the generation (see clearThekeCatalogs) the read started in.
export type ThekeFetchedRows = ThekeCatalogRows & { generation: number };

type KeyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { readonly length?: number; key?(index: number): string | null };

export const CATALOG_STORAGE_PREFIX = 'koefteman.theke.catalog.v1.';
export const catalogStorageKey = (tenantId: string) => `${CATALOG_STORAGE_PREFIX}${tenantId}`;
// A product's option config younger than this opens its sheet without a request; older ones are read first (as before).
// The kept configs show the tile hints ("Sauce wählen") at once.
export const OPTION_FRESH_MS = 2 * 60_000;
// A copy older than this is not shown (the Theke waits for the database as on a first opening).
export const CATALOG_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

const memory = new Map<string, ThekeCatalog>();
const inflight = new Map<string, Promise<ThekeFetchedRows>>();
// Goes up with every clearThekeCatalogs(): a read started before a sign-out keeps nothing after it.
let generation = 0;
export const thekeGeneration = () => generation;

function browserStorage(): KeyStorage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
// A kept copy as JSON.parse returned it, or null when it is not one (the kiosk's copy, kioskCache.ts, has the same shape).
export function parseCatalog(raw: unknown): ThekeCatalog | null {
  if (!isObject(raw) || typeof raw.savedAt !== 'number' || !Number.isFinite(raw.savedAt)) return null;
  if (!Array.isArray(raw.categories) || !Array.isArray(raw.products) || !Array.isArray(raw.menus)) return null;
  if (!raw.categories.every(c => isObject(c) && typeof c.id === 'string' && typeof c.name === 'string')) return null;
  if (!raw.products.every(p => isObject(p) && typeof p.id === 'string' && typeof p.name === 'string')) return null;
  if (!raw.menus.every(m => isObject(m) && typeof m.productId === 'string')) return null;
  const options: Record<string, ThekeOptionEntry> = {};
  if (isObject(raw.options)) for (const [id, e] of Object.entries(raw.options)) {
    if (isObject(e) && typeof e.at === 'number' && Number.isFinite(e.at)) options[id] = { config: e.config, at: e.at };
  }
  return {
    savedAt: raw.savedAt, categories: raw.categories as CounterCategory[], products: raw.products as CounterProduct[],
    menus: raw.menus as ThekeMenuRow[], options,
  };
}

function persist(tenantId: string, catalog: ThekeCatalog, storage: KeyStorage | null) {
  memory.set(tenantId, catalog);
  try { storage?.setItem(catalogStorageKey(tenantId), JSON.stringify(catalog)); } catch { /* full or blocked: memory only */ }
}

// The kept copy of a restaurant's catalogue (memory first, then the browser), or null: none, malformed or too old.
export function readThekeCatalog(tenantId: string, now = Date.now(), storage: KeyStorage | null = browserStorage()): ThekeCatalog | null {
  let catalog = memory.get(tenantId) ?? null;
  if (!catalog) {
    try {
      const text = storage?.getItem(catalogStorageKey(tenantId));
      catalog = text ? parseCatalog(JSON.parse(text)) : null;
    } catch { catalog = null; }
    if (catalog) memory.set(tenantId, catalog);
  }
  if (catalog && now - catalog.savedAt > CATALOG_MAX_AGE_MS) return null;
  return catalog;
}

// Keeps freshly read rows; option configs of products that are still there stay, the others are dropped.
export function writeThekeCatalog(tenantId: string, fetched: ThekeCatalogRows & { generation?: number }, now = Date.now(), storage: KeyStorage | null = browserStorage()): ThekeCatalog | null {
  const { generation: started = generation, ...rows } = fetched;
  if (started !== generation) return null;
  const before = readThekeCatalog(tenantId, now, storage);
  const ids = new Set(rows.products.map(p => p.id));
  const options = Object.fromEntries(Object.entries(before?.options ?? {}).filter(([id]) => ids.has(id)));
  const catalog: ThekeCatalog = { ...rows, savedAt: now, options };
  persist(tenantId, catalog, storage);
  return catalog;
}

// Keeps freshly read option configs (product id → raw config).
// Configs read in an earlier generation (started before a sign-out) are not kept.
export function writeThekeOptions(tenantId: string, configs: Record<string, unknown>, now = Date.now(), storage: KeyStorage | null = browserStorage(), started = generation) {
  if (started !== generation) return;
  const catalog = readThekeCatalog(tenantId, now, storage);
  if (!catalog) return;
  const options = { ...catalog.options };
  for (const [id, config] of Object.entries(configs)) options[id] = { config, at: now };
  persist(tenantId, { ...catalog, options }, storage);
}

// Marks every kept option config as old (an order the server refused: the next opening of a product reads it again).
export function expireThekeOptions(tenantId: string, now = Date.now(), storage: KeyStorage | null = browserStorage()) {
  const catalog = readThekeCatalog(tenantId, now, storage);
  if (!catalog) return;
  persist(tenantId, { ...catalog, options: Object.fromEntries(Object.entries(catalog.options).map(([id, e]) => [id, { ...e, at: Math.min(e.at, now - OPTION_FRESH_MS) }])) }, storage);
}

// Fresh: read less than OPTION_FRESH_MS ago and not before since (the Theke trusts only what its current opening read,
// so a change saved in the admin shortly before opening the Theke is read again).
export const optionIsFresh = (entry: ThekeOptionEntry | undefined, now = Date.now(), since = 0) =>
  !!entry && entry.at >= since && now - entry.at < OPTION_FRESH_MS;

// Every kept catalogue of this browser goes (sign-out, another account on the same iPad).
export function clearThekeCatalogs(storage: KeyStorage | null = browserStorage()) {
  generation++;
  memory.clear();
  inflight.clear();
  if (!storage || typeof storage.key !== 'function' || typeof storage.length !== 'number') return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k?.startsWith(CATALOG_STORAGE_PREFIX)) keys.push(k); }
    for (const k of keys) storage.removeItem(k);
  } catch { /* blocked: nothing kept anyway */ }
}

// The three reads of the catalogue. Calls that overlap (a remount while a read runs) share one read.
type QueryResult = { data: any; error: { message?: string } | null };
export type CatalogDb = {
  from(table: string): any;
  rpc(name: string, args: Record<string, unknown>): PromiseLike<QueryResult>;
};
export const CATALOG_PRODUCT_COLUMNS = 'id,category_id,name,description,price_cents,selling_price_gross_cents,image_url,image_square_path,is_available,is_sold_out,coming_soon,available_from,archived_at,sort_order,tax_rate,deposit_cents';
// The self-service kiosk (docs/KIOSK.md) reads as anon, like the shop: the same columns without archived_at (not granted
// to anon; an archived product is never available, so anon does not see it anyway).
export const KIOSK_PRODUCT_COLUMNS = CATALOG_PRODUCT_COLUMNS.split(',').filter(c => c !== 'archived_at').join(',');
// onProducts: the product rows as soon as they are there (the menus take longer), for loading their pictures early;
// only the call that starts the read gets it.
export function fetchThekeCatalog(db: CatalogDb, tenantId: string, productColumns: string = CATALOG_PRODUCT_COLUMNS,
  onProducts?: (products: CounterProduct[]) => void): Promise<ThekeFetchedRows> {
  const key = `${tenantId}|${productColumns}`;
  const running = inflight.get(key);
  if (running) return running;
  const started = generation;
  const run = (async () => {
    const productRead = Promise.resolve(db.from('products').select(productColumns).eq('tenant_id', tenantId).order('sort_order').order('name') as PromiseLike<QueryResult>);
    if (onProducts) void productRead.then(r => { if (!r.error && Array.isArray(r.data)) try { onProducts((r.data as (CounterProduct & { archived_at?: string | null })[]).filter(x => !x.archived_at)); } catch { /* only a hint */ } }, () => {});
    const [c, p, m]: QueryResult[] = await Promise.all([
      db.from('categories').select('id,name,slug,sort_order').eq('tenant_id', tenantId).eq('is_active', true).order('sort_order').order('name'),
      productRead,
      db.rpc('get_storefront_menus_v1', { p_tenant_id: tenantId }),
    ]);
    if (c.error || p.error || m.error) throw new Error(c.error?.message || p.error?.message || m.error?.message || 'Katalog nicht geladen');
    const menus: ThekeMenuRow[] = (Array.isArray(m.data) ? m.data : [])
      .filter((row: unknown) => isObject(row) && typeof row.productId === 'string')
      .map((row: Record<string, unknown>) => ({ productId: row.productId as string, config: row.config ?? null, banner: row.banner ?? null, offer: row.offer ?? null }));
    // Archived products (docs/USTA_SORTIMENT.md) are not on the Theke; the database keeps them unorderable anyway.
    const products = ((p.data ?? []) as (CounterProduct & { archived_at?: string | null })[]).filter(x => !x.archived_at);
    return { categories: (c.data ?? []) as CounterCategory[], products, menus, generation: started };
  })();
  inflight.set(key, run);
  const clear = () => { if (inflight.get(key) === run) inflight.delete(key); };
  run.then(clear, clear);
  return run;
}

// Same rows as before (a refresh that changed nothing does not re-render the Theke).
export const sameCatalogRows = (a: ThekeCatalogRows | null, b: ThekeCatalogRows) =>
  !!a && JSON.stringify([a.categories, a.products, a.menus]) === JSON.stringify([b.categories, b.products, b.menus]);

// ---------------------------------------------------------------------------------------------
// Small pictures: Supabase Storage renders a variant of the stored file (render/image, cached by its CDN for a year)
// instead of the 800 px square / 1200 x 900 banner card. Both sides are always given: with the width alone Storage keeps
// the full height and crops. An image address the restaurant typed (image_url) is shown as it is.
// ---------------------------------------------------------------------------------------------
// Tile: up to ~200 CSS px wide on the iPad (2x screen); thumb: the 40 px category picture and the 48 px menu chips.
export const TILE_IMAGE_SIZE = { photo: { width: 400, height: 400 }, banner: { width: 400, height: 300 } } as const;
export const THUMB_IMAGE_SIZE = { photo: { width: 120, height: 120 }, banner: { width: 160, height: 120 } } as const;
export const IMAGE_QUALITY = 75;
// wide: a menu banner's 16:9 carousel crop whole (the kiosk's menu cards and its dialog), as the shop shows it.
export const WIDE_IMAGE_SIZE = { width: 800, height: 450 } as const;
export type ImageVariant = 'tile' | 'thumb' | 'wide';
type Transform = { width: number; height: number; resize: 'cover'; quality: number };
export type PublicUrlDb = { storage: { from(bucket: string): { getPublicUrl(path: string, options?: { transform?: Transform }): { data: { publicUrl: string } } } } };
// The picture's small variant and the stored file as the fallback (a refused transformation shows the original).
export type ThekeImageSrc = { src: string; fallback: string };
export function thekeImageSrc(db: PublicUrlDb, image: CounterTileImage, variant: ImageVariant): ThekeImageSrc | null {
  if (!image) return null;
  if (image.kind === 'url') return { src: image.url, fallback: image.url };
  const bucket = db.storage.from(image.kind === 'banner' ? BANNER_BUCKET : PHOTO_BUCKET);
  const size = variant === 'wide' ? WIDE_IMAGE_SIZE : (variant === 'tile' ? TILE_IMAGE_SIZE : THUMB_IMAGE_SIZE)[image.kind];
  return {
    src: bucket.getPublicUrl(image.path, { transform: { ...size, resize: 'cover', quality: IMAGE_QUALITY } }).data.publicUrl,
    fallback: bucket.getPublicUrl(image.path).data.publicUrl,
  };
}
