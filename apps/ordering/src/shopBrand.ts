// The business's look in its shop (docs/SHOP_DESIGN.md, migration 202611021201_shop_theme.sql): its name (page title,
// logo text), its logo (the same one the admin shows, docs/MANDANTEN_LOGO.md) and its design preset. Read once from the
// public storefront row of the business whose shop domain this host is, before the shop renders.
//
// Presets are defined in code (themes/*.css): 'papier' is Köfteman's look and the default, 'mint' is white and rounded.
// The preset is set on <html data-shop-theme>. The last preset of this host is kept in localStorage and set again as
// the first thing on the next visit, so a returning visitor never sees the other look before the row arrives.
export const SHOP_THEMES = ['papier', 'mint'] as const;
export type ShopTheme = typeof SHOP_THEMES[number];
export const DEFAULT_SHOP_THEME: ShopTheme = 'papier';
export const isShopTheme = (value: unknown): value is ShopTheme => (SHOP_THEMES as readonly unknown[]).includes(value);

export type ShopBrand = { name: string; logoSrc: string | null; theme: ShopTheme };
export type BrandRow = { name?: string | null; logo_url?: string | null; logo_path?: string | null; shop_theme?: string | null };

// The uploaded logo lives in a private bucket; the shop Worker serves the current one of this host at /brand/logo
// (packages/branding/src/logo.ts). The file's uuid versions the address, so a new logo is a new address.
export const LOGO_ROUTE = '/brand/logo'; // = LOGO_ROUTE of packages/branding/src/logo.ts (tests/shop-brand.test.mjs)
export function logoSource(row: BrandRow): string | null {
  if (row.logo_url) return row.logo_url;
  const file = row.logo_path?.split('/')[1];
  return file ? `${LOGO_ROUTE}?v=${encodeURIComponent(file.replace(/\.[a-z]+$/, ''))}` : null;
}

export function shopBrand(row: BrandRow): ShopBrand {
  return { name: row.name?.trim() || '', logoSrc: logoSource(row), theme: isShopTheme(row.shop_theme) ? row.shop_theme : DEFAULT_SHOP_THEME };
}

type Result = PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;
type Query = { eq(column: string, value: unknown): Query; maybeSingle(): Result };
type Client = { from(table: string): { select(columns: string): Query } };

// The storefront row of this host. Before the migration is applied the shop_theme column is missing (42703): the shop
// then keeps name and logo with the default look instead of failing. null when there is no such business or the call failed.
export async function loadShopBrand(supabase: Client, hostname: string): Promise<ShopBrand | null> {
  const row = (columns: string) => supabase.from('tenants').select(columns).eq('domain', hostname).eq('is_active', true).maybeSingle();
  try {
    let result = await row('name, logo_url, logo_path, shop_theme');
    if (result.error?.code === '42703') result = await row('name, logo_url, logo_path');
    return !result.error && result.data ? shopBrand(result.data as BrandRow) : null;
  } catch {
    return null;
  }
}

export const SHOP_THEME_KEY = 'koefteman.shopTheme';
type Storage = Pick<globalThis.Storage, 'setItem'>;

export function applyShopTheme(root: { dataset: DOMStringMap }, theme: ShopTheme, storage?: Storage | null) {
  root.dataset.shopTheme = theme;
  try { storage?.setItem(SHOP_THEME_KEY, theme); } catch { /* private mode: the preset still applies to this page */ }
}

// The browser tab: "<name> bestellen" on the shop's pages (pages of their own, e.g. the legal texts, set their own).
export const shopTitle = (name: string) => name ? `${name} bestellen` : 'Bestellen';

// The brand of this page, set once before the shop renders.
let current: ShopBrand = { name: '', logoSrc: null, theme: DEFAULT_SHOP_THEME };
export const currentShopBrand = () => current;
export function setShopBrand(brand: ShopBrand) { current = brand; }
