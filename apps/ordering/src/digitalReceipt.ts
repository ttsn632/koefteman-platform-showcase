// Digitaler Bon (docs/KUNDENDISPLAY.md "Digitaler Bon", migration 202611291431_customer_display_receipt_qr.sql): the
// page behind the QR code the Kundendisplay shows after a Theke sale, https://<shop>/beleg#<token>. The token is in the
// fragment, so it never reaches a server log, the Worker or a Referer; the page reads it and asks
// get_digital_receipt_v1 with the public anon key. Pure rules (path, token, answer, labels, headers); no DOM, no network.
//
// The answer holds what a receipt needs and nothing about the customer: business name and address, order number, date,
// lines (name, quantity, options, prices, deposit), totals, the VAT per rate, payment method, the HelloCash receipt
// number and TSE data when booked. Never name, phone, e-mail, address, notes or account.

export const DIGITAL_RECEIPT_PATH = '/beleg';
export const RECEIPT_RPC = 'get_digital_receipt_v1';

export const isDigitalReceiptPath = (pathname: string) => pathname.replace(/\/+$/, '').toLowerCase() === DIGITAL_RECEIPT_PATH;

// "#<32 characters base64url>" (192 bit); anything else is no token.
export function receiptTokenFromHash(hash: string): string | null {
  const token = hash.replace(/^#/, '');
  return /^[A-Za-z0-9_-]{32}$/.test(token) ? token : null;
}

export type ReceiptOption = Record<string, unknown>;
export type ReceiptLine = { name: string; quantity: number; unitCents: number; lineTotalCents: number; taxRate: number | null; depositCents: number; options: ReceiptOption[] };
export type CashRegisterReceipt = { number: string | null; testMode: boolean; url: string | null; tse: { label: string; value: string }[] };
export type DigitalReceipt = {
  business: { name: string; addressLine1: string | null; addressLine2: string | null; postalCode: string | null; city: string | null };
  orderNumber: string; createdAt: string; timezone: string; currency: string;
  orderType: string; paymentMethod: string; paymentStatus: string; cancelled: boolean;
  items: ReceiptLine[]; totalCents: number; deliveryFeeCents: number; discountCents: number; depositCents: number;
  vatBreakdown: unknown; cashRegister: CashRegisterReceipt | null; expiresAt: string;
};
export type ReceiptAnswer =
  | { state: 'ok'; receipt: DigitalReceipt }
  | { state: 'not_found' }
  | { state: 'rate_limited'; retryAfterSeconds: number }
  | { state: 'error' };

const str = (v: unknown) => (typeof v === 'string' ? v : null);
const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : 0);
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

// get_digital_receipt_v1's answer as the page uses it.
export function parseReceiptAnswer(raw: unknown): ReceiptAnswer {
  const r = obj(raw);
  if (!r) return { state: 'error' };
  if (r.ok === false && r.reason === 'not_found') return { state: 'not_found' };
  if (r.ok === false && r.reason === 'rate_limited') return { state: 'rate_limited', retryAfterSeconds: Math.max(1, int(r.retryAfterSeconds) || 60) };
  const d = r.ok === true ? obj(r.receipt) : null;
  if (!d || typeof d.orderNumber !== 'string' || typeof d.createdAt !== 'string') return { state: 'error' };
  const b = obj(d.business) ?? {};
  const cr = obj(d.cashRegister);
  return { state: 'ok', receipt: {
    business: { name: str(b.name) ?? '', addressLine1: str(b.addressLine1), addressLine2: str(b.addressLine2), postalCode: str(b.postalCode), city: str(b.city) },
    orderNumber: d.orderNumber, createdAt: d.createdAt, timezone: str(d.timezone) ?? 'Europe/Berlin', currency: str(d.currency) ?? 'EUR',
    orderType: str(d.orderType) ?? 'pickup', paymentMethod: str(d.paymentMethod) ?? '', paymentStatus: str(d.paymentStatus) ?? '',
    cancelled: d.cancelled === true,
    items: (Array.isArray(d.items) ? d.items : []).map(obj).filter((i): i is Record<string, unknown> => !!i).map(i => ({
      name: str(i.name) ?? '', quantity: Math.max(1, int(i.quantity)), unitCents: int(i.unitCents), lineTotalCents: int(i.lineTotalCents),
      taxRate: typeof i.taxRate === 'number' ? i.taxRate : null, depositCents: int(i.depositCents),
      options: (Array.isArray(i.options) ? i.options : []).map(obj).filter((o): o is ReceiptOption => !!o),
    })),
    totalCents: int(d.totalCents), deliveryFeeCents: int(d.deliveryFeeCents), discountCents: int(d.discountCents), depositCents: int(d.depositCents),
    vatBreakdown: d.vatBreakdown ?? null,
    cashRegister: cr ? {
      number: str(cr.number), testMode: cr.testMode === true,
      url: str(cr.url) && /^https:\/\//.test(str(cr.url)!) ? str(cr.url) : null,
      tse: (Array.isArray(cr.tse) ? cr.tse : []).map(obj)
        .filter((l): l is Record<string, unknown> => !!l && typeof l.label === 'string' && typeof l.value === 'string')
        .map(l => ({ label: l.label as string, value: l.value as string })),
    } : null,
    expiresAt: str(d.expiresAt) ?? '',
  } };
}

export const PAYMENT_LABELS: Record<string, string> = { cash: 'Bar', card: 'Karte', stripe: 'Online (Karte)', paypal: 'PayPal' };
export const paymentLabel = (method: string) => PAYMENT_LABELS[method] ?? method;

export function money(cents: number, currency: string) {
  return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100);
}

// "29.11.2026, 14:31" in the business's time zone.
export function receiptDateTime(iso: string, timezone: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const opts: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' };
  try { return new Intl.DateTimeFormat('de-DE', { ...opts, timeZone: timezone }).format(date); }
  catch { return new Intl.DateTimeFormat('de-DE', { ...opts, timeZone: 'Europe/Berlin' }).format(date); }
}
export function receiptDate(iso: string, timezone: string) {
  return receiptDateTime(iso, timezone).split(',')[0] ?? '';
}

export const RECEIPT_TEXTS = {
  title: 'Dein Bon',
  loading: 'Bon wird geladen …',
  notFound: 'Diesen Bon gibt es nicht (mehr). Der Link ist abgelaufen oder unvollständig. Den Bon bekommst du auf Wunsch auch im Restaurant.',
  rateLimited: (seconds: number) => `Gerade zu viele Abrufe. Bitte in ${Math.max(1, Math.ceil(seconds / 60))} Min. erneut versuchen.`,
  error: 'Der Bon konnte gerade nicht geladen werden. Bitte versuche es gleich noch einmal.',
  cancelled: 'Diese Bestellung wurde storniert.',
  test: 'Testbeleg (Probebetrieb, ohne steuerliche Wirkung)',
  copy: 'Digitale Kopie deiner Bestellung. Ein Papierbon ist an der Kasse weiter erhältlich.',
  validUntil: (date: string) => `Dieser Link ist bis ${date} abrufbar. Wer ihn hat, kann den Bon sehen; Daten über dich stehen darin nicht.`,
} as const;

// The page's response headers (ordering Worker): never indexed or cached, no Referer, not in a frame.
export const RECEIPT_PAGE_HEADERS: Record<string, string> = {
  'x-robots-tag': 'noindex, nofollow, noarchive',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
};

type RpcFetch = (input: string, init: RequestInit) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
// One lookup with the anon key only (no session, no cookie): PostgREST runs it as anon.
export async function loadDigitalReceipt(config: { url?: string; anonKey?: string }, token: string, fetchImpl: RpcFetch): Promise<ReceiptAnswer> {
  if (!config.url || !config.anonKey) return { state: 'error' };
  try {
    const res = await fetchImpl(`${config.url.replace(/\/+$/, '')}/rest/v1/rpc/${RECEIPT_RPC}`, {
      method: 'POST', headers: { apikey: config.anonKey, 'content-type': 'application/json' }, body: JSON.stringify({ p_token: token }),
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
    });
    if (!res.ok) return { state: 'error' };
    return parseReceiptAnswer(await res.json());
  } catch {
    return { state: 'error' };
  }
}
