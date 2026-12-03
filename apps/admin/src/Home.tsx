import { useMemo, type ReactNode } from 'react';
import { supabase } from './main';
import { useHaccpDay } from './Haccp';
import { dueRound } from './haccpModel';
import { attentionTodo } from './helloCashModel';
import { documentsTodo } from './documentsModel';
import { averageBill, daySummary, liveOrderRows, longDate, peakHour, ustaEvents, type HaccpAttention, type HomeEvent } from './homeModel';
import { LEGAL_TEXT_LABELS, type LegalSettings } from './legalSettingsApi';
import { money } from './orderModel';
import { boardCounts, chartHours, goLiveChecklist, greeting, keyFigures, revenueTrend, seesRevenue, todoItems } from './overviewModel';
import { useDayFigures, useDocumentsAttention, useFoodCheck, useHelloCashAttention, useNow } from './Overview';
import type { Role, View } from './roleModel';
import { seesTillToday } from './tillTodayModel';
import TillTodayCard from './TillToday';
import { useLiveOrders } from './useLiveOrders';
import { ConnectionIndicator, StaleConnectionWarning } from './useNewOrderAlerts';
import { useAgent } from './ui/AgentPanel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Icon, { type IconName } from './ui/Icon';
import Notice from './ui/Notice';
import StatusBadge from './ui/StatusBadge';

// The admin's start page "Übersicht" (admin redesign stage 1, docs/DESIGN_SYSTEM.md): the greeting card (date, the
// serif greeting, one line on how the day goes, the ways into the day), four key figures (revenue today against the
// same weekday last week, orders today with the average bill, open orders, average waiting time; the roles that do not
// see money get the last two), the live orders (open first; a row opens the order), "Usta · braucht dich" (homeModel.ts
// ustaEvents: what waits for the person, each with its one step) and, where Usta is live, the field that opens Usta's
// panel. Below: the revenue by hour and the boards, as before. Nothing on the page shows a customer (homeModel.ts).
const EVENT_LIMIT = 6;
const percent = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${Math.abs(value)} %`;
const weekday = (now: number) => new Intl.DateTimeFormat('de-DE', { weekday: 'long' }).format(now);

function Figure({ label, value, hint, tone = 'neutral' }: { label: string; value: string | number; hint?: string; tone?: 'neutral' | 'up' | 'down' | 'danger' }) {
  return <div className={`home-kpi home-kpi-${tone}`}><span className="home-kpi-label">{label}</span><strong className="home-kpi-value">{value}</strong>
    {hint && <span className="home-kpi-hint">{hint}</span>}</div>;
}

function useHaccpAttention(tenantId: string, enabled: boolean): HaccpAttention {
  const haccp = useHaccpDay(supabase as any, tenantId, enabled);
  const day = enabled ? haccp.day : null;
  return useMemo(() => {
    if (!day) return null;
    const due = dueRound({ hours: day.hours, devices: day.devices, readings: day.readings, settings: day.settings, now: haccp.now, timeZone: day.timeZone });
    return { due: due ? { round: due.round } : null };
  }, [day, haccp.now]);
}

export default function Home({ tenantId, role, allowed, tenantActive, userEmail, legal, briefing, onNavigate, onOpenOrder, onOpenFoodInfo, onOpenHelloCash, onOpenDocuments }: {
  tenantId: string; role: Role | null; allowed: View[]; tenantActive: boolean; userEmail: string | null; legal: LegalSettings | null;
  // The Chef-Briefing card (owners and admins, OwnerBriefing.tsx), when there is one.
  briefing?: ReactNode;
  onNavigate: (view: View) => void; onOpenOrder: (orderId: string) => void; onOpenFoodInfo: () => void; onOpenHelloCash: () => void; onOpenDocuments: () => void;
}) {
  const { orders, loading, error, health } = useLiveOrders(tenantId, 'overview', { withItems: false });
  const now = useNow(15000);
  const can = (view: View) => allowed.includes(view);
  const showRevenue = seesRevenue(role);
  const day = useDayFigures(tenantId, showRevenue, orders, now);
  // "Kasse heute" (the kitchen role, as on the kitchen host) is read again whenever a live order changes.
  const orderSignature = useMemo(() => orders.map(o => `${o.id}:${o.status}:${o.payment_status}:${o.total_cents}`).join(','), [orders]);
  const food = useFoodCheck(tenantId, can('products'));
  const helloCash = attentionTodo(useHelloCashAttention(tenantId, can('integrations')));
  const documents = documentsTodo(useDocumentsAttention(tenantId, can('documents')));
  const haccp = useHaccpAttention(tenantId, can('haccp'));
  const figures = useMemo(() => keyFigures(orders, role, now), [orders, role, now]);
  const todos = useMemo(() => todoItems(orders, role, allowed), [orders, role, allowed]);
  const boards = useMemo(() => boardCounts(orders), [orders]);
  const rows = useMemo(() => liveOrderRows(orders, now, { showPrices: showRevenue }), [orders, now, showRevenue]);
  const checklist = goLiveChecklist({ legal: legal && { ready: legal.goLiveReady, missing: legal.missing.map(t => LEGAL_TEXT_LABELS[t]) }, food, allowed });
  const events = ustaEvents({ todos, helloCash, documents, haccp, checklist: checklist.items });
  const agent = useAgent();

  const stats = day && !('error' in day) ? day.today : null;
  const trend = stats && day && !('error' in day) && day.lastWeekCents !== null ? revenueTrend(stats.cents, day.lastWeekCents) : null;
  const hours = stats ? chartHours(stats.hourly, now) : [];
  const peak = Math.max(1, ...hours.map(h => h.cents));
  const driver = role === 'driver';
  const summary = daySummary({ ordersToday: stats ? stats.orders : null, open: figures.open, events: events.length, peakHour: stats ? peakHour(stats.hourly) : null });

  const open = (event: HomeEvent) => {
    const t = event.target;
    if (t.kind === 'order') onOpenOrder(t.orderId);
    else if (t.kind === 'view') onNavigate(t.view);
    else if (t.kind === 'helloCash') onOpenHelloCash();
    else if (t.kind === 'documents') onOpenDocuments();
    else onOpenFoodInfo();
  };

  return <div className="home">
    <section className="home-hero" aria-labelledby="home-greeting">
      <span className="home-date">{longDate(now)} · <ConnectionIndicator health={health} /></span>
      <h1 id="home-greeting">{greeting(userEmail, now)}.</h1>
      <p>{loading ? 'Die Bestellungen werden geladen …' : summary}</p>
      {(can('theke') || can('orders')) && <div className="home-hero-actions">
        {can('orders') && <Button icon="orders" onClick={() => onNavigate('orders')}>Bestellungen</Button>}
        {can('theke') && <Button variant="secondary" icon="theke" onClick={() => onNavigate('theke')}>Theke öffnen</Button>}
      </div>}
    </section>
    <StaleConnectionWarning health={health} />
    {!tenantActive && <Notice tone="danger">Dieser Betrieb ist gesperrt. Daten können nur angesehen, nicht geändert werden.</Notice>}
    {error && <Notice tone="danger">{error}</Notice>}

    <section className="home-kpis" aria-label="Kennzahlen heute">
      {showRevenue && <Figure label="Umsatz heute" value={!day ? '…' : 'error' in day ? '–' : money(day.today.cents)} tone={trend ? (trend > 0 ? 'up' : 'down') : 'neutral'}
        hint={!day ? undefined : 'error' in day ? 'konnte nicht geladen werden' : trend !== null ? `${percent(trend)} ggü. letztem ${weekday(now)}` : 'ohne Stornos'} />}
      {showRevenue && <Figure label="Bestellungen heute" value={!stats ? (day && 'error' in day ? '–' : '…') : stats.orders}
        hint={stats ? (averageBill(stats.cents, stats.orders) ? `Ø ${averageBill(stats.cents, stats.orders)}` : 'noch keine') : undefined} />}
      <Figure label={driver ? 'Offene Lieferungen' : 'Offen jetzt'} value={loading ? '…' : figures.open}
        hint={!figures.open ? 'nichts offen' : [figures.newCount && `${figures.newCount} neu`, figures.preparingCount && `${figures.preparingCount} in Zubereitung`].filter(Boolean).join(' · ') || 'alle angenommen'} />
      <Figure label="Ø Wartezeit" tone={figures.averageLate ? 'danger' : 'neutral'} value={figures.averageWait === null ? '–' : `${figures.averageWait} Min.`}
        hint={figures.averageWait === null ? 'keine offenen Bestellungen' : figures.lateCount ? `${figures.lateCount} über 20 Min.` : 'seit Eingang'} />
    </section>
    {seesTillToday(role) && <TillTodayCard db={supabase} tenantId={tenantId} signature={orderSignature} />}

    <div className="home-grid">
      <section className="home-card home-orders" aria-labelledby="home-orders-title">
        <header className="home-card-head">
          <h2 id="home-orders-title">Bestellungen</h2>
          <span className="home-live"><i aria-hidden="true" />Live</span>
          {can('orders') && <Button variant="ghost" size="sm" className="home-card-more" onClick={() => onNavigate('orders')}>Alle ansehen</Button>}
        </header>
        {loading ? <EmptyState compact title="Wird geladen …" />
          : !rows.length ? <EmptyState compact icon="ok" title="Heute noch keine Bestellung.">Neue Bestellungen erscheinen hier sofort.</EmptyState>
          : <div className="home-table-wrap"><table className="home-table">
            <thead><tr><th scope="col">Nr.</th><th scope="col" className="home-col-time">Zeit</th><th scope="col">Kanal</th>
              {showRevenue && <th scope="col" className="home-num">Betrag</th>}<th scope="col">Status</th></tr></thead>
            <tbody>{rows.map(r => <tr key={r.id} className={r.open ? 'home-row-open' : undefined}>
              <td>{can('orders') ? <button type="button" className="home-order-link" onClick={() => onOpenOrder(r.id)} aria-label={`Bestellung Nr. ${r.number} öffnen`}>{r.number}</button> : r.number}</td>
              <td className="home-col-time"><span className={r.late ? 'home-late' : undefined}>{r.time}</span></td>
              <td>{r.channel}{r.payment && <span className="home-sub"> · {r.payment}</span>}</td>
              {showRevenue && <td className="home-num">{r.amount}</td>}
              <td><StatusBadge tone={r.tone} dot>{r.status}</StatusBadge></td>
            </tr>)}</tbody>
          </table></div>}
      </section>

      <div className="home-side">
        <section className="home-card home-usta" aria-labelledby="home-usta-title">
          <header className="home-card-head">
            <h2 id="home-usta-title">Usta · braucht dich</h2>
            {events.length > 0 && <span className="home-count">{events.length} offen</span>}
          </header>
          {events.length ? <ul className="home-events">
            {events.slice(0, EVENT_LIMIT).map(e => <li key={e.id} className={`home-event home-event-${e.tone}`}>
              <span className="home-event-icon" aria-hidden="true"><Icon name={e.icon as IconName} size={16} /></span>
              <div className="home-event-body"><strong>{e.title}</strong><p>{e.detail}</p>
                <Button size="sm" onClick={() => open(e)} aria-label={`${e.action}: ${e.title}`}>{e.action}</Button></div>
            </li>)}
            {events.length > EVENT_LIMIT && <li className="home-events-more">{events.length - EVENT_LIMIT} weitere{can('orders') && <> · <button type="button" className="text-link" onClick={() => onNavigate('orders')}>in Bestellungen</button></>}</li>}
          </ul>
            : <EmptyState compact icon="ok" title="Gerade nichts für dich.">Was deine Entscheidung braucht, erscheint hier.</EmptyState>}
        </section>
        {agent.available && <section className="home-card home-ask" aria-label="Usta fragen">
          <button type="button" className="home-ask-field" onClick={agent.open}><Icon name="sparkles" size={16} /><span>Frag Usta, z. B. „Wie lief die Woche?“</span></button>
          <Button onClick={agent.open}>Fragen</Button>
        </section>}
        {briefing}
      </div>
    </div>

    {(showRevenue || can('kitchen') || can('delivery') || can('theke')) && <div className="home-grid home-grid-lower">
      {showRevenue && <section className="home-card" aria-labelledby="home-hours-title">
        <header className="home-card-head"><h2 id="home-hours-title">Umsatz nach Uhrzeit</h2><span className="home-sub">heute</span></header>
        <div className="home-card-body">{!day ? <EmptyState compact title="Wird geladen …" />
          : 'error' in day ? <p className="home-sub">Konnte nicht geladen werden.</p>
          : <ol className="revenue-bars" aria-label="Umsatz nach Uhrzeit, heute">{hours.map(h => <li key={h.hour} className="revenue-bar" title={`${h.hour}:00 Uhr: ${money(h.cents)}`}>
            <i style={{ height: `${Math.max(2, (h.cents / peak) * 100)}%` }} /><span aria-hidden="true">{h.hour}</span>
            <span className="sr-only">{`${h.hour} Uhr: ${money(h.cents)}`}</span></li>)}</ol>}</div>
      </section>}
      {(can('kitchen') || can('delivery') || can('theke')) && <section className="home-card" aria-labelledby="home-boards-title">
        <header className="home-card-head"><h2 id="home-boards-title">Boards</h2></header>
        <div className="board-tiles">
          {can('kitchen') && <BoardTile icon="kitchen" label="Küche" detail={`${boards.kitchenNew} neu · ${boards.kitchenWorking} in Arbeit`} onOpen={() => onNavigate('kitchen')} />}
          {can('delivery') && <BoardTile icon="delivery" label="Lieferung" detail={`${boards.deliveryReady} abholbereit`} onOpen={() => onNavigate('delivery')} />}
          {can('theke') && <BoardTile icon="theke" label="Theke" detail="Kasse" onOpen={() => onNavigate('theke')} />}
        </div>
      </section>}
    </div>}
  </div>;
}

function BoardTile({ icon, label, detail, onOpen }: { icon: IconName; label: string; detail: string; onOpen: () => void }) {
  return <button type="button" className="board-tile" onClick={onOpen}><Icon name={icon} size={20} /><strong>{label}</strong><span>{detail}</span></button>;
}
