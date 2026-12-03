// HelloCash receipts on the integration outbox (docs/HELLOCASH.md "Belege", core in docs/BELEGE_KASSE.md): the job
// handlers that turn an order into a receipt signed by the register's TSE, park cash orders, cancel receipts and
// clear up unclear requests. Storage, HelloCash access and the order's receipt lines (built by the industry-neutral
// core, @koefteman/orders/receipt) come in from the caller, so this file holds the rules only.
// * receipt.sale: an online payment that is paid becomes an invoice with "Stripe (online)" / "PayPal (online)"; a
//   cash order is parked when it is accepted (live mode only, parking is a fiscal event without a test mode) and
//   checked out with "Bar" when the money is confirmed; a cash order that was never parked becomes an invoice.
// * receipt.cancel: an issued receipt is cancelled, a parked one discarded; a sale that was never booked needs
//   nothing.
// * Exactly once: HelloCash has no idempotency key. Before an invoice or a parked invoice is requested the receipt
//   row turns 'sending' (with the request and its time); a request whose outcome is unclear (timeout, outage,
//   unreadable answer) turns 'unknown' and is never repeated blindly: the next run searches HelloCash for it (the
//   invoice by our order number in its text and its amount, the parked invoice by its name) and only a human books
//   again after checking the register. A checkout is safe to repeat (a second one answers 409), a cancellation is
//   checked on the invoice itself first.
// * Switches: the tenant decides whether receipts are due at all (trigger, "Belege an HelloCash"); the platform
//   decides which may be booked ('off', 'test' only, or 'live' too). A due receipt the platform refuses is skipped for
//   good and never booked later; only a parked sale or the cancellation of a booked receipt waits for it.
// * A register without an active TSE (451 tse_required) refuses cleanly: nothing was booked, the receipt is 'failed'
//   with that explanation and can be booked again once the TSE is active.
import { HelloCashError, helloCashErrorMessage, type HelloCashClient, type HelloCashInvoice, type HelloCashInvoiceItem, type HelloCashReceiptOutput } from './hellocash';
import type { ClaimedJob, JobHandler, JobResult } from './outbox';

export type ReceiptStatus = 'pending' | 'parked' | 'sending' | 'unknown' | 'issued' | 'failed' | 'skipped' | 'discarded';
export type ReceiptRequest = 'park' | 'invoice' | 'checkout' | 'cancel';
// Which receipts the platform lets through: none, test receipts only, or test and live receipts.
export type ReceiptGate = 'off' | 'test' | 'live';

export interface ReceiptRow {
  id: string;
  kind: 'sale' | 'cancellation';
  status: ReceiptStatus;
  testMode: boolean;
  paymentMethod: 'cash' | 'stripe' | 'paypal' | string;
  externalId: string | null;
  externalNumber: string | null;
  parkedId: string | null;
  // The HelloCash company the receipt is bound to (once a request went out); null before.
  companyId?: string | null;
  request: ReceiptRequest | null;
  grossCents: number | null;
  attemptedAt: string | null;
  reconcileCount: number;
  errorCode: string | null;
}

// A receipt line as the core builds it (@koefteman/orders/receipt ReceiptLine).
export interface ReceiptLine {
  kind: string;
  name: string;
  quantity: number;
  unitCents: number;
  taxRate: number;
  productId: string | null;
  discountCents: number;
}

export interface ReceiptContext {
  order: {
    id: string; orderNumber: string; status: string; paymentMethod: string; paymentStatus: string; totalCents: number;
    channel?: string | null; pickupNumber?: number | null;
  } | null;
  // The lines, or why the core could not build them (code and German sentence).
  lines: ReceiptLine[] | { error: string; message: string };
  // HelloCash article id per platform product id (linked products only).
  articles: Record<string, string>;
  sale: ReceiptRow | null;
  cancellation: ReceiptRow | null;
  // The HelloCash company connected now.
  companyId: string | null;
}

export interface ReceiptRecord {
  externalId?: string | null;
  externalNumber?: string | null;
  parkedId?: string | null;
  request?: ReceiptRequest | null;
  receiptUrl?: string | null;
  receiptQr?: string | null;
  signature?: { qrCodeData: string | null; text: string | null; lines: Array<{ label: string; value: string }> } | null;
  grossCents?: number | null;
  taxes?: Array<{ rate: number; grossCents: number; netCents: number; vatCents: number }> | null;
  lines?: unknown[] | null;
  attemptedAt?: 'now' | string | null;
  reconcileCount?: number;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface ReceiptStore {
  context(tenantId: string, orderId: string): Promise<ReceiptContext>;
  // Changes the row only while its status is one of from; false when someone else changed it meanwhile.
  record(receiptId: string, from: ReceiptStatus[], status: ReceiptStatus, data?: ReceiptRecord): Promise<boolean>;
  tokenRejected(tenantId: string): Promise<void>;
}

export type ClientFor = (tenantId: string) => Promise<HelloCashClient | null>;

// Names in HelloCash. "Bar" is built in; "Karte" and the online methods are created (type "Sonstige") when missing.
// The employee "Online-Shop" is the cashier of online and counter receipts and is required to discard a parked invoice.
export const PAYMENT_METHOD_NAMES: Record<string, string> = {
  cash: 'Bar', card: 'Karte', stripe: 'Stripe (online)', paypal: 'PayPal (online)',
};
export const ONLINE_EMPLOYEE = 'Online-Shop';
// Desk channels (counter / phone) use Theke / Telefon labels with the continuous order number, the self-service kiosk
// (docs/KIOSK.md) "Kiosk"; online keeps the shop text.
export const receiptText = (orderNumber: string, channel?: string | null) => {
  if (channel === 'kiosk') return `Kiosk Nr. ${orderNumber}`;
  if (channel === 'counter' || channel === 'phone') {
    return channel === 'phone' ? `Telefon-Bestellung Nr. ${orderNumber}` : `Theke Nr. ${orderNumber}`;
  }
  return `Online-Bestellung Nr. ${orderNumber}`;
};
export const parkedName = (orderNumber: string, channel?: string | null) => {
  if (channel === 'kiosk') return `Kiosk Nr. ${orderNumber}`;
  if (channel === 'counter' || channel === 'phone') {
    return channel === 'phone' ? `Telefon Nr. ${orderNumber}` : `Theke Nr. ${orderNumber}`;
  }
  return `Online Nr. ${orderNumber}`;
};
const isDeskPayment = (method: string) => method === 'cash' || method === 'card';
// Searches for an unclear request: after 2, 10 and 30 minutes; then a human decides.
export const RECONCILE_WAITS = [120, 600, 1800];

const NOT_CONNECTED: JobResult = { outcome: 'deferred', errorCode: 'not_connected', message: 'HelloCash ist nicht verbunden.', retryAfterSeconds: 300, pauseTenant: true };
type GateCode = 'receipts_off' | 'live_receipts_off';
// A receipt nothing was sent for yet is never booked later when the platform switch refuses it; one already under way
// at the register (parked, a cancellation of a booked one) waits until the switch lets it through again.
const GATE_SKIPPED: Record<GateCode, string> = {
  receipts_off: 'Belege waren plattformseitig nicht eingeschaltet. Diese Bestellung bekommt keinen Beleg, auch nicht nachträglich.',
  live_receipts_off: 'Live-Belege waren plattformseitig nicht freigegeben (erst nach TSE und Steuerberatung). Diese Bestellung bekommt keinen Beleg, auch nicht nachträglich.',
};
const GATE_WAITING: Record<GateCode, string> = {
  receipts_off: 'Belege sind plattformseitig ausgeschaltet. Der schon begonnene Beleg wartet, bis sie wieder eingeschaltet sind.',
  live_receipts_off: 'Live-Belege sind plattformseitig nicht freigegeben. Der schon begonnene Beleg wartet, bis sie freigegeben sind.',
};
const UNCLEAR = 'Unklar, ob HelloCash den Beleg gebucht hat. Er wird in HelloCash gesucht und nicht doppelt gebucht.';
const NEEDS_HUMAN = 'Unklar, ob HelloCash den Beleg gebucht hat, und in HelloCash nicht gefunden. Bitte in HelloCash prüfen: fehlt er, „Erneut buchen“, sonst „Erledigt“.';
const ISSUED_DONE: ReceiptStatus[] = ['issued', 'skipped', 'discarded', 'failed'];
const COMPANY_CHANGED_MESSAGE = 'Andere HelloCash-Firma verbunden: Dieser Beleg gehört zur bisherigen Firma und wird nicht an die neue geschickt. Bitte in der bisherigen Firma von Hand erledigen.';
const COMPANY_CHANGED: JobResult = { outcome: 'failed', errorCode: 'company_changed', message: COMPANY_CHANGED_MESSAGE, detail: { action: 'company_changed' } };
// A receipt bound to another HelloCash company than the connected one is never sent anywhere.
const otherCompany = (row: ReceiptRow, context: ReceiptContext) => !!row.companyId && row.companyId !== context.companyId;
const CHANGED: JobResult = { outcome: 'skipped', message: 'Der Beleg wurde inzwischen geändert.', detail: { action: 'none' } };
// The online employee is optional on a receipt: without employees:read the receipt is booked without a cashier.
const optional = (error: unknown) => { if (error instanceof HelloCashError && error.kind === 'forbidden') return null; throw error; };

// Whether HelloCash certainly did not book anything for this error (the request was refused).
function refused(error: unknown): error is HelloCashError {
  return error instanceof HelloCashError && ['unauthorized', 'forbidden', 'not_found', 'conflict', 'validation', 'rate_limited', 'tse_required'].includes(error.kind);
}

const cents = (euros: number) => Math.round(euros * 100);
const euros = (value: number) => Math.round(value) / 100;
const dateOf = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86400000).toISOString().slice(0, 10);
// Exact receipt text from createInvoice (channel label + number), with a trailing boundary so "Nr. 7" does not hit "Nr. 70".
const noteMatches = (note: string | null, text: string) =>
  !!note && !!text && new RegExp(`${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9A-Za-z])`).test(note);

// Whether HelloCash booked the same gross per rate as our lines (a checkout carries no text, so the amount alone
// could be any counter sale).
function sameRates(invoice: HelloCashInvoice, lines: readonly ReceiptLine[]): boolean {
  const byRate = new Map<number, number>();
  for (const line of lines) {
    const rate = Math.round(line.taxRate * 100);
    byRate.set(rate, (byRate.get(rate) ?? 0) + line.unitCents * line.quantity - line.discountCents);
  }
  for (const tax of invoice.taxes) {
    const rate = Math.round(tax.rate * 100);
    byRate.set(rate, (byRate.get(rate) ?? 0) - cents(tax.gross));
  }
  return [...byRate.values()].every(rest => rest === 0);
}

function invoiceRecord(invoice: HelloCashInvoice, output: HelloCashReceiptOutput | null): ReceiptRecord {
  return {
    externalId: String(invoice.id), externalNumber: invoice.number ? invoice.number.slice(0, 64) : null,
    receiptUrl: output?.link ?? null, receiptQr: output?.qr ?? null, signature: invoice.signature,
    grossCents: cents(invoice.grossTotal),
    taxes: invoice.taxes.map(t => ({ rate: t.rate, grossCents: cents(t.gross), netCents: cents(t.net), vatCents: cents(t.tax) })),
  };
}

// What HelloCash booked compared with what was meant: another amount (e.g. prices read as net) or a live receipt
// where a test receipt was meant. The receipt exists either way; the warning waits for a human.
function warning(invoice: HelloCashInvoice, expectedCents: number, testMode: boolean): { errorCode: string; errorMessage: string } | null {
  if (cents(invoice.grossTotal) !== expectedCents) {
    return { errorCode: 'amount_mismatch', errorMessage: `HelloCash hat ${euros(cents(invoice.grossTotal)).toFixed(2).replace('.', ',')} € gebucht, die Bestellung hat ${euros(expectedCents).toFixed(2).replace('.', ',')} €. Bitte den Beleg in HelloCash prüfen.` };
  }
  if (testMode && invoice.mode === 'default') {
    return { errorCode: 'mode_mismatch', errorMessage: 'Als Testbeleg gemeint, aber in HelloCash im Live-Modus gebucht. Bitte den Beleg in HelloCash prüfen.' };
  }
  return null;
}

// The invoice items: gross price per unit in euros, our rate, the HelloCash article where the product is linked.
export function invoiceItems(lines: readonly ReceiptLine[], articles: Record<string, string>): HelloCashInvoiceItem[] {
  return lines.map(line => {
    const article = line.productId ? articles[line.productId] : undefined;
    return {
      name: line.name.slice(0, 150), quantity: line.quantity, price: euros(line.unitCents), tax_rate: line.taxRate,
      ...(article && /^[0-9]{1,15}$/.test(article) ? { article_id: Number(article) } : {}),
      ...(line.discountCents > 0 ? { discount_unit: 'absolute' as const, discount_value: euros(line.discountCents) } : {}),
    };
  });
}

export function helloCashReceiptHandlers({ clientFor, store, gate }: { clientFor: ClientFor; store: ReceiptStore; gate: ReceiptGate }): Record<string, JobHandler> {
  // Payment methods and the online employee of a tenant, read once per run.
  const methods = new Map<string, Promise<Set<string>>>();
  const employees = new Map<string, Promise<number | null>>();

  async function ensurePaymentMethod(client: HelloCashClient, tenantId: string, name: string, stage: { scope: string }) {
    if (name === PAYMENT_METHOD_NAMES.cash) return;
    stage.scope = 'payment_methods:read';
    if (!methods.has(tenantId)) {
      methods.set(tenantId, client.listPaymentMethods().then(list => new Set(list.map(m => m.name.trim().toLowerCase())))
        .catch(error => { methods.delete(tenantId); throw error; }));
    }
    const known = await methods.get(tenantId)!;
    if (known.has(name.toLowerCase())) return;
    stage.scope = 'payment_methods:write';
    await client.createPaymentMethod({ name, type: 'other' });
    known.add(name.toLowerCase());
  }

  async function onlineEmployee(client: HelloCashClient, tenantId: string, stage: { scope: string }) {
    stage.scope = 'employees:read';
    if (!employees.has(tenantId)) {
      employees.set(tenantId, client.listEmployees().then(list => {
        const named = list.filter(e => e.name.trim().toLowerCase() === ONLINE_EMPLOYEE.toLowerCase());
        return named.length === 1 ? named[0].id : null;
      }).catch(error => { employees.delete(tenantId); throw error; }));
    }
    return employees.get(tenantId)!;
  }

  // The platform switch: why this receipt may not be booked now, or null.
  function gateRefusal(row: ReceiptRow): GateCode | null {
    if (gate === 'off') return 'receipts_off';
    if (gate === 'test' && !row.testMode) return 'live_receipts_off';
    return null;
  }
  const gateWait = (code: GateCode): JobResult => ({ outcome: 'deferred', errorCode: code, message: GATE_WAITING[code], retryAfterSeconds: 3600 });

  // The job outcome for a refused request (nothing was booked). A rate limit or a rejected token waits with the row
  // back where it was; anything else stops with the explanation: the row turns 'failed', except a parked sale, which
  // stays parked (the parked invoice is still open at the register and must be checked out or discarded, never
  // replaced by a second invoice).
  async function refusal(job: ClaimedJob, row: ReceiptRow, back: ReceiptStatus, error: HelloCashError, scope: string): Promise<JobResult> {
    const message = helloCashErrorMessage(error, scope);
    if (error.kind === 'unauthorized') await store.tokenRejected(job.tenantId);
    if (error.kind === 'rate_limited' || error.kind === 'unauthorized') {
      const code = error.kind === 'unauthorized' ? 'token_invalid' : 'rate_limited';
      await store.record(row.id, ['sending'], back, { errorCode: code, errorMessage: message });
      return { outcome: 'deferred', errorCode: code, message, retryAfterSeconds: error.retryAfterSeconds ?? (error.kind === 'unauthorized' ? 300 : 60), pauseTenant: true };
    }
    const code = error.kind === 'validation' ? `validation:${error.code}`.slice(0, 64) : error.kind === 'forbidden' ? 'forbidden' : error.kind;
    await store.record(row.id, ['sending', 'pending', 'parked'], back === 'parked' ? 'parked' : 'failed', { errorCode: code, errorMessage: message });
    return { outcome: 'failed', errorCode: code, message, detail: { action: 'failed', ...(error.kind === 'forbidden' ? { scope } : {}), ...(error.fields.length ? { fields: error.fields } : {}) },
      // A register without TSE refuses every receipt: leave the tenant's other receipts for later instead of
      // sending each one into the same refusal.
      ...(error.kind === 'tse_required' ? { pauseTenant: true, retryAfterSeconds: 900 } : {}) };
  }

  // A read failed before anything that books was sent (payment methods, employees, the search). A missing scope is
  // written to the receipt so the admin shows it, the status stays; the job waits. Other errors follow readError.
  async function readFailure(job: ClaimedJob, row: ReceiptRow, error: unknown, scope: string): Promise<JobResult> {
    if (error instanceof HelloCashError && error.kind === 'unauthorized') await store.tokenRejected(job.tenantId);
    const result = readError(job, error, scope);
    if (result.errorCode === 'forbidden') await store.record(row.id, [row.status], row.status, { errorCode: 'forbidden', errorMessage: result.message });
    return result;
  }

  // An answer that leaves open whether HelloCash booked: the row turns 'unknown' and the next run searches.
  async function unclear(row: ReceiptRow, error: unknown): Promise<JobResult> {
    const code = error instanceof HelloCashError ? error.code : 'unexpected';
    await store.record(row.id, ['sending'], 'unknown', { errorCode: code, errorMessage: UNCLEAR, reconcileCount: 0 });
    return { outcome: 'retry', errorCode: code, message: UNCLEAR, retryAfterSeconds: RECONCILE_WAITS[0], detail: { action: 'unclear' } };
  }

  // An unclear request that was not found (yet): search again later, after the last search a human decides.
  async function notFound(row: ReceiptRow, what: string): Promise<JobResult> {
    const count = row.reconcileCount + 1;
    if (count < RECONCILE_WAITS.length) {
      await store.record(row.id, ['unknown', 'sending'], 'unknown', { reconcileCount: count, errorCode: 'not_found_yet', errorMessage: UNCLEAR });
      return { outcome: 'retry', errorCode: 'not_found_yet', message: `${what} noch nicht in HelloCash gefunden; es wird erneut gesucht.`, retryAfterSeconds: RECONCILE_WAITS[count] };
    }
    await store.record(row.id, ['unknown', 'sending'], 'unknown', { reconcileCount: count, errorCode: 'receipt_unclear', errorMessage: NEEDS_HUMAN });
    return { outcome: 'failed', errorCode: 'receipt_unclear', message: NEEDS_HUMAN, detail: { action: 'unclear' } };
  }

  // The invoices of the days around the attempt that could be this one: same amount, booked after the attempt.
  async function candidates(client: HelloCashClient, attemptedAt: string, expectedCents: number) {
    const list = await client.listInvoices({ from: dateOf(attemptedAt, -1), to: dateOf(attemptedAt, 1) });
    const since = Date.parse(attemptedAt) - 15 * 60000;
    return list.filter(i => cents(i.grossTotal) === expectedCents && (!i.createdAt || Number.isNaN(Date.parse(i.createdAt)) || Date.parse(i.createdAt) >= since));
  }

  // receipt.sale --------------------------------------------------------------------------------
  async function sale(job: ClaimedJob): Promise<JobResult> {
    if (!job.subjectId) return { outcome: 'failed', errorCode: 'invalid_job', message: 'Auftrag ohne Bestellung.' };
    const context = await store.context(job.tenantId, job.subjectId);
    const order = context.order;
    let row = context.sale;
    if (!order || !row) return { outcome: 'skipped', message: 'Für diese Bestellung ist kein Beleg vorgemerkt.', detail: { action: 'none' } };
    if (ISSUED_DONE.includes(row.status)) return { outcome: 'skipped', message: 'Der Beleg ist schon erledigt.', detail: { action: 'none' } };
    if (otherCompany(row, context)) {
      if (row.status === 'pending') await store.record(row.id, ['pending'], 'pending', { errorCode: 'company_changed', errorMessage: COMPANY_CHANGED_MESSAGE });
      return COMPANY_CHANGED;
    }
    const cancelled = order.status === 'cancelled' || order.paymentStatus === 'refunded';
    if (cancelled && (row.status === 'pending' || row.status === 'parked')) {
      return { outcome: 'skipped', message: 'Bestellung storniert; der Storno-Auftrag erledigt den Beleg.', detail: { action: 'none' } };
    }
    const paid = order.paymentStatus === 'paid';
    if (row.status === 'pending' && !paid && !(isDeskPayment(row.paymentMethod) && !row.testMode)) {
      return { outcome: 'skipped', message: 'Wartet auf die Zahlung.', detail: { action: 'waiting' } };
    }
    if (row.status === 'parked' && !paid) return { outcome: 'skipped', message: 'Geparkt; wird bei der Zahlung kassiert.', detail: { action: 'waiting' } };
    const closed = gateRefusal(row);
    if (closed) {
      if (row.status === 'pending') {
        if (!await store.record(row.id, ['pending'], 'skipped', { errorCode: closed, errorMessage: GATE_SKIPPED[closed] })) return CHANGED;
        return { outcome: 'skipped', errorCode: closed, message: GATE_SKIPPED[closed], detail: { action: 'gate_closed' } };
      }
      if (row.status === 'parked') await store.record(row.id, ['parked'], 'parked', { errorCode: closed, errorMessage: GATE_WAITING[closed] });
      return gateWait(closed);
    }
    const client = await clientFor(job.tenantId);
    if (!client) return NOT_CONNECTED;
    const stage = { scope: 'invoices:read' };

    // An unclear request first: find out what HelloCash did before anything is sent.
    if (row.status === 'sending' || row.status === 'unknown') {
      try {
        const found = await reconcileSale(client, row, order, 'error' in context.lines ? null : context.lines);
        if ('result' in found) return found.result;
        row = found.row;
      } catch (error) {
        return readFailure(job, row, error, row.request === 'park' || row.request === 'checkout' ? 'parked_invoices:read' : 'invoices:read');
      }
      if (row.status === 'issued') return { outcome: 'succeeded', message: 'Beleg in HelloCash gefunden.', detail: { action: 'found', externalId: row.externalId } };
      if (row.status === 'parked' && !paid) return { outcome: 'succeeded', message: 'Geparkten Beleg in HelloCash gefunden.', detail: { action: 'found_parked' } };
    }

    const methodName = PAYMENT_METHOD_NAMES[row.paymentMethod] ?? PAYMENT_METHOD_NAMES.cash;
    if (row.status === 'parked' && row.parkedId) {
      // The money is there: check the parked invoice out (its positions are HelloCash's; a second checkout answers
      // 409, so this may be repeated).
      let cashier: number | null;
      try {
        await ensurePaymentMethod(client, job.tenantId, methodName, stage);
        cashier = await onlineEmployee(client, job.tenantId, stage).catch(optional);
      } catch (error) {
        return readFailure(job, row, error, stage.scope);
      }
      stage.scope = 'parked_invoices:write';
      if (!await store.record(row.id, ['parked'], 'sending', { request: 'checkout', attemptedAt: 'now', errorCode: null, errorMessage: null })) return CHANGED;
      try {
        const { invoice, output } = await client.checkoutParkedInvoice(row.parkedId, { payment_method: methodName, output_format: 'digital', ...(cashier ? { cashier_id: cashier } : {}) });
        return await issued(row, invoice, output, order.totalCents);
      } catch (error) {
        if (error instanceof HelloCashError && (error.kind === 'conflict' || error.kind === 'not_found')) {
          // Checked out or discarded at the register meanwhile: look for the invoice.
          await store.record(row.id, ['sending'], 'unknown', { errorCode: error.kind, errorMessage: UNCLEAR, reconcileCount: 0 });
          return { outcome: 'retry', errorCode: error.kind, message: UNCLEAR, retryAfterSeconds: 5, detail: { action: 'unclear' } };
        }
        return refused(error) ? refusal(job, row, 'parked', error, stage.scope) : unclear(row, error);
      }
    }
    if (row.status !== 'pending') return { outcome: 'skipped', message: 'Nichts zu tun.', detail: { action: 'none' } };

    if ('error' in context.lines) {
      const lineError = context.lines;
      const code = `lines:${lineError.error}`.slice(0, 64);
      await store.record(row.id, ['pending'], 'failed', { errorCode: code, errorMessage: lineError.message });
      return { outcome: 'failed', errorCode: code, message: lineError.message, detail: { action: 'failed' } };
    }
    const lines = context.lines;
    const items = invoiceItems(lines, context.articles);

    if (!paid) {
      // A cash order accepted in live mode: park it now, the TSE transaction starts with the order.
      stage.scope = 'parked_invoices:write';
      if (!await store.record(row.id, ['pending'], 'sending', { request: 'park', attemptedAt: 'now', lines, errorCode: null, errorMessage: null })) return CHANGED;
      try {
        const parkedInvoice = await client.parkInvoice({
          name: parkedName(order.orderNumber, order.channel), items,
        });
        await store.record(row.id, ['sending'], 'parked', { parkedId: String(parkedInvoice.id), errorCode: null, errorMessage: null });
        return { outcome: 'succeeded', message: 'In HelloCash geparkt; wird bei der Zahlung kassiert.', detail: { action: 'parked', parkedId: String(parkedInvoice.id) } };
      } catch (error) {
        return refused(error) ? refusal(job, row, 'pending', error, stage.scope) : unclear(row, error);
      }
    }

    // Paid and not parked: one signed invoice.
    let cashier: number | null;
    try {
      await ensurePaymentMethod(client, job.tenantId, methodName, stage);
      cashier = await onlineEmployee(client, job.tenantId, stage).catch(optional);
    } catch (error) {
      return readFailure(job, row, error, stage.scope);
    }
    stage.scope = 'invoices:write';
    if (!await store.record(row.id, ['pending'], 'sending', { request: 'invoice', attemptedAt: 'now', lines, errorCode: null, errorMessage: null })) return CHANGED;
    try {
      const { invoice, output } = await client.createInvoice({
        items, payment_method: methodName, text: receiptText(order.orderNumber, order.channel),
        test_mode: row.testMode, output_format: 'digital', locale: 'de_DE',
        ...(cashier ? { cashier_id: cashier } : {}),
      });
      return await issued(row, invoice, output, order.totalCents);
    } catch (error) {
      return refused(error) ? refusal(job, row, 'pending', error, stage.scope) : unclear(row, error);
    }
  }

  async function issued(row: ReceiptRow, invoice: HelloCashInvoice, output: HelloCashReceiptOutput | null, expectedCents: number): Promise<JobResult> {
    const warn = warning(invoice, expectedCents, row.testMode);
    const data = { ...invoiceRecord(invoice, output), errorCode: warn?.errorCode ?? null, errorMessage: warn?.errorMessage ?? null };
    // The receipt exists now; a failed write is tried once more before the next run has to find it again.
    if (!await store.record(row.id, ['sending'], 'issued', data).catch(() => store.record(row.id, ['sending'], 'issued', data))) {
      return { outcome: 'succeeded', message: 'Beleg gebucht, der Eintrag wurde inzwischen geändert.', detail: { action: 'issued', externalId: String(invoice.id) } };
    }
    return { outcome: 'succeeded', message: warn ? warn.errorMessage : `Beleg gebucht (Nr. ${invoice.number ?? invoice.id})${row.testMode ? ', Testbeleg' : ''}.`,
      detail: { action: 'issued', externalId: String(invoice.id), ...(warn ? { warning: warn.errorCode } : {}) } };
  }

  // Finds out what an unclear sale request did. Returns the row as it is now, or the job's result when the search
  // has to wait or a human has to decide.
  async function reconcileSale(client: HelloCashClient, row: ReceiptRow, order: NonNullable<ReceiptContext['order']>, lines: readonly ReceiptLine[] | null): Promise<{ row: ReceiptRow } | { result: JobResult }> {
    const attemptedAt = row.attemptedAt ?? new Date().toISOString();
    if (row.request === 'park' || row.request === 'checkout') {
      const open = await client.listParkedInvoices();
      if (row.request === 'checkout' && row.parkedId) {
        if (open.some(p => String(p.id) === row.parkedId)) {
          // Still parked: the checkout did not happen and may be sent again.
          await store.record(row.id, ['unknown', 'sending'], 'parked', { errorCode: null, errorMessage: null, reconcileCount: 0 });
          return { row: { ...row, status: 'parked' } };
        }
      } else {
        const named = open.filter(p => p.name === parkedName(order.orderNumber, order.channel));
        if (named.length === 1) {
          await store.record(row.id, ['unknown', 'sending'], 'parked', { parkedId: String(named[0].id), errorCode: null, errorMessage: null, reconcileCount: 0 });
          return { row: { ...row, status: 'parked', parkedId: String(named[0].id) } };
        }
        if (named.length > 1) {
          const message = `In HelloCash sind ${named.length} Belege „${parkedName(order.orderNumber, order.channel)}“ geparkt. Bitte einen davon an der Kasse verwerfen und hier „Erneut suchen“.`;
          await store.record(row.id, ['unknown', 'sending'], 'unknown', { errorCode: 'duplicate_parked', errorMessage: message, reconcileCount: RECONCILE_WAITS.length });
          return { result: { outcome: 'failed', errorCode: 'duplicate_parked', message, detail: { action: 'unclear' } } };
        }
        return { result: await notFound(row, 'Der geparkte Beleg') };
      }
    }
    // An invoice (or a checkout that is no longer parked): the invoices of those days with our amount, read in full
    // for our order number (only for an invoice we created; a checkout carries no text, so it must match our lines per
    // rate).
    const found = await candidates(client, attemptedAt, order.totalCents);
    let matches: HelloCashInvoice[] = [];
    if (row.request === 'checkout') {
      if (found.length === 1 && lines) {
        const invoice = await client.getInvoice(found[0].id);
        if (sameRates(invoice, lines)) matches = [invoice];
      }
    } else {
      const expectedNote = receiptText(order.orderNumber, order.channel);
      for (const summary of found.slice(0, 20)) {
        const invoice = await client.getInvoice(summary.id);
        if (noteMatches(invoice.note, expectedNote)) matches.push(invoice);
      }
    }
    if (!matches.length) return { result: await notFound(row, 'Der Beleg') };
    const data = { ...invoiceRecord(matches[0], null), reconcileCount: 0,
      ...(matches.length > 1
        ? { errorCode: 'duplicate_receipts', errorMessage: `In HelloCash gibt es ${matches.length} Belege für diese Bestellung (Nr. ${matches.map(m => m.number ?? m.id).join(', ')}). Bitte die doppelten in HelloCash stornieren.` }
        : warning(matches[0], order.totalCents, row.testMode) ?? { errorCode: null, errorMessage: null }) };
    await store.record(row.id, ['unknown', 'sending'], 'issued', data);
    return { row: { ...row, status: 'issued', externalId: String(matches[0].id) } };
  }

  // receipt.cancel ------------------------------------------------------------------------------
  async function cancel(job: ClaimedJob): Promise<JobResult> {
    if (!job.subjectId) return { outcome: 'failed', errorCode: 'invalid_job', message: 'Auftrag ohne Bestellung.' };
    const context = await store.context(job.tenantId, job.subjectId);
    const { order, sale: saleRow, cancellation: row } = context;
    if (!order || !saleRow || !row) return { outcome: 'skipped', message: 'Für diese Bestellung ist kein Storno vorgemerkt.', detail: { action: 'none' } };
    if (ISSUED_DONE.includes(row.status)) return { outcome: 'skipped', message: 'Der Storno ist schon erledigt.', detail: { action: 'none' } };
    if (otherCompany(saleRow, context) || otherCompany(row, context)) {
      await store.record(row.id, ['pending'], 'failed', { errorCode: 'company_changed', errorMessage: COMPANY_CHANGED_MESSAGE });
      return COMPANY_CHANGED;
    }
    const reason = order.paymentStatus === 'refunded' ? 'Zahlung erstattet' : 'Bestellung storniert';

    if (saleRow.status === 'pending' || saleRow.status === 'failed') {
      // Nothing was booked: nothing to cancel.
      await store.record(saleRow.id, ['pending', 'failed'], 'skipped', { errorCode: 'order_cancelled', errorMessage: `${reason}, bevor ein Beleg gebucht wurde.` });
      await store.record(row.id, ['pending'], 'skipped', { errorCode: null, errorMessage: 'Es war kein Beleg gebucht.' });
      return { outcome: 'succeeded', message: `${reason}; es war kein Beleg gebucht.`, detail: { action: 'nothing_booked' } };
    }
    if (saleRow.status === 'skipped' || saleRow.status === 'discarded') {
      await store.record(row.id, ['pending'], 'skipped', { errorMessage: 'Es war kein Beleg gebucht.' });
      return { outcome: 'skipped', message: 'Es war kein Beleg gebucht.', detail: { action: 'nothing_booked' } };
    }
    if (saleRow.status === 'sending' || saleRow.status === 'unknown') {
      return { outcome: 'deferred', errorCode: 'sale_unclear', message: 'Wartet, bis geklärt ist, ob der Beleg gebucht wurde.', retryAfterSeconds: 600 };
    }
    const closed = gateRefusal(row);
    if (closed) return gateWait(closed);
    const client = await clientFor(job.tenantId);
    if (!client) return NOT_CONNECTED;
    const stage = { scope: 'employees:read' };
    try {
      if (saleRow.status === 'parked' && saleRow.parkedId) {
        // Never checked out: discard the parked invoice (repeatable: a second discard answers 409).
        const employee = await onlineEmployee(client, job.tenantId, stage);
        if (!employee) {
          const message = `Zum Verwerfen des geparkten Belegs braucht HelloCash einen Mitarbeiter. Bitte in HelloCash einen Mitarbeiter „${ONLINE_EMPLOYEE}“ anlegen; der Storno wird dann erneut versucht.`;
          await store.record(row.id, ['pending'], 'pending', { errorCode: 'employee_missing', errorMessage: message });
          return { outcome: 'deferred', errorCode: 'employee_missing', message, retryAfterSeconds: 3600 };
        }
        stage.scope = 'parked_invoices:write';
        try {
          await client.discardParkedInvoice(saleRow.parkedId, { employee_id: employee, reason });
        } catch (error) {
          if (!(error instanceof HelloCashError && (error.kind === 'conflict' || error.kind === 'not_found'))) throw error;
        }
        await store.record(saleRow.id, ['parked'], 'discarded', { errorCode: null, errorMessage: `${reason}; geparkter Beleg verworfen.` });
        await store.record(row.id, ['pending'], 'skipped', { errorCode: null, errorMessage: 'Geparkter Beleg verworfen, kein Storno nötig.' });
        return { outcome: 'succeeded', message: 'Geparkten Beleg in HelloCash verworfen.', detail: { action: 'discarded' } };
      }
      if (saleRow.status !== 'issued' || !saleRow.externalId) {
        return { outcome: 'skipped', message: 'Kein gebuchter Beleg zu stornieren.', detail: { action: 'none' } };
      }
      stage.scope = 'invoices:read';
      if (row.status === 'sending' || row.status === 'unknown') {
        // Did the cancellation arrive? The invoice says so.
        const current = await client.getInvoice(saleRow.externalId);
        if (current.status === 'cancelled' || current.cancellationNumber !== null) return await cancelled(row, current);
        if (!await store.record(row.id, ['sending', 'unknown'], 'pending', { errorCode: null, errorMessage: null })) {
          return { outcome: 'skipped', message: 'Der Storno wurde inzwischen geändert.', detail: { action: 'none' } };
        }
      }
      const cashier = await onlineEmployee(client, job.tenantId, stage).catch(error => {
        if (error instanceof HelloCashError && error.kind === 'forbidden') return null;
        throw error;
      });
      stage.scope = 'invoices:write';
      if (!await store.record(row.id, ['pending'], 'sending', { request: 'cancel', attemptedAt: 'now', errorCode: null, errorMessage: null })) {
        return { outcome: 'skipped', message: 'Der Storno wurde inzwischen geändert.', detail: { action: 'none' } };
      }
      try {
        const invoice = await client.cancelInvoice(saleRow.externalId, { reason, ...(cashier ? { cashier_id: cashier } : {}) });
        return await cancelled(row, invoice);
      } catch (error) {
        if (refused(error)) return refusal(job, row, 'pending', error, stage.scope);
        await store.record(row.id, ['sending'], 'unknown', { errorCode: error instanceof HelloCashError ? error.code : 'unexpected', errorMessage: 'Unklar, ob HelloCash den Storno gebucht hat. Der Beleg wird geprüft.' });
        return { outcome: 'retry', errorCode: error instanceof HelloCashError ? error.code : 'unexpected', message: 'Unklar, ob HelloCash den Storno gebucht hat. Der Beleg wird geprüft.', retryAfterSeconds: 60 };
      }
    } catch (error) {
      return readFailure(job, row, error, stage.scope);
    }
  }

  async function cancelled(row: ReceiptRow, invoice: HelloCashInvoice): Promise<JobResult> {
    await store.record(row.id, ['sending', 'unknown', 'pending'], 'issued', {
      externalId: String(invoice.id), externalNumber: invoice.cancellationNumber !== null ? String(invoice.cancellationNumber) : invoice.number,
      signature: invoice.cancellationSignature ?? invoice.signature, grossCents: -cents(invoice.grossTotal), errorCode: null, errorMessage: null });
    return { outcome: 'succeeded', message: `Storno gebucht${invoice.cancellationNumber !== null ? ` (Nr. ${invoice.cancellationNumber})` : ''}.`, detail: { action: 'cancelled', externalId: String(invoice.id) } };
  }

  // An error of a read (nothing was sent that books): the HelloCash answer decides, nothing on the row changes.
  function readError(job: ClaimedJob, error: unknown, scope: string): JobResult {
    const message = helloCashErrorMessage(error, scope);
    if (!(error instanceof HelloCashError)) return { outcome: 'retry', errorCode: 'unexpected', message };
    switch (error.kind) {
      case 'rate_limited': return { outcome: 'deferred', errorCode: 'rate_limited', message, retryAfterSeconds: error.retryAfterSeconds ?? 60, pauseTenant: true };
      case 'unauthorized': return { outcome: 'deferred', errorCode: 'token_invalid', message, retryAfterSeconds: 300, pauseTenant: true };
      case 'forbidden': return { outcome: 'deferred', errorCode: 'forbidden', message, retryAfterSeconds: 3600, detail: { scope } };
      default: return { outcome: job.attempts >= job.maxAttempts ? 'deferred' : 'retry', errorCode: error.code, message, ...(job.attempts >= job.maxAttempts ? { retryAfterSeconds: 3600 } : {}) };
    }
  }

  return { 'receipt.sale': sale, 'receipt.cancel': cancel };
}
