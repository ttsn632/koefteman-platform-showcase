// TV-Speisekarte (docs/TV_SPEISEKARTE.md, migration 202612021601_menu_board.sql): a TV in the dining room (30 or 40 inch,
// smart TV browser or Fire TV stick, kueche.koefteman.example/tv) shows the whole menu on one screen; nobody touches it.
// Owner 02.12.2026: "wir brauchen noch ein bildschirm für den innenraum wo 30 oder 40 zoll wo unsere speisekarte zu sehen
// ist", "mit produktbildern immer, alles muss zu sehen sein": every product on sale at once, each with its picture and
// price, no pages: the menus (their banner only), the food as photo tiles grouped by category, the drinks. The sizes
// follow the number of products so everything fits (foodPlan, menuColumn; the drinks are measured in MenuBoard.tsx).
// Pure rules of the TV page (its answers, what goes where, the columns), so they stay testable without a browser.
import { counterSections, menuBannerCard, menuOffer, productPriceCents, type CounterCategory, type CounterProduct, type CounterTileImage } from './counterModel';
import { isDrinkCategory } from './orderModel';
import { KIOSK_PRODUCT_COLUMNS, type ThekeMenuRow } from './thekeCatalog';
import { BANNER_BUCKET } from './menuBanner';
import { PHOTO_BUCKET } from './productImage';

export { MENU_BOARD_MANIFEST_PATH, MENU_BOARD_PATH, menuBoardManifestBody } from './menuBoardPaths';

// The TV's own token (the pairing), kept in the TV browser.
export const MENU_BOARD_TOKEN_STORAGE = 'koefteman-tv-token';
export const isBoardToken = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
// A pairing code the admin shows (6 digits); typed on the TV or given in the address (/tv?code=123456).
export const normalizeBoardCode = (input: string) => input.replace(/\D/g, '').slice(0, 6);

// The product columns the TV reads (as anon, like the shop and the kiosk).
export const BOARD_PRODUCT_COLUMNS = KIOSK_PRODUCT_COLUMNS;

// ---------------------------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------------------------
// The assortment every 20 seconds: a price changed or a product sold out in the admin is on the TV within that time.
export const BOARD_CATALOG_MS = 20_000;
// What the TV is (paired? its settings) every minute; a disconnected TV shows the pairing screen at the next read.
export const BOARD_STATE_MS = 60_000;
// Without a connection the TV keeps showing the last good menu and tries again after this pause.
export const BOARD_RETRY_MS = 10_000;

// ---------------------------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------------------------
export type BoardSettings = { hiddenCategoryIds: string[] };
export const DEFAULT_BOARD_SETTINGS: BoardSettings = { hiddenCategoryIds: [] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The settings as the database returns them (menu_board_settings_json); anything malformed falls back to the defaults.
export function parseBoardSettings(raw: unknown): BoardSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    hiddenCategoryIds: Array.isArray(r.hiddenCategoryIds)
      ? r.hiddenCategoryIds.filter((id): id is string => typeof id === 'string' && UUID.test(id)).slice(0, 200) : [],
  };
}

// shopDomain: the shop's address for "Auch online" in the head (null: none).
export type BoardView = { tenantId: string; tenantName: string; logoUrl: string | null; shopDomain: string | null; boardName: string; settings: BoardSettings };
// get_menu_board_v1's answer; null: no (or a disconnected) pairing.
export function parseBoardView(raw: unknown): BoardView | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.tenantId !== 'string' || !UUID.test(r.tenantId)) return null;
  return {
    tenantId: r.tenantId,
    tenantName: typeof r.tenantName === 'string' ? r.tenantName.trim() : '',
    logoUrl: typeof r.logoUrl === 'string' && /^https:\/\/[^\s"<>]+$/.test(r.logoUrl) && r.logoUrl.length <= 500 ? r.logoUrl : null,
    shopDomain: typeof r.shopDomain === 'string' && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(r.shopDomain) && r.shopDomain.length <= 253 ? r.shopDomain : null,
    boardName: typeof r.boardName === 'string' ? r.boardName : '',
    settings: parseBoardSettings(r.settings),
  };
}

export const BOARD_TEXTS = {
  pairTitle: 'TV-Speisekarte koppeln',
  pairHint: 'Im Admin unter Betrieb → TV-Speisekarte „Code erzeugen“ tippen und den Code hier eingeben (Fernbedienung: Zahlen, dann OK).',
  pairButton: 'Koppeln',
  pairBusy: 'Bitte warten …',
  pairInvalid: 'Der Code stimmt nicht oder ist abgelaufen. Bitte im Admin einen neuen Code erzeugen.',
  pairLocked: (seconds: number) => `Zu viele Versuche. Bitte in ${Math.max(1, Math.ceil(seconds / 60))} Min. erneut versuchen.`,
  pairUnavailable: 'Gerade keine Verbindung. Bitte gleich noch einmal versuchen.',
  loading: 'Die Speisekarte wird geladen …',
  empty: 'Gerade ist nichts auf der Karte.',
  offline: 'Offline · letzter Stand',
  menus: 'Menüs',
  food: 'Speisen',
  drinks: 'Getränke',
  tagline: 'Frisch vom Grill',
  online: 'Auch online',
  noPhoto: 'Foto folgt',
} as const;

// The message for a claim_menu_board_v1 answer that is not a token.
export function boardPairMessage(raw: unknown): string {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { reason?: unknown; retryAfterSeconds?: unknown };
  if (r.reason === 'rate_limited') return BOARD_TEXTS.pairLocked(typeof r.retryAfterSeconds === 'number' ? r.retryAfterSeconds : 60);
  if (r.reason === 'invalid') return BOARD_TEXTS.pairInvalid;
  return BOARD_TEXTS.pairUnavailable;
}

// ---------------------------------------------------------------------------------------------
// What the TV shows: only what is on sale now (available, not sold out, not "Bald verfügbar", not archived: as the
// shop's and the Theke's sections, counterSections), minus the categories the admin left off. Three parts: the menus
// (their banner card whole, 4:3 as the shop's menu tiles, else the photo), the food by category, the drinks (every drink
// category, one list).
// ---------------------------------------------------------------------------------------------
export type BoardImage = CounterTileImage;
export type BoardItem = { id: string; name: string; priceCents: number; image: BoardImage };
export type BoardSection = { id: string; name: string; items: BoardItem[] };
export type BoardLayout = { menus: BoardItem[]; food: BoardSection[]; drinks: BoardItem[] };

// A product's picture: its square photo, else its image address; a menu its banner card (4:3), else its photo.
export function boardImage(p: Pick<CounterProduct, 'image_square_path' | 'image_url'>, banner: string | null = null): BoardImage {
  if (banner) return { kind: 'banner', path: banner };
  if (p.image_square_path) return { kind: 'photo', path: p.image_square_path };
  if (p.image_url) return { kind: 'url', url: p.image_url };
  return null;
}

export function boardLayout(
  categories: readonly CounterCategory[], products: readonly CounterProduct[], menus: readonly ThekeMenuRow[],
  hiddenCategoryIds: readonly string[] = [], today?: string,
): BoardLayout {
  const hidden = new Set(hiddenCategoryIds);
  const menuById = new Map(menus.map(m => [m.productId, m]));
  const live = products.filter(p => !(p as { archived_at?: string | null }).archived_at && !(p.category_id && hidden.has(p.category_id)));
  const drinkCategories = new Set(categories.filter(isDrinkCategory).map(c => c.id));
  const item = (p: CounterProduct): BoardItem => {
    const menu = menuById.get(p.id);
    const offer = menu ? menuOffer(menu.offer) : null;
    return { id: p.id, name: p.name.trim(), priceCents: offer?.priceCents ?? productPriceCents(p), image: boardImage(p, menu ? menuBannerCard(menu.banner) : null) };
  };
  const layout: BoardLayout = { menus: [], food: [], drinks: [] };
  for (const s of counterSections(categories, live, new Set(menuById.keys()), today)) {
    if (s.menus) layout.menus.push(...s.products.map(item));
    else if (drinkCategories.has(s.id)) layout.drinks.push(...s.products.map(item));
    else layout.food.push({ id: s.id, name: s.name, items: s.products.map(item) });
  }
  return layout;
}

export const boardItemCount = (l: BoardLayout) => l.menus.length + l.drinks.length + l.food.reduce((n, s) => n + s.items.length, 0);

// ---------------------------------------------------------------------------------------------
// Food: even photo tiles (owner 02.12.2026: "mach die bilder von den produkten viel größer und die beschreibung
// kleiner"), grouped by category with one heading above each group ("mach die kategorien über die jeweiligen
// produkte"). The groups are laid side by side in lines of `cols` tiles: in the order of the categories, a line's
// leftover room taken by the next later category that fits; a category with `cols` or more products takes whole lines.
// foodPlan takes the column count at which the tiles come out largest (the tile's smaller side; on a tie the larger
// tile), so every product fits on the screen whatever their number. All in pixels of the 1920 × 1080 stage (old TV
// browsers have no aspect-ratio and no flex gap).
// ---------------------------------------------------------------------------------------------
export const STAGE_PADDING_X = 32;
export const COLUMN_GAP = 26;
export const AREA_HEIGHT = 884;
export const DRINKS_WIDTH = 420;
export const TILE_GAP = 12;
export const LINE_GAP = 10;
// A category heading at textK 1: 21 px, 4 px to its underline (2 px), 5 px to the tiles.
export const HEADING_HEIGHT = 32;
// The text under the photo at textK 1: padding 5 + 7, the name 13 px × 1.15, the price 22 px × 1.05, 1 px between.
export const TILE_TEXT_HEIGHT = 51;
export const TILE_BASE_WIDTH = 209;

// The food's room: the stage between the menus and the drinks (each with its gap), when there are any.
export const foodAreaWidth = (menuWidth: number | null, drinks: boolean) =>
  1920 - 2 * STAGE_PADDING_X - (menuWidth ? menuWidth + COLUMN_GAP : 0) - (drinks ? DRINKS_WIDTH + COLUMN_GAP : 0);

// A category's group in a line: span tiles wide, rows tiles high (more than one only for a category of `cols` or more).
export type FoodGroup = { section: BoardSection; span: number; rows: number };
export type FoodLine = { groups: FoodGroup[]; rows: number };
export function packFoodLines(sections: readonly BoardSection[], cols: number): FoodLine[] {
  const left = sections.filter(s => s.items.length > 0);
  const lines: FoodLine[] = [];
  while (left.length) {
    const first = left.shift() as BoardSection;
    if (first.items.length >= cols) {
      const rows = Math.ceil(first.items.length / cols);
      lines.push({ groups: [{ section: first, span: cols, rows }], rows });
      continue;
    }
    const groups: FoodGroup[] = [{ section: first, span: first.items.length, rows: 1 }];
    let free = cols - first.items.length;
    for (let i = 0; i < left.length && free > 0;) {
      const n = left[i].items.length;
      if (n <= free) { groups.push({ section: left[i], span: n, rows: 1 }); free -= n; left.splice(i, 1); } else i++;
    }
    lines.push({ groups, rows: 1 });
  }
  return lines;
}

export type FoodPlan = { cols: number; lines: FoodLine[]; tileWidth: number; tileHeight: number; photoHeight: number; textK: number };
export function foodPlan(sections: readonly BoardSection[], width: number, height = AREA_HEIGHT): FoodPlan {
  const count = sections.reduce((n, s) => n + s.items.length, 0);
  const widest = Math.max(1, ...sections.map(s => s.items.length));
  let best: FoodPlan | null = null;
  let bestScore = [-1, -1];
  for (let cols = 1; cols <= Math.max(1, Math.min(count, Math.max(widest, 12))); cols++) {
    const lines = packFoodLines(sections, cols);
    const tileRows = lines.reduce((n, l) => n + l.rows, 0);
    const tileWidth = Math.floor((width - TILE_GAP * (cols - 1)) / cols);
    // A wide tile gets larger text (up to 1.5×), a narrow one smaller (down to 0.85×).
    const textK = Math.round(Math.max(0.85, Math.min(1.5, tileWidth / TILE_BASE_WIDTH)) * 100) / 100;
    const fixed = lines.length * Math.round(HEADING_HEIGHT * textK) + LINE_GAP * (lines.length - 1) + TILE_GAP * (tileRows - lines.length);
    const tileHeight = Math.floor((height - fixed) / Math.max(1, tileRows));
    const photoHeight = tileHeight - Math.round(TILE_TEXT_HEIGHT * textK);
    if (tileWidth < 40 || photoHeight < 30) continue;
    // The tile's size counts, not the text's: smaller text must not win a layout.
    const score = [Math.min(tileWidth, tileHeight), tileWidth * tileHeight];
    if (score[0] > bestScore[0] + 0.5 || (Math.abs(score[0] - bestScore[0]) <= 0.5 && score[1] > bestScore[1])) {
      bestScore = score; best = { cols, lines, tileWidth, tileHeight, photoHeight, textK };
    }
  }
  if (best) return best;
  // Far too many products for the screen: the smallest tiles; still everything, if then cut at the bottom.
  const cols = Math.max(1, Math.min(count, 12));
  const lines = packFoodLines(sections, cols);
  const tileWidth = Math.floor((width - TILE_GAP * (cols - 1)) / cols);
  return { cols, lines, tileWidth, tileHeight: 30 + Math.round(TILE_TEXT_HEIGHT * 0.85), photoHeight: 30, textK: 0.85 };
}

// The column counts the TV tries for the drinks; it keeps the one with the largest sizes that still fit.
export const drinkColumnChoices = (drinks: number) => (drinks <= 1 ? [1] : drinks <= 3 ? [1, 2] : [2, 3]);
// Menus: the banner cards (always 4:3, name and price printed on them, never cropped) one above the other, as high as the
// column allows, in two columns when one would make them narrower than MENU_WIDTH_MIN; the
// column is only as wide as they are (owner 02.12.2026: "links und rechts bitte keine roten flächen sondern nur
// menübilder"), the rest of the width goes to food and drinks. In pixels on the 1920 × 1080 stage, computed here since
// TV browsers have no aspect-ratio. MENU_AREA_HEIGHT: the stage below the head and the "Menüs" heading.
export const MENU_AREA_HEIGHT = 884;
export const MENU_GAP = 14;
export const MENU_WIDTH_MIN = 200;
export const MENU_WIDTH_MAX = 420;
export function menuColumn(count: number) {
  const n = Math.max(1, count);
  const card = (cols: number, maxWidth: number) => {
    const rows = Math.ceil(n / cols);
    const rowHeight = Math.floor((MENU_AREA_HEIGHT - MENU_GAP * (rows - 1)) / rows);
    const cardWidth = Math.min(maxWidth, Math.floor(rowHeight * 4 / 3));
    return { cols, cardWidth, height: Math.round(cardWidth * 3 / 4), width: cols * cardWidth + (cols - 1) * MENU_GAP };
  };
  const one = card(1, MENU_WIDTH_MAX);
  return one.cardWidth >= MENU_WIDTH_MIN || n === 1 ? one : card(2, Math.floor((MENU_WIDTH_MAX - MENU_GAP) / 2));
}

// ---------------------------------------------------------------------------------------------
// Size: the TV page is laid out on a fixed 1920 × 1080 stage and scaled to the screen (1280 × 720 and 4K TVs alike),
// letterboxed when the screen is not 16:9. Inside, the drinks grow their text and pictures by a factor (--k) as long as
// everything still fits; MenuBoard.tsx finds it by measuring (fitScale).
// ---------------------------------------------------------------------------------------------
export const BOARD_WIDTH = 1920;
export const BOARD_HEIGHT = 1080;
export const boardScale = (width: number, height: number) =>
  (width > 0 && height > 0 ? Math.min(width / BOARD_WIDTH, height / BOARD_HEIGHT) : 1);
// The factor's range: 1 is the preview's size (names 13 px, pictures 66 × 78 on the 1080 stage); few drinks grow up to
// SCALE_MAX.
export const SCALE_MIN = 0.5;
export const SCALE_MAX = 1.6;

// The largest factor in [min, max] for which fits(k) holds, by bisection (fits is monotone: larger never fits better);
// min when even that does not fit.
export function fitScale(fits: (k: number) => boolean, min = SCALE_MIN, max = SCALE_MAX, steps = 9): number {
  if (fits(max)) return max;
  if (!fits(min)) return min;
  let lo = min, hi = max;
  for (let i = 0; i < steps; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid; else hi = mid;
  }
  return Math.floor(lo * 100) / 100;
}

// A product's name as the TV shows it: a size stays with its number ("0,25 l" never breaks before the l).
export const boardName = (name: string) => name.replace(/(\d) (l|ml|cl|g|kg|cm)\b/g, '$1\u00a0$2');

// The first letter of a name, for the placeholder of a product without a picture.
export const initialOf = (name: string) => (name.trim().charAt(0) || '·').toUpperCase();

// ---------------------------------------------------------------------------------------------
// Pictures: a variant of the stored file from Supabase Storage's image transformation (as thekeImageSrc), sized for the
// TV; the stored file as the fallback. An image address the restaurant typed is shown as it is.
// ---------------------------------------------------------------------------------------------
type Transform = { width: number; height: number; resize: 'cover' | 'contain'; quality: number };
export type BoardPublicUrlDb = { storage: { from(bucket: string): { getPublicUrl(path: string, options?: { transform?: Transform }): { data: { publicUrl: string } } } } };
export type BoardImageSrc = { src: string; fallback: string };
export const BOARD_PHOTO_SIZE = { width: 480, height: 480 } as const;
export const BOARD_BANNER_SIZE = { width: 640, height: 480 } as const;
export function boardImageSrc(db: BoardPublicUrlDb, image: BoardImage): BoardImageSrc | null {
  if (!image) return null;
  if (image.kind === 'url') return { src: image.url, fallback: image.url };
  const bucket = db.storage.from(image.kind === 'banner' ? BANNER_BUCKET : PHOTO_BUCKET);
  const size = image.kind === 'banner' ? BOARD_BANNER_SIZE : BOARD_PHOTO_SIZE;
  return {
    src: bucket.getPublicUrl(image.path, { transform: { ...size, resize: 'cover', quality: 80 } }).data.publicUrl,
    fallback: bucket.getPublicUrl(image.path).data.publicUrl,
  };
}

// ---------------------------------------------------------------------------------------------
// Kept copies (as the kiosk's, kioskCache.ts): what the TV is and the assortment, in this browser's localStorage, so a
// TV switched on again shows the menu at once and when the network is down; read again in the background. Only public
// data. The copy belongs to one pairing (the first characters of the token, not the token).
// ---------------------------------------------------------------------------------------------
type KeyStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { readonly length?: number; key?(index: number): string | null };
export const BOARD_CACHE_PREFIX = 'koefteman.tv.';
export const BOARD_VIEW_STORAGE = `${BOARD_CACHE_PREFIX}view.v1`;
export const BOARD_CONFIG_STORAGE = `${BOARD_CACHE_PREFIX}config.v1`;
export const boardCatalogKey = (tenantId: string) => `${BOARD_CACHE_PREFIX}catalog.v1.${tenantId}`;
// A kept assortment older than this is not shown (the TV waits for the database as on its first start).
export const BOARD_COPY_MAX_AGE_MS = 7 * 24 * 60 * 60_000;

export function browserStorage(): KeyStorage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}
function readJson(storage: KeyStorage | null, key: string): unknown {
  try { const text = storage?.getItem(key); return text ? JSON.parse(text) : null; } catch { return null; }
}
function writeJson(storage: KeyStorage | null, key: string, value: unknown) {
  try { storage?.setItem(key, JSON.stringify(value)); } catch { /* full or blocked: not kept */ }
}
const tokenTag = (token: string) => token.slice(0, 12);

export function readBoardView(token: string, storage: KeyStorage | null = browserStorage()): BoardView | null {
  const raw = readJson(storage, BOARD_VIEW_STORAGE) as { tag?: unknown; view?: unknown } | null;
  return raw && typeof raw === 'object' && raw.tag === tokenTag(token) ? parseBoardView(raw.view) : null;
}
export function writeBoardView(token: string, view: BoardView, storage: KeyStorage | null = browserStorage()) {
  writeJson(storage, BOARD_VIEW_STORAGE, { tag: tokenTag(token), view });
}

export type BoardRestConfig = { supabaseUrl: string; anonKey: string };
export function readBoardConfig(storage: KeyStorage | null = browserStorage()): BoardRestConfig | null {
  const raw = readJson(storage, BOARD_CONFIG_STORAGE) as { supabaseUrl?: unknown; anonKey?: unknown } | null;
  return raw && typeof raw === 'object' && typeof raw.supabaseUrl === 'string' && /^https?:\/\//.test(raw.supabaseUrl)
    && typeof raw.anonKey === 'string' && raw.anonKey ? { supabaseUrl: raw.supabaseUrl, anonKey: raw.anonKey } : null;
}
export function writeBoardConfig(config: BoardRestConfig, storage: KeyStorage | null = browserStorage()) {
  writeJson(storage, BOARD_CONFIG_STORAGE, { supabaseUrl: config.supabaseUrl, anonKey: config.anonKey });
}

export type BoardCatalogRows = { categories: CounterCategory[]; products: CounterProduct[]; menus: ThekeMenuRow[] };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export function readBoardCatalog(tenantId: string, now = Date.now(), storage: KeyStorage | null = browserStorage()): BoardCatalogRows | null {
  const raw = readJson(storage, boardCatalogKey(tenantId));
  if (!isObject(raw) || typeof raw.savedAt !== 'number' || now - raw.savedAt > BOARD_COPY_MAX_AGE_MS) return null;
  if (!Array.isArray(raw.categories) || !Array.isArray(raw.products) || !Array.isArray(raw.menus)) return null;
  if (!raw.categories.every(c => isObject(c) && typeof c.id === 'string' && typeof c.name === 'string')) return null;
  if (!raw.products.every(p => isObject(p) && typeof p.id === 'string' && typeof p.name === 'string')) return null;
  if (!raw.menus.every(m => isObject(m) && typeof m.productId === 'string')) return null;
  return { categories: raw.categories as CounterCategory[], products: raw.products as CounterProduct[], menus: raw.menus as ThekeMenuRow[] };
}
export function writeBoardCatalog(tenantId: string, rows: BoardCatalogRows, now = Date.now(), storage: KeyStorage | null = browserStorage()) {
  writeJson(storage, boardCatalogKey(tenantId), { categories: rows.categories, products: rows.products, menus: rows.menus, savedAt: now });
}
// Every kept copy goes (the TV was disconnected; a new pairing starts empty). The token is removed by the page.
export function clearBoardCache(storage: KeyStorage | null = browserStorage()) {
  if (!storage || typeof storage.key !== 'function' || typeof storage.length !== 'number') return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k?.startsWith(BOARD_CACHE_PREFIX)) keys.push(k); }
    for (const k of keys) storage.removeItem(k);
  } catch { /* blocked: nothing kept anyway */ }
}

