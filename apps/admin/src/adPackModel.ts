// The Werbemittel pack of a menu (docs/WERBEMITTEL.md, Marketing -> Werbemittel): the snapshot of the menu's banner with
// today's shop prices, the contents, the texts (adCopy.ts) and the owner's approval, stored in public.ad_asset_packs
// (migration 202611033001) through save_ad_asset_pack_v1 / approve_ad_asset_pack_v1. The images are never stored: they
// are drawn again from the snapshot (composeAdAsset, always on paper) and packed into a ZIP in the browser. Nothing is
// posted anywhere and no AI is called.
import { adCopy, checkAdCopy, effectiveHashtags, textLength, AD_LIMITS, type AdCopy, type AdCopyIssue } from './adCopy';
import {
  AD_FORMATS, BANNER_SIZES, LOGO_SIZES, NO_PRICE, bannerAltText, bannerPrice, formatSafeArea, normalizeComposition, savingShown,
  type AdFormat, type BannerDesign, type BannerOffer, type LogoFormat, type PublishedComposition,
} from './menuBannerCompose';

// ---------------------------------------------------------------------------------------------
// The stored pack
// ---------------------------------------------------------------------------------------------
export type AdPackStatus = 'draft' | 'approved';
export type AdPack = {
  id: string; productId: string; composition: PublishedComposition; lines: string[]; texts: AdCopy; status: AdPackStatus;
  updatedAt: string; approvedAt: string | null;
};
// What is stored and approved: exactly what the page shows.
export type AdPackContent = { composition: PublishedComposition; lines: string[]; texts: AdCopy };
export const AD_PACK_COLUMNS = 'id, product_id, composition, lines, texts, status, updated_at, approved_at';

const isText = (v: unknown): v is string => typeof v === 'string';
const texts = (v: unknown) => (Array.isArray(v) && v.every(isText) ? [...v] : null);
// The texts of a stored pack in the shape of adCopy, or null.
export function normalizeAdCopy(raw: any): AdCopy | null {
  const g = raw?.google, m = raw?.meta;
  const headlines = texts(g?.headlines), descriptions = texts(g?.descriptions);
  if (!headlines || !descriptions || !isText(g?.longHeadline) || !(isText(g?.businessName) || g?.businessName === null)) return null;
  if (!isText(m?.primaryText) || !isText(m?.headline) || !isText(m?.description) || !isText(raw?.tiktok?.caption) || !isText(raw?.post?.caption)) return null;
  return { google: { headlines, longHeadline: g.longHeadline, descriptions, businessName: g.businessName },
    meta: { primaryText: m.primaryText, headline: m.headline, description: m.description },
    tiktok: { caption: raw.tiktok.caption }, post: { caption: raw.post.caption } };
}
// A row of ad_asset_packs (snake case) or the answer of the RPCs (camel case), or null when it is malformed.
export function normalizeAdPack(raw: any): AdPack | null {
  if (!raw || typeof raw !== 'object') return null;
  const composition = normalizeComposition(raw.composition), copy = normalizeAdCopy(raw.texts), lines = texts(raw.lines);
  const productId = raw.productId ?? raw.product_id, status = raw.status;
  if (!composition || !copy || !lines || !isText(raw.id) || !isText(productId) || (status !== 'draft' && status !== 'approved')) return null;
  return { id: raw.id, productId, composition, lines, texts: copy, status, updatedAt: raw.updatedAt ?? raw.updated_at ?? '',
    approvedAt: raw.approvedAt ?? raw.approved_at ?? null };
}

type Db = any;
// The restaurant's packs (owners and admins read them; RLS).
export async function loadAdPacks(db: Db, tenantId: string): Promise<Map<string, AdPack>> {
  const { data, error } = await db.from('ad_asset_packs').select(AD_PACK_COLUMNS).eq('tenant_id', tenantId);
  if (error) throw new Error(error.message || 'Die Werbemittel konnten nicht geladen werden.');
  return new Map((Array.isArray(data) ? data : []).flatMap((row: unknown) => { const p = normalizeAdPack(row); return p ? [[p.productId, p]] : []; }));
}

// The business facts the texts use: its name, the shop's domain and its hashtags (tenants.ad_hashtags, null = default).
export type AdBusiness = { business: string; domain: string | null; hashtags: string[] };
export async function loadAdBusiness(db: Db, tenantId: string): Promise<AdBusiness> {
  const { data, error } = await db.from('tenants').select('name, domain, ad_hashtags').eq('id', tenantId).maybeSingle();
  if (error) throw new Error(error.message || 'Die Angaben des Betriebs konnten nicht geladen werden.');
  const business = typeof data?.name === 'string' ? data.name : '';
  return { business, domain: typeof data?.domain === 'string' && data.domain.trim() ? data.domain.trim() : null,
    hashtags: effectiveHashtags(Array.isArray(data?.ad_hashtags) ? data.ad_hashtags : null, business) };
}

// What the database refuses, in German (the hints of 202611033001).
const REFUSALS: Record<string, string> = {
  ai_not_allowed: 'Werbemittel gibt nur der Inhaber oder ein Admin frei, nicht Usta.',
  no_banner: 'Für dieses Menü gibt es noch kein Banner aus Produktfotos. Erst das Banner anlegen (Marketing → Banner).',
  banner_changed: 'Das Banner des Menüs wurde inzwischen geändert. Bitte die Seite neu laden.',
  price_changed: 'Der Shop-Preis des Menüs hat sich geändert. Bitte die Seite neu laden und das Paket mit dem neuen Preis freigeben.',
  no_price: NO_PRICE,
  invalid_texts: 'Ein Text fehlt oder ist länger als die Plattform erlaubt.',
  invalid_lines: 'Der Inhalt des Menüs lässt sich so nicht speichern.',
  invalid_composition: 'Das Banner des Menüs lässt sich so nicht übernehmen.',
  not_found: 'Das Menü gibt es nicht mehr.',
};
export function adPackError(error: { code?: string; hint?: string; message?: string } | null | undefined): string {
  if (error?.hint && REFUSALS[error.hint]) return REFUSALS[error.hint];
  if (error?.code === '42501') return 'Nur Inhaber und Admins eines aktiven Betriebs können Werbemittel speichern und freigeben.';
  return error?.message || 'Das hat nicht geklappt.';
}

// The texts as they are stored: NFC, without spaces at the ends (line breaks inside a post stay).
export function cleanCopy(copy: AdCopy): AdCopy {
  const t = (s: string) => s.normalize('NFC').trim();
  return { google: { headlines: copy.google.headlines.map(t), longHeadline: t(copy.google.longHeadline), descriptions: copy.google.descriptions.map(t),
    businessName: copy.google.businessName === null ? null : t(copy.google.businessName) },
    meta: { primaryText: t(copy.meta.primaryText), headline: t(copy.meta.headline), description: t(copy.meta.description) },
    tiktok: { caption: t(copy.tiktok.caption) }, post: { caption: t(copy.post.caption) } };
}
// Stores the content as a draft, or stores and approves it (approve); returns the stored pack.
export async function storeAdPack(db: Db, tenantId: string, productId: string, content: AdPackContent, approve: boolean): Promise<AdPack> {
  const { data, error } = await db.rpc(approve ? 'approve_ad_asset_pack_v1' : 'save_ad_asset_pack_v1', {
    p_tenant_id: tenantId, p_product_id: productId, p_composition: content.composition, p_lines: content.lines,
    p_texts: cleanCopy(content.texts), p_source: 'admin_ui' });
  if (error) throw new Error(adPackError(error));
  const pack = normalizeAdPack(data);
  if (!pack) throw new Error('Die Antwort der Datenbank ist unvollständig. Bitte die Seite neu laden.');
  return pack;
}

// ---------------------------------------------------------------------------------------------
// Snapshot, design, texts and staleness
// ---------------------------------------------------------------------------------------------
// The pack's snapshot of a banner: the banner's composition with today's offer drawn in (the "statt" sum only when the
// banner shows the saving and it is higher), the rule of publishedComposition.
export function packComposition(banner: PublishedComposition, offer: BannerOffer): PublishedComposition {
  const shown = savingShown({ showSaving: banner.showSaving, priceCents: offer.priceCents, singleCents: offer.singleCents });
  return { ...banner, priceCents: offer.priceCents, singleCents: shown ? offer.singleCents : null };
}
// What composeAdAsset draws for a snapshot (always on paper there). logoAspect: of the restaurant's logo, null = none.
export function packDesign(c: PublishedComposition, lines: readonly string[], logoAspect: number | null): BannerDesign {
  return { template: c.template, color: c.color, title: c.title, badge: c.badge, showSaving: c.showSaving, validUntil: c.validUntil,
    lines: [...lines], priceCents: c.priceCents, singleCents: c.singleCents, photoCount: c.photos.length, logoAspect,
    ...(c.cutout ? { cutout: true } : {}) };
}
// The texts from the fixed templates for a snapshot.
export function packCopy(c: PublishedComposition, lines: readonly string[], business: AdBusiness): AdCopy {
  return adCopy({ title: c.title, lines, priceCents: c.priceCents, singleCents: c.singleCents, showSaving: c.showSaving,
    business: business.business, domain: business.domain, hashtags: business.hashtags });
}
const designKey = (c: PublishedComposition) => { const { priceCents: _p, singleCents: _s, ...rest } = c; return JSON.stringify(rest, Object.keys(rest).sort()); };
// Why a stored pack no longer fits the menu: the prices drawn are not the ones today's offer would draw with the pack's
// own saving switch (packComposition, also a "statt" sum that is shown now; also: no offer), the banner was
// changed, the contents changed. Empty: the pack is current.
export type PackStale = 'price' | 'banner' | 'lines';
export function packStale(pack: Pick<AdPack, 'composition' | 'lines'>, banner: PublishedComposition | null | undefined, offer: BannerOffer | null | undefined,
  lines: readonly string[]): PackStale[] {
  const out: PackStale[] = [];
  const drawn = offer && packComposition(pack.composition, offer);
  if (!drawn || drawn.priceCents !== pack.composition.priceCents || drawn.singleCents !== pack.composition.singleCents) out.push('price');
  if (!banner || designKey(banner) !== designKey(pack.composition)) out.push('banner');
  if (JSON.stringify(pack.lines) !== JSON.stringify(lines)) out.push('lines');
  return out;
}
export const STALE_TEXT: Record<PackStale, string> = {
  price: 'Der Shop-Preis hat sich seit der Freigabe geändert.',
  banner: 'Das Banner des Menüs wurde seit der Freigabe geändert.',
  lines: 'Der Inhalt des Menüs hat sich seit der Freigabe geändert.',
};
export const sameContent = (a: AdPackContent, b: AdPackContent) =>
  JSON.stringify([a.composition, a.lines, cleanCopy(a.texts)], replacer) === JSON.stringify([b.composition, b.lines, cleanCopy(b.texts)], replacer);
// Object keys sorted, so the order a row comes back in does not count.
function replacer(_key: string, value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(k => [k, (value as Record<string, unknown>)[k]])) : value;
}

// ---------------------------------------------------------------------------------------------
// The text fields of the page (labels, limits) and the checker's issues in German
// ---------------------------------------------------------------------------------------------
export type CopyField = { key: string; group: 'google' | 'meta' | 'tiktok' | 'post'; label: string; limit: number; multiline?: boolean; optional?: boolean;
  get: (c: AdCopy) => string; set: (c: AdCopy, value: string) => AdCopy };
const at = <T,>(list: readonly T[], i: number, value: T) => list.map((x, j) => (j === i ? value : x));
export function copyFields(copy: AdCopy): CopyField[] {
  const L = AD_LIMITS;
  return [
    ...copy.google.headlines.map((_, i): CopyField => ({ key: `google.headlines.${i}`, group: 'google', label: `Anzeigentitel ${i + 1}`, limit: L.googleHeadline,
      get: c => c.google.headlines[i] ?? '', set: (c, v) => ({ ...c, google: { ...c.google, headlines: at(c.google.headlines, i, v) } }) })),
    { key: 'google.longHeadline', group: 'google', label: 'Langer Anzeigentitel', limit: L.googleLongHeadline,
      get: c => c.google.longHeadline, set: (c, v) => ({ ...c, google: { ...c.google, longHeadline: v } }) },
    ...copy.google.descriptions.map((_, i): CopyField => ({ key: `google.descriptions.${i}`, group: 'google', label: `Beschreibung ${i + 1}`, limit: L.googleDescription,
      get: c => c.google.descriptions[i] ?? '', set: (c, v) => ({ ...c, google: { ...c.google, descriptions: at(c.google.descriptions, i, v) } }) })),
    { key: 'google.businessName', group: 'google', label: 'Unternehmensname', limit: L.googleBusinessName,
      get: c => c.google.businessName ?? '', set: (c, v) => ({ ...c, google: { ...c.google, businessName: v } }) },
    { key: 'meta.primaryText', group: 'meta', label: 'Primärtext', limit: L.metaPrimaryText, multiline: true,
      get: c => c.meta.primaryText, set: (c, v) => ({ ...c, meta: { ...c.meta, primaryText: v } }) },
    { key: 'meta.headline', group: 'meta', label: 'Überschrift', limit: L.metaHeadline,
      get: c => c.meta.headline, set: (c, v) => ({ ...c, meta: { ...c.meta, headline: v } }) },
    { key: 'meta.description', group: 'meta', label: 'Beschreibung', limit: L.metaDescription, optional: true,
      get: c => c.meta.description, set: (c, v) => ({ ...c, meta: { ...c.meta, description: v } }) },
    { key: 'tiktok.caption', group: 'tiktok', label: 'Anzeigentext mit Hashtags', limit: L.tiktokCaption, multiline: true,
      get: c => c.tiktok.caption, set: (c, v) => ({ ...c, tiktok: { caption: v } }) },
    { key: 'post.caption', group: 'post', label: 'Post-Text mit Hashtags', limit: L.postCaption, multiline: true,
      get: c => c.post.caption, set: (c, v) => ({ ...c, post: { caption: v } }) },
  ];
}
export const COPY_GROUPS: Record<CopyField['group'], string> = {
  google: 'Google Ads (Performance Max, responsive Anzeigen)', meta: 'Meta (Facebook/Instagram-Anzeige)', tiktok: 'TikTok', post: 'Instagram-/Facebook-Post',
};
export const copyLength = (text: string) => textLength(text.trim());
// The checker's issues (checkAdCopy on the stored form of the texts) as German sentences.
export function copyIssues(copy: AdCopy): string[] {
  const fields = copyFields(copy), label = (field: string) => {
    const f = fields.find(x => x.key === field);
    if (f) return `${COPY_GROUPS[f.group].split(' (')[0]} · ${f.label}`;
    return field.startsWith('google') ? 'Google Ads' : field.startsWith('post') ? 'Instagram-/Facebook-Post' : field;
  };
  return checkAdCopy(cleanCopy(copy)).map((issue: AdCopyIssue) => ('problem' in issue
    ? `${label(issue.field)}: ${issue.problem}` : `${label(issue.field)}: ${issue.length} von höchstens ${issue.limit} Zeichen.`));
}

// ---------------------------------------------------------------------------------------------
// The ZIP: folder and file names, LIESMICH.txt, texte/texte.txt, texte/texte.json
// ---------------------------------------------------------------------------------------------
// A file-name part from a menu name: lowercase, umlauts written out (ä -> ae, ß -> ss), other accents dropped, every other
// character a hyphen ("Köfte Classic Menü" -> "koefte-classic-menue").
export function packSlug(name: string) {
  const s = name.normalize('NFC').toLocaleLowerCase('de-DE').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return s || 'menue';
}
// The pack's folder (and ZIP) name: Werbemittel_<date of approval>_<menu>.
export const packFolder = (date: string, menuName: string) => `Werbemittel_${date}_${packSlug(menuName)}`;
// The approval date (YYYY-MM-DD) in the browser's time zone, the restaurant's local day like "Gültig bis".
export function packDate(iso: string | null | undefined, now = new Date()) {
  const d = iso ? new Date(iso) : now, ok = !Number.isNaN(d.getTime()) ? d : now;
  return `${ok.getFullYear()}-${String(ok.getMonth() + 1).padStart(2, '0')}-${String(ok.getDate()).padStart(2, '0')}`;
}
const germanDate = (date: string) => `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}`;

export type PackImage = { kind: 'ad'; format: AdFormat; path: string; label: string; short: string }
  | { kind: 'logo'; format: LogoFormat; path: string; label: string; short: string };
const IMAGE_NAMES: Record<AdFormat | LogoFormat, { dir: string; name: string; label: string; short: string }> = {
  square: { dir: 'meta', name: 'feed_1x1', label: 'Facebook/Instagram Feed quadratisch', short: 'Meta Feed 1:1' },
  metaPortrait: { dir: 'meta', name: 'feed_4x5', label: 'Facebook/Instagram Feed hochkant', short: 'Meta Feed 4:5' },
  story: { dir: 'stories-reels-tiktok', name: '9x16', label: 'Stories, Reels, TikTok', short: 'Stories, Reels, TikTok 9:16' },
  googleLandscape: { dir: 'google-ads', name: 'bild_1.91x1', label: 'Google Ads Querformat', short: 'Google Ads 1,91:1' },
  googleSquare: { dir: 'google-ads', name: 'bild_1x1', label: 'Google Ads Quadrat', short: 'Google Ads 1:1' },
  googlePortrait: { dir: 'google-ads', name: 'bild_4x5', label: 'Google Ads Hochformat', short: 'Google Ads 4:5' },
  logoSquare: { dir: 'logo', name: 'logo_1x1', label: 'Google Ads Logo quadratisch', short: 'Logo 1:1' },
  logoWide: { dir: 'logo', name: 'logo_4x1', label: 'Google Ads Logo quer', short: 'Logo 4:1' },
};
// The eight images of a pack in the order of the ZIP and the page, each with its file path inside the pack's folder.
export const PACK_IMAGES: PackImage[] = [
  ...AD_FORMATS.map((format): PackImage => {
    const n = IMAGE_NAMES[format], { width, height } = BANNER_SIZES[format];
    return { kind: 'ad', format, path: `${n.dir}/${n.name}_${width}x${height}.png`, label: n.label, short: n.short };
  }),
  ...(['logoSquare', 'logoWide'] as const).map((format): PackImage => {
    const n = IMAGE_NAMES[format], { width, height } = LOGO_SIZES[format];
    return { kind: 'logo', format, path: `${n.dir}/${n.name}_${width}x${height}.png`, label: n.label, short: n.short };
  }),
];
export const imageSize = (image: PackImage) => (image.kind === 'ad' ? BANNER_SIZES[image.format] : LOGO_SIZES[image.format]);
// The area kept free of logo, texts and price (px from each edge), or null when the format has no platform zone. The
// logo images keep their logo in the centre 80 %.
export function imageZone(image: PackImage) {
  const { width, height } = imageSize(image);
  if (image.kind === 'logo') return { top: height * 0.1, right: width * 0.1, bottom: height * 0.1, left: width * 0.1 };
  const a = formatSafeArea(image.format);
  if (a.x === 0 && a.y === 0 && a.w === width && a.h === height) return null;
  return { top: a.y, right: width - a.x - a.w, bottom: height - a.y - a.h, left: a.x };
}
function zoneText(image: PackImage) {
  const z = imageZone(image), { width, height } = imageSize(image);
  if (!z) return '';
  const px = (v: number) => `${Math.round(v)} px`;
  if (image.kind === 'logo') return 'Logo in den mittleren 80 %';
  if (Math.abs(z.left - width * 0.1) < 1 && Math.abs(z.top - height * 0.1) < 1 && Math.abs(z.right - z.left) < 1 && Math.abs(z.bottom - z.top) < 1) {
    return 'Logo, Texte und Preis in den mittleren 80 %';
  }
  return `Logo, Texte und Preis frei von: oben ${px(z.top)}, unten ${px(z.bottom)}, links ${px(z.left)}, rechts ${px(z.right)}`;
}

export type PackFacts = { menuName: string; business: string; approvedDate: string; content: AdPackContent; design: BannerDesign; hasMark?: boolean };
const priceLine = (d: Pick<BannerDesign, 'showSaving' | 'priceCents' | 'singleCents'>) =>
  savingShown(d) ? `${bannerPrice(d.priceCents)} statt ${bannerPrice(d.singleCents!)} (Summe der Einzelpreise im Shop)` : bannerPrice(d.priceCents);

export function liesmich(f: PackFacts): string {
  const width = Math.max(...PACK_IMAGES.map(i => i.path.length), 'texte/texte.json'.length) + 2;
  const row = (path: string, text: string) => `  ${path.padEnd(width)}${text}`;
  const c = f.content.composition;
  return [
    `Werbemittel „${f.menuName}“ – ${f.business || 'Betrieb'}`,
    `Freigegeben am ${germanDate(f.approvedDate)} im Admin (Marketing → Werbemittel). Gezeichnet aus dem Banner des Menüs (Vorlage „Coupon Foto“),`,
    'immer auf Papier-Beige (#fbf1dc): Logo direkt auf dem Papier, Titel und Preis-Kreis rot.',
    'Nichts wird automatisch gepostet: die Bilder und Texte lädst du selbst bei Meta, TikTok und Google Ads hoch.',
    '',
    'Inhalt',
    ...PACK_IMAGES.map(i => {
      const { width: w, height: h } = imageSize(i), zone = zoneText(i);
      return row(i.path, `${i.label}, ${w} × ${h} px${zone ? ` (${zone})` : ''}`);
    }),
    row('texte/texte.txt', 'Texte je Plattform mit Zeichenzahl'),
    row('texte/texte.json', 'dieselben Texte maschinenlesbar'),
    '',
    `Preis: ${priceLine(f.design)} – der Shop-Preis des Menüs bei der Freigabe. Ändert sich der Preis, zeigt der Admin das Paket als veraltet;`,
    'dann das Paket neu freigeben und neu herunterladen.',
    ...(c.validUntil ? [`Gültig bis ${germanDate(c.validUntil)} (steht im Bild).`] : []),
    ...(f.hasMark ? [] : ['Logo 1:1: vorerst das Schriftlogo des Betriebs; eine Bildmarke nur mit der Figur gibt es noch nicht.']),
    'TikTok veröffentlicht seine Schutzzonen nur als Vorlage im Ads Manager: vor der ersten Kampagne das 9:16-Bild einmal damit prüfen.',
    '',
  ].join('\n');
}

type Check = { where: string; text: string; chars: number; limit: number; ok: boolean };
function textChecks(copy: AdCopy, alt: string): Check[] {
  const L = AD_LIMITS, out: Check[] = [];
  const add = (where: string, text: string | null, limit: number) => { const t = text ?? ''; out.push({ where, text: t, chars: textLength(t), limit, ok: textLength(t) <= limit && (!!t.trim() || where === 'Meta Beschreibung') }); };
  copy.google.headlines.forEach((t, i) => add(`Google Anzeigentitel ${i + 1}`, t, L.googleHeadline));
  add('Google langer Anzeigentitel', copy.google.longHeadline, L.googleLongHeadline);
  copy.google.descriptions.forEach((t, i) => add(`Google Beschreibung ${i + 1}`, t, L.googleDescription));
  add('Google Unternehmensname', copy.google.businessName, L.googleBusinessName);
  add('Meta Primärtext', copy.meta.primaryText, L.metaPrimaryText);
  add('Meta Überschrift', copy.meta.headline, L.metaHeadline);
  add('Meta Beschreibung', copy.meta.description, L.metaDescription);
  add('TikTok Anzeigentext (mit Hashtags)', copy.tiktok.caption, L.tiktokCaption);
  add('Instagram-/Facebook-Post', copy.post.caption, L.postCaption);
  add('Alt-Text (Barrierefreiheit)', alt, 1000);
  return out;
}
export function texteTxt(f: PackFacts): string {
  const copy = cleanCopy(f.content.texts), alt = bannerAltText(f.design), checks = textChecks(copy, alt);
  const line = (c: Check) => `${c.where} (${c.chars}/${c.limit}): ${c.text}`;
  const of = (prefix: string) => checks.filter(c => c.where.startsWith(prefix));
  return [
    `Texte für „${f.menuName}“ – freigegeben am ${germanDate(f.approvedDate)}.`,
    'Aus festen Vorlagen mit den Fakten des Menüs (Name, Inhalt, Shop-Preis) und des Betriebs, im Admin geprüft und freigegeben.',
    'Zahl in Klammern = Zeichen / Grenze der Plattform.',
    '',
    '== Google Ads (Performance Max / responsive Anzeigen) ==', ...of('Google').map(line), '',
    '== Meta (Facebook / Instagram Anzeige) ==', ...of('Meta').map(line), '',
    '== TikTok ==', ...of('TikTok').map(line), '',
    `== Instagram / Facebook Post (organisch) (${textLength(copy.post.caption)}/${AD_LIMITS.postCaption}) ==`, copy.post.caption, '',
    '== Alt-Text (Barrierefreiheit) ==', alt, '',
  ].join('\n');
}
export function texteJson(f: PackFacts): string {
  const copy = cleanCopy(f.content.texts), alt = bannerAltText(f.design), c = f.content.composition;
  return `${JSON.stringify({
    menu: { name: f.menuName, business: f.business, title: c.title, lines: f.content.lines, priceCents: c.priceCents, singleCents: c.singleCents,
      validUntil: c.validUntil },
    approvedDate: f.approvedDate,
    texts: { ...copy, alt },
    checks: textChecks(copy, alt),
  }, null, 2)}\n`;
}
// The text files of the pack (paths inside its folder).
export function packTextFiles(f: PackFacts): { path: string; text: string }[] {
  return [{ path: 'LIESMICH.txt', text: liesmich(f) }, { path: 'texte/texte.txt', text: texteTxt(f) }, { path: 'texte/texte.json', text: texteJson(f) }];
}
