// After Theke/desk checkout: wait for the HelloCash sale to be issued, then print that already booked invoice (never
// the digital customer page, never a second invoice): on the Epson network printer assigned to the receipt type, or
// with Star PassPRNT and a short-lived URL of our own endpoint that returns narrow HTML of it when no printer is
// assigned or the printer has not printed within 15 seconds (networkPrint.ts). Print failure must never undo the order;
// the UI shows the error and offers reprint. Online unpaid cash/card: non-fiscal kitchen ticket on arrival, the same
// way (docs/THEKE.md).
import { awaitNetworkPrint, claimNetworkPrintFallback, requestNetworkPrint, type NetworkPrintTiming } from './networkPrint';
import { buildStarPassPrntUri, currentAdminPassPrntBackUrl, openStarPassPrnt, type PassPrntDrawer } from './passprnt';
import { displayPickupNumber, driverTicket, isDrinksOnly, itemComponents, namedOptions, removedOptions, typeLabel, type Order, type OrderItem } from './orderModel';
import type { OrderReceipt } from './receiptModel';
import { kickReceipts } from './orderActions';
import { withStoredCustomerFields } from './orderReads';

type RpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
  // The stored order for a ticket built here (orderReads.ts withStoredCustomerFields).
  from?(table: string): any;
  auth: { getSession(): PromiseLike<{ data: { session: { access_token: string } | null } }> };
};

/** `sent` = handed to PassPRNT; `printed` = printed by the network printer. */
export type ThekePrintStatus = 'idle' | 'waiting' | 'printing' | 'sent' | 'printed' | 'failed' | 'skipped';

export type ThekePrintResult = {
  status: ThekePrintStatus;
  message: string | null;
  orderId: string;
  /**
   * Soft failure: sale may still become issued (pending timeout, failed job that can reissue). Online auto-print
   * may release the once-per-order claim and retry while Bestellungen stays open. Omitted / false = terminal.
   */
  retryable?: boolean;
};

/** sessionStorage key: last Theke print context (order/invoice reference only; no customer data, no tokens). */
export const THEKE_LAST_PRINT_KEY = 'koefteman-theke-last-print';

/**
 * sessionStorage key prefix: online orders already claimed for auto-print in this tab session
 * (order ids only; no customer data). Full key is `${ONLINE_AUTO_PRINTED_KEY}:${tenantId}` so tenants
 * do not overwrite each other. Prevents duplicate PassPRNT opens across reloads in the same tab.
 */
export const ONLINE_AUTO_PRINTED_KEY = 'koefteman-online-auto-printed';

export type OnlineAutoPrintClaimResult = 'claimed' | 'duplicate' | 'unprotected';

export type ThekeLastPrintStoredStatus = Extract<ThekePrintStatus, 'waiting' | 'sent' | 'printed' | 'failed' | 'skipped'>;

/** How a print run is started: `reprint` = "Erneut drucken" (prints again at the network printer, too). */
export type ThekePrintOptions = { reprint?: boolean; timing?: NetworkPrintTiming };

export type ThekePrintKind = 'fiscal' | 'kitchen';

export type ThekeLastPrintContext = {
  tenantId: string;
  orderId: string;
  orderNumber?: number;
  totalCents?: number;
  pay?: 'cash' | 'card';
  /** fiscal = HelloCash HTML-Bon via print-file; kitchen = non-fiscal Küchenbon (html=). Omitted legacy = fiscal. */
  kind?: ThekePrintKind;
  status?: ThekeLastPrintStoredStatus;
  message?: string | null;
};

/** Minimal order fields for online auto-print eligibility (Bestellungen monitor). */
export type OnlineAutoPrintOrder = {
  id: string;
  status: string;
  channel?: string | null;
  payment_method: string;
  payment_status: string;
  order_items?: readonly OrderItem[];
};

const POLL_MS = 1500;
const POLL_ROUNDS = 20; // ~30s with kick at start
const TENANT_ID_RE = /^[0-9a-f-]{36}$/i;
const ORDER_ID_RE = /^[0-9a-f-]{36}$/i;
const MAX_ONLINE_AUTO_PRINTED = 200;

function saleReceipt(data: unknown): (OrderReceipt & { externalId?: string | null }) | null {
  if (!data || typeof data !== 'object') return null;
  const receipts = (data as { receipts?: unknown }).receipts;
  if (!Array.isArray(receipts)) return null;
  const sale = receipts.find((r): r is OrderReceipt & { externalId?: string | null } =>
    !!r && typeof r === 'object' && (r as OrderReceipt).kind === 'sale');
  return sale ?? null;
}

function isStoredPrintStatus(value: unknown): value is ThekeLastPrintStoredStatus {
  return value === 'waiting' || value === 'sent' || value === 'printed' || value === 'failed' || value === 'skipped';
}

/** A stored print status as the boards show it; a legacy entry without one counts as sent. */
export function storedPrintStatus(value: ThekeLastPrintContext['status']): ThekeLastPrintStoredStatus {
  return value ?? 'sent';
}

/** The success line of a print run. */
export function printSuccessText(status: ThekePrintStatus): string | null {
  if (status === 'sent') return 'Bon an PassPRNT gesendet.';
  if (status === 'printed') return 'Bon am Netzwerkdrucker gedruckt.';
  return null;
}

function isOnlineChannel(channel: string | null | undefined): boolean {
  // order_channel enum: online | counter | phone; column NOT NULL DEFAULT 'online'.
  return channel === 'online';
}

/**
 * Prepaid online orders (Stripe / PayPal already paid) get a HelloCash sale queued on payment, so the same
 * PassPRNT fiscal path as Theke can wait for the issued invoice.
 */
export function isPrepaidOnlineAutoPrintCandidate(o: OnlineAutoPrintOrder): boolean {
  if (!ORDER_ID_RE.test(o.id)) return false;
  if (o.status !== 'new') return false;
  if (!isOnlineChannel(o.channel)) return false;
  if (o.payment_status !== 'paid') return false;
  return o.payment_method === 'stripe' || o.payment_method === 'paypal';
}

/**
 * Unpaid online cash/card: no HelloCash invoice yet — print a non-fiscal kitchen ticket on arrival; the till
 * receipt prints later on payment (confirmCashPayment / Theke path). A drinks-only order (isDrinksOnly) gets no kitchen
 * ticket: the kitchen has nothing to prepare.
 */
export function isKitchenOnlineAutoPrintCandidate(o: OnlineAutoPrintOrder): boolean {
  if (!ORDER_ID_RE.test(o.id)) return false;
  if (o.status !== 'new') return false;
  if (!isOnlineChannel(o.channel)) return false;
  if (o.payment_method !== 'cash' && o.payment_method !== 'card') return false;
  if (o.payment_status === 'failed' || o.payment_status === 'refunded' || o.payment_status === 'paid') return false;
  return Array.isArray(o.order_items) && o.order_items.length > 0 && !isDrinksOnly(o);
}

export function onlineAutoPrintKind(o: OnlineAutoPrintOrder): ThekePrintKind | null {
  if (isPrepaidOnlineAutoPrintCandidate(o)) return 'fiscal';
  if (isKitchenOnlineAutoPrintCandidate(o)) return 'kitchen';
  return null;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function paymentMethodTicketLabel(method: string): string {
  if (method === 'cash') return 'Bar';
  if (method === 'card') return 'Karte';
  return method;
}

/** The order fields a kitchen ticket prints; a phone delivery also prints its Fahrer-Bon (driverTicket). */
export type KitchenTicketOrder = Pick<Order, 'order_number' | 'order_type' | 'channel' | 'payment_method' | 'notes' | 'order_items'>
  & Partial<Pick<Order, 'customer_name' | 'customer_phone' | 'delivery_address' | 'total_cents' | 'payment_status'>>;

/**
 * Compact non-fiscal kitchen ticket HTML for PassPRNT html= (58 mm / size=2). No prices, no HelloCash; only the
 * Fahrer-Bon of a phone delivery names the amount to collect.
 */
export function buildKitchenTicketHtml(o: KitchenTicketOrder): string {
  const lines: string[] = [];
  for (const item of o.order_items) {
    const reward = item.loyalty_reward;
    const cardName = Array.isArray(reward) ? reward[0]?.card_name : reward?.card_name;
    lines.push(`<div class="item"><div class="name">${escapeHtml(`${item.quantity}× ${item.product_name}`)}${cardName ? ` <span class="tag">${escapeHtml(`Treueprämie · ${cardName}`)}</span>` : ''}</div>`);
    for (const row of itemComponents(item)) {
      lines.push(`<div class="opt">${escapeHtml(row.component.name ?? '')}</div>`);
      for (const opt of row.options) {
        if (opt.name) lines.push(`<div class="opt2">${escapeHtml(opt.name)}</div>`);
      }
      for (const text of row.removed) lines.push(`<div class="opt2 ohne">${escapeHtml(text)}</div>`);
    }
    for (const opt of namedOptions(item)) {
      if (opt.name) lines.push(`<div class="opt">${escapeHtml(opt.name)}</div>`);
    }
    for (const text of removedOptions(item)) lines.push(`<div class="opt ohne">${escapeHtml(text)}</div>`);
    if (item.preparation_note) {
      lines.push(`<div class="note">Hinweis: ${escapeHtml(item.preparation_note)}</div>`);
    }
    lines.push('</div>');
  }
  const orderNotes = typeof o.notes === 'string' && o.notes.trim()
    ? `<div class="note">Bestellhinweis: ${escapeHtml(o.notes.trim())}</div>`
    : '';
  const driver = driverTicket(o);
  const driverBlock = driver ? `<div class="driver"><div class="mark">Fahrer-Bon – Lieferung</div>${
    driver.name ? `<div class="dname">${escapeHtml(driver.name)}</div>` : ''}${
    driver.address.map(line => `<div class="daddr">${escapeHtml(line)}</div>`).join('')}${
    driver.phone ? `<div class="dname">Tel. ${escapeHtml(driver.phone)}</div>` : ''}<div class="dpay">${escapeHtml(driver.payment)}</div></div>` : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
body{font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:13px;margin:0;padding:6px;color:#000}
.mark{font-weight:700;border:2px solid #000;padding:4px 6px;margin:0 0 8px;display:inline-block}
h1{font-size:20px;margin:0 0 4px}
.meta{margin:0 0 10px;font-size:12px}
.item{margin:0 0 10px;padding:0 0 6px;border-bottom:1px dashed #000}
.name{font-weight:700;font-size:14px}
.opt{margin:2px 0 0 10px}.opt2{margin:1px 0 0 20px;font-size:12px}
.ohne{font-weight:700}
.note{margin:4px 0 0 10px;font-weight:700}
.tag{font-weight:500;font-size:11px}
.driver{margin:0 0 10px;padding:0 0 6px;border-bottom:2px solid #000}
.dname{font-weight:700;font-size:14px}.daddr{font-weight:700;font-size:18px}.dpay{font-weight:700;font-size:18px;margin:4px 0 0}
</style></head><body>
<div class="mark">Küchenbon – kein Beleg</div>
<h1>Nr. ${escapeHtml(String(displayPickupNumber(o)))}</h1>
<div class="meta">${escapeHtml(typeLabel(o))} · ${escapeHtml(paymentMethodTicketLabel(o.payment_method))}</div>
${driverBlock}${lines.join('')}${orderNotes}
</body></html>`;
}

function onlineAutoPrintedStorageKey(tenantId: string): string {
  return `${ONLINE_AUTO_PRINTED_KEY}:${tenantId}`;
}

/** In-tab fallback when sessionStorage is missing/quota — same session only; reload may reprint. */
const memoryOnlineAutoPrinted = new Map<string, string[]>();

function readMemoryOnlineAutoPrintedIds(tenantId: string): string[] {
  return memoryOnlineAutoPrinted.get(tenantId) ?? [];
}

function rememberOnlineAutoPrintClaim(tenantId: string, orderId: string): void {
  const prev = readMemoryOnlineAutoPrintedIds(tenantId);
  if (prev.includes(orderId)) return;
  memoryOnlineAutoPrinted.set(tenantId, [...prev, orderId].slice(-MAX_ONLINE_AUTO_PRINTED));
}

function readOnlineAutoPrintedIds(tenantId: string): string[] {
  if (typeof sessionStorage === 'undefined' || !TENANT_ID_RE.test(tenantId)) return [];
  try {
    const raw = sessionStorage.getItem(onlineAutoPrintedStorageKey(tenantId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { orderIds?: unknown };
    if (!parsed || !Array.isArray(parsed.orderIds)) return [];
    return parsed.orderIds.filter((id): id is string => typeof id === 'string' && ORDER_ID_RE.test(id));
  } catch {
    return [];
  }
}

/** Whether this tab session already claimed auto-print for the order (same tenant). */
export function hasOnlineAutoPrintClaim(tenantId: string, orderId: string): boolean {
  if (!TENANT_ID_RE.test(tenantId) || !ORDER_ID_RE.test(orderId)) return false;
  if (readMemoryOnlineAutoPrintedIds(tenantId).includes(orderId)) return true;
  return readOnlineAutoPrintedIds(tenantId).includes(orderId);
}

/**
 * Claims an order for one-shot auto-print in this tab session.
 * `claimed` = persisted; `duplicate` = already claimed; `unprotected` = storage unavailable but claimed
 * in memory for this page load (still print; reload may reprint). Claim before PassPRNT so a reload
 * during waiting does not open a second print when storage works.
 * Soft failures (sale not issued yet) should `releaseOnlineAutoPrintClaim` so a later issued receipt
 * can auto-print once while Bestellungen stays open — once-per-order means once successfully sent.
 */
export function claimOnlineAutoPrint(tenantId: string, orderId: string): OnlineAutoPrintClaimResult {
  if (!TENANT_ID_RE.test(tenantId) || !ORDER_ID_RE.test(orderId)) return 'duplicate';
  if (readMemoryOnlineAutoPrintedIds(tenantId).includes(orderId)) return 'duplicate';
  if (typeof sessionStorage === 'undefined') {
    rememberOnlineAutoPrintClaim(tenantId, orderId);
    return 'unprotected';
  }
  try {
    const prev = readOnlineAutoPrintedIds(tenantId);
    if (prev.includes(orderId)) return 'duplicate';
    const orderIds = [...prev, orderId].slice(-MAX_ONLINE_AUTO_PRINTED);
    sessionStorage.setItem(onlineAutoPrintedStorageKey(tenantId), JSON.stringify({ orderIds }));
    return 'claimed';
  } catch {
    rememberOnlineAutoPrintClaim(tenantId, orderId);
    return 'unprotected';
  }
}

/** Drops a soft-failed auto-print claim so the order can be claimed again when the sale becomes issued. */
export function releaseOnlineAutoPrintClaim(tenantId: string, orderId: string): void {
  if (!TENANT_ID_RE.test(tenantId) || !ORDER_ID_RE.test(orderId)) return;
  const mem = readMemoryOnlineAutoPrintedIds(tenantId).filter((id) => id !== orderId);
  if (mem.length) memoryOnlineAutoPrinted.set(tenantId, mem);
  else memoryOnlineAutoPrinted.delete(tenantId);
  if (typeof sessionStorage === 'undefined') return;
  try {
    const prev = readOnlineAutoPrintedIds(tenantId).filter((id) => id !== orderId);
    const key = onlineAutoPrintedStorageKey(tenantId);
    if (!prev.length) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify({ orderIds: prev }));
  } catch { /* ignore quota / private mode */ }
}

/** Reads last print context for the current tenant only (other tenants' entries are ignored). */
export function readThekeLastPrint(tenantId: string): ThekeLastPrintContext | null {
  if (typeof sessionStorage === 'undefined' || !TENANT_ID_RE.test(tenantId)) return null;
  try {
    const raw = sessionStorage.getItem(THEKE_LAST_PRINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed.tenantId !== 'string' || !TENANT_ID_RE.test(parsed.tenantId)) return null;
    if (parsed.tenantId !== tenantId) return null;
    if (typeof parsed.orderId !== 'string' || !ORDER_ID_RE.test(parsed.orderId)) return null;
    const status = isStoredPrintStatus(parsed.status) ? parsed.status : undefined;
    const message = typeof parsed.message === 'string' || parsed.message === null ? parsed.message : undefined;
    const kind = parsed.kind === 'kitchen' || parsed.kind === 'fiscal' ? parsed.kind : undefined;
    return {
      tenantId: parsed.tenantId,
      orderId: parsed.orderId,
      orderNumber: typeof parsed.orderNumber === 'number' ? parsed.orderNumber : undefined,
      totalCents: typeof parsed.totalCents === 'number' ? parsed.totalCents : undefined,
      pay: parsed.pay === 'cash' || parsed.pay === 'card' ? parsed.pay : undefined,
      kind,
      status,
      message,
    };
  } catch {
    return null;
  }
}

export type ThekeLastPrintWriteResult = 'applied' | 'superseded' | 'unavailable';

/**
 * Persists last print context. A different orderId may replace the current entry only when claiming
 * status `waiting` (a new print run). Terminal updates for a stale/superseded orderId are ignored.
 * Returns `applied`, `superseded`, or `unavailable` (missing storage / quota / private mode).
 */
export function writeThekeLastPrint(ctx: ThekeLastPrintContext): ThekeLastPrintWriteResult {
  if (typeof sessionStorage === 'undefined') return 'unavailable';
  if (!TENANT_ID_RE.test(ctx.tenantId) || !ORDER_ID_RE.test(ctx.orderId)) return 'unavailable';
  try {
    const prev = readThekeLastPrint(ctx.tenantId);
    if (prev && prev.orderId !== ctx.orderId && ctx.status !== 'waiting') return 'superseded';
    const merged = prev && prev.orderId === ctx.orderId
      ? {
        tenantId: ctx.tenantId,
        orderId: ctx.orderId,
        orderNumber: ctx.orderNumber ?? prev.orderNumber,
        totalCents: ctx.totalCents ?? prev.totalCents,
        pay: ctx.pay ?? prev.pay,
        kind: ctx.kind ?? prev.kind,
        status: ctx.status ?? prev.status,
        message: ctx.message !== undefined ? ctx.message : prev.message,
      }
      : {
        tenantId: ctx.tenantId,
        orderId: ctx.orderId,
        orderNumber: ctx.orderNumber,
        totalCents: ctx.totalCents,
        pay: ctx.pay,
        kind: ctx.kind,
        status: ctx.status,
        message: ctx.message,
      };
    sessionStorage.setItem(THEKE_LAST_PRINT_KEY, JSON.stringify(merged));
    return 'applied';
  } catch { /* ignore quota / private mode */ return 'unavailable'; }
}

export type WaitForIssuedSaleResult = {
  externalId: string | null;
  receipt: OrderReceipt | null;
  reason: string | null;
  /** True when a later poll may still see an issued sale (pending timeout / reissuable failure). */
  retryable: boolean;
};

/** Polls order_receipt_v1 until the sale is issued with a HelloCash invoice id, or gives up. */
export async function waitForIssuedSale(
  db: RpcClient,
  tenantId: string,
  orderId: string,
  opts: { kick?: boolean; rounds?: number; intervalMs?: number } = {},
): Promise<WaitForIssuedSaleResult> {
  if (opts.kick !== false) kickReceipts(db, tenantId);
  const rounds = opts.rounds ?? POLL_ROUNDS;
  const intervalMs = opts.intervalMs ?? POLL_MS;
  let last: (OrderReceipt & { externalId?: string | null }) | null = null;
  for (let i = 0; i < rounds; i++) {
    const { data, error } = await db.rpc('order_receipt_v1', { p_tenant_id: tenantId, p_order_id: orderId });
    if (error) {
      return { externalId: null, receipt: last, reason: error.message || 'Belegstatus nicht lesbar.', retryable: true };
    }
    last = saleReceipt(data);
    if (!last) {
      if (data && typeof data === 'object' && (data as { enabled?: boolean }).enabled === false) {
        return { externalId: null, receipt: null, reason: 'Belege an HelloCash sind ausgeschaltet.', retryable: false };
      }
    } else if (last.status === 'issued' && typeof last.externalId === 'string' && /^[0-9]{1,20}$/.test(last.externalId)) {
      return { externalId: last.externalId, receipt: last, reason: null, retryable: false };
    } else if (last.status === 'issued' && !last.externalId) {
      return {
        externalId: null, receipt: last,
        reason: 'Beleg gebucht, aber ohne HelloCash-Rechnungs-ID zum Drucken.',
        retryable: false,
      };
    } else if (last.status === 'failed' || last.status === 'skipped' || last.status === 'discarded') {
      return {
        externalId: null,
        receipt: last,
        reason: last.errorMessage || `Beleg-Status: ${last.status}`,
        // failed/discarded jobs may reissue after a fix (e.g. HelloCash payment type); skipped will not.
        retryable: last.status !== 'skipped',
      };
    }
    if (i < rounds - 1) await new Promise(r => setTimeout(r, intervalMs));
  }
  return {
    externalId: null,
    receipt: last,
    reason: 'Beleg noch nicht bereit — später „Erneut drucken“.',
    retryable: true,
  };
}

/** Asks the admin Worker for a short-lived https URL of the fiscal HTML receipt (HelloCash token stays server-side). */
export async function requestThekePrintUrl(db: RpcClient, tenantId: string, orderId: string): Promise<string> {
  const { data } = await db.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) throw new Error('passprnt_not_authenticated');
  const res = await fetch('/api/hellocash/receipts/print', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ tenantId, orderId, source: 'admin_ui' }),
  });
  const body = await res.json().catch(() => ({})) as { url?: string; error?: string };
  if (!res.ok || typeof body.url !== 'string' || !/^https:\/\//.test(body.url)) {
    throw new Error(typeof body.error === 'string' && body.error ? body.error : 'passprnt_print_url_failed');
  }
  return body.url;
}

/** Cash drawer for a till receipt: opens only on the first print of a sale paid in cash (card, online and "Erneut drucken" stay shut). */
export function receiptDrawer(paymentMethod: string | null | undefined, reprint = false): PassPrntDrawer {
  return paymentMethod === 'cash' && !reprint ? 'after' : 'off';
}

/** Opens PassPRNT with our short-lived print-file URL (narrow HTML receipt, size=2); the drawer stays shut unless `after`. */
export function openPassPrntReceipt(printUrl: string, drawer: PassPrntDrawer = 'off', backUrl = currentAdminPassPrntBackUrl()): void {
  openStarPassPrnt(buildStarPassPrntUri({ kind: 'url', url: printUrl }, backUrl, undefined, drawer));
}

/** Opens PassPRNT with kitchen-ticket HTML (non-fiscal, size=2, drawer shut). */
export function openPassPrntKitchenHtml(html: string, backUrl = currentAdminPassPrntBackUrl()): void {
  openStarPassPrnt(buildStarPassPrntUri({ kind: 'html', html }, backUrl));
}

/** In-flight print runs keyed by tenantId+orderId so remount/resume/reprint join instead of double-opening PassPRNT. */
const inFlightThekePrints = new Map<string, Promise<ThekePrintResult>>();

function thekePrintInFlightKey(tenantId: string, orderId: string, kind: ThekePrintKind = 'fiscal'): string {
  return kind === 'fiscal' ? `${tenantId}:${orderId}` : `${tenantId}:${orderId}:${kind}`;
}

/**
 * Waits for the issued sale, then prints it: queued on the network printer assigned to the receipt type (queued
 * at once, so the printer takes it as soon as the sale is booked), or with PassPRNT and a short-lived print URL when
 * none is assigned or the printer has not printed within the fallback window. Never throws for print problems —
 * returns status for the UI. Call after the order is already paid/created; do not gate the order on this result.
 * Concurrent callers for the same tenantId+orderId share one run (no duplicate paper receipt).
 */
export function printThekeReceipt(
  db: RpcClient,
  tenantId: string,
  orderId: string,
  ctx?: Pick<ThekeLastPrintContext, 'orderNumber' | 'totalCents' | 'pay'>,
  opts: ThekePrintOptions = {},
): Promise<ThekePrintResult> {
  const key = thekePrintInFlightKey(tenantId, orderId);
  const existing = inFlightThekePrints.get(key);
  if (existing) return existing;

  const run = (async (): Promise<ThekePrintResult> => {
    const persist = (
      status: ThekeLastPrintStoredStatus,
      message: string | null,
      retryable = false,
    ): { result: ThekePrintResult; write: ThekeLastPrintWriteResult } => {
      const write = writeThekeLastPrint({
        tenantId,
        orderId,
        orderNumber: ctx?.orderNumber,
        totalCents: ctx?.totalCents,
        pay: ctx?.pay,
        kind: 'fiscal',
        status,
        message,
      });
      return { result: { orderId, status, message, retryable: retryable || undefined }, write };
    };
    persist('waiting', null);
    try {
      const network = await requestNetworkPrint(db, tenantId, orderId, 'fiscal', opts.reprint === true);
      if (network.kind === 'printed') return persist('printed', null).result;
      if (network.kind === 'elsewhere') return persist('sent', null).result;
      if (network.kind === 'failed') return persist('failed', network.message).result;
      const waited = await waitForIssuedSale(db, tenantId, orderId);
      if (!waited.externalId) {
        const status = waited.receipt?.status === 'skipped' ? 'skipped' : 'failed';
        // Retryable: leave the queued job — the printer prints once the sale is booked. Terminal: release it so Erneut can enqueue fresh.
        if (!waited.retryable && (network.kind === 'queued' || network.kind === 'handover')) {
          await claimNetworkPrintFallback(db, tenantId, network.job.id);
        }
        const reason = network.kind === 'queued' && waited.retryable
          ? `${waited.reason ?? ''} Der Netzwerkdrucker druckt ihn, sobald er gebucht ist.`.trim()
          : waited.reason;
        return persist(status, reason, waited.retryable).result;
      }
      if (network.kind !== 'passprnt') {
        const outcome = await awaitNetworkPrint(db, tenantId, network.job, opts.timing);
        if (outcome.kind === 'printed') return persist('printed', null).result;
        if (outcome.kind === 'elsewhere') return persist('sent', null).result;
        if (outcome.kind === 'failed') return persist('failed', outcome.message).result;
      }
      const printUrl = await requestThekePrintUrl(db, tenantId, orderId);
      const { write } = persist('sent', null);
      if (write === 'superseded') {
        return { orderId, status: 'failed', message: 'Druck durch neueren Auftrag ersetzt.', retryable: true };
      }
      // Still open PassPRNT when storage is unavailable (private mode / quota) so the bon prints once.
      openPassPrntReceipt(printUrl, receiptDrawer(waited.receipt?.paymentMethod, opts.reprint === true));
      return { orderId, status: 'sent', message: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Druck fehlgeschlagen.';
      if (message === 'passprnt_url_invalid') return persist('failed', 'Druck-URL ungültig für PassPRNT.').result;
      if (message === 'passprnt_not_authenticated') return persist('failed', 'Sitzung abgelaufen — bitte erneut anmelden.').result;
      if (message === 'passprnt_print_url_failed') return persist('failed', 'Beleg konnte nicht für den Druck geholt werden.', true).result;
      return persist('failed', message).result;
    }
  })();

  inFlightThekePrints.set(key, run);
  void run.finally(() => {
    if (inFlightThekePrints.get(key) === run) inFlightThekePrints.delete(key);
  });
  return run;
}

/**
 * Non-fiscal kitchen ticket: on the network printer assigned to kitchen tickets, otherwise (or after the fallback
 * window) via PassPRNT html=. Never creates a HelloCash invoice. Print failure must not undo the order. Concurrent
 * callers for the same order share one run.
 */
export function printKitchenTicket(
  db: RpcClient,
  tenantId: string,
  order: KitchenTicketOrder & Pick<Order, 'id' | 'total_cents'>,
  opts: ThekePrintOptions = {},
): Promise<ThekePrintResult> {
  const key = thekePrintInFlightKey(tenantId, order.id, 'kitchen');
  const existing = inFlightThekePrints.get(key);
  if (existing) return existing;
  const run = printKitchenTicketRun(db, tenantId, order, opts);
  inFlightThekePrints.set(key, run);
  void run.finally(() => {
    if (inFlightThekePrints.get(key) === run) inFlightThekePrints.delete(key);
  });
  return run;
}

async function printKitchenTicketRun(
  db: RpcClient,
  tenantId: string,
  order: KitchenTicketOrder & Pick<Order, 'id' | 'total_cents'>,
  opts: ThekePrintOptions,
): Promise<ThekePrintResult> {
  const orderId = order.id;
  const pay = order.payment_method === 'cash' || order.payment_method === 'card' ? order.payment_method : undefined;
  const persist = (status: ThekeLastPrintStoredStatus, message: string | null): { result: ThekePrintResult; write: ThekeLastPrintWriteResult } => {
    const write = writeThekeLastPrint({
      tenantId,
      orderId,
      orderNumber: order.order_number,
      totalCents: order.total_cents,
      pay,
      kind: 'kitchen',
      status,
      message,
    });
    return { result: { orderId, status, message }, write };
  };
  persist('waiting', null);
  try {
    if (!Array.isArray(order.order_items) || order.order_items.length === 0) {
      return persist('failed', 'Küchenbon ohne Positionen — später „Erneut drucken“.').result;
    }
    const network = await requestNetworkPrint(db, tenantId, orderId, 'kitchen', opts.reprint === true);
    const outcome = network.kind === 'queued' || network.kind === 'handover'
      ? await awaitNetworkPrint(db, tenantId, network.job, opts.timing)
      : network;
    if (outcome.kind === 'printed') return persist('printed', null).result;
    if (outcome.kind === 'elsewhere') return persist('sent', null).result;
    if (outcome.kind === 'failed') return persist('failed', outcome.message).result;
    // The boards' order is masked in the Vorführ-Modus; the paper carries the stored name, address and note.
    const html = buildKitchenTicketHtml(await withStoredCustomerFields(db, tenantId, order));
    const { result, write } = persist('sent', null);
    if (write === 'superseded') {
      return { orderId, status: 'failed', message: 'Druck durch neueren Auftrag ersetzt.' };
    }
    openPassPrntKitchenHtml(html);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Küchenbon-Druck fehlgeschlagen.';
    if (message === 'passprnt_html_invalid') return persist('failed', 'Küchenbon-HTML ungültig für PassPRNT.').result;
    return persist('failed', message).result;
  }
}
