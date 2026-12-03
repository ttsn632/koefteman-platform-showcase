// Browser pixels of the ad channels (docs/WERBE_TRACKING.md, steps 2 and 4). The only module of the shop that loads a
// script of another host or touches cookies, and it does so only when consent.ts says the visitor consented to that
// vendor: before that no script is in the page and no cookie or click ID is stored. Every event carries an event ID
// (Meta eventID, TikTok event_id); for a purchase it is the order ID, which the server events of step 3 use as well, so
// each provider counts the purchase once. Google Ads gets the purchase only, as a conversion with the order ID as
// transaction ID (Google counts one conversion per transaction ID). Google Analytics 4 (banner category "Statistik",
// step 5) gets the same five events as GA4 events, the purchase with the order ID as transaction ID.
export type AdProvider = 'meta' | 'tiktok' | 'google_ads' | 'google_analytics';
export type AdEventName = 'PageView' | 'ViewContent' | 'AddToCart' | 'InitiateCheckout' | 'Purchase';
// Product IDs and quantities only: no names (a dish can tell about health or religion), no customer data.
export type AdContent = { id: string; quantity: number; priceCents?: number };
// Enhanced conversions of Google Ads: the SHA-256 hashes of the normalized e-mail address and phone number (adUserHashes),
// never the values; sent only when the channel has them on.
export type AdUserHashes = { emailHash?: string; phoneHash?: string };
export type AdEventData = { contents?: AdContent[]; valueCents?: number; currency?: string; orderId?: string; user?: AdUserHashes | null };
// What the shop loads per channel: the pixel ID (Google Ads: conversion ID AW-…), for Google Ads also the conversion
// label and whether enhanced conversions are on.
export type AdChannel = { provider: AdProvider; pixelId: string; conversionLabel?: string; enhancedConversions?: boolean };
type PixelWindow = Window & { fbq?: any; _fbq?: any; ttq?: any; TiktokAnalyticsObject?: string; dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void };

export const PIXEL_SCRIPTS: Record<AdProvider, string> = {
  meta: 'https://connect.facebook.net/en_US/fbevents.js',
  tiktok: 'https://analytics.tiktok.com/i18n/pixel/events.js',
  google_ads: 'https://www.googletagmanager.com/gtag/js',
  google_analytics: 'https://www.googletagmanager.com/gtag/js',
};
// The first-party cookies the pixels and the Google tag set. A withdrawal deletes them.
export const PIXEL_COOKIES: Record<AdProvider, RegExp> = {
  meta: /^_fb[pc]$/,
  tiktok: /^(_ttp|_tt_enable_cookie|ttcsid(_.+)?)$/,
  google_ads: /^(_gcl_.+|_gac_.+)$/,
  google_analytics: /^(_ga|_ga_.+|_gid|_gat(_.+)?)$/,
};
const TIKTOK_EVENTS: Record<Exclude<AdEventName, 'PageView'>, string> = {
  ViewContent: 'ViewContent', AddToCart: 'AddToCart', InitiateCheckout: 'InitiateCheckout', Purchase: 'CompletePayment',
};
const TIKTOK_METHODS = ['page', 'track', 'identify', 'instances', 'debug', 'on', 'off', 'once', 'ready', 'alias', 'group', 'enableCookie', 'disableCookie', 'holdConsent', 'revokeConsent', 'grantConsent'];

const loaded = new WeakMap<object, Map<AdProvider, string>>();
// TikTok's click ID from the address the visitor arrived with, kept in memory only (never stored) once its pixel loads.
const tiktokClicks = new WeakMap<object, string>();
// The Google Ads conversion of a page: "AW-…/label" and whether enhanced conversions are on.
const googleTags = new WeakMap<object, { sendTo: string; enhanced: boolean }>();
// The Google Analytics measurement ID of a page (G-…).
const analyticsTags = new WeakMap<object, string>();
const GA_EVENTS: Record<AdEventName, string> = {
  PageView: 'page_view', ViewContent: 'view_item', AddToCart: 'add_to_cart', InitiateCheckout: 'begin_checkout', Purchase: 'purchase',
};
const CLICK_ID = /^[A-Za-z0-9_.-]{1,600}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const defaultWindow = () => (typeof window === 'undefined' ? null : window as PixelWindow);

function addScript(win: PixelWindow, src: string, provider: AdProvider) {
  const script = win.document.createElement('script');
  script.async = true;
  script.src = src;
  script.dataset.adPixel = provider;
  win.document.head.appendChild(script);
}

// The bootstrap of Meta's base code, without its automatic PageView: the shop sends PageView itself, with an event ID.
// disablePushState: the shop reports its own views instead of every history change; autoConfig off: no automatically
// collected button texts or page metadata.
function loadMeta(win: PixelWindow, pixelId: string) {
  if (!win.fbq) {
    const fbq: any = function (...args: unknown[]) { fbq.callMethod ? fbq.callMethod(...args) : fbq.queue.push(args); };
    win.fbq = fbq;
    if (!win._fbq) win._fbq = fbq;
    fbq.push = fbq; fbq.loaded = true; fbq.version = '2.0'; fbq.queue = []; fbq.disablePushState = true;
    addScript(win, PIXEL_SCRIPTS.meta, 'meta');
  }
  win.fbq('set', 'autoConfig', false, pixelId);
  win.fbq('init', pixelId);
}

// The bootstrap of TikTok's base code, likewise without its automatic page().
function loadTikTok(win: PixelWindow, pixelId: string) {
  win.TiktokAnalyticsObject = 'ttq';
  const ttq: any = win.ttq = win.ttq || [];
  ttq.methods = TIKTOK_METHODS;
  ttq.setAndDefer = (target: any, method: string) => { target[method] = (...args: unknown[]) => { target.push([method, ...args]); }; };
  for (const method of TIKTOK_METHODS) ttq.setAndDefer(ttq, method);
  ttq.instance = (id: string) => { const instance = ttq._i[id] || []; for (const method of TIKTOK_METHODS) ttq.setAndDefer(instance, method); return instance; };
  ttq._i = ttq._i || {}; ttq._i[pixelId] = []; ttq._i[pixelId]._u = PIXEL_SCRIPTS.tiktok;
  ttq._t = ttq._t || {}; ttq._t[pixelId] = Date.now();
  ttq._o = ttq._o || {}; ttq._o[pixelId] = {};
  addScript(win, `${PIXEL_SCRIPTS.tiktok}?sdkid=${encodeURIComponent(pixelId)}&lib=ttq`, 'tiktok');
  const click = tiktokClickId(win);
  if (click) tiktokClicks.set(win, click);
}

// Consent mode v2: the Google tag starts with every purpose denied and is updated to what the visitor allowed, Google Ads
// in the banner: ads cookies (ad_storage) and user data for ads measurement (ad_user_data). Personalized ads
// (ad_personalization) and analytics stay denied: the banner asks for conversion measurement only. The tag loads only
// after that consent, so before it there is no gtag, no dataLayer and no _gcl_* cookie. No automatic page_view: Google
// gets the purchase only. Ad personalization signals off.
const GOOGLE_DENIED = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' };
// One Google tag per page for Google Ads and Google Analytics: the first allowed of them loads gtag.js, consent mode
// starts with everything denied before any other command, and each then grants only its own purposes.
function googleTag(win: PixelWindow, channel: AdChannel) {
  if (win.gtag) return win.gtag;
  const dataLayer = win.dataLayer = win.dataLayer || [];
  // gtag.js reads the arguments object itself, as Google's snippet pushes it.
  win.gtag = function gtag() { dataLayer.push(arguments); };
  win.gtag('consent', 'default', GOOGLE_DENIED);
  win.gtag('js', new Date());
  addScript(win, `${PIXEL_SCRIPTS[channel.provider]}?id=${encodeURIComponent(channel.pixelId)}`, channel.provider);
  return win.gtag;
}
function loadGoogle(win: PixelWindow, channel: AdChannel) {
  if (!channel.conversionLabel) return false;
  googleTag(win, channel);
  win.gtag!('consent', 'update', { ad_storage: 'granted', ad_user_data: 'granted' });
  win.gtag!('config', channel.pixelId, { send_page_view: false, allow_ad_personalization_signals: false,
    ...(channel.enhancedConversions ? { allow_enhanced_conversions: true } : {}) });
  googleTags.set(win, { sendTo: `${channel.pixelId}/${channel.conversionLabel}`, enhanced: channel.enhancedConversions === true });
  return true;
}

// Google Analytics 4 (category "Statistik"): grants analytics_storage only (cookies _ga, _ga_<ID>); ads storage, user
// data for ads and personalisation stay denied unless Google Ads is allowed as well. No automatic page_view (the shop
// sends its views), Google signals and ad personalisation signals off.
function loadAnalytics(win: PixelWindow, channel: AdChannel) {
  googleTag(win, channel);
  win.gtag!('consent', 'update', { analytics_storage: 'granted' });
  win.gtag!('config', channel.pixelId, { send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false });
  analyticsTags.set(win, channel.pixelId);
  return true;
}

function tiktokClickId(win: PixelWindow): string | null {
  try { const value = new URLSearchParams(win.location?.search ?? '').get('ttclid'); return value && CLICK_ID.test(value) ? value : null; } catch { return null; }
}

// Loads the pixel of each channel once per page. Call only with channels the visitor consented to.
export function loadPixels(channels: AdChannel[], win: PixelWindow | null = defaultWindow()): AdProvider[] {
  if (!win) return [];
  const done = loaded.get(win) ?? new Map<AdProvider, string>();
  loaded.set(win, done);
  const added: AdProvider[] = [];
  for (const channel of channels) {
    const { provider, pixelId } = channel;
    if (done.has(provider)) continue;
    if (provider === 'meta') loadMeta(win, pixelId); else if (provider === 'tiktok') loadTikTok(win, pixelId);
    else if (provider === 'google_analytics') loadAnalytics(win, channel);
    else if (provider !== 'google_ads' || !loadGoogle(win, channel)) continue;
    done.set(provider, pixelId);
    added.push(provider);
  }
  return added;
}

export function loadedPixels(win: PixelWindow | null = defaultWindow()): AdProvider[] {
  return win ? [...(loaded.get(win)?.keys() ?? [])] : [];
}

const amount = (cents: number | undefined) => (cents === undefined ? undefined : Math.round(cents) / 100);
function randomId() { return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`; }

// Sends one event to every loaded pixel (or only `only` when set); nothing happens without consent. Returns the event ID.
export function trackAd(name: AdEventName, data: AdEventData = {}, eventId = data.orderId ?? randomId(), win: PixelWindow | null = defaultWindow(), only?: readonly AdProvider[]): string | null {
  const providers = loaded.get(win ?? {});
  if (!win || !providers?.size) return null;
  const targets = only ? only.filter(p => providers.has(p)) : [...providers.keys()];
  if (!targets.length) return null;
  const contents = data.contents ?? [];
  const value = amount(data.valueCents);
  const shared = { ...(value !== undefined ? { value } : {}), ...(data.currency ? { currency: data.currency } : {}) };
  if (targets.includes('meta')) {
    const params = name === 'PageView' ? {} : {
      ...shared, content_type: 'product', content_ids: contents.map(c => c.id),
      contents: contents.map(c => ({ id: c.id, quantity: c.quantity, ...(c.priceCents !== undefined ? { item_price: amount(c.priceCents) } : {}) })),
      num_items: contents.reduce((sum, c) => sum + c.quantity, 0), ...(data.orderId ? { order_id: data.orderId } : {}),
    };
    win.fbq?.('track', name, params, { eventID: eventId });
  }
  if (targets.includes('tiktok')) {
    if (name === 'PageView') win.ttq?.page();
    else win.ttq?.track(TIKTOK_EVENTS[name], {
      ...shared, content_type: 'product',
      contents: contents.map(c => ({ content_id: c.id, content_type: 'product', quantity: c.quantity, ...(c.priceCents !== undefined ? { price: amount(c.priceCents) } : {}) })),
      ...(data.orderId ? { order_id: data.orderId } : {}),
    }, { event_id: eventId });
  }
  const google = googleTags.get(win);
  if (targets.includes('google_ads') && name === 'Purchase' && google && win.gtag) {
    const user = google.enhanced && data.user ? Object.fromEntries(Object.entries({ sha256_email_address: data.user.emailHash, sha256_phone_number: data.user.phoneHash })
      .filter(([, v]) => typeof v === 'string' && SHA256_HEX.test(v))) : {};
    win.gtag('event', 'conversion', { send_to: google.sendTo, ...shared, transaction_id: data.orderId ?? eventId, ...(Object.keys(user).length ? { user_data: user } : {}) });
  }
  // Google Analytics: the GA4 event, addressed to its measurement ID only (never to the Google Ads tag on the same page).
  const analytics = analyticsTags.get(win);
  if (targets.includes('google_analytics') && analytics && win.gtag) {
    const items = contents.map(c => ({ item_id: c.id, quantity: c.quantity, ...(c.priceCents !== undefined ? { price: amount(c.priceCents) } : {}) }));
    win.gtag('event', GA_EVENTS[name], { send_to: analytics, event_id: eventId,
      ...(name === 'PageView' ? {} : { ...shared, items }), ...(name === 'Purchase' ? { transaction_id: data.orderId ?? eventId } : {}) });
  }
  return eventId;
}

// Consent mode v2 on a withdrawal of Google Ads or Google Analytics: the running tag learns at once that nothing is
// granted any more (the shop then deletes its cookies and reloads without it).
export function denyGoogle(win: PixelWindow | null = defaultWindow()) {
  const providers = win ? loaded.get(win) : undefined;
  if (providers?.has('google_ads') || providers?.has('google_analytics')) win!.gtag?.('consent', 'update', GOOGLE_DENIED);
}

// The hashes of enhanced conversions, normalized as Google asks: e-mail trimmed and lower case (for gmail.com and
// googlemail.com without dots before the @), phone number in E.164 with + (as normalize_contact_phone in the database:
// digits, 00 or a leading 0 becomes the German country code 49). Each hash only for a usable value.
export function normalizeAdEmail(email: string): string | null {
  const value = email.trim().toLowerCase();
  const at = value.lastIndexOf('@');
  if (at < 1 || at === value.length - 1) return null;
  const [local, domain] = [value.slice(0, at), value.slice(at + 1)];
  return `${domain === 'gmail.com' || domain === 'googlemail.com' ? local.replace(/\./g, '') : local}@${domain}`;
}
export function normalizeAdPhone(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  const number = phone.trim().startsWith('+') ? digits : digits.startsWith('00') ? digits.slice(2) : digits.startsWith('0') ? `49${digits.slice(1)}` : digits;
  return number.length >= 7 ? `+${number}` : null;
}
async function sha256(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
export async function adUserHashes(email: string, phone: string): Promise<AdUserHashes> {
  const [mail, tel] = [normalizeAdEmail(email), normalizeAdPhone(phone)];
  return { ...(mail ? { emailHash: await sha256(mail) } : {}), ...(tel ? { phoneHash: await sha256(tel) } : {}) };
}

// The browser and click IDs the server purchase event of step 3 sends along so the provider can match it (Meta _fbp,
// _fbc; TikTok _ttp, ttclid), read only for vendors whose pixel runs, i.e. with consent. Reading only: the pixels set
// them. Values the server does not recognize are dropped there.
export type AdMatch = { fbp?: string; fbc?: string; ttp?: string; ttclid?: string };
export function adMatchData(win: PixelWindow | null = defaultWindow()): AdMatch {
  const providers = win ? loaded.get(win) : undefined;
  if (!win || !providers?.size) return {};
  const cookies = new Map<string, string>();
  for (const part of (win.document?.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0) { try { cookies.set(part.slice(0, at).trim(), decodeURIComponent(part.slice(at + 1).trim())); } catch { /* not ours */ } }
  }
  const pick = (name: string) => { const value = cookies.get(name); return value && CLICK_ID.test(value) ? value : undefined; };
  const match: AdMatch = {};
  if (providers.has('meta')) { match.fbp = pick('_fbp'); match.fbc = pick('_fbc'); }
  if (providers.has('tiktok')) { match.ttp = pick('_ttp'); match.ttclid = tiktokClickId(win) ?? tiktokClicks.get(win); }
  return Object.fromEntries(Object.entries(match).filter(([, v]) => v)) as AdMatch;
}

// Deletes the pixels' first-party cookies of the given vendors (withdrawal, or a vendor not allowed): on the host and on
// every parent domain a pixel may have set them for. Returns the names it deleted.
export function deletePixelCookies(providers: AdProvider[], doc: Document | null = defaultWindow()?.document ?? null): string[] {
  if (!doc || !providers.length) return [];
  const names = doc.cookie.split(';').map(part => part.split('=')[0].trim()).filter(Boolean)
    .filter(name => providers.some(provider => PIXEL_COOKIES[provider].test(name)));
  const labels = (doc.location?.hostname ?? '').split('.');
  const domains = [''];
  for (let i = 0; i < labels.length - 1; i++) domains.push(`; domain=.${labels.slice(i).join('.')}`);
  for (const name of names) for (const domain of domains) doc.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0; path=/${domain}`;
  return [...new Set(names)];
}
