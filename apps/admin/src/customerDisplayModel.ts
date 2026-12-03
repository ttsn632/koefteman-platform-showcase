// Kundendisplay (docs/KUNDENDISPLAY.md, migration 202611281301_customer_display.sql): an iPad facing the customer shows
// the Theke's current cart live, read-only. Pure rules shared by the Theke (what it publishes) and the display page
// (what it shows), so both stay testable without a browser.
//
// Privacy: the state holds the line items (name, chosen ingredients/sauce, quantity, unit and line price), the totals,
// the payment phase and, on "Danke", the order number. Never the customer's name, phone, address, the order notes or a
// line's preparation note (free text). A phone order (Telefon · später) is not shown at all: the display stays on the
// idle screen. The database cleans every state again (customer_display_clean_state).
//
// Digitaler Bon (migration 202611291431_customer_display_receipt_qr.sql): with "Danke" the Theke also sends the sale's
// order id. Only the database reads it: it drops the id and adds the link to the digital receipt of that sale
// (https://<shop>/beleg#<token>), which the display shows as a QR code, with the business's optional sign-up QR code.

export const CUSTOMER_DISPLAY_PATH = '/kundendisplay';
export const CUSTOMER_DISPLAY_MANIFEST_PATH = '/kundendisplay.webmanifest';

export type DisplayPhase = 'idle' | 'cart' | 'card' | 'cash' | 'thanks';
export type DisplayItem = { name: string; details: string[]; quantity: number; unitCents: number; lineCents: number };
// Live mitschauen (migration 202611302300_customer_display_live_building.sql). Owner 30.11.2026: "können wir es so machen,
// dass der user jeden step live mitschaut und nicht das produkt erst sieht wenn wir es ins warenkorb legen?". While a
// product or menu is open in the Theke's configurator, the display shows it on top as "Wird zusammengestellt": its
// picture (a public Storage object of the business: bucket + path, never another address), name, base price, every
// choice so far with its surcharge, the item's running price and the subtotal with the cart. Add or cancel clears it.
// A display or database from before ignores the block (an empty cart with one is published as "cart" with no items,
// which an older display shows as its idle screen).
export type DisplayImage = { bucket: string; path: string };
// One choice: group is what it answers ("Soße", "Getränk"); sub marks a menu product's own option (under that product).
export type DisplayChoice = { group: string; text: string; cents: number; sub?: boolean };
export type DisplayBuilding = {
  kind: 'product' | 'menu'; productId?: string; name: string; image?: DisplayImage;
  // baseCents + the choices' cents = priceCents (the item's price so far, as the Theke's sheet shows it). A menu priced as
  // the sum of its products has no base (noBase): its choices carry the products' single prices and a negative
  // "Menü-Rabatt" line. depositCents: the Pfand of one unit (absent: none), part of the subtotal as on add.
  baseCents: number; priceCents: number; choices: DisplayChoice[]; depositCents?: number; noBase?: boolean;
  // The step being chosen now ("Soße"), or absent.
  step?: string;
};
export type DisplayState = {
  phase: DisplayPhase; items?: DisplayItem[]; totalCents?: number; depositCents?: number; orderNumber?: number;
  // The product or menu being configured at the Theke right now (only with phase cart, card or cash).
  building?: DisplayBuilding;
  // Theke → database only (dropped there): the sale of "Danke".
  orderId?: string;
  // Database → display only: the digital receipt of that sale.
  receiptUrl?: string;
};
export type DisplayHint = { title: string; text: string };
// The second QR code on "Danke" (customer_display_settings.signup_*), e.g. "Konto anlegen & Gewinnspiel-Lose sichern".
export type DisplaySignup = { url: string; label: string };
// demoMode: the restaurant's Vorführ-Modus (docs/VORFUEHRMODUS.md); the display shows customer data never, only the badge.
export type DisplayView = { tenantId: string; tenantName: string; hints: DisplayHint[]; state: DisplayState; ageSeconds: number; signup: DisplaySignup | null; demoMode: boolean };

// The cart lines as the Theke keeps them (counterModel CounterCartLine); only these fields are read.
type CartLine = { name: string; quantity: number; unitCents: number; depositCents?: number; detail?: readonly { text: string }[] };
export type CounterSnapshot = {
  cart: readonly CartLine[];
  // 'later': a phone order, never shown.
  when: 'now' | 'later';
  // The open payment sheet: card → "Bitte am Kartenterminal zahlen", cash → the total to pay in cash.
  payOpen: 'cash' | 'card' | null;
  // The order just booked at this Theke (after a sale in this session), for "Danke! Deine Nr. …"; null otherwise.
  thanksOrderNumber: number | null;
  // Its id, for the database to add the digital receipt's link (never shown on the display).
  thanksOrderId?: string | null;
  // The product or menu open in the configurator (customerDisplayDraft.displayBuilding), or null.
  building?: DisplayBuilding | null;
};

const cents = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : 0);

// What the displays of this Theke show now.
export function displayStateFromCounter(s: CounterSnapshot): DisplayState {
  if (s.when === 'later') return { phase: 'idle' };
  const building = s.building ? cleanBuilding(s.building) : null;
  if (!s.cart.length && !building) {
    if (!s.thanksOrderNumber || s.thanksOrderNumber <= 0) return { phase: 'idle' };
    return { phase: 'thanks', items: [], orderNumber: s.thanksOrderNumber, ...(s.thanksOrderId ? { orderId: s.thanksOrderId } : {}) };
  }
  const items = s.cart.map(l => ({
    name: l.name,
    details: (l.detail ?? []).map(p => p.text).filter(Boolean),
    quantity: l.quantity,
    unitCents: cents(l.unitCents),
    lineCents: cents(l.unitCents) * l.quantity,
  }));
  const depositCents = s.cart.reduce((sum, l) => sum + cents(l.depositCents) * l.quantity, 0);
  const totalCents = items.reduce((sum, i) => sum + i.lineCents, 0) + depositCents;
  return { phase: s.payOpen === 'card' ? 'card' : s.payOpen === 'cash' ? 'cash' : 'cart', items, totalCents, depositCents, ...(building ? { building } : {}) };
}

// The building block as the database keeps it (customer_display_clean_building): bounded texts, whole cents, at most
// 40 choices, a picture only from the public buckets with an object name <uuid>/<file>; null without a name. The display
// reads the stored state through it too, so a malformed block is dropped rather than shown.
const BUILDING_BUCKETS = ['product-images', 'menu-banners'] as const;
export const MAX_BUILDING_CHOICES = 40;
export function cleanBuilding(raw: unknown): DisplayBuilding | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const b = raw as Record<string, unknown>;
  const name = text(b.name, 80);
  if (!name) return null;
  const image = b.image && typeof b.image === 'object' ? b.image as Record<string, unknown> : null;
  const choices = (Array.isArray(b.choices) ? b.choices : []).slice(0, MAX_BUILDING_CHOICES).flatMap(c => {
    const choice = (c && typeof c === 'object' ? c : {}) as Record<string, unknown>;
    const label = text(choice.text, 120);
    return label ? [{ group: text(choice.group, 60), text: label, cents: cents(choice.cents), ...(choice.sub === true ? { sub: true } : {}) }] : [];
  });
  const step = text(b.step, 60);
  return {
    kind: b.kind === 'menu' ? 'menu' : 'product',
    ...(typeof b.productId === 'string' && UUID.test(b.productId) ? { productId: b.productId } : {}),
    name,
    ...(image && (BUILDING_BUCKETS as readonly unknown[]).includes(image.bucket) && typeof image.path === 'string' && OBJECT_NAME.test(image.path)
      ? { image: { bucket: image.bucket as string, path: image.path } } : {}),
    baseCents: cents(b.baseCents),
    priceCents: cents(b.priceCents),
    ...(cents(b.depositCents) > 0 ? { depositCents: cents(b.depositCents) } : {}),
    ...(b.noBase === true ? { noBase: true } : {}),
    choices,
    ...(step ? { step } : {}),
  };
}

// "Danke" with the receipt QR code stays this long (owner 29.11.2026: "etwa 1 minute"), then the idle screen returns;
// at once when the next sale starts at the Theke or the customer taps "Fertig".
export const THANKS_SECONDS = 60;

// The screen the display shows for a state read ageSeconds after it was published.
export function displayScreen(state: DisplayState | null | undefined, ageSeconds: number): DisplayPhase {
  const phase = state?.phase;
  if (phase === 'thanks') return ageSeconds <= THANKS_SECONDS ? 'thanks' : 'idle';
  if (phase === 'cart' || phase === 'card' || phase === 'cash') return state?.items?.length || state?.building ? phase : 'idle';
  return 'idle';
}

// get_customer_display_v1's answer as the display uses it; null: no (or a disconnected) pairing.
export function parseDisplayView(raw: unknown): DisplayView | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.tenantId !== 'string') return null;
  const state = (r.state && typeof r.state === 'object' ? r.state : { phase: 'idle' }) as DisplayState;
  const signup = r.signup && typeof r.signup === 'object' ? r.signup as Record<string, unknown> : null;
  const hints = Array.isArray(r.hints)
    ? r.hints.filter((h): h is DisplayHint => !!h && typeof (h as DisplayHint).title === 'string' && typeof (h as DisplayHint).text === 'string')
    : [];
  return {
    tenantId: r.tenantId,
    tenantName: typeof r.tenantName === 'string' ? r.tenantName : '',
    hints,
    state: {
      ...state, items: Array.isArray(state.items) ? state.items : [], receiptUrl: isReceiptUrl(state.receiptUrl) ? state.receiptUrl : undefined,
      building: state.phase === 'cart' || state.phase === 'card' || state.phase === 'cash' ? cleanBuilding(state.building) ?? undefined : undefined,
    },
    ageSeconds: typeof r.ageSeconds === 'number' ? r.ageSeconds : 0,
    demoMode: r.demoMode === true,
    signup: signup && typeof signup.url === 'string' && /^https:\/\/[^\s"<>]+$/.test(signup.url) && signup.url.length <= 300
      && typeof signup.label === 'string' && signup.label.trim() ? { url: signup.url, label: signup.label.trim().slice(0, 80) } : null,
  };
}

// The link of a digital receipt as the database builds it: https://<shop domain>/beleg#<32 characters base64url>.
export const isReceiptUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^https:\/\/[a-z0-9.-]+\/beleg#[A-Za-z0-9_-]{32}$/.test(value);

// Which "Danke" a tap on "Fertig" ended, so the display shows the idle screen until the next sale's "Danke".
export const thanksKey = (state: DisplayState) => `${state.orderNumber ?? ''}|${state.receiptUrl ?? ''}`;

export const euro = (n: number) => `${(cents(n) / 100).toFixed(2).replace('.', ',')} €`;

export const DISPLAY_TEXTS = {
  card: 'Bitte am Kartenterminal zahlen',
  cash: 'Bitte bar bezahlen',
  thanks: 'Danke!',
  thanksNumber: (n: number) => `Deine Nr. ${n}`,
  receipt: 'Dein Bon',
  receiptHint: 'Mit der Handy-Kamera scannen',
  done: 'Fertig',
  total: 'Summe',
  subtotal: 'Zwischensumme',
  building: 'Wird zusammengestellt',
  pairTitle: 'Kundendisplay koppeln',
  pairHint: 'Code von der Theke eingeben („Kundendisplay“ in der Theke).',
  pairInvalid: 'Der Code stimmt nicht oder ist abgelaufen. Bitte an der Theke einen neuen Code erzeugen.',
  pairLocked: (seconds: number) => `Zu viele Versuche. Bitte in ${Math.max(1, Math.ceil(seconds / 60))} Min. erneut versuchen.`,
  pairUnavailable: 'Gerade keine Verbindung. Bitte gleich noch einmal versuchen.',
  offline: 'Verbindung wird wiederhergestellt …',
  slides: 'Angebote',
  slide: (n: number, count: number) => `Folie ${n} von ${count}`,
  menu: 'Menü',
  raffleTitle: 'Gewinnspiel',
  raffleText: 'Mit Kundenkonto Lose sammeln.',
} as const;

// The message for a claim_customer_display_v1 answer that is not a token.
export function pairMessage(raw: unknown): string {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { reason?: unknown; retryAfterSeconds?: unknown };
  if (r.reason === 'rate_limited') return DISPLAY_TEXTS.pairLocked(typeof r.retryAfterSeconds === 'number' ? r.retryAfterSeconds : 60);
  if (r.reason === 'invalid') return DISPLAY_TEXTS.pairInvalid;
  return DISPLAY_TEXTS.pairUnavailable;
}

export const normalizePairCode = (input: string) => input.replace(/\D/g, '').slice(0, 6);

// The Theke device's own key: one random id per browser and restaurant, kept in localStorage, so a display is bound to
// this Theke (another Theke of the same restaurant has its own displays).
const COUNTER_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export function counterKey(storage: Pick<Storage, 'getItem' | 'setItem'> | null, tenantId: string, random: () => string): string {
  const name = `koefteman-theke-key-${tenantId}`;
  try {
    const stored = storage?.getItem(name);
    if (stored && COUNTER_KEY_PATTERN.test(stored)) return stored;
  } catch { /* private mode: a key for this page's lifetime */ }
  const key = `theke-${random().replace(/[^A-Za-z0-9]/g, '').slice(0, 32)}`;
  try { storage?.setItem(name, key); } catch { /* not kept */ }
  return key;
}

// The display's own token (the pairing), kept on the customer iPad.
export const DISPLAY_TOKEN_STORAGE = 'koefteman-kundendisplay-token';
export const isDisplayToken = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

// How often the display asks for the state (ms): every second while the connection works, slower after a failure.
export const DISPLAY_POLL_MS = 1000;
export const DISPLAY_RETRY_MS = 4000;

// ---------------------------------------------------------------------------------------------
// Flyer (migration 202611301201_customer_display_flyers.sql). Owner 30.11.2026: "blende unsere flyer ein einfach, also
// aktionen Menüs etc. und der kunde soll auch selbst wischen können". The idle screen is a slideshow: the business's
// flyers in their order, or, until it has one to show, fallback slides from public shop data (logo and name, the shop's
// menus with photo and price, a raffle notice only while the raffle runs). Never a referral slide, never customer data.
// ---------------------------------------------------------------------------------------------
// One slide every 8 seconds; after a swipe (or a tap on a dot) the customer gets 15 seconds before it moves on.
export const SLIDE_MS = 8000;
export const SWIPE_PAUSE_MS = 15000;
// The flyers change rarely: read every 5 minutes (and at once after pairing or a reload); a failed read keeps the last.
export const SLIDES_REFRESH_MS = 5 * 60 * 1000;
// A horizontal move of at least this many CSS pixels (and more horizontal than vertical) is a swipe.
export const SWIPE_MIN_PX = 40;

export type DisplaySlide =
  | { kind: 'brand' }
  | { kind: 'flyer'; id: string; src: string; width: number; height: number; title: string }
  | { kind: 'menu'; id: string; name: string; priceCents: number; image: string | null }
  | { kind: 'raffle'; closesAt: string; url: string | null; label: string | null };

// The public Storage buckets a slide image may come from, and the object names the database writes there
// (<tenant uuid>/<file>): anything else is dropped, so the display never loads an address it was not meant to.
const SLIDE_BUCKETS = ['customer-display-flyers', 'product-images', 'menu-banners'] as const;
const OBJECT_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9._-]{1,120}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The address of a public Storage object; storageBase is the project URL without a trailing slash or /rest/v1.
export function publicImageUrl(storageBase: string, bucket: unknown, path: unknown): string | null {
  if (!(SLIDE_BUCKETS as readonly unknown[]).includes(bucket) || typeof path !== 'string' || !OBJECT_NAME.test(path)) return null;
  return `${storageBase}/storage/v1/object/public/${bucket}/${path}`;
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isHttpsLink = (v: unknown): v is string => typeof v === 'string' && /^https:\/\/[^\s"<>]+$/.test(v) && v.length <= 300;

// get_customer_display_slides_v1's answer as slides: the flyers when there are any, else the logo slide, the menus and
// the raffle notice. Anything malformed (or a failed read: null) leaves the logo slide.
export function parseDisplaySlides(raw: unknown, storageBase: string): DisplaySlide[] {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const flyers: DisplaySlide[] = (Array.isArray(r.flyers) ? r.flyers : []).flatMap(f => {
    const src = publicImageUrl(storageBase, 'customer-display-flyers', f?.path);
    const width = Number(f?.width), height = Number(f?.height);
    return src && typeof f.id === 'string' && width > 0 && height > 0
      ? [{ kind: 'flyer' as const, id: f.id, src, width, height, title: text(f.title, 80) }] : [];
  }).slice(0, 30);
  if (flyers.length) return flyers;
  const menus: DisplaySlide[] = (Array.isArray(r.menus) ? r.menus : []).flatMap(m => {
    const name = text(m?.name, 80);
    return name && typeof m.id === 'string' && Number.isInteger(m.priceCents) && m.priceCents >= 0
      ? [{ kind: 'menu' as const, id: m.id, name, priceCents: m.priceCents, image: publicImageUrl(storageBase, m.image?.bucket, m.image?.path) }] : [];
  }).slice(0, 12);
  const raffle = r.raffle && typeof r.raffle === 'object' ? r.raffle as Record<string, unknown> : null;
  const label = raffle ? text(raffle.label, 80) : '';
  const raffleSlide: DisplaySlide[] = raffle && typeof raffle.closesAt === 'string' && !Number.isNaN(Date.parse(raffle.closesAt))
    ? [{ kind: 'raffle', closesAt: raffle.closesAt, url: isHttpsLink(raffle.url) && label ? raffle.url : null, label: isHttpsLink(raffle.url) && label ? label : null }] : [];
  return [{ kind: 'brand' }, ...menus, ...raffleSlide];
}

export const slideKey = (s: DisplaySlide) => (s.kind === 'flyer' || s.kind === 'menu' ? `${s.kind}:${s.id}` : s.kind);

// The slide step later (step 1) or earlier (step -1), going round.
export const slideAfter = (index: number, count: number, step: number) => (count > 0 ? (((index + step) % count) + count) % count : 0);

// The slide step of a finger moved by dx/dy CSS pixels: to the left shows the next slide (1), to the right the previous
// one (-1); a short or mostly vertical move is none (0).
export function swipeStep(dx: number, dy: number): -1 | 0 | 1 {
  if (!Number.isFinite(dx) || Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) <= Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

// How long the current slide stays: the usual 8 seconds, or the pause after the customer swiped. timing replaces the
// two values (the tests run the slideshow faster; the page itself never passes it).
export type SlideTiming = { slideMs?: number; swipePauseMs?: number };
export const slideDelay = (byCustomer: boolean, timing: SlideTiming = {}) =>
  (byCustomer ? timing.swipePauseMs ?? SWIPE_PAUSE_MS : timing.slideMs ?? SLIDE_MS);

// "Teilnahmeschluss 05.12., 17:00 Uhr" in German time.
export function raffleDeadline(closesAt: string): string {
  const d = new Date(closesAt);
  if (Number.isNaN(d.getTime())) return '';
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', ...o }).format(d);
  return `Teilnahmeschluss ${part({ day: '2-digit', month: '2-digit' })}, ${part({ hour: '2-digit', minute: '2-digit', hour12: false })} Uhr`;
}

// The web app manifest of the display page (Zum Home-Bildschirm: full screen, any orientation).
export function displayManifest(): Record<string, unknown> {
  return {
    name: 'Kundendisplay',
    short_name: 'Display',
    start_url: CUSTOMER_DISPLAY_PATH,
    scope: CUSTOMER_DISPLAY_PATH,
    display: 'fullscreen',
    orientation: 'any',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    icons: [192, 512].map(size => ({ src: `/icons/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' })),
  };
}
