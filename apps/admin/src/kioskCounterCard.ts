// "Karte" for an open kiosk order at the counter (docs/KIOSK.md, migration 202612010901_kiosk_counter_card_solo.sql):
// the order's total goes to the Theke's SumUp Solo like a Theke sale (/api/sumup/checkout, docs/SUMUP.md), and the order
// is paid (settle_kiosk_order_v1 with the checkout's key) only once SumUp confirmed exactly that amount. Declined or
// cancelled: nothing is booked, the order stays open. Without a ready Solo the Theke's manual flow stays (amount typed on
// the terminal, "Karte bezahlt"). The running attempt is kept per order in the tab's sessionStorage, so a reload or a
// view switch asks the same checkout again instead of charging a second time.

export const KIOSK_CARD_POLL_MS = 2000;
// As at the Theke (docs/SUMUP.md): a checkout without an answer for 2 minutes is "unklar", never booked by itself.
export const KIOSK_CARD_UNCLEAR_MS = 120_000;

export type KioskCardStatus = { status?: string; amountCents?: number; bound?: boolean } | null;
export type KioskCardStep = 'waiting' | 'book' | 'mismatch' | 'declined' | 'unclear';
export type KioskCardHeld = { key: string; orderId: string; amountCents: number; startedAt: number };

// What a status answer of SumUp means for the order: book only a successful payment of exactly its total.
export function kioskCardStep(answer: KioskCardStatus, totalCents: number, elapsedMs: number, unclearMs = KIOSK_CARD_UNCLEAR_MS): KioskCardStep {
  if (answer?.status === 'successful') return answer.amountCents === totalCents ? 'book' : 'mismatch';
  if (answer?.status === 'failed' || answer?.status === 'cancelled' || answer?.status === 'timeout') return 'declined';
  return elapsedMs >= unclearMs ? 'unclear' : 'waiting';
}

const storageKey = (tenantId: string, orderId: string) => `kp.kioskCard.${tenantId}.${orderId}`;
const KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function readKioskCardHeld(tenantId: string, orderId: string): KioskCardHeld | null {
  try {
    const raw = JSON.parse(globalThis.sessionStorage?.getItem(storageKey(tenantId, orderId)) ?? 'null');
    if (!raw || typeof raw.key !== 'string' || !KEY.test(raw.key) || raw.orderId !== orderId
      || !Number.isInteger(raw.amountCents) || typeof raw.startedAt !== 'number') return null;
    return raw as KioskCardHeld;
  } catch { return null; }
}
export function writeKioskCardHeld(tenantId: string, held: KioskCardHeld) {
  try { globalThis.sessionStorage?.setItem(storageKey(tenantId, held.orderId), JSON.stringify(held)); } catch { /* the attempt still runs in this view */ }
}
export function clearKioskCardHeld(tenantId: string, orderId: string) {
  try { globalThis.sessionStorage?.removeItem(storageKey(tenantId, orderId)); } catch { /* nothing kept */ }
}

export const newKioskCardKey = () => (globalThis.crypto?.randomUUID?.() ?? `00000000-0000-4000-8000-${Date.now().toString(16).padStart(12, '0').slice(-12)}`);

// The database's refusal in the words of the counter.
export function kioskSettleMessage(error: { message?: string; hint?: string } | null | undefined): string {
  switch (error?.hint) {
    case 'kiosk_card_needs_solo': return 'Karte geht nur über das Solo der Theke. Bitte erneut „Karte“ tippen.';
    case 'payment_open': return 'SumUp hat die Zahlung noch nicht bestätigt. Nicht gebucht.';
    case 'amount_mismatch': return 'Der bezahlte Betrag passt nicht zur Bestellung. Nicht gebucht, bitte in der SumUp-App prüfen.';
    case 'checkout_used': return 'Diese Solo-Zahlung gehört schon zu einer anderen Bestellung. Nicht gebucht.';
    case 'checkout_not_found': return 'Die Solo-Zahlung wurde nicht gefunden. Nicht gebucht.';
    case 'order_cancelled': return 'Die Bestellung ist storniert.';
    default: return error?.message ?? 'Kassieren fehlgeschlagen.';
  }
}
