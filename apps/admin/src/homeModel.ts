// The admin's start page "Übersicht" (admin redesign stage 1, Home.tsx): the greeting card with a one-line summary of
// the day, four key figures, the live orders and "Usta · braucht dich". Pure functions only, so the rules are
// unit-testable without a browser. Every number comes from what the page already reads (the live orders, the day's
// figures, the attention RPCs of HelloCash and Belege, the HACCP day, the go-live checks); nothing here is new data.
//
// Demo mode: nothing on this page shows a customer (no name, phone or address): the live orders show number, time,
// channel, amount and status, the events only order numbers. So the page needs no masking when the Vorführ-Modus is on.
import type { DueRound } from './haccpModel';
import { LATE_ORDER_MINUTES, paymentMethodShortLabel } from './orderDisplay';
import { clock, displayPickupNumber, money, statusLabel, typeLabel, type Order } from './orderModel';
import { isOpenOrder, startOfDay, todoStep, type ChecklistItem, type Todo } from './overviewModel';
import type { View } from './roleModel';

type HomeOrder = Omit<Order, 'order_items'>;
// The badge tone of an order status (as ui/StatusBadge.tsx orderStatusTone).
type OrderTone = 'new' | 'confirmed' | 'preparing' | 'ready' | 'done' | 'cancelled' | 'neutral';
const ORDER_TONES: Record<string, OrderTone> = { new: 'new', confirmed: 'confirmed', in_preparation: 'preparing', ready: 'ready', picked_up: 'done', delivered: 'done', cancelled: 'cancelled' };

// ----------------------------------------------------------------------------------------------------------------
// Live orders: the open ones first (oldest first, they wait longest), then today's latest finished ones, at most `limit`.
// ----------------------------------------------------------------------------------------------------------------
export type LiveOrderRow = {
  id: string; number: number; time: string; channel: string; amount: string | null; payment: string | null;
  status: string; tone: OrderTone; open: boolean; late: boolean;
};

export function liveOrderRows(orders: readonly HomeOrder[], now: number, { limit = 8, showPrices }: { limit?: number; showPrices: boolean }): LiveOrderRow[] {
  const open = orders.filter(isOpenOrder).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const since = startOfDay(now).getTime();
  const rest = orders.filter(o => !isOpenOrder(o) && new Date(o.created_at).getTime() >= since).sort((a, b) => b.created_at.localeCompare(a.created_at));
  return [...open, ...rest].slice(0, limit).map(o => {
    const openNow = isOpenOrder(o);
    const minutes = Math.floor((now - new Date(o.created_at).getTime()) / 60000);
    return {
      id: o.id, number: displayPickupNumber(o), time: clock(o.created_at), channel: typeLabel(o),
      amount: showPrices ? money(o.total_cents) : null, payment: showPrices ? paymentMethodShortLabel(o.payment_method) : null,
      status: statusLabel(o), tone: ORDER_TONES[o.status] ?? 'neutral', open: openNow, late: openNow && minutes >= LATE_ORDER_MINUTES,
    };
  });
}

// ----------------------------------------------------------------------------------------------------------------
// "Usta · braucht dich": what needs the person's decision or hand, most urgent first. This is the adapter over the
// data the admin already has; when Usta's own event feed (the owner app) is available, its events replace these
// sources here and the card stays as it is.
// ----------------------------------------------------------------------------------------------------------------
export type HomeEventTarget =
  | { kind: 'order'; orderId: string }
  | { kind: 'view'; view: View }
  | { kind: 'helloCash' }
  | { kind: 'documents' }
  | { kind: 'foodInfo' };
export type HomeEvent = {
  id: string; icon: 'orders' | 'card' | 'documents' | 'haccp' | 'warn' | 'store' | 'legal' | 'delivery' | 'kitchen';
  tone: 'danger' | 'warn' | 'new' | 'neutral';
  title: string; detail: string; action: string; target: HomeEventTarget;
};

export type HaccpAttention = { due: { round: DueRound } | null } | null;

const ROUND_LABELS: Record<DueRound, string> = { opening: 'Öffnung', closing: 'Schließung' };
const TODO_ICONS: Record<Todo['kind'], HomeEvent['icon']> = { payment: 'card', accept: 'orders', delivery: 'delivery', prepare: 'kitchen', handover: 'orders', cash: 'card' };
const TODO_TONES: Record<Todo['kind'], HomeEvent['tone']> = { payment: 'danger', accept: 'new', delivery: 'neutral', prepare: 'neutral', handover: 'neutral', cash: 'warn' };
const TODO_DETAILS: Record<Todo['kind'], string> = {
  payment: 'Bei der Zahlung stimmt etwas nicht.', accept: 'Wartet darauf, angenommen zu werden.', delivery: 'Liegt abholbereit für den Fahrer.',
  prepare: 'Angenommen, die Küche kann starten.', handover: 'Fertig, wartet auf die Abholung.', cash: 'Bar oder Karte noch nicht bestätigt.',
};

export function ustaEvents({ todos, helloCash, documents, haccp, checklist }: {
  todos: readonly Todo[];
  helloCash: { title: string; detail: string } | null;
  documents: { title: string; detail: string } | null;
  haccp: HaccpAttention;
  checklist: readonly ChecklistItem[];
}): HomeEvent[] {
  const events: HomeEvent[] = [];
  // Money in doubt and new orders nobody has accepted.
  for (const t of todos.filter(t => t.kind === 'payment' || t.kind === 'accept')) events.push(todoEvent(t));
  if (helloCash) events.push({ id: 'hellocash', icon: 'warn', tone: 'danger', title: helloCash.title, detail: helloCash.detail, action: 'Öffnen', target: { kind: 'helloCash' } });
  if (haccp?.due) events.push({ id: `haccp-due-${haccp.due.round}`, icon: 'haccp', tone: 'warn', title: `Temperaturen zur ${ROUND_LABELS[haccp.due.round]} messen`,
    detail: 'Die Runde ist fällig und noch nicht vollständig erfasst.', action: 'Eintragen', target: { kind: 'view', view: 'haccp' } });
  if (documents) events.push({ id: 'documents', icon: 'documents', tone: 'warn', title: documents.title, detail: documents.detail, action: 'Prüfen', target: { kind: 'documents' } });
  for (const t of todos.filter(t => t.kind !== 'payment' && t.kind !== 'accept')) events.push(todoEvent(t));
  for (const item of checklist.filter(i => !i.done)) events.push({
    id: `golive-${item.id}`, icon: item.id === 'legal' ? 'legal' : 'store', tone: 'neutral', title: item.label, detail: item.detail, action: item.action,
    target: item.view === 'products' ? { kind: 'foodInfo' } : { kind: 'view', view: item.view },
  });
  return events;
}

function todoEvent(t: Todo): HomeEvent {
  const step = todoStep(t);
  return { id: `order-${t.orderId}`, icon: TODO_ICONS[t.kind], tone: TODO_TONES[t.kind], title: step.headline, detail: TODO_DETAILS[t.kind], action: step.action,
    target: t.view === 'orders' ? { kind: 'order', orderId: t.orderId } : { kind: 'view', view: t.view } };
}

// ----------------------------------------------------------------------------------------------------------------
// The greeting card's line: how the day goes and what Usta has for the person.
// ----------------------------------------------------------------------------------------------------------------
export function daySummary({ ordersToday, open, events, peakHour }: { ordersToday: number | null; open: number; events: number; peakHour: number | null }) {
  const day = ordersToday === null
    ? (open ? `${open} ${open === 1 ? 'Bestellung ist' : 'Bestellungen sind'} gerade offen.` : 'Gerade ist keine Bestellung offen.')
    : ordersToday === 0 ? 'Heute noch keine Bestellung.'
      : `Heute bisher ${ordersToday} ${ordersToday === 1 ? 'Bestellung' : 'Bestellungen'}${peakHour !== null ? `, am meisten um ${peakHour} Uhr` : ''}${open ? `, ${open} offen` : ''}.`;
  const usta = events === 0 ? 'Nichts wartet auf deine Entscheidung.'
    : `${events === 1 ? '1 Sache wartet' : `${events} Dinge warten`} auf dich.`;
  return `${day} ${usta}`;
}

// The hour with the most revenue so far (null before the first order); ties go to the earlier hour.
export function peakHour(hourly: readonly number[]) {
  let best = -1;
  hourly.forEach((cents, hour) => { if (cents > 0 && (best < 0 || cents > hourly[best])) best = hour; });
  return best < 0 ? null : best;
}

// The average bill of today's counted orders ("Ø 16,10 €"), null without orders.
export const averageBill = (cents: number, orders: number) => orders > 0 ? money(Math.round(cents / orders)) : null;

// "Dienstag, 2. Dezember" above the greeting.
export const longDate = (now: number) => new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
