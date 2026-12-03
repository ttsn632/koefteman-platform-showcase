// Customer order mails (docs/ORDER_NOTIFICATIONS.md "Kunden-E-Mails"): the fixed, designed HTML skeleton and the plain
// text part. Used by the order-notifications function (the real mails), the admin Worker (test mail) and the admin
// editor (live preview), so all three show the same mail.
//
// The skeleton is code, not tenant data: logo or wordmark, font, colours, the order number, the order summary and the
// imprint footer are always rendered here. A tenant template only supplies subject and text with the allowed
// placeholders, an accent colour from ACCENTS and the summary switch. Every text and every placeholder value is
// HTML-escaped; a template can never add markup.
// Customer mails stay German (de-DE formats, the business's currency and time zone), independent of the owner-message
// language layer in packages/messages, which is for messages to the business.
// No imports, so it runs under Deno (Supabase Edge Functions), in the Worker, in the browser and in the Node tests.

// options: order_items.options; a menu's components carry included_cents, their options follow with parent_id.
export type StoredOption = { id?: string; name?: string; included_cents?: number; parent_id?: string };
export type Item = { name: string; quantity: number; lineTotalCents: number; options?: StoredOption[] };
// An applied promotion or coupon as stored with the order (public.order_discounts): goods and delivery discount together.
export type Discount = { label: string; code: string | null; discountCents: number };
// The VAT contained per rate (public.order_vat_breakdown); null when the order's rates are unknown.
export type VatBreakdown = { rates: Array<{ rate: number; grossCents: number; netCents: number; vatCents: number }>; grossCents: number; netCents: number; vatCents: number };
export type MailOrder = {
  // The number the customer may see; null while an online order is unpaid (docs/ORDER_NUMBERS.md).
  customerOrderNumber: string | null; customerName: string | null; totalCents: number; deliveryFeeCents?: number;
  // Pfand of the order (migration 202611032301, docs/PFAND.md), part of totalCents.
  depositCents?: number;
  discounts?: Discount[] | null; vatBreakdown?: VatBreakdown | null; estimatedReadyAt: string | null; items: Item[];
};
// Bewertung & Social Media (tenant_email_settings, migration 202611131301): the restaurant's Google review page and its
// profiles. Each is optional; only https addresses are used.
export type MailLinks = { googleReview?: string | null; googleProfile?: string | null; instagram?: string | null; tiktok?: string | null };
export type MailBusiness = {
  name: string; brandName: string; currency: string; timezone: string;
  phone: string | null; email: string | null; address: string | null; logoUrl: string | null;
  links?: MailLinks | null;
};
export type MailTemplate = { key: string; subject: string; body: string; accent?: string | null; showSummary?: boolean | null };
// auto: the sent mail (light, with dark-mode rules for clients that support them); light/dark: forced, for the preview.
export type Scheme = 'auto' | 'light' | 'dark';
export type ComposedMail = { subject: string; text: string; html: string };

// The palette an accent may come from (tenant_notification_templates.accent). Light and dark variants keep the
// contrast on the paper and on the dark background.
export const ACCENTS = {
  rot: { label: 'Köfteman-Rot', light: '#d92423', dark: '#f26b5b' },
  indigo: { label: 'Indigo', light: '#443284', dark: '#b7a9f0' },
  kupfer: { label: 'Kupfer', light: '#b4530a', dark: '#f0a35e' },
  wald: { label: 'Wald', light: '#13743a', dark: '#4ade80' },
  tinte: { label: 'Tinte', light: '#121212', dark: '#fbf1dc' },
} as const;
export type AccentKey = keyof typeof ACCENTS;
export const DEFAULT_ACCENT: AccentKey = 'rot';
export const accentKey = (v: string | null | undefined): AccentKey => v && v in ACCENTS ? v as AccentKey : DEFAULT_ACCENT;

// The v2 brand colours (UX v2 prototype: ink, paper, muted, line) for light and dark.
const LIGHT = { bg: '#fbf1dc', card: '#fdf8ee', sum: '#fbf1dc', line: '#d8d6d0', text: '#121212', muted: '#6e6b65' };
const DARK = { bg: '#121212', card: '#1b1a18', sum: '#26241f', line: '#34312c', text: '#fbf1dc', muted: '#a7a296' };
const FONT = "Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
// The Köfteman display face for the review block's heading: Anton when installed, then condensed system faces.
const DISPLAY = "Anton,Impact,Haettenschweiler,'Arial Narrow Bold','Arial Black',sans-serif";

// Placeholders: the German ones of the v2 editor and the original ones, which keep working in every stored text.
export const PLACEHOLDERS = [
  { token: 'vorname', label: 'Vorname' }, { token: 'bestellnummer', label: 'Bestellnummer' }, { token: 'uhrzeit', label: 'Fertig um' },
  { token: 'betrieb', label: 'Betrieb' }, { token: 'name', label: 'Name' }, { token: 'bestellung', label: 'Bestellte Artikel' },
  { token: 'summe', label: 'Summe' }, { token: 'mwst', label: 'MwSt.' }, { token: 'telefon', label: 'Telefon' }, { token: 'adresse', label: 'Adresse' },
] as const;
const ALIASES: Record<string, string> = {
  name: 'customer_name', bestellnummer: 'order_number', uhrzeit: 'ready_time', betrieb: 'brand_name', bestellung: 'order_items',
  summe: 'order_total', mwst: 'order_vat', telefon: 'restaurant_phone', adresse: 'restaurant_address',
};
export const PLACEHOLDER_KEYS = ['customer_name', 'brand_name', 'order_number', 'order_name', 'order_total', 'order_items', 'order_vat',
  'ready_time', 'restaurant_phone', 'restaurant_address', 'vorname', ...Object.keys(ALIASES)];
const TOKEN = /\{\{\s*([^}]*?)\s*\}\}/g;
// Unknown placeholders in a text (the database refuses them too: notification_placeholders_valid).
export const unknownPlaceholders = (text: string) => [...new Set([...text.matchAll(TOKEN)].map(m => m[1]).filter(k => !PLACEHOLDER_KEYS.includes(k)))];

export const esc = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');
const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
export const HTTPS = /^https:\/\/[^\s"'<>\\]+$/;

export function money(cents: number, currency: string) { return new Intl.NumberFormat('de-DE', { style: 'currency', currency: currency || 'EUR' }).format(cents / 100); }
export function fill(template: string, values: Record<string, string>) {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, key: string) => values[key] ?? values[ALIASES[key]] ?? '');
}

type ItemRow = { quantity: number; name: string; amount: string; components: string[] };
// One row per item; a menu lists its components under it, each with its options ("Köfte Classic (Knoblauch, Käse)"),
// as the shop and the admin show them (docs/MENUES.md).
function itemRows(items: Item[], currency: string): ItemRow[] {
  return (Array.isArray(items) ? items : []).map(i => {
    const components: { name: string; options: string[] }[] = [];
    const units: { id?: string; options: string[] }[] = [];
    for (const x of Array.isArray(i.options) ? i.options : []) {
      if (!x || typeof x.name !== 'string') continue;
      if (typeof x.included_cents === 'number') { const c = { name: x.name, options: [] as string[] }; components.push(c); units.push({ id: x.id, options: c.options }); }
      else if (typeof x.parent_id === 'string') [...units].reverse().find(u => u.id === x.parent_id)?.options.push(x.name);
    }
    return { quantity: i.quantity, name: i.name, amount: money(i.lineTotalCents, currency), components: components.map(c => `${c.name}${c.options.length ? ` (${c.options.join(', ')})` : ''}`) };
  });
}
// {{order_items}}: one line per item, the components indented under it.
export function itemLines(items: Item[], currency: string) {
  return itemRows(items, currency).map(r => [`${r.quantity}× ${r.name} – ${r.amount}`, ...r.components.map(c => `   · ${c}`)].join('\n')).join('\n');
}

export const discountLabel = (d: Discount) => `${d.code ? `Gutschein ${d.code} · ` : ''}${d.label}`;
type PriceParts = { deliveryFeeCents?: number; depositCents?: number; discounts?: Discount[] | null };
const priceRows = (o: PriceParts, currency: string) => {
  const fee = o.deliveryFeeCents ?? 0;
  const deposit = Number.isSafeInteger(o.depositCents) && (o.depositCents as number) > 0 ? o.depositCents as number : 0;
  return [...(fee > 0 ? [{ label: 'Liefergebühr', amount: money(fee, currency) }] : []),
    ...(Array.isArray(o.discounts) ? o.discounts : []).map(d => ({ label: discountLabel(d), amount: `−${money(d.discountCents, currency)}` })),
    ...(deposit > 0 ? [{ label: 'Pfand', amount: money(deposit, currency) }] : [])];
};
// After the items in {{order_items}}, so above the total, as the checkout shows them: the delivery fee, then one line
// per applied promotion or coupon ("Gutschein DREI · 3 € Gutschein – −3,00 €"), then the Pfand (docs/PFAND.md). Items,
// fee, discounts and Pfand add up to the total.
export function priceLines(o: PriceParts, currency: string) {
  return priceRows(o, currency).map(r => `${r.label} – ${r.amount}`).join('\n');
}
// {{order_vat}}: "enthaltene MwSt. 7 %: 1,17 €" per rate (as the shop, packages/orders/src/vat.ts), or the plain
// statement when the order's rates are unknown.
export function vatText(b: VatBreakdown | null | undefined, currency: string) {
  if (!b || !Array.isArray(b.rates) || !b.rates.length) return 'Alle Preise inkl. MwSt.';
  return b.rates.map(r => `enthaltene MwSt. ${String(r.rate).replace('.', ',')} %: ${money(r.vatCents, currency)}`).join('\n');
}

const VAT_TOKEN = /\{\{\s*(order_vat|mwst)\s*\}\}/;
const TOTAL_TOKEN = /\{\{\s*(order_total|summe)\s*\}\}/;
const ITEMS_TOKEN = /\{\{\s*(order_items|bestellung)\s*\}\}/;
const SUMMARY_TOKEN = /\{\{\s*(order_items|bestellung|order_total|summe|order_vat|mwst)\s*\}\}/;
const SUMMARY_TOKENS = new RegExp(SUMMARY_TOKEN.source, 'g');
// A summary line the block replaces: only order tokens, at most with a short label such as "Gesamt:".
const summaryOnly = (line: string) => /^([\p{L}.\s]{1,24}:)?$/u.test(line.replace(SUMMARY_TOKENS, '').trim());
// The order confirmations always show the VAT: a tenant text without {{order_vat}} gets it under the line with the
// total, or at the end when there is no such line.
export const CONFIRMATIONS = ['order_placed', 'order_paid'];
export function withVat(body: string) {
  if (VAT_TOKEN.test(body)) return body;
  const lines = body.split('\n');
  const total = lines.findIndex(line => TOTAL_TOKEN.test(line));
  if (total < 0) return `${body}\n\n{{order_vat}}`;
  return [...lines.slice(0, total + 1), '{{order_vat}}', ...lines.slice(total + 1)].join('\n');
}

// Everything a placeholder can stand for, as plain text.
export function mailValues(order: MailOrder, business: MailBusiness) {
  const ready = order.estimatedReadyAt ? new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: business.timezone }).format(new Date(order.estimatedReadyAt)) : '';
  // An unpaid online order does not show its number to the customer (docs/ORDER_NUMBERS.md).
  const orderNumber = order.customerOrderNumber ?? 'folgt nach Zahlung';
  const name = order.customerName ?? '';
  // {{order_name}} is the placeholder of the former friendly names; it renders the order number.
  return {
    customer_name: name, vorname: name.trim().split(/\s+/)[0] ?? '', brand_name: business.brandName, order_number: orderNumber, order_name: orderNumber,
    order_total: money(order.totalCents, business.currency), order_vat: vatText(order.vatBreakdown, business.currency), ready_time: ready,
    restaurant_phone: business.phone ?? '', restaurant_address: business.address ?? '',
    order_items: [itemLines(order.items, business.currency), priceLines(order, business.currency)].filter(Boolean).join('\n'),
  } as Record<string, string>;
}

// The sender of a customer mail: the tenant's sender address first, the orders address of its domain next, both only on
// the tenant's own verified domain; the platform sender last; null when none is set up (the mail then fails visibly).
export type SenderSettings = { senderName: string | null; senderEmail: string | null; replyToEmail: string | null; brandName: string | null;
  emailDomain: string | null; domainStatus: string | null; ordersLocalPart: string | null };
export function mailSender(email: SenderSettings, tenant: { name: string; email: string | null }, fallbackFrom?: string) {
  const brand = email.brandName || tenant.name;
  const name = (email.senderName || brand).replace(/[<>"\\\r\n]/g, '').trim();
  const domain = email.domainStatus === 'verified' && email.emailDomain ? email.emailDomain.toLowerCase() : null;
  const onDomain = (v: string | null) => !!v && !!domain && EMAIL.test(v) && v.slice(v.lastIndexOf('@') + 1).toLowerCase() === domain;
  const address = [email.senderEmail, domain && `${email.ordersLocalPart || 'bestellung'}@${domain}`].find(onDomain);
  const replyTo = [email.replyToEmail, tenant.email].find(v => v && EMAIL.test(v)) ?? undefined;
  if (address) return { from: name ? `"${name}" <${address}>` : address, replyTo, brand };
  if (fallbackFrom) return { from: fallbackFrom, replyTo, brand };
  return null;
}

type Palette = typeof LIGHT & { accent: string };
const palette = (scheme: Scheme, accent: AccentKey): Palette => scheme === 'dark' ? { ...DARK, accent: ACCENTS[accent].dark } : { ...LIGHT, accent: ACCENTS[accent].light };
const textHtml = (v: string) => esc(v).replaceAll('\n', '<br>');

function summaryHtml(order: MailOrder, business: MailBusiness, p: Palette) {
  const cell = `padding:8px 16px;font-family:${FONT};font-size:15px;line-height:22px;color:${p.text};vertical-align:top`;
  const amount = `${cell};text-align:right;white-space:nowrap`;
  const rows = itemRows(order.items, business.currency).map(r => `<tr><td class="km-text" style="${cell}">${esc(`${r.quantity}× ${r.name}`)}${r.components.map(c =>
    `<br><span class="km-muted" style="font-size:13px;line-height:19px;color:${p.muted}">· ${esc(c)}</span>`).join('')}</td><td class="km-text" style="${amount}">${esc(r.amount)}</td></tr>`);
  const prices = priceRows(order, business.currency).map(r => `<tr><td class="km-muted" style="${cell};color:${p.muted}">${esc(r.label)}</td><td class="km-muted" style="${amount};color:${p.muted}">${esc(r.amount)}</td></tr>`);
  const line = `border-top:1px solid ${p.line}`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="km-sum" style="margin:8px 0 24px;background:${p.sum};border:1px solid ${p.line};border-collapse:collapse">`
    + `<tr><td colspan="2" class="km-muted km-line" style="padding:12px 16px;border-bottom:1px solid ${p.line};font-family:${FONT};font-size:12px;line-height:16px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:${p.muted}">Deine Bestellung</td></tr>`
    + rows.join('') + prices.join('')
    + `<tr><td class="km-text km-line" style="${cell};${line};padding-top:12px;font-weight:700">Gesamt</td><td class="km-text km-line" style="${amount};${line};padding-top:12px;font-weight:700">${esc(money(order.totalCents, business.currency))}</td></tr>`
    + `<tr><td colspan="2" class="km-muted" style="padding:0 16px 12px;font-family:${FONT};font-size:12px;line-height:18px;color:${p.muted}">${textHtml(vatText(order.vatBreakdown, business.currency))}</td></tr>`
    + `</table>`;
}

function darkRules(accent: AccentKey, review: boolean) {
  const a = ACCENTS[accent].dark;
  const rules = `.km-bg{background:${DARK.bg}!important}.km-card{background:${DARK.card}!important;border-color:${DARK.line}!important;border-top-color:${a}!important}`
    + `.km-sum{background:${DARK.sum}!important;border-color:${DARK.line}!important}.km-line{border-color:${DARK.line}!important}`
    + `.km-text{color:${DARK.text}!important}.km-muted{color:${DARK.muted}!important}.km-accent{color:${a}!important}`
    + (review ? `.km-review{background:${REVIEW.dark.bg}!important;border-color:${REVIEW.dark.border}!important}.km-review-title{color:${REVIEW.dark.title}!important}`
      + `.km-review-link{color:${REVIEW.dark.link}!important}.km-review-label{color:${DARK.muted}!important}` : '');
  // Apple Mail, iOS and Outlook for Mac follow prefers-color-scheme; Outlook.com marks its dark mode with data-ogsc/ogsb.
  return `@media (prefers-color-scheme:dark){${rules}}` + rules.replace(/(^|\})\./g, '$1[data-ogsc] .');
}

// Bewertung & Social Media (docs/ORDER_NOTIFICATIONS.md): the last mail of an order, "Geliefert" or "Abholbereit", asks
// for a Google review and links the restaurant's profiles. Only these two mails; an address that is not https is left
// out, and without any address there is no block.
export const REVIEW_MAILS = ['delivered', 'order_ready_pickup'];
const REVIEW = {
  light: { bg: '#fbf1dc', border: '#443284', title: '#d92423', link: '#443284' },
  dark: { bg: DARK.sum, border: '#b7a9f0', title: '#f26b5b', link: '#b7a9f0' },
};
const REVIEW_BUTTON = { bg: '#d92423', text: '#ffffff' };
// The brand icons next to the profile links: PNG (mail clients do not show SVG), 64 px files shown at 32 px, from the
// public folder of the shop (apps/ordering/public/images/mail, served by the ordering Worker on koefteman.de). Each is the
// brand's own mark, unaltered: the Google "G" in its four colours, the Instagram glyph on the Instagram gradient, the
// TikTok note in white on black, each on its rounded tile so it shows on the light and the dark mail alike.
export const MAIL_ICON_BASE = 'https://koefteman.de/images/mail/';
const PROFILES = [['googleProfile', 'Google-Profil', 'google', 'Google'], ['instagram', 'Instagram', 'instagram', 'Instagram'],
  ['tiktok', 'TikTok', 'tiktok', 'TikTok']] as const;
type Profile = { label: string; url: string; icon: string; brand: string };
type ReviewLinks = { review: string | null; profiles: Profile[] };
export function reviewLinks(templateKey: string, links: MailLinks | null | undefined): ReviewLinks | null {
  if (!REVIEW_MAILS.includes(templateKey) || !links || typeof links !== 'object') return null;
  const url = (v: unknown) => typeof v === 'string' && HTTPS.test(v.trim()) ? v.trim() : null;
  const review = url(links.googleReview);
  const profiles = PROFILES.flatMap(([key, label, icon, brand]): Profile[] => {
    const v = url(links[key]);
    return v ? [{ label, url: v, icon: `${MAIL_ICON_BASE}${icon}.png`, brand }] : [];
  });
  return review || profiles.length ? { review, profiles } : null;
}
const reviewLead = (r: ReviewLinks) => r.review
  ? 'Dann freuen wir uns riesig über deine Bewertung auf Google. Das dauert nur eine Minute und hilft uns sehr.'
  : 'Dann schau bei uns vorbei und erzähl es weiter.';
function reviewText(r: ReviewLinks) {
  return ['Hat’s geschmeckt?', reviewLead(r), ...(r.review ? [`Auf Google bewerten: ${r.review}`] : []), ...r.profiles.map(x => `${x.label}: ${x.url}`)].join('\n');
}
function reviewHtml(r: ReviewLinks, scheme: Scheme, p: Palette) {
  const c = scheme === 'dark' ? REVIEW.dark : REVIEW.light;
  // Bulletproof button: the padding is on the link for every client; Outlook on Windows gets it from the hidden em spaces.
  const button = r.review ? `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto${r.profiles.length ? ' 24px' : ''}"><tr>`
    + `<td align="center" bgcolor="${REVIEW_BUTTON.bg}" class="km-review-btn" style="background:${REVIEW_BUTTON.bg}">`
    + `<a href="${esc(r.review)}" target="_blank" rel="noopener" class="km-review-btn-link" style="display:inline-block;padding:14px 28px;mso-padding-alt:0;background:${REVIEW_BUTTON.bg};`
    + `font-family:${FONT};font-size:16px;line-height:20px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:${REVIEW_BUTTON.text};text-decoration:none">`
    + `<!--[if mso]><i style="mso-font-width:150%;mso-text-raise:21pt" hidden>&emsp;</i><span style="mso-text-raise:10.5pt"><![endif]-->`
    + `&#9733;&nbsp;Auf Google bewerten`
    + `<!--[if mso]></span><i style="mso-font-width:150%" hidden>&emsp;&#8203;</i><![endif]--></a></td></tr></table>` : '';
  const profiles = r.profiles.length
    ? `<p class="km-review-label" style="margin:0 0 8px;font-family:${FONT};font-size:12px;line-height:16px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:${p.muted}">Hier findest du uns</p>`
      // One cell per profile: the brand icon above its name, both one link.
      + `<table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto"><tr>${r.profiles.map(x =>
        `<td align="center" valign="top" class="km-review-profile" style="padding:4px 12px 0">`
        + `<a href="${esc(x.url)}" target="_blank" rel="noopener" style="display:inline-block;text-decoration:none;color:${c.link}">`
        + `<img src="${esc(x.icon)}" width="32" height="32" alt="${esc(x.brand)}" style="display:block;margin:0 auto 6px;width:32px;height:32px;border:0;outline:none;text-decoration:none;font-family:${FONT};font-size:11px;color:${c.link}">`
        + `<span class="km-review-link" style="font-family:${FONT};font-size:14px;line-height:18px;font-weight:700;color:${c.link};text-decoration:underline;white-space:nowrap">${esc(x.label)}</span>`
        + `</a></td>`).join('')}</tr></table>` : '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="km-review" style="margin:8px 0 0;background:${c.bg};border:2px solid ${c.border};border-collapse:separate">`
    + `<tr><td align="center" class="km-review-pad" style="padding:28px 24px;text-align:center">`
    + `<h2 class="km-review-title" style="margin:0 0 8px;font-family:${DISPLAY};font-size:34px;line-height:38px;font-weight:400;letter-spacing:.02em;text-transform:uppercase;color:${c.title}">Hat’s geschmeckt?</h2>`
    + `<p class="km-text" style="margin:0 0 20px;font-family:${FONT};font-size:16px;line-height:24px;color:${p.text}">${esc(reviewLead(r))}</p>`
    + button + profiles
    + `</td></tr></table>`;
}

// Mail clients (Gmail, Outlook) do not show SVG: a raster logo is used as it is, an SVG logo through the PNG rendition
// served next to it (same path, .png); anything else gets the wordmark. Köfteman's own mail logo
// (apps/ordering/public/images/logo.png, the rendition of logo.svg) is a fixed box, MAIL_LOGO at three times its size
// (660 x 120 px, the logo fitted and left-aligned on transparency), so the mail gives it fixed width and height and it
// stays sharp on phones.
export const MAIL_LOGO = { width: 220, height: 40 };
const KOEFTEMAN_MAIL_LOGO = 'https://koefteman.de/images/logo.png';
export function mailLogoUrl(url: string | null | undefined): string | null {
  if (!url || !HTTPS.test(url)) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (/\.(png|jpe?g|gif|webp)$/i.test(u.pathname)) return url;
  if (!/\.svg$/i.test(u.pathname)) return null;
  u.pathname = u.pathname.replace(/\.svg$/i, '.png');
  return u.toString();
}

// The designed mail: header (logo or wordmark), card with the order number, subject as heading, the text, the order
// summary, then the imprint. Table layout with inline styles for Outlook and Gmail; 560 px wide, fluid on phones.
function documentHtml(o: { subject: string; blocks: string; order: MailOrder; business: MailBusiness; accent: AccentKey; scheme: Scheme; orderNumber: string; preheader: string; review: boolean }) {
  const p = palette(o.scheme, o.accent);
  const b = o.business;
  const brand = b.brandName || b.name;
  const logoUrl = mailLogoUrl(b.logoUrl);
  // Köfteman's mail logo has a known box; any other logo of unknown proportions keeps its height and its own width.
  const box = logoUrl === KOEFTEMAN_MAIL_LOGO
    ? `width="${MAIL_LOGO.width}" height="${MAIL_LOGO.height}" style="display:block;width:${MAIL_LOGO.width}px;height:${MAIL_LOGO.height}px;`
    : `height="${MAIL_LOGO.height}" style="display:block;height:${MAIL_LOGO.height}px;width:auto;max-width:${MAIL_LOGO.width}px;`;
  const logo = logoUrl
    // A logo image sits on a light plate, so a dark logo stays visible in dark mode too.
    ? `<td style="padding:12px 16px;background:${LIGHT.bg}"><img src="${esc(logoUrl)}" alt="${esc(brand)}" ${box}border:0;outline:none;text-decoration:none;font-family:${FONT};font-size:20px;font-weight:800;color:${ACCENTS[o.accent].light}"></td>`
    : `<td class="km-accent" style="padding:0;font-family:${FONT};font-size:20px;line-height:24px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:${p.accent}">${esc(brand.toUpperCase())}</td>`;
  const imprint = [b.address, [b.phone, b.email].filter(Boolean).join(' · ')].filter(Boolean).map(v => `<br>${esc(v as string)}`).join('');
  const schemeMeta = o.scheme === 'auto' ? 'light dark' : o.scheme;
  return `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<meta name="color-scheme" content="${schemeMeta}"><meta name="supported-color-schemes" content="${schemeMeta}"><title>${esc(o.subject)}</title>`
    + `<style>body{margin:0;padding:0;-webkit-text-size-adjust:100%}table{border-collapse:collapse}img{-ms-interpolation-mode:bicubic}`
    + `@media (max-width:600px){.km-outer{padding:16px 8px!important}.km-pad{padding:24px 20px!important}.km-h1{font-size:24px!important;line-height:30px!important}`
    + (o.review ? `.km-review-pad{padding:24px 16px!important}.km-review-title{font-size:30px!important;line-height:34px!important}`
      + `.km-review-btn-link{padding:14px 16px!important;font-size:15px!important;letter-spacing:.02em!important}`
      + `.km-review-profile{padding:4px 8px 0!important}` : '') + `}`
    + (o.scheme === 'auto' ? darkRules(o.accent, o.review) : '') + `</style></head>`
    + `<body class="km-bg" style="margin:0;padding:0;background:${p.bg}">`
    + `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(o.preheader)}</div>`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="km-bg" style="background:${p.bg}"><tr><td align="center" class="km-outer" style="padding:32px 12px">`
    + `<!--[if mso]><table role="presentation" width="560" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;margin:0 auto">`
    + `<tr><td style="padding:0 0 16px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${logo}</tr></table></td></tr>`
    + `<tr><td class="km-card km-pad" style="background:${p.card};border:1px solid ${p.line};border-top:4px solid ${p.accent};padding:32px">`
    + `<p class="km-accent" style="margin:0 0 8px;font-family:${FONT};font-size:12px;line-height:16px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:${p.accent}">${esc(`Bestellung Nr. ${o.orderNumber}`)}</p>`
    + `<h1 class="km-text km-h1" style="margin:0 0 24px;font-family:${FONT};font-size:28px;line-height:34px;font-weight:700;letter-spacing:-.02em;color:${p.text}">${esc(o.subject)}</h1>`
    + o.blocks
    + `</td></tr>`
    + `<tr><td class="km-muted" style="padding:24px 8px 0;font-family:${FONT};font-size:12px;line-height:18px;color:${p.muted}"><strong>${esc(brand)}</strong>${imprint}`
    + `<br><br>Du bekommst diese E-Mail zu deiner Bestellung bei ${esc(brand)}.</td></tr>`
    + `</table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
}

// One customer mail from a template: subject (one line), plain text and the designed HTML. The plain text is the
// template text with its placeholders filled, as the mails always were; the HTML shows the same text in the skeleton
// and the order lines of the text ({{bestellung}}, {{summe}}, {{mwst}} and their older names) as the summary block.
export function composeCustomerMail(o: { template: MailTemplate; order: MailOrder; business: MailBusiness; scheme?: Scheme }): ComposedMail {
  const { template, order, business } = o;
  const values = mailValues(order, business);
  const confirmation = CONFIRMATIONS.includes(template.key);
  const body = confirmation ? withVat(template.body) : template.body;
  const subject = fill(template.subject, values).replace(/[\r\n]+/g, ' ').trim();
  // A status mail with the summary switched on but no order lines in its text gets them at the end of the plain text.
  const appendSummary = !confirmation && template.showSummary === true && !ITEMS_TOKEN.test(body);
  let text = fill(body, values);
  if (appendSummary) text += `\n\nBestellung Nr. ${values.order_number}\n${values.order_items}\nGesamt: ${values.order_total}`;
  const paragraphs = text.split(/\n{2,}/).map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const preheader = (paragraphs[1] ?? paragraphs[0] ?? '').slice(0, 110);
  const review = reviewLinks(template.key, business.links);
  if (review) text += `\n\n${reviewText(review)}`;

  const p = palette(o.scheme ?? 'auto', accentKey(template.accent));
  const summary = confirmation || template.showSummary === true || SUMMARY_TOKEN.test(template.body);
  const para = (lines: string[]) => `<p class="km-text" style="margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:24px;color:${p.text}">${lines.map(l => textHtml(fill(l, values))).join('<br>')}</p>`;
  const isOrderLines = (line: string) => summary && SUMMARY_TOKEN.test(line) && summaryOnly(line);
  const sections = template.body.split(/\n{2,}/).map(s => s.split('\n'));
  const hasOrderLines = sections.some(lines => lines.some(isOrderLines));
  const blocks: string[] = [];
  let placed = false;
  for (const lines of sections) {
    let open: string[] = [];
    let after = false;
    for (const line of lines) {
      if (isOrderLines(line)) {
        if (placed) continue;
        if (open.length) { blocks.push(para(open)); open = []; }
        blocks.push(summaryHtml(order, business, p)); placed = true;
      } else {
        open.push(line);
        if (summary && !hasOrderLines && !placed && SUMMARY_TOKEN.test(line)) after = true;
      }
    }
    if (open.some(l => l.trim())) blocks.push(para(open));
    if (after) { blocks.push(summaryHtml(order, business, p)); placed = true; }
  }
  // No order lines in the text: the summary goes before the closing paragraph ("Viele Grüße …").
  if (summary && !placed) blocks.splice(Math.max(blocks.length - 1, Math.min(1, blocks.length)), 0, summaryHtml(order, business, p));
  // Bewertung & Social Media closes the card, after the tenant's text.
  if (review) blocks.push(reviewHtml(review, o.scheme ?? 'auto', p));
  const html = documentHtml({ subject, blocks: blocks.join(''), order, business, accent: accentKey(template.accent), scheme: o.scheme ?? 'auto', orderNumber: values.order_number, preheader, review: !!review });
  return { subject, text, html };
}

// The synthetic order of the preview and the test mail. Never real customer data.
export function sampleOrder(now = new Date()): MailOrder {
  return {
    customerOrderNumber: '48236', customerName: 'Lena Beispiel', totalCents: 1950, deliveryFeeCents: 0, discounts: [],
    vatBreakdown: { rates: [{ rate: 7, grossCents: 1950, netCents: 1822, vatCents: 128 }], grossCents: 1950, netCents: 1822, vatCents: 128 },
    estimatedReadyAt: new Date(now.getTime() + 20 * 60000).toISOString(),
    items: [{ name: 'Köfte im Brot', quantity: 2, lineTotalCents: 1700 }, { name: 'Ayran', quantity: 1, lineTotalCents: 250 }],
  };
}
