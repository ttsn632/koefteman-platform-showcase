// Ad texts for the Werbemittel pack (docs/WERBETEXTE.md): fixed German templates filled only with facts of the menu
// and the business: the banner title, the menu's lines (menuBannerLines), the shop's price and, when the banner shows
// it, the "statt" sum of today's single prices (savingShown), the business name, its domain and its hashtag list
// (tenants.ad_hashtags, migration 202611032801). No AI and no network: the same menu always gives the same texts, and
// no text can claim more than the banner does. Rewording by Usta can come later; its result must pass checkAdCopy too.
//
// Every text is checked against its platform limit, counted in Unicode code points after NFC normalisation (so "ö"
// typed as "o" + combining dots counts once). Each text has a chain of shorter variants ending in a fixed text that
// always fits; a list of the menu's contents is shortened by whole items ("A, B und mehr"), never inside a word.
import { bannerPrice, savingShown } from './menuBannerCompose';

// Platform limits in characters. Google: Performance Max and responsive display ads (headline 30, long headline 90,
// description 90, business name 25). Meta: headline and link description 27; the primary text is capped at 125 so
// it is not cut behind "Mehr". TikTok: ad text 100 including hashtags. Instagram/Facebook post: 2200, at most 30
// hashtags (Instagram).
export const AD_LIMITS = {
  googleHeadline: 30, googleLongHeadline: 90, googleDescription: 90, googleBusinessName: 25,
  metaPrimaryText: 125, metaHeadline: 27, metaDescription: 27,
  tiktokCaption: 100, postCaption: 2200,
} as const;
export type AdLimit = keyof typeof AD_LIMITS;
export const MAX_HASHTAGS = 30;
export const HASHTAG_MAX_LENGTH = 50;
// Google requires at least 3 headlines and 2 descriptions per asset group; the pack offers up to 5 and 3.
export const GOOGLE_HEADLINES = { min: 3, max: 5 } as const;
export const GOOGLE_DESCRIPTIONS = { min: 2, max: 3 } as const;

// Fixed texts that fit every limit they are used for (the last variant of a chain).
const ORDER_NOW = 'Jetzt online bestellen';
const ORDER_IN_SHOP = 'Direkt im Shop bestellen';

// A text as it is published: NFC, single spaces, no space at the ends.
export const tidy = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim();
// The length a platform counts: code points in NFC (a line break counts too).
export const textLength = (text: string) => [...text.normalize('NFC')].length;
export const fits = (text: string, limit: number) => textLength(text) <= limit;

type Candidate = string | null | undefined | false;
// The first candidate (tidied) that is not empty and fits the limit, or null.
export function pick(limit: number, ...candidates: Candidate[]): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const text = tidy(candidate);
    if (text && fits(text, limit)) return text;
  }
  return null;
}

// The longest beginning of the text that ends after a whole word and fits the limit, without a dangling separator
// (",", ":", "+", "–" ...); null when not even the first word fits. For texts edited by hand, which have no variants.
export function shortenAtWord(text: string, limit: number): string | null {
  const words = tidy(text).split(' ').filter(Boolean);
  let out: string | null = null;
  for (let n = 1; n <= words.length; n++) {
    const candidate = words.slice(0, n).join(' ').replace(/[\s,;:+\-–—·/&]+$/u, '');
    if (!candidate) continue;
    if (!fits(candidate, limit)) break;
    out = candidate;
  }
  return out;
}

// "A", "A und B", "A, B und C".
export function germanList(items: readonly string[]): string {
  const parts = items.map(tidy).filter(Boolean);
  return parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} und ${parts[parts.length - 1]}`;
}
// The menu's contents from the full list down to the first item: "A, B und C", "A, B und mehr", "A und mehr". A shorter
// variant names fewer items and says there is more, so it never claims less than the menu holds.
export function contentVariants(lines: readonly string[]): string[] {
  const parts = lines.map(tidy).filter(Boolean);
  if (!parts.length) return [];
  const out = [germanList(parts)];
  for (let n = parts.length - 1; n >= 1; n--) out.push(`${parts.slice(0, n).join(', ')} und mehr`);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Hashtags (tenants.ad_hashtags; null = the default of the business)
// ---------------------------------------------------------------------------------------------
// One hashtag: "#" and 1-49 letters (also umlauts), digits or "_" - the rule of tenants_ad_hashtags_check.
const HASHTAG = /^#[\p{L}\p{N}_]{1,49}$/u;
export const isHashtag = (tag: string) => HASHTAG.test(tag) && tag === tag.normalize('NFC');
// The default of a business without its own list: its name as one tag ("Köfteman" -> "#köfteman", "Restaurant Roma"
// -> "#restaurantroma"); none when the name has no letters or digits.
export function defaultHashtags(business: string): string[] {
  const word = [...business.normalize('NFC').toLocaleLowerCase('de-DE').replace(/[^\p{L}\p{N}_]/gu, '')].slice(0, HASHTAG_MAX_LENGTH - 1).join('');
  return word ? [`#${word}`] : [];
}
// The list the texts use: the stored one (also an empty one: the owner wants none), else the default.
export const effectiveHashtags = (stored: readonly string[] | null | undefined, business: string) => (stored ? [...stored] : defaultHashtags(business));

// The admin field: hashtags separated by spaces, commas or line breaks, "#" optional. Duplicates (ignoring case) are
// dropped. problem: the first reason the list cannot be saved, in German.
export function parseHashtags(text: string): { tags: string[]; problem: string | null } {
  const tags: string[] = [], seen = new Set<string>();
  for (const token of text.normalize('NFC').split(/[\s,;]+/u).filter(Boolean)) {
    const tag = `#${token.replace(/^#+/u, '')}`;
    if (!isHashtag(tag)) {
      return { tags, problem: `„${token}“ ist kein gültiger Hashtag: nur Buchstaben, Ziffern und _ (höchstens ${HASHTAG_MAX_LENGTH - 1} Zeichen nach dem #).` };
    }
    const key = tag.toLocaleLowerCase('de-DE');
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  if (tags.length > MAX_HASHTAGS) return { tags, problem: `Höchstens ${MAX_HASHTAGS} Hashtags (Instagram zeigt nicht mehr).` };
  return { tags, problem: null };
}
export const hashtagText = (tags: readonly string[]) => tags.join(' ');

// The setting on the tenant row, read and written the way the admin does it (Einstellungen -> Werbetexte); an API client
// with an owner's or admin's JWT does the same. The database checks the list again (tenants_ad_hashtags_check) and lets
// only owners and admins of an active business write it (tenants_update_manager).
type TenantsDb = { from(table: 'tenants'): any };
export type AdHashtagSetting = { business: string; stored: string[] | null };
export async function loadAdHashtags(db: TenantsDb, tenantId: string): Promise<AdHashtagSetting> {
  const { data, error } = await db.from('tenants').select('name,ad_hashtags').eq('id', tenantId).maybeSingle();
  if (error) throw new Error(error.message || 'Die Hashtags konnten nicht geladen werden.');
  return { business: data?.name ?? '', stored: Array.isArray(data?.ad_hashtags) ? data.ad_hashtags : null };
}
const NOT_ALLOWED = 'Nur Inhaber und Admins eines aktiven Betriebs können die Hashtags ändern.';
// tags: the list to store ([] = none), null = back to the default. Returns what is stored afterwards.
export async function saveAdHashtags(db: TenantsDb, tenantId: string, tags: readonly string[] | null): Promise<string[] | null> {
  const { data, error } = await db.from('tenants').update({ ad_hashtags: tags ? [...tags] : null }).eq('id', tenantId).select('ad_hashtags').maybeSingle();
  if (error) {
    if (error.code === '23514') throw new Error('Die Hashtags haben nicht das richtige Format (höchstens 30, nur Buchstaben, Ziffern und _).');
    throw new Error(error.code === '42501' ? NOT_ALLOWED : error.message || 'Speichern fehlgeschlagen.');
  }
  // Row-level security filters the row out instead of refusing: nothing updated means no right to write it.
  if (!data) throw new Error(NOT_ALLOWED);
  return Array.isArray(data.ad_hashtags) ? data.ad_hashtags : null;
}

// ---------------------------------------------------------------------------------------------
// The texts
// ---------------------------------------------------------------------------------------------
// title: the banner title; lines: menuBannerLines of the menu; priceCents/singleCents/showSaving: as the banner draws
// them (the "statt" sum only when savingShown); business: the business name; domain: the shop's domain or null;
// hashtags: effectiveHashtags of the business.
export type AdCopyInput = {
  title: string; lines: readonly string[]; priceCents: number; singleCents: number | null; showSaving: boolean;
  business: string; domain?: string | null; hashtags: readonly string[];
};
export type AdCopy = {
  google: { headlines: string[]; longHeadline: string; descriptions: string[]; businessName: string | null };
  meta: { primaryText: string; headline: string; description: string };
  tiktok: { caption: string };
  post: { caption: string };
};

// The first fitting candidates, without repeating a text (Google refuses duplicate headlines), at most max.
function distinct(limit: number, max: number, groups: Candidate[][]): string[] {
  const out: string[] = [], seen = new Set<string>();
  for (const group of groups) {
    if (out.length >= max) break;
    const text = pick(limit, ...group.filter(c => c && !seen.has(tidy(c).toLocaleLowerCase('de-DE'))));
    if (!text) continue;
    seen.add(text.toLocaleLowerCase('de-DE'));
    out.push(text);
  }
  return out;
}

// The body with as many hashtags (from the front) as fit; null when not even the first one fits.
function withTags(limit: number, body: string, tags: readonly string[]): string | null {
  for (let n = tags.length; n >= 1; n--) {
    const text = pick(limit, `${body} ${hashtagText(tags.slice(0, n))}`);
    if (text) return text;
  }
  return null;
}

export function adCopy(input: AdCopyInput): AdCopy {
  // The banner always has a title (compositionProblem); "Menü" only keeps the texts readable without one.
  const title = tidy(input.title) || 'Menü', business = tidy(input.business), domain = input.domain ? tidy(input.domain) : '';
  const p = bannerPrice(input.priceCents), old = savingShown(input) ? bannerPrice(input.singleCents!) : null;
  const statt = old ? ` statt ${old}` : '';
  const contents = contentVariants(input.lines), lines = input.lines.map(tidy).filter(Boolean);
  const menuFor = `Menü für ${p}`;
  const tags = input.hashtags.map(t => t.normalize('NFC')).filter(isHashtag);
  const L = AD_LIMITS;
  // A candidate that names the business only when there is a name.
  const at = (text: string) => (business ? text : null);

  // Google: no exclamation mark in a headline (editorial policy), so candidates with one are skipped.
  const noBang = (groups: Candidate[][]) => groups.map(g => g.map(c => (c && !c.includes('!') ? c : null)));
  const headlines = distinct(L.googleHeadline, GOOGLE_HEADLINES.max, noBang([
    [title, menuFor],
    [`${title} ${p}`, menuFor],
    old ? [`Nur ${p}${statt}`, `Nur ${p}`] : [],
    [ORDER_NOW],
    [lines.slice(0, 2).join(' + '), lines[0]],
    [ORDER_IN_SHOP],
    [at(`Bei ${business} bestellen`), 'Online bestellen'],
  ]));
  const longHeadline = pick(L.googleLongHeadline, ...contents.map(c => `${title}: ${c} für ${p}`), `${title} für ${p}`, menuFor) ?? ORDER_NOW;
  const descriptions = distinct(L.googleDescription, GOOGLE_DESCRIPTIONS.max, [
    [...contents.map(c => at(`${c}. Jetzt bei ${business} online bestellen.`)), ...contents.map(c => `${c}. ${ORDER_NOW}.`),
      at(`${title} jetzt bei ${business} online bestellen.`), `${title} jetzt online bestellen.`, `${ORDER_NOW}.`],
    old ? [at(`Nur ${p}${statt} einzeln. Direkt im Shop von ${business} bestellen.`), `Nur ${p}${statt} einzeln. ${ORDER_IN_SHOP}.`, `Nur ${p}${statt} einzeln.`]
      : [at(`${title} für ${p}. Direkt im Shop von ${business} bestellen.`), `${title} für ${p}. ${ORDER_IN_SHOP}.`, `${menuFor}. ${ORDER_IN_SHOP}.`],
    domain ? [`${title} auf ${domain} bestellen.`, `Jetzt auf ${domain} bestellen.`] : [at(`${title} direkt im Shop von ${business} bestellen.`), `${ORDER_IN_SHOP}.`],
    [`${ORDER_IN_SHOP}.`],
  ]);

  // Meta: the primary text names the contents and the price; headline and description stay short.
  const primaryText = pick(L.metaPrimaryText, ...contents.map(c => `${title}: ${c} für nur ${p}${statt}. Jetzt online bestellen!`),
    `${title} für nur ${p}${statt}. Jetzt online bestellen!`, `${menuFor}${statt}. Jetzt online bestellen!`, `${menuFor}. Jetzt online bestellen!`) ?? `${ORDER_NOW}!`;
  const metaHeadline = pick(L.metaHeadline, `${title} ${p}`, title, menuFor) ?? ORDER_NOW;
  const metaDescription = pick(L.metaDescription, old && `Nur ${p}${statt}`, ORDER_NOW) ?? ORDER_NOW;

  // TikTok: the first body that fits with at least the first hashtag (the others are dropped from the end), else the
  // first body that fits without hashtags.
  const tiktokBodies = [`${title} für ${p}${statt} – jetzt online bestellen!`, `${title} für ${p} – jetzt bestellen!`,
    `${menuFor}${statt} – jetzt online bestellen!`, `${menuFor} – jetzt bestellen!`];
  const tiktokCaption = (tags.length ? tiktokBodies.map(b => withTags(L.tiktokCaption, b, tags)).find(Boolean) : null)
    ?? pick(L.tiktokCaption, ...tiktokBodies) ?? `${ORDER_NOW}!`;

  // Instagram/Facebook post: contents, price, where to order, then the hashtags in a block of their own.
  const where = domain ? ` auf ${domain}` : business ? ` bei ${business}` : '';
  const postBody = pick(L.postCaption, ...contents.map(c => `${title}: ${c} für nur ${p}${statt}. Jetzt online bestellen${where}!`),
    `${title} für nur ${p}${statt}. Jetzt online bestellen${where}!`, `${menuFor}${statt}. Jetzt online bestellen!`) ?? `${ORDER_NOW}!`;
  const postTags = hashtagText(tags.slice(0, MAX_HASHTAGS)), withPostTags = `${postBody}\n\n${postTags}`;
  const postCaption = postTags && fits(withPostTags, L.postCaption) ? withPostTags : postBody;

  return {
    google: { headlines, longHeadline, descriptions, businessName: business ? pick(L.googleBusinessName, business) ?? shortenAtWord(business, L.googleBusinessName) : null },
    meta: { primaryText, headline: metaHeadline, description: metaDescription },
    tiktok: { caption: tiktokCaption },
    post: { caption: postCaption },
  };
}

// ---------------------------------------------------------------------------------------------
// The limit checker (also for texts edited by hand later)
// ---------------------------------------------------------------------------------------------
export type AdCopyIssue = { field: string; limit: number; length: number } | { field: string; problem: string };
// Every text over its limit, an empty required text, too few Google headlines/descriptions, a duplicate headline or
// too many hashtags in a post. Empty when the pack can be published as it is.
export function checkAdCopy(copy: AdCopy): AdCopyIssue[] {
  const issues: AdCopyIssue[] = [];
  const check = (field: string, text: string | null, limit: number, required = true) => {
    if (!text || !tidy(text)) { if (required) issues.push({ field, problem: 'Text fehlt.' }); return; }
    const length = textLength(text);
    if (length > limit) issues.push({ field, limit, length });
  };
  const L = AD_LIMITS, g = copy.google;
  g.headlines.forEach((h, i) => check(`google.headlines.${i}`, h, L.googleHeadline));
  if (g.headlines.length < GOOGLE_HEADLINES.min) issues.push({ field: 'google.headlines', problem: `Mindestens ${GOOGLE_HEADLINES.min} Anzeigentitel.` });
  if (new Set(g.headlines.map(h => tidy(h).toLocaleLowerCase('de-DE'))).size !== g.headlines.length) issues.push({ field: 'google.headlines', problem: 'Zwei Anzeigentitel sind gleich.' });
  if (g.headlines.some(h => h.includes('!'))) issues.push({ field: 'google.headlines', problem: 'Google erlaubt im Anzeigentitel kein Ausrufezeichen.' });
  check('google.longHeadline', g.longHeadline, L.googleLongHeadline);
  g.descriptions.forEach((d, i) => check(`google.descriptions.${i}`, d, L.googleDescription));
  if (g.descriptions.length < GOOGLE_DESCRIPTIONS.min) issues.push({ field: 'google.descriptions', problem: `Mindestens ${GOOGLE_DESCRIPTIONS.min} Beschreibungen.` });
  check('google.businessName', g.businessName, L.googleBusinessName);
  check('meta.primaryText', copy.meta.primaryText, L.metaPrimaryText);
  check('meta.headline', copy.meta.headline, L.metaHeadline);
  check('meta.description', copy.meta.description, L.metaDescription, false);
  check('tiktok.caption', copy.tiktok.caption, L.tiktokCaption);
  check('post.caption', copy.post.caption, L.postCaption);
  if ((copy.post.caption.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? []).length > MAX_HASHTAGS) issues.push({ field: 'post.caption', problem: `Höchstens ${MAX_HASHTAGS} Hashtags.` });
  return issues;
}
