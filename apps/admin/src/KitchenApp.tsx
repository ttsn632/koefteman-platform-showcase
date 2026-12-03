import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from './main';
import Counter from './Counter';
import { clearThekeCatalogs } from './thekeCatalog';
import Operations from './Operations';
import Overview from './Overview';
import KitchenAlertSettings from './KitchenAlertSettings';
import HaccpPage, { HaccpReminder, useHaccpDay } from './Haccp';
import { TimeClockTerminal } from './TimeClock';
import { NewOrderAlertBar, NewOrderOverlay, useNewOrderAlerts } from './useNewOrderAlerts';
import { DemoModeBanner, DemoModeChip, useDemoMode } from './useDemoMode';
import {
  KITCHEN_LOGIN_PATH, KITCHEN_LOGIN_TEXTS, KITCHEN_TABS, KITCHEN_TAB_VIEWS, isKitchenTab, kitchenLoginMessage, kitchenOnly, kitchenTabFromHash, kitchenTabHash,
  type KitchenTab,
} from './kitchenHostModel';
import type { View } from './roleModel';
import Button from './ui/Button';
import Sheet from './ui/Sheet';
import './kitchen-host.css';

// The kitchen host (kueche.koefteman.example, docs/KUECHE_SUBDOMAIN.md): no sidebar; one bar on top with the business, the
// tabs as big buttons to tap directly (56 px, the open one filled in ink; kitchen-host.css) and Abmelden on the right,
// the open tab below in the full width. The kitchen's tabs of the admin (Übersicht,
// Bestellungen, Theke, Küche, Temperaturen, Stempeluhr; not "Mein Personalbogen") and nothing else. The Theke sends a card payment to the SumUp Solo
// when the business has the Cloud API switched on (as in the admin), otherwise the amount is typed on the terminal by hand.
// Sign-in goes through the admin Worker (POST /api/kitchen/login: limiter, password check, kitchen role); the session
// stays on the tablet (Supabase keeps and refreshes it) until "Abmelden". The Worker refuses every other admin path on
// this host and the database limits the kitchen account to what the kitchen role may see; this page only follows that.
type Access = { tenantId: string; tenantName: string; tenantActive: boolean; userEmail: string | null };
type Membership = { tenant_id: string };

// The business the signed-in account works in. 'refused': not kitchen in every business it belongs to; 'error': could not
// be read now (the tablet keeps its session and tries again).
async function loadAccess(db: any): Promise<Access | 'refused' | 'error'> {
  const user = (await db.auth.getUser()).data.user;
  if (!user) return 'error';
  const { data: rows, error } = await db.from('tenant_users').select('tenant_id').eq('user_id', user.id).order('created_at').order('tenant_id');
  if (error) return 'error';
  const ids: string[] = [...new Set<string>((rows ?? []).map((m: Membership) => m.tenant_id))];
  const roles: (string | null)[] = [];
  let tenantActive = true;
  for (const id of ids) {
    const access = await db.rpc('get_tenant_access_v1', { p_tenant_id: id });
    if (access.error) return 'error';
    roles.push(typeof access.data?.role === 'string' ? access.data.role : null);
    if (id === ids[0]) tenantActive = access.data?.tenantActive !== false;
  }
  if (!kitchenOnly(roles)) return 'refused';
  const tenant = await db.from('tenants').select('name').eq('id', ids[0]).maybeSingle();
  return { tenantId: ids[0], tenantName: tenant.data?.name || 'Küche', tenantActive, userEmail: user.email ?? null };
}

function Login({ notice }: { notice: string }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function signIn(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const res = await fetch(KITCHEN_LOGIN_PATH, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email.trim(), password }) });
      const body = await res.json().catch(() => null) as { accessToken?: unknown; refreshToken?: unknown; retryAfterSeconds?: unknown } | null;
      if (!res.ok || typeof body?.accessToken !== 'string' || typeof body?.refreshToken !== 'string') {
        setMessage(kitchenLoginMessage(res.ok ? 502 : res.status, body));
        return;
      }
      const { error } = await supabase!.auth.setSession({ access_token: body.accessToken, refresh_token: body.refreshToken });
      if (error) setMessage(KITCHEN_LOGIN_TEXTS.unavailable);
      else setPassword('');
    } catch {
      setMessage(KITCHEN_LOGIN_TEXTS.unavailable);
    } finally {
      setBusy(false);
    }
  }
  return <main className="shell"><section className="card auth-card"><span className="eyebrow">KÜCHE</span><h1>Anmelden</h1>
    <form onSubmit={signIn}>
      <label htmlFor="kitchen-auth-email">E-Mail</label>
      <input id="kitchen-auth-email" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)} />
      <label htmlFor="kitchen-auth-password">Passwort</label>
      <input id="kitchen-auth-password" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} />
      <button disabled={busy}>{busy ? 'Bitte warten …' : 'Anmelden'}</button>
    </form>
    {(message || notice) && <small role="alert">{message || notice}</small>}
  </section></main>;
}

// The open tab, kept in the address hash (kitchenHostModel.ts): a reload or the return from PassPRNT (its back URL is this
// address) opens the same tab; without a hash the kitchen board.
function useKitchenTab(): [KitchenTab, (tab: KitchenTab) => void] {
  const [tab, setTab] = useState<KitchenTab>(() => kitchenTabFromHash(typeof window === 'undefined' ? '' : window.location.hash));
  useEffect(() => {
    const follow = () => setTab(kitchenTabFromHash(window.location.hash));
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  function open(next: KitchenTab) {
    setTab(next);
    try {
      const url = new URL(window.location.href);
      url.hash = kitchenTabHash(next);
      window.history.replaceState(window.history.state, '', url.toString());
    } catch { /* the tab still opens; only a reload would fall back to the board */ }
  }
  return [tab, open];
}

function Board({ access, onSignOut }: { access: Access; onSignOut: () => void }) {
  const db = supabase as any;
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [tab, setTab] = useKitchenTab();
  // An order opened from the Übersicht ("Jetzt zu tun"): Bestellungen selects it (a new object each time, as in App.tsx).
  const [focusOrder, setFocusOrder] = useState<{ id: string } | null>(null);
  const allowed: View[] = [...KITCHEN_TAB_VIEWS];
  // Links inside the pages lead only to the kitchen tabs; anything else does not exist on this host.
  const navigate = (view: View) => { if (isKitchenTab(view)) { setFocusOrder(null); setTab(view); } };
  const openOrder = (orderId: string) => { setFocusOrder({ id: orderId }); setTab('orders'); };
  const ignore = () => {};
  // The alarm for new orders, as on the admin's kitchen page: it rings until an order is accepted (here on the board or
  // on another device). The kitchen marks no deliveries as seen. Besides the sound, a new order shows a big banner over
  // whichever tab is open (tap: open it under Bestellungen) and the title blinks while the browser tab is in the background.
  const alerts = useNewOrderAlerts({ db, tenantId: access.tenantId, enabled: true, watchNewOrders: true, watchDeliveries: false, blinkTitle: true });
  // HACCP (docs/HACCP_TEMPERATUREN.md): at opening and at closing a dialog over every tab asks for the temperatures until
  // they are entered (HaccpReminder); the tab Temperaturen shares the same day data. While a dialog of that tab is open
  // the reminder waits.
  const haccp = useHaccpDay(db, access.tenantId);
  // The red count on Bestellungen: the new orders waiting for acceptance, as in the admin's navigation.
  const newOrders = alerts.pendingOrders.length;
  const [haccpDialog, setHaccpDialog] = useState(false);
  // The Vorführ-Modus strip (docs/VORFUEHRMODUS.md) over every tab while it is on; the boards read masked data anyway.
  const demo = useDemoMode(db, access.tenantId);
  return <div className="kitchen-host" data-density="betrieb" data-tab={tab}>
    <header className="kitchen-host-bar" data-contrast="high">
      <strong className="kitchen-host-name">{access.tenantName} · Küche</strong>
      <DemoModeChip mode={demo.mode} />
      <nav className="kitchen-host-tabs" aria-label="Bereiche">
        {KITCHEN_TABS.map(t => <button key={t.view} type="button" className={`kitchen-tab${t.view === tab ? ' active' : ''}`}
          aria-current={t.view === tab ? 'page' : undefined} onClick={() => navigate(t.view)}>
          <span>{t.label}</span>
          {t.view === 'orders' && newOrders > 0 && <span className="nav-badge nav-badge-alarm"><span className="sr-only">, </span>{newOrders}<span className="sr-only"> neu</span></span>}
        </button>)}
      </nav>
      <div className="kitchen-host-actions">
        <NewOrderAlertBar alerts={alerts} view="kitchen" showPrices={false} />
        <button type="button" className="kitchen-host-signout" onClick={() => setConfirmSignOut(true)}>Abmelden</button>
      </div>
    </header>
    <div className="kitchen-host-body">
      <main className="kitchen-host-main">
        <DemoModeBanner mode={demo.mode} />
        {tab === 'overview' && <Overview tenantId={access.tenantId} role="kitchen" allowed={allowed} tenantActive={access.tenantActive} userEmail={access.userEmail}
          legal={null} kitchenBoardOnly onNavigate={navigate} onOpenOrder={openOrder} onOpenFoodInfo={ignore} onOpenHelloCash={ignore} onOpenDocuments={ignore} />}
        {tab === 'orders' && <Operations tenantId={access.tenantId} mode="orders" role="kitchen" focusOrder={focusOrder} />}
        {tab === 'theke' && <Counter tenantId={access.tenantId} role="kitchen" />}
        {tab === 'haccp' && <HaccpPage db={db} tenantId={access.tenantId} role="kitchen" tenantName={access.tenantName} haccp={haccp} onDialog={setHaccpDialog} />}
        {tab === 'timeClock' && <TimeClockTerminal db={db} tenantId={access.tenantId} />}
        {tab === 'kitchen' && <>
          <Operations tenantId={access.tenantId} mode="kitchen" role="kitchen" />
          <KitchenAlertSettings tenantId={access.tenantId} />
        </>}
      </main>
    </div>
    <NewOrderOverlay alerts={alerts} onOpenOrder={openOrder} />
    <HaccpReminder db={db} tenantId={access.tenantId} haccp={haccp} paused={haccpDialog} />
    <Sheet open={confirmSignOut} onClose={() => setConfirmSignOut(false)} title="Wirklich abmelden?"
      footer={<><Button variant="secondary" onClick={() => setConfirmSignOut(false)}>Abbrechen</Button>
        <Button variant="danger" onClick={() => { setConfirmSignOut(false); onSignOut(); }}>Abmelden</Button></>}>
      <p>Danach ist auf diesem Tablet eine neue Anmeldung nötig.</p>
    </Sheet>
  </div>;
}

export default function KitchenApp() {
  const db = supabase as any;
  const [userId, setUserId] = useState<string | null | undefined>(undefined);
  const [access, setAccess] = useState<Access | null>(null);
  const [notice, setNotice] = useState('');
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!supabase) return;
    void supabase.auth.getUser().then(({ data }) => setUserId(data.user?.id ?? null));
    const { data } = supabase.auth.onAuthStateChange((_event, session) => setUserId(session?.user?.id ?? null));
    return () => data.subscription.unsubscribe();
  }, []);
  useEffect(() => {
    setAccess(null);
    setLoadError(false);
    if (!userId) return;
    let live = true;
    void loadAccess(db).catch(() => 'error' as const).then(async result => {
      if (!live) return;
      if (result === 'error') { setLoadError(true); return; }
      if (result !== 'refused') { setNotice(''); setAccess(result); return; }
      // Not a kitchen account: signed out again, nothing of a business loads.
      setNotice(KITCHEN_LOGIN_TEXTS.refused);
      await supabase?.auth.signOut();
    });
    return () => { live = false; };
  }, [userId, attempt]);
  async function signOut() {
    clearThekeCatalogs();
    await supabase?.auth.signOut();
    setAccess(null);
    setUserId(null);
  }
  if (!supabase) return <main className="shell"><section className="card"><h1>Küche ist bereit.</h1></section></main>;
  if (userId && loadError) return <main className="shell"><section className="card"><span className="eyebrow">KÜCHE</span><h1>Keine Verbindung.</h1>
    <p>Die Küche konnte gerade nicht geladen werden. Die Anmeldung bleibt bestehen.</p>
    <Button onClick={() => setAttempt(n => n + 1)}>Erneut versuchen</Button></section></main>;
  if (userId === undefined || (userId && !access)) return <main className="shell"><section className="card"><span className="eyebrow">KÜCHE</span><h1>Lädt …</h1></section></main>;
  if (!userId || !access) return <Login notice={notice} />;
  return <Board access={access} onSignOut={() => void signOut()} />;
}
