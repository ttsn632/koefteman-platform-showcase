import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AUTH_TEXTS, isAuthRateLimited } from '@koefteman/database/auth-errors';
import { ForgotPasswordForm } from './PasswordRecovery';
import { useKitchenAgent } from './useKitchenAgent';
import { HOURS_AGENT_BUSY, HOURS_AGENT_EMPTY, HOURS_AGENT_FOOTER, HOURS_AGENT_PLACEHOLDER, HOURS_AGENT_PROMPTS, HOURS_AGENT_STATUS } from './hoursAgentModel';
import { STATS_AGENT_BUSY, STATS_AGENT_EMPTY, STATS_AGENT_FOOTER, STATS_AGENT_PLACEHOLDER, STATS_AGENT_PROMPTS, STATS_AGENT_STATUS } from './statsAgentModel';
import { CHANGE_AGENT_TEXTS } from './changeAgentModel';
import { BELEGE_AGENT_BUSY, BELEGE_AGENT_EMPTY, BELEGE_AGENT_FOOTER, BELEGE_AGENT_PLACEHOLDER, BELEGE_AGENT_PROMPTS, BELEGE_AGENT_STATUS, BELEGE_UPLOAD_BUSY, ORDERS_WITH_RECEIPTS_PLACEHOLDER, RECEIPT_FILE_ACCEPT, RECEIPT_FILE_ATTACH } from './belegeAgentModel';
import { HACCP_AGENT_BUSY, HACCP_AGENT_EMPTY, HACCP_AGENT_FOOTER, HACCP_AGENT_PLACEHOLDER, HACCP_AGENT_PROMPTS, HACCP_AGENT_STATUS, STAFF_AGENT_BUSY, STAFF_AGENT_EMPTY, STAFF_AGENT_FOOTER, STAFF_AGENT_PLACEHOLDER, STAFF_AGENT_PROMPTS, STAFF_AGENT_STATUS } from './staffHaccpAgentModel';
import {
  approvalsOf, clearKitchenChats, KITCHEN_AGENT_BUSY, KITCHEN_AGENT_EMPTY, KITCHEN_AGENT_FOOTER, KITCHEN_AGENT_PLACEHOLDER, KITCHEN_AGENT_PROMPTS,
  KITCHEN_AGENT_STATUS, USTA,
} from './kitchenAgentModel';
import { actionAllowed, type AgentAction } from './agentAnswer';
import type { GuideLink } from './ustaGuides';
import { isRole, type Role } from './roleModel';
import {
  adminLink, adminViewLink, applicationServerKey, deviceLabel, eventFromUrl, parseEvents, PRIVACY_POINTS, pushSupport, relativeTime, SEVERITY,
  splitFeed, STATUS_LABELS, subscriptionArgs, USTA_APP_PATH, USTA_PUSH_KEY, USTA_SW_PATH, USTA_TENANT_KEY, ustaQuestion,
  type OwnerEvent, type PushSupport,
} from './ustaAppModel';
import AgentPanel, { AgentBar, type LiveAgent } from './ui/AgentPanel';
import Button, { ButtonLink } from './ui/Button';
import EmptyState from './ui/EmptyState';
import Icon from './ui/Icon';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';
import { useMediaQuery } from './ui/useMediaQuery';
import { mailIdOfEvent } from './ustaMailModel';
import './usta-app.css';

// The app "Usta" (usta.html at /usta, docs/USTA_APP.md): the owner's office assistant on the phone, added to the home
// screen like an app. Owners and admins only (other roles see one line). One screen: the events of the business
// (ustaEvents.ts, refreshed on open, when the app comes back to the front, every minute and on a push) and Usta's chat
// (the same Usta as in the admin, useKitchenAgent.ts: it answers and suggests; "Annehmen" is always the owner's own
// click). Each event: "Ansehen" (the admin page), "Erledigt" (set_usta_event_status_v1, audited) and "Usta fragen"
// (the event as a question in the chat). Settings: push on this phone (Web Push, revocable per phone), the phones,
// privacy, sign out. No customer data is shown or sent from here; the chat keeps nothing on a server.

const REFRESH_MS = 60_000;
const WIDE = '(min-width: 900px)';
type Business = { tenantId: string; name: string; role: Role };
type Feed = { events: OwnerEvent[]; stale: boolean; pushKey: string | null };
type Device = { id: string; deviceLabel: string | null; createdAt: string; lastSuccessAt: string | null };

// The subscription id of this phone per business (register_usta_push_v1).
const ownKey = (tenantId: string) => `${USTA_PUSH_KEY}:${tenantId}`;
const readStore = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const writeStore = (key: string, value: string | null) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* private mode */ } };

function authError(error: unknown) {
  if (isAuthRateLimited(error as never)) return AUTH_TEXTS.rateLimited;
  return 'Anmeldung fehlgeschlagen. Bitte E-Mail und Passwort prüfen.';
}

async function unsubscribeBrowser() {
  try { const reg = await navigator.serviceWorker?.getRegistration(USTA_APP_PATH); await (await reg?.pushManager.getSubscription())?.unsubscribe(); } catch { /* none */ }
}

async function bearer(db: any): Promise<string | null> {
  const { data } = await db.auth.getSession();
  return data?.session?.access_token ?? null;
}

// db: the Supabase client (UstaApp.tsx hands in the one main.tsx created).
export default function UstaRoot({ db }: { db: any }) {
  const [email, setEmail] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!db) return;
    db.auth.getUser().then(({ data }: any) => setEmail(data?.user?.email ?? null));
    const { data } = db.auth.onAuthStateChange((_event: string, session: any) => setEmail(session?.user?.email ?? null));
    return () => data.subscription.unsubscribe();
  }, []);
  // The service worker (public/usta-sw.js) shows pushes; registered once per start, scoped to the app.
  useEffect(() => { void navigator.serviceWorker?.register(USTA_SW_PATH, { scope: USTA_APP_PATH }).catch(() => {}); }, []);
  if (!db || email === undefined) return <main className="usta-app usta-center"><p className="usta-muted">Usta lädt …</p></main>;
  if (!email) return <UstaLogin db={db} />;
  return <UstaHome db={db} email={email} />;
}

function UstaLogin({ db }: { db: any }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [forgot, setForgot] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const { error: failed } = await db.auth.signInWithPassword({ email: email.trim(), password });
      if (failed) setError(authError(failed));
    } finally { setBusy(false); }
  }
  return <main className="usta-app usta-center">
    <section className="usta-login">
      <span className="usta-mark" aria-hidden="true"><Icon name="sparkles" size={20} /></span>
      <h1>Usta</h1>
      {forgot ? <ForgotPasswordForm auth={db.auth} initialEmail={email} backLabel="Zurück zur Anmeldung" onBack={() => setForgot(false)} />
        : <form onSubmit={submit}>
          <label htmlFor="usta-email">E-Mail</label>
          <input id="usta-email" type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} />
          <label htmlFor="usta-password">Passwort</label>
          <input id="usta-password" type="password" autoComplete="current-password" required minLength={6} value={password} onChange={e => setPassword(e.target.value)} />
          <Button type="submit" block busy={busy}>Anmelden</Button>
          {error && <p className="usta-error" role="alert">{error}</p>}
          <button type="button" className="text-link" onClick={() => setForgot(true)}>Passwort vergessen?</button>
          <p className="usta-muted">Für Inhaber und Admins. Gleiches Konto wie im Admin.</p>
        </form>}
    </section>
  </main>;
}

function UstaHome({ db, email }: { db: any; email: string }) {
  const [businesses, setBusinesses] = useState<Business[] | null>(null);
  const [tenantId, setTenantId] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const user = (await db.auth.getUser()).data?.user;
      if (!user) return;
      const { data: rows } = await db.from('tenant_users').select('tenant_id').eq('user_id', user.id).order('created_at');
      const ids: string[] = (rows ?? []).map((r: { tenant_id: string }) => r.tenant_id);
      const found: Business[] = [];
      for (const id of ids) {
        const access = await db.rpc('get_tenant_access_v1', { p_tenant_id: id });
        const role = isRole(access.data?.role) ? access.data.role as Role : null;
        if ((role === 'owner' || role === 'admin') && access.data?.tenantActive !== false) found.push({ tenantId: id, name: 'Betrieb', role });
      }
      if (found.length) {
        const { data: names } = await db.from('tenants').select('id,name').in('id', found.map(b => b.tenantId));
        for (const b of found) b.name = (names ?? []).find((n: { id: string; name: string }) => n.id === b.tenantId)?.name || 'Betrieb';
      }
      if (!live) return;
      setBusinesses(found);
      const saved = readStore(USTA_TENANT_KEY);
      setTenantId(found.find(b => b.tenantId === saved)?.tenantId ?? found[0]?.tenantId ?? null);
    })().catch(() => { if (live) setBusinesses([]); });
    return () => { live = false; };
  }, [email]);

  async function signOut() {
    // This phone gets no pushes once nobody is signed in here: its subscription leaves every business and the browser.
    for (const b of businesses ?? []) {
      const own = readStore(ownKey(b.tenantId));
      if (own) { try { await db.rpc('revoke_usta_push_v1', { p_tenant_id: b.tenantId, p_subscription_id: own }); } catch { /* the purge removes it */ } }
      writeStore(ownKey(b.tenantId), null);
    }
    await unsubscribeBrowser();
    clearKitchenChats();
    await db.auth.signOut();
  }

  if (!businesses) return <main className="usta-app usta-center"><p className="usta-muted">Usta lädt …</p></main>;
  const business = businesses.find(b => b.tenantId === tenantId);
  if (!business) {
    return <main className="usta-app usta-center"><section className="usta-login">
      <h1>Nur für Inhaber und Admins</h1>
      <p className="usta-muted">Mit {email} bist du in keinem Betrieb Inhaber oder Admin. Die App „Usta“ ist für das Büro des Betriebs.</p>
      <Button variant="secondary" block onClick={() => void signOut()}>Abmelden</Button>
    </section></main>;
  }
  return <UstaScreen key={business.tenantId} db={db} business={business} businesses={businesses} email={email}
    onSwitch={id => { writeStore(USTA_TENANT_KEY, id); clearKitchenChats(); setTenantId(id); }} onSignOut={signOut} />;
}

function UstaScreen({ db, business, businesses, email, onSwitch, onSignOut }:
  { db: any; business: Business; businesses: Business[]; email: string; onSwitch: (id: string) => void; onSignOut: () => Promise<void> }) {
  const { tenantId, role } = business;
  const wide = useMediaQuery(WIDE);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(() => eventFromUrl(window.location.search));
  const [chatOpen, setChatOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const agent = useKitchenAgent(db, tenantId, role, undefined, 'overview');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const token = await bearer(db);
      if (!token) return;
      const res = await fetch('/api/usta/events', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ tenantId, source: 'admin_ui' }) });
      const body = await res.json().catch(() => null);
      if (!res.ok) { setLoadError(body?.error ?? 'Die Ereignisse konnten nicht geladen werden.'); return; }
      setLoadError('');
      setFeed({ events: parseEvents(body?.events), stale: body?.stale === true, pushKey: typeof body?.push?.publicKey === 'string' ? body.push.publicKey : null });
    } catch {
      setLoadError('Keine Verbindung. Die App versucht es gleich wieder.');
    } finally {
      setLoading(false); setNow(Date.now());
    }
  }, [db, tenantId]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    // A tap on a push while the app is open (usta-sw.js): show that event.
    const onMessage = (e: MessageEvent) => { if (e.data?.type === 'usta-event') { setFocus(typeof e.data.id === 'string' ? e.data.id : null); void load(); } };
    document.addEventListener('visibilitychange', onVisible);
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); navigator.serviceWorker?.removeEventListener('message', onMessage); };
  }, [load]);

  // The event of a push: in view and marked once it is loaded; the address loses ?ereignis.
  useEffect(() => {
    if (!focus || !feed) return;
    const target = document.getElementById(`usta-event-${focus}`);
    target?.scrollIntoView?.({ block: 'center' });
    if (feed.events.some(e => e.id === focus && e.status !== 'open')) setShowClosed(true);
    if (window.location.search) window.history.replaceState({}, '', USTA_APP_PATH);
  }, [focus, feed]);

  async function setDone(e: OwnerEvent, done: boolean) {
    setBusyIds(s => new Set(s).add(e.id));
    try {
      const { data, error } = await db.rpc('set_usta_event_status_v1', { p_tenant_id: tenantId, p_event_id: e.id, p_done: done, p_source: 'admin_ui' });
      if (error) { setLoadError('Das hat nicht geklappt. Bitte erneut versuchen.'); return; }
      const status = data === 'done' ? 'done' : 'open';
      setFeed(f => f && { ...f, events: f.events.map(x => x.id === e.id ? { ...x, status, done_at: status === 'done' ? new Date().toISOString() : null } : x) });
    } finally {
      setBusyIds(s => { const n = new Set(s); n.delete(e.id); return n; });
    }
  }

  // A mail event (docs/USTA_MAIL.md): "Antwort entwerfen" puts Usta's reply draft as a card into the chat; sent only
  // with "Senden" on it.
  const reply = (e: OwnerEvent) => {
    const mailId = mailIdOfEvent(e.event_key);
    if (!mailId || !agent.mailReply) return;
    setChatOpen(true);
    if (agent.active && !agent.busy) agent.mailReply(mailId, `Antwort entwerfen: ${e.title}`);
  };

  const ask = (e: OwnerEvent) => {
    setChatOpen(true);
    if (agent.active && !agent.busy) agent.send(ustaQuestion(e), true);
  };

  // Usta in Belege (docs/USTA_BELEGE.md): where it is live the paperclip attaches a receipt (a photo with the phone's
  // camera), and Usta answers on its own when Usta for the orders is off.
  // Usta in Öffnungszeiten and Statistiken (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md) answer here when Usta for the orders
  // is off; elsewhere their questions are routed to them (useKitchenAgent.ts).
  const belege = agent.agent === 'belege';
  const hours = agent.agent === 'hours';
  const stats = agent.agent === 'stats';
  // Usta in Arbeitszeiten or HACCP (docs/USTA_ARBEITSZEITEN_HACCP.md) answers here when no other Usta is live; elsewhere
  // their questions are routed to them (useKitchenAgent.ts).
  const staffAgent = agent.agent === 'staff';
  const haccpAgent = agent.agent === 'haccp';
  // Usta in Angebote, Treueprogramm or Liefergebiet (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md) answers here when no other
  // Usta is live; elsewhere their questions are routed to them (useKitchenAgent.ts).
  const changeTexts = agent.agent === 'promotions' || agent.agent === 'loyalty' || agent.agent === 'delivery' ? CHANGE_AGENT_TEXTS[agent.agent] : null;
  const live: LiveAgent | undefined = agent.active ? {
    name: USTA, ...(belege ? { status: BELEGE_AGENT_STATUS, emptyText: BELEGE_AGENT_EMPTY, footer: BELEGE_AGENT_FOOTER, placeholder: BELEGE_AGENT_PLACEHOLDER }
      : hours ? { status: HOURS_AGENT_STATUS, emptyText: HOURS_AGENT_EMPTY, footer: HOURS_AGENT_FOOTER, placeholder: HOURS_AGENT_PLACEHOLDER }
      : stats ? { status: STATS_AGENT_STATUS, emptyText: STATS_AGENT_EMPTY, footer: STATS_AGENT_FOOTER, placeholder: STATS_AGENT_PLACEHOLDER }
      : staffAgent ? { status: STAFF_AGENT_STATUS, emptyText: STAFF_AGENT_EMPTY, footer: STAFF_AGENT_FOOTER, placeholder: STAFF_AGENT_PLACEHOLDER }
      : haccpAgent ? { status: HACCP_AGENT_STATUS, emptyText: HACCP_AGENT_EMPTY, footer: HACCP_AGENT_FOOTER, placeholder: HACCP_AGENT_PLACEHOLDER }
      : changeTexts ? { status: changeTexts.status, emptyText: changeTexts.empty, footer: changeTexts.footer, placeholder: changeTexts.placeholder }
      : { status: KITCHEN_AGENT_STATUS, emptyText: KITCHEN_AGENT_EMPTY, footer: KITCHEN_AGENT_FOOTER,
        placeholder: agent.attachKind === 'receipt' ? ORDERS_WITH_RECEIPTS_PLACEHOLDER : KITCHEN_AGENT_PLACEHOLDER }),
    busyText: agent.importing ? BELEGE_UPLOAD_BUSY : belege ? BELEGE_AGENT_BUSY : hours ? HOURS_AGENT_BUSY : stats ? STATS_AGENT_BUSY : staffAgent ? STAFF_AGENT_BUSY : haccpAgent ? HACCP_AGENT_BUSY : changeTexts ? changeTexts.busy : KITCHEN_AGENT_BUSY, busy: agent.busy,
    ...(agent.attachKind === 'receipt' ? { onAttach: agent.attach, onAttachPages: agent.attachPages, attachAccept: RECEIPT_FILE_ACCEPT, attachLabel: RECEIPT_FILE_ATTACH } : {}),
    onReceipt: agent.receipt, onHours: agent.hours, onStaffHaccp: agent.staffHaccp, onChange: agent.change, onOpenReceipt: () => { window.open(adminViewLink('documents', tenantId), '_blank', 'noopener'); }, onSend: agent.send, onApprove: agent.approve, onReject: agent.reject, onNewChat: agent.reset,
    onCardTax: agent.cardTax, onCardChoice: agent.cardChoice, onCardDescription: agent.cardDescription, onAcceptOrder: agent.acceptOrder,
    onAcceptAll: agent.acceptAll, onRejectAll: agent.rejectAll, onGuideStep: agent.guideStep,
    onMailSend: agent.mailSend, onMailSave: agent.mailSave, onMailDiscard: agent.mailDiscard,
    // Links of the chat lead into the admin (a new tab); nothing runs by itself.
    onOpenOrder: (orderId: string) => { window.open(adminViewLink('orders', tenantId, orderId), '_blank', 'noopener'); },
    onAction: (action: AgentAction) => {
      if (!actionAllowed(action, role)) return;
      window.open(action.kind === 'show_orders' ? adminViewLink('orders', tenantId) : adminViewLink('orders', tenantId, action.orderId), '_blank', 'noopener');
    },
    onGuideLink: (link: Extract<GuideLink, { kind: 'admin' }>) => { window.open(adminViewLink(link.view, tenantId), '_blank', 'noopener'); },
  } : undefined;
  const panel = (mode: 'column' | 'sheet') => <AgentPanel key={mode} mode={mode} open onClose={() => setChatOpen(false)} label="Ereignisse"
    prompts={agent.active ? (belege ? BELEGE_AGENT_PROMPTS : hours ? HOURS_AGENT_PROMPTS : stats ? STATS_AGENT_PROMPTS : staffAgent ? STAFF_AGENT_PROMPTS : haccpAgent ? HACCP_AGENT_PROMPTS : changeTexts ? changeTexts.prompts : KITCHEN_AGENT_PROMPTS) : []} active={agent.active} live={live} seesPage={false}
    messages={agent.messages} approvals={approvalsOf(agent.messages)} takeFocus={() => mode === 'sheet'}
    history={<p className="agent-note">Den Verlauf der Änderungen zeigt der Admin.</p>} />;

  const { open, closed } = useMemo(() => splitFeed(feed?.events ?? []), [feed]);
  const critical = open.filter(e => e.severity === 'critical').length;
  return <div className={`usta-app usta-shell${wide ? ' usta-wide' : ''}`}>
    <header className="usta-head">
      <span className="usta-mark" aria-hidden="true"><Icon name="sparkles" size={18} /></span>
      <div className="usta-head-text">
        <b>Usta</b>
        {businesses.length > 1
          ? <select aria-label="Betrieb" value={tenantId} onChange={e => onSwitch(e.target.value)}>{businesses.map(b => <option key={b.tenantId} value={b.tenantId}>{b.name}</option>)}</select>
          : <small>{business.name}</small>}
      </div>
      <button type="button" className="icon-btn" aria-label="Aktualisieren" title="Aktualisieren" disabled={loading} onClick={() => void load()}><Icon name="refresh" size={18} /></button>
      <button type="button" className="icon-btn" aria-label="Einstellungen" title="Einstellungen" onClick={() => setSettingsOpen(true)}><Icon name="settings" size={18} /></button>
    </header>
    <div className="usta-main">
      <main className="usta-feed" aria-busy={loading || undefined}>
        <p className="usta-summary" role="status">{!feed ? 'Ereignisse werden geladen …'
          : open.length ? `${open.length} offen${critical ? `, davon ${critical} dringend` : ''}` : 'Alles ruhig. Nichts Offenes.'}</p>
        {feed?.stale && <p className="usta-note"><Icon name="warn" size={14} /> Gerade nicht ganz aktuell: die Daten konnten nicht neu geprüft werden.</p>}
        {loadError && <p className="usta-error" role="alert">{loadError}</p>}
        {feed && !open.length && <EmptyState icon="check" title="Keine offenen Ereignisse">Neue Ereignisse erscheinen hier; mit Push auch als Mitteilung.</EmptyState>}
        <ul className="usta-list">{open.map(e => <EventCard key={e.id} event={e} tenantId={tenantId} now={now} focused={focus === e.id}
          busy={busyIds.has(e.id)} canAsk={agent.active && !agent.busy} onDone={() => void setDone(e, true)}
          onAsk={e.kind === 'mail_new' ? undefined : () => ask(e)} onReply={e.kind === 'mail_new' && mailIdOfEvent(e.event_key) ? () => reply(e) : undefined} />)}</ul>
        {closed.length > 0 && <section className="usta-closed">
          <button type="button" className="usta-closed-toggle" aria-expanded={showClosed} onClick={() => setShowClosed(s => !s)}>
            <Icon name={showClosed ? 'down' : 'chevron'} size={14} /> Erledigt (7 Tage): {closed.length}
          </button>
          {showClosed && <ul className="usta-list">{closed.map(e => <EventCard key={e.id} event={e} tenantId={tenantId} now={now} focused={focus === e.id}
            busy={busyIds.has(e.id)} canAsk={false} onReopen={e.status === 'done' ? () => void setDone(e, false) : undefined} />)}</ul>}
        </section>}
      </main>
      {wide && <div className="usta-chat-column">{panel('column')}</div>}
    </div>
    {!wide && !chatOpen && <AgentBar label="deinem Betrieb" name={USTA} onOpen={() => setChatOpen(true)} />}
    {!wide && chatOpen && panel('sheet')}
    <SettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} db={db} tenantId={tenantId} email={email} pushKey={feed?.pushKey ?? null} onSignOut={onSignOut} />
  </div>;
}

function EventCard({ event: e, tenantId, now, focused, busy, canAsk, onDone, onAsk, onReply, onReopen }: {
  event: OwnerEvent; tenantId: string; now: number; focused: boolean; busy: boolean; canAsk: boolean;
  onDone?: () => void; onAsk?: () => void; onReply?: () => void; onReopen?: () => void;
}) {
  const sev = SEVERITY[e.severity];
  return <li id={`usta-event-${e.id}`} className={`usta-event usta-event-${e.severity}${e.status !== 'open' ? ' usta-event-closed' : ''}${focused ? ' usta-event-focus' : ''}`}>
    <div className="usta-event-top">
      {e.status === 'open' ? <StatusBadge tone={sev.tone} dot>{sev.label}</StatusBadge> : <StatusBadge tone="done">{STATUS_LABELS[e.status]}</StatusBadge>}
      <time dateTime={e.occurred_at}>{relativeTime(e.occurred_at, now)}</time>
    </div>
    <h2>{e.title}</h2>
    <p>{e.reason}</p>
    <div className="usta-event-actions">
      <ButtonLink size="sm" href={adminLink(e, tenantId)} target="_blank" rel="noopener" icon="navigate">Ansehen</ButtonLink>
      {onDone && <Button size="sm" variant="secondary" icon="check" busy={busy} onClick={onDone}>Erledigt</Button>}
      {onReopen && <Button size="sm" variant="ghost" icon="undo" busy={busy} onClick={onReopen}>Wieder öffnen</Button>}
      {onAsk && <Button size="sm" variant="ghost" icon="sparkles" disabled={!canAsk} title={canAsk ? undefined : 'Usta ist gerade nicht bereit'} onClick={onAsk}>Usta fragen</Button>}
      {onReply && <Button size="sm" variant="ghost" icon="sparkles" disabled={!canAsk} title={canAsk ? undefined : 'Usta ist gerade nicht bereit'} onClick={onReply}>Antwort entwerfen</Button>}
    </div>
  </li>;
}

function currentSupport(): PushSupport {
  return pushSupport({
    serviceWorker: 'serviceWorker' in navigator, pushManager: 'PushManager' in window, notification: 'Notification' in window,
    permission: 'Notification' in window ? Notification.permission : null,
    standalone: window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true,
    userAgent: navigator.userAgent,
  });
}

function SettingsSheet({ open, onClose, db, tenantId, email, pushKey, onSignOut }:
  { open: boolean; onClose: () => void; db: any; tenantId: string; email: string; pushKey: string | null; onSignOut: () => Promise<void> }) {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [own, setOwn] = useState<string | null>(() => readStore(ownKey(tenantId)));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const support = useRef<PushSupport>('unsupported');
  if (open) support.current = currentSupport();
  const loadDevices = useCallback(async () => {
    const { data, error } = await db.rpc('usta_push_devices_v1', { p_tenant_id: tenantId });
    setDevices(error || !Array.isArray(data) ? [] : data);
  }, [db, tenantId]);
  useEffect(() => { if (open) void loadDevices(); }, [open, loadDevices]);

  async function enable() {
    if (!pushKey) return;
    setBusy(true); setNote('');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { setNote('Mitteilungen sind nicht erlaubt. Du kannst sie in den Einstellungen des Handys erlauben.'); return; }
      const reg = await navigator.serviceWorker.register(USTA_SW_PATH, { scope: USTA_APP_PATH });
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: applicationServerKey(pushKey) as BufferSource });
      const args = subscriptionArgs(sub.toJSON());
      if (!args) { setNote('Dieses Handy hat keine gültige Push-Adresse geliefert.'); return; }
      const { data, error } = await db.rpc('register_usta_push_v1', { p_tenant_id: tenantId, ...args, p_device_label: deviceLabel(navigator.userAgent), p_source: 'admin_ui' });
      if (error || typeof data !== 'string') { setNote('Push konnte nicht eingeschaltet werden. Bitte erneut versuchen.'); return; }
      writeStore(ownKey(tenantId), data); setOwn(data);
      setNote('Push ist auf diesem Handy eingeschaltet.');
      await loadDevices();
    } catch {
      setNote('Push konnte nicht eingeschaltet werden. Bitte erneut versuchen.');
    } finally { setBusy(false); }
  }

  async function revoke(id: string) {
    setBusy(true); setNote('');
    try {
      await db.rpc('revoke_usta_push_v1', { p_tenant_id: tenantId, p_subscription_id: id });
      if (id === own) {
        writeStore(ownKey(tenantId), null); setOwn(null);
        // The browser's subscription itself goes only when no other business of this phone still uses it.
        let shared = false;
        try { for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)?.startsWith(`${USTA_PUSH_KEY}:`)) shared = true; } catch { /* no storage */ }
        if (!shared) await unsubscribeBrowser();
      }
      await loadDevices();
    } finally { setBusy(false); }
  }

  const ownActive = !!own && !!devices?.some(d => d.id === own);
  return <Sheet open={open} onClose={onClose} title="Einstellungen" subtitle={email} className="usta-settings">
    <section className="usta-settings-block">
      <h3>Push-Mitteilungen</h3>
      {!pushKey ? <p className="usta-muted">Push ist für diese Installation noch nicht eingerichtet. Die Ereignisse siehst du trotzdem hier in der App.</p>
        : support.current === 'install_first' ? <p className="usta-muted">Auf dem iPhone kommen Mitteilungen nur in der App vom Home-Bildschirm: in Safari auf „Teilen“, dann „Zum Home-Bildschirm“ tippen und Usta von dort öffnen.</p>
        : support.current === 'unsupported' ? <p className="usta-muted">Dieser Browser kann keine Push-Mitteilungen empfangen.</p>
        : support.current === 'blocked' ? <p className="usta-muted">Mitteilungen sind für Usta blockiert. Erlaube sie in den Einstellungen des Handys und versuche es dann erneut.</p>
        : ownActive ? <p className="usta-muted">Auf diesem Handy eingeschaltet.</p>
        : <Button block icon="alarm" busy={busy} onClick={() => void enable()}>Push auf diesem Handy einschalten</Button>}
      {note && <p className="usta-note" role="status">{note}</p>}
      <h4>Deine Handys</h4>
      {devices === null ? <p className="usta-muted">Lädt …</p> : !devices.length ? <p className="usta-muted">Kein Handy angemeldet.</p>
        : <ul className="usta-devices">{devices.map(d => <li key={d.id}>
          <span><b>{d.deviceLabel || 'Gerät'}{d.id === own ? ' (dieses Handy)' : ''}</b>
            <small>{d.lastSuccessAt ? `Zuletzt zugestellt ${relativeTime(d.lastSuccessAt, Date.now())}` : `Angemeldet ${relativeTime(d.createdAt, Date.now())}`}</small></span>
          <Button size="sm" variant="danger" disabled={busy} onClick={() => void revoke(d.id)}>Abmelden</Button>
        </li>)}</ul>}
    </section>
    <section className="usta-settings-block">
      <h3>Datenschutz</h3>
      <ul className="usta-privacy">{PRIVACY_POINTS.map(p => <li key={p}>{p}</li>)}</ul>
    </section>
    <section className="usta-settings-block">
      <h3>Usta</h3>
      <p className="usta-muted">Usta schlägt nur vor. Geändert wird nichts ohne deinen Klick, Kundendaten bekommt Usta nur pseudonymisiert.</p>
      <ButtonLink href="/" target="_blank" rel="noopener" icon="navigate" block>Admin öffnen</ButtonLink>
      <Button variant="secondary" block icon="signout" onClick={() => void onSignOut()}>Abmelden</Button>
    </section>
  </Sheet>;
}
