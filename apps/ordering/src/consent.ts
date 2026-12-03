// Consent for the ad channels in the shop (docs/WERBE_TRACKING.md, steps 2 and 4; § 25 TDDDG, Art. 6 Abs. 1 lit. a DSGVO).
// The restaurant's configuration (get_shop_tracking_config_v1): no channel on, no banner, nothing changes. Otherwise the
// banner asks once and again after 12 months, for a new text version or a vendor the visitor never decided on. The
// decision is kept in the browser (shopStorage.ts) and logged through the ordering Worker (POST /api/consent). Only the
// vendors the visitor allowed get their pixel (adPixels.ts); a withdrawal deletes their cookies and reloads the page so
// no pixel stays in memory.
import { adMatchData, adUserHashes, deletePixelCookies, denyGoogle, loadedPixels, loadPixels, trackAd, type AdChannel, type AdEventData, type AdEventName, type AdMatch, type AdProvider } from './adPixels';
import { clearAdUser, readConsent, saveAdUser, saveConsent, type StoredConsent } from './shopStorage';

// The banner's categories besides "Notwendig": Google Analytics is "Statistik", the ad channels are "Marketing".
export type ConsentCategory = 'statistics' | 'marketing';
export type TrackingVendor = { provider: AdProvider; name: string; company: string; purpose: string; category?: ConsentCategory };
export const vendorCategory = (vendor: { provider: AdProvider; category?: ConsentCategory }): ConsentCategory =>
  vendor.category ?? (vendor.provider === 'google_analytics' ? 'statistics' : 'marketing');
export type TrackingChannel = AdChannel;
// summary: the short first layer of the banner (versioned with the text); text: the full text the settings show.
export type TrackingConfig = { enabled: false }
  | { enabled: true; textVersion: string; summary: string; text: string; vendors: TrackingVendor[]; channels: TrackingChannel[]; currency: string };
export type ConsentChoice = Partial<Record<AdProvider, boolean>>;
export type ConsentSource = 'shop_banner' | 'shop_settings';
// The consent snapshot an order carries (p_context.consent, step 3): the database checks it against the consent log
// before it writes a server purchase event for a vendor.
export type OrderConsent = { consentId: string; textVersion: string; match: AdMatch };
export type ConsentState = { config: TrackingConfig; tenantId: string | null; stored: StoredConsent | null; settingsOpen: boolean; notice: string | null };

// The decision holds 12 months, then the banner asks again (docs/WERBE_TRACKING.md, "Recht").
export const CONSENT_VALID_DAYS = 365;
export const CONSENT_SAVE_FAILED = 'Deine Einwilligung konnte gerade nicht gespeichert werden, deshalb bleibt alles aus. Bitte versuche es später erneut.';
// The first layer's text of the owner's banner design, when the configuration carries none.
export const CONSENT_SUMMARY = 'Warenkorb und Login brauchen sie. Werbung messen wir nur mit deinem OK.';
const PROVIDERS: AdProvider[] = ['meta', 'tiktok', 'google_ads', 'google_analytics'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERSION = /^[a-z0-9-]{4,40}$/;
const PIXEL_ID = /^[A-Za-z0-9]{6,40}$/;
const GOOGLE_ID = /^AW-[0-9]{6,20}$/;
const GOOGLE_LABEL = /^[A-Za-z0-9_-]{4,64}$/;
const ANALYTICS_ID = /^G-[A-Z0-9]{4,20}$/;

// One channel of the configuration as the shop loads it, or null when it is unusable (Google Ads needs its conversion
// ID and label).
function channelOf(c: any): TrackingChannel | null {
  if (!PROVIDERS.includes(c?.provider) || typeof c.pixelId !== 'string') return null;
  if (c.provider === 'google_analytics') return ANALYTICS_ID.test(c.pixelId) ? { provider: c.provider, pixelId: c.pixelId } : null;
  if (c.provider !== 'google_ads') return PIXEL_ID.test(c.pixelId) ? { provider: c.provider, pixelId: c.pixelId } : null;
  if (!GOOGLE_ID.test(c.pixelId) || typeof c.conversionLabel !== 'string' || !GOOGLE_LABEL.test(c.conversionLabel)) return null;
  return { provider: 'google_ads', pixelId: c.pixelId, conversionLabel: c.conversionLabel, enhancedConversions: c.enhancedConversions === true };
}

export async function loadTrackingConfig(supabase: any, tenantId: string): Promise<TrackingConfig> {
  try {
    const { data, error } = await supabase.rpc('get_shop_tracking_config_v1', { p_tenant_id: tenantId });
    return error ? { enabled: false } : parseTrackingConfig(data);
  } catch { return { enabled: false }; }
}
// get_shop_tracking_config_v1's answer as the shop uses it, also when it comes with the storefront (storefront.ts).
export function parseTrackingConfig(data: any): TrackingConfig {
  try {
    if (data?.enabled !== true || typeof data.textVersion !== 'string' || !VERSION.test(data.textVersion) || typeof data.text !== 'string') return { enabled: false };
    const channels: TrackingChannel[] = (Array.isArray(data.channels) ? data.channels : []).map(channelOf).filter(Boolean) as TrackingChannel[];
    const vendors: TrackingVendor[] = (Array.isArray(data.vendors) ? data.vendors : [])
      .filter((v: any) => channels.some(c => c.provider === v?.provider))
      .map((v: any) => ({ provider: v.provider, name: String(v.name ?? v.provider), company: String(v.company ?? ''), purpose: String(v.purpose ?? ''),
        category: vendorCategory({ provider: v.provider }) }));
    if (!channels.length) return { enabled: false };
    const summary = typeof data.summary === 'string' && data.summary.trim() ? data.summary.trim() : CONSENT_SUMMARY;
    return { enabled: true, textVersion: data.textVersion, summary, text: data.text, vendors, channels, currency: typeof data.currency === 'string' ? data.currency : 'EUR' };
  } catch { return { enabled: false }; }
}

// The stored decision answers the banner shown now: same text version, at most 12 months old, every vendor decided.
export function decisionCurrent(config: TrackingConfig, stored: StoredConsent | null, now = Date.now()): boolean {
  if (!config.enabled || !stored) return false;
  return stored.version === config.textVersion && now - stored.decidedAt < CONSENT_VALID_DAYS * 86400000 && now >= stored.decidedAt - 86400000
    && config.channels.every(c => typeof stored.channels[c.provider] === 'boolean');
}
export function needsDecision(config: TrackingConfig, stored: StoredConsent | null, now = Date.now()): boolean {
  return config.enabled && !decisionCurrent(config, stored, now);
}
// The channels whose pixel may load: on in the restaurant and allowed by a current decision.
export function grantedChannels(config: TrackingConfig, stored: StoredConsent | null, now = Date.now()): TrackingChannel[] {
  if (!config.enabled || !decisionCurrent(config, stored, now)) return [];
  return config.channels.filter(c => stored!.channels[c.provider] === true);
}
// "Akzeptieren" (true) and "Ablehnen" (false) for every vendor the banner shows.
export function choiceForAll(config: TrackingConfig, allow: boolean): ConsentChoice {
  return config.enabled ? Object.fromEntries(config.channels.map(c => [c.provider, allow])) : {};
}

export type PostResult = 'recorded' | 'outdated' | 'failed';
export async function postConsent(fetchImpl: typeof fetch, request: { tenantId: string; consentId: string; marketing: ConsentChoice; textVersion: string; source: ConsentSource }): Promise<PostResult> {
  try {
    const response = await fetchImpl('/api/consent', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) });
    const payload = await response.json().catch(() => null) as { status?: unknown; code?: unknown } | null;
    if (response.ok && payload?.status === 'recorded') return 'recorded';
    return response.status === 409 || payload?.code === 'outdated_consent' ? 'outdated' : 'failed';
  } catch { return 'failed'; }
}

type StorageLike = { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void };
// session: the tab's sessionStorage, where the hashes of Google's enhanced conversions wait for the confirmation page.
export type ConsentEnv = { storage: () => StorageLike | null; session?: () => StorageLike | null; fetch: typeof fetch; now: () => number; randomId: () => string; reload: () => void; win: () => any };
const browserEnv = (): ConsentEnv => ({
  storage: () => { try { return localStorage; } catch { return null; } },
  session: () => { try { return sessionStorage; } catch { return null; } },
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  randomId: () => crypto.randomUUID(),
  reload: () => window.location.reload(),
  win: () => (typeof window === 'undefined' ? null : window),
});

// The shop's consent state: one per page (main.tsx starts it), read by the banner, the footer link and /cookies.
export function createConsentController(env: ConsentEnv = browserEnv()) {
  let state: ConsentState = { config: { enabled: false }, tenantId: null, stored: null, settingsOpen: false, notice: null };
  const listeners = new Set<() => void>();
  const set = (next: Partial<ConsentState>) => { state = { ...state, ...next }; listeners.forEach(l => l()); };
  const read = () => { const s = env.storage(); return s ? readConsent(s) : null; };

  // Loads the pixels the decision allows and deletes the cookies of every vendor it does not allow, also when the
  // restaurant switched a channel off since (Google Ads not allowed: also the stored hashes of enhanced conversions).
  // PageView is not sent here: the shop views own it (OrderingApp, account, through track); decide sends one PageView only when a grant
  // newly loads a pixel. Listeners run after a new load so Purchase can retry.
  function apply() {
    const granted = grantedChannels(state.config, state.stored, env.now());
    const win = env.win();
    deletePixelCookies(PROVIDERS.filter(p => !granted.some(c => c.provider === p)), win?.document ?? null);
    if (!granted.some(c => c.provider === 'google_ads')) { const session = env.session?.(); if (session) clearAdUser(session); }
    const added = loadPixels(granted, win);
    if (added.length) listeners.forEach(l => l());
    return added;
  }

  // A returning visitor's shop may render from its stored copy before the configuration is in (main.tsx): until start
  // has run, the shop's events (track) wait in order, so they reach the pixels the visitor allowed instead of none.
  let deferred = false;
  let pending: { name: AdEventName; data: AdEventData; eventId: string }[] = [];
  function defer() { deferred = true; }
  function track(name: AdEventName, data: AdEventData = {}) {
    if (!deferred) { trackAd(name, data, undefined, env.win()); return; }
    pending.push({ name, data, eventId: data.orderId ?? env.randomId() });
  }
  // tracking: the configuration that came with the storefront (get_shop_tracking_config_v1's answer); without it the
  // configuration is loaded here.
  async function start(supabase: any, tenantId?: string | null, tracking?: { data: unknown }) {
    let id = tenantId ?? null;
    if (!id) {
      try {
        const { data } = await supabase.from('tenants').select('id').eq('domain', env.win()?.location.hostname).eq('is_active', true).maybeSingle();
        id = typeof data?.id === 'string' && UUID.test(data.id) ? data.id : null;
      } catch { id = null; }
    }
    const config = !id ? { enabled: false as const } : tracking ? parseTrackingConfig(tracking.data) : await loadTrackingConfig(supabase, id);
    set({ config, tenantId: id, stored: read() });
    apply();
    deferred = false;
    const queued = pending; pending = [];
    for (const event of queued) trackAd(event.name, event.data, event.eventId, env.win());
  }

  // One decision. Allowing a vendor that was not allowed takes effect only once the log has it (the restaurant must be
  // able to prove every consent); refusing takes effect at once, also when the log is unreachable. A refusal of the
  // Worker for an outdated text or vendor loads the configuration again and asks again.
  async function decide(choice: ConsentChoice, source: ConsentSource, supabase?: any) {
    const config = state.config;
    if (!config.enabled || !state.tenantId) return;
    const now = env.now();
    const before = loadedPixels(env.win());
    const current = grantedChannels(config, state.stored, now).map(c => c.provider);
    const marketing: ConsentChoice = Object.fromEntries(config.channels.map(c => [c.provider, choice[c.provider] === true]));
    const added = config.channels.map(c => c.provider).filter(p => marketing[p] && !current.includes(p));
    const decision = (channels: ConsentChoice): StoredConsent => ({ consentId: state.stored?.consentId ?? env.randomId(), version: config.textVersion, channels: channels as Record<string, boolean>, decidedAt: now });
    const keep = (stored: StoredConsent) => { try { const s = env.storage(); if (s) saveConsent(s, stored); } catch { /* private mode: the decision holds for this page */ } set({ stored, settingsOpen: false, notice: null }); };
    const stored = decision(marketing);
    if (!added.length) keep(stored);
    const result = await postConsent(env.fetch, { tenantId: state.tenantId, consentId: stored.consentId, marketing, textVersion: config.textVersion, source });
    if (result === 'outdated') {
      set({ config: supabase ? await loadTrackingConfig(supabase, state.tenantId) : config, stored: added.length ? state.stored : stored, settingsOpen: false });
      apply();
      return;
    }
    if (added.length && result !== 'recorded') {
      // Nothing new is allowed; what the visitor took back still is taken back.
      if (current.length) keep(decision(Object.fromEntries(Object.entries(marketing).map(([p, on]) => [p, on && current.includes(p as AdProvider)]))));
      set({ notice: CONSENT_SAVE_FAILED });
    } else if (added.length) keep(stored);
    // A vendor whose pixel already ran is no longer allowed: delete its cookies and reload without it.
    const allowed = grantedChannels(state.config, state.stored, now).map(c => c.provider);
    const revoked = before.filter(p => !allowed.includes(p));
    if (revoked.length) {
      if (revoked.includes('google_ads') || revoked.includes('google_analytics')) denyGoogle(env.win());
      if (revoked.includes('google_ads')) { const session = env.session?.(); if (session) clearAdUser(session); }
      deletePixelCookies(revoked, env.win()?.document ?? null); env.reload(); return;
    }
    const addedNow = apply();
    if (addedNow.length) trackAd('PageView', {}, undefined, env.win(), addedNow);
  }

  // Only while the current decision allows a vendor (its pixel runs): otherwise the order carries no consent at all.
  function orderConsent(): OrderConsent | null {
    const config = state.config;
    if (!config.enabled || !state.stored || !grantedChannels(config, state.stored, env.now()).length) return null;
    return { consentId: state.stored.consentId, textVersion: config.textVersion, match: adMatchData(env.win()) };
  }

  // Google's enhanced conversions for the order being placed: only while the current decision allows Google Ads and
  // the restaurant has them on (the channel's advanced matching).
  function enhancedConversions(): boolean {
    return grantedChannels(state.config, state.stored, env.now()).some(c => c.provider === 'google_ads' && c.enhancedConversions === true);
  }
  // Before an online order leaves for Stripe or PayPal: keeps the hashes of its e-mail address and phone number in this
  // tab for the conversion on the confirmation page, only with enhanced conversions allowed. Never fails the order.
  async function keepAdUser(orderId: string, email: string, phone: string) {
    try {
      const session = env.session?.();
      if (session && enhancedConversions()) saveAdUser(session, orderId, await adUserHashes(email, phone), env.now());
    } catch { /* no hashes: the conversion goes without them */ }
  }

  return {
    getState: () => state,
    orderConsent,
    enhancedConversions, keepAdUser,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start, decide, apply, track, defer,
    openSettings: () => { if (state.config.enabled) set({ settingsOpen: true }); },
    closeSettings: () => set({ settingsOpen: false }),
    dismissNotice: () => set({ notice: null }),
  };
}
export type ConsentController = ReturnType<typeof createConsentController>;

// The shop's consent state for the whole page (main.tsx starts it).
export const shopConsent = createConsentController();
