// What the order boards show for an order: German payment labels, whether prices are shown, and the cash a
// driver still has to collect. Pure functions only, so the rules are unit-testable without a browser.
import { isActionableNewOrder } from './newOrderAlerts';
import { clock, isThekeOrder, isDrinksOnly, typeLabel, type OrderItem } from './orderModel';
import type { Role } from './roleModel';
import { CUSTOMER_ORDER_FIELDS } from './orderReads';

export type DisplayMode = 'orders' | 'kitchen' | 'delivery';
type PaymentOrder = { status: string; payment_method: string; payment_status: string; total_cents: number };

const PAYMENT_METHOD_LABELS: Record<string, string> = { cash: 'Barzahlung', card: 'Kartenzahlung (Theke)', stripe: 'Karte / Online', paypal: 'PayPal' };
// Short form for the compact rows of the orders list.
const PAYMENT_METHOD_SHORT_LABELS: Record<string, string> = { cash: 'Bar', card: 'Karte', stripe: 'Online', paypal: 'PayPal' };
const PAYMENT_STATUS_LABELS: Record<string, string> = {
  pending: 'Offen', authorized: 'Autorisiert', paid: 'Bezahlt', failed: 'Fehlgeschlagen', refunded: 'Erstattet',
};

// Unknown values (a payment method added later) stay readable instead of disappearing.
export function paymentMethodLabel(method: string | null | undefined) {
  return (method && PAYMENT_METHOD_LABELS[method]) || method || '—';
}

export function paymentMethodShortLabel(method: string | null | undefined) {
  return (method && PAYMENT_METHOD_SHORT_LABELS[method]) || paymentMethodLabel(method);
}

export function paymentStatusLabel(status: string | null | undefined) {
  return (status && PAYMENT_STATUS_LABELS[status]) || status || '—';
}

// The payment badge on every kitchen ticket (owner's word 28.11.2026: "im küchendashboard muss auch stehen bezahlt und wie
// es bezahlt wurde"): green "Bezahlt · Karte (SumUp)" / "Stripe" / "PayPal" / "Bar" once paid, amber "Offen · Bar bei
// Abholung" (or "bei Lieferung", "Karte bei …") while the money is still collected at the handover. Only the method and
// the status, never an amount or a provider id. A refunded or failed payment is red.
const KITCHEN_PAID_LABELS: Record<string, string> = { cash: 'Bar', card: 'Karte (SumUp)', stripe: 'Stripe', paypal: 'PayPal' };
export type KitchenPaymentBadge = { tone: 'ok' | 'warn' | 'danger'; label: string };
export function kitchenPaymentBadge(order: { order_type: string; payment_method: string; payment_status: string }): KitchenPaymentBadge {
  const method = KITCHEN_PAID_LABELS[order.payment_method] ?? paymentMethodShortLabel(order.payment_method);
  if (order.payment_status === 'paid') return { tone: 'ok', label: `Bezahlt · ${method}` };
  if (order.payment_status === 'pending' || order.payment_status === 'authorized') {
    const atHandover = order.payment_method === 'cash' ? 'Bar' : order.payment_method === 'card' ? 'Karte' : null;
    const handover = order.order_type === 'delivery' ? 'bei Lieferung' : 'bei Abholung';
    return { tone: 'warn', label: atHandover ? `Offen · ${atHandover} ${handover}` : `Offen · ${method}` };
  }
  return { tone: 'danger', label: `${paymentStatusLabel(order.payment_status)} · ${method}` };
}

// The kitchen cooks, it does not handle money: the kitchen role never sees prices, and nobody sees them on the
// kitchen board (it often runs on a shared device in the kitchen).
export function showsPrices(role: Role | null | undefined, mode?: DisplayMode) {
  return role !== 'kitchen' && mode !== 'kitchen';
}

// Finishing an order (a pickup handed over, a delivery delivered) while its cash payment is still open: the boards
// ask "Bar kassiert?" first, so the payment (and with it the receipt) is not forgotten. Card and online payments and
// paid orders finish without the question.
export function asksCashOnComplete(order: PaymentOrder & { order_type: string }, next: string) {
  const completes = (order.order_type === 'pickup' && next === 'picked_up') || next === 'delivered';
  return completes && order.payment_method === 'cash' && order.payment_status === 'pending';
}

// A Stripe or PayPal order whose payment is not paid (the customer aborted the checkout, it failed or is still open) is not
// for the kitchen: it cannot be accepted (the database refuses it, migration 202611111001) and the kitchen board never
// shows it. Cash and card orders are paid at pickup or at the Theke and are not affected.
export function awaitsOnlinePayment(order: Pick<PaymentOrder, 'payment_method' | 'payment_status'>) {
  return (order.payment_method === 'stripe' || order.payment_method === 'paypal') && order.payment_status !== 'paid';
}

// Cash the driver collects at the door: an open cash payment on a delivery that is ready or on its way.
export function cashToCollect(order: PaymentOrder) {
  if (order.payment_method !== 'cash') return null;
  if (order.payment_status !== 'pending' && order.payment_status !== 'authorized') return null;
  if (order.status !== 'ready' && order.status !== 'picked_up') return null;
  return order.total_cents;
}

// Age of an order on the boards, in minutes since it came in; an open order is shown as late (red) from 20 minutes on.
export const LATE_ORDER_MINUTES = 20;
export function orderAge(createdAt: string, now: number, open: boolean) {
  const minutes = Math.max(0, Math.floor((now - new Date(createdAt).getTime()) / 60000));
  const label = minutes < 60 ? `${minutes} Min.` : `${Math.floor(minutes / 60)} Std. ${minutes % 60} Min.`;
  return { minutes, label, late: open && minutes >= LATE_ORDER_MINUTES };
}

// The driver sees one list at a time: ready for pickup, on the way, or delivered. Each lane is the order status it shows.
export type DeliveryLane = 'ready' | 'picked_up' | 'delivered';
export const DELIVERY_LANES: readonly { value: DeliveryLane; label: string }[] = [
  { value: 'ready', label: 'Abholbereit' }, { value: 'picked_up', label: 'Unterwegs' }, { value: 'delivered', label: 'Geliefert' },
];

// Kitchen and delivery boards (Operations.tsx): which loaded orders appear. An unpaid online order is never on the kitchen
// board (awaitsOnlinePayment), also one accepted before that was refused. Cancelled never does — Storno sets
// status to `cancelled` (online UPDATE or cancel_counter_order_v1 for Theke/Telefon). Live removal: useLiveOrders
// merges the realtime row first, then this filter drops it without a full page reload.
export type OpsBoardMode = 'kitchen' | 'delivery';
// "Neu" holds accepted orders and the new ones the alarm rings for (isActionableNewOrder: cash right away, online once paid).
export const KITCHEN_LANES: readonly { title: string; statuses: readonly string[] }[] = [
  { title: 'Neu', statuses: ['confirmed', 'new'] }, { title: 'In Zubereitung', statuses: ['in_preparation'] }, { title: 'Fertig', statuses: ['ready'] },
];
const KITCHEN_BOARD_STATUSES = new Set(KITCHEN_LANES.flatMap(lane => lane.statuses));
const DELIVERY_BOARD_STATUSES = new Set(['ready', 'picked_up', 'delivered']);

type BoardRow = { status: string; order_type: string; channel?: string | null; payment_method: string; payment_status: string; order_items?: readonly Pick<OrderItem, 'is_drink'>[] };

// A drinks-only order (isDrinksOnly) is on the kitchen board only while it is new, so it can be accepted there (it then
// goes straight to ready); it is never shown as something to cook, so no ETA either. Mixed orders show as before.
// A Theke order (isThekeOrder, channel counter) is never on the kitchen board. A phone order is, like an online cash/card
// order, also while its payment is open (it is paid at pickup); only an unpaid Stripe/PayPal order stays off.
export function showsOnOpsBoard(mode: OpsBoardMode, order: BoardRow) {
  if (order.status === 'cancelled') return false;
  if (mode === 'kitchen' && isThekeOrder(order)) return false;
  if (mode === 'kitchen') {
    if (awaitsOnlinePayment(order) || awaitsKioskPayment(order)) return false;
    if (order.status === 'new') return isActionableNewOrder(order);
    return !isDrinksOnly(order) && KITCHEN_BOARD_STATUSES.has(order.status);
  }
  return order.order_type === 'delivery' && DELIVERY_BOARD_STATUSES.has(order.status);
}

// The channel badge of a kitchen ticket: a phone order reads "Telefon · unbezahlt" until it is paid (at pickup), then
// "Telefon"; a phone delivery (migration 202611281601) "Telefon · Lieferung"; every other order shows its type as before
// (typeLabel).
export function kitchenChannelLabel(order: { order_type: 'pickup' | 'delivery'; channel?: 'online' | 'counter' | 'phone' | 'kiosk' | null; payment_status: string }) {
  const label = order.channel === 'phone' && order.order_type === 'delivery' ? `${typeLabel(order)} · Lieferung` : typeLabel(order);
  return isUnpaidPhoneOrder(order) ? `${label} · unbezahlt` : label;
}

// A kiosk order to be paid at the counter ("An der Kasse bezahlen", docs/KIOSK.md): open until the counter takes the
// payment ("Bar kassiert" / "Karte kassiert", settle_kiosk_order_v1); only then is it confirmed and goes to the kitchen
// and HelloCash. It cannot be accepted before (the database refuses it, hint kiosk_payment_open).
export function awaitsKioskPayment(order: { channel?: string | null; status: string; payment_status: string }) {
  return order.channel === 'kiosk' && order.status === 'new' && order.payment_status !== 'paid';
}

// An online (shop) order paid by card at the counter: "Karte kassiert" goes through the Theke's Solo like a kiosk order
// (KioskCardSheet.tsx, migration 202612010901_kiosk_counter_card_solo.sql). Phone orders stay manual.
export function paysCardOnSolo(order: { channel?: string | null; payment_method: string; payment_status: string }) {
  return order.channel === 'online' && order.payment_method === 'card' && order.payment_status === 'pending';
}

// A phone order whose payment is still open is paid and handed over at the Theke / Bestellungen (with its receipt), never
// on the kitchen board: there it gets no "Abgeholt" and no "Bar kassiert?", only the hint "An der Theke kassieren".
export function isUnpaidPhoneOrder(order: { channel?: string | null; payment_status: string }) {
  return order.channel === 'phone' && order.payment_status !== 'paid';
}

// The pickup time a phone order asks for, read from its note (the Theke's "Hinweis", e.g. "18:30", "18 Uhr" or
// "in 20 Min."): the clock time, or null when the note names none. A relative time counts from when the order came in.
export function requestedPickupTime(order: { channel?: string | null; notes?: string | null; created_at: string }) {
  if (order.channel !== 'phone' || !order.notes) return null;
  const note = order.notes.toLowerCase();
  const at = /(?:^|[^\d])([01]?\d|2[0-3])[:.]([0-5]\d)(?!\d)/.exec(note);
  if (at) return `${at[1].padStart(2, '0')}:${at[2]}`;
  const hour = /(?:^|[^\d])([01]?\d|2[0-3])\s*uhr\b/.exec(note);
  if (hour) return `${hour[1].padStart(2, '0')}:00`;
  const rel = /(?:^|[^\d])(\d{1,3})\s*(?:min|minuten)\b/.exec(note);
  const came = new Date(order.created_at).getTime();
  if (rel && Number.isFinite(came)) return clock(new Date(came + Number(rel[1]) * 60000).toISOString());
  return null;
}

// Patch the local orders list from a Supabase postgres_changes payload so a status change (e.g. cancel) is
// visible before the full reload finishes. Unknown ids wait for reload (realtime rows lack items/discounts);
// known rows keep existing items/discounts when the patch omits them. The payload is the stored row, unmasked: its
// customer values (CUSTOMER_ORDER_FIELDS) are never taken, they stay as list_orders_v1 last returned them (masked in
// the Vorführ-Modus, docs/VORFUEHRMODUS.md).
export function mergeLiveOrderRow<T extends { id: string }>(
  orders: T[],
  change: { eventType?: string; new?: (Partial<T> & { id?: string }) | null; old?: { id?: string } | null },
): T[] {
  if (change.eventType === 'DELETE') {
    const id = change.old?.id;
    return id ? orders.filter(o => o.id !== id) : orders;
  }
  const row = change.new;
  if (!row?.id) return orders;
  const idx = orders.findIndex(o => o.id === row.id);
  if (idx < 0) return orders;
  const prev = orders[idx] as T & { order_items?: unknown; discounts?: unknown };
  const patch = { ...row } as Partial<T> & { order_items?: unknown; discounts?: unknown };
  for (const field of CUSTOMER_ORDER_FIELDS) delete (patch as Record<string, unknown>)[field];
  const next = { ...prev, ...patch };
  if (!('order_items' in patch)) next.order_items = prev.order_items;
  if (!('discounts' in patch)) next.discounts = prev.discounts;
  const copy = orders.slice();
  copy[idx] = next as T;
  return copy;
}
