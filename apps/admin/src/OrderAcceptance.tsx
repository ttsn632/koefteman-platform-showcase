import { useCallback, useEffect, useState } from 'react';
import { supabase } from './main';
import { HOURS_CHANGED } from './hoursAgentModel';
import TopbarPopover from './TopbarPopover';
import StatusBadge from './ui/StatusBadge';
import {
  PAUSE_PRESETS_MINUTES, canManageOrderAcceptance, describeEvent, describeOrderAcceptance, nextLocalTime, orderAcceptanceChipLabel, setOrderAcceptance,
  type OrderAcceptanceEvent, type OrderAcceptanceMode, type OrderAcceptanceStatus,
} from './orderAcceptanceModel';

// "Bestellannahme": pause new orders, close for today, or resume. Every change goes through the
// audited set_order_acceptance_v1 RPC, the same interface an AI or API client uses. It lives in the header bar
// as a status chip; the chip opens these controls.
export default function OrderAcceptance({ tenantId }: { tenantId: string }) {
  const db = supabase as any;
  const [status, setStatus] = useState<OrderAcceptanceStatus | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [events, setEvents] = useState<OrderAcceptanceEvent[]>([]);
  const [untilTime, setUntilTime] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    if (!db) return;
    const user = (await db.auth.getUser()).data.user;
    const [statusResult, roleResult, eventResult] = await Promise.all([
      db.rpc('get_order_acceptance_status_v1', { p_tenant_id: tenantId }),
      db.from('tenant_users').select('role').eq('tenant_id', tenantId).eq('user_id', user?.id ?? '').maybeSingle(),
      db.from('tenant_order_acceptance_events').select('id,created_at,actor_role,source,previous_mode,mode,paused_until,note')
        .eq('tenant_id', tenantId).order('created_at', { ascending: false }).limit(5),
    ]);
    if (statusResult.error) setMessage(statusResult.error.message);
    else setStatus(statusResult.data);
    setRole(roleResult.data?.role ?? null);
    setEvents(eventResult.data ?? []);
  }, [db, tenantId]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 60000);
    // A pause set or ended on Usta's card shows at once (hoursAgentModel.ts HOURS_CHANGED).
    const reload = () => { void load(); };
    window.addEventListener(HOURS_CHANGED, reload);
    return () => { window.clearInterval(timer); window.removeEventListener(HOURS_CHANGED, reload); };
  }, [load]);

  async function change(mode: OrderAcceptanceMode, pausedUntil: Date | null = null) {
    setSaving(true);
    setMessage('');
    const { status: saved, error } = await setOrderAcceptance(db, tenantId, mode, pausedUntil, note);
    if (error) setMessage(error);
    else {
      setStatus(saved);
      setNote('');
      setUntilTime('');
      setMessage(mode === 'open' ? 'Bestellannahme fortgesetzt.' : 'Gespeichert.');
      await load();
    }
    setSaving(false);
  }

  function pauseUntilTime() {
    const until = status ? nextLocalTime(untilTime, status.timezone) : null;
    if (!until) { setMessage('Bitte eine Uhrzeit wählen.'); return; }
    void change('paused', until);
  }

  const canManage = canManageOrderAcceptance(role);
  const paused = status?.state === 'paused' || status?.state === 'closed_today';
  const chipState = !status ? 'loading' : status.accepting_orders ? 'open' : 'closed';
  const chip = orderAcceptanceChipLabel(status);
  return <TopbarPopover intent="pauseAcceptance" className="order-acceptance-popover" chipClassName={`acceptance-chip ${chipState}`} panelLabel="Bestellannahme"
    title={status ? describeOrderAcceptance(status) : undefined}
    label={<><i className="acceptance-dot" aria-hidden="true" /><span className="chip-long">{chip.label}</span><span className="chip-short" aria-hidden="true">{chip.short}</span></>}>
  <section className="settings-card order-acceptance">
    <div className="section-heading-admin">
      <div><strong>Bestellannahme</strong><span>Online-Bestellungen kurzfristig pausieren oder für heute schließen.</span></div>
      <StatusBadge tone={!status ? 'neutral' : status.accepting_orders ? 'ok' : 'warn'} dot>{status ? (status.accepting_orders ? 'Nimmt an' : 'Keine Annahme') : '…'}</StatusBadge>
    </div>
    <p className="order-acceptance-state" role="status">{status ? describeOrderAcceptance(status) : 'Status wird geladen …'}</p>
    {canManage ? <>
      <div className="order-acceptance-actions">
        {PAUSE_PRESETS_MINUTES.map(minutes => <button key={minutes} type="button" className="secondary" disabled={saving}
          onClick={() => void change('paused', new Date(Date.now() + minutes * 60000))}>{minutes} Min. pausieren</button>)}
        <span className="order-acceptance-until">
          <input type="time" aria-label="Pausieren bis Uhrzeit" value={untilTime} onChange={e => setUntilTime(e.target.value)} />
          <button type="button" className="secondary" disabled={saving || !untilTime} onClick={pauseUntilTime}>Bis Uhrzeit pausieren</button>
        </span>
        <button type="button" className="secondary" disabled={saving} onClick={() => void change('closed_today')}>Heute geschlossen</button>
        {paused && <button type="button" disabled={saving} onClick={() => void change('open')}>Bestellannahme fortsetzen</button>}
      </div>
      <label className="order-acceptance-note">Grund (intern, optional)
        <input value={note} maxLength={500} onChange={e => setNote(e.target.value)} placeholder="z. B. Küche ausgelastet" />
      </label>
    </> : role && <p className="order-acceptance-hint">Nur Inhaber, Admins und Service-Mitarbeitende können die Bestellannahme ändern.</p>}
    {events.length > 0 && status && <div className="order-acceptance-log">
      <small>LETZTE ÄNDERUNGEN</small>
      {events.map(event => <span key={event.id}>{describeEvent(event, status.timezone)}{event.note ? ` · ${event.note}` : ''}</span>)}
    </div>}
    {message && <div className="settings-actions"><span>{message}</span></div>}
  </section>
  </TopbarPopover>;
}
