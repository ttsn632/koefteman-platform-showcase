import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { supabase } from './main';
import {
  NEWSLETTER_LABELS, consentEventText, loadConsentEvents, loadSubscribers, setNewsletterEnabled, subscriberMeta, unsubscribeSubscriber,
  type ConsentEvent, type NewsletterStatus, type Subscriber, type SubscriberList,
} from './customerModel';
import Panel from './ui/Panel';
import Switch from './ui/Switch';
import KeyFigure from './ui/KeyFigure';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Segmented from './ui/Segmented';
import StatusBadge from './ui/StatusBadge';
import PageHeader from './ui/PageHeader';
import Tabs, { tabPanelProps } from './ui/Tabs';
import DataTable, { TableSearch } from './ui/DataTable';
import Notice from './ui/Notice';

type Filter = NewsletterStatus | 'all';
const TONES: Record<NewsletterStatus, 'ok' | 'warn' | 'neutral'> = { confirmed: 'ok', pending: 'warn', unsubscribed: 'neutral' };
type Tab = 'list' | 'signup';
const TAB_LABELS: Record<Tab, string> = { list: 'Adressen', signup: 'Anmeldung im Shop' };
// The search applies a moment after typing stops.
const SEARCH_DELAY_MS = 300;
const queryKey = (filter: Filter, term: string) => `${filter}\n${term}`;

// Kunden -> Newsletter: the sign-up switch of the shop, the list with double opt-in status, each address's proof
// (consent log: request with the text shown, confirmation, unsubscribe) and the unsubscribe on request. There is no
// way to confirm an address by hand and no sending from here: only the person's own link confirms.
// Same audited RPCs an API client or AI agent calls (customerModel.ts).
export default function NewsletterSettings({ tenantId }: { tenantId: string }) {
  const db = supabase as any;
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState('');
  const [list, setList] = useState<(SubscriberList & { key: string }) | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [proof, setProof] = useState<{ id: string; events: ConsentEvent[] } | null>(null);
  const [confirmUnsubscribe, setConfirmUnsubscribe] = useState<string | null>(null);
  const request = useRef(0);
  const [tab, setTab] = useState<Tab>('list');
  const panelId = useId();

  async function load(next: Filter = filter, term = applied, offset = 0) {
    const id = ++request.current, key = queryKey(next, term);
    setError(''); setLoading(true);
    try {
      const page = await loadSubscribers(db, tenantId, next, term, offset);
      if (id === request.current) setList(current => (!offset ? { ...page, key }
        : current && current.key === key && current.subscribers.length === offset ? { ...page, key, subscribers: [...current.subscribers, ...page.subscribers] } : current));
    } catch (e) { if (id === request.current) setError(e instanceof Error ? e.message : 'Die Liste konnte nicht geladen werden.'); }
    finally { if (id === request.current) setLoading(false); }
  }
  useEffect(() => { setList(null); }, [tenantId]);
  useEffect(() => { setProof(null); setMessage(''); void load(filter, applied); }, [tenantId, filter, applied]);
  useEffect(() => {
    const term = search.trim();
    if (term === applied) return;
    const timer = setTimeout(() => setApplied(term), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search, applied]);

  async function toggle(enabled: boolean) {
    setBusy(true); setMessage('');
    try {
      await setNewsletterEnabled(db, tenantId, enabled);
      setList(current => current && { ...current, enabled });
      setMessage(enabled ? 'Anmeldung im Shop eingeschaltet.' : 'Anmeldung im Shop ausgeschaltet.');
      await load();
    }
    catch (e) { setMessage(e instanceof Error ? e.message : 'Speichern fehlgeschlagen.'); }
    finally { setBusy(false); }
  }
  async function showProof(s: Subscriber) {
    if (proof?.id === s.id) { setProof(null); return; }
    setBusy(true); setMessage('');
    try { setProof({ id: s.id, events: await loadConsentEvents(db, tenantId, s.id) }); }
    catch (e) { setMessage(e instanceof Error ? e.message : 'Der Nachweis konnte nicht geladen werden.'); }
    finally { setBusy(false); }
  }
  async function unsubscribe(s: Subscriber) {
    setBusy(true); setMessage(''); setConfirmUnsubscribe(null);
    try { await unsubscribeSubscriber(db, tenantId, s.id); setProof(null); setMessage(`${s.email} abgemeldet.`); await load(); }
    catch (e) { setMessage(e instanceof Error ? e.message : 'Abmelden fehlgeschlagen.'); }
    finally { setBusy(false); }
  }

  const head = <PageHeader title="Newsletter" description="Double-Opt-in-Liste mit Nachweis: Wer sich im Shop anmeldet, steht erst nach dem Klick auf den Bestätigungslink als angemeldet hier. Anmeldung, Bestätigung und Abmeldung werden mit Zeitpunkt, Herkunft und dem gezeigten Einwilligungstext gespeichert." />;
  if (error && !list) return <div className="settings-page">{head}<EmptyState icon="newsletter" title="Der Newsletter konnte nicht geladen werden.">{error}</EmptyState></div>;
  if (!list) return <div className="settings-page">{head}<EmptyState compact title="Lädt …" /></div>;
  const locked = !list.canEdit || busy;
  const tabs = (Object.keys(TAB_LABELS) as Tab[]).map(id => ({ id, label: TAB_LABELS[id], count: id === 'list' ? list.counts.confirmed + list.counts.pending + list.counts.unsubscribed : null }));

  const addresses = <DataTable className="newsletter-table"
    toolbar={<>
      <TableSearch value={search} onChange={setSearch} placeholder="E-Mail-Adresse" />
      <Segmented label="Adressen zeigen" value={filter} onChange={setFilter}
        options={[{ value: 'all', label: 'Alle' }, { value: 'confirmed', label: 'Angemeldet', count: list.counts.confirmed },
          { value: 'pending', label: 'Wartet', count: list.counts.pending }, { value: 'unsubscribed', label: 'Abgemeldet', count: list.counts.unsubscribed }]} />
    </>}
    foot={list.subscribers.length > 0 && <><span>{list.subscribers.length} {list.subscribers.length === 1 ? 'Adresse' : 'Adressen'}{list.hasMore ? ' geladen' : ''} · bestätigen kann nur der Link in der E-Mail</span>
      {list.hasMore && <Button variant="secondary" size="sm" disabled={busy || loading || list.key !== queryKey(filter, applied)} onClick={() => void load(filter, applied, list.subscribers.length)}>Mehr laden</Button>}</>}>
    {list.subscribers.length === 0 && error ? <EmptyState icon="newsletter" title="Die Liste konnte nicht geladen werden.">{error}</EmptyState>
      : list.subscribers.length === 0 ? <EmptyState icon={applied ? 'search' : 'newsletter'} title={applied || filter !== 'all' ? 'Keine Treffer.' : 'Noch keine Anmeldungen.'}>
      {applied || filter !== 'all' ? 'Keine Adresse passt zu Suche und Filter.' : 'Sobald sich jemand im Shop anmeldet und bestätigt, steht die Adresse hier.'}</EmptyState>
      : <table className="tbl tbl-stack" aria-busy={loading || undefined}>
        <thead><tr><th>E-Mail</th><th>Status</th><th>Verlauf</th><th className="w0"><span className="sr-only">Aktionen</span></th></tr></thead>
        <tbody>{list.subscribers.map(s => <Fragment key={s.id}>
          <tr className={proof?.id === s.id ? 'selected' : undefined}>
            <td className="strong">{s.email}</td>
            <td className="m-right"><StatusBadge tone={TONES[s.status]}>{NEWSLETTER_LABELS[s.status]}</StatusBadge></td>
            <td className="m-inline">{subscriberMeta(s)}</td>
            <td className="w0"><div className="acts">
              <Button variant="ghost" size="sm" disabled={busy} aria-expanded={proof?.id === s.id} onClick={() => void showProof(s)}>Nachweis</Button>
              {list.canEdit && s.status !== 'unsubscribed' && (confirmUnsubscribe === s.id
                ? <><Button variant="danger" size="sm" disabled={busy} onClick={() => void unsubscribe(s)}>Wirklich abmelden</Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmUnsubscribe(null)}>Abbrechen</Button></>
                : <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirmUnsubscribe(s.id)}>Abmelden</Button>)}
            </div></td>
          </tr>
          {proof?.id === s.id && <tr className="tbl-detail"><td colSpan={4}>
            <ul className="review-lines" aria-label="Nachweis">
              {proof.events.map((e, i) => <li key={i}>{consentEventText(e)}{e.event === 'requested' && e.consentText && <><br /><q>{e.consentText}</q></>}</li>)}
            </ul></td></tr>}
        </Fragment>)}</tbody>
      </table>}
  </DataTable>;

  return <div className="settings-page newsletter-page">
    {head}
    <div className="key-figures">
      <KeyFigure label="Angemeldet" value={list.counts.confirmed} hint="mit bestätigter Einwilligung" />
      <KeyFigure label="Wartet auf Bestätigung" value={list.counts.pending} hint="ohne Klick auf den Link nach 30 Tagen gelöscht" />
      <KeyFigure label="Abgemeldet" value={list.counts.unsubscribed} hint="neu anmelden braucht eine neue Bestätigung" />
    </div>
    <Tabs className="page-tabs" label="Newsletter" tabs={tabs} value={tab} onChange={setTab} panelId={panelId} />
    <section {...tabPanelProps(panelId, tab)}>
      {message && <Notice tone="info">{message}</Notice>}
      {error && (tab !== 'list' || list.subscribers.length > 0) && <Notice tone="danger">{error}</Notice>}
      {tab === 'list' ? addresses : <Panel title="Anmeldung im Shop" description="Eingeschaltet zeigt der Shop an der Kasse ein Kästchen (nie vorausgewählt) und im Fuß den Link zur Newsletter-Seite /newsletter. Vorher den Newsletter in deine Datenschutzerklärung aufnehmen (Rechtstexte). Ausschalten nimmt nur die Anmeldung aus dem Shop; die Liste bleibt.">
        <Switch label="Newsletter-Anmeldung im Shop anbieten" checked={list.enabled} disabled={locked} onChange={e => void toggle(e.target.checked)} />
      </Panel>}
    </section>
  </div>;
}
