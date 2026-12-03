// The menu banner generator (docs/MENU_BANNER.md, "Banner aus Produktfotos"): a coupon composed from the restaurant's
// own product photos and its logo. The software lays out every element (logo, texts, price circle, image area, positions
// and sizes) deterministically from the menu and the composition in one fixed frame, so the hundredth banner looks
// exactly like the first; only the background colour from a fixed palette varies. The software generates no image: the
// photos are the square crops of the menu's products (product-images, docs/PRODUKTFOTOS.md), nothing else is accepted.
// The one exception is the image area of Coupon Foto, which can hold the menu's approved cut-out image from OpenAI
// (docs/MENU_BANNER.md "KI-Bild"; made from these same photos, only on the owner's click and approval).
//
// composeBanner() builds a scene (a list of drawing operations in px of the export size), paintBanner() draws a scene
// onto a canvas, renderBannerFiles() exports the two stored formats as WebP (1600 x 900 carousel, 1200 x 900 card) for
// saveMenuBanner (menuBanner.ts) and renderBannerImage() any single format (also the 1080 x 1080 square). The scene is
// plain data, so the layout is unit-testable (snapshot per format and colour) without a browser.
// The ad assets ("Werbemittel", docs/WERBEMITTEL.md) come from the same frame: composeAdAsset() draws a menu's banner in
// the Meta, Stories/Reels/TikTok and Google Ads formats, always on paper and inside each platform's safe zone,
// composeLogoAsset() the two logo images; renderAdImage() / renderLogoAsset() export them as PNG.
// Types only from menuBanner.ts (which reads the stored composition with normalizeComposition below).
import type { BannerImage, BannerPreset } from './menuBanner';
import type { MenuForm } from './menuModel';
import type { CatalogProduct } from './optionGroupModel';

// ---------------------------------------------------------------------------------------------
// Layouts, palettes and the stored composition (product_bundles.banner.composition)
// ---------------------------------------------------------------------------------------------
// The layouts a stored composition can name ("template"). The editor composes "photo" (Coupon Foto: logo, title,
// contents, price circle, image area); "red" (Coupon Rot) is the first layout, still read and drawn for banners stored
// with it. The database accepts exactly these (menu_banner_composition_valid, migrations 202611011801 and 202611032501).
export const BANNER_LAYOUTS = { red: 'Coupon Rot', photo: 'Coupon Foto' } as const;
export type BannerTemplate = keyof typeof BANNER_LAYOUTS;
export const BANNER_TEMPLATE: BannerTemplate = 'photo';
// Each layout's fixed palette (the same lists as menu_banner_composition_valid).
export const BANNER_PALETTES: Record<BannerTemplate, Record<string, string>> = {
  red: { '#d92423': 'Rot', '#443284': 'Indigo', '#121212': 'Tinte', '#1e6b46': 'Grün' },
  photo: { '#d92423': 'Rot', '#443284': 'Lila', '#fbf1dc': 'Papier' },
};
// The palette the editor offers (the layout it composes).
export const BANNER_COLORS = BANNER_PALETTES[BANNER_TEMPLATE];
export const isBannerTemplate = (v: unknown): v is BannerTemplate => typeof v === 'string' && Object.hasOwn(BANNER_LAYOUTS, v);
export const layoutName = (template: BannerTemplate) => BANNER_LAYOUTS[template];
// The colour a new banner starts with: red, purple, paper, red, ... in the shop order of the menus (index 0 = the first
// menu; no place, e.g. -1 from indexOf: the first colour). The owner can pick another colour per banner.
// A menu's place in that rotation: its place among the menus the shop shows (get_storefront_menus_v1: available, not sold
// out; sort order, then name, then id), a menu not in the shop after them in the admin order. menus: in the admin order
// (sort order, then name, as the database sorts names).
export type RotationMenu = { id: string; name: string; sort_order: number; is_available: boolean; is_sold_out: boolean };
export function shopColorIndex(menus: readonly RotationMenu[], id: string) {
  const inShop = (m: RotationMenu) => m.is_available && !m.is_sold_out, place = new Map(menus.map((m, i) => [m.id, i]));
  const shop = menus.filter(inShop).sort((a, b) => a.sort_order - b.sort_order
    || (a.name === b.name ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : place.get(a.id)! - place.get(b.id)!));
  const at = shop.findIndex(m => m.id === id);
  if (at >= 0) return at;
  const hidden = menus.filter(m => !inShop(m)).findIndex(m => m.id === id);
  return hidden >= 0 ? shop.length + hidden : -1;
}
export function rotationColor(index: number) {
  const colors = Object.keys(BANNER_COLORS);
  return colors[Number.isFinite(index) && index > 0 ? Math.trunc(index) % colors.length : 0];
}
export const TITLE_MAX = 22;
export const BADGE_MAX = 18;
export const MAX_PHOTOS = 4;

// What the editor changes. badge: the label of Coupon Rot ("Für zwei"); Coupon Foto has none and stores ''.
// validUntil: the last day (YYYY-MM-DD, the restaurant's local date) the shop shows the banner; null = no end.
// cutout: Coupon Foto only, the id of the menu's approved image from OpenAI (menu_banner_photos, docs/MENU_BANNER.md
// "KI-Bild") that fills the image area instead of the photo tiles; absent = the photo tiles.
export type BannerComposition = {
  template: BannerTemplate; color: string; title: string; badge: string; showSaving: boolean; validUntil: string | null; photos: string[];
  cutout?: string;
};
// What is stored at publishing: the composition plus the prices drawn into the banner (priceCents, and singleCents when
// the "statt" sum is drawn, else null). The shop shows the banner only while the menu's offer still has these prices.
export type PublishedComposition = BannerComposition & { priceCents: number; singleCents: number | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// A real calendar day as YYYY-MM-DD.
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
// Today in the browser's time zone as YYYY-MM-DD, the format of validUntil.
export const localToday = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
// Why a composition cannot be published, or null (the rules of menu_banner_composition_valid; with today also no last
// day that has already passed).
export function compositionProblem(c: BannerComposition, today?: string): string | null {
  if (!isBannerTemplate(c.template)) return 'Das Banner hat eine unbekannte Vorlage.';
  if (!Object.hasOwn(BANNER_PALETTES[c.template], c.color)) return 'Bitte eine Farbe aus der Palette wählen.';
  if (!c.title.trim()) return 'Der Titel fehlt.';
  if (c.title.length > TITLE_MAX) return `Der Titel hat höchstens ${TITLE_MAX} Zeichen.`;
  if (c.badge.length > BADGE_MAX) return `Der Zusatz hat höchstens ${BADGE_MAX} Zeichen.`;
  if (c.validUntil !== null && !isIsoDate(c.validUntil)) return 'Bitte ein gültiges Datum für „Gültig bis“ wählen.';
  if (c.validUntil !== null && today !== undefined && c.validUntil < today) return '„Gültig bis“ liegt in der Vergangenheit: Das Banner würde im Shop nicht erscheinen.';
  if (!c.photos.length) return 'Für ein Banner fehlen Produktfotos.';
  if (c.photos.length > MAX_PHOTOS) return `Höchstens ${MAX_PHOTOS} Fotos.`;
  if (new Set(c.photos).size !== c.photos.length || !c.photos.every(id => UUID.test(id))) return 'Die Fotos sind ungültig.';
  if (c.cutout !== undefined && (c.template !== 'photo' || !UUID.test(c.cutout))) return 'Das KI-Bild ist ungültig.';
  return null;
}
const isCents = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
// The stored composition, or null when it is absent or malformed.
export function normalizeComposition(raw: any): PublishedComposition | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const c = { template: raw.template, color: raw.color, title: raw.title, badge: raw.badge, showSaving: raw.showSaving,
    validUntil: raw.validUntil ?? null, photos: Array.isArray(raw.photos) ? raw.photos : null, priceCents: raw.priceCents, singleCents: raw.singleCents ?? null,
    ...(raw.cutout === undefined ? {} : { cutout: raw.cutout }) };
  if (typeof c.title !== 'string' || typeof c.badge !== 'string' || typeof c.showSaving !== 'boolean' || typeof c.color !== 'string' || !c.photos) return null;
  if (!isCents(c.priceCents) || (c.singleCents !== null && !isCents(c.singleCents))) return null;
  return compositionProblem(c as BannerComposition) ? null : c as PublishedComposition;
}

// ---------------------------------------------------------------------------------------------
// Photos: only the square crops of the restaurant's own products
// ---------------------------------------------------------------------------------------------
export const PHOTO_BUCKET = 'product-images';
// A square crop of a product photo of the restaurant: <tenant>/<uuid>-square.<ext> in product-images.
export function isOwnPhotoPath(tenantId: string, path: unknown): path is string {
  return typeof path === 'string' && path.startsWith(`${tenantId}/`) && UUID.test(tenantId)
    && /^[0-9a-f-]{36}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-square\.(jpg|png|webp)$/.test(path);
}
export type PhotoProduct = Pick<CatalogProduct, 'id' | 'name'> & { image_media_id?: string | null; image_square_path?: string | null };
// A product of the menu that could appear in the banner; path is null when it has no photo yet.
export type PhotoCandidate = { productId: string; name: string; path: string | null };
// The photos for the chosen product ids, in their order. Refuses anything that is not the square crop of a photo of one
// of the restaurant's products (a foreign product, a product without a photo, another bucket, an address).
export function compositionPhotos(tenantId: string, ids: readonly string[], products: readonly PhotoProduct[]): { productId: string; path: string }[] {
  return ids.map(id => {
    const product = products.find(p => p.id === id);
    const path = ownPhoto(tenantId, product);
    if (!product || !path) throw new Error('Das Banner nutzt nur eigene Produktfotos aus dem Sortiment.');
    return { productId: id, path };
  });
}
// The square crop of a product's photo when it is one of the restaurant's own files, else null.
export const ownPhoto = (tenantId: string, p: PhotoProduct | undefined) => (p?.image_media_id && isOwnPhotoPath(tenantId, p.image_square_path) ? p.image_square_path : null);
// The products of the menu's active slots, in slot order (pre-selected first), each once.
export function photoCandidates(tenantId: string, form: Pick<MenuForm, 'slots'>, products: readonly PhotoProduct[]): PhotoCandidate[] {
  const seen = new Set<string>(), out: PhotoCandidate[] = [];
  for (const slot of form.slots.filter(s => s.isActive)) {
    const items = slot.items.filter(i => i.isActive).sort((a, b) => Number(b.defaultSelected) - Number(a.defaultSelected));
    for (const item of items) {
      const p = products.find(x => x.id === item.productId);
      if (!p || seen.has(p.id)) continue;
      seen.add(p.id);
      out.push({ productId: p.id, name: p.name, path: ownPhoto(tenantId, p) });
    }
  }
  return out;
}
// The draft's photos: the first product with a photo of each slot, then the others with a photo, up to four.
export function defaultPhotos(tenantId: string, form: Pick<MenuForm, 'slots'>, products: readonly PhotoProduct[]): string[] {
  const withPhoto = new Set(photoCandidates(tenantId, form, products).filter(c => c.path).map(c => c.productId));
  const firsts: string[] = [];
  for (const slot of form.slots.filter(s => s.isActive)) {
    const items = slot.items.filter(i => i.isActive).sort((a, b) => Number(b.defaultSelected) - Number(a.defaultSelected));
    const first = items.find(i => withPhoto.has(i.productId) && !firsts.includes(i.productId));
    if (first) firsts.push(first.productId);
  }
  return [...new Set([...firsts, ...withPhoto])].slice(0, MAX_PHOTOS);
}
// The draft the editor and the card after saving a new menu start with (Coupon Foto in the rotation colour of the menu's
// place in the shop, the first photos).
export function defaultComposition(tenantId: string, name: string, form: Pick<MenuForm, 'slots'>, products: readonly PhotoProduct[], colorIndex = 0): BannerComposition {
  return { template: BANNER_TEMPLATE, color: rotationColor(colorIndex), title: name.trim().slice(0, TITLE_MAX), badge: '',
    showSaving: true, validUntil: null, photos: defaultPhotos(tenantId, form, products) };
}

// ---------------------------------------------------------------------------------------------
// What the banner says, from the menu
// ---------------------------------------------------------------------------------------------
// One line per active slot: the product when the slot offers one ("2 × Köfte im Brot"), else "Getränk nach Wahl".
export function menuBannerLines(form: Pick<MenuForm, 'slots'>, products: readonly Pick<CatalogProduct, 'id' | 'name'>[]): string[] {
  return form.slots.filter(s => s.isActive).flatMap(slot => {
    const items = slot.items.filter(i => i.isActive && products.some(p => p.id === i.productId));
    if (!items.length) return [];
    const units = slot.multiple ? Math.max(1, slot.minSelections) : 1;
    const name = items.length === 1 ? products.find(p => p.id === items[0].productId)!.name : `${slot.name.trim() || 'Auswahl'} nach Wahl`;
    return [units > 1 ? `${units} × ${name}` : name];
  });
}
// The menu's price and the sum of its single prices exactly as the shop computes them (menu_offer, with the costs of
// required options), from get_menu_offers_v1 whether the menu is in the shop or not. There is no other source: without
// an offer there is no price to print and no banner.
export type BannerOffer = { priceCents: number; singleCents: number };
// The banner's content: the composition plus what comes from the menu (lines and the shop's prices). logoAspect: width
// / height of the restaurant's logo image when Coupon Foto draws it (null or absent: no logo). cutout: the image area
// holds the approved cut-out image from OpenAI instead of the photo tiles (docs/MENU_BANNER.md "KI-Bild").
export type BannerDesign = Omit<BannerComposition, 'photos' | 'cutout'> & {
  lines: string[]; priceCents: number; singleCents: number | null; photoCount: number; logoAspect?: number | null; cutout?: boolean;
};
export function bannerDesign(c: BannerComposition, form: MenuForm, products: readonly CatalogProduct[], offer: BannerOffer): BannerDesign {
  return { template: c.template, color: c.color, title: c.title, badge: c.badge, showSaving: c.showSaving, validUntil: c.validUntil,
    lines: menuBannerLines(form, products), priceCents: offer.priceCents, singleCents: offer.singleCents, photoCount: c.photos.length,
    ...(c.cutout && c.template === 'photo' ? { cutout: true } : {}) };
}
export const NO_PRICE = 'Für dieses Menü liegt gerade kein Shop-Preis vor (es lässt sich mit den verfügbaren Produkten nicht zusammenstellen oder der Preis ist noch nicht geladen). Ohne Preis wird kein Banner veröffentlicht.';
// "24 €", "11,50 €".
export const bannerPrice = (cents: number) => `${cents % 100 ? (cents / 100).toFixed(2).replace('.', ',') : String(Math.round(cents / 100))} €`;
const dateText = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
export const validityText = (validUntil: string | null) => (validUntil ? `Gültig bis ${dateText(validUntil)}` : '');
// The old price ("statt", the sum of today's single prices, not an earlier price) when it is shown and higher.
export const savingShown = (d: Pick<BannerDesign, 'showSaving' | 'priceCents' | 'singleCents'>) => d.showSaving && d.singleCents !== null && d.singleCents > d.priceCents;
// The composition to store when publishing the design: with the prices drawn into it, "cutout" only when the image area
// holds the approved image (the database accepts exactly these keys).
export function publishedComposition(c: BannerComposition, d: BannerDesign): PublishedComposition {
  const { cutout, ...rest } = c;
  return { ...rest, ...(cutout && d.cutout ? { cutout } : {}), priceCents: d.priceCents, singleCents: savingShown(d) ? d.singleCents : null };
}
// Whether a published banner's prices differ from the menu's current offer (or the menu has none): the shop then shows
// the menu without the banner (get_storefront_menus_v1) until it is published again.
export const bannerStale = (c: Pick<PublishedComposition, 'priceCents' | 'singleCents'>, offer: BannerOffer | null | undefined) =>
  !offer || offer.priceCents !== c.priceCents || (c.singleCents !== null && offer.singleCents !== c.singleCents);
// The alternative text of a banner: name, lines, price and validity as real text.
export function bannerAltText(d: BannerDesign) {
  const price = savingShown(d) ? `${bannerPrice(d.priceCents)} statt ${bannerPrice(d.singleCents!)}` : bannerPrice(d.priceCents);
  return `${d.title}${d.lines.length ? `: ${d.lines.join(', ')}` : ''}. ${price}${d.validUntil ? `, ${validityText(d.validUntil).toLowerCase()}` : ''}.`;
}

// ---------------------------------------------------------------------------------------------
// The scene
// ---------------------------------------------------------------------------------------------
export type Fill = string | { kind: 'radial'; x: number; y: number; r: number; stops: [number, string][] };
// A rotation by deg around (cx, cy); a shadow below an element.
export type Turn = { deg: number; cx: number; cy: number };
export type Shadow = { color: string; blur: number; y: number };
export type SceneOp =
  | { op: 'rect'; x: number; y: number; w: number; h: number; fill: Fill; turn?: Turn; shadow?: Shadow }
  | { op: 'circle'; cx: number; cy: number; r: number; fill: Fill; turn?: Turn; shadow?: Shadow }
  | { op: 'text'; text: string; x: number; y: number; size: number; weight: number; color: string; align: 'left' | 'center';
      maxWidth: number; tracking: number; alpha?: number; turn?: Turn }
  | { op: 'photo'; slot: number; x: number; y: number; w: number; h: number; turn?: Turn }
  // The restaurant's logo image at its own proportions (w / h = its aspect).
  | { op: 'logo'; x: number; y: number; w: number; h: number }
  // The restaurant's square mark (only the figure, without the lettering) at its own proportions: the square logo asset.
  | { op: 'mark'; x: number; y: number; w: number; h: number }
  // The image area of Coupon Foto holding one cut-out product image, scaled to fit ("contain") and anchored at the corner.
  | { op: 'cutout'; x: number; y: number; w: number; h: number; anchor: 'right-bottom' };
export type Scene = { width: number; height: number; ops: SceneOp[] };

// The formats: the two stored ones (the same as BANNER_PRESETS in menuBanner.ts) and the square (1:1, Coupon Foto only),
// which is not stored or shown in the shop but can be downloaded from the editor (e.g. for social media).
// The ad formats (docs/WERBEMITTEL.md, Coupon Foto only, always on paper): the square is also Meta's feed 1:1; Meta's
// feed 4:5 at Meta's recommended 1440 x 1800; one 9:16 for Stories, Reels and TikTok; Google Ads' 1.91:1, 1:1 and 4:5.
export type AdFormat = 'square' | 'metaPortrait' | 'story' | 'googleLandscape' | 'googleSquare' | 'googlePortrait';
export type BannerFormat = BannerPreset | AdFormat;
export const BANNER_FORMATS: BannerFormat[] = ['carousel', 'card', 'square'];
export const AD_FORMATS: AdFormat[] = ['square', 'metaPortrait', 'story', 'googleLandscape', 'googleSquare', 'googlePortrait'];
export const BANNER_SIZES: Record<BannerFormat, { width: number; height: number }> = {
  carousel: { width: 1600, height: 900 }, card: { width: 1200, height: 900 }, square: { width: 1080, height: 1080 },
  metaPortrait: { width: 1440, height: 1800 }, story: { width: 1080, height: 1920 },
  googleLandscape: { width: 1200, height: 628 }, googleSquare: { width: 1200, height: 1200 }, googlePortrait: { width: 960, height: 1200 },
};
// The logo images of the ad pack: 1:1 (only the figure, the restaurant's square mark) and 4:1 (the wordmark).
export type LogoFormat = 'logoSquare' | 'logoWide';
export const LOGO_FORMATS: LogoFormat[] = ['logoSquare', 'logoWide'];
export const LOGO_SIZES: Record<LogoFormat, { width: number; height: number }> = {
  logoSquare: { width: 1200, height: 1200 }, logoWide: { width: 1200, height: 300 },
};
export const isAdFormat = (v: unknown): v is AdFormat => typeof v === 'string' && (AD_FORMATS as string[]).includes(v);
export const INK = '#121212', PAPER = '#fbf1dc', RED = '#d92423', PURPLE = '#443284', GOLD = '#f5a300';
const hex = (c: string) => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16));
const toHex = (rgb: number[]) => `#${rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
// The colour mixed towards white (t > 0) or black (t < 0).
export const shade = (c: string, t: number) => toHex(hex(c).map(v => (t >= 0 ? v + (255 - v) * t : v * (1 + t))));

// Coupon Rot: text width in em for Inter at weight 750 to 900, estimated per character class: deterministic in every
// browser and in tests. The painter makes a wider real text smaller, never cuts it.
function emWidth(text: string, tracking = 0) {
  let w = 0;
  for (const ch of text) {
    w += ch === ' ' ? 0.27 : /[iIl.,:;!|'’]/.test(ch) ? 0.3 : /[fjrt\-]/.test(ch) ? 0.42 : /[mwMW]/.test(ch) ? 0.9 : /[0-9]/.test(ch) ? 0.64
      : /[€×+]/.test(ch) ? 0.66 : ch !== ch.toLowerCase() ? 0.72 : 0.6;
    w += tracking;
  }
  return w;
}
// Words break only at spaces (a hyphen never breaks, so "Köfte-Duo" stays whole). The size starts at what the longest
// word allows within width, capped at base, and shrinks until the title fits maxLines.
export function fitTitle(title: string, width: number, base: number, maxLines: number, tracking = -0.04) {
  const words = title.trim().split(/\s+/).filter(Boolean);
  const longest = Math.max(1e-6, ...words.map(w => emWidth(w, tracking)));
  let size = Math.min(base, width / longest);
  for (;;) {
    const lines: string[] = [];
    for (const word of words) {
      const last = lines[lines.length - 1];
      if (last !== undefined && emWidth(`${last} ${word}`, tracking) * size <= width) lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
    }
    if (lines.length <= maxLines || size <= base * 0.4) return { size, lines };
    size *= 0.92;
  }
}

// A line of the list set at size, smaller where it would be wider than width (never below 70 %), so it is not squeezed.
const lineSize = (text: string, size: number, width: number) => Math.max(size * 0.7, Math.min(size, width / Math.max(1e-6, emWidth(text))));

// Layout in units of 1 % of the banner width (u). Every number is rounded to 1/100 px, so a scene is the same everywhere.
class Builder {
  ops: SceneOp[] = [];
  constructor(readonly u: number) {}
  p = (v: number) => Math.round(v * this.u * 100) / 100;
  turn = (deg: number, cx: number, cy: number): Turn => ({ deg, cx: this.p(cx), cy: this.p(cy) });
  shadow = (blur: number, y: number, a: number): Shadow => ({ color: `rgba(0, 0, 0, ${a})`, blur: this.p(blur), y: this.p(y) });
  rect(x: number, y: number, w: number, h: number, fill: Fill, extra: { turn?: Turn; shadow?: Shadow } = {}) {
    this.ops.push({ op: 'rect', x: this.p(x), y: this.p(y), w: this.p(w), h: this.p(h), fill, ...extra });
  }
  text(text: string, x: number, baseline: number, size: number, o: { weight: number; color: string; maxWidth: number; tracking?: number; align?: 'left' | 'center'; alpha?: number; turn?: Turn }) {
    if (!text) return;
    this.ops.push({ op: 'text', text, x: this.p(x), y: this.p(baseline), size: this.p(size), weight: o.weight, color: o.color, align: o.align ?? 'left',
      maxWidth: this.p(o.maxWidth), tracking: o.tracking ?? 0, ...(o.alpha !== undefined ? { alpha: o.alpha } : {}), ...(o.turn ? { turn: o.turn } : {}) });
  }
  // A photo tile with a border of width b around it (the border is part of the given size).
  tile(slot: number, x: number, y: number, size: number, border: number, borderColor: string, extra: { turn?: Turn; shadow?: Shadow } = {}) {
    this.rect(x, y, size, size, borderColor, extra);
    this.ops.push({ op: 'photo', slot, x: this.p(x + border), y: this.p(y + border), w: this.p(size - 2 * border), h: this.p(size - 2 * border), ...(extra.turn ? { turn: extra.turn } : {}) });
  }
}
// Baseline of a line of size s whose box starts at top (Inter's ascent at line height ~1).
const baseline = (top: number, size: number) => top + size * 0.8;

// Coupon Rot in one of its two formats (sizes in % of the banner width).
function composeRed(d: BannerDesign, preset: BannerPreset): Scene {
  const { width, height } = BANNER_SIZES[preset];
  const b = new Builder(width / 100), H = height / (width / 100), card = preset === 'card';
  const eyebrow = ['Menü', d.badge.trim()].filter(Boolean).join(' · ').toUpperCase();
  const price = bannerPrice(d.priceCents), long = d.priceCents % 100 !== 0, saving = savingShown(d);
  const old = saving ? `statt ${bannerPrice(d.singleCents!)}` : '', valid = validityText(d.validUntil);
  const photos = Math.min(d.photoCount, MAX_PHOTOS);

  b.rect(0, 0, 100, H, { kind: 'radial', x: b.p(82), y: b.p(H), r: b.p(120), stops: [[0, shade(d.color, 0.12)], [0.46, d.color], [1, shade(d.color, -0.16)]] });
  // Photo tiles with a paper border, slightly turned, the first one largest and in front.
  const tiles = card
    ? [{ right: 30, bottom: 6, w: 32, deg: -4 }, { right: 5, bottom: 7, w: 28, deg: 5 }]
    : [{ right: 24, bottom: 6, w: 27, deg: -4 }, { right: 5, bottom: 7, w: 23, deg: 5 }, { right: 16, bottom: 24, w: 17, deg: -9 }, { right: 38, bottom: 27, w: 13, deg: 7 }];
  for (let i = Math.min(photos, tiles.length) - 1; i >= 0; i--) {
    const t = tiles[i], x = 100 - t.right - t.w, y = H - t.bottom - t.w;
    b.tile(i, x, y, t.w, 0.7, PAPER, { turn: b.turn(t.deg, x + t.w / 2, y + t.w / 2), shadow: b.shadow(2.4, 0.8, 0.28) });
  }
  // Texts on the left: eyebrow label (ink on paper), title, lines, validity at the bottom.
  const left = 6, textW = card ? 58 : 42, bottom = H - 6.5;
  let y = card ? 7 : 7.5;
  const ebSize = 2.3, ebW = emWidth(eyebrow, 0.12) * ebSize + 2.8;
  b.rect(left, y, Math.min(ebW, textW), ebSize + 1.8, INK);
  b.text(eyebrow, left + 1.4, baseline(y + 0.9, ebSize), ebSize, { weight: 750, color: PAPER, maxWidth: textW - 2.8, tracking: 0.12 });
  y += ebSize + 1.8 + 1.8;
  const title = fitTitle(d.title, textW, card ? 11 : 9.4, 2);
  title.lines.forEach((line, i) => b.text(line, left, baseline(y + i * title.size * 0.95, title.size), title.size, { weight: 850, color: '#ffffff', maxWidth: textW, tracking: -0.04 }));
  y += title.lines.length * title.size * 0.95 + 1.8;
  const vSize = card ? 2.8 : 2.3, lSize = card ? 3.8 : 3.1, lineW = card ? 31 : textW;
  for (const line of d.lines) {
    if (y + lSize * 1.28 > bottom - (valid ? vSize + 1.8 : 0)) break;
    b.text(line, left, baseline(y + lSize * 0.14, lSize), lineSize(line, lSize, lineW), { weight: 600, color: '#ffffff', maxWidth: lineW });
    y += lSize * 1.28;
  }
  b.text(valid, left, bottom - vSize * 0.2, vSize, { weight: 600, color: '#ffffff', maxWidth: lineW, alpha: 0.88 });
  // The price in a paper circle at the top right, the old price below it.
  const dia = card ? 25 : 20, cx = 100 - 4.5 - dia / 2, cy = 4.5 + dia / 2, turn = b.turn(-8, cx, cy);
  b.ops.push({ op: 'circle', cx: b.p(cx), cy: b.p(cy), r: b.p(dia / 2), fill: PAPER, turn, shadow: b.shadow(3, 1, 0.25) });
  const pSize = card ? (long ? 5.8 : 7.6) : (long ? 4.6 : 6.2), oSize = card ? 3 : 2.5;
  const top = cy - (pSize + (old ? 0.6 + oSize : 0)) / 2;
  b.text(price, cx, baseline(top, pSize), pSize, { weight: 900, color: INK, maxWidth: dia * 0.84, tracking: -0.04, align: 'center', turn });
  b.text(old, cx, baseline(top + pSize + 0.6, oSize), oSize, { weight: 750, color: RED, maxWidth: dia * 0.8, align: 'center', turn });
  return { width, height, ops: b.ops };
}

// ---------------------------------------------------------------------------------------------
// Coupon Foto (docs/MENU_BANNER.md, "Layout Coupon Foto"): the fixed frame. All sizes in u = 1 % of the banner's shorter
// side (the height of 16:9, 4:3 and 1:1, the width of the portrait ad formats), so one rule set serves every format.
// ---------------------------------------------------------------------------------------------
// Advance widths of Inter Variable (the self-hosted font) at weight 900 and 650 in 1/1000 em, measured in Chrome with
// the canvas the painter uses. A letter with a mark ("Ä", "Ş", "İ") has the width of its base letter; anything else
// counts wider than "W", so a text measured with these tables is never wider on the canvas than computed.
const INTER_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZØ -&.,!?'’+€×/()#%:abcdefghijklmnopqrstuvwxyzßı";
const INTER_WIDTHS = {
  900: [711, 452, 646, 669, 702, 646, 675, 595, 679, 675, 795, 668, 748, 723, 613, 584, 754, 750, 291, 596, 759, 565, 956, 770, 775, 656, 787, 668, 666, 687,
    722, 795, 1082, 786, 775, 694, 775, 199, 475, 695, 373, 373, 381, 601, 372, 353, 693, 700, 693, 412, 388, 388, 662, 1044, 373, 597, 646, 603, 646, 606, 422,
    647, 649, 296, 296, 606, 296, 943, 649, 625, 646, 646, 434, 588, 399, 649, 632, 877, 609, 636, 590, 692, 296],
  650: [667, 427, 626, 641, 671, 617, 645, 579, 646, 645, 737, 660, 738, 722, 606, 587, 750, 746, 279, 582, 711, 565, 927, 761, 769, 647, 775, 655, 653, 664,
    734, 737, 1029, 729, 722, 658, 769, 244, 467, 667, 326, 326, 330, 551, 332, 302, 676, 682, 676, 384, 375, 375, 646, 1010, 326, 577, 627, 586, 627, 594, 393,
    629, 617, 266, 266, 575, 266, 906, 617, 611, 627, 627, 402, 555, 360, 617, 593, 845, 574, 595, 569, 650, 266],
} as const;
const INTER_INDEX = new Map([...INTER_CHARS].map((ch, i) => [ch, i]));
// Width in em of a text in Inter at weight 900 (title, price; also for the bolder labels) or 650 (contents, validity),
// with tracking em added per character.
export function interEm(text: string, weight: 900 | 650, tracking = 0) {
  let w = 0;
  for (const ch of text) {
    const i = INTER_INDEX.get(ch) ?? INTER_INDEX.get(ch.normalize('NFD')[0]);
    w += (i === undefined ? 1.1 : INTER_WIDTHS[weight][i] / 1000) + tracking;
  }
  return w;
}

// How far a line of the title (capitals, Inter 900) reaches above and below its baseline in em, from the glyphs measured
// in Chrome: capitals 0.74; a mark above ("Ä Ö Ü", "É", "Ğ", "İ", "Å") up to 0.99; a cedilla, ogonek or comma
// below ("Ş Ç", ",") 0.21. Rounded up, so the real glyphs never reach further.
const MARK_ABOVE = /[̀-̛̕̚]/, MARK_BELOW = /[̣-̨̱]/;
export function capLineMetrics(line: string) {
  const chars = [...line].map(ch => ch.normalize('NFD'));
  const ascent = chars.some(ch => MARK_ABOVE.test(ch)) ? 1 : chars.some(ch => /[()/[\]{}|Ø]/.test(ch)) ? 0.78 : 0.74;
  const descent = chars.some(ch => MARK_BELOW.test(ch) || /[,;]/.test(ch)) ? 0.22 : chars.some(ch => /[()/[\]{}|ØQ]/.test(ch)) ? 0.14 : 0.02;
  return { ascent, descent };
}
// The title's line spacing in em: at least 1 (no negative leading), and as much as the lines need so that what reaches
// up from a line (umlaut dots, accents) stays TITLE_GAP clear of what reaches down from the line above (a cedilla).
export const TITLE_GAP = 0.1;
export function titleLeading(lines: readonly string[]) {
  const m = lines.map(capLineMetrics);
  return m.slice(1).reduce((step, next, i) => Math.max(step, m[i].descent + next.ascent + TITLE_GAP), 1);
}
// Words into lines of at most width em, broken only at spaces.
function wrapWords(words: readonly string[], width: number, weight: 900 | 650) {
  const lines: string[] = [];
  for (const word of words) {
    const last = lines[lines.length - 1];
    if (last !== undefined && interEm(`${last} ${word}`, weight) <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}
// The title in capitals without tracking: up to three words one per line, more words fill up to three lines; breaks only
// at spaces (never at a hyphen). The size is base or what the longest word allows within width, and shrinks until the
// title has at most three lines. Letters are never squeezed: the size comes from the measured widths.
export function fitPhotoTitle(title: string, width: number, base: number) {
  const words = title.toUpperCase().trim().split(/\s+/).filter(Boolean);
  const longest = Math.max(1e-6, ...words.map(w => interEm(w, 900)));
  let size = Math.min(base, width / longest);
  for (;;) {
    const lines = words.length <= 3 ? words : wrapWords(words, width / size, 900);
    if (lines.length <= 3 || size <= base * 0.4) return { size, lines };
    size *= 0.96;
  }
}
// The contents in at most maxLines lines of width at size; what does not fit ends the last line with "…".
function wrapContents(text: string, width: number, size: number, maxLines: number) {
  const lines = wrapWords(text.split(/\s+/).filter(Boolean), width / size, 650);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines), words = kept[maxLines - 1].split(' ');
  while (words.length > 1 && interEm(`${words.join(' ')} …`, 650) * size > width) words.pop();
  kept[maxLines - 1] = `${words.join(' ')} …`;
  return kept;
}

// The frame per format (u): the title's start size and column, the image area (left edge in % of the width, top) and the
// photo tiles inside it (x, y, size, turn; the first is the largest and in front) until the cut-out image exists.
// inset: the platform's safe zone of an ad format (u from each edge, docs/WERBEMITTEL.md): logo, texts and the price
// circle stay inside it (at least the frame's own margins); only the image area may run under the platform's buttons and
// captions. Without one the frame's margins apply.
type Tile = { x: number; y: number; w: number; deg: number };
export type Inset = { t: number; r: number; b: number; l: number };
const PHOTO_FRAME: Record<BannerFormat, { title: number; column: number; areaLeft: number; areaTop: number; tiles: Tile[]; inset?: Inset }> = {
  carousel: { title: 12.4, column: 82, areaLeft: 43, areaTop: 15, tiles: [
    { x: 98, y: 44, w: 46, deg: -4 }, { x: 136, y: 54, w: 36, deg: 5 }, { x: 134, y: 19, w: 30, deg: -8 }, { x: 101, y: 18, w: 22, deg: 7 }] },
  card: { title: 11.6, column: 66, areaLeft: 36, areaTop: 28, tiles: [{ x: 72, y: 52, w: 42, deg: -4 }, { x: 95, y: 30, w: 32, deg: 5 }] },
  square: { title: 11.2, column: 64, areaLeft: 30, areaTop: 40, tiles: [{ x: 60, y: 62, w: 34, deg: -4 }, { x: 73, y: 40, w: 23, deg: 6 }] },
  // Meta feed 4:5 (100u x 125u): no platform zone, the frame's margins.
  metaPortrait: { title: 12, column: 64, areaLeft: 30, areaTop: 62, tiles: [{ x: 50, y: 74, w: 44, deg: -4 }, { x: 68, y: 52, w: 28, deg: 6 }] },
  // 9:16 (100u x 177.8u): Reels' top 14 % (268.8 px) and bottom 35 % (672 px), Reels' 6 % at the left, TikTok's action
  // column (140 px) at the right. The hero photo may sit under the caption area at the bottom.
  story: { title: 13, column: 64, areaLeft: 30, areaTop: 88, tiles: [{ x: 40, y: 92, w: 54, deg: -4 }, { x: 62, y: 66, w: 30, deg: 6 }],
    inset: { t: 25, r: 13, b: 62.5, l: 6 } },
  // Google Ads (Performance Max): the content in the centre 80 % of the image (10 % of the width and height per side).
  googleLandscape: { title: 12, column: 84, areaLeft: 48, areaTop: 12, tiles: [
    { x: 104, y: 40, w: 44, deg: -4 }, { x: 140, y: 50, w: 34, deg: 5 }, { x: 140, y: 14, w: 30, deg: -8 }, { x: 108, y: 13, w: 22, deg: 7 }],
    inset: { t: 10, r: 19.2, b: 10, l: 19.2 } },
  googleSquare: { title: 10.4, column: 60, areaLeft: 30, areaTop: 40, tiles: [{ x: 56, y: 58, w: 34, deg: -4 }, { x: 69, y: 38, w: 22, deg: 6 }],
    inset: { t: 10, r: 10, b: 10, l: 10 } },
  googlePortrait: { title: 11.2, column: 66, areaLeft: 30, areaTop: 62, tiles: [{ x: 48, y: 70, w: 42, deg: -4 }, { x: 64, y: 50, w: 27, deg: 6 }],
    inset: { t: 12.5, r: 10, b: 12.5, l: 10 } },
};
// Fixed positions (u): the safe zone, the logo (height, its paper plate's padding), the title's top, the price circle.
const SAFE = 6, LOGO_H = 7.2, PLATE_X = 2.2, PLATE_Y = 1.5;
const CIRCLE = 26, CIRCLE_EDGE = 5.5, CIRCLE_CLEAR = 1.5, CONTENTS = 4, VALID = 2.9, CAP = 0.74, DESC = 0.22;
const NO_INSET: Inset = { t: 0, r: 0, b: 0, l: 0 };
// The platform's safe zone of a format in px of the export size (the whole image when the platform has none).
export function formatSafeArea(format: BannerFormat) {
  const { width, height } = BANNER_SIZES[format], u = Math.min(width, height) / 100, i = PHOTO_FRAME[format].inset ?? NO_INSET;
  const p = (v: number) => Math.round(v * u * 100) / 100;
  return { x: p(i.l), y: p(i.t), w: width - p(i.l) - p(i.r), h: height - p(i.t) - p(i.b) };
}

// Where the texts of Coupon Foto go at a title size: baselines of the title lines, the contents and the validity, and
// how far the text block reaches down (u). top: where the title starts.
function photoText(top: number, lines: string[], size: number, contents: string[], valid: string) {
  const step = titleLeading(lines) * size, first = top + CAP * size;
  const title = lines.map((_, i) => first + i * step);
  let bottom = title[title.length - 1] + capLineMetrics(lines[lines.length - 1]).descent * size;
  const body = contents.map((_, i) => bottom + 2.6 + CAP * CONTENTS + i * CONTENTS * 1.25);
  if (body.length) bottom = body[body.length - 1] + DESC * CONTENTS;
  const validity = valid ? bottom + 1.4 + CAP * VALID : null;
  if (validity !== null) bottom = validity + DESC * VALID;
  return { title, body, validity, bottom };
}

// The frame of a format at a size (u = 1 % of its shorter side): logo and texts start at L / T, the frame's margins or the
// platform's safe zone where it reaches further in; the text column never runs into the platform's zone at the right.
function photoFrame(format: BannerFormat, width: number, height: number) {
  const short = Math.min(width, height), W = (width / short) * 100, H = (height / short) * 100, f = PHOTO_FRAME[format];
  const inset = f.inset ?? NO_INSET, L = Math.max(SAFE, inset.l), T = Math.max(SAFE, inset.t);
  return { u: short / 100, W, H, f, inset, L, T, column: Math.min(f.column, W - L - inset.r) };
}
// The logo's size at its own proportions in the frame's column (u).
const logoBox = (aspect: number, column: number) => { const w = Math.min(LOGO_H * aspect, column - 2 * PLATE_X); return { w, h: w / aspect }; };
const okAspect = (v: number | null | undefined): v is number => !!v && Number.isFinite(v) && v > 0;
// Paper reads as a card on the paper shop: a thin ink border.
function paperBorder(b: Builder, W: number, H: number) {
  for (const [x, y, w, h] of [[0, 0, W, 0.45], [0, H - 0.45, W, 0.45], [0, 0, 0.45, H], [W - 0.45, 0, 0.45, H]]) b.rect(x, y, w, h, INK);
}

function composePhoto(d: BannerDesign, format: BannerFormat): Scene {
  const { width, height } = BANNER_SIZES[format];
  const { u, W, H, f, inset, L, T, column } = photoFrame(format, width, height), b = new Builder(u);
  const paper = d.color === PAPER, text = paper ? INK : PAPER;
  // The price circle sits CX from the left and E from the bottom edge (the frame's margins or the platform's zone).
  const CX = Math.max(CIRCLE_EDGE, inset.l), E = Math.max(CIRCLE_EDGE, inset.b), titleTop = T + LOGO_H + 2 * PLATE_Y + 4;
  b.rect(0, 0, W, H, d.color);

  // The image area bottom right, running 1.5u past the right and bottom edges; texts and price are drawn over it.
  const area = { x: (W * f.areaLeft) / 100, y: f.areaTop };
  if (d.cutout) b.ops.push({ op: 'cutout', x: b.p(area.x), y: b.p(area.y), w: b.p(W + 1.5 - area.x), h: b.p(H + 1.5 - area.y), anchor: 'right-bottom' });
  else {
    const tiles = f.tiles.slice(0, Math.max(0, Math.min(d.photoCount, MAX_PHOTOS)));
    for (let i = tiles.length - 1; i >= 0; i--) {
      const t = tiles[i];
      b.tile(i, t.x, t.y, t.w, 1, paper ? '#ffffff' : PAPER, { turn: b.turn(t.deg, t.x + t.w / 2, t.y + t.w / 2), shadow: b.shadow(2.4, 0.8, 0.28) });
    }
  }
  if (paper) paperBorder(b, W, H);

  // The logo top left at its own proportions, on red and purple on a paper plate (the red/indigo logo would vanish).
  const aspect = d.logoAspect;
  if (okAspect(aspect)) {
    const { w, h } = logoBox(aspect, column);
    if (!paper) b.rect(L, T, w + 2 * PLATE_X, LOGO_H + 2 * PLATE_Y, PAPER);
    b.ops.push({ op: 'logo', x: b.p(paper ? L : L + PLATE_X), y: b.p(T + PLATE_Y + (LOGO_H - h) / 2), w: b.p(w), h: b.p(h) });
  }

  // Title, contents and validity; the title shrinks until the text block ends CIRCLE_CLEAR above the price circle.
  const contents = d.lines.length ? wrapContents(d.lines.join(' + '), column, CONTENTS, 2) : [];
  const valid = validityText(d.validUntil), circleTop = H - E - CIRCLE;
  let { size, lines } = fitPhotoTitle(d.title, column, f.title);
  let at = photoText(titleTop, lines, size, contents, valid);
  while (at.bottom > circleTop - CIRCLE_CLEAR && size > f.title * 0.4) {
    size *= 0.96;
    const words = lines.join(' ').split(' ');
    lines = words.length <= 3 ? words : wrapWords(words, column / size, 900);
    at = photoText(titleTop, lines, size, contents, valid);
  }
  lines.forEach((line, i) => b.text(line, L, at.title[i], size, { weight: 900, color: paper ? RED : PAPER, maxWidth: column }));
  contents.forEach((line, i) => b.text(line, L, at.body[i], CONTENTS, { weight: 650, color: text, maxWidth: column }));
  if (at.validity !== null) b.text(valid, L, at.validity, VALID, { weight: 600, color: text, maxWidth: column, alpha: 0.88 });

  // The price circle bottom left, turned: "NUR", the shop's price, optionally "statt ...".
  const cx = CX + CIRCLE / 2, cy = H - E - CIRCLE / 2, turn = b.turn(-8, cx, cy);
  const fill = paper ? RED : GOLD, ink = paper ? PAPER : INK;
  b.ops.push({ op: 'circle', cx: b.p(cx), cy: b.p(cy), r: b.p(CIRCLE / 2), fill, turn, shadow: b.shadow(2.4, 0.8, 0.28) });
  const price = bannerPrice(d.priceCents), old = savingShown(d) ? `statt ${bannerPrice(d.singleCents!)}` : '';
  const pSize = Math.min(d.priceCents % 100 ? 5.8 : 7.4, (CIRCLE * 0.8) / interEm(price, 900));
  const nSize = 2.5, oSize = old ? Math.min(2.4, (CIRCLE * 0.7) / interEm(old, 900)) : 0, gap = 1.2;
  let y = cy - (CAP * nSize + gap + CAP * pSize + (old ? gap + CAP * oSize : 0)) / 2 + CAP * nSize;
  b.text('NUR', cx, y, nSize, { weight: 800, color: ink, maxWidth: CIRCLE * 0.6, tracking: 0.08, align: 'center', turn });
  y += gap + CAP * pSize;
  b.text(price, cx, y, pSize, { weight: 900, color: ink, maxWidth: CIRCLE * 0.84, align: 'center', turn });
  if (old) b.text(old, cx, y + gap + CAP * oSize, oSize, { weight: 750, color: ink, maxWidth: CIRCLE * 0.8, align: 'center', turn });
  return { width, height, ops: b.ops };
}

// The scene of one format of the shop banner. Same design in, same scene out. Coupon Rot has no square format; the ad
// formats are drawn only as ad assets (composeAdAsset, always on paper).
export function composeBanner(d: BannerDesign, format: BannerFormat): Scene {
  if (format !== 'square' && isAdFormat(format)) throw new Error('Werbeformate zeichnet nur composeAdAsset (immer auf Papier).');
  if (d.template === 'photo') return composePhoto(d, format);
  if (format === 'square') throw new Error('Coupon Rot hat kein quadratisches Format.');
  return composeRed(d, format);
}

// ---------------------------------------------------------------------------------------------
// Ad assets ("Werbemittel", docs/WERBEMITTEL.md)
// ---------------------------------------------------------------------------------------------
// Every ad asset is the menu's banner in the Coupon Foto frame on paper (owner, 04.11.2026: "alle Werbemittel erst mal
// beige"): the logo directly on the paper, the title red, the price circle red. No colour rotation: the banner's own
// colour (and a stored Coupon Rot) is ignored here; the shop banners keep their colours.
export const AD_BACKGROUND = PAPER;
// Google Ads takes only JPG and PNG; PNG keeps the flat paper and the lettering crisp.
export const AD_IMAGE_TYPE = 'image/png' as const;
export function composeAdAsset(d: BannerDesign, format: AdFormat): Scene {
  if (!isAdFormat(format)) throw new Error('Unbekanntes Werbeformat.');
  return composePhoto({ ...d, template: 'photo', color: AD_BACKGROUND }, format);
}
// The empty frame of an ad asset on paper at a size of the format's proportions (default: the format's own size): the ink
// border and the logo exactly where composeAdAsset puts them, the rest free paper. The social media templates
// (socialAssets.ts) are this frame.
export function composeAdFrame(format: AdFormat, logoAspect: number, size: { width: number; height: number } = BANNER_SIZES[format]): Scene {
  if (!isAdFormat(format)) throw new Error('Unbekanntes Werbeformat.');
  if (!okAspect(logoAspect)) throw new Error('Für die Vorlage fehlt das Logo des Betriebs (Einstellungen › Logo).');
  const own = BANNER_SIZES[format];
  if (Math.abs(size.width / size.height - own.width / own.height) > 1e-9) throw new Error('Die Größe passt nicht zum Seitenverhältnis des Formats.');
  const { u, W, H, L, T, column } = photoFrame(format, size.width, size.height), b = new Builder(u);
  b.rect(0, 0, W, H, AD_BACKGROUND);
  paperBorder(b, W, H);
  const { w, h } = logoBox(logoAspect, column);
  b.ops.push({ op: 'logo', x: b.p(L), y: b.p(T + PLATE_Y + (LOGO_H - h) / 2), w: b.p(w), h: b.p(h) });
  return { width: size.width, height: size.height, ops: b.ops };
}
// The logo images on paper (opaque: Google draws a transparent logo on white). logoAspect: width / height of the
// restaurant's logo (the wordmark); markAspect: of its square mark, only the figure without the lettering (owner,
// 04.11.2026). The 1:1 shows the mark when the restaurant has one, else the wordmark; the 4:1 always the wordmark. Each
// fits into the centre 80 % (Google's safe zone), the wordmark in the 1:1 at most half as high.
export function composeLogoAsset(format: LogoFormat, a: { logoAspect?: number | null; markAspect?: number | null }): Scene {
  const { width, height } = LOGO_SIZES[format], ok = (v: number | null | undefined): v is number => !!v && Number.isFinite(v) && v > 0;
  const mark = format === 'logoSquare' && ok(a.markAspect);
  const aspect = mark ? a.markAspect! : a.logoAspect;
  if (!ok(aspect)) throw new Error('Für das Logo-Bild fehlt das Logo des Betriebs (Einstellungen › Logo).');
  const boxW = width * 0.8, boxH = height * 0.8 * (format === 'logoSquare' && !mark ? 0.5 : 1);
  const w = Math.min(boxW, boxH * aspect), h = w / aspect, r = (v: number) => Math.round(v * 100) / 100;
  return { width, height, ops: [{ op: 'rect', x: 0, y: 0, w: width, h: height, fill: AD_BACKGROUND },
    { op: mark ? 'mark' : 'logo', x: r((width - w) / 2), y: r((height - h) / 2), w: r(w), h: r(h) }] };
}

// ---------------------------------------------------------------------------------------------
// Painting (browser)
// ---------------------------------------------------------------------------------------------
export const BANNER_FONT = '"Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif';
export const BANNER_WEIGHTS = [600, 650, 750, 800, 850, 900] as const;
export type Photo = CanvasImageSource & { width: number; height: number };
// The other images of a scene: the restaurant's logo (logo op), its square mark (mark op, only the figure; the square
// logo asset) and the cut-out product image (cutout op).
export type SceneImages = { logo?: Photo | null; mark?: Photo | null; cutout?: Photo | null };
type Ctx = CanvasRenderingContext2D;

function fillOf(ctx: Ctx, fill: Fill): string | CanvasGradient {
  if (typeof fill === 'string') return fill;
  const g = ctx.createRadialGradient(fill.x, fill.y, 0, fill.x, fill.y, fill.r);
  for (const [at, color] of fill.stops) g.addColorStop(at, color);
  return g;
}
// Draws the scene at scale (1 = the export size). photos[slot] is the loaded photo of that slot; a missing one leaves a
// plain paper tile; a missing logo or cut-out leaves its place empty. A text the real font sets wider than its maxWidth
// is set smaller (never squeezed or cut).
export function paintBanner(ctx: Ctx, scene: Scene, photos: readonly (Photo | null | undefined)[], scale = 1, images: SceneImages = {}) {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.imageSmoothingQuality = 'high';
  for (const op of scene.ops) {
    ctx.save();
    if ('turn' in op && op.turn) { ctx.translate(op.turn.cx, op.turn.cy); ctx.rotate((op.turn.deg * Math.PI) / 180); ctx.translate(-op.turn.cx, -op.turn.cy); }
    if ('shadow' in op && op.shadow) { ctx.shadowColor = op.shadow.color; ctx.shadowBlur = op.shadow.blur * scale; ctx.shadowOffsetY = op.shadow.y * scale; }
    if (op.op === 'rect') { ctx.fillStyle = fillOf(ctx, op.fill); ctx.fillRect(op.x, op.y, op.w, op.h); }
    else if (op.op === 'circle') {
      ctx.beginPath(); ctx.arc(op.cx, op.cy, op.r, 0, Math.PI * 2);
      ctx.fillStyle = fillOf(ctx, op.fill); ctx.fill();
    } else if (op.op === 'text') {
      const setFont = (size: number) => {
        ctx.font = `${op.weight} ${size}px ${BANNER_FONT}`;
        if ('letterSpacing' in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = `${Math.round(op.tracking * size * 100) / 100}px`;
      };
      setFont(op.size);
      const wide = ctx.measureText?.(op.text)?.width;
      if (typeof wide === 'number' && wide > op.maxWidth) setFont(op.size * (op.maxWidth / wide));
      ctx.textAlign = op.align; ctx.textBaseline = 'alphabetic'; ctx.fillStyle = op.color;
      if (op.alpha !== undefined) ctx.globalAlpha = op.alpha;
      ctx.fillText(op.text, op.x, op.y, op.maxWidth);
    } else if (op.op === 'logo' || op.op === 'mark') {
      const logo = op.op === 'logo' ? images.logo : images.mark;
      if (logo && logo.width && logo.height) ctx.drawImage(logo, op.x, op.y, op.w, op.h);
    } else if (op.op === 'cutout') {
      // Contain, anchored at the bottom right of the image area (it runs past the banner's edges).
      const image = images.cutout;
      if (image && image.width && image.height) {
        const s = Math.min(op.w / image.width, op.h / image.height), w = image.width * s, h = image.height * s;
        ctx.drawImage(image, op.x + op.w - w, op.y + op.h - h, w, h);
      }
    } else {
      const image = photos[op.slot];
      ctx.beginPath(); ctx.rect(op.x, op.y, op.w, op.h); ctx.clip();
      if (image && image.width && image.height) {
        // Cover: the photo fills the tile, centred.
        const s = Math.max(op.w / image.width, op.h / image.height), w = image.width * s, h = image.height * s;
        ctx.drawImage(image, op.x + (op.w - w) / 2, op.y + (op.h - h) / 2, w, h);
      } else { ctx.fillStyle = '#f1e4c8'; ctx.fillRect(op.x, op.y, op.w, op.h); }
    }
    ctx.restore();
  }
  ctx.restore();
}

// Inter is self-hosted (main.tsx); a canvas draws with a font only once it is loaded, so every weight the banner uses
// is loaded first (with the Latin and Latin Extended letters, e.g. "Ş Ğ İ"). Without the Font Loading API (or offline)
// the browser's fallback is used.
export async function preloadBannerFonts(fonts: Pick<FontFaceSet, 'load'> | undefined = typeof document === 'undefined' ? undefined : document.fonts) {
  if (!fonts) return;
  await Promise.all(BANNER_WEIGHTS.map(w => fonts.load(`${w} 64px "Inter Variable"`, 'MENÜ Köfte ÄÖÜ ÇŞĞİ 0123456789 € × + · …').catch(() => []))).catch(() => {});
}
// An image for the canvas, or null when it cannot be loaded (or there is no browser). Addresses of other sites load with
// CORS, so the canvas can still be exported (an address without CORS fails here instead of breaking the export).
export function loadCanvasImage(src: string): Promise<HTMLImageElement | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise(resolve => {
    const image = new Image();
    if (/^https?:/i.test(src)) image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}
// The photos of a composition, loaded for the canvas. Only own product photos (compositionPhotos) reach this; a photo
// that cannot be loaded is null (the preview leaves its tile empty, renderBannerFiles refuses).
export async function loadBannerPhotos(paths: readonly string[], urlOf: (path: string) => string): Promise<(HTMLImageElement | null)[]> {
  return Promise.all(paths.map(path => loadCanvasImage(urlOf(path))));
}
// The width / height an SVG declares in its viewBox (null without one).
export function svgAspect(svg: string): number | null {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? '';
  const box = /\bviewBox\s*=\s*["']([^"']*)["']/i.exec(root)?.[1].trim().split(/[\s,]+/).map(Number) ?? [];
  return box.length === 4 && box[2] > 0 && box[3] > 0 ? box[2] / box[3] : null;
}
// The restaurant's logo for the canvas and its width / height for BannerDesign.logoAspect, or null when it cannot be
// loaded or drawn. An SVG without width and height has no size of its own (browsers report 300 x 150 or 0), so its
// proportions come from its viewBox.
export async function loadBannerLogo(src: string, fetchText: (url: string) => Promise<string> = url => fetch(url).then(r => (r.ok ? r.text() : ''))) {
  const image = await loadCanvasImage(src);
  if (!image || !(image.width > 0 && image.height > 0)) return null;
  const svg = /\.svg(?:[?#]|$)/i.test(src) ? svgAspect(await fetchText(src).catch(() => '')) : null;
  return { image, aspect: svg ?? image.width / image.height };
}

type Encode = (canvas: HTMLCanvasElement, types: BannerImage['type'][]) => Promise<BannerImage>;
// A scene drawn at its export size and encoded as the first of types the browser writes (encode is menuBannerImage.ts's).
async function renderScene(scene: Scene, photos: readonly (Photo | null)[], images: SceneImages, encode: Encode, types: BannerImage['type'][]) {
  const canvas = document.createElement('canvas');
  canvas.width = scene.width; canvas.height = scene.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Der Browser kann das Banner nicht zeichnen.');
  paintBanner(ctx, scene, photos, 1, images);
  return encode(canvas, types);
}
// One format of the shop banner (WebP where the browser writes it, else JPEG).
export async function renderBannerImage(d: BannerDesign, format: BannerFormat, photos: readonly (Photo | null)[], images: SceneImages, encode: Encode) {
  return renderScene(composeBanner(d, format), photos, images, encode, ['image/webp', 'image/jpeg']);
}
// One ad asset as PNG (never WebP: Google Ads takes only JPG and PNG). photos: loadRenderPhotos'; images.logo: the loaded
// logo when the design draws one (logoAspect), so no ad asset goes out without its logo.
export async function renderAdImage(d: BannerDesign, format: AdFormat, photos: readonly (Photo | null)[], images: SceneImages, encode: Encode) {
  const scene = composeAdAsset(d, format);
  if (d.logoAspect && !images.logo) throw new Error('Das Logo konnte nicht geladen werden. Bitte erneut versuchen.');
  return renderScene(scene, photos, images, encode, [AD_IMAGE_TYPE]);
}
// Any scene of the ad assets (e.g. the social media images, socialAssets.ts) as PNG.
export async function renderAdScene(scene: Scene, images: SceneImages, encode: Encode) {
  return renderScene(scene, [], images, encode, [AD_IMAGE_TYPE]);
}
// One logo image as PNG. logo / mark: the loaded wordmark and square mark with their width / height (loadBannerLogo's);
// the square mark is optional (without it the 1:1 shows the wordmark).
export async function renderLogoAsset(format: LogoFormat, logo: { image: Photo; aspect: number } | null, mark: { image: Photo; aspect: number } | null, encode: Encode) {
  const scene = composeLogoAsset(format, { logoAspect: logo?.aspect, markAspect: mark?.aspect });
  return renderScene(scene, [], { logo: logo?.image, mark: mark?.image }, encode, [AD_IMAGE_TYPE]);
}
// The photos of a banner for rendering it as files. Throws on a photo that is not the restaurant's own or that cannot be
// loaded, so no banner with an empty tile is published.
export async function loadRenderPhotos(tenantId: string, photoPaths: readonly string[], urlOf: (path: string) => string) {
  if (!photoPaths.every(p => isOwnPhotoPath(tenantId, p))) throw new Error('Das Banner nutzt nur eigene Produktfotos aus dem Sortiment.');
  await preloadBannerFonts();
  const photos = await loadBannerPhotos(photoPaths, urlOf);
  if (photos.some(p => !p)) throw new Error('Ein Produktfoto konnte nicht geladen werden. Bitte erneut versuchen.');
  return photos;
}
// Both stored formats as files for the banner bucket: the carousel (1600 x 900, the shop's menu row and the top of the
// menu dialog) and the card (1200 x 900). images: the loaded logo when the design draws one (logoAspect).
export async function renderBannerFiles(tenantId: string, d: BannerDesign, photoPaths: readonly string[], urlOf: (path: string) => string,
  encode: Encode, images: SceneImages = {}): Promise<Record<BannerPreset, BannerImage>> {
  const photos = await loadRenderPhotos(tenantId, photoPaths, urlOf);
  if (d.logoAspect && !images.logo) throw new Error('Das Logo konnte nicht geladen werden. Bitte erneut versuchen.');
  if (d.cutout && !images.cutout) throw new Error('Das KI-Bild konnte nicht geladen werden. Bitte erneut versuchen.');
  const out = {} as Record<BannerPreset, BannerImage>;
  for (const preset of ['carousel', 'card'] as const) out[preset] = await renderBannerImage(d, preset, photos, images, encode);
  return out;
}
