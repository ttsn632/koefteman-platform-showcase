// What the overview shows: the greeting, the key figures, the "Jetzt zu tun" list, the revenue by hour, the boards and
// the go-live checklist. Pure functions
// only, so the rules are unit-testable without a browser. The overview reads the same orders as the boards and
// only points to them; every action stays on its board.
import { isActionableNewOrder, isUnseenDelivery } from './newOrderAlerts';
import { LATE_ORDER_MINUTES, showsOnOpsBoard } from './orderDisplay';
import { displayPickupNumber, isComplete, LIVE_ORDER_LIMIT, paymentAlert, typeLabel, type Order } from './orderModel';
import { canAcceptOrders, canConfirmPayments, canMarkDeliverySeen, type Role, type View } from './roleModel';

type OverviewOrder = Omit<Order, 'order_items'>;
type RevenueOrder = Pick<Order, 'status' | 'payment_method' | 'payment_status' | 'total_cents'>;
// One order of today as the overview reads it for the day's figures (revenue, orders by type, revenue by hour).
export type DayOrder = RevenueOrder & Pick<Order, 'created_at' | 'order_type' | 'channel'>;

const minutesSince = (iso: string, now: number) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));

// An order someone still works on or a customer still waits for. A new online order whose payment has not come
// through is not an order yet (nobody can accept it), so it is left out like on the alarm.
export function isOpenOrder(o: OverviewOrder) {
  if (isComplete(o)) return false;
  return o.status !== 'new' || isActionableNewOrder(o);
}

// Money that came in or will come in at the counter or door: cash/card orders and online payments that are paid or
// authorised. Cancelled orders, failed or refunded payments and online payments still pending do not count.
export function countsAsRevenue(o: RevenueOrder) {
  if (o.status === 'cancelled') return false;
  if (o.payment_status === 'failed' || o.payment_status === 'refunded') return false;
  return o.payment_method === 'cash' || o.payment_method === 'card' || o.payment_status === 'paid' || o.payment_status === 'authorized';
}

export function revenue(orders: readonly RevenueOrder[]) {
  const counted = orders.filter(countsAsRevenue);
  return { cents: counted.reduce((sum, o) => sum + (Number(o.total_cents) || 0), 0), orders: counted.length };
}

// The day's figures from today's orders: revenue and counted orders (as revenue() counts them), those orders by type
// ("Abholung", "Lieferung", "Theke", "Telefon", most first) and the revenue of each hour of the day (24 values, cents).
export function dayStats(orders: readonly DayOrder[]) {
  const counted = orders.filter(countsAsRevenue);
  const byType = new Map<string, number>();
  const hourly: number[] = Array.from({ length: 24 }, () => 0);
  for (const o of counted) {
    const label = typeLabel(o);
    byType.set(label, (byType.get(label) ?? 0) + 1);
    hourly[new Date(o.created_at).getHours()] += Number(o.total_cents) || 0;
  }
  return {
    ...revenue(counted),
    byType: [...byType].sort((a, b) => b[1] - a[1]).map(([label, count]) => ({ label, count })),
    hourly,
  };
}

// The hours the revenue chart shows: twelve hours up to now (or the last hour with revenue, if later), reaching back to
// the first hour with revenue if that was earlier; always within the day.
export function chartHours(hourly: readonly number[], now: number) {
  const current = new Date(now).getHours();
  const withRevenue = hourly.map((cents, hour) => (cents > 0 ? hour : -1)).filter(hour => hour >= 0);
  const end = Math.max(current, withRevenue.at(-1) ?? 0);
  const start = Math.max(0, Math.min(withRevenue[0] ?? end, end - 11));
  return Array.from({ length: end - start + 1 }, (_, i) => ({ hour: start + i, cents: hourly[start + i] ?? 0 }));
}

// Today's orders in the live list, counted like dayStats (countsAsRevenue). `more` when the list is full and holds
// only today's orders, so earlier orders of today may be missing from it.
export function ordersToday(orders: readonly (RevenueOrder & Pick<Order, 'created_at'>)[], now: number, limit = LIVE_ORDER_LIMIT) {
  const since = startOfDay(now).getTime();
  const today = orders.filter(o => new Date(o.created_at).getTime() >= since);
  return { count: today.filter(countsAsRevenue).length, more: orders.length >= limit && today.length === orders.length };
}

// The comparison window a week ago: from midnight up to the same local wall-clock time on the same weekday, by
// calendar days so a change between summer and winter time does not shift it.
export function lastWeekWindow(now: number) {
  const until = new Date(now);
  until.setDate(until.getDate() - 7);
  const from = new Date(until);
  from.setHours(0, 0, 0, 0);
  return { from: from.getTime(), until: until.getTime() };
}

// Today's revenue against the same weekday a week ago, up to the same time, in whole percent; null without a
// comparison value.
export function revenueTrend(todayCents: number, lastWeekCents: number) {
  if (!(lastWeekCents > 0)) return null;
  return Math.round(((todayCents - lastWeekCents) / lastWeekCents) * 100);
}

// "Guten Tag, Deniz": the greeting of the hour and the first name when the sign-in e-mail plainly carries one
// ("deniz.kaya@…"); a shared mailbox ("info@…") gets the greeting alone.
export function greeting(email: string | null | undefined, now: number) {
  const hour = new Date(now).getHours();
  const hello = hour < 11 ? 'Guten Morgen' : hour < 18 ? 'Guten Tag' : 'Guten Abend';
  const parts = (email ?? '').split('@')[0].split(/[._-]+/);
  const first = parts.length >= 2 && parts.every(part => /^\p{L}{2,}$/u.test(part)) ? parts[0] : null;
  return first ? `${hello}, ${first[0].toLocaleUpperCase('de-DE')}${first.slice(1)}` : hello;
}

// Start of the calendar day of `now` in the device's time zone (the restaurant's tablet or the owner's laptop).
export function startOfDay(now: number) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

// Only managers and the service see the day's revenue. The cashier takes money too, but the counter tablet gets no
// figures (it has no overview); kitchen and drivers do not handle money.
// The seller (Verkäufer, docs/VORFUEHRMODUS.md) sees the day's figures too: revenue and workflows are what it shows.
export const seesRevenue = (role: Role | null | undefined) => (canConfirmPayments(role) && role !== 'cashier') || role === 'seller';

// Open orders and their average waiting time in minutes (from the order coming in until now). Drivers count the
// deliveries only.
export function keyFigures(orders: readonly OverviewOrder[], role: Role | null, now: number) {
  const open = orders.filter(o => isOpenOrder(o) && (role !== 'driver' || o.order_type === 'delivery'));
  const ages = open.map(o => minutesSince(o.created_at, now));
  const averageWait = ages.length ? Math.round(ages.reduce((a, b) => a + b, 0) / ages.length) : null;
  return {
    open: open.length,
    newCount: open.filter(o => o.status === 'new').length,
    preparingCount: open.filter(o => o.status === 'in_preparation').length,
    lateCount: ages.filter(m => m >= LATE_ORDER_MINUTES).length,
    averageWait,
    averageLate: averageWait !== null && averageWait >= LATE_ORDER_MINUTES,
  };
}

export type TodoKind = 'payment' | 'accept' | 'delivery' | 'prepare' | 'handover' | 'cash';
export type Todo = { kind: TodoKind; orderId: string; orderNumber: number; title: string; view: View; createdAt: string; open: boolean };

// Most urgent first: money in doubt, then orders nobody has accepted, then the next step of each board.
const TODO_ORDER: TodoKind[] = ['payment', 'accept', 'delivery', 'prepare', 'handover', 'cash'];
const TODO_TITLES: Record<TodoKind, string> = {
  payment: 'Zahlung prüfen', accept: 'Bestellung annehmen', delivery: 'Lieferung abholbereit', prepare: 'Zubereitung starten',
  handover: 'Abholung übergeben', cash: 'Zahlung bestätigen',
};

// How a to-do reads in the list and its one inline action (v2): the order number with the step as the title, a coloured
// edge for the kind, and the button that opens the order or board where the step is done (primary for accepting).
const TODO_STEPS: Record<TodoKind, { headline: (n: number) => string; action: string; tone: 'danger' | 'new' | 'ready' | 'warn' | 'neutral' }> = {
  payment: { headline: n => `Nr. ${n}: Zahlung prüfen`, action: 'Prüfen', tone: 'danger' },
  accept: { headline: n => `Nr. ${n} annehmen`, action: 'Annehmen', tone: 'new' },
  delivery: { headline: n => `Nr. ${n} an Fahrer`, action: 'Öffnen', tone: 'ready' },
  prepare: { headline: n => `Nr. ${n} zubereiten`, action: 'Öffnen', tone: 'neutral' },
  handover: { headline: n => `Nr. ${n} übergeben`, action: 'Übergeben', tone: 'ready' },
  cash: { headline: n => `Nr. ${n}: Zahlung bestätigen`, action: 'Öffnen', tone: 'warn' },
};
export function todoStep(todo: Pick<Todo, 'kind' | 'orderNumber'>) {
  const step = TODO_STEPS[todo.kind];
  return { headline: step.headline(todo.orderNumber), action: step.action, tone: step.tone, primary: todo.kind === 'accept' };
}

// The kitchen host (kueche.koefteman.example, KitchenApp.tsx) counts only what its Küche board shows (showsOnOpsBoard):
// Theke orders are no "zubereiten" step there and no part of the Küche tile; they stay in Bestellungen as information.
// Phone orders are on the board (docs/KITCHEN_DELIVERY_UX.md "Telefon-Bestellungen") and count. The admin (option unset) keeps counting them.
export type OverviewScope = { kitchenBoardOnly?: boolean };
const onKitchenBoard = (o: OverviewOrder, scope: OverviewScope) => !scope.kitchenBoardOnly || showsOnOpsBoard('kitchen', o);

// What someone with this role should do now, one entry per order (its most urgent step), oldest first within a
// kind. Each entry opens the board where the step is done; steps on boards the role cannot open are left out.
export function todoItems(orders: readonly OverviewOrder[], role: Role | null, allowed: readonly View[], scope: OverviewScope = {}): Todo[] {
  const can = (view: View) => allowed.includes(view);
  const kindOf = (o: OverviewOrder): [TodoKind, View] | null => {
    if (paymentAlert(o) && canConfirmPayments(role) && can('orders')) return ['payment', 'orders'];
    if (isActionableNewOrder(o) && canAcceptOrders(role) && can('orders')) return ['accept', 'orders'];
    if (isUnseenDelivery(o) && canMarkDeliverySeen(role) && can('delivery')) return ['delivery', 'delivery'];
    if (o.status === 'confirmed' && can('kitchen') && onKitchenBoard(o, scope)) return ['prepare', 'kitchen'];
    if (o.order_type === 'pickup' && o.status === 'ready' && can('orders')) return ['handover', 'orders'];
    // Cash or card still open on an order that is otherwise done (collected at the door or the counter).
    if ((o.payment_method === 'cash' || o.payment_method === 'card') && o.payment_status === 'pending' && isComplete(o) && o.status !== 'cancelled' && canConfirmPayments(role) && can('orders')) return ['cash', 'orders'];
    return null;
  };
  const todos: Todo[] = [];
  for (const o of orders) {
    const found = kindOf(o);
    if (!found) continue;
    const [kind, view] = found;
    todos.push({ kind, view, orderId: o.id, orderNumber: displayPickupNumber(o), title: TODO_TITLES[kind], createdAt: o.created_at, open: !isComplete(o) });
  }
  return todos.sort((a, b) => TODO_ORDER.indexOf(a.kind) - TODO_ORDER.indexOf(b.kind) || a.createdAt.localeCompare(b.createdAt));
}

// What each board has waiting, for the tiles under "Boards": the kitchen's new and running orders, the deliveries
// ready to go. On the kitchen host (kitchenBoardOnly) the Küche tile counts only orders its board shows.
export function boardCounts(orders: readonly OverviewOrder[], scope: OverviewScope = {}) {
  const open = orders.filter(isOpenOrder);
  const kitchen = open.filter(o => onKitchenBoard(o, scope));
  return {
    kitchenNew: kitchen.filter(o => o.status === 'new').length,
    kitchenWorking: kitchen.filter(o => o.status === 'confirmed' || o.status === 'in_preparation').length,
    deliveryReady: open.filter(o => o.order_type === 'delivery' && o.status === 'ready').length,
  };
}

export type ChecklistItem = { id: 'legal' | 'food'; label: string; done: boolean; detail: string; action: string; view: View };

// The go-live checklist: what a shop needs before it may take orders. Each check appears once it is known (and only
// for roles that can open the page to fix it); the list disappears when every known check is done.
export function goLiveChecklist({ legal, food, allowed }: {
  legal: { ready: boolean; missing: string[] } | null;
  food: { ready: boolean; summary: string } | { error: string } | null;
  allowed: readonly View[];
}) {
  const items: ChecklistItem[] = [];
  if (legal && allowed.includes('legal')) items.push({
    id: 'legal', label: 'Rechtstexte hinterlegen', done: legal.ready, view: 'legal', action: 'Rechtstexte einrichten',
    detail: legal.ready ? 'Impressum, Datenschutzerklärung, AGB und Widerrufsbelehrung sind hinterlegt.'
      : legal.missing.length ? `Es fehlen: ${legal.missing.join(', ')}.` : 'Die Quelle der Rechtstexte ist noch nicht vollständig eingerichtet.',
  });
  if (food && allowed.includes('products')) items.push('error' in food
    ? { id: 'food', label: 'Allergene & Zusatzstoffe angeben', done: false, view: 'products', action: 'Angaben prüfen', detail: `Konnte nicht geprüft werden: ${food.error}` }
    : {
      id: 'food', label: 'Allergene & Zusatzstoffe angeben', done: food.ready, view: 'products', action: 'Angaben ergänzen',
      detail: food.ready ? 'Alle verfügbaren Produkte und aktiven Optionen haben Angaben.' : `${food.summary}; diese Artikel sind im Shop nicht bestellbar.`,
    });
  const done = items.filter(i => i.done).length;
  return { items, done, total: items.length, complete: items.length > 0 && done === items.length, visible: items.some(i => !i.done) };
}
