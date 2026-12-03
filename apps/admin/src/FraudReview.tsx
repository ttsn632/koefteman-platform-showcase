import { useEffect, useState } from 'react';
import { supabase } from './main';
import {
  DEFAULT_SETTINGS, STATUS_LABELS, decideReview, loadFraud, matchText, reviewMeta, reviewReasonText, reviewTitle, saveFraudSettings,
  type FraudReview as Review, type FraudSettings, type FraudState, type ReviewFilter, type ReviewStatus,
} from './fraudModel';
import Switch from './ui/Switch';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Segmented from './ui/Segmented';
import StatusBadge from './ui/StatusBadge';
import PageHeader from './ui/PageHeader';
import ReviewCard from './ui/ReviewCard';
import Notice from './ui/Notice';

const TONES: Record<ReviewStatus, 'warn' | 'ok' | 'danger'> = { open: 'warn', approved: 'ok', rejected: 'danger' };

// Marketing -> Prüfliste: accounts whose new-customer or referral benefit waits for a decision because they match
// another identity (e-mail alias, phone, delivery address, card, connection). "Freigeben" makes the account eligible
// again (orders placed while the entry was open no longer count as earlier orders), "Sperren" refuses the benefits for
// good; both are audited. Below, the fixed retention and the one switch, the connection check.
// Same audited RPCs an API client or AI agent calls (fraudModel.ts).
export default function FraudReview({ tenantId, onOpenOrder }: { tenantId: string; onOpenOrder?: (orderId: string) => void }) {
  const db = supabase as any;
  const [filter, setFilter] = useState<ReviewFilter>('open');
  const [state, setState] = useState<FraudState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [form, setForm] = useState<FraudSettings>(DEFAULT_SETTINGS);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [settingsMessage, setSettingsMessage] = useState('');
  const [help, setHelp] = useState(false);

  async function reload(next: ReviewFilter = filter, offset = 0) {
    const s = await loadFraud(db, tenantId, next, offset);
    if (!s) { setLoadFailed(true); return; }
    setLoadFailed(false);
    setState(current => (offset && current ? { ...s, reviews: [...current.reviews, ...s.reviews] } : s));
    if (!offset) setForm(s.settings);
  }
  useEffect(() => { setState(null); setMessage(''); setSettingsMessage(''); void reload(filter); }, [tenantId, filter]);

  async function decide(r: Review, status: ReviewStatus) {
    setBusy(true); setMessage('');
    try {
      await decideReview(db, tenantId, r.id, status, notes[r.id] ?? r.note);
      await reload();
      setMessage(status === 'approved' ? `${reviewTitle(r)} freigegeben.` : status === 'rejected' ? `${reviewTitle(r)} gesperrt.` : `${reviewTitle(r)} wieder offen.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Speichern fehlgeschlagen.'); }
    finally { setBusy(false); }
  }
  async function save(next: FraudSettings) {
    setBusy(true); setSettingsMessage('');
    try { const s = await saveFraudSettings(db, tenantId, next); setState(current => (current ? { ...current, canEdit: s.canEdit, settings: s.settings } : s)); setForm(s.settings); setSettingsMessage('Gespeichert.'); }
    catch (error) { if (state) setForm(state.settings); setSettingsMessage(error instanceof Error ? error.message : 'Speichern fehlgeschlagen.'); }
    finally { setBusy(false); }
  }

  const description = 'Konten, deren Neukunden- oder Empfehlungsvorteil auf deine Entscheidung wartet, weil sie zu einem anderen Kunden passen. Die Bestellung selbst ist nie blockiert.';
  const head = <PageHeader title="Prüfliste" description={description}
    actions={<Button variant="ghost" icon="help" aria-expanded={help} onClick={() => setHelp(h => !h)}>So funktioniert’s</Button>} />;
  if (loadFailed) return <div className="settings-page">{head}<EmptyState icon="fraud" title="Die Prüfliste konnte nicht geladen werden.">Bitte die Seite neu laden.</EmptyState></div>;
  if (!state) return null;
  const locked = !state.canEdit || busy;
  const toggleConnection = (connectionCheck: boolean) => { setForm(f => ({ ...f, connectionCheck })); void save({ ...form, connectionCheck }); };

  return <div className="settings-page fraud-page">
    {head}
    {help && <Notice tone="info">
      Passt ein Konto zu einem anderen Kunden (gleiche Telefonnummer, Lieferadresse, Karte, E-Mail mit Punkten oder +Zusatz, Wegwerf-Adresse oder derselbe Anschluss kurz zuvor), gibt es keinen Neukunden- oder Empfehlungsvorteil, solange der Eintrag offen ist.{' '}
      <strong>Freigeben:</strong> Bestellungen während der Prüfung zählen nicht als frühere Bestellung; das Konto bekommt den Neukundenvorteil bei der nächsten Bestellung, wenn es vor dem Eintrag nichts bestellt und den Vorteil noch nicht bekommen hat (schon angehaltene Prämien unter Empfehlungen freigeben).{' '}
      <strong>Sperren:</strong> keinen Neukunden- oder Empfehlungsvorteil mehr; andere Aktionen und Coupons gelten weiter.{' '}
      Gespeichert sind nur verschlüsselte Prüfwerte (Anschluss, E-Mail, Telefon, Lieferadresse, Zahlungsmittel), 90 Tage lang, auch nach Löschung des Kundenkontos. Viele neue Konten heißt: ab 3 vom selben Anschluss in 24 Stunden.
    </Notice>}
    <div className="review-toolbar">
      <Segmented label="Einträge zeigen" value={filter} onChange={setFilter}
        options={[{ value: 'open', label: 'Offen', count: state.counts.open, alert: state.counts.open > 0 }, { value: 'approved', label: 'Freigegeben', count: state.counts.approved },
          { value: 'rejected', label: 'Gesperrt', count: state.counts.rejected }, { value: 'all', label: 'Alle' }]} />
      <Switch label="Gleichen Anschluss prüfen" title="Ein Konto oder eine Bestellung eines anderen Kunden vom selben Internetanschluss in den letzten 7 Tagen hält den Vorteil zur Prüfung an (z. B. WLAN einer WG, aber auch Mobilfunk). Ausschalten verringert solche Fehlalarme."
        checked={form.connectionCheck} disabled={locked} onChange={e => toggleConnection(e.target.checked)} />
    </div>
    {settingsMessage && <Notice tone="info">{settingsMessage === 'Gespeichert.' ? `Gleichen Anschluss prüfen: ${form.connectionCheck ? 'an' : 'aus'}.` : settingsMessage}</Notice>}
    {message && <Notice tone="info">{message}</Notice>}
    {state.reviews.length === 0 ? <EmptyState icon="ok" title={filter === 'open' ? 'Nichts zu prüfen' : 'Keine Einträge'}>
      {filter === 'open' ? 'Neue Fälle erscheinen hier. Alles andere läuft automatisch.' : 'Für diesen Filter gibt es keinen Eintrag.'}</EmptyState>
      : <div className="review-list">
        {state.reviews.map(r => {
          const openOrder = r.order && onOpenOrder && <Button variant="ghost" size="sm" onClick={() => onOpenOrder(r.order!.id)}>Bestellung</Button>;
          return <ReviewCard key={r.id} title={reviewTitle(r)} meta={reviewMeta(r)}
            status={<StatusBadge tone={TONES[r.status]} dot>{STATUS_LABELS[r.status]}</StatusBadge>}
            signals={[reviewReasonText(r)]}
            actions={state.canEdit ? <>
              <input className="review-note" aria-label="Notiz" placeholder="Notiz (optional), z. B. „Mitbewohner, bekannt“" maxLength={500} disabled={locked}
                value={notes[r.id] ?? r.note ?? ''} onChange={e => setNotes(n => ({ ...n, [r.id]: e.target.value }))} />
              {openOrder}
              {r.status !== 'open' && <Button variant="secondary" size="sm" disabled={locked} onClick={() => void decide(r, 'open')}>Wieder öffnen</Button>}
              {r.status !== 'rejected' && <Button variant="danger" size="sm" disabled={locked} onClick={() => void decide(r, 'rejected')}>Sperren</Button>}
              {r.status !== 'approved' && <Button size="sm" icon="check" disabled={locked} onClick={() => void decide(r, 'approved')}>Freigeben</Button>}
            </> : openOrder}>
            {r.matches.length > 0 && <ul className="review-lines" aria-label="Passt zu">
              {r.matches.map((m, i) => <li key={i}>{m.orderId && !m.customerId && onOpenOrder
                ? <button type="button" className="text-link" onClick={() => onOpenOrder(m.orderId!)}>{matchText(m)}</button> : matchText(m)}</li>)}
            </ul>}
            {!state.canEdit && r.note && <p className="review-card-meta">Notiz: {r.note}</p>}
          </ReviewCard>;
        })}
        {state.hasMore && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void reload(filter, state.reviews.length)}>Mehr laden</Button>}
      </div>}
  </div>;
}
