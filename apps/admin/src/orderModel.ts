// The order as the admin reads it (orders plus order_items) and the labels and states every board and the overview
// share. Pure functions only, so the rules are unit-testable without a browser.
import { menuComponents, plainOptions } from '@koefteman/orders/menus';

export type OrderStatus = 'new' | 'confirmed' | 'in_preparation' | 'ready' | 'picked_up' | 'delivered' | 'cancelled';
// A menu line (docs/MENUES.md) stores its components with included_cents; each component's options follow it with parent_id.
export type OrderOption = { id?: string; name?: string; price_delta_cents?: number; linked_product_id?: string | null; included_cents?: number; parent_id?: string; product_id?: string };
export type OrderItem = {
  id: string; order_id: string; product_name: string; quantity: number; options: OrderOption[]; line_total_cents: number; preparation_note: string | null;
  loyalty_reward?: { card_name: string } | { card_name: string }[] | null;
  // The line's product (null once the product is deleted) and whether it is a drink (isDrinkCategory), set by useLiveOrders.
  product_id?: string | null; is_drink?: boolean;
  // Preselected options the customer deselected (migration 202611092101): "ohne Tomate" in the kitchen. A menu's entries
  // name their component by position; null on lines without any and on lines from before the migration.
  removed_options?: RemovedOption[] | null;
};
export type RemovedOption = { name?: string; component?: number };
// An applied promotion or coupon as stored with the order (promotion_redemptions, docs/AKTIONEN_COUPONS.md), or the
// customer credit it used (customer_credit_entries, source credit, docs/GUTHABEN_PUNKTE.md).
export type OrderDiscount = { order_id: string; source: 'automatic' | 'coupon' | 'credit'; label: string; code: string | null; discount_cents: number; delivery_discount_cents: number };
export type DeliveryAddress = { address_line1?: string; postal_code?: string; city?: string } | null;
export type Order = {
  id: string; order_number: number; customer_name: string; customer_phone: string | null; customer_email: string | null; delivery_address: any;
  order_type: 'pickup' | 'delivery'; channel?: 'online' | 'counter' | 'phone' | 'kiosk' | null; pickup_number?: number | null;
  status: OrderStatus; payment_method: string; payment_status: string; total_cents: number; delivery_fee_cents?: number;
  // Pfand of the order (migration 202611032301, docs/PFAND.md), part of total_cents.
  deposit_cents?: number; notes: string | null;
  created_at: string; updated_at?: string | null; estimated_ready_at?: string | null;
  payment_late_confirmed_at?: string | null; payment_on_cancelled_at?: string | null; payment_alert_acknowledged_at?: string | null;
  payment_alert_decision?: 'prepare' | 'refund' | null; delivery_seen_at?: string | null; delivery_seen_by?: string | null; order_items: OrderItem[];
  discounts?: OrderDiscount[];
};

const BASE_STATUS_LABELS: Record<Exclude<OrderStatus, 'picked_up'>, string> = {
  new: 'Neu', confirmed: 'Bestätigt', in_preparation: 'In Zubereitung', ready: 'Fertig', delivered: 'Geliefert', cancelled: 'Storniert',
};

// One row per applied promotion or coupon above the total, as the checkout showed it: automatic promotions before the
// coupon, the credit last, the amount with the delivery discount.
const DISCOUNT_ORDER = { automatic: 0, coupon: 1, credit: 2 } as const;
export const discountRows = (o: Pick<Order, 'discounts'>) => [...(o.discounts ?? [])]
  .sort((a, b) => (DISCOUNT_ORDER[a.source] ?? 0) - (DISCOUNT_ORDER[b.source] ?? 0))
  .map(d => ({ label: `${d.code ? `Gutschein ${d.code} · ` : ''}${d.label}`, cents: d.discount_cents + d.delivery_discount_cents }));

// The credit an order used (customer_credit_entries, kind redemption: a negative amount) as its discount row.
export const creditDiscount = (row: { order_id: string; amount_cents: number }): OrderDiscount =>
  ({ order_id: row.order_id, source: 'credit', label: 'Guthaben', code: null, discount_cents: -row.amount_cents, delivery_discount_cents: 0 });

// How many of the tenant's latest orders the boards and the overview keep live (useLiveOrders).
export const LIVE_ORDER_LIMIT = 150;
export const money = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;
export const clock = (iso: string) => new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

type StatusOrder = Pick<Order, 'status' | 'order_type'>;
// "picked_up" means collected for a pickup and on its way for a delivery.
export const statusLabel = (o: StatusOrder) => o.status === 'picked_up' ? (o.order_type === 'pickup' ? 'Abgeholt' : 'Unterwegs') : BASE_STATUS_LABELS[o.status];
export const typeLabel = (o: Pick<Order, 'order_type' | 'channel'>) => {
  if (o.channel === 'counter') return 'Theke';
  if (o.channel === 'phone') return 'Telefon';
  if (o.channel === 'kiosk') return 'Kiosk';
  return o.order_type === 'delivery' ? 'Lieferung' : 'Abholung';
};
// One continuous per-tenant order number everywhere (Theke, kitchen, boards, receipts). The daily
// pickup_number column remains but is not shown (docs/ORDER_NUMBERS.md, docs/THEKE.md).
export const displayPickupNumber = (o: Pick<Order, 'order_number'>) => o.order_number;

// Nothing left to do with the order itself: cancelled, delivered, or a pickup that was collected.
export const isComplete = (o: StatusOrder) => o.status === 'cancelled' || o.status === 'delivered' || (o.order_type === 'pickup' && o.status === 'picked_up');

type AlertFields = Pick<Order, 'payment_alert_acknowledged_at' | 'payment_on_cancelled_at' | 'payment_late_confirmed_at'>;
// A payment the provider confirmed late or for a cancelled order, until someone decides what happens with it.
export const paymentAlert = (o: AlertFields): 'cancelled' | 'late' | null =>
  o.payment_alert_acknowledged_at ? null : o.payment_on_cancelled_at ? 'cancelled' : o.payment_late_confirmed_at ? 'late' : null;

// Values list_orders_v1 masked (Vorführ-Modus or a seller, docs/VORFUEHRMODUS.md): shown as they are, but no call or
// navigation link is built from them.
export const isMaskedAddress = (o: Pick<Order, 'delivery_address'>) => o.delivery_address?.masked === true;
export const isMaskedPhone = (phone: string | null | undefined) => typeof phone === 'string' && phone.includes('*');

export const addressText = (o: Pick<Order, 'delivery_address'>) => {
  const a = o.delivery_address;
  if (!a) return '';
  return [a.address_line1, [a.postal_code, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
};

// The Fahrer-Bon of a phone delivery (migration 202611281601, docs/THEKE.md "Lieferung am Telefon"): printed with the
// kitchen ticket, so the driver takes customer, phone, address and what to collect at the door with the bag. Only a phone
// order gets it; every other kitchen ticket (an online delivery's included) stays as it was. null: no Fahrer-Bon.
export type DriverTicket = { name: string; phone: string | null; address: string[]; payment: string };
type DriverTicketOrder = Pick<Order, 'order_type' | 'channel' | 'payment_method'> & {
  customer_name?: string | null; customer_phone?: string | null; delivery_address?: DeliveryAddress | Record<string, unknown> | null;
  total_cents?: number | null; payment_status?: string | null;
};
export function driverTicket(o: DriverTicketOrder): DriverTicket | null {
  if (o.order_type !== 'delivery' || o.channel !== 'phone') return null;
  const a = (o.delivery_address ?? {}) as { address_line1?: unknown; postal_code?: unknown; city?: unknown };
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const address = [text(a.address_line1), [text(a.postal_code), text(a.city)].filter(Boolean).join(' ')].filter(Boolean);
  const total = typeof o.total_cents === 'number' ? money(o.total_cents) : '';
  const payment = o.payment_status === 'paid' ? 'Bezahlt'
    : o.payment_method === 'cash' ? `Bar kassieren: ${total}`
      : o.payment_method === 'card' ? `Karte an der Tür: ${total}` : `Offen: ${total}`;
  return { name: text(o.customer_name), phone: text(o.customer_phone) || null, address, payment };
}

// The stamp card whose free reward this item is (the embed is an object, or a list in older PostgREST versions).
export const rewardCard = (i: OrderItem) => { const r = i.loyalty_reward; return (Array.isArray(r) ? r[0] : r)?.card_name ?? null; };
// Options with a name; an option chosen several times is one row ("2× Extra Fleisch") with the sum of its units'
// surcharges.
function named(options: readonly OrderOption[]): OrderOption[] {
  const rows: (OrderOption & { count: number })[] = [];
  for (const x of options.filter(x => x?.name)) {
    const row = x.id ? rows.find(r => r.id === x.id) : undefined;
    if (row) { row.count += 1; row.price_delta_cents = (row.price_delta_cents ?? 0) + Number(x.price_delta_cents ?? 0); }
    else rows.push({ ...x, count: 1, price_delta_cents: Number(x.price_delta_cents ?? 0) });
  }
  return rows.map(({ count, ...x }) => ({ ...x, name: count > 1 ? `${count}× ${x.name}` : x.name }));
}
// The options of an item that is not a menu (a menu's components and their options are in itemComponents).
export const namedOptions = (i: Pick<OrderItem, 'options'>): OrderOption[] => named(plainOptions<OrderOption>(i.options));
// "ohne X" for each preselected option that was deselected; component picks the entries of the menu component at that
// position (undefined: the line's own). Anything malformed is left out, so older and odd rows render as before.
export function removedOptionNames(i: Pick<OrderItem, 'removed_options'>, component?: number): string[] {
  const list = Array.isArray(i.removed_options) ? i.removed_options : [];
  return list.filter(r => r && typeof r.name === 'string' && r.name.trim() && (component === undefined ? typeof r.component !== 'number' : r.component === component))
    .map(r => `ohne ${r.name!.trim()}`);
}
// The "ohne X" rows of an item that is not a menu (a menu's are on its components, itemComponents).
export const removedOptions = (i: Pick<OrderItem, 'removed_options'>): string[] => removedOptionNames(i);
// A menu's components in slot order, each with its options ("Köfte Classic: Knoblauch, Käse") and its "ohne X" rows. The
// same component chosen several times without options or removals of its own is one row ("2× Extra Fleisch"); otherwise
// each unit stays its own row. Empty for an item that is not a menu.
export type ItemComponent = { component: OrderOption; options: OrderOption[]; removed: string[] };
export function itemComponents(i: Pick<OrderItem, 'options' | 'removed_options'>): ItemComponent[] {
  const rows: (ItemComponent & { count: number })[] = [];
  menuComponents<OrderOption>(i.options).forEach(({ component, options }, index) => {
    if (!component.name) return;
    const removed = removedOptionNames(i, index);
    const row = !options.length && !removed.length ? rows.find(r => r.component.id === component.id && !r.options.length && !r.removed.length) : undefined;
    if (row) { row.count += 1; row.component.price_delta_cents = (row.component.price_delta_cents ?? 0) + Number(component.price_delta_cents ?? 0); }
    else rows.push({ component: { ...component, price_delta_cents: Number(component.price_delta_cents ?? 0) }, options: named(options), removed, count: 1 });
  });
  return rows.map(({ count, component, options, removed }) => ({ component: { ...component, name: count > 1 ? `${count}× ${component.name}` : component.name }, options, removed }));
}
export const itemSummary = (o: Pick<Order, 'order_items'>) => o.order_items.map(i => `${i.quantity}× ${i.product_name}${rewardCard(i) ? ' (Treueprämie)' : ''}`).join(' · ') || 'Bestellung';

// The price of the product itself in a line: the line total without the option surcharges.
export function baseProductTotal(i: OrderItem) {
  const optionUnitTotal = (Array.isArray(i.options) ? i.options : []).reduce((sum, x) => sum + Math.max(0, Number(x?.price_delta_cents ?? 0)), 0);
  return Math.max(0, Number(i.line_total_cents ?? 0) - optionUnitTotal * Math.max(1, Number(i.quantity) || 1));
}

// Payment state as a badge tone on the orders list: paid is fine, a failed or refunded payment stands out.
export function paymentTone(status: string): 'ok' | 'danger' | 'neutral' {
  if (status === 'paid') return 'ok';
  if (status === 'failed' || status === 'refunded') return 'danger';
  return 'neutral';
}

// Which order the detail pane of the orders list shows. With list and detail side by side the pane is never empty:
// the chosen order while it is in the list, otherwise the pinned one (the order the pane fell back to before, so a
// newer order arriving on top does not swap it), otherwise the first one. On a phone the detail is a sheet that only
// opens for an order someone picked, and it stays open (showing the new state) when an action moves the order out of
// the current filter.
export function selectedOrder<T extends { id: string }>(visible: readonly T[], all: readonly T[], selectedId: string | null, pinnedId: string | null, split: boolean): T | null {
  if (split) return visible.find(o => o.id === selectedId) ?? visible.find(o => o.id === pinnedId) ?? visible[0] ?? null;
  return selectedId ? all.find(o => o.id === selectedId) ?? null : null;
}

// The orders list (v2): a status filter with counts, a type filter and a search. "Offen" keeps everything not done
// yet plus payments someone still has to decide on; "In Arbeit" is accepted or in the kitchen.
export type OrderStatusFilter = 'open' | 'new' | 'work' | 'ready' | 'all';
export type OrderTypeFilter = 'all' | 'pickup' | 'delivery' | 'counter' | 'phone' | 'kiosk';
export const ORDER_STATUS_FILTERS: readonly { value: OrderStatusFilter; label: string }[] = [
  { value: 'open', label: 'Offen' }, { value: 'new', label: 'Neu' }, { value: 'work', label: 'In Arbeit' }, { value: 'ready', label: 'Fertig' }, { value: 'all', label: 'Alle' },
];
export const ORDER_TYPE_FILTERS: readonly { value: OrderTypeFilter; label: string }[] = [
  { value: 'all', label: 'Alle Arten' }, { value: 'pickup', label: 'Abholung' }, { value: 'delivery', label: 'Lieferung' }, { value: 'counter', label: 'Theke' }, { value: 'phone', label: 'Telefon' }, { value: 'kiosk', label: 'Kiosk' },
];
type ListOrder = StatusOrder & AlertFields & Pick<Order, 'channel' | 'order_number' | 'customer_name' | 'customer_phone'>;

export function matchesOrderStatus(o: ListOrder, filter: OrderStatusFilter) {
  if (filter === 'open') return !isComplete(o) || paymentAlert(o) !== null;
  if (filter === 'new') return o.status === 'new';
  if (filter === 'work') return o.status === 'confirmed' || o.status === 'in_preparation';
  if (filter === 'ready') return o.status === 'ready';
  return true;
}

// The type as the row names it (typeLabel): a counter or phone order is "Theke" or "Telefon" whatever its order type.
export function matchesOrderType(o: ListOrder, filter: OrderTypeFilter) {
  return filter === 'all' || typeLabel(o) === ORDER_TYPE_FILTERS.find(f => f.value === filter)?.label;
}

// Search by order number, customer name or phone (digits only, so "0171 234" finds "+49 171 234…" too).
export function matchesOrderSearch(o: ListOrder, search: string) {
  const query = search.trim().toLocaleLowerCase('de-DE');
  if (!query) return true;
  const digits = query.replace(/\D/g, '');
  if (String(o.order_number ?? '').includes(query) || (o.customer_name ?? '').toLocaleLowerCase('de-DE').includes(query)) return true;
  const phone = (o.customer_phone ?? '').replace(/\D/g, '');
  return digits.length >= 3 && (phone.includes(digits) || phone.includes(digits.replace(/^0/, '')));
}

// Drinks need no preparation (owner's word 08.11.2026: "wenn wir oder der kunde getränke einzeln bestellt, darf es nicht in
// den küchenmonitor da getränke keine zubereitungsdauer haben"). A drink is a product in a category whose slug is
// getraenke, heissgetraenke or kaltgetraenke (owner's decision; "Menüs inkl. Getränk" stays food). No product flag: the category decides.
// The umlaut may be spelled ae, a or ä (production's slug is "getranke"), ß as ss: both sides compare with them folded.
type DrinkCategory = { id?: string; slug?: string | null };
const foldUmlauts = (slug: string) => slug.replace(/ä|ae/g, 'a').replace(/ö|oe/g, 'o').replace(/ü|ue/g, 'u').replace(/ß/g, 'ss');
const DRINK_CATEGORY_SLUGS: ReadonlySet<string> = new Set(['getraenke', 'heissgetraenke', 'kaltgetraenke'].map(foldUmlauts));
export function isDrinkCategory(c: DrinkCategory | null | undefined) {
  return !!c?.slug && DRINK_CATEGORY_SLUGS.has(foldUmlauts(c.slug));
}
// The ids of the products whose category is a drink category.
export function drinkProductIds(products: readonly { id: string; category_id: string | null }[], categories: readonly DrinkCategory[]): Set<string> {
  const drinkCategories = new Set(categories.filter(isDrinkCategory).map(c => c.id));
  return new Set(products.filter(p => p.category_id && drinkCategories.has(p.category_id)).map(p => p.id));
}
// Only drinks: at least one line and every line a drink product. A line without a product (a free Theke line, a deleted
// product) is not a drink, so such an order stays a kitchen order like today; mixed orders are unchanged.
export const isDrinksOnlyLines = (productIds: readonly (string | null | undefined)[], drinkIds: ReadonlySet<string>) =>
  productIds.length > 0 && productIds.every(id => !!id && drinkIds.has(id));
// An order as the boards read it: drinks only when every item is marked as a drink (useLiveOrders).
export const isDrinksOnly = (o: { order_items?: readonly Pick<OrderItem, 'is_drink'>[] | null }) =>
  !!o.order_items?.length && o.order_items.every(i => i.is_drink === true);
// A Theke order (channel counter) never goes to the kitchen (owner's word 11.11.2026, docs/KITCHEN_DELIVERY_UX.md
// "Theke-Bestellungen"). A phone order ("Telefon · später", channel phone) does since 13.11.2026, unpaid until pickup
// ("Telefon-Bestellungen"); online orders always did.
export const isThekeOrder = (o: { channel?: string | null }) => o.channel === 'counter';
// An order placed at the Theke screen goes straight to ready (no kitchen) when it is a Theke order or drinks only
// (isDrinksOnlyLines); a phone order with food goes to the kitchen.
export const counterPlacementSkipsKitchen = (channel: string, drinksOnly = false) => isThekeOrder({ channel }) || drinksOnly;
