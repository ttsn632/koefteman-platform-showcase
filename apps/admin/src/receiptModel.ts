// Receipts of orders in the cash register (docs/BELEGE_KASSE.md), the pure part of the admin: what a receipt's status
// means on screen, which decisions a row offers, the platform switch and the receipt in the order detail. No browser,
// no network.
import type { StatusTone } from './ui/StatusBadge';

export type ReceiptStatus = 'pending' | 'parked' | 'sending' | 'unknown' | 'issued' | 'failed' | 'skipped' | 'discarded';
export type ReceiptAction = 'reconcile' | 'reissue' | 'dismiss' | 'acknowledge';
export type ReceiptGate = 'off' | 'test' | 'live';

// A receipt as order_receipt_v1 and the order_receipts table give it (camelCase from the RPC).
export interface OrderReceipt {
  id: string;
  provider: string;
  kind: 'sale' | 'cancellation';
  status: ReceiptStatus | string;
  testMode: boolean;
  paymentMethod: string;
  externalId: string | null;
  externalNumber: string | null;
  receiptUrl: string | null;
  receiptQr: string | null;
  signature: { qrCodeData: string | null; text: string | null; lines: Array<{ label: string; value: string }> } | null;
  grossCents: number | null;
  issuedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
}

// A row of the receipts list in the settings (order_receipts with the order's number and desk pickup fields).
export interface ReceiptListRow {
  id: string; order_id: string; kind: 'sale' | 'cancellation'; status: string; test_mode: boolean; payment_method: string; external_number: string | null;
  receipt_url: string | null; error_code: string | null; error_message: string | null; updated_at: string;
  orders: { order_number: number; pickup_number?: number | null; channel?: 'online' | 'counter' | 'phone' | 'kiosk' | null } | null;
  company_id?: string | null;
}

export const RECEIPT_KINDS: Record<string, string> = { sale: 'Beleg', cancellation: 'Storno' };
export const PAYMENT_LABELS: Record<string, string> = { cash: 'Bar', card: 'Karte', stripe: 'Stripe (online)', paypal: 'PayPal (online)' };

const STATUS: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: 'Wartet', tone: 'neutral' },
  parked: { label: 'Geparkt', tone: 'neutral' },
  sending: { label: 'Wird gebucht', tone: 'warn' },
  unknown: { label: 'Unklar', tone: 'danger' },
  issued: { label: 'Gebucht', tone: 'ok' },
  failed: { label: 'Nicht gebucht', tone: 'danger' },
  skipped: { label: 'Nicht nötig', tone: 'neutral' },
  discarded: { label: 'Verworfen', tone: 'neutral' },
};

// The platform switch's codes: on an open receipt it waits, on a skipped one the platform refused it for good.
const GATE_CODES = new Set(['receipts_off', 'live_receipts_off']);
// Codes on an open receipt that only mean "waits for the platform or HelloCash", not "needs a human".
const WAITING_CODES = new Set([...GATE_CODES, 'rate_limited', 'token_invalid', 'not_found_yet']);

// The badge of a receipt; a booked receipt with a warning (another amount, found twice) stands out.
export function receiptBadge(receipt: { status: string; errorCode?: string | null; error_code?: string | null }): { label: string; tone: StatusTone } {
  const code = receipt.errorCode ?? receipt.error_code ?? null;
  if (receipt.status === 'issued' && code) return { label: 'Gebucht, prüfen', tone: 'warn' };
  if (receipt.status === 'skipped' && code && GATE_CODES.has(code)) return { label: 'Kein Beleg (Plattform aus)', tone: 'neutral' };
  if (receipt.status === 'skipped' && code === 'company_changed') return { label: 'Kein Beleg (Firma gewechselt)', tone: 'neutral' };
  if ((receipt.status === 'pending' || receipt.status === 'parked' || receipt.status === 'sending') && code && !WAITING_CODES.has(code)) return { label: 'Braucht Hilfe', tone: 'danger' };
  return STATUS[receipt.status] ?? { label: receipt.status, tone: 'neutral' };
}

// Whether a receipt needs a human (the same rule as hellocash_attention_v1, plus open receipts stopped by a missing
// scope or employee).
export function needsHuman(receipt: { status: string; errorCode?: string | null; error_code?: string | null }) {
  const code = receipt.errorCode ?? receipt.error_code ?? null;
  return receipt.status === 'failed' || receipt.status === 'unknown' || (receipt.status === 'issued' && !!code)
    || ((receipt.status === 'pending' || receipt.status === 'parked' || receipt.status === 'sending') && !!code && !WAITING_CODES.has(code));
}

// The decisions a row offers (resolve_order_receipt_v1 checks the same). A sale of a cancelled order is not booked
// again; the database refuses it.
export function receiptActions(receipt: { status: string; errorCode?: string | null; error_code?: string | null; company_id?: string | null },
  connectedCompanyId: string | null = null): ReceiptAction[] {
  const code = receipt.errorCode ?? receipt.error_code ?? null;
  // A receipt of another HelloCash company is never searched or booked again here (resolve_order_receipt_v1 refuses).
  const elsewhere = !!receipt.company_id && receipt.company_id !== connectedCompanyId;
  switch (receipt.status) {
    case 'unknown': case 'sending': return elsewhere ? ['dismiss'] : ['reconcile', 'reissue', 'dismiss'];
    case 'failed': return elsewhere ? ['dismiss'] : ['reissue', 'dismiss'];
    case 'pending': case 'parked': return code && !WAITING_CODES.has(code) ? ['dismiss'] : [];
    case 'issued': return code ? ['acknowledge'] : [];
    default: return [];
  }
}

export const ACTION_LABELS: Record<ReceiptAction, string> = {
  reconcile: 'Erneut suchen', reissue: 'Erneut buchen', dismiss: 'Erledigt', acknowledge: 'Geprüft',
};

// The question before a decision; booking again is only right when HelloCash has no receipt for the order.
export const ACTION_CONFIRM: Record<ReceiptAction, string | null> = {
  reconcile: null,
  reissue: 'Nur, wenn der Beleg in HelloCash fehlt (Belege → Suche nach dem Belegtext: „Online-Bestellung Nr. …“ bzw. Theke/Telefon „Theke Nr. …“ / „Telefon-Bestellung Nr. …“ mit Bestellnummer). Sonst entsteht ein zweiter signierter Beleg. Jetzt erneut buchen?',
  dismiss: 'Der Beleg wurde an der Kasse von Hand erledigt und wird hier nicht mehr gebucht. Fortfahren?',
  acknowledge: null,
};

// What the platform switch means for the restaurant's receipts.
export function gateNotice(gate: ReceiptGate | undefined, testMode: boolean): { tone: 'warn' | 'info' | 'ok'; title: string; text: string } {
  if (gate === 'live') {
    return testMode
      ? { tone: 'info', title: 'Testmodus', text: 'Belege werden als Testbelege gebucht. Live-Belege sind plattformseitig freigegeben; dafür den Testmodus unter „Verbindung“ ausschalten.' }
      : { tone: 'ok', title: 'Live-Belege', text: 'Belege werden echt gebucht und von der HelloCash-TSE signiert.' };
  }
  if (gate === 'test') {
    return testMode
      ? { tone: 'info', title: 'Testmodus', text: 'Belege werden als Testbelege gebucht. Live-Belege gibt die Plattform erst nach TSE und Freigabe der Steuerberatung frei.' }
      : { tone: 'warn', title: 'Live-Belege noch nicht freigegeben', text: 'Der Testmodus ist aus, aber die Plattform lässt nur Testbelege durch. Bis Live-Belege freigegeben sind, bekommen neue Bestellungen keinen Beleg (auch nicht nachträglich); sonst den Testmodus wieder einschalten.' };
  }
  return { tone: 'warn', title: 'Plattformseitig noch aus', text: 'Die Plattform bucht noch keine Belege. Bestellungen bis dahin bekommen keinen Beleg, auch nicht nachträglich; erst Bestellungen ab dem Einschalten.' };
}

const euro = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;

// The receipt in the order detail: the sale receipt (number, test, link and QR to show the customer) and a
// cancellation, as short lines. null when there is nothing to show.
export function orderReceiptView(data: { enabled: boolean; receipts: OrderReceipt[] } | null) {
  if (!data || !data.receipts.length) return null;
  const sale = data.receipts.find(r => r.kind === 'sale') ?? null;
  const cancellation = data.receipts.find(r => r.kind === 'cancellation') ?? null;
  const line = (r: OrderReceipt) => {
    const badge = receiptBadge(r);
    const facts = [r.externalNumber && `Nr. ${r.externalNumber}`, r.testMode && 'Testbeleg', r.grossCents !== null && r.status === 'issued' && euro(Math.abs(r.grossCents))].filter(Boolean).join(' · ');
    return { id: r.id, title: `${RECEIPT_KINDS[r.kind]} HelloCash`, badge, facts, message: r.errorMessage };
  };
  return {
    lines: [sale, cancellation].filter((r): r is OrderReceipt => !!r).map(line),
    // The digital receipt only while the sale stands (not after a cancellation).
    link: sale?.status === 'issued' && !cancellation ? sale.receiptUrl : null,
    qr: sale?.status === 'issued' && !cancellation && sale.receiptQr?.startsWith('data:image/svg+xml;base64,') ? sale.receiptQr : null,
    signature: sale?.status === 'issued' ? sale.signature : null,
  };
}
