import { useEffect, useId, useRef, useState } from 'react';
import { supabase } from './main';
import {
  FILTERS, REFUSAL_REASONS, canCancel, canMarkFraud, cancelQuestion, cancelReferral, heldRewards, holdText, loadProgram, loadReferrals, loadRefusals,
  loadRewardOptions, orderText, referralStatus, reviewReward, rewardText, saveSettings, settingsForm, settingsProblem, tiles,
  type ClaimRefusal, type Referral, type ReferralFilter, type ReferralProgram, type RewardOption, type SettingsForm,
} from './referralModel';
import Panel from './ui/Panel';
import Switch from './ui/Switch';
import KeyFigure from './ui/KeyFigure';
import Button from './ui/Button';
import Field, { Select } from './ui/Field';
import EmptyState from './ui/EmptyState';
import StatusBadge from './ui/StatusBadge';
import PageHeader from './ui/PageHeader';
import Tabs, { tabPanelProps } from './ui/Tabs';
import DataTable from './ui/DataTable';
import ReviewCard from './ui/ReviewCard';
import Menu from './ui/Menu';
import Notice from './ui/Notice';

type Page<T> = { rows: T[]; hasMore: boolean; failed: boolean; loading: boolean };
// The tabs of the page (v2): the cases waiting for a decision first, then all referrals, the refused registrations and
// the program's settings.
type Tab = 'review' | 'all' | 'refusals' | 'settings';
const TAB_LABELS: Record<Tab, string> = { review: 'Zur Prüfung', all: 'Alle Empfehlungen', refusals: 'Abgelehnte Registrierungen', settings: 'Einstellungen' };
const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('de-DE') : '—');

// Marketing -> Empfehlungen ("Freunde werben", docs/EMPFEHLUNGEN.md): the program's settings (minimum order, the
// referrer's reward and the optional welcome reward as coupons, brake, approval), the key figures, the referrals with
// Freigabe / Ablehnen of held rewards, Storno and Betrug, and the refused registrations.
// Same audited RPCs an API client or AI agent calls (referralModel.ts); the server decides every reward.
export default function ReferralSettings({ tenantId, onOpenOrder }: { tenantId: string; onOpenOrder?: (orderId: string) => void }) {
  const db = supabase as any;
  const [program, setProgram] = useState<ReferralProgram | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [rewards, setRewards] = useState<RewardOption[]>([]);
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [listMessage, setListMessage] = useState('');
  const [filter, setFilter] = useState<ReferralFilter | ''>('');
  const [list, setList] = useState<Page<Referral> | null>(null);
  const [refusals, setRefusals] = useState<Page<ClaimRefusal> | null>(null);
  const listRequest = useRef(0);
  const [tab, setTab] = useState<Tab>('review');
  const panelId = useId();
  // The review tab always lists the held cases; the list tab has its own status filter.
  const listFilter: ReferralFilter | '' = tab === 'review' ? 'review' : filter;

  useEffect(() => {
    setProgram(null); setLoadFailed(false); setForm(null); setMessage(''); setListMessage(''); setFilter('');
    void loadProgram(db, tenantId).then(p => { setProgram(p); setLoadFailed(p === null); if (p) setForm(settingsForm(p.settings)); });
    void loadRewardOptions(db, tenantId).then(setRewards, (error: Error) => setMessage(`Coupons konnten nicht geladen werden: ${error.message}`));
    void showRefusals(0);
  }, [tenantId]);
  useEffect(() => { if (tab === 'review' || tab === 'all') void showList(0); }, [tenantId, listFilter, tab]);

  async function showList(offset: number) {
    const request = offset ? listRequest.current : ++listRequest.current;
    setList(current => (offset && current ? { ...current, loading: true } : null));
    try {
      const page = await loadReferrals(db, tenantId, listFilter || null, offset);
      if (request !== listRequest.current) return;
      setList(current => (!offset ? { rows: page.referrals, hasMore: page.hasMore, failed: false, loading: false }
        : current && current.rows.length === offset ? { rows: [...current.rows, ...page.referrals], hasMore: page.hasMore, failed: false, loading: false } : current));
    } catch { if (request === listRequest.current) setList(current => ({ rows: current?.rows ?? [], hasMore: false, failed: true, loading: false })); }
  }
  async function showRefusals(offset: number) {
    try {
      const page = await loadRefusals(db, tenantId, offset);
      setRefusals(current => (!offset ? { rows: page.refusals, hasMore: page.hasMore, failed: false, loading: false }
        : current && current.rows.length === offset ? { rows: [...current.rows, ...page.refusals], hasMore: page.hasMore, failed: false, loading: false } : current));
    } catch { setRefusals(current => ({ rows: current?.rows ?? [], hasMore: false, failed: true, loading: false })); }
  }
  async function save() {
    if (!form) return;
    const problem = settingsProblem(form, rewards);
    if (problem) { setMessage(problem); return; }
    setBusy(true); setMessage('');
    try { const saved = await saveSettings(db, tenantId, form); setProgram(saved); setForm(settingsForm(saved.settings)); setMessage('Einstellungen gespeichert.'); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Speichern fehlgeschlagen.'); }
    finally { setBusy(false); }
  }
  // A decision on the list: the server answers, then the key figures and the list are loaded again.
  async function decide(action: () => Promise<unknown>, done: string) {
    setBusy(true); setListMessage('');
    try {
      await action(); setListMessage(done);
      const p = await loadProgram(db, tenantId); if (p) setProgram(p);
      await showList(0);
    } catch (error) { setListMessage(error instanceof Error ? error.message : 'Speichern fehlgeschlagen.'); }
    finally { setBusy(false); }
  }
  const close = (r: Referral, fraud: boolean) => {
    if (window.confirm(cancelQuestion(r, fraud))) void decide(() => cancelReferral(db, tenantId, r.id, fraud), fraud ? 'Als Betrug markiert.' : 'Empfehlung storniert.');
  };

  const description = 'Freunde werben: Jedes Kundenkonto hat einen eigenen Link. Registriert sich ein Freund damit und ist seine erste Bestellung ab dem Mindestbestellwert abgeholt oder geliefert, bekommt der Werbende seine Belohnung als persönlichen Gutscheincode. Verdächtige Fälle warten auf Freigabe.';
  if (loadFailed) return <div className="settings-page"><PageHeader title="Empfehlungen" description={description} />
    <EmptyState icon="referrals" title="Empfehlungen konnten nicht geladen werden.">Bitte die Seite neu laden.</EmptyState></div>;
  if (!program || !form) return null;
  const locked = !program.canEdit || busy;
  const edit = (patch: Partial<SettingsForm>) => setForm(current => (current ? { ...current, ...patch } : current));
  const rewardSelect = (value: string, onChange: (id: string) => void, empty: string) => (id: string) =>
    <Select id={id} value={value} disabled={locked} onChange={e => onChange(e.target.value)}>
      <option value="">{empty}</option>
      {rewards.map(r => <option key={r.id} value={r.id}>{r.name} · „{r.publicLabel}“{r.isActive ? '' : ' (aus)'}</option>)}
    </Select>;
  const order = (r: Referral) => r.qualifyingOrder && (onOpenOrder
    ? <button type="button" className="link-button" onClick={() => onOpenOrder(r.qualifyingOrder!.id)}>{orderText(r.qualifyingOrder)}</button> : orderText(r.qualifyingOrder));
  const reasons = (r: Referral) => [...new Set([...r.holdReasons, ...heldRewards(r).flatMap(g => g.holdReasons)])];
  const review = (r: Referral, g: Referral['rewards'][number], approve: boolean, several: boolean) => <Button key={`${g.id}-${approve}`} size="sm" variant={approve ? 'primary' : 'ghost'} icon={approve ? 'check' : undefined} disabled={busy}
    onClick={() => { if (approve) void decide(() => reviewReward(db, tenantId, g.id, true), 'Belohnung freigegeben, der Code ist erstellt.');
      else if (window.confirm('Belohnung ablehnen?' + (g.recipient === 'referrer' ? ' Die Empfehlung ist dann beendet.' : ''))) void decide(() => reviewReward(db, tenantId, g.id, false), 'Belohnung abgelehnt.'); }}>
    {approve ? 'Freigeben' : 'Ablehnen'}{several ? ` (${g.recipient === 'referrer' ? 'Werbender' : 'Freund'})` : ''}</Button>;
  const more = (r: Referral) => [
    ...(canCancel(r) ? [{ label: 'Stornieren', disabled: busy, onSelect: () => close(r, false) }] : []),
    ...(canMarkFraud(r) ? [{ label: 'Als Betrug markieren', danger: true, disabled: busy, onSelect: () => close(r, true) }] : []),
  ];
  const loadMore = (page: Page<unknown> | null, next: () => void) => page?.hasMore && <Button variant="secondary" size="sm" busy={page.loading} onClick={next}>Mehr laden</Button>;
  const tabs = (Object.keys(TAB_LABELS) as Tab[]).map(id => ({ id, label: TAB_LABELS[id], count: id === 'review' ? program.stats.rewardsHeld : null }));

  const reviewList = list?.failed ? <EmptyState compact title="Empfehlungen konnten nicht geladen werden." />
    : !list ? <EmptyState compact title="Lädt …" />
    : !list.rows.length ? <EmptyState icon="ok" title="Nichts zu prüfen">Neue verdächtige Empfehlungen erscheinen hier. Alles andere läuft automatisch.</EmptyState>
    : <div className="review-list">
      {list.rows.map(r => {
        const status = referralStatus(r), held = heldRewards(r);
        return <ReviewCard key={r.id}
          title={<>{r.referrer.name || 'Kunde'} → {r.invitee.name || 'Freund'}</>}
          meta={<>Code <code>{r.referrer.code}</code> · registriert am {date(r.claimedAt)}{r.qualifyingOrder && <> · {order(r)}</>}</>}
          status={<StatusBadge tone={status.tone} dot>{status.label}</StatusBadge>}
          signals={reasons(r).map(reason => holdText([reason]))}
          actions={program.canEdit && <>
            {more(r).length > 0 && <Menu label={`Mehr: ${r.referrer.name || 'Empfehlung'}`} items={more(r)} />}
            <span className="review-card-spacer" />
            {held.flatMap(g => [review(r, g, false, held.length > 1), review(r, g, true, held.length > 1)])}
          </>}>
          {r.rewards.length > 0 && <ul className="review-lines">{r.rewards.map(g => <li key={g.id}>{rewardText(g)}</li>)}</ul>}
        </ReviewCard>;
      })}
      {loadMore(list, () => void showList(list.rows.length))}
    </div>;

  const allTable = <DataTable className="referral-table"
    toolbar={<Select aria-label="Status" value={filter} onChange={e => setFilter(e.target.value as ReferralFilter | '')}>
      {FILTERS.map(f => <option key={f.value} value={f.value}>{f.label}</option>)}</Select>}
    foot={list && list.rows.length > 0 && <><span>Neueste zuerst · Kontaktdaten stehen hier nicht; Name und Code reichen zum Prüfen.</span>{loadMore(list, () => void showList(list.rows.length))}</>}>
    {list?.failed ? <EmptyState compact title="Empfehlungen konnten nicht geladen werden." />
      : !list ? <EmptyState compact title="Lädt …" />
      : !list.rows.length ? <EmptyState icon="referrals" title={filter ? 'Keine Treffer.' : 'Noch keine Empfehlung.'}>{filter ? 'Kein Eintrag mit diesem Status.' : 'Sobald sich ein Freund mit einem Link registriert, steht er hier.'}</EmptyState>
      : <table className="tbl tbl-stack">
        <thead><tr><th>Werbender</th><th>Freund</th><th>Status</th><th>Registriert</th><th>Belohnung</th><th className="w0"><span className="sr-only">Aktionen</span></th></tr></thead>
        <tbody>{list.rows.map(r => {
          const status = referralStatus(r), items = more(r), held = heldRewards(r);
          return <tr key={r.id}>
            <td><span className="strong">{r.referrer.name || 'Kunde'}</span><span className="sub">Code {r.referrer.code}</span></td>
            <td>{r.invitee.name || 'Freund'}{r.qualifyingOrder && <span className="sub">{order(r)}</span>}</td>
            <td className="m-right"><StatusBadge tone={status.tone} dot>{status.label}</StatusBadge></td>
            <td className="m-inline">{date(r.claimedAt)}</td>
            <td className="m-inline">{r.rewards.length ? r.rewards.map(g => <span key={g.id} className="sub">{rewardText(g)}</span>) : '—'}</td>
            <td className="w0">{program.canEdit && <div className="acts">
              {held.length > 0 && <Button variant="ghost" size="sm" onClick={() => setTab('review')}>Prüfen</Button>}
              {items.length > 0 && <Menu label={`Mehr: ${r.referrer.name || 'Empfehlung'}`} items={items} />}
            </div>}</td>
          </tr>;
        })}</tbody>
      </table>}
  </DataTable>;

  const refusalTable = <DataTable className="referral-table"
    foot={refusals && refusals.rows.length > 0 && <><span>Der Kunde sieht nur: „Diese Empfehlung kann für dieses Konto nicht genutzt werden.“</span>
      {loadMore(refusals, () => void showRefusals(refusals.rows.length))}</>}>
    {refusals?.failed ? <EmptyState compact title="Ablehnungen konnten nicht geladen werden." />
      : !refusals ? <EmptyState compact title="Lädt …" />
      : !refusals.rows.length ? <EmptyState icon="ok" title="Keine abgelehnte Registrierung.">Registrierungen mit Code, die der Server ablehnt, stehen hier mit dem genauen Grund.</EmptyState>
      : <table className="tbl tbl-stack">
        <thead><tr><th>Kunde</th><th>Code von</th><th>Grund</th><th>Datum</th></tr></thead>
        <tbody>{refusals.rows.map(f => <tr key={f.id}>
          <td className="strong">{f.invitee.name || 'Kunde'}</td>
          <td className="m-inline">{f.referrer.name || 'Kunde'} · {f.referrer.code}</td>
          <td>{REFUSAL_REASONS[f.reason] ?? f.reason}</td>
          <td className="m-right">{date(f.createdAt)}</td>
        </tr>)}</tbody>
      </table>}
  </DataTable>;

  const settings = <Panel className="upsell-step" title="Programm" description="Die Belohnung ist ein Coupon aus Marketing → Aktionen & Coupons: Jede Belohnung ist ein neuer Einmal-Code davon, nur für das Konto des Werbenden. Ein Gratisprodukt ist z. B. ein Coupon „Gratisprodukt“ oder ein fester Betrag auf das Produkt.">
      <div className="form-grid">
        <Switch className="span-2" label="Freunde werben aktiv" description="Aus: Der Shop zeigt kein Programm, neue Registrierungen mit Code und neue Belohnungen gibt es nicht."
          checked={form.isEnabled} disabled={locked} onChange={e => edit({ isEnabled: e.target.checked })} />
        <Field label="Mindestbestellwert in €" hint="Warenwert der ersten Bestellung des Freundes vor Rabatten, ohne Liefergebühr. Leer: jede Bestellung.">{id =>
          <input id={id} inputMode="decimal" value={form.minOrder} disabled={locked} placeholder="15,00" onChange={e => edit({ minOrder: e.target.value })} />}</Field>
        <Field label="Belohnung für den Werbenden" hint={rewards.length ? 'Ein Coupon dieses Betriebs.' : 'Noch kein Coupon: zuerst unter Aktionen & Coupons anlegen.'}>
          {rewardSelect(form.referrerPromotionId, id => edit({ referrerPromotionId: id }), 'Coupon wählen …')}</Field>
        <Field label="Willkommens-Belohnung für den Freund (optional)" hint="Standard: keine. Gibt es gleich bei der Registrierung mit Code.">
          {rewardSelect(form.inviteePromotionId, id => edit({ inviteePromotionId: id }), 'Keine')}</Field>
        <Field label="Angebot für bestehende Kundenkonten (optional)" hint="Standard: keines. Jedes Konto, das beim Einschalten dieses Angebots schon registriert war, bekommt es einmal als persönlichen Code, der Shop zeigt es oben als Banner. Später registrierte Konten bekommen es nur über den Link eines Freundes als Willkommens-Belohnung (sofern eingestellt). Je Konto höchstens ein 1-€-Angebot: Willkommens-Belohnung und dieses Angebot schließen sich aus. Am besten derselbe Coupon wie die Willkommens-Belohnung, mit Limit 1 je Kunde.">
          {rewardSelect(form.memberPromotionId, id => edit({ memberPromotionId: id }), 'Keines')}</Field>
        <div className="field"><span className="field-label">Bremse</span><div className="promo-checks">
          <label><input type="checkbox" checked={form.brake} disabled={locked} onChange={e => edit({ brake: e.target.checked })} /> Höchstens</label>
          <input aria-label="Belohnungen je Zeitraum" className="referral-number" inputMode="numeric" value={form.maxRewards} disabled={locked || !form.brake} onChange={e => edit({ maxRewards: e.target.value })} />
          <span>Belohnungen je Werbendem in</span>
          <input aria-label="Tage" className="referral-number" inputMode="numeric" value={form.periodDays} disabled={locked} onChange={e => edit({ periodDays: e.target.value })} />
          <span>Tagen</span>
        </div></div>
        <Switch className="span-2" label="Jede Belohnung prüfen" description="An: Keine Belohnung wird automatisch vergeben, jede wartet unter „Zur Prüfung“ auf Freigabe. Verdächtige Fälle (gleiche Verbindung, Adresse, E-Mail, Telefon oder Gerät) warten immer."
          checked={form.requiresApproval} disabled={locked} onChange={e => edit({ requiresApproval: e.target.checked })} />
      </div>
      <div className="settings-actions"><span role="status">{message}</span>
        <Button variant="secondary" disabled={busy} onClick={() => { setForm(settingsForm(program.settings)); setMessage(''); }}>Zurücksetzen</Button>
        <Button busy={busy} disabled={!program.canEdit} onClick={() => void save()}>Speichern</Button></div>
    </Panel>;

  return <div className="settings-page referral-page">
    <PageHeader title="Empfehlungen" description={description} />
    <div className="key-figures">{tiles(program.stats).map(t => <KeyFigure key={t.label} label={t.label} value={t.value} hint={t.hint} tone={t.tone} />)}</div>
    <Tabs className="page-tabs" label="Empfehlungen" tabs={tabs} value={tab} onChange={setTab} panelId={panelId} />
    <section {...tabPanelProps(panelId, tab)}>
      {listMessage && (tab === 'review' || tab === 'all') && <Notice tone="info">{listMessage}</Notice>}
      {tab === 'review' ? reviewList : tab === 'all' ? allTable : tab === 'refusals' ? refusalTable : settings}
    </section>
  </div>;
}
