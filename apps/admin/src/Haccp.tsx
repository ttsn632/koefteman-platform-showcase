import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  closeAlarm, deleteDevice, loadDevices, loadHaccpDay, loadMonth, loadMonthAlarms, loadSensorStatus, recordRound, saveDevice, saveSettings, setDeviceSensor,
  switchBotCall, type DeviceDraft, type HaccpDay, type RoundEntry, type SensorStatus, type SwitchBotThermometer,
} from './haccpApi';
import {
  BACKFILL_EARLIEST, BACKFILL_HINT, BACKFILL_SLOT_LABELS, CORE_TYPES, DEFAULT_SENSOR_ALARM_MINUTES, DEFAULT_SENSOR_MISSING_MINUTES, DEVICE_KINDS,
  NOT_RECORDED, ROUND_LABELS, actionValid,
  buildMonthReport, coreLabel, coreMin, defaultMax, dueKey, dueRound, formatCelsius, formatDate, formatDateTime, formatTime, initialsValid, isOutOfLimit,
  isSensorDevice, kindLabel, limitText, monthLabel, parseCelsius, reportCsv, sensorRoundValue, snoozeUntil, snoozed, SNOOZE_MINUTES,
  type DueRound, type HaccpDevice, type HaccpReading, type HaccpSettings, type MonthReport, type ReportCell, type SensorAlarm,
} from './haccpModel';
import { isManager, type Role } from './roleModel';
import Button from './ui/Button';
import DataTable from './ui/DataTable';
import EmptyState from './ui/EmptyState';
import Field, { Select } from './ui/Field';
import KeyFigure from './ui/KeyFigure';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import Segmented from './ui/Segmented';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';
import Switch from './ui/Switch';
import Tabs, { tabPanelProps } from './ui/Tabs';

// HACCP-Temperaturprotokoll (docs/HACCP_TEMPERATUREN.md). Betrieb → Temperaturen in the admin and the tab Temperaturen
// on the kitchen host: enter a round (Öffnung, Schluss), a core temperature or a value measured earlier (Nachtrag), each
// in a dialog. Owners and admins also get the history with the monthly list (print / PDF, CSV) and the devices with the
// reminder setting. The kitchen host shows the reminder dialog (HaccpReminder) over every tab while a round is due.
// Funk-Thermometer (SwitchBot): the open sensor alarms stand on top of the day for everyone who records temperatures,
// each closed with its corrective action; a device with a thermometer shows its last value, and its first value in a
// round's window fills that round. Owners and admins connect the SwitchBot account, map the thermometers and set the
// alarm delays under Geräte.

// The initials typed last on this device (the kitchen tablet is shared), so the next round is quick.
const INITIALS_KEY = 'koefteman-haccp-initials';
const readInitials = () => { try { return localStorage.getItem(INITIALS_KEY) ?? ''; } catch { return ''; } };
const keepInitials = (value: string) => { try { localStorage.setItem(INITIALS_KEY, value.trim()); } catch { /* not kept: typed again next time */ } };

// The day's data and the clock, refreshed every minute (the reminder follows the opening hours).
export function useHaccpDay(db: any, tenantId: string | null, enabled = true) {
  const [day, setDay] = useState<HaccpDay | null>(null);
  const [error, setError] = useState('');
  const [now, setNow] = useState(() => new Date());
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled || !tenantId) return;
    let live = true;
    void loadHaccpDay(db, tenantId).then(answer => {
      if (!live) return;
      if (answer.ok) { setDay(answer.data); setError(''); } else setError(answer.error);
    }).catch(() => { if (live) setError('Die Temperaturen konnten nicht geladen werden.'); });
    return () => { live = false; };
  }, [db, tenantId, enabled, version]);
  useEffect(() => {
    if (!enabled) return;
    let ticks = 0;
    const timer = setInterval(() => { setNow(new Date()); ticks += 1; if (ticks % 5 === 0) setVersion(v => v + 1); }, 60_000);
    return () => clearInterval(timer);
  }, [enabled]);
  return { day, error, now, reload: () => setVersion(v => v + 1) };
}

// ---------------------------------------------------------------------------------------------
// The dialog to enter values
// ---------------------------------------------------------------------------------------------
export type EntryMode = { kind: 'round'; round: DueRound; businessDate: string } | { kind: 'backfill' } | { kind: 'core' };

function ValueField({ label, limit, value, action, onValue, onAction, showErrors, before }:
  { label: string; limit: { type: 'max' | 'min'; value: number }; value: string; action: string; onValue: (v: string) => void; onAction: (v: string) => void; showErrors: boolean;
    before: HaccpReading[] }) {
  const parsed = parseCelsius(value);
  const invalid = value.trim() !== '' && parsed == null;
  const out = isOutOfLimit(limit.type, limit.value, parsed);
  return <div className={`haccp-value${out ? ' haccp-value-out' : ''}`}>
    <Field label={<>{label} <span className="haccp-limit">{limitText(limit.type, limit.value)}</span></>}
      hint={before.length ? `Schon erfasst: ${before.map(r => `${formatCelsius(r.celsius)}${r.recorded_by_name ? ` (${r.recorded_by_name})` : ''}`).join(', ')}. Ein neuer Wert wird zusätzlich gespeichert.` : undefined}
      error={invalid ? 'Bitte eine Zahl in °C (z. B. 4,5 oder -18).' : out ? `Außerhalb des Grenzwerts (${limitText(limit.type, limit.value)}).` : undefined}>
      {(id, describedBy) => <span className="haccp-input"><input id={id} aria-describedby={describedBy} inputMode="decimal" autoComplete="off" value={value}
        aria-invalid={invalid || out || undefined} onChange={e => onValue(e.target.value)} /><span aria-hidden="true">°C</span></span>}
    </Field>
    {out && <Field label="Maßnahme (Pflicht)" error={showErrors && !actionValid(action) ? 'Bitte die Maßnahme eintragen (mind. 3 Zeichen).' : undefined}>
      {(id, describedBy) => <textarea id={id} aria-describedby={describedBy} rows={2} maxLength={500} required value={action}
        placeholder="z. B. Tür geschlossen, Ware umgelagert, nach 30 Min. nachgemessen" onChange={e => onAction(e.target.value)} />}
    </Field>}
  </div>;
}

// readings: the log the page has (today and yesterday); a round shows the values a device already has in it, and a
// value typed again is stored in addition (a re-measurement), never in place of the first.
export function EntrySheet({ db, tenantId, devices, readings = [], mode, today, open, onClose, onSaved, reminder = false }:
  { db: any; tenantId: string; devices: HaccpDevice[]; readings?: HaccpReading[]; mode: EntryMode; today: string; open: boolean; onClose: () => void; onSaved: () => void; reminder?: boolean }) {
  const active = devices.filter(d => d.is_active);
  const [initials, setInitials] = useState(readInitials);
  const [values, setValues] = useState<Record<string, string>>({});
  const [actions, setActions] = useState<Record<string, string>>({});
  const [backfillDate, setBackfillDate] = useState('');
  const [backfillRound, setBackfillRound] = useState<DueRound>('opening');
  const [coreType, setCoreType] = useState<string>(CORE_TYPES[0].type);
  const [product, setProduct] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const modeKey = mode.kind === 'round' ? `${mode.kind}:${mode.round}:${mode.businessDate}` : mode.kind;
  // A new dialog starts empty (never a suggested value; the initials of this device are kept); so does the form after a save.
  const reset = () => { setValues({}); setActions({}); setShowErrors(false); setError(''); setBackfillDate(''); setProduct(''); };
  useEffect(() => { if (open) reset(); }, [open, modeKey]);
  const already = (deviceId: string) => mode.kind === 'round'
    ? readings.filter(r => r.device_id === deviceId && r.round === mode.round && r.business_date === mode.businessDate) : [];

  const dirty = Object.values(values).some(v => v.trim()) || Object.values(actions).some(v => v.trim()) || !!product.trim();
  const rowsFor = mode.kind === 'core'
    ? [{ key: 'core', label: 'Kerntemperatur', limit: { type: 'min' as const, value: coreMin(coreType) ?? 0 } }]
    : active.map(d => ({ key: d.id, label: `${d.name} · ${kindLabel(d.kind)}${isSensorDevice(d) ? ' · Funk-Thermometer' : ''}`, limit: { type: 'max' as const, value: d.max_celsius }, before: already(d.id) }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setShowErrors(true);
    setError('');
    if (!initialsValid(initials)) { setError('Bitte dein Kürzel eintragen.'); return; }
    if (mode.kind === 'backfill' && (!backfillDate || backfillDate < BACKFILL_EARLIEST || backfillDate > today)) {
      setError(`Bitte den Tag wählen (${formatDate(BACKFILL_EARLIEST)} bis heute).`); return;
    }
    if (mode.kind === 'core' && !product.trim()) { setError('Bitte das Produkt angeben.'); return; }
    const entries: RoundEntry[] = [];
    for (const row of rowsFor) {
      const text = values[row.key] ?? '';
      if (!text.trim()) continue;
      const celsius = parseCelsius(text);
      if (celsius == null) { setError(`${row.label}: bitte eine Zahl in °C eintragen.`); return; }
      const action = (actions[row.key] ?? '').trim();
      if (isOutOfLimit(row.limit.type, row.limit.value, celsius) && !actionValid(action)) { setError('Ein Wert liegt außerhalb des Grenzwerts: bitte die Maßnahme eintragen.'); return; }
      entries.push(mode.kind === 'core' ? { coreType, product: product.trim(), celsius, action: action || undefined } : { deviceId: row.key, celsius, action: action || undefined });
    }
    if (!entries.length) { setError('Bitte mindestens eine Temperatur eintragen.'); return; }
    setBusy(true);
    const answer = await recordRound(db, tenantId, mode.kind === 'round'
      ? { round: mode.round, initials, entries, businessDate: mode.businessDate }
      : mode.kind === 'backfill'
        ? { round: backfillRound, initials, entries, businessDate: backfillDate, backfill: true }
        : { round: 'spot', initials, entries });
    setBusy(false);
    if (!answer.ok) { setError(answer.error); return; }
    keepInitials(initials);
    reset();
    onSaved();
  }

  const title = mode.kind === 'round' ? `Temperaturen eintragen · ${ROUND_LABELS[mode.round]}` : mode.kind === 'backfill' ? 'Temperaturen nachtragen' : 'Kerntemperatur (Stichprobe)';
  const subtitle = mode.kind === 'round' ? `${formatDate(mode.businessDate)} · Messzeit wird beim Speichern festgehalten` : undefined;
  return <Sheet open={open} onClose={onClose} title={title} subtitle={subtitle} dirty={!reminder && dirty} error={error} onSubmit={e => void submit(e)} className="haccp-sheet"
    footer={close => <>
      {reminder
        ? <Button variant="secondary" onClick={onClose}>Später erinnern ({SNOOZE_MINUTES} Min.)</Button>
        : <Button variant="secondary" onClick={close}>Abbrechen</Button>}
      <Button type="submit" busy={busy}>Speichern</Button>
    </>}>
    <div className="haccp-form">
      {reminder && <p className="haccp-lead">Zur {mode.kind === 'round' && mode.round === 'closing' ? 'Schließzeit' : 'Öffnung'} bitte die Temperaturen aller Kühlgeräte eintragen.
        Dieser Hinweis kommt wieder, bis alle eingetragen sind.</p>}
      {mode.kind === 'backfill' && <>
        <Notice tone="warn">{BACKFILL_HINT}</Notice>
        <div className="form-grid">
          <Field label="Tag der Messung" hint={`ab ${formatDate(BACKFILL_EARLIEST)}`}>{(id, describedBy) =>
            <input id={id} aria-describedby={describedBy} type="date" min={BACKFILL_EARLIEST} max={today} required value={backfillDate} onChange={e => setBackfillDate(e.target.value)} />}</Field>
          <div className="field"><span className="field-label">Zeitpunkt</span>
            <Segmented label="Zeitpunkt" value={backfillRound} onChange={setBackfillRound}
              options={(['opening', 'closing'] as const).map(r => ({ value: r, label: BACKFILL_SLOT_LABELS[r] }))} /></div>
        </div>
        <p className="haccp-hint">Gespeichert als „nachgetragen am {formatDate(today)} von {initials.trim() || '…'}“, ohne Uhrzeit der Messung. So steht es auch in der Monatsliste.</p>
      </>}
      {mode.kind === 'core' && <div className="form-grid">
        <Field label="Art">{id => <Select id={id} value={coreType} onChange={e => setCoreType(e.target.value)}>
          {CORE_TYPES.map(c => <option key={c.type} value={c.type}>{c.label} (≥ {c.min} °C)</option>)}</Select>}</Field>
        <Field label="Produkt">{id => <input id={id} maxLength={80} autoComplete="off" value={product} placeholder="z. B. Köfte im Brot" onChange={e => setProduct(e.target.value)} />}</Field>
      </div>}
      {mode.kind !== 'core' && !active.length && <EmptyState compact title="Noch keine Kühlgeräte angelegt." >Inhaber oder Admin legen sie im Admin unter Betrieb → Temperaturen → Geräte an.</EmptyState>}
      <div className="haccp-values">
        {rowsFor.map(row => <ValueField key={row.key} label={row.label} limit={row.limit} value={values[row.key] ?? ''} action={actions[row.key] ?? ''} showErrors={showErrors}
          before={'before' in row ? row.before : []}
          onValue={v => setValues(s => ({ ...s, [row.key]: v }))} onAction={v => setActions(s => ({ ...s, [row.key]: v }))} />)}
      </div>
      <Field label="Kürzel" hint="Wer misst (wird mit Datum und Uhrzeit gespeichert).">{(id, describedBy) =>
        <input id={id} aria-describedby={describedBy} maxLength={40} autoComplete="off" required value={initials} onChange={e => setInitials(e.target.value)} />}</Field>
    </div>
  </Sheet>;
}

// ---------------------------------------------------------------------------------------------
// The reminder dialog of the kitchen host
// ---------------------------------------------------------------------------------------------
// Opens by itself while a round is due (dueRound: opening and closing per the reminder setting) and comes back until
// every device has its value. "Später erinnern" (and ✕, Escape) hides it for 15 minutes on this device only; there is no
// way to dismiss it for good. Paused while another HACCP dialog of the page is open.
export function HaccpReminder({ db, tenantId, haccp, paused = false }:
  { db: any; tenantId: string; haccp: ReturnType<typeof useHaccpDay>; paused?: boolean }) {
  const { day, now, reload } = haccp;
  const [snoozes, setSnoozes] = useState<Record<string, number>>({});
  const due = day ? dueRound({ hours: day.hours, devices: day.devices, readings: day.readings, settings: day.settings, now, timeZone: day.timeZone }) : null;
  if (!day || !due || paused || snoozed(snoozes[dueKey(due)], now)) return null;
  const snooze = () => setSnoozes(s => ({ ...s, [dueKey(due)]: snoozeUntil(new Date()) }));
  const mode: EntryMode = { kind: 'round', round: due.round, businessDate: due.businessDate };
  return <EntrySheet db={db} tenantId={tenantId} devices={day.devices} readings={day.readings} mode={mode} today={day.today} open reminder onClose={snooze} onSaved={reload} />;
}

// ---------------------------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------------------------
type PageTab = 'today' | 'history' | 'devices';

function DayValues({ list }: { list: HaccpReading[] }) {
  if (!list.length) return <span className="muted">—</span>;
  return <span className="haccp-cell">{list.map(r => <span key={r.id} className={r.out_of_limit ? 'haccp-out' : undefined}>
    {formatCelsius(r.celsius)}<small>{r.is_backfill ? ' · nachgetragen' : r.measured_at ? ` · ${formatTime(r.measured_at)}` : ''}{r.source === 'sensor' ? ' · Funk' : r.recorded_by_name ? ` · ${r.recorded_by_name}` : ''}</small>
    {r.corrective_action && <small className="haccp-action">Maßnahme: {r.corrective_action}</small>}</span>)}</span>;
}

export default function HaccpPage({ db, tenantId, role, tenantName, haccp: shared, onDialog }:
  { db: any; tenantId: string; role: Role | null; tenantName: string; haccp?: ReturnType<typeof useHaccpDay>; onDialog?: (open: boolean) => void }) {
  const own = useHaccpDay(db, tenantId, !shared);
  const haccp = shared ?? own;
  const { day, error, now, reload } = haccp;
  const manager = isManager(role);
  const [tab, setTab] = useState<PageTab>('today');
  const [entry, setEntry] = useState<EntryMode | null>(null);
  const [saved, setSaved] = useState('');
  useEffect(() => { onDialog?.(!!entry); }, [entry]);
  useEffect(() => () => onDialog?.(false), []);
  const tabs = manager ? [{ id: 'today' as const, label: 'Heute' }, { id: 'history' as const, label: 'Verlauf & Export' }, { id: 'devices' as const, label: 'Geräte' }] : null;
  const today = day?.today ?? '';
  const todays = (day?.readings ?? []).filter(r => r.business_date === today);
  const open = (mode: EntryMode) => { setSaved(''); setEntry(mode); };

  return <div className="haccp-page">
    <PageHeader title="Temperaturen" description="HACCP-Temperaturprotokoll: Kühlgeräte bei Öffnung und Schluss, Kerntemperatur als Stichprobe."
      actions={tab === 'today' && day && <>
        <Button variant="secondary" onClick={() => open({ kind: 'backfill' })}>Nachtragen</Button>
        <Button variant="secondary" onClick={() => open({ kind: 'core' })}>Kerntemperatur</Button>
        <Button variant="secondary" onClick={() => open({ kind: 'round', round: 'closing', businessDate: today })}>Schluss eintragen</Button>
        <Button onClick={() => open({ kind: 'round', round: 'opening', businessDate: today })}>Öffnung eintragen</Button>
      </>} />
    {tabs && <Tabs label="Temperaturen" tabs={tabs} value={tab} onChange={setTab} panelId="haccp-panel" />}
    <div {...(tabs ? tabPanelProps('haccp-panel', tab) : {})} className="page-stack">
      {tab === 'today' && <>
        {error && <Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={reload}>Erneut laden</Button>}>{error}</Notice>}
        {saved && <Notice tone="ok">{saved}</Notice>}
        {!day && !error && <EmptyState compact title="Lädt …" />}
        {day && <AlarmPanel db={db} tenantId={tenantId} day={day} onChanged={reload} onDialog={open => onDialog?.(open || !!entry)} />}
        {day && <TodayView day={day} todays={todays} manager={manager} onDevices={() => setTab('devices')} />}
      </>}
      {tab === 'history' && manager && <HistoryView db={db} tenantId={tenantId} tenantName={tenantName} day={day} now={now} />}
      {tab === 'devices' && manager && <DevicesView db={db} tenantId={tenantId} settings={day?.settings ?? null} onChange={reload} />}
      {tab !== 'today' && day && day.alarms.some(a => !a.closed_at) && <Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={() => setTab('today')}>Ansehen</Button>}>
        Offene Alarme der Funk-Thermometer: {day.alarms.filter(a => !a.closed_at).length}</Notice>}
    </div>
    {day && entry && <EntrySheet db={db} tenantId={tenantId} devices={day.devices} readings={day.readings} mode={entry} today={today} open onClose={() => setEntry(null)}
      onSaved={() => { setEntry(null); setSaved('Gespeichert.'); reload(); }} />}
  </div>;
}

function TodayView({ day, todays, manager, onDevices }: { day: HaccpDay; todays: HaccpReading[]; manager: boolean; onDevices: () => void }) {
  const active = day.devices.filter(d => d.is_active);
  if (!active.length) return <EmptyState icon="haccp" title="Noch keine Kühlgeräte angelegt."
    action={manager ? <Button onClick={onDevices}>Geräte anlegen</Button> : undefined}>
    {manager ? 'Lege die Kühlgeräte mit ihrem Grenzwert an (z. B. Kühlung ≤ 7 °C, Hackfleisch ≤ 2 °C, Geflügel ≤ 4 °C, Tiefkühlung ≤ -18 °C).'
      : 'Inhaber oder Admin legen die Kühlgeräte im Admin an.'}</EmptyState>;
  const core = todays.filter(r => r.kind === 'core');
  const of = (id: string, round: string) => todays.filter(r => r.device_id === id && r.round === round && r.source !== 'sensor');
  // A round typed in wins; otherwise the thermometer's first value in the round's window stands for it.
  const roundValues = (d: HaccpDevice, round: DueRound) => {
    const manual = of(d.id, round);
    if (manual.length || !isSensorDevice(d)) return manual;
    const sensor = sensorRoundValue(day.readings, d.id, day.today, round, day.hours, day.timeZone);
    return sensor ? [sensor] : [];
  };
  const radio = active.some(isSensorDevice);
  const sensorToday = (id: string) => day.readings.filter(r => r.source === 'sensor' && r.device_id === id && r.business_date === day.today);
  const latest = (id: string) => day.readings.filter(r => r.source === 'sensor' && r.device_id === id && r.measured_at)
    .sort((a, b) => (b.measured_at ?? '').localeCompare(a.measured_at ?? ''))[0];
  return <>
    <DataTable foot={`${formatDate(day.today)} · Werte außerhalb des Grenzwerts sind rot.${radio ? ' Funk: automatisch gemessen, alle 15 Minuten.' : ''}`}>
      <table className="tbl tbl-stack haccp-today">
        <thead><tr><th>Gerät</th><th>Grenzwert</th>{radio && <th>Funk (zuletzt)</th>}<th>Öffnung</th><th>Schluss</th><th>Weitere</th></tr></thead>
        <tbody>{active.map(d => {
          const last = latest(d.id);
          const values = sensorToday(d.id).map(r => Number(r.celsius));
          return <tr key={d.id}>
          <td><strong>{d.name}</strong><span className="sub">{kindLabel(d.kind)}{d.sensor_name ? ` · Funk: ${d.sensor_name}` : ''}</span></td>
          <td className="m-inline">{limitText('max', d.max_celsius)}</td>
          {radio && <td>{isSensorDevice(d)
            ? last ? <span className="haccp-cell"><span className={last.out_of_limit ? 'haccp-out' : undefined}>{formatCelsius(last.celsius)}</span>
                <small>{formatDateTime(last.measured_at, day.timeZone)}{last.sensor_unchanged ? ' · Werte unverändert' : ''}{values.length > 1 ? ` · heute ${formatCelsius(Math.min(...values)).replace(' °C', '')} bis ${formatCelsius(Math.max(...values))}` : ''}</small></span>
              : <span className="muted">noch kein Wert</span>
            : <span className="muted">—</span>}</td>}
          <td><DayValues list={roundValues(d, 'opening')} /></td>
          <td><DayValues list={roundValues(d, 'closing')} /></td>
          <td><DayValues list={of(d.id, 'spot')} /></td>
        </tr>; })}</tbody>
      </table>
    </DataTable>
    {core.length > 0 && <Panel className="panel-card" title="Kerntemperatur heute">
      <ul className="haccp-core-list">{core.map(r => <li key={r.id}><strong>{r.product}</strong> ({coreLabel(r.core_type)}, {limitText('min', r.limit_celsius)}): <DayValues list={[r]} /></li>)}</ul>
    </Panel>}
  </>;
}

// ---------------------------------------------------------------------------------------------
// Verlauf & Export (owners and admins)
// ---------------------------------------------------------------------------------------------
function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function HistoryView({ db, tenantId, tenantName, day, now }: { db: any; tenantId: string; tenantName: string; day: HaccpDay | null; now: Date }) {
  const today = day?.today ?? new Date().toISOString().slice(0, 10);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [readings, setReadings] = useState<HaccpReading[] | null>(null);
  const [devices, setDevices] = useState<HaccpDevice[] | null>(null);
  const [alarms, setAlarms] = useState<SensorAlarm[]>([]);
  const [error, setError] = useState('');
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    let live = true;
    setReadings(null); setError('');
    void Promise.all([loadMonth(db, tenantId, month), loadDevices(db, tenantId), loadMonthAlarms(db, tenantId, month)]).then(([r, d, a]) => {
      if (!live) return;
      if (!r || !d) { setError('Der Verlauf konnte nicht geladen werden.'); return; }
      setReadings(r); setDevices(d); setAlarms(a ?? []);
    });
    return () => { live = false; };
  }, [db, tenantId, month]);
  const report = useMemo(() => readings && devices && day
    ? buildMonthReport({ month, devices, readings, hours: day.hours, settings: day.settings, now, timeZone: day.timeZone, alarms }) : null, [readings, devices, alarms, day, month, now]);
  // Only the list is printed while body.haccp-printing is set (haccp.css).
  useEffect(() => {
    if (!printing) return;
    document.body.classList.add('haccp-printing');
    const done = () => { document.body.classList.remove('haccp-printing'); setPrinting(false); };
    window.addEventListener('afterprint', done, { once: true });
    const timer = setTimeout(() => { try { window.print(); } catch { done(); } }, 0);
    return () => { clearTimeout(timer); window.removeEventListener('afterprint', done); document.body.classList.remove('haccp-printing'); };
  }, [printing]);
  return <>
    <Panel className="panel-card" title="Monatsliste" description="Für die Lebensmittelkontrolle: wie die Papierliste, je Gerät ein Blatt. Einträge werden mindestens 2 Jahre aufbewahrt und nie automatisch gelöscht."
      actions={<div className="haccp-history-actions">
        <label className="haccp-month"><span className="sr-only">Monat</span>
          <input type="month" aria-label="Monat" min="2026-11" max={today.slice(0, 7)} value={month} onChange={e => e.target.value && setMonth(e.target.value)} /></label>
        <Button variant="secondary" icon="download" disabled={!report} onClick={() => report && download(reportCsv(report, day?.timeZone), `temperaturen-${month}.csv`)}>CSV</Button>
        <Button icon="printer" disabled={!report || printing} onClick={() => setPrinting(true)}>Drucken / Als PDF sichern</Button>
      </div>}>
      {error && <div className="panel-body"><Notice tone="danger">{error}</Notice></div>}
      {!report && !error && <EmptyState compact title="Lädt …" />}
      {report && <div className="key-figures haccp-figures">
        <KeyFigure label="Einträge" value={readings?.length ?? 0} hint={report.sensorValues ? `davon ${report.sensorValues} per Funk` : undefined} />
        <KeyFigure label="Außerhalb Grenzwert" value={report.outOfLimit} tone={report.outOfLimit ? 'danger' : 'neutral'} hint={report.alarms ? 'Funk-Alarme zählen je Alarm' : 'jeweils mit Maßnahme'} />
        <KeyFigure label="Nachgetragen" value={report.backfilled} />
        <KeyFigure label="Nicht erfasst" value={report.missing} tone={report.missing ? 'danger' : 'neutral'} hint="fällige Runden ohne Wert" />
      </div>}
    </Panel>
    {report && <div className="haccp-paper"><HaccpList report={report} tenantName={tenantName} /></div>}
    {printing && report && createPortal(<div className="haccp-print"><HaccpList report={report} tenantName={tenantName} /></div>, document.body)}
  </>;
}

function CellView({ cell, part }: { cell: ReportCell; part: 'value' | 'time' | 'name' }) {
  if (!('values' in cell)) {
    if (part !== 'value') return null;
    return cell.gap === 'missing' ? <span className="haccp-gap">{NOT_RECORDED}</span> : cell.gap === 'closed' ? <span className="muted">Ruhetag</span> : null;
  }
  if (part === 'value') return <>{cell.values.map((r, i) => <Fragment key={r.id}>{i > 0 && ' / '}<span className={r.out_of_limit ? 'haccp-out' : undefined}>{formatCelsius(r.celsius).replace(' °C', '')}{r.out_of_limit ? ' !' : ''}{r.is_backfill ? ' N' : ''}{r.source === 'sensor' ? ' F' : ''}</span></Fragment>)}</>;
  if (part === 'time') return <>{cell.values.map(r => r.is_backfill ? 'N' : formatTime(r.measured_at)).join(' / ')}</>;
  return <>{[...new Set(cell.values.map(r => r.source === 'sensor' ? 'Funk' : r.recorded_by_name ?? ''))].join(', ')}</>;
}

// The monthly list in the layout of a paper HACCP list: per device a sheet (head with business, device, kind, limit and
// month; a row per day with Öffnung and Schluss: °C, Uhrzeit, Kürzel; Maßnahme / Bemerkung), then the core temperature
// checks, the legend and the signature line.
export function HaccpList({ report, tenantName }: { report: MonthReport; tenantName: string }) {
  return <div className="haccp-list">
    {report.devices.length === 0 && <p>Keine Kühlgeräte in diesem Monat.</p>}
    {report.devices.map(({ device, rows }) => <section key={device.id} className="haccp-sheet-page">
      <header className="haccp-list-head">
        <h2>Temperaturkontrolle Kühlgeräte</h2>
        <dl><div><dt>Betrieb</dt><dd>{tenantName}</dd></div><div><dt>Monat</dt><dd>{monthLabel(report.month)}</dd></div>
          <div><dt>Gerät</dt><dd>{device.name} ({kindLabel(device.kind)})</dd></div><div><dt>Grenzwert</dt><dd>{limitText('max', device.max_celsius)}</dd></div></dl>
      </header>
      <table className="haccp-list-table">
        <thead>
          <tr><th rowSpan={2}>Tag</th><th colSpan={3}>Öffnung</th><th colSpan={3}>Schluss</th><th rowSpan={2}>Maßnahme / Bemerkung</th></tr>
          <tr><th>°C</th><th>Uhrzeit</th><th>Kürzel</th><th>°C</th><th>Uhrzeit</th><th>Kürzel</th></tr>
        </thead>
        <tbody>{rows.map(row => <tr key={row.date}>
          <td>{formatDate(row.date).slice(0, 6)}</td>
          <td><CellView cell={row.opening} part="value" /></td><td><CellView cell={row.opening} part="time" /></td><td><CellView cell={row.opening} part="name" /></td>
          <td><CellView cell={row.closing} part="value" /></td><td><CellView cell={row.closing} part="time" /></td><td><CellView cell={row.closing} part="name" /></td>
          <td>{row.notes.join(' · ')}</td>
        </tr>)}</tbody>
      </table>
      <Legend />
    </section>)}
    <section className="haccp-sheet-page">
      <header className="haccp-list-head"><h2>Kerntemperatur (Stichproben)</h2>
        <dl><div><dt>Betrieb</dt><dd>{tenantName}</dd></div><div><dt>Monat</dt><dd>{monthLabel(report.month)}</dd></div>
          <div><dt>Grenzwerte</dt><dd>{CORE_TYPES.map(c => `${c.label} ≥ ${c.min} °C`).join(' · ')}</dd></div></dl></header>
      {report.core.length === 0 ? <p>Keine Stichproben in diesem Monat.</p> : <table className="haccp-list-table">
        <thead><tr><th>Tag</th><th>Uhrzeit</th><th>Produkt</th><th>Art</th><th>°C</th><th>Grenzwert</th><th>Maßnahme</th><th>Kürzel</th></tr></thead>
        <tbody>{report.core.map(r => <tr key={r.id}>
          <td>{formatDate(r.business_date).slice(0, 6)}</td><td>{formatTime(r.measured_at)}</td><td>{r.product}</td><td>{coreLabel(r.core_type)}</td>
          <td className={r.out_of_limit ? 'haccp-out' : undefined}>{formatCelsius(r.celsius).replace(' °C', '')}{r.out_of_limit ? ' !' : ''}</td>
          <td>{limitText('min', r.limit_celsius)}</td><td>{r.corrective_action ?? ''}</td><td>{r.recorded_by_name ?? ''}</td>
        </tr>)}</tbody>
      </table>}
      <Legend />
    </section>
  </div>;
}

function Legend() {
  return <footer className="haccp-list-foot">
    <p>! außerhalb des Grenzwerts (Maßnahme daneben) · N nachgetragen (aus Notizen eingetragen, ohne Uhrzeit der Messung; Eingabezeit und Person
      in der Bemerkung) · F Funk-Thermometer (automatisch gemessen; Anzahl, Spanne, Alarme und ihre Maßnahmen in der Bemerkung) · „{NOT_RECORDED}“: an einem
      offenen Tag kein Wert eingetragen.</p>
    <div className="haccp-sign"><span>Geprüft (Datum, Unterschrift)</span></div>
  </footer>;
}

// ---------------------------------------------------------------------------------------------
// Geräte and Erinnerung (owners and admins)
// ---------------------------------------------------------------------------------------------
const emptyDraft = (sort: number): DeviceDraft => ({ name: '', kind: 'cooling', max_celsius: defaultMax('cooling'), is_active: true, sort_order: sort, external_id: null });

function DevicesView({ db, tenantId, settings, onChange }: { db: any; tenantId: string; settings: HaccpSettings | null; onChange: () => void }) {
  const [devices, setDevices] = useState<HaccpDevice[] | null>(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState<DeviceDraft | null>(null);
  const [limitInput, setLimitText] = useState('');
  const [sheetError, setSheetError] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    const list = await loadDevices(db, tenantId);
    if (!list) { setError('Die Geräte konnten nicht geladen werden.'); return; }
    setError(''); setDevices(list);
  }
  useEffect(() => { void load(); }, [db, tenantId]);
  function edit(d: DeviceDraft) { setDraft(d); setLimitText(String(d.max_celsius).replace('.', ',')); setSheetError(''); }
  async function store(e: FormEvent) {
    e.preventDefault();
    if (!draft || busy) return;
    const limit = parseCelsius(limitInput);
    if (!draft.name.trim()) { setSheetError('Bitte einen Namen angeben.'); return; }
    if (limit == null || limit < -40 || limit > 15) { setSheetError('Bitte einen Grenzwert zwischen -40 und 15 °C angeben.'); return; }
    setBusy(true);
    const answer = await saveDevice(db, tenantId, { ...draft, max_celsius: limit });
    setBusy(false);
    if (!answer.ok) { setSheetError(answer.error); return; }
    setDraft(null); void load(); onChange();
  }
  async function remove() {
    if (!draft?.id || busy) return;
    setBusy(true);
    const answer = await deleteDevice(db, tenantId, draft.id);
    setBusy(false);
    if (!answer.ok) { setSheetError(answer.error); return; }
    setDraft(null); void load(); onChange();
  }
  return <>
    {error && <Notice tone="danger">{error}</Notice>}
    <DataTable toolbar={<><strong>Kühlgeräte</strong><span className="haccp-spacer" />
      <Button size="sm" icon="plus" onClick={() => edit(emptyDraft((devices?.length ?? 0) + 1))}>Gerät</Button></>}>
      <table className="tbl tbl-stack">
        <thead><tr><th>Name</th><th>Art</th><th>Grenzwert</th><th>Status</th><th className="w0" /></tr></thead>
        <tbody>{(devices ?? []).map(d => <tr key={d.id}>
          <td><strong>{d.name}</strong>{d.external_id && <span className="sub">{isSensorDevice(d) ? `Funk-Thermometer: ${d.sensor_name ?? d.external_id}` : `Thermometer-ID ${d.external_id}`}</span>}</td>
          <td className="m-inline">{kindLabel(d.kind)}</td><td className="m-inline">{limitText('max', d.max_celsius)}</td>
          <td className="m-right"><StatusBadge tone={d.is_active ? 'ok' : 'neutral'}>{d.is_active ? 'aktiv' : 'aus'}</StatusBadge></td>
          <td className="w0"><Button variant="ghost" size="sm" icon="edit" onClick={() => edit({ ...d })}>Bearbeiten</Button></td>
        </tr>)}</tbody>
      </table>
      {devices && !devices.length && <EmptyState compact title="Noch keine Geräte.">Vorlage aus dem HACCP-Konzept: Kühlung ≤ 7 °C, Hackfleisch ≤ 2 °C, Geflügel ≤ 4 °C, Tiefkühlung ≤ -18 °C.</EmptyState>}
    </DataTable>
    {devices && <SensorPanel db={db} tenantId={tenantId} devices={devices} settings={settings} onChange={() => { void load(); onChange(); }} />}
    {settings && <ReminderPanel db={db} tenantId={tenantId} settings={settings} onChange={onChange} />}
    <Sheet open={!!draft} onClose={() => setDraft(null)} title={draft?.id ? 'Gerät bearbeiten' : 'Neues Kühlgerät'} error={sheetError} onSubmit={e => void store(e)}
      note={draft?.id ? 'Ältere Einträge behalten Name und Grenzwert von damals.' : undefined}
      footer={close => <>{draft?.id && <Button variant="danger" onClick={() => void remove()}>Löschen</Button>}
        <Button variant="secondary" onClick={close}>Abbrechen</Button><Button type="submit" busy={busy}>Speichern</Button></>}>
      {draft && <div className="haccp-form">
        <Field label="Name">{id => <input id={id} maxLength={60} required autoComplete="off" value={draft.name} placeholder="z. B. Kühlschrank Küche" onChange={e => setDraft({ ...draft, name: e.target.value })} />}</Field>
        <Field label="Art">{id => <Select id={id} value={draft.kind} onChange={e => {
          const kind = e.target.value;
          // The limit follows the kind unless it was changed by hand.
          if (parseCelsius(limitInput) === defaultMax(draft.kind)) setLimitText(String(defaultMax(kind)).replace('.', ','));
          setDraft({ ...draft, kind });
        }}>{DEVICE_KINDS.map(k => <option key={k.kind} value={k.kind}>{k.label} (≤ {k.defaultMax} °C)</option>)}</Select>}</Field>
        <Field label="Grenzwert (höchstens, °C)">{id => <input id={id} inputMode="decimal" required value={limitInput} onChange={e => setLimitText(e.target.value)} />}</Field>
        <Field label="Reihenfolge">{id => <input id={id} type="number" min={0} max={9999} value={draft.sort_order} onChange={e => setDraft({ ...draft, sort_order: Math.max(0, Math.min(9999, Number(e.target.value) || 0)) })} />}</Field>
        {draft.id && <p className="haccp-hint">Funk-Thermometer: {devices?.find(d => d.id === draft.id)?.sensor_name ?? (devices?.find(d => d.id === draft.id)?.sensor_provider ? draft.external_id : 'keins')}
          {' '}(zuordnen unten unter „Funk-Thermometer (SwitchBot)“).</p>}
        <Switch label="Aktiv" description="Ausgeschaltete Geräte werden nicht mehr abgefragt; ihre Einträge bleiben." checked={draft.is_active} onChange={e => setDraft({ ...draft, is_active: e.target.checked })} />
      </div>}
    </Sheet>
  </>;
}

type ReminderChoice = 'both' | 'opening' | 'closing';
const choiceOf = (s: HaccpSettings): ReminderChoice => (s.remindOpening && s.remindClosing ? 'both' : s.remindOpening ? 'opening' : 'closing');

function ReminderPanel({ db, tenantId, settings, onChange }: { db: any; tenantId: string; settings: HaccpSettings; onChange: () => void }) {
  const [choice, setChoice] = useState<ReminderChoice>(choiceOf(settings));
  const [message, setMessage] = useState('');
  useEffect(() => setChoice(choiceOf(settings)), [settings.remindOpening, settings.remindClosing]);
  async function pick(next: ReminderChoice) {
    setChoice(next); setMessage('');
    const answer = await saveSettings(db, tenantId, { ...settings, remindOpening: next !== 'closing', remindClosing: next !== 'opening' });
    setMessage(answer.ok ? 'Gespeichert.' : answer.error);
    if (answer.ok) onChange(); else setChoice(choiceOf(settings));
  }
  return <Panel className="panel-card" title="Erinnerung in der Küchen-App"
    description="Ein Dialog erscheint in jedem Reiter, bis die Temperaturen eingetragen sind (Öffnung: ab 30 Min. vor Öffnung; Schluss: ab 30 Min. vor Ladenschluss, nach den Öffnungszeiten unter Einstellungen). „Später erinnern“ verschiebt ihn um 15 Minuten.">
    <div className="panel-body haccp-reminder-setting">
      <Segmented label="Erinnerung" value={choice} onChange={v => void pick(v)} options={[
        { value: 'both', label: '2× täglich (Öffnung + Schluss)' }, { value: 'opening', label: '1× täglich (Öffnung)' }, { value: 'closing', label: '1× täglich (Schluss)' }]} />
      {message && <small role="status">{message}</small>}
    </div>
  </Panel>;
}


// ---------------------------------------------------------------------------------------------
// Alarms of the radio thermometers (everyone who records temperatures)
// ---------------------------------------------------------------------------------------------
function alarmText(a: SensorAlarm, timeZone: string): string {
  if (a.kind === 'missing' && a.values_unchanged) {
    return `Werte unverändert seit ${formatDateTime(a.started_at, timeZone)}${a.last_celsius != null ? ` (immer ${formatCelsius(a.last_celsius)})` : ''}. Sensor, Batterie und Hub prüfen; bis dahin von Hand messen.`;
  }
  if (a.kind === 'missing') {
    return `Kein Wert seit ${formatDateTime(a.started_at, timeZone)}${a.last_celsius != null ? ` · letzter Wert ${formatCelsius(a.last_celsius)}` : ''}. Batterie, Hub und WLAN prüfen; bis dahin von Hand messen.`;
  }
  const since = `seit ${formatDateTime(a.started_at, timeZone)}`;
  return a.ended_at
    ? `${since} bis ${formatTime(a.ended_at, timeZone)} über ${limitText('max', a.limit_celsius)}, höchstens ${formatCelsius(a.peak_celsius)}. Jetzt ${formatCelsius(a.last_celsius)}: Maßnahme eintragen.`
    : `${formatCelsius(a.last_celsius)} ${since} (Grenzwert ${limitText('max', a.limit_celsius)}, höchstens ${formatCelsius(a.peak_celsius)}).`;
}

function AlarmPanel({ db, tenantId, day, onChanged, onDialog }:
  { db: any; tenantId: string; day: HaccpDay; onChanged: () => void; onDialog?: (open: boolean) => void }) {
  const open = day.alarms.filter(a => !a.closed_at).sort((a, b) => (a.kind === b.kind ? b.started_at.localeCompare(a.started_at) : a.kind === 'out_of_range' ? -1 : 1));
  const [closing, setClosing] = useState<SensorAlarm | null>(null);
  useEffect(() => { onDialog?.(!!closing); }, [closing]);
  if (!open.length && !closing) return null;
  return <>
    {open.length > 0 && <Panel className="panel-card haccp-alarms" title={`Alarme der Funk-Thermometer (${open.length})`}
      description="Über dem Grenzwert: prüfen, handeln und die Maßnahme eintragen. Ohne Maßnahme bleibt der Alarm offen. Der Inhaber bekommt jeden neuen Alarm per E-Mail.">
      <ul className="haccp-alarm-list">{open.map(a => <li key={a.id} className={`haccp-alarm haccp-alarm-${a.kind}${a.ended_at ? ' haccp-alarm-ended' : ''}`}>
        <div className="haccp-alarm-text">
          <strong>{a.device_name}</strong>{' '}
          <StatusBadge tone={a.kind === 'out_of_range' && !a.ended_at ? 'danger' : 'warn'} dot>
            {a.kind === 'out_of_range' ? (a.ended_at ? 'wieder im Grenzwert' : 'über dem Grenzwert') : a.values_unchanged ? 'Werte unverändert' : 'kein Wert'}</StatusBadge>
          <span className="sub">{alarmText(a, day.timeZone)}</span>
        </div>
        <Button size="sm" variant={a.kind === 'out_of_range' ? 'primary' : 'secondary'} onClick={() => setClosing(a)}>
          {a.kind === 'out_of_range' ? 'Maßnahme eintragen' : 'Erledigt'}</Button>
      </li>)}</ul>
    </Panel>}
    {closing && <AlarmSheet db={db} tenantId={tenantId} alarm={closing} timeZone={day.timeZone} onClose={() => setClosing(null)}
      onSaved={() => { setClosing(null); onChanged(); }} />}
  </>;
}

function AlarmSheet({ db, tenantId, alarm, timeZone, onClose, onSaved }:
  { db: any; tenantId: string; alarm: SensorAlarm; timeZone: string; onClose: () => void; onSaved: () => void }) {
  const [action, setAction] = useState('');
  const [initials, setInitials] = useState(readInitials);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const needsAction = alarm.kind === 'out_of_range';
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (needsAction && !actionValid(action)) { setError('Bitte die Maßnahme eintragen (mind. 3 Zeichen).'); return; }
    if (!initialsValid(initials)) { setError('Bitte dein Kürzel eintragen.'); return; }
    setBusy(true);
    const answer = await closeAlarm(db, tenantId, alarm.id, action, initials);
    setBusy(false);
    if (!answer.ok) { setError(answer.error); return; }
    keepInitials(initials);
    onSaved();
  }
  return <Sheet open onClose={onClose} title={needsAction ? `Maßnahme · ${alarm.device_name}` : `Alarm erledigt · ${alarm.device_name}`}
    subtitle={alarmText(alarm, timeZone)} dirty={!!action.trim()} error={error} onSubmit={e => void submit(e)} className="haccp-sheet"
    footer={close => <><Button variant="secondary" onClick={close}>Abbrechen</Button><Button type="submit" busy={busy}>Speichern</Button></>}>
    <div className="haccp-form">
      <Field label={needsAction ? 'Maßnahme (Pflicht)' : 'Bemerkung (optional)'}>{(id, describedBy) =>
        <textarea id={id} aria-describedby={describedBy} rows={3} maxLength={500} required={needsAction} value={action} autoFocus
          placeholder={needsAction ? 'z. B. Tür war offen, geschlossen, Ware umgelagert, nach 30 Min. 5,1 °C gemessen' : 'z. B. Batterie getauscht'}
          onChange={e => setAction(e.target.value)} />}</Field>
      <Field label="Kürzel" hint="Wer die Maßnahme eingetragen hat (wird mit Datum und Uhrzeit gespeichert).">{(id, describedBy) =>
        <input id={id} aria-describedby={describedBy} maxLength={40} autoComplete="off" required value={initials} onChange={e => setInitials(e.target.value)} />}</Field>
    </div>
  </Sheet>;
}

// ---------------------------------------------------------------------------------------------
// Funk-Thermometer (SwitchBot): connection, mapping and alarm delays (owners and admins)
// ---------------------------------------------------------------------------------------------
const ALARM_DELAYS = [0, 15, 30, 45, 60, 90, 120];
const MISSING_DELAYS = [30, 60, 90, 120, 180, 240];
const minutesLabel = (m: number) => (m === 0 ? 'sofort' : m < 60 || m % 60 ? `${m} Min.` : `${m / 60} Std.`);

export function SensorPanel({ db, tenantId, devices, settings, onChange }:
  { db: any; tenantId: string; devices: HaccpDevice[]; settings: HaccpSettings | null; onChange: () => void }) {
  const [status, setStatus] = useState<SensorStatus | null>(null);
  const [thermometers, setThermometers] = useState<SwitchBotThermometer[] | null>(null);
  const [token, setToken] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger' | 'info'; text: string } | null>(null);
  async function refreshStatus() { setStatus(await loadSensorStatus(db, tenantId)); }
  async function loadThermometers() {
    const answer = await switchBotCall<{ devices: SwitchBotThermometer[] }>(db, 'devices', tenantId);
    if (answer.ok) setThermometers(answer.data.devices); else setMessage({ tone: 'danger', text: answer.error });
  }
  useEffect(() => { void refreshStatus(); }, [db, tenantId]);
  useEffect(() => { if (status?.connected && !thermometers) void loadThermometers(); }, [status?.connected]);

  async function connect(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy('connect'); setMessage(null);
    const answer = await switchBotCall<{ devices: SwitchBotThermometer[] }>(db, 'connect', tenantId, { token: token.trim(), secret: secret.trim() });
    // The credentials leave the page either way; they are never shown again.
    setToken(''); setSecret(''); setBusy('');
    if (!answer.ok) { setMessage({ tone: 'danger', text: answer.error }); return; }
    setThermometers(answer.data.devices);
    setMessage({ tone: 'ok', text: `Verbunden. ${answer.data.devices.length} Thermometer gefunden: jetzt den Kühlgeräten zuordnen.` });
    void refreshStatus();
  }
  async function disconnect() {
    setBusy('disconnect'); setMessage(null);
    const answer = await switchBotCall(db, 'disconnect', tenantId);
    setBusy('');
    if (!answer.ok) { setMessage({ tone: 'danger', text: answer.error }); return; }
    setThermometers(null);
    setMessage({ tone: 'info', text: 'Getrennt. Token und Secret sind gelöscht; die Zuordnung bleibt für ein neues Verbinden.' });
    void refreshStatus();
  }
  async function poll() {
    setBusy('poll'); setMessage(null);
    const answer = await switchBotCall<{ stored: number; failed: number; devices: number }>(db, 'poll', tenantId);
    setBusy('');
    if (!answer.ok) { setMessage({ tone: 'danger', text: answer.error }); return; }
    setMessage({ tone: answer.data.failed ? 'info' : 'ok', text: `${answer.data.stored} ${answer.data.stored === 1 ? 'Wert' : 'Werte'} gespeichert`
      + `${answer.data.failed ? `, ${answer.data.failed} Thermometer ohne Antwort (offline?)` : ''}.` });
    void refreshStatus(); onChange();
  }
  async function map(thermometer: SwitchBotThermometer, deviceId: string) {
    setBusy(`map:${thermometer.id}`); setMessage(null);
    const previous = devices.find(d => isSensorDevice(d) && d.external_id === thermometer.id);
    let answer = previous && previous.id !== deviceId ? await setDeviceSensor(db, tenantId, previous.id, null, null) : { ok: true as const, data: null };
    if (answer.ok && deviceId && previous?.id !== deviceId) answer = await setDeviceSensor(db, tenantId, deviceId, thermometer.id, thermometer.name);
    setBusy('');
    if (!answer.ok) { setMessage({ tone: 'danger', text: answer.error }); return; }
    setMessage({ tone: 'ok', text: deviceId ? `${thermometer.name} misst jetzt ${devices.find(d => d.id === deviceId)?.name ?? 'das Gerät'}.` : `${thermometer.name} ist keinem Gerät mehr zugeordnet.` });
    void refreshStatus(); onChange();
  }
  async function saveDelay(patch: Partial<HaccpSettings>) {
    if (!settings) return;
    const answer = await saveSettings(db, tenantId, { ...settings, ...patch });
    setMessage(answer.ok ? { tone: 'ok', text: 'Gespeichert.' } : { tone: 'danger', text: answer.error });
    if (answer.ok) onChange();
  }

  const active = devices.filter(d => d.is_active);
  const unknown = devices.filter(d => isSensorDevice(d) && thermometers && !thermometers.some(t => t.id === d.external_id));
  return <Panel className="panel-card haccp-sensors" title="Funk-Thermometer (SwitchBot)"
    description="Die Thermometer messen alle 15 Minuten von selbst; jeder Wert steht im Protokoll (Funk). Bleibt ein Kühlgerät zu warm oder kommt kein Wert, gibt es einen Alarm hier, in der Küchen-App und per E-Mail an den Inhaber. Die Eingabe von Hand bleibt wie bisher."
    actions={status?.connected ? <StatusBadge tone={status.status === 'error' ? 'danger' : 'ok'} dot>{status.status === 'error' ? 'Zugang abgelehnt' : 'verbunden'}</StatusBadge> : undefined}>
    <div className="panel-body haccp-sensor-body">
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {!status && <p className="haccp-hint">Lädt …</p>}
      {status && !status.connected && <form className="haccp-sensor-connect" onSubmit={e => void connect(e)}>
        <p className="haccp-hint">In der SwitchBot-App: Profil → Einstellungen → App-Version 10× tippen → Entwickleroptionen. Token und Secret hier einfügen.
          Sie werden verschlüsselt gespeichert und nie wieder angezeigt. Für Tiefkühler den Indoor/Outdoor-Sensor mit Lithium-Batterien (bis −40 °C) und einen Hub nehmen.</p>
        <div className="form-grid">
          <Field label="Token">{id => <input id={id} type="password" autoComplete="new-password" spellCheck={false} required value={token} onChange={e => setToken(e.target.value)} />}</Field>
          <Field label="Secret">{id => <input id={id} type="password" autoComplete="new-password" spellCheck={false} required value={secret} onChange={e => setSecret(e.target.value)} />}</Field>
        </div>
        <div><Button type="submit" busy={busy === 'connect'}>Verbinden</Button></div>
      </form>}
      {status?.connected && <>
        <p className="haccp-hint">
          {status.lastSuccessAt ? `Letzte Antwort von SwitchBot: ${formatDateTime(status.lastSuccessAt)}. ` : ''}
          Abfragen heute: {status.callsToday.toLocaleString('de-DE')} von {status.dailyLimit.toLocaleString('de-DE')}.
          {status.status === 'error' ? ' SwitchBot lehnt Token oder Secret ab (oder das Tageslimit ist erreicht): bitte trennen und neu verbinden.' : ''}
        </p>
        <DataTable toolbar={<><strong>Thermometer im SwitchBot-Konto</strong><span className="haccp-spacer" />
          <Button size="sm" variant="secondary" busy={busy === 'poll'} disabled={!status.mappedDevices} onClick={() => void poll()}>Jetzt abfragen</Button>
          <Button size="sm" variant="ghost" onClick={() => void loadThermometers()}>Liste neu laden</Button></>}>
          <table className="tbl tbl-stack haccp-sensor-map">
            <thead><tr><th>Thermometer</th><th>Misst Kühlgerät</th></tr></thead>
            <tbody>{(thermometers ?? []).map(t => {
              const mapped = devices.find(d => isSensorDevice(d) && d.external_id === t.id);
              return <tr key={t.id}>
                <td><strong>{t.name}</strong><span className="sub">{t.type} · {t.id}{t.cloud ? '' : ' · Cloud-Dienst in der SwitchBot-App einschalten'}</span></td>
                <td><Select aria-label={`Kühlgerät für ${t.name}`} value={mapped?.id ?? ''} disabled={busy.startsWith('map')} onChange={e => void map(t, e.target.value)}>
                  <option value="">— nicht zugeordnet —</option>
                  {active.map(d => <option key={d.id} value={d.id}>{d.name} ({limitText('max', d.max_celsius)})</option>)}
                </Select></td>
              </tr>; })}</tbody>
          </table>
          {thermometers && !thermometers.length && <EmptyState compact title="Keine Thermometer im Konto.">In der SwitchBot-App Thermometer und Hub hinzufügen, dann „Liste neu laden“.</EmptyState>}
          {!thermometers && <EmptyState compact title="Lädt …" />}
        </DataTable>
        {unknown.length > 0 && <Notice tone="warn">Nicht mehr im SwitchBot-Konto: {unknown.map(d => `${d.sensor_name ?? d.external_id} (${d.name})`).join(', ')}. Diese Geräte bekommen keine Werte.</Notice>}
        {settings && <div className="form-grid">
          <Field label="Alarm, wenn zu warm" hint="Wie lange die Werte über dem Grenzwert bleiben dürfen, bevor es Alarm gibt.">{id =>
            <Select id={id} value={String(settings.sensorAlarmMinutes ?? DEFAULT_SENSOR_ALARM_MINUTES)} onChange={e => void saveDelay({ sensorAlarmMinutes: Number(e.target.value) })}>
              {ALARM_DELAYS.map(m => <option key={m} value={m}>{m === 0 ? 'sofort beim ersten Wert' : `nach ${minutesLabel(m)}`}</option>)}</Select>}</Field>
          <Field label="Alarm, wenn kein Wert kommt" hint="Funkloch, leere Batterie oder Hub ohne Strom.">{id =>
            <Select id={id} value={String(settings.sensorMissingMinutes ?? DEFAULT_SENSOR_MISSING_MINUTES)} onChange={e => void saveDelay({ sensorMissingMinutes: Number(e.target.value) })}>
              {MISSING_DELAYS.map(m => <option key={m} value={m}>nach {minutesLabel(m)}</option>)}</Select>}</Field>
        </div>}
        <div><Button variant="danger" size="sm" busy={busy === 'disconnect'} onClick={() => void disconnect()}>SwitchBot trennen</Button></div>
      </>}
    </div>
  </Panel>;
}
