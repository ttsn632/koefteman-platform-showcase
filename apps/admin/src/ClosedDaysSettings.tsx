import { useEffect, useState } from 'react';
import { supabase } from './main';
import Panel from './ui/Panel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import { closedDayError, closedDayLabel, todayInBerlin, type ClosedDay } from './closedDaysModel';
import { HOURS_CHANGED } from './hoursAgentModel';

// Einstellungen → Öffnungszeiten → Geschlossene Tage (migration 202612022301, docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md):
// days the restaurant stays closed (holiday, Betriebsferien), from today on. The ordering guard treats such a day as
// closed (also its window past midnight). Adding (add_closed_day_v1) and removing (remove_closed_day_v1) run under the
// person's own login and are audited; Usta can only propose adding one, removing is done here.
export default function ClosedDaysSettings({ tenantId }: { tenantId: string }) {
  const db = supabase as any;
  const [days, setDays] = useState<ClosedDay[] | null>(null);
  const [day, setDay] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function load() {
    const { data, error } = await db.from('tenant_closed_days').select('day,note').eq('tenant_id', tenantId).gte('day', todayInBerlin()).order('day').limit(100);
    if (error) { setMessage(error.message); setDays([]); return; }
    setDays((data ?? []).map((r: any) => ({ day: String(r.day), note: typeof r.note === 'string' ? r.note : null })));
  }
  useEffect(() => { setDays(null); setMessage(''); void load(); }, [tenantId]);
  // A day Usta's card closed shows up here at once.
  useEffect(() => { const reload = () => { void load(); }; window.addEventListener(HOURS_CHANGED, reload); return () => window.removeEventListener(HOURS_CHANGED, reload); }, [tenantId]);

  async function add() {
    if (!day) { setMessage('Bitte einen Tag wählen.'); return; }
    setBusy(true); setMessage('');
    const { data, error } = await db.rpc('add_closed_day_v1', { p_tenant_id: tenantId, p_day: day, p_note: note.trim() || null, p_source: 'admin_ui' });
    if (error) setMessage(closedDayError(error));
    else { setMessage(data?.added === false ? 'Dieser Tag ist schon eingetragen.' : `${closedDayLabel(day)} eingetragen.`); setDay(''); setNote(''); await load(); }
    setBusy(false);
  }
  async function remove(d: ClosedDay) {
    setBusy(true); setMessage('');
    const { error } = await db.rpc('remove_closed_day_v1', { p_tenant_id: tenantId, p_day: d.day, p_source: 'admin_ui' });
    if (error) setMessage(closedDayError(error)); else { setMessage(`${closedDayLabel(d.day)} wieder geöffnet (nach Öffnungszeiten).`); await load(); }
    setBusy(false);
  }

  return <Panel className="settings-card closed-days" title="Geschlossene Tage" description="Feiertage oder Betriebsferien: An diesen Tagen nimmt der Onlineshop keine Bestellungen an, auch nicht im Fenster über Mitternacht.">
    {days === null ? <EmptyState compact title="Wird geladen …" />
      : days.length ? <ul className="closed-day-list">{days.map(d => <li key={d.day} className="closed-day-row">
        <strong>{closedDayLabel(d.day)}</strong><span>{d.note ?? ''}</span>
        <Button variant="ghost" size="sm" icon="trash" disabled={busy} onClick={() => void remove(d)} aria-label={`${closedDayLabel(d.day)} wieder öffnen`}>Entfernen</Button>
      </li>)}</ul>
      : <p className="muted">Keine geschlossenen Tage eingetragen.</p>}
    <div className="form-grid closed-day-add">
      <label>Tag<input type="date" min={todayInBerlin()} value={day} disabled={busy} onChange={e => setDay(e.target.value)} /></label>
      <label>Anlass (optional)<input value={note} maxLength={120} placeholder="z. B. Heiligabend" disabled={busy} onChange={e => setNote(e.target.value)} /></label>
    </div>
    <div className="settings-actions"><span role="status">{message}</span><Button size="sm" icon="plus" disabled={busy || !day} onClick={() => void add()}>Tag schließen</Button></div>
  </Panel>;
}
