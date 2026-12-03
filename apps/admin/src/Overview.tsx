import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { supabase } from './main';
import { loadFoodInfo, goLiveReady, missingSummary } from './foodInfo';
import { attentionTodo, type HelloCashAttention } from './helloCashModel';
import { documentsTodo } from './documentsModel';
import { LEGAL_TEXT_LABELS, type LegalSettings } from './legalSettingsApi';
import { orderAge, paymentMethodShortLabel, paymentStatusLabel } from './orderDisplay';
import { money, typeLabel, type Order } from './orderModel';
import {
  boardCounts, chartHours, dayStats, goLiveChecklist, greeting, keyFigures, lastWeekWindow, revenueTrend, seesRevenue, startOfDay, todoItems, todoStep,
  type DayOrder, type Todo,
} from './overviewModel';
import type { Role, View } from './roleModel';
import { seesTillToday } from './tillTodayModel';
import TillTodayCard from './TillToday';
import { useLiveOrders } from './useLiveOrders';
import { ConnectionIndicator, StaleConnectionWarning } from './useNewOrderAlerts';
import Button from './ui/Button';
import Checklist from './ui/Checklist';
import EmptyState from './ui/EmptyState';
import Icon, { type IconName } from './ui/Icon';
import KeyFigure from './ui/KeyFigure';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import Sparkline from './ui/Sparkline';
import StatusBadge from './ui/StatusBadge';
import { useAgent } from './ui/AgentPanel';
import { AGENT_STATUS } from './agentModel';
import { MAX_ORDER_LIMIT, readOrders } from './orderReads';

// The kitchen host's "Übersicht" (KitchenApp.tsx; the admin's start page is Home.tsx since the redesign's stage 1,
// which reuses the data hooks exported here). v2: the greeting with the date and the live line and the ways into the day (Theke, Bestellungen); the
// key figures as one strip (open orders, today's revenue against last week with its course, average waiting time,
// today's orders by type); what to do now (one entry per order with its one step as a button that opens the order or
// board; for owners and admins also HelloCash and documents when they need a human); beside it, until the shop may go
// live, the go-live checklist, the Chef-Briefing for owners and admins (OwnerBriefing.tsx, docs/CHEF_BRIEFING.md) or else the agent briefing (AgentBriefing; "Noch nicht aktiv" until the agent is connected, "Im Agent öffnen" opens its panel), the revenue by hour and the boards.
const TODO_LIMIT = 8;
const ATTENTION_REFRESH_MS = 60000;
const DAY_FIGURES_REFRESH_MS = 5 * 60000;
const today = (now: number) => new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }).format(now);
const weekday = (now: number) => new Intl.DateTimeFormat('de-DE', { weekday: 'long' }).format(now);
const percent = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${Math.abs(value)} %`;

type FoodCheck = { ready: boolean; summary: string } | { error: string } | null;

export function useNow(intervalMs: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), intervalMs); return () => window.clearInterval(t); }, [intervalMs]);
  return now;
}

// The day's figures count every order since midnight, not only the latest 150 the live list holds, and compare the
// revenue with the same weekday a week ago up to the same time; both are read again whenever an order changes and every
// five minutes, so the comparison window keeps up with the clock.
export type DayFigures = { today: ReturnType<typeof dayStats>; lastWeekCents: number | null } | { error: string } | null;
export function useDayFigures(tenantId: string, enabled: boolean, orders: Order[], now: number): DayFigures {
  const db = supabase as any;
  const [value, setValue] = useState<DayFigures>(null);
  const since = startOfDay(now).getTime();
  const tick = Math.floor(now / DAY_FIGURES_REFRESH_MS);
  const signature = orders.map(o => `${o.id}:${o.status}:${o.payment_status}:${o.total_cents}`).join(',');
  useEffect(() => {
    if (!enabled || !db) return;
    let live = true;
    const read = (from: number, until?: number) => {
      // Through list_orders_v1 (orderReads.ts): a seller reads the day's figures there too (no direct read of orders).
      const query = readOrders(db, tenantId, 'status,payment_method,payment_status,total_cents,created_at,order_type,channel',
        { since: new Date(from).toISOString(), until: until === undefined ? undefined : new Date(until).toISOString(), limit: MAX_ORDER_LIMIT });
      return query.then((r: any) => { if (r.error) throw new Error(r.error.message); return (r.data ?? []) as DayOrder[]; });
    };
    const lastWeek = lastWeekWindow(Date.now());
    Promise.all([read(since), read(lastWeek.from, lastWeek.until).then(rows => dayStats(rows).cents, () => null)])
      .then(([rows, lastWeekCents]) => { if (live) setValue({ today: dayStats(rows), lastWeekCents }); },
        (e: Error) => { if (live) setValue({ error: e.message }); });
    return () => { live = false; };
  }, [tenantId, enabled, since, signature, tick]);
  return enabled ? value : null;
}

export function useFoodCheck(tenantId: string, enabled: boolean): FoodCheck {
  const [check, setCheck] = useState<FoodCheck>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setCheck(null);
    loadFoodInfo(supabase as any, tenantId).then(
      info => { if (live) setCheck({ ready: goLiveReady(info), summary: missingSummary(info) }); },
      (e: Error) => { if (live) setCheck({ error: e.message }); });
    return () => { live = false; };
  }, [tenantId, enabled]);
  return check;
}

// Documents to check and sends that stopped (accounting_documents_attention_v1), read again every minute. Owners and
// admins only.
export function useDocumentsAttention(tenantId: string, enabled: boolean) {
  const [attention, setAttention] = useState<{ review: number; failed: number } | null>(null);
  useEffect(() => {
    const db = supabase as any;
    if (!enabled || !db) return;
    let live = true;
    const read = () => db.rpc('accounting_documents_attention_v1', { p_tenant_id: tenantId })
      .then((r: any) => { if (live && !r.error) setAttention(r.data); }, () => {});
    read();
    const t = window.setInterval(read, ATTENTION_REFRESH_MS);
    return () => { live = false; window.clearInterval(t); };
  }, [tenantId, enabled]);
  return enabled ? attention : null;
}

// What HelloCash needs from a human (hellocash_attention_v1), read again every minute. Owners and admins only.
export function useHelloCashAttention(tenantId: string, enabled: boolean) {
  const [attention, setAttention] = useState<HelloCashAttention | null>(null);
  useEffect(() => {
    const db = supabase as any;
    if (!enabled || !db) return;
    let live = true;
    const read = () => db.rpc('hellocash_attention_v1', { p_tenant_id: tenantId })
      .then((r: any) => { if (live && !r.error) setAttention(r.data); }, () => {});
    read();
    const t = window.setInterval(read, ATTENTION_REFRESH_MS);
    return () => { live = false; window.clearInterval(t); };
  }, [tenantId, enabled]);
  return enabled ? attention : null;
}

// One entry of "Jetzt zu tun" (v2): a coloured edge for the kind, the order number with the step, a "Neu" badge on new
// orders, what the order is (type, customer, total and payment for the roles that see money), its age and the button.
function TodoRow({ todo, order, now, showPrices, onOpen }: { todo: Todo; order: Order | undefined; now: number; showPrices: boolean; onOpen: () => void }) {
  const age = orderAge(todo.createdAt, now, todo.open);
  const step = todoStep(todo);
  const meta = [order && typeLabel(order), order?.customer_name, showPrices && order && money(order.total_cents),
    showPrices && order && `${paymentMethodShortLabel(order.payment_method)} · ${paymentStatusLabel(order.payment_status)}`].filter(Boolean).join(' · ');
  return <TodoEntry tone={step.tone} title={<>{step.headline}{todo.kind === 'accept' && <StatusBadge tone="new">Neu</StatusBadge>}</>} meta={meta}
    trailing={<><span className={`order-age${age.late ? ' late' : ''}`} title={age.late ? 'Wartet seit über 20 Minuten' : undefined}><Icon name="clock" size={14} />{age.label}</span>
      <Button size="sm" variant={step.primary ? 'primary' : 'secondary'} aria-label={`${step.action}: Nr. ${todo.orderNumber}`} onClick={onOpen}>{step.action}</Button></>} />;
}

function TodoEntry({ tone, title, meta, trailing }: { tone: string; title: ReactNode; meta: ReactNode; trailing: ReactNode }) {
  return <li className="todo-row"><span className={`todo-mark todo-mark-${tone}`} aria-hidden="true" />
    <span className="todo-body"><span className="todo-title">{title}</span>{meta && <span className="todo-meta">{meta}</span>}</span>
    <span className="todo-trailing">{trailing}</span></li>;
}

function BoardTile({ icon, label, detail, onOpen }: { icon: IconName; label: string; detail: string; onOpen: () => void }) {
  return <button type="button" className="board-tile" onClick={onOpen}><Icon name={icon} size={20} /><strong>{label}</strong><span>{detail}</span></button>;
}

// kitchenBoardOnly: the kitchen host (KitchenApp.tsx); "Jetzt zu tun" and the Küche tile follow its Küche board, so Theke
// and phone orders are no kitchen step there (overviewModel.ts OverviewScope).
export default function Overview({ tenantId, role, allowed, tenantActive, userEmail, legal, kitchenBoardOnly = false, briefing, onNavigate, onOpenOrder, onOpenFoodInfo, onOpenHelloCash, onOpenDocuments }: {
  tenantId: string; role: Role | null; allowed: View[]; tenantActive: boolean; userEmail: string | null; legal: LegalSettings | null; kitchenBoardOnly?: boolean;
  // The Chef-Briefing card (owners and admins, OwnerBriefing.tsx); without it the agent's placeholder card.
  briefing?: ReactNode;
  onNavigate: (view: View) => void; onOpenOrder: (orderId: string) => void; onOpenFoodInfo: () => void; onOpenHelloCash: () => void; onOpenDocuments: () => void;
}) {
  const { orders, loading, error, health } = useLiveOrders(tenantId, 'overview', { withItems: false });
  const now = useNow(15000);
  const showRevenue = seesRevenue(role);
  const day = useDayFigures(tenantId, showRevenue, orders, now);
  // "Kasse heute" (the kitchen) is read again whenever a live order changes its status, payment or total.
  const orderSignature = useMemo(() => orders.map(o => `${o.id}:${o.status}:${o.payment_status}:${o.total_cents}`).join(','), [orders]);
  const food = useFoodCheck(tenantId, allowed.includes('products'));
  const figures = useMemo(() => keyFigures(orders, role, now), [orders, role, now]);
  const todos = useMemo(() => todoItems(orders, role, allowed, { kitchenBoardOnly }), [orders, role, allowed, kitchenBoardOnly]);
  const boards = useMemo(() => boardCounts(orders, { kitchenBoardOnly }), [orders, kitchenBoardOnly]);
  const helloCash = attentionTodo(useHelloCashAttention(tenantId, allowed.includes('integrations')));
  const documents = documentsTodo(useDocumentsAttention(tenantId, allowed.includes('documents')));
  const todoCount = todos.length + (helloCash ? 1 : 0) + (documents ? 1 : 0);
  const byId = useMemo(() => new Map(orders.map(o => [o.id, o])), [orders]);
  const checklist = goLiveChecklist({
    legal: legal && { ready: legal.goLiveReady, missing: legal.missing.map(t => LEGAL_TEXT_LABELS[t]) }, food, allowed,
  });
  const open = (todo: Todo) => todo.view === 'orders' ? onOpenOrder(todo.orderId) : onNavigate(todo.view);
  const openCheck = (view: View) => view === 'products' ? onOpenFoodInfo() : onNavigate(view);
  const driver = role === 'driver';
  const stats = day && !('error' in day) ? day.today : null;
  const trend = stats && day && !('error' in day) && day.lastWeekCents !== null ? revenueTrend(stats.cents, day.lastWeekCents) : null;
  const hours = stats ? chartHours(stats.hourly, now) : [];
  const peak = Math.max(1, ...hours.map(h => h.cents));
  const can = (view: View) => allowed.includes(view);
  const showBoards = can('kitchen') || can('delivery') || can('theke');

  return <div className="overview-page">
    <PageHeader title={greeting(userEmail, now)} description={<>{today(now)} · <ConnectionIndicator health={health} /></>}
      actions={(can('theke') || can('orders')) && <>
        {can('theke') && <Button variant="secondary" icon="theke" onClick={() => onNavigate('theke')}>Theke öffnen</Button>}
        {can('orders') && <Button icon="orders" onClick={() => onNavigate('orders')}>Bestellungen</Button>}
      </>} />
    <StaleConnectionWarning health={health} />
    {!tenantActive && <Notice tone="danger">Dieser Betrieb ist gesperrt. Daten können nur angesehen, nicht geändert werden.</Notice>}
    {error && <Notice tone="danger">{error}</Notice>}

    <section className="key-figures" aria-label="Kennzahlen heute">
      <KeyFigure icon={driver ? 'delivery' : 'orders'} label={driver ? 'Offene Lieferungen' : 'Offene Bestellungen'} value={loading ? '…' : figures.open}
        hint={!figures.open ? 'nichts offen' : <>{figures.newCount > 0 && <StatusBadge tone="new">{`${figures.newCount} neu`}</StatusBadge>}
          {figures.preparingCount > 0 ? ` ${figures.preparingCount} in Zubereitung` : figures.newCount ? '' : ' alle angenommen'}</>} />
      {showRevenue && <KeyFigure icon="euro" label="Umsatz heute" value={!day ? '…' : 'error' in day ? '–' : money(day.today.cents)}
        trend={trend === null || trend === 0 ? undefined : trend > 0 ? 'up' : 'down'}
        hint={!day ? undefined : 'error' in day ? 'konnte nicht geladen werden' : trend !== null ? `${percent(trend)} ggü. letztem ${weekday(now)}` : 'ohne Stornos'}
        chart={hours.some(h => h.cents > 0) && <Sparkline values={hours.map(h => h.cents)} />} />}
      <KeyFigure icon="timer" label="Ø Wartezeit" tone={figures.averageLate ? 'danger' : 'neutral'} value={figures.averageWait === null ? '–' : `${figures.averageWait} Min.`}
        hint={figures.averageWait === null ? 'keine offenen Bestellungen' : figures.lateCount ? `${figures.lateCount} über 20 Min.` : 'seit Eingang, offene Bestellungen'} />
      {showRevenue && <KeyFigure icon="bag" label="Bestellungen heute" value={!stats ? (day && 'error' in day ? '–' : '…') : stats.orders}
        hint={stats ? (stats.byType.map(t => `${t.count} ${t.label}`).join(' · ') || 'noch keine') : undefined} />}
    </section>
    {seesTillToday(role) && <TillTodayCard db={supabase} tenantId={tenantId} signature={orderSignature} />}

    <div className="overview-columns">
      <Panel className="panel-card overview-todo" title="Jetzt zu tun" description="Dringendstes zuerst. Ein Klick öffnet die Bestellung."
        actions={todoCount > 0 && <span className="overview-count">{todoCount}</span>}>
        {loading ? <EmptyState compact title="Wird geladen …" />
          : todoCount ? <ul className="todo-list" aria-label="Jetzt zu tun">
            {helloCash && <TodoEntry tone="danger" title={helloCash.title} meta={helloCash.detail}
              trailing={<Button size="sm" variant="secondary" aria-label={`Öffnen: ${helloCash.title}`} onClick={onOpenHelloCash}>Öffnen</Button>} />}
            {documents && <TodoEntry tone="warn" title={documents.title} meta={documents.detail}
              trailing={<Button size="sm" variant="secondary" aria-label={`Prüfen: ${documents.title}`} onClick={onOpenDocuments}>Prüfen</Button>} />}
            {todos.slice(0, TODO_LIMIT).map(todo => <TodoRow key={todo.orderId} todo={todo} order={byId.get(todo.orderId)} now={now} showPrices={showRevenue} onOpen={() => open(todo)} />)}
            {todos.length > TODO_LIMIT && allowed.includes('orders') && <li className="todo-more"><Button variant="ghost" size="sm" onClick={() => onNavigate('orders')}>{todos.length - TODO_LIMIT} weitere in Bestellungen</Button></li>}
          </ul>
          : <EmptyState compact icon="ok" title="Gerade nichts zu tun.">Neue Bestellungen und nächste Schritte erscheinen hier.</EmptyState>}
      </Panel>
      <div className="overview-side">
        {checklist.visible && <Panel className="panel-card overview-golive" title="Bereit für den Onlineshop" description={`${checklist.done} von ${checklist.total} erledigt`}>
          <div className="panel-body"><Checklist label="Go-live-Checkliste" items={checklist.items.map(item => ({
            id: item.id, label: item.label, detail: item.detail, done: item.done,
            action: <Button variant="secondary" size="sm" onClick={() => openCheck(item.view)}>{item.action}</Button>,
          }))} /></div>
        </Panel>}
        {briefing ?? <AgentBriefing />}
        {showRevenue && <Panel className="panel-card overview-hours" title="Umsatz nach Uhrzeit" actions={<span className="overview-caption">heute</span>}>
          <div className="panel-body">{!day ? <EmptyState compact title="Wird geladen …" />
            : 'error' in day ? <p className="overview-caption">Konnte nicht geladen werden.</p>
            : <ol className="revenue-bars" aria-label="Umsatz nach Uhrzeit, heute">{hours.map(h => <li key={h.hour} className="revenue-bar" title={`${h.hour}:00 Uhr: ${money(h.cents)}`}>
              <i style={{ height: `${Math.max(2, (h.cents / peak) * 100)}%` }} /><span aria-hidden="true">{h.hour}</span>
              <span className="sr-only">{`${h.hour} Uhr: ${money(h.cents)}`}</span></li>)}</ol>}</div>
        </Panel>}
        {showBoards && <Panel className="panel-card overview-boards" title="Boards">
          <div className="board-tiles">
            {can('kitchen') && <BoardTile icon="kitchen" label="Küche" detail={`${boards.kitchenNew} neu · ${boards.kitchenWorking} in Arbeit`} onOpen={() => onNavigate('kitchen')} />}
            {can('delivery') && <BoardTile icon="delivery" label="Lieferung" detail={`${boards.deliveryReady} abholbereit`} onOpen={() => onNavigate('delivery')} />}
            {can('theke') && <BoardTile icon="theke" label="Theke" detail="Kasse" onOpen={() => onNavigate('theke')} />}
          </div>
        </Panel>}
      </div>
    </div>
  </div>;
}

// The agent's short summary of the day (UX v2), as a card of the right column. Until the agent is connected it says so
// instead of summarising; "Im Agent öffnen" opens its panel.
export function AgentBriefing() {
  const agent = useAgent();
  return <Panel className="panel-card agent-briefing" title={<><Icon name="sparkles" size={16} />Agent-Briefing</>} actions={<StatusBadge tone="neutral" dot>{AGENT_STATUS}</StatusBadge>}>
    <div className="panel-body"><p>Hier fasst der Agent den Tag für dich zusammen: wie das Geschäft läuft, welche Bestellung knapp wird und was er erledigt hat.</p>
      {agent.available && <Button variant="secondary" size="sm" icon="chat" onClick={agent.open}>Im Agent öffnen</Button>}</div>
  </Panel>;
}
