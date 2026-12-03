import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { supabase } from './main';
import Panel from './ui/Panel';
import Notice from './ui/Notice';
import StatusBadge from './ui/StatusBadge';
import Switch from './ui/Switch';
import Button from './ui/Button';
import Segmented from './ui/Segmented';
import Tabs, { tabPanelProps } from './ui/Tabs';
import KeyFigure from './ui/KeyFigure';
import Sheet from './ui/Sheet';
import ReceiptSettings from './ReceiptSettings';
import {
  BATCH_KINDS, BATCH_RESULTS, EVENT_KINDS, HELLOCASH_SCOPES, JOB_KINDS, JOB_STATUS, articleChoices, batchItemText, batchSummary, canPullArticle, canTakeOver,
  categoriesAndProducts, connectionBadge, count, deviationRows, formatRate, formatTime, jobCounts, productBadge, productFacts, resolveAllMessage, sortJobs, syncFigures,
  type Batch, type BatchResult, type CatalogView, type HelloCashState, type SyncEvent, type SyncJob,
} from './helloCashModel';

// HelloCash (docs/HELLOCASH.md): connection of the cash register, the sync status, the bulk actions ("Alles auf
// einmal": read and link, create what is missing) with their progress, matching of online products with HelloCash
// articles one by one, and the sync queue with its history. Uses the same admin Worker endpoints and member RPCs an
// API or AI client with a member token would call. The API token is sent once to the Worker, which keeps it in Vault;
// it is never shown again. Our admin is the master for online articles; HelloCash articles that are not linked
// (counter or kitchen only) are never changed, and nothing is overwritten in either direction without a decision.
type Filter = 'all' | 'open' | 'deviation';
const FILTERS = [{ value: 'all', label: 'Alle' }, { value: 'open', label: 'Nicht verknüpft' }, { value: 'deviation', label: 'Abweichungen' }] as const;
type Tab = 'sync' | 'articles' | 'receipts' | 'history' | 'connection';
const TABS: readonly { id: Tab; label: string }[] = [{ id: 'sync', label: 'Abgleich' }, { id: 'articles', label: 'Artikel' }, { id: 'receipts', label: 'Belege' }, { id: 'history', label: 'Verlauf' },
  { id: 'connection', label: 'Verbindung' }];
// A bulk action is worked off in small steps while the page is open (the scheduled run continues it otherwise).
const BULK_STEP = 8;
const IDLE_ROUNDS = 10;

async function call<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const { data } = await supabase!.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Bitte melde dich erneut an.');
  const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ ...body, source: 'admin_ui' }) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? 'HelloCash-Aktion fehlgeschlagen.');
  return payload as T;
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
type SyncRun = { reconcile?: { reconciled: number; failed: number; missing: number; deviations: number; drift: number }; jobs: { claimed: number }; checks: { checked: number; deviations: number } };

export default function HelloCashSettings({ tenantId, readOnly, onState }: { tenantId: string; readOnly: boolean; onState: (state: HelloCashState) => void }) {
  const db = supabase as any;
  const [state, setState] = useState<HelloCashState | null>(null);
  const [catalog, setCatalog] = useState<CatalogView | null>(null);
  const [jobs, setJobs] = useState<SyncJob[]>([]);
  const [events, setEvents] = useState<SyncEvent[]>([]);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [driving, setDriving] = useState(false);
  const [confirmCreate, setConfirmCreate] = useState(false);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [tab, setTab] = useState<Tab | null>(null);
  const panelId = useId();
  const [choice, setChoice] = useState<Record<string, string>>({});
  const alive = useRef(true);
  const drivingRef = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const applyState = useCallback((next: HelloCashState) => { setState(next); onState(next); }, [onState]);

  // Jobs and history, and the connection state with what needs a human and the sync status (the card follows it).
  const loadSync = useCallback(async () => {
    const [status, j, e] = await Promise.all([
      call<HelloCashState>('/api/hellocash/status', { tenantId }),
      // Article transfers only; receipts have their own area ("Belege").
      db.from('integration_jobs').select('id,kind,status,subject_id,payload,attempts,max_attempts,retry_safe,next_attempt_at,last_error_code,last_error,updated_at')
        .eq('tenant_id', tenantId).eq('provider', 'hellocash').not('kind', 'like', 'receipt.%').order('updated_at', { ascending: false }).limit(40),
      db.from('integration_sync_events').select('id,kind,outcome,subject_id,error_code,message,created_at')
        .eq('tenant_id', tenantId).eq('provider', 'hellocash').order('created_at', { ascending: false }).limit(15),
    ]);
    applyState(status);
    setJobs(j.data ?? []);
    setEvents(e.data ?? []);
  }, [db, tenantId, applyState]);

  const loadBatch = useCallback(async () => {
    const { data, error } = await db.rpc('integration_batch_v1', { p_tenant_id: tenantId, p_provider: 'hellocash' });
    if (error) throw new Error(error.message);
    if (alive.current) setBatch(data ?? null);
    return (data ?? null) as Batch | null;
  }, [db, tenantId]);

  const loadCatalog = useCallback(async () => { setCatalog(await call<CatalogView>('/api/hellocash/catalog', { tenantId })); }, [tenantId]);

  // Works off the open jobs of the latest bulk action step by step and shows the progress; waits while HelloCash asks
  // to (rate limit) and stops when nothing moves any more (e.g. disconnected), the scheduled run continues then.
  const drive = useCallback(async () => {
    if (drivingRef.current) return;
    drivingRef.current = true;
    setDriving(true);
    try {
      for (let idle = 0; alive.current && idle < IDLE_ROUNDS;) {
        const current = await loadBatch();
        const summary = batchSummary(current);
        if (summary.finished) break;
        const result = await call<SyncRun>('/api/hellocash/sync', { tenantId, limit: BULK_STEP });
        if (result.jobs.claimed) { idle = 0; continue; }
        idle++;
        const next = Math.min(...(current?.items ?? []).filter(i => i.status === 'pending').map(i => Date.parse(i.nextAttemptAt)));
        await pause(Math.min(Math.max(Number.isFinite(next) ? next - Date.now() : 3000, 1500), 30000));
      }
    } catch (error) {
      if (alive.current) setMessage(error instanceof Error ? error.message : 'HelloCash-Aktion fehlgeschlagen.');
    } finally {
      drivingRef.current = false;
      if (alive.current) {
        setDriving(false);
        await Promise.all([loadBatch(), loadCatalog(), loadSync()]).catch(() => null);
      }
    }
  }, [loadBatch, loadCatalog, loadSync, tenantId]);

  const load = useCallback(async () => {
    try {
      await loadSync();
      await loadCatalog();
      const latest = await loadBatch();
      if (latest && !batchSummary(latest).finished) void drive();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'HelloCash konnte nicht geladen werden.'); }
  }, [loadSync, loadCatalog, loadBatch, drive]);
  useEffect(() => { void load(); }, [load]);

  async function run(key: string, action: () => Promise<string | void>) {
    setBusy(key); setMessage('');
    try { const done = await action(); if (done) setMessage(done); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'HelloCash-Aktion fehlgeschlagen.'); }
    finally { setBusy(null); }
  }
  // Links and deviation decisions queue pushes; send them right away instead of waiting for the next scheduled run.
  async function refreshAfter(push: boolean) {
    if (push) await call('/api/hellocash/sync', { tenantId }).catch(() => null);
    await loadCatalog();
    await loadSync();
  }

  const connect = () => run('connect', async () => {
    applyState(await call<HelloCashState>('/api/hellocash/connect', { tenantId, token }));
    setToken('');
    await loadCatalog();
    await loadSync();
    setTab('sync');
    return 'HelloCash ist verbunden. Der Token ist sicher hinterlegt.';
  });
  const check = () => run('check', async () => { applyState(await call<HelloCashState>('/api/hellocash/check', { tenantId })); return 'Verbindung geprüft.'; });
  const disconnect = () => run('disconnect', async () => {
    applyState(await call<HelloCashState>('/api/hellocash/disconnect', { tenantId }));
    return 'HelloCash wurde getrennt. Der Token ist gelöscht; offene Übertragungen warten, bis wieder verbunden wird.';
  });
  const setTestMode = (testMode: boolean) => run('mode', async () => {
    const { error } = await db.rpc('set_hellocash_test_mode_v1', { p_tenant_id: tenantId, p_test_mode: testMode, p_source: 'admin_ui' });
    if (error) throw new Error(error.message);
    await loadSync();
    return testMode ? 'Testmodus ist eingeschaltet.' : 'Live-Betrieb ist eingeschaltet.';
  });
  const importCatalog = () => run('import', async () => {
    const next = await call<CatalogView>('/api/hellocash/import', { tenantId });
    setCatalog(next);
    await loadSync();
    return next.imported ? `Eingelesen: ${next.imported.articles} Artikel, ${next.imported.categories} Kategorien.` : 'Eingelesen.';
  });
  const startBulk = (kind: 'link' | 'create') => run(`bulk:${kind}`, async () => {
    const started = await call<{ categories: number; products: number; linkedCategories: number; imported?: { articles: number } }>('/api/hellocash/bulk', { tenantId, kind });
    setConfirmCreate(false);
    await loadBatch();
    void drive();
    if (kind === 'create') return `Gestartet: ${categoriesAndProducts(started.categories, started.products) || 'nichts'} für HelloCash.`;
    const linked = categoriesAndProducts(started.linkedCategories, started.products);
    return `${count(started.imported?.articles ?? 0, 'HelloCash-Artikel', 'HelloCash-Artikel')} eingelesen. ${linked ? `Verknüpft werden ${linked}.` : 'Nichts eindeutig zu verknüpfen; Vorschläge stehen im Artikel-Abgleich.'}`;
  });
  const retryFailed = () => run('bulk:retry', async () => {
    for (const item of batchSummary(batch).attention.filter(i => i.result === 'failed')) {
      const { error } = await db.rpc('retry_integration_job_v1', { p_tenant_id: tenantId, p_job_id: item.jobId, p_source: 'admin_ui' });
      if (error) throw new Error(error.message);
    }
    await loadBatch();
    void drive();
  });
  const link = (productId: string, direction: 'push' | 'pull') => run(`link:${productId}`, async () => {
    const externalId = choice[productId] ?? defaultChoice(productId);
    if (!externalId) throw new Error('Bitte zuerst einen HelloCash-Artikel wählen.');
    await call('/api/hellocash/link', { tenantId, productId, externalId, direction });
    await refreshAfter(direction === 'push');
    return direction === 'push' ? 'Verknüpft. Unser Stand wird an HelloCash übertragen.' : 'Verknüpft. Der Stand aus HelloCash wurde übernommen.';
  });
  const create = (productId: string) => run(`create:${productId}`, async () => {
    await call('/api/hellocash/create', { tenantId, productId });
    await refreshAfter(false);
    return 'Artikel in HelloCash angelegt und verknüpft. Bitte den Preis im Haus an der Kasse prüfen.';
  });
  const unlink = (productId: string) => run(`unlink:${productId}`, async () => {
    await call('/api/hellocash/unlink', { tenantId, productId });
    await refreshAfter(false);
    return 'Verknüpfung gelöst. Der HelloCash-Artikel bleibt unverändert.';
  });
  const resolve = (productId: string, resolution: 'push' | 'pull') => run(`resolve:${productId}`, async () => {
    const { error } = await db.rpc('resolve_hellocash_deviation_v1', { p_tenant_id: tenantId, p_product_id: productId, p_resolution: resolution, p_source: 'admin_ui' });
    if (error) throw new Error(error.message);
    await refreshAfter(resolution === 'push');
    return resolution === 'push' ? 'Unser Stand wird an HelloCash übertragen.' : 'Der Stand aus HelloCash wurde übernommen.';
  });
  const resolveAll = (resolution: 'push' | 'pull') => run(`resolve-all:${resolution}`, async () => {
    const { data, error } = await db.rpc('resolve_hellocash_deviations_v1', { p_tenant_id: tenantId, p_resolution: resolution, p_source: 'admin_ui' });
    if (error) throw new Error(error.message);
    await refreshAfter(resolution === 'push');
    return resolveAllMessage(resolution, data);
  });
  const linkCategory = (categoryId: string, value: string) => run(`category:${categoryId}`, async () => {
    await call('/api/hellocash/category', value === 'new' ? { tenantId, categoryId, create: true } : { tenantId, categoryId, externalId: value });
    await refreshAfter(true);
    return 'Kategorie verknüpft.';
  });
  const syncNow = (reconcile: boolean) => run(reconcile ? 'reconcile' : 'sync', async () => {
    const result = await call<SyncRun>('/api/hellocash/sync', { tenantId, check: reconcile });
    await refreshAfter(false);
    if (!reconcile) return `${result.jobs.claimed} Aufträge bearbeitet.`;
    if (result.reconcile?.failed) return 'HelloCash konnte gerade nicht gelesen werden. Der nächste Abgleich versucht es erneut.';
    const r = result.reconcile, deviations = (r?.deviations ?? 0) + result.checks.deviations;
    return [`Mit HelloCash verglichen: ${count(result.checks.checked, 'Artikel', 'Artikel')} geprüft`, deviations && count(deviations, 'Abweichung', 'Abweichungen'),
      r?.missing && `${count(r.missing, 'Artikel fehlt', 'Artikel fehlen')} in HelloCash`, r?.drift && `${count(r.drift, 'Änderung wird', 'Änderungen werden')} übertragen`]
      .filter(Boolean).join(', ') + '.';
  });
  const jobAction = (job: SyncJob, action: 'retry' | 'cancel') => run(`job:${job.id}`, async () => {
    const { error } = await db.rpc(action === 'retry' ? 'retry_integration_job_v1' : 'cancel_integration_job_v1', { p_tenant_id: tenantId, p_job_id: job.id, p_source: 'admin_ui' });
    if (error) throw new Error(error.message);
    if (action === 'retry') await call('/api/hellocash/sync', { tenantId }).catch(() => null);
    await loadSync();
  });

  function defaultChoice(productId: string) {
    const product = catalog?.products.find(p => p.id === productId);
    return product?.match?.status === 'proposal' ? product.match.externalId ?? '' : '';
  }
  const productName = useMemo(() => new Map((catalog?.products ?? []).map(p => [p.id, p.name])), [catalog]);
  const categoryName = useMemo(() => new Map((catalog?.categories ?? []).map(c => [c.id, c.name])), [catalog]);
  // A linked row shows the name HelloCash held at the last sync (baseline); the import snapshot may be older.
  const articleName = (id: string | undefined) => catalog?.articles.find(a => String(a.id) === id)?.name ?? (id ? `Artikel ${id}` : '');

  const badge = connectionBadge(state);
  const connected = Boolean(state?.connected);
  const locked = readOnly || busy !== null;
  const counts = jobCounts(jobs);
  const products = (catalog?.products ?? []).filter(p => filter === 'all' || (filter === 'open' ? !p.mapping : p.mapping?.syncStatus === 'deviation'));
  const deviating = (catalog?.products ?? []).filter(p => p.mapping?.syncStatus === 'deviation');
  const linkReviews = deviating.filter(p => p.mapping?.deviation?.origin === 'link').length;
  const sync = state?.sync ?? null;
  const missingCategories = catalog ? catalog.categories.filter(c => !c.mapping).length : sync?.unlinkedCategories ?? 0;
  const missingProducts = catalog ? catalog.products.filter(p => !p.mapping).length : sync?.unlinkedProducts ?? 0;
  const progress = batchSummary(batch);
  const subjectName = (type: string, id: string | null) => (id && (type === 'category' ? categoryName.get(id) : productName.get(id))) || 'Gelöschter Eintrag';
  const current: Tab = !state?.companyId ? 'connection' : tab ?? (state.status === 'error' ? 'connection' : 'sync');

  const connectionPanel = <Panel className="settings-card" title="Verbindung" description="Der API-Token gehört zu einer Kasse in HelloCash. Er wird nur einmal eingetragen, sicher hinterlegt und nie wieder angezeigt."
    actions={<StatusBadge tone={badge.tone} dot>{badge.label}</StatusBadge>}>
    {connected && <Notice tone={state!.testMode ? 'warn' : 'ok'} title={state!.testMode ? 'Testmodus' : 'Live-Betrieb'} className="hellocash-mode"
      action={<Switch label="Testmodus" checked={state!.testMode} disabled={locked} onChange={e => void setTestMode(e.target.checked)} />}>
      {state!.testMode ? 'Belege aus Online-Bestellungen werden nur als Testbelege gebucht (Bereich „Belege“). Artikel-Änderungen gehen schon jetzt an die echte Artikelliste.'
        : 'Belege aus Online-Bestellungen werden echt und signiert gebucht, sobald die Plattform Live-Belege freigibt (Bereich „Belege“).'}
    </Notice>}
    {state?.companyId && <p className="hellocash-company">HelloCash-Firma <strong>{state.companyName ?? '–'}</strong> (ID {state.companyId}) · geprüft {formatTime(state.verifiedAt)}</p>}
    {state?.status === 'error' && <Notice tone="danger" title="Token abgelehnt.">HelloCash nimmt den hinterlegten Token nicht mehr an (ersetzt oder gelöscht). Bitte einen neuen Token erzeugen und unten eintragen. Bis dahin warten alle Übertragungen.</Notice>}
    {connected && state!.missingScopes.length > 0 && <Notice tone="warn" title="Berechtigungen fehlen:">{state!.missingScopes.join(', ')}. Bitte in HelloCash einen Token mit allen unten genannten Berechtigungen erzeugen und hier neu speichern.</Notice>}
    <ol className="hellocash-steps">
      <li>Im HelloCash-Backoffice prüfen, dass der Tarif <strong>Premium</strong> oder <strong>Gastro</strong> ist (nur dort gibt es die API).</li>
      <li>Vorher klären, ob schon ein anderes Programm per API verbunden ist: Ein neuer Token ersetzt den alten.</li>
      <li><strong>Einstellungen → Allgemein → helloCash API</strong>: Token erzeugen mit diesen Berechtigungen: <code>{HELLOCASH_SCOPES.join(', ')}</code> (optional <code>exports:read</code>).</li>
      <li>Den Token nur hier einfügen, nirgends sonst hinschicken. Dann „Prüfen und speichern“. Neue Verbindungen starten im Testmodus.</li>
    </ol>
    <div className="form-grid">
      <label className="span-2">API-Token<input type="password" value={token} disabled={locked} autoComplete="new-password" spellCheck={false}
        placeholder={state?.companyId ? 'hinterlegt, zum Ersetzen neu eintragen' : 'Token aus HelloCash einfügen'} onChange={e => setToken(e.target.value)} /></label>
    </div>
    <div className="settings-actions">
      <span />
      {state?.companyId && <Button variant="danger" disabled={locked} onClick={() => void disconnect()}>Trennen</Button>}
      {state?.companyId && <Button variant="secondary" busy={busy === 'check'} disabled={locked} onClick={() => void check()}>Verbindung prüfen</Button>}
      <Button busy={busy === 'connect'} disabled={locked || token.trim().length < 20} onClick={() => void connect()}>Prüfen und speichern</Button>
    </div>
  </Panel>;

  const syncPanels = <>
    <Panel className="settings-card" title="Stand" description="Unser Admin bestimmt die Online-Artikel. Änderungen gehen automatisch an HelloCash, und HelloCash wird alle 15 Minuten gelesen und mit dem Admin verglichen. Überschrieben wird nichts, ohne dass du entscheidest."
      actions={<Button variant="secondary" busy={busy === 'reconcile'} disabled={locked || !connected} onClick={() => void syncNow(true)}>Jetzt abgleichen</Button>}>
      {sync ? <div className="hellocash-figures">{syncFigures(sync).map(f => <KeyFigure key={f.key} label={f.label} value={f.value} hint={f.hint} tone={f.tone} />)}</div>
        : <p className="hellocash-meta">Wird geladen …</p>}
      <p className="hellocash-meta">{sync?.reconcile?.at
        ? `Zuletzt mit HelloCash verglichen: ${formatTime(sync.reconcile.at)}${sync.reconcile.articles !== undefined ? `, ${sync.reconcile.articles} Artikel in HelloCash` : ''}. Zuletzt übertragen: ${formatTime(sync.lastPushAt)}.`
        : 'Noch nicht mit HelloCash verglichen.'}</p>
      {state && state.background === false && connected && <Notice tone="warn" title="Automatischer Abgleich ist noch aus.">Er wird von der Plattform eingeschaltet. Bis dahin werden Änderungen übertragen, solange diese Seite offen ist, und „Jetzt abgleichen“ vergleicht von Hand.</Notice>}
      {deviating.length > 0 && <Notice tone="danger" title={`${deviating.length} ${deviating.length === 1 ? 'Artikel wartet' : 'Artikel warten'} auf deine Entscheidung.`}
        action={<>
          <Button size="sm" busy={busy === 'resolve-all:push'} disabled={locked} onClick={() => void resolveAll('push')}>Alle: unseren Stand übertragen</Button>
          <Button size="sm" variant="secondary" busy={busy === 'resolve-all:pull'} disabled={locked} onClick={() => void resolveAll('pull')}>Alle: HelloCash übernehmen</Button>
          <Button size="sm" variant="ghost" onClick={() => { setFilter('deviation'); setTab('articles'); }}>Einzeln ansehen</Button>
        </>}>
        {linkReviews ? `${linkReviews} davon beim Verknüpfen: Name, Preis, Steuersatz oder Kategorie stimmen nicht mit dem Admin überein. ` : ''}Bis du entscheidest, wird nichts überschrieben.
      </Notice>}
      {sync && (sync.failed > 0 || sync.failedJobs > 0) && <Notice tone="danger" title="Übertragungen sind fehlgeschlagen."
        action={<Button size="sm" variant="ghost" onClick={() => setTab('history')}>Im Verlauf ansehen</Button>}>Der Grund steht im Verlauf; dort lassen sie sich erneut versuchen oder verwerfen.</Notice>}
    </Panel>

    <Panel className="settings-card" title="Alles auf einmal" description="Für den Start oder wenn viel fehlt: alle Artikel in einem Schritt statt Produkt für Produkt. Fortschritt und Ergebnis stehen darunter.">
      <div className="hellocash-bulk">
        <div className="hellocash-bulk-action">
          <div><strong>Einlesen und automatisch verknüpfen</strong>
            <p>Liest alle Artikel und Kategorien aus HelloCash (ändert dort nichts). Gleiche Artikelnummer oder EAN und gleichnamige Kategorien werden verknüpft. Weichen Name, Preis, Steuersatz oder Kategorie ab, entscheidest du. Treffer nur nach Name bleiben Vorschläge im Artikel-Abgleich.</p></div>
          <Button variant="secondary" busy={busy === 'bulk:link'} disabled={locked || !connected || driving} onClick={() => void startBulk('link')}>Einlesen und verknüpfen</Button>
        </div>
        <div className="hellocash-bulk-action">
          <div><strong>Fehlende in HelloCash anlegen</strong>
            <p>{missingCategories || missingProducts
              ? `Legt ${categoriesAndProducts(missingCategories, missingProducts)} ohne Verknüpfung in HelloCash an und verknüpft sie. Was es dort schon mit gleicher Artikelnummer oder EAN gibt, wird verknüpft statt doppelt angelegt.`
              : 'Alle Kategorien und Produkte sind mit HelloCash verknüpft.'}</p></div>
          <Button busy={busy === 'bulk:create'} disabled={locked || !connected || driving || !(missingCategories || missingProducts)} onClick={() => setConfirmCreate(true)}>Fehlende anlegen …</Button>
        </div>
      </div>
      {batch && <section className="hellocash-batch" aria-live="polite" aria-label="Letzte Aktion">
        <div className="hellocash-batch-head">
          <div><strong>{BATCH_KINDS[batch.kind] ?? batch.kind}</strong><small>gestartet {formatTime(batch.createdAt)}</small></div>
          <StatusBadge tone={progress.finished ? (progress.counts.failed ? 'danger' : 'ok') : 'warn'} dot>{progress.finished ? 'Fertig' : progress.waiting ? 'Wartet auf HelloCash' : driving ? 'Läuft' : 'Offen'}</StatusBadge>
        </div>
        <div className="hellocash-progress" role="progressbar" aria-label="Fortschritt" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
          <span style={{ width: `${progress.percent}%` }} />
        </div>
        <p className="hellocash-meta">{progress.done} von {progress.total} erledigt
          {progress.waiting ? ' · HelloCash bremst gerade, es geht gleich weiter' : ''}
          {!progress.finished && !driving ? state?.background ? ' · läuft im Hintergrund weiter' : ' · läuft weiter, solange diese Seite offen ist' : ''}</p>
        <ul className="hellocash-results">
          {(Object.keys(BATCH_RESULTS) as BatchResult[]).filter(r => progress.counts[r] > 0).map(r =>
            <li key={r}><StatusBadge tone={BATCH_RESULTS[r].tone}>{progress.counts[r]} {BATCH_RESULTS[r].label}</StatusBadge></li>)}
        </ul>
        {progress.attention.length > 0 && <ul className="hellocash-batch-list">
          {progress.attention.slice(0, 30).map(item => <li key={item.jobId}>
            <strong>{subjectName(item.subjectType, item.subjectId)}</strong>
            <StatusBadge tone={BATCH_RESULTS[item.result].tone}>{BATCH_RESULTS[item.result].label}</StatusBadge>
            <span>{batchItemText(item)}</span>
          </li>)}
          {progress.attention.length > 30 && <li><span>… und {progress.attention.length - 30} weitere im Artikel-Abgleich.</span></li>}
        </ul>}
        {(progress.counts.review > 0 || progress.counts.unclear > 0 || progress.counts.failed > 0) && <div className="hellocash-actions">
          {progress.counts.failed > 0 && <Button size="sm" variant="secondary" busy={busy === 'bulk:retry'} disabled={locked || driving} onClick={() => void retryFailed()}>Fehlgeschlagene erneut versuchen</Button>}
          {(progress.counts.review > 0 || progress.counts.unclear > 0) && <Button size="sm" variant="ghost" onClick={() => { setFilter(progress.counts.review ? 'deviation' : 'open'); setTab('articles'); }}>Im Artikel-Abgleich entscheiden</Button>}
        </div>}
      </section>}
    </Panel>

    <Sheet open={confirmCreate} onClose={() => setConfirmCreate(false)} title="Fehlende in HelloCash anlegen?"
      footer={<><Button variant="secondary" onClick={() => setConfirmCreate(false)}>Abbrechen</Button>
        <Button busy={busy === 'bulk:create'} disabled={locked} onClick={() => void startBulk('create')}>Jetzt anlegen</Button></>}>
      <p>Angelegt werden <strong>{categoriesAndProducts(missingCategories, missingProducts)}</strong> mit Name, Artikelnummer, EAN, Außer-Haus-Preis und -Steuersatz aus dem Admin.</p>
      <ul className="hellocash-confirm">
        <li>Artikel kennen in HelloCash keinen Testmodus: Sie stehen sofort in der echten Artikelliste der Kasse.</li>
        <li>Der Preis im Haus startet wie online. Bitte danach an der Kasse prüfen, ob er im Haus anders sein soll.</li>
        <li>Gibt es einen Artikel schon (gleiche Artikelnummer oder EAN), wird er verknüpft statt doppelt angelegt. Gleichnamige Artikel bleiben für dich zum Zuordnen.</li>
      </ul>
    </Sheet>
  </>;

  const articlePanel = (connected || (catalog?.products ?? []).some(p => p.mapping)) && catalog ? <Panel className="settings-card" title="Artikel abgleichen"
    description="Unser Admin bestimmt die Online-Artikel: Name, Außer-Haus-Preis und -Steuersatz, Kategorie und aktiv gehen an HelloCash. Der Preis im Haus und alle Artikel, die nur an der Kasse vorkommen, bleiben unverändert."
    actions={<Button variant="secondary" busy={busy === 'import'} disabled={locked || !connected} onClick={() => void importCatalog()}>{catalog.importedAt ? 'Neu einlesen' : 'Artikel aus HelloCash einlesen'}</Button>}>
    <p className="hellocash-meta">{catalog.importedAt ? `Zuletzt eingelesen ${formatTime(catalog.importedAt)}: ${catalog.articles.length} Artikel, ${catalog.remoteCategories.length} Kategorien. ${catalog.counterOnlyCount} Artikel gehören zu keinem Online-Produkt und bleiben unverändert (Kasse, Küche).`
      : 'Noch nicht eingelesen. Das Einlesen liest nur und ändert nichts in HelloCash; danach schlägt der Admin Zuordnungen vor (Artikelnummer, EAN, Name), und du bestätigst sie.'}</p>
    {catalog.missingTaxRates.length > 0 && <Notice tone="warn" title="Steuersatz fehlt in HelloCash:">{catalog.missingTaxRates.map(formatRate).join(', ')}. Artikel mit diesem Satz können nicht übertragen werden, bis er in HelloCash aktiv ist. Steuerfragen bitte mit der Steuerberatung klären.</Notice>}

    <h3>Kategorien</h3>
    <div className="hellocash-rows">
      {catalog.categories.map(category => {
        const linked = category.mapping?.externalId ?? (category.match?.status === 'proposal' ? category.match.externalId : '') ?? '';
        const value = choice[`category:${category.id}`] ?? linked;
        const job = !category.mapping ? category.bulkJob : null;
        return <div className="hellocash-row" key={category.id}>
          <div><strong>{category.name}</strong><small>{category.mapping ? `Verknüpft mit „${category.mapping.externalName ?? category.mapping.externalId}“`
            : job ? job.status === 'failed' ? `Anlegen fehlgeschlagen${job.error ? `: ${job.error}` : ''}` : 'Wird in HelloCash angelegt …'
            : category.match?.status === 'proposal' ? 'Vorschlag nach Name' : 'Nicht verknüpft'}</small></div>
          <select aria-label={`HelloCash-Kategorie für ${category.name}`} value={value} disabled={locked || !connected} onChange={e => setChoice(c => ({ ...c, [`category:${category.id}`]: e.target.value }))}>
            {!category.mapping && <option value="" disabled>Nicht verknüpft</option>}
            <option value="new">Neu in HelloCash anlegen</option>
            {category.mapping && !catalog.remoteCategories.some(c => String(c.id) === category.mapping!.externalId)
              && <option value={category.mapping.externalId}>{category.mapping.externalName ?? `Kategorie ${category.mapping.externalId}`}</option>}
            {catalog.remoteCategories.map(c => <option key={c.id} value={String(c.id)}>{c.name}{c.status === 'inactive' ? ' (inaktiv)' : ''}</option>)}
          </select>
          <Button variant="secondary" size="sm" busy={busy === `category:${category.id}`} disabled={locked || !connected || !value || value === category.mapping?.externalId}
            onClick={() => void linkCategory(category.id, value)}>Übernehmen</Button>
        </div>;
      })}
    </div>

    <div className="hellocash-products-head"><h3>Produkte</h3><Segmented label="Produkte filtern" options={FILTERS} value={filter} onChange={setFilter} /></div>
    {deviating.length > 0 && <Notice tone="danger" title={`${deviating.length} ${deviating.length === 1 ? 'Artikel weicht' : 'Artikel weichen'} von HelloCash ab.`}>Es wird nichts überschrieben, bis du entscheidest, welcher Stand gilt.</Notice>}
    <div className="hellocash-rows">
      {products.map(product => {
        const mapping = product.mapping;
        const rowBadge = productBadge(product);
        const choices = articleChoices(catalog, product.id);
        const value = choice[product.id] ?? defaultChoice(product.id);
        const rows = deviationRows(product, catalog);
        const job = !mapping ? product.bulkJob : null;
        return <div className={`hellocash-product${mapping?.syncStatus === 'deviation' ? ' deviation' : ''}`} key={product.id}>
          <div className="hellocash-row">
            <div><strong>{product.name}</strong><small>{productFacts(product)}</small></div>
            {mapping ? <div><span>{mapping.baseline?.name ?? articleName(mapping.externalId)}</span><small>HelloCash-ID {mapping.externalId}{mapping.lastError ? ` · ${mapping.lastError}` : ''}</small></div>
              : <div><select aria-label={`HelloCash-Artikel für ${product.name}`} value={value} disabled={locked || !connected} onChange={e => setChoice(c => ({ ...c, [product.id]: e.target.value }))}>
                <option value="">{choices.length ? 'HelloCash-Artikel wählen …' : 'Keine freien Artikel eingelesen'}</option>
                {choices.map(a => <option key={a.id} value={String(a.id)}>{a.name}{a.code ? ` (Nr. ${a.code})` : ''} · {a.grossSellingPrice.toFixed(2).replace('.', ',')} €{a.status === 'inactive' ? ' · inaktiv' : ''}</option>)}
              </select>{job?.status === 'failed' && job.error && <small>{job.error}</small>}</div>}
            <StatusBadge tone={rowBadge.tone}>{rowBadge.label}</StatusBadge>
          </div>
          {rows.length > 0 && <>
            {mapping?.deviation?.origin === 'link' && <p className="hellocash-meta">Beim Verknüpfen gefunden: Diese Werte stimmen in HelloCash nicht mit dem Admin überein.</p>}
            {mapping?.deviation?.origin === 'inactive' && <p className="hellocash-meta">In HelloCash inaktiv: Der Artikel wird nicht automatisch wieder aktiviert. „Unseren Stand übertragen“ schaltet ihn an der Kasse wieder aktiv.</p>}
            <table className="hellocash-diff"><thead><tr><th>Feld</th><th>Unser Stand</th><th>HelloCash</th></tr></thead>
              <tbody>{rows.map(r => <tr key={r.field}><td>{r.label}</td><td>{r.ours}</td><td>{r.hellocash}</td></tr>)}</tbody></table>
          </>}
          <div className="hellocash-actions">
            {mapping?.syncStatus === 'deviation' && <>
              <Button size="sm" busy={busy === `resolve:${product.id}`} disabled={locked} onClick={() => void resolve(product.id, 'push')}>Unseren Stand übertragen</Button>
              {canTakeOver(mapping) && <Button size="sm" variant="secondary" disabled={locked} onClick={() => void resolve(product.id, 'pull')}>HelloCash-Stand übernehmen</Button>}
            </>}
            {mapping && <Button size="sm" variant="ghost" busy={busy === `unlink:${product.id}`} disabled={locked} onClick={() => void unlink(product.id)}>Verknüpfung lösen</Button>}
            {!mapping && <>
              <Button size="sm" busy={busy === `link:${product.id}`} disabled={locked || !connected || !value} onClick={() => void link(product.id, 'push')}>Verknüpfen, unseren Stand übertragen</Button>
              <Button size="sm" variant="secondary" disabled={locked || !connected || !canPullArticle(catalog, value)} onClick={() => void link(product.id, 'pull')}>Verknüpfen, HelloCash übernehmen</Button>
              <Button size="sm" variant="ghost" busy={busy === `create:${product.id}`} disabled={locked || !connected || (job !== null && job !== undefined && job.status !== 'failed')}
                onClick={() => void create(product.id)}>In HelloCash anlegen</Button>
            </>}
          </div>
        </div>;
      })}
      {!products.length && <p className="hellocash-meta">Keine Produkte in dieser Ansicht.</p>}
    </div>
  </Panel> : <p className="hellocash-meta">{catalog ? 'Erst verbinden, dann abgleichen.' : 'Wird geladen …'}</p>;

  const historyPanel = <Panel className="settings-card" title="Übertragung und Verlauf"
    description="Änderungen an verknüpften Produkten werden im Hintergrund übertragen; Bestellungen und das Speichern warten nie auf HelloCash. Fehlgeschlagene Übertragungen werden automatisch wiederholt."
    actions={<Button busy={busy === 'sync'} disabled={locked || !connected} onClick={() => void syncNow(false)}>Jetzt übertragen</Button>}>
    <ul className="hellocash-counts">
      <li><strong>{counts.waiting}</strong> warten</li>
      <li><strong>{counts.held}</strong> warten auf Entscheidung</li>
      <li><strong>{counts.failed}</strong> fehlgeschlagen</li>
    </ul>
    <div className="hellocash-rows">
      {sortJobs(jobs).slice(0, 15).map(job => {
        const status = JOB_STATUS[job.status] ?? { label: job.status, tone: 'neutral' as const };
        const subject = (job.kind === 'category.create' ? categoryName.get(job.subject_id ?? '') : productName.get(job.subject_id ?? ''))
          ?? (typeof job.payload?.name === 'string' ? job.payload.name : job.kind === 'category.create' ? 'Kategorie' : 'Produkt');
        return <div className="hellocash-row" key={job.id}>
          <div><strong>{JOB_KINDS[job.kind] ?? job.kind}: {subject}</strong>
            <small>{formatTime(job.updated_at)} · Versuch {job.attempts}/{job.max_attempts}{job.last_error && !['succeeded', 'cancelled'].includes(job.status) ? ` · ${job.last_error}` : ''}{job.status === 'pending' && job.attempts > 0 ? ` · nächster Versuch ${formatTime(job.next_attempt_at)}` : ''}</small></div>
          <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
          <div className="hellocash-actions">
            {job.status === 'failed' && job.retry_safe && <Button size="sm" variant="secondary" busy={busy === `job:${job.id}`} disabled={locked} onClick={() => void jobAction(job, 'retry')}>Erneut versuchen</Button>}
            {(job.status === 'failed' || job.status === 'held') && <Button size="sm" variant="ghost" disabled={locked} onClick={() => void jobAction(job, 'cancel')}>Verwerfen</Button>}
          </div>
        </div>;
      })}
      {!jobs.length && <p className="hellocash-meta">Noch keine Übertragungen.</p>}
    </div>
    <h3>Verlauf</h3>
    <ul className="hellocash-history">
      {events.map(e => <li key={e.id}><span>{formatTime(e.created_at)}</span> <strong>{EVENT_KINDS[e.kind] ?? e.kind}</strong>{e.subject_id && (productName.get(e.subject_id) ?? categoryName.get(e.subject_id)) ? ` · ${productName.get(e.subject_id) ?? categoryName.get(e.subject_id)}` : ''}{e.message ? ` · ${e.message}` : ''}</li>)}
      {!events.length && <li>Noch keine Einträge.</li>}
    </ul>
  </Panel>;

  return <div className="hellocash">
    {message && <Notice tone="info">{message}</Notice>}
    {state?.companyId && <Tabs label="HelloCash" panelId={panelId} value={current} onChange={setTab}
      tabs={TABS.map(t => ({ ...t, count: t.id === 'articles' && deviating.length ? deviating.length : null }))} />}
    <div {...(state?.companyId ? tabPanelProps(panelId, current) : {})}>
      {current === 'sync' && syncPanels}
      {current === 'articles' && articlePanel}
      {current === 'receipts' && <ReceiptSettings tenantId={tenantId} state={state} readOnly={readOnly} onChanged={loadSync} />}
      {current === 'history' && historyPanel}
      {current === 'connection' && connectionPanel}
    </div>
  </div>;
}
