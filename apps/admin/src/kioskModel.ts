// Self-service kiosk (docs/KIOSK.md, migration 202611301802_kiosk.sql): the Windows tablet where the customer orders and
// pays by themselves (kueche.koefteman.example/kiosk, full screen or Chrome kiosk mode). Owner 30.11.2026: the tablet becomes
// a kiosk "wie am anfang", the customer pays by card on the kiosk's own SumUp Solo; "fertig bestätigen lassen und wenn
// der kunde nichts macht direkt auf default springen … etwa 1 minute"; Bon als QR-Code.
// Pure rules of the kiosk page (screens, timers, answers of the database and the Worker), so they stay testable without
// a browser. The page itself: Kiosk.tsx.

export const KIOSK_PATH = '/kiosk';
export const KIOSK_MANIFEST_PATH = '/kiosk.webmanifest';
// The Worker routes of the kiosk's card payment (kioskApi.ts); the kitchen host allows exactly these.
export const KIOSK_CHECKOUT_PATHS = ['/api/kiosk/checkout', '/api/kiosk/checkout/status', '/api/kiosk/checkout/cancel'] as const;
export type KioskCheckoutPath = typeof KIOSK_CHECKOUT_PATHS[number];

// The kiosk's own token (the pairing), kept on the tablet.
export const KIOSK_TOKEN_STORAGE = 'koefteman-kiosk-token';
export const isKioskToken = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

// ---------------------------------------------------------------------------------------------
// Timers (owner: "etwa 1 minute")
// ---------------------------------------------------------------------------------------------
// While ordering: after 2 minutes without a touch the kiosk asks "Noch da?" (owner 02.12.2026: "blende es erst nach 2
// minuten inaktivität ein"); without an answer within 20 seconds it starts over (cart emptied, start screen).
export const IDLE_SECONDS = 120;
export const STILL_THERE_SECONDS = 20;
// "Danke! Deine Nr. …" (paid, or to pay at the counter) stays 60 seconds, or until "Fertig".
export const THANKS_SECONDS = 60;
// The card payment: the status every 1.5 seconds; a checkout still open after 2 minutes is "unklar" (as at the Theke).
export const PAY_POLL_MS = 1500;
export const PAY_UNCLEAR_MS = 2 * 60_000;
// The kiosk's state (paired? card ready?) every 30 seconds; the catalogue again at every new order (at most every 2 minutes).
export const KIOSK_REFRESH_MS = 30_000;
export const CATALOG_REFRESH_MS = 2 * 60_000;

// The screens. start: the flyers and "Hier bestellen"; order: categories, products, cart; pay: how to pay;
// paying: the card on the Solo; paid: "Danke" with the receipt QR; counter: the order waits at the counter;
// failed: the card payment did not go through.
export type KioskScreen = 'start' | 'order' | 'pay' | 'paying' | 'paid' | 'counter' | 'failed';

// What the inactivity timer does on a screen after `idleSeconds` without a touch: nothing, ask "Noch da?", or start over.
// Never while the card is on the Solo (paying): the payment ends by itself (paid, failed or unclear).
export function inactivityAction(screen: KioskScreen, idleSeconds: number): 'none' | 'ask' | 'reset' {
  if (screen === 'start' || screen === 'paying') return 'none';
  if (screen === 'paid' || screen === 'counter') return idleSeconds >= THANKS_SECONDS ? 'reset' : 'none';
  if (idleSeconds >= IDLE_SECONDS + STILL_THERE_SECONDS) return 'reset';
  if (idleSeconds >= IDLE_SECONDS) return 'ask';
  return 'none';
}

// Seconds left on the "Noch da?" countdown (0 at the reset).
export const stillThereLeft = (idleSeconds: number) => Math.max(0, Math.ceil(IDLE_SECONDS + STILL_THERE_SECONDS - idleSeconds));

// ---------------------------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------------------------
export type KioskView = { tenantId: string; tenantName: string; kioskName: string; cardReady: boolean };

// get_kiosk_v1's answer; null: no (or a disconnected) pairing.
export function parseKioskView(raw: unknown): KioskView | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.tenantId !== 'string' || !/^[0-9a-f-]{36}$/i.test(r.tenantId)) return null;
  return {
    tenantId: r.tenantId,
    tenantName: typeof r.tenantName === 'string' ? r.tenantName : '',
    kioskName: typeof r.kioskName === 'string' ? r.kioskName : '',
    cardReady: r.cardReady === true,
  };
}

// The link of a digital receipt as the database builds it (https://<shop domain>/beleg#<32 characters base64url>).
export const isReceiptLink = (value: unknown): value is string =>
  typeof value === 'string' && /^https:\/\/[a-z0-9.-]+\/beleg#[A-Za-z0-9_-]{32}$/.test(value);

// The Worker's answer for a card payment (start, status, cancel).
export type PayAnswer = {
  status: string; amountCents?: number; bound?: boolean; booked?: boolean; problem?: string;
  orderNumber?: number; receiptUrl?: string | null;
};
export type PayStep =
  | { kind: 'waiting' }
  | { kind: 'paid'; orderNumber: number; receiptUrl: string | null }
  // Paid at SumUp, not booked yet (the next poll books it), or never booked (amount_mismatch: staff check it).
  | { kind: 'booking' }
  | { kind: 'paid_unbooked' }
  | { kind: 'failed'; reason: 'cancelled' | 'declined' }
  | { kind: 'unclear' };

// What a payment answer means for the kiosk, `elapsedMs` after the payment started.
export function payStep(answer: PayAnswer | null, elapsedMs: number): PayStep {
  const status = answer?.status;
  if (status === 'successful') {
    if (answer?.booked && Number.isInteger(answer.orderNumber) && (answer.orderNumber as number) > 0) {
      return { kind: 'paid', orderNumber: answer.orderNumber as number, receiptUrl: isReceiptLink(answer.receiptUrl) ? answer.receiptUrl : null };
    }
    if (answer?.problem === 'amount_mismatch') return { kind: 'paid_unbooked' };
    return elapsedMs > PAY_UNCLEAR_MS ? { kind: 'paid_unbooked' } : { kind: 'booking' };
  }
  if (status === 'cancelled') return { kind: 'failed', reason: 'cancelled' };
  if (status === 'failed' || status === 'timeout') return { kind: 'failed', reason: 'declined' };
  return elapsedMs > PAY_UNCLEAR_MS ? { kind: 'unclear' } : { kind: 'waiting' };
}

// German text for a refusal of the cart or the payment (code of the Worker or hint of the database).
export function kioskErrorText(code: string | undefined): string {
  switch (code) {
    case 'price_changed': return 'Ein Preis hat sich gerade geändert. Bitte prüfe deine Bestellung.';
    case 'cart_refused': return 'Ein Artikel ist gerade nicht erhältlich. Bitte prüfe deine Bestellung.';
    case 'reader_not_ready': return 'Kartenzahlung ist an diesem Kiosk gerade nicht möglich. Bitte an der Kasse bezahlen.';
    case 'reader_busy': return 'Das Kartenterminal ist gerade beschäftigt. Bitte gleich noch einmal versuchen.';
    case 'rate_limited': return 'Gerade kommen sehr viele Bestellungen. Bitte warte einen Moment.';
    case 'kiosk_unpaired': return 'Dieser Kiosk ist nicht mehr gekoppelt.';
    default: return 'Das hat gerade nicht geklappt. Bitte noch einmal versuchen oder an der Kasse bestellen.';
  }
}

// The code of a refused database call ("An der Kasse bezahlen" goes to place_kiosk_order_v1 directly): its hint, or the
// shop's refusals as cart_refused.
export function placeErrorCode(error: { hint?: unknown; code?: unknown } | null | undefined): string {
  const hint = typeof error?.hint === 'string' ? error.hint : '';
  if (hint === 'price_changed') return 'price_changed';
  if (hint === 'product_coming_soon' || hint === 'cart_too_large') return 'cart_refused';
  const code = typeof error?.code === 'string' ? error.code : '';
  return code === '22023' || code === 'P0001' ? 'cart_refused' : 'unknown';
}

export const KIOSK_TEXTS = {
  order: 'Hier bestellen',
  orderHint: 'Tippe, um deine Bestellung zu starten',
  cart: 'Deine Bestellung',
  cartEmpty: 'Noch nichts ausgewählt. Tippe auf ein Produkt.',
  total: 'Gesamt',
  pay: 'Weiter zur Bezahlung',
  payTitle: 'Wie möchtest du bezahlen?',
  payCard: 'Mit Karte zahlen',
  payCardHint: 'Am Kartenterminal neben dem Kiosk',
  payCounter: 'An der Kasse bezahlen',
  payCounterHint: 'Bar oder Karte an der Theke',
  back: 'Zurück',
  close: 'Schließen',
  cancelOrder: 'Abbrechen',
  paying: 'Bitte jetzt am Kartenterminal bezahlen',
  payingHint: 'Karte oder Handy an das Terminal halten.',
  booking: 'Zahlung erhalten – deine Bestellung wird gebucht …',
  payCancel: 'Zahlung abbrechen',
  payFailed: 'Die Zahlung hat nicht geklappt.',
  payCancelled: 'Die Zahlung wurde abgebrochen.',
  payRetry: 'Nochmal mit Karte',
  payUnclear: 'Wir konnten die Zahlung nicht bestätigen. Bitte melde dich an der Kasse.',
  payUnbooked: 'Bezahlt – bitte melde dich kurz an der Kasse, damit wir deine Bestellung aufnehmen.',
  thanks: 'Danke!',
  thanksNumber: (n: number) => `Deine Nr. ${n}`,
  thanksKitchen: 'Deine Bestellung ist in der Küche. Wir rufen deine Nummer auf.',
  counterTitle: 'Fast geschafft!',
  counterText: (total: string) => `Bitte jetzt an der Kasse bezahlen: ${total}. Danach geht deine Bestellung in die Küche.`,
  receipt: 'Dein Bon',
  receiptHint: 'Mit der Handy-Kamera scannen',
  done: 'Fertig',
  stillThereKicker: 'Kurze Frage',
  stillThere: 'Noch da?',
  stillThereText: 'Deine Bestellung wird sonst gleich gelöscht.',
  stillThereSeconds: (s: number) => `${s} Sekunden`,
  stillThereYes: 'WEITER BESTELLEN',
  stillThereNo: 'Neu starten',
  remove: 'Entfernen',
  categories: 'Kategorien',
  pairTitle: 'Kiosk koppeln',
  pairHint: 'Code aus dem Admin eingeben (Betrieb → Kiosk → „Kiosk koppeln“).',
  pairInvalid: 'Der Code stimmt nicht oder ist abgelaufen. Bitte im Admin einen neuen Code erzeugen.',
  pairLocked: (seconds: number) => `Zu viele Versuche. Bitte in ${Math.max(1, Math.ceil(seconds / 60))} Min. erneut versuchen.`,
  pairUnavailable: 'Gerade keine Verbindung. Bitte gleich noch einmal versuchen.',
  offline: 'Verbindung wird wiederhergestellt …',
  loading: 'Einen Moment …',
} as const;

// The message for a claim_kiosk_v1 answer that is not a token.
export function kioskPairMessage(raw: unknown): string {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { reason?: unknown; retryAfterSeconds?: unknown };
  if (r.reason === 'rate_limited') return KIOSK_TEXTS.pairLocked(typeof r.retryAfterSeconds === 'number' ? r.retryAfterSeconds : 60);
  if (r.reason === 'invalid') return KIOSK_TEXTS.pairInvalid;
  return KIOSK_TEXTS.pairUnavailable;
}

// The web app manifest of the kiosk page (installed as an app, or Chrome --kiosk): full screen, landscape or portrait.
export function kioskManifestBody(): Record<string, unknown> {
  return {
    name: 'Kiosk',
    short_name: 'Kiosk',
    start_url: KIOSK_PATH,
    scope: KIOSK_PATH,
    display: 'fullscreen',
    orientation: 'any',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    icons: [192, 512].map(size => ({ src: `/icons/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' })),
  };
}

// ---------------------------------------------------------------------------------------------
// The product dialog (KioskConfigurator; owner 01.12.2026: "dialog muss so sein dass alle zutaten soßen etc. direkt zu
// sehen sind ohne dass man runterscrollen muss", later "kannst du es nicht so aussehen lassen wie am dialog auf der
// webseite"): the shop's dialog, one step at a time, whose tiles never scroll. kioskTileGrid fits a step's tiles into
// the room its grid has (width × height, px; gap: the grid's gap, options.css): four in a row as in the shop, as high as
// the rows allow (at most square); only when four in a row would leave the tiles lower than KIOSK_TILE_MIN (many
// options, or a low room), five to eight in a row, whichever gives the larger tiles (7 sauces then stand in one row).
// Without a size yet (first paint): four columns, the tiles' own height (0).
// ---------------------------------------------------------------------------------------------
export const KIOSK_TILE_MIN = 96;
export function kioskTileGrid(count: number, width: number, height: number, gap = 8): { cols: number; height: number } {
  if (!(count > 0) || !(width > 0) || !(height > 0)) return { cols: 4, height: 0 };
  const fit = (cols: number) => {
    const rows = Math.ceil(count / cols);
    return { cols, height: Math.max(0, Math.floor(Math.min((width - (cols - 1) * gap) / cols, (height - (rows - 1) * gap) / rows))) };
  };
  const four = fit(4);
  if (four.height >= KIOSK_TILE_MIN) return four;
  return [fit(5), fit(6), fit(7), fit(8)].reduce((best, next) => (next.height > best.height + 1 ? next : best), four);
}
