// Legal pages of the shop (DEV-014). The texts are tenant data: the restaurant connects a legal-text
// provider or pastes them in the admin; get_public_legal_text_v1 returns the chosen source's text.
import type { AdProvider } from './adPixels';

export type LegalTextType = 'impressum' | 'datenschutz' | 'agb' | 'widerruf';
export type LegalPage = { type: LegalTextType; path: string; label: string };
export type LegalText = { type: LegalTextType; title: string; html: string; updatedAt: string };

export const LEGAL_PAGES: LegalPage[] = [
  { type: 'impressum', path: '/impressum', label: 'Impressum' },
  { type: 'datenschutz', path: '/datenschutz', label: 'Datenschutzerklärung' },
  { type: 'agb', path: '/agb', label: 'AGB' },
  { type: 'widerruf', path: '/widerruf', label: 'Widerrufsbelehrung' },
];
export const STORAGE_INFO_PATH = '/cookies';
// The terms of Freunde werben: their own page, not part of the AGB (docs/EMPFEHLUNGEN.md, ReferralTermsPage.tsx).
export const REFERRAL_TERMS_PATH = '/freunde-werben-bedingungen';

export function legalPageForPath(pathname: string): LegalPage | null {
  const path = pathname.replace(/\/+$/, '').toLowerCase();
  return LEGAL_PAGES.find(page => page.path === path) ?? null;
}
export function legalPage(type: LegalTextType): LegalPage {
  return LEGAL_PAGES.find(page => page.type === type)!;
}

export async function loadLegalText(supabase: any, tenantId: string, type: LegalTextType): Promise<LegalText | null> {
  const { data, error } = await supabase.rpc('get_public_legal_text_v1', { p_tenant_id: tenantId, p_type: type });
  if (error) throw new Error(error.message);
  if (!data || typeof data.html !== 'string' || typeof data.title !== 'string') return null;
  return { type, title: data.title, html: data.html, updatedAt: String(data.updatedAt ?? '') };
}

// Provider and pasted HTML is untrusted. Allow-list: structure and text formatting only, no attributes
// except a checked href on links. Dangerous elements are dropped with their content, every other unknown
// tag is dropped and its text kept, text is escaped. Runs without a DOM (shop and tests).
const BLOCK_WITH_CONTENT = 'script|style|iframe|frame|frameset|object|embed|noscript|noembed|template|svg|math|textarea|select|option|title|head|xmp|plaintext|applet|form|button|canvas|audio|video';
const ALLOWED_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u',
  'small', 'sub', 'sup', 'blockquote', 'div', 'span', 'section', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'dl', 'dt', 'dd', 'a']);
const VOID_TAGS = new Set(['br', 'hr']);
const ENTITY = /^&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/i;

function escapeText(value: string) {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '&') out += ENTITY.test(value.slice(i, i + 40)) ? '&' : '&amp;';
    else if (c === '<') out += '&lt;';
    else if (c === '>') out += '&gt;';
    else out += c;
  }
  return out;
}
function decodeForCheck(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|colon|tab|newline|amp|lt|gt|quot|apos);?/gi, (_m, entity: string) => {
    const name = entity.toLowerCase();
    const named: Record<string, string> = { colon: ':', tab: '\t', newline: '\n', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (!name.startsWith('#')) return named[name];
    const code = name.startsWith('#x') ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}
export function safeHref(raw: string): string | null {
  const value = decodeForCheck(raw).replace(/[\u0000- \u007f-\u009f]+/g, '');
  if (!value) return null;
  if (/^(https?:|mailto:|tel:)/i.test(value) || value.startsWith('#') || (value.startsWith('/') && !value.startsWith('//'))) return value;
  return null;
}

export function sanitizeLegalHtml(html: string): string {
  let source = html.replace(/<!--[\s\S]*?(-->|$)/g, '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<![^>]*>|<\?[^>]*>/g, '');
  const block = new RegExp(`<(${BLOCK_WITH_CONTENT})\\b[^>]*>[\\s\\S]*?(<\\/\\1\\s*>|$)`, 'gi');
  let previous;
  do { previous = source; source = source.replace(block, ''); } while (source !== previous);
  source = source.replace(new RegExp(`<\\/?(${BLOCK_WITH_CONTENT})\\b[^>]*>`, 'gi'), '');
  let out = '';
  for (const part of source.split(/(<[^<>]*>)/)) {
    const tag = part.match(/^<\s*(\/?)\s*([a-z][a-z0-9]*)\b([^>]*)>$/i);
    if (!tag) { out += escapeText(part); continue; }
    const closing = tag[1] === '/';
    const name = tag[2].toLowerCase();
    if (!ALLOWED_TAGS.has(name)) continue;
    if (VOID_TAGS.has(name)) { if (!closing) out += `<${name}>`; continue; }
    if (closing) { out += `</${name}>`; continue; }
    if (name === 'a') {
      const href = tag[3].match(/(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i);
      const target = href ? safeHref(href[1] ?? href[2] ?? href[3] ?? '') : null;
      out += target ? `<a href="${target.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}" rel="noopener noreferrer nofollow">` : '<a>';
      continue;
    }
    out += `<${name}>`;
  }
  return /<[a-z/!?]/i.test(html) || !/\n/.test(out) ? out : plainTextToHtml(out);
}

// Pasted plain text (no tags): blank lines separate paragraphs, single line breaks stay line breaks.
function plainTextToHtml(escaped: string): string {
  return escaped.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(block => block.trim()).filter(Boolean)
    .map(block => `<p>${block.split(/\s*\n\s*/).join('<br>')}</p>`).join('');
}

// TDDDG §25 (formerly TTDSG): every entry the shop writes to the visitor's device. All of them are strictly
// necessary for a service the visitor explicitly requests (cart, checkout, login), so they need no consent; the
// shop informs about them on /cookies. A new entry (analytics, marketing, embeds) must be added here and needs a
// consent decision first; tests/legal-pages.test.mjs fails for an unlisted key. The ad pixels' cookies are the
// only exception: they come only after consent (MARKETING_COOKIES, docs/WERBE_TRACKING.md).
export type StorageEntry = { key: string; storage: 'localStorage' | 'sessionStorage'; purpose: string; lifetime: string };
export const STORAGE_INVENTORY: StorageEntry[] = [
  { key: 'koefteman.ordering.cart.v1', storage: 'localStorage', purpose: 'Inhalt deines Warenkorbs, damit er beim nächsten Besuch noch da ist.', lifetime: 'Bis du den Warenkorb leerst, bestellst oder die Website-Daten löschst.' },
  { key: 'koefteman.ordering.storefront.v1', storage: 'localStorage', purpose: 'Eine Kopie der Speisekarte (Kategorien, Produkte, Preise, Menüs) und des Shop-Designs, damit die Speisekarte beim nächsten Besuch sofort erscheint. Sie wird bei jedem Besuch aktualisiert und enthält keine Angaben über dich; bestellt wird immer zu den aktuellen Preisen.', lifetime: 'Bis zum nächsten Besuch (dann ersetzt) oder bis du die Website-Daten löschst.' },
  { key: 'koefteman.ordering.view.v1', storage: 'sessionStorage', purpose: 'Merkt sich, ob du gerade in der Speisekarte oder an der Kasse bist.', lifetime: 'Bis du den Tab schließt.' },
  { key: 'koefteman.ordering.coupon.v1', storage: 'sessionStorage', purpose: 'Merkt sich den Gutscheincode, den du eingegeben hast, damit er nach dem Login (auch mit Google oder Apple) noch da ist.', lifetime: 'Bis du den Code entfernst, bestellst, den Warenkorb leerst oder den Tab schließt.' },
  { key: 'ordering.checkout-return.v1', storage: 'sessionStorage', purpose: 'Verknüpft die Rückkehr von Stripe oder PayPal mit deiner Bestellung.', lifetime: 'Bis du den Tab schließt, höchstens 24 Stunden.' },
  { key: 'koefteman.ordering.referral.v1', storage: 'localStorage', purpose: 'Merkt sich den Code eines Einladungslinks von „Freunde werben“, bis du dich registriert oder eingeloggt hast.', lifetime: 'Bis du dich registriert oder eingeloggt hast, höchstens 30 Tage.' },
  { key: 'koefteman.ordering.device.v1', storage: 'localStorage', purpose: 'Zufällige Geräte-Kennung für „Freunde werben“ (nur wenn du dich mit einem Einladungslink registrierst oder „Freunde werben“ in deinem Konto öffnest, nicht schon beim Öffnen des Kontos): Damit erkennen wir Selbstempfehlungen über mehrere Konten. Der Server speichert sie nur als Prüfwert (Hash), 90 Tage.', lifetime: 'Bis du die Website-Daten löschst.' },
  { key: 'koefteman.ordering.referral-prompt.v1', storage: 'localStorage', purpose: 'Merkt sich, an welchem Tag dir nach einer Bestellung der Hinweis auf „Freunde werben“ gezeigt wurde (mit deinem Empfehlungscode), damit er höchstens einmal am Tag kommt.', lifetime: 'Bis zum nächsten Hinweis oder bis du die Website-Daten löschst.' },
  { key: 'koefteman.gewinnspiel.pending.v1', storage: 'localStorage', purpose: 'Merkt sich bei der Anmeldung zum Gewinnspiel (koefteman.de/gewinnspiel) deine Häkchen, bis du deine E-Mail-Adresse bestätigt hast, damit dein Los danach ohne neue Eingabe gesichert wird. Keine Werbequelle.', lifetime: 'Bis dein Los gesichert ist, höchstens 7 Tage.' },
  { key: 'sb-…-auth-token', storage: 'localStorage', purpose: 'Hält dich im Kundenkonto angemeldet (nur wenn du dich einloggst).', lifetime: 'Bis du dich abmeldest.' },
];
// The stored banner decision: written only while the restaurant uses an ad or statistics channel, and then listed on /cookies.
export const CONSENT_STORAGE_ENTRY: StorageEntry = { key: 'koefteman.ordering.consent.v1', storage: 'localStorage', purpose: 'Deine Entscheidung im Cookie-Banner (welche Statistik- und Werbe-Anbieter du erlaubst), mit Datum, Textversion und einer zufälligen Kennung, unter der das Restaurant deine Entscheidung nachweisen kann.', lifetime: 'Bis du sie änderst oder die Website-Daten löschst; nach 12 Monaten fragen wir neu.' };

// The first-party cookies each ad pixel sets after consent (adPixels.ts deletes them on withdrawal), and the one entry
// the shop itself writes only with consent (storage: Google's enhanced conversions). Lifetimes as the providers
// document them.
export const MARKETING_COOKIES: Record<AdProvider, { cookie: string; purpose: string; lifetime: string; storage?: 'sessionStorage' }[]> = {
  meta: [
    { cookie: '_fbp', purpose: 'erkennt deinen Browser wieder, damit Meta Besuche und Bestellungen den Werbeanzeigen zuordnen kann.', lifetime: '90 Tage' },
    { cookie: '_fbc', purpose: 'Kennung des Klicks auf eine Anzeige (fbclid), wenn du über eine Anzeige gekommen bist.', lifetime: '90 Tage' },
  ],
  tiktok: [
    { cookie: '_ttp', purpose: 'erkennt deinen Browser wieder, damit TikTok Besuche und Bestellungen den Werbeanzeigen zuordnen kann.', lifetime: 'bis zu 13 Monate' },
    { cookie: '_tt_enable_cookie', purpose: 'merkt sich, dass der TikTok-Pixel Cookies setzen darf.', lifetime: 'bis zu 13 Monate' },
    { cookie: 'ttcsid, ttcsid_…', purpose: 'fasst die Ereignisse eines Besuchs zusammen.', lifetime: 'bis zu 13 Monate' },
  ],
  google_ads: [
    { cookie: '_gcl_au', purpose: 'erkennt deinen Browser wieder, damit Google Bestellungen den Werbeanzeigen zuordnen kann (Conversion-Linker).', lifetime: '90 Tage' },
    { cookie: '_gcl_aw', purpose: 'Kennung des Klicks auf eine Anzeige (gclid), wenn du über eine Google-Anzeige gekommen bist.', lifetime: '90 Tage' },
    { cookie: 'koefteman.ordering.ad-user.v1', storage: 'sessionStorage', purpose: 'hält bei einer Online-Zahlung deine E-Mail-Adresse und Telefonnummer nur als Hash bereit, bis die Bestätigungsseite den Kauf an Google meldet (erweiterte Conversions, nur wenn das Restaurant sie nutzt).', lifetime: 'Bis der Kauf gemeldet ist oder du den Tab schließt, höchstens 24 Stunden.' },
  ],
  google_analytics: [
    { cookie: '_ga', purpose: 'unterscheidet Besucher für die Statistik, wie der Shop genutzt wird (zufällige Kennung).', lifetime: '2 Jahre' },
    { cookie: '_ga_…', purpose: 'fasst die Seitenaufrufe und Ereignisse eines Besuchs für die Statistik zusammen.', lifetime: '2 Jahre' },
  ],
};
