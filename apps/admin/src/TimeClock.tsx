import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { correct, loadMonth, loadPins, loadRoster, punch, setPin, type CorrectionInput, type PinStatus, type Roster } from './timeClockApi';
import {
  ACTION_LABELS, CONFIRM_SECONDS, CORRECTION_LABELS, HINT_DISCLAIMER, HINT_LABELS, KINDS, KIND_LABELS, MISSING_HINTS, PIN_MAX, RETENTION_NOTE,
  actionsFor, buildMonthReport, decimalHours, effectiveEntries, formatDate, formatDateTime, formatHours, formatTime, fromLocalInput, localInput,
  monthCsv, monthLabel, pinProblem, punchMessage, roleLabel, shiftStatusLabel, staffName, tileStatus, weekdayOf,
  type ClockAction, type Correction, type MonthData, type MonthReport, type PunchAnswer, type RosterTile, type Shift, type StaffMonth, type TimeEntry,
} from './timeClockModel';
import { isManager, type Role } from './roleModel';
import Button from './ui/Button';
import DataTable from './ui/DataTable';
import EmptyState from './ui/EmptyState';
import Field, { Select } from './ui/Field';
import KeyFigure from './ui/KeyFigure';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';

// Zeiterfassung (docs/ZEITERFASSUNG.md). The time clock (TimeClockTerminal) on the shared devices only: the kitchen host's
// tab Stempeluhr and, for the counter tablet (cashier), Betrieb → Arbeitszeiten: tap your name, Kommen / Pause / Gehen,
// then your PIN; the database takes the server's time. Owners and admins get Arbeitszeiten as the monthly list per
// employee and for all (hours, breaks, days, hints), CSV and print / PDF for the tax advisor, and corrections with a
// reason (never an edit or a deletion); they never punch there. The PIN is set on Verwaltung → Personal (TimePinPanel). No agent on these pages; nothing here goes to Usta.

// After this long without a tap the clock goes back to the names, so the next person never punches for someone else.
const IDLE_SECONDS = 30;

type Step = { kind: 'list' } | { kind: 'person'; tile: RosterTile } | { kind: 'pin'; tile: RosterTile; action: ClockAction }
  | { kind: 'done'; answer: Extract<PunchAnswer, { ok: true }> };

export function TimeClockTerminal({ db, tenantId }: { db: any; tenantId: string }) {
  const [roster, setRoster] = useState<Roster | null>(null);
  const [error, setError] = useState('');
  const [step, setStep] = useState<Step>({ kind: 'list' });
  const [pin, setPinText] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [version, setVersion] = useState(0);
  const timeZone = roster?.timeZone ?? 'Europe/Berlin';
  // The keyboard (USB or Bluetooth on the tablet) types the PIN: the clock takes the focus when the keypad opens.
  const section = useRef<HTMLElement>(null);
  useEffect(() => { if (step.kind === 'pin') section.current?.focus(); }, [step.kind]);

  useEffect(() => {
    let live = true;
    void loadRoster(db, tenantId).then(answer => {
      if (!live) return;
      if (answer.ok) { setRoster(answer.data); setError(''); } else setError(answer.error);
    }).catch(() => { if (live) setError('Die Stempeluhr konnte nicht geladen werden.'); });
    return () => { live = false; };
  }, [db, tenantId, version]);
  // The clock on the screen every 10 seconds, the names (who is in) every minute, and back to the names after a pause.
  useEffect(() => {
    let ticks = 0;
    const timer = setInterval(() => {
      setNow(new Date());
      ticks += 1;
      if (ticks % 6 === 0) setVersion(v => v + 1);
    }, 10_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (step.kind === 'list') return;
    const limit = step.kind === 'done' ? CONFIRM_SECONDS : IDLE_SECONDS;
    const timer = setTimeout(() => back(), limit * 1000);
    return () => clearTimeout(timer);
  }, [step, pin]);

  function back() { setStep({ kind: 'list' }); setPinText(''); setProblem(''); }
  function choose(tile: RosterTile) { setProblem(''); setPinText(''); setStep({ kind: 'person', tile }); }
  function pick(tile: RosterTile, action: ClockAction) { setProblem(''); setPinText(''); setStep({ kind: 'pin', tile, action }); }
  function digit(d: string) { setProblem(''); setPinText(p => (p.length < PIN_MAX ? p + d : p)); }
  function erase() { setPinText(p => p.slice(0, -1)); }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (step.kind !== 'pin' || busy) return;
    if (pin.length < 4) { setProblem('Bitte die PIN eingeben (4 bis 6 Ziffern).'); return; }
    setBusy(true);
    const answer = await punch(db, tenantId, step.tile.id, pin, step.action);
    setBusy(false);
    setPinText('');
    if (answer.ok) { setStep({ kind: 'done', answer }); setVersion(v => v + 1); return; }
    setProblem(punchMessage(answer, timeZone));
    // The state changed elsewhere or the PIN is locked now: back to the person with the fresh state.
    if (answer.error === 'invalid_action' || answer.error === 'locked') setVersion(v => v + 1);
  }
  function keys(e: KeyboardEvent<HTMLElement>) {
    if (step.kind !== 'pin') return;
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); digit(e.key); }
    else if (e.key === 'Backspace') { e.preventDefault(); erase(); }
    else if (e.key === 'Enter') { e.preventDefault(); void submit(); }
    else if (e.key === 'Escape') { e.preventDefault(); back(); }
  }

  const clock = new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit' }).format(now);
  const day = new Intl.DateTimeFormat('de-DE', { timeZone, weekday: 'long', day: 'numeric', month: 'long' }).format(now);
  // The person's current state from the latest roster (another device may have punched meanwhile).
  const fresh = (tile: RosterTile) => roster?.staff.find(t => t.id === tile.id) ?? tile;

  return <section ref={section} className="timeclock" aria-label="Stempeluhr" onKeyDown={keys} tabIndex={-1}>
    <header className="timeclock-head">
      <div><span className="timeclock-time" aria-live="off">{clock}</span><span className="timeclock-day">{day}</span></div>
      {step.kind !== 'list' && step.kind !== 'done' && <Button variant="secondary" size="lg" icon="back" onClick={back}>Zurück</Button>}
    </header>
    {error && <Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={() => setVersion(v => v + 1)}>Erneut laden</Button>}>{error}</Notice>}

    {step.kind === 'list' && <>
      {!roster && !error && <EmptyState compact title="Lädt …" />}
      {roster && !roster.staff.length && <EmptyState icon="timeClock" title="Noch niemand kann stempeln.">
        Inhaber oder Admin setzen für jeden Mitarbeiter eine persönliche PIN unter Verwaltung → Personal (Mitarbeiter öffnen → Stempeluhr-PIN).</EmptyState>}
      {roster && roster.staff.length > 0 && <>
        <p className="timeclock-lead">Name antippen, dann Kommen, Pause oder Gehen und die eigene PIN.</p>
        <ul className="timeclock-tiles">{roster.staff.map(tile => <li key={tile.id}>
          <button type="button" className={`timeclock-tile timeclock-tile-${tile.state}`} onClick={() => choose(tile)}>
            <span className="timeclock-tile-name">{tile.name}</span>
            <span className="timeclock-tile-state"><i aria-hidden="true" />{tileStatus(tile, timeZone)}</span>
            {tile.missingOut && <span className="timeclock-tile-note">letztes Gehen fehlt</span>}
          </button>
        </li>)}</ul>
      </>}
    </>}

    {step.kind === 'person' && (() => {
      const tile = fresh(step.tile);
      return <div className="timeclock-person">
        <h2>{tile.name}</h2>
        <p className="timeclock-status">{tileStatus(tile, timeZone)}{tile.missingOut ? ' · beim letzten Mal fehlt „Gehen“ (Inhaber korrigiert es)' : ''}</p>
        {problem && <Notice tone="danger">{problem}</Notice>}
        <div className="timeclock-actions">{actionsFor(tile.state).map(action =>
          <button key={action} type="button" className={`timeclock-action timeclock-action-${action}`} onClick={() => pick(tile, action)}>{ACTION_LABELS[action]}</button>)}
        </div>
      </div>;
    })()}

    {step.kind === 'pin' && <form className="timeclock-pin" onSubmit={e => void submit(e)}>
      <h2>{step.tile.name} · {ACTION_LABELS[step.action]}</h2>
      <p className="timeclock-status">Bitte die eigene PIN eingeben.</p>
      <div className="timeclock-dots" role="status" aria-label={`${pin.length} Ziffern eingegeben`}>
        {Array.from({ length: Math.max(4, pin.length) }, (_, i) => <i key={i} className={i < pin.length ? 'on' : undefined} />)}
      </div>
      {problem && <Notice tone="danger">{problem}</Notice>}
      <div className="timeclock-keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(d => <button key={d} type="button" onClick={() => digit(d)}>{d}</button>)}
        <button type="button" className="timeclock-key-muted" aria-label="Letzte Ziffer löschen" onClick={erase}>⌫</button>
        <button type="button" onClick={() => digit('0')}>0</button>
        <button type="submit" className="timeclock-key-ok" disabled={busy} aria-busy={busy || undefined}>{busy ? '…' : 'OK'}</button>
      </div>
    </form>}

    {step.kind === 'done' && <div className="timeclock-done" role="status">
      <span className="timeclock-done-mark" aria-hidden="true">✓</span>
      <h2>{step.answer.name}</h2>
      <p>{punchMessage(step.answer, timeZone)}</p>
      {step.answer.missingOut && <p className="timeclock-status">Beim letzten Mal fehlt „Gehen“. Inhaber oder Admin tragen es nach.</p>}
      <Button variant="secondary" size="lg" onClick={back}>Fertig</Button>
    </div>}
  </section>;
}

// ---------------------------------------------------------------------------------------------
// Stempeluhr-PIN on the Personal page (owners and admins)
// ---------------------------------------------------------------------------------------------
export function TimePinPanel({ db, tenantId, recordId, name, exited }: { db: any; tenantId: string; recordId: string; name: string; exited: boolean }) {
  const [status, setStatus] = useState<PinStatus | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [pin, setPinValue] = useState('');
  const [repeat, setRepeat] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function load() {
    const list = await loadPins(db, tenantId);
    if (!list) { setError('Der Stand der PIN konnte nicht geladen werden.'); setStatus(null); return; }
    setError(''); setStatus(list.find(p => p.staffRecordId === recordId) ?? null);
  }
  useEffect(() => { void load(); }, [db, tenantId, recordId]);
  async function store(e: FormEvent) {
    e.preventDefault();
    const issue = pinProblem(pin, repeat);
    if (issue) { setProblem(issue); return; }
    setBusy(true);
    const answer = await setPin(db, tenantId, recordId, pin);
    setBusy(false);
    if (!answer.ok) { setProblem(answer.error); return; }
    setEditing(false); setPinValue(''); setRepeat(''); setMessage('PIN gespeichert. Bitte der Person persönlich sagen, nicht per Chat oder Mail.');
    void load();
  }
  async function remove() {
    setBusy(true);
    const answer = await setPin(db, tenantId, recordId, null);
    setBusy(false);
    setMessage(answer.ok ? 'PIN entfernt. Die Person kann nicht mehr stempeln.' : answer.error);
    void load();
  }
  return <Panel className="panel-card" title="Stempeluhr-PIN" description="Persönliche PIN für die Stempeluhr (Küchen-Tablet und Kasse). Gespeichert wird nur ein Hash, nie die PIN.">
    <div className="panel-body staff-side">
      {error && <Notice tone="danger">{error}</Notice>}
      {status === undefined && <p className="muted">Lädt …</p>}
      {status === null && !error && <p className="muted">Keine PIN gesetzt: {name} erscheint nicht an der Stempeluhr.</p>}
      {status && <p>PIN gesetzt am {formatDate(status.setAt.slice(0, 10))}.</p>}
      {status?.lockedUntil && <StatusBadge tone="danger">Gesperrt bis {formatTime(status.lockedUntil)} (falsche PINs)</StatusBadge>}
      {message && <small role="status">{message}</small>}
      <div className="staff-side-actions">
        {!exited && <Button size="sm" variant="secondary" disabled={busy || status === undefined} onClick={() => { setEditing(true); setProblem(''); setMessage(''); setPinValue(''); setRepeat(''); }}>
          {status ? 'Neue PIN setzen' : 'PIN setzen'}</Button>}
        {status && <Button size="sm" variant="ghost" busy={busy} onClick={() => void remove()}>PIN entfernen</Button>}
      </div>
    </div>
    <Sheet open={editing} onClose={() => setEditing(false)} title="Stempeluhr-PIN" subtitle={name} error={problem || undefined} onSubmit={e => void store(e)}
      note="4 bis 6 Ziffern, nicht 1111 oder 1234. Eine neue PIN hebt eine Sperre nach falschen Eingaben auf."
      footer={close => <><Button variant="ghost" onClick={close}>Abbrechen</Button><Button type="submit" busy={busy}>Speichern</Button></>}>
      <div className="form-grid">
        <Field label="PIN">{id => <input id={id} type="password" inputMode="numeric" autoComplete="new-password" maxLength={PIN_MAX} pattern="[0-9]*" required value={pin}
          onChange={e => { setPinValue(e.target.value.replace(/\D/g, '')); setProblem(''); }} />}</Field>
        <Field label="PIN wiederholen">{id => <input id={id} type="password" inputMode="numeric" autoComplete="new-password" maxLength={PIN_MAX} pattern="[0-9]*" required value={repeat}
          onChange={e => { setRepeat(e.target.value.replace(/\D/g, '')); setProblem(''); }} />}</Field>
      </div>
    </Sheet>
  </Panel>;
}

// ---------------------------------------------------------------------------------------------
// Monatsliste and corrections (owners and admins)
// ---------------------------------------------------------------------------------------------
function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const fileSlug = (text: string) => text.normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'mitarbeiter';
const currentMonth = (timeZone = 'Europe/Berlin') => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);

function HintList({ shift }: { shift: Shift }) {
  const hints = shift.hints.filter(h => h !== shift.status);
  if (!hints.length && !shift.corrected) return null;
  return <span className="timeclock-hints">
    {hints.map(h => <StatusBadge key={h} tone={MISSING_HINTS.includes(h) ? 'danger' : 'warn'}>{HINT_LABELS[h]}</StatusBadge>)}
    {shift.corrected && <StatusBadge tone="neutral">korrigiert</StatusBadge>}
  </span>;
}

type Editing = { staffId: string; shift: Shift | null; entries: TimeEntry[]; mode: { type: 'add' } | { type: 'change' | 'void'; entry: TimeEntry } | null };

function MonthView({ db, tenantId, tenantName }: { db: any; tenantId: string; tenantName: string }) {
  const [month, setMonth] = useState(() => currentMonth());
  const [data, setData] = useState<MonthData | null>(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [printing, setPrinting] = useState<'all' | string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [saved, setSaved] = useState('');
  useEffect(() => {
    let live = true;
    setError('');
    void loadMonth(db, tenantId, month).then(answer => {
      if (!live) return;
      if (answer.ok) setData(answer.data); else { setData(null); setError(answer.error); }
    }).catch(() => { if (live) setError('Die Arbeitszeiten konnten nicht geladen werden.'); });
    return () => { live = false; };
  }, [db, tenantId, month, version]);
  const report = useMemo(() => (data && data.month === month ? buildMonthReport(data, new Date()) : null), [data, month]);
  // Only the list is printed while body.timeclock-printing is set (timeclock.css).
  useEffect(() => {
    if (!printing) return;
    document.body.classList.add('timeclock-printing');
    const done = () => { document.body.classList.remove('timeclock-printing'); setPrinting(null); };
    window.addEventListener('afterprint', done, { once: true });
    const timer = setTimeout(() => { try { window.print(); } catch { done(); } }, 0);
    return () => { clearTimeout(timer); window.removeEventListener('afterprint', done); document.body.classList.remove('timeclock-printing'); };
  }, [printing]);
  const opened = report?.staff.find(s => s.staff.id === openId) ?? null;
  const entriesOf = (staffId: string) => (data ? effectiveEntries(data.entries).filter(e => e.staffRecordId === staffId) : []);
  const openEdit = (staffId: string, shift: Shift | null) => {
    setSaved('');
    setEditing({ staffId, shift, entries: shift ? entriesOf(staffId).filter(e => shift.entryIds.includes(e.id)) : [], mode: shift ? null : { type: 'add' } });
  };
  const max = currentMonth(data?.timeZone);
  const printed = report && printing ? (printing === 'all' ? report.staff : report.staff.filter(s => s.staff.id === printing)) : [];

  return <>
    <Panel className="panel-card" title={opened ? staffName(opened.staff) : 'Monatsliste'}
      description={opened ? `Wochenstunden laut Personalbogen: ${opened.staff.weeklyHours ?? '—'}` : 'Für Steuerberatung und Lohn: Stunden, Pausen und Tage je Mitarbeiter. Hinweise sind keine Rechtsberatung.'}
      actions={<div className="timeclock-month-actions">
        {opened && <Button variant="ghost" icon="back" onClick={() => setOpenId(null)}>Alle</Button>}
        <label><span className="sr-only">Monat</span>
          <input type="month" aria-label="Monat" min="2026-01" max={max} value={month} onChange={e => e.target.value && setMonth(e.target.value)} /></label>
        {opened && <Button variant="secondary" icon="plus" onClick={() => openEdit(opened.staff.id, null)}>Eintrag nachtragen</Button>}
        <Button variant="secondary" icon="download" disabled={!report} onClick={() => report && download(monthCsv(report, opened?.staff.id),
          `arbeitszeiten-${month}${opened ? `-${fileSlug(staffName(opened.staff))}` : ''}.csv`)}>CSV</Button>
        <Button icon="printer" disabled={!report || !!printing} onClick={() => setPrinting(opened ? opened.staff.id : 'all')}>Drucken / Als PDF sichern</Button>
      </div>}>
      {error && <div className="panel-body"><Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={() => setVersion(v => v + 1)}>Erneut laden</Button>}>{error}</Notice></div>}
      {saved && <div className="panel-body"><Notice tone="ok">{saved}</Notice></div>}
      {!report && !error && <EmptyState compact title="Lädt …" />}
      {report && !opened && <div className="key-figures timeclock-figures">
        <KeyFigure label="Mitarbeiter" value={report.staff.length} />
        <KeyFigure label="Arbeitszeit gesamt" value={`${formatHours(report.workMinutes)} Std.`} hint={`${decimalHours(report.workMinutes)} Std. dezimal`} />
        <KeyFigure label="Unvollständig" value={report.missing} tone={report.missing ? 'danger' : 'neutral'} hint="z. B. Gehen fehlt: bitte korrigieren" />
        <KeyFigure label="Hinweise ArbZG" value={report.hints} tone="neutral" hint="Orientierung, keine Rechtsberatung" />
      </div>}
      {report && opened && <div className="key-figures timeclock-figures">
        <KeyFigure label="Tage" value={opened.totals.days} />
        <KeyFigure label="Arbeitszeit" value={`${formatHours(opened.totals.workMinutes)} Std.`} hint={`${decimalHours(opened.totals.workMinutes)} Std. dezimal`} />
        <KeyFigure label="Pausen" value={`${formatHours(opened.totals.breakMinutes)} Std.`} />
        <KeyFigure label="Unvollständig" value={opened.totals.missing} tone={opened.totals.missing ? 'danger' : 'neutral'} />
      </div>}
    </Panel>

    {report && !opened && <DataTable foot={RETENTION_NOTE}>
      <table className="tbl tbl-stack">
        <thead><tr><th>Mitarbeiter</th><th>Tage</th><th>Arbeitszeit</th><th>Pausen</th><th>Hinweise</th><th className="w0" /></tr></thead>
        <tbody>{report.staff.map(s => <tr key={s.staff.id}>
          <td><strong>{staffName(s.staff)}</strong>{!s.staff.hasPin && <span className="sub">keine PIN gesetzt</span>}</td>
          <td className="m-inline">{s.totals.days}</td>
          <td className="m-inline">{formatHours(s.totals.workMinutes)} Std.</td>
          <td className="m-inline">{formatHours(s.totals.breakMinutes)} Std.</td>
          <td className="m-inline"><span className="timeclock-hints">
            {s.totals.missing > 0 && <StatusBadge tone="danger">{s.totals.missing} unvollständig</StatusBadge>}
            {s.totals.hints > 0 && <StatusBadge tone="warn">{s.totals.hints} Hinweis{s.totals.hints === 1 ? '' : 'e'}</StatusBadge>}
            {s.totals.corrected > 0 && <StatusBadge tone="neutral">{s.totals.corrected} korrigiert</StatusBadge>}
          </span></td>
          <td className="w0"><Button variant="ghost" size="sm" onClick={() => { setOpenId(s.staff.id); setSaved(''); }}>Öffnen</Button></td>
        </tr>)}</tbody>
      </table>
      {!report.staff.length && <EmptyState compact title="Noch keine Mitarbeiter.">Mitarbeiter legen Inhaber und Admins unter Verwaltung → Personal an und setzen dort die PIN.</EmptyState>}
    </DataTable>}

    {report && opened && <DataTable foot={HINT_DISCLAIMER}>
      <table className="tbl tbl-stack">
        <thead><tr><th>Datum</th><th>Kommen</th><th>Gehen</th><th>Pausen</th><th>Arbeitszeit</th><th>Hinweise</th><th className="w0" /></tr></thead>
        <tbody>{opened.shifts.map((s, i) => <tr key={`${s.date}-${i}`}>
          <td><strong>{weekdayOf(s.date)} {formatDate(s.date)}</strong></td>
          <td className="m-inline">{s.start ? formatTime(s.start, report.timeZone) : <span className="timeclock-gap">fehlt</span>}</td>
          <td className="m-inline">{s.end ? formatTime(s.end, report.timeZone) : s.status === 'running' ? <StatusBadge tone="ok">läuft</StatusBadge> : <span className="timeclock-gap">fehlt</span>}</td>
          <td className="m-inline">{s.breakMinutes} Min.</td>
          <td className="m-inline">{s.workMinutes == null ? '—' : `${formatHours(s.workMinutes)} Std.`}</td>
          <td className="m-inline"><HintList shift={s} /></td>
          <td className="w0"><Button variant="ghost" size="sm" icon="edit" onClick={() => openEdit(opened.staff.id, s)}>Korrigieren</Button></td>
        </tr>)}</tbody>
      </table>
      {!opened.shifts.length && <EmptyState compact title="Keine Zeiten in diesem Monat." />}
    </DataTable>}

    {report && <CorrectionLog report={report} only={opened?.staff.id ?? null} />}
    {editing && data && <CorrectionSheet db={db} tenantId={tenantId} editing={editing} timeZone={data.timeZone} staffName={staffName(data.staff.find(s => s.id === editing.staffId) ?? { firstName: '', lastName: '' })}
      onMode={mode => setEditing({ ...editing, mode })} onClose={() => setEditing(null)}
      onSaved={() => { setEditing(null); setSaved('Korrektur gespeichert. Der alte Eintrag bleibt im Protokoll.'); setVersion(v => v + 1); }} />}
    {printing && report && createPortal(<div className="timeclock-print"><TimeSheets report={report} staff={printed} tenantName={tenantName} overview={printing === 'all'} /></div>, document.body)}
  </>;
}

function entryLabel(e: TimeEntry, timeZone: string) {
  return `${KIND_LABELS[e.kind]} · ${formatDateTime(e.occurredAt, timeZone)}${e.origin === 'correction' ? ' (korrigiert)' : ''}`;
}

function CorrectionSheet({ db, tenantId, editing, timeZone, staffName: name, onMode, onClose, onSaved }:
  { db: any; tenantId: string; editing: Editing; timeZone: string; staffName: string; onMode: (mode: Editing['mode']) => void; onClose: () => void; onSaved: () => void }) {
  const { mode, shift } = editing;
  const base = mode && mode.type !== 'add' ? mode.entry.occurredAt : shift?.end ?? shift?.start ?? new Date().toISOString();
  const [kind, setKind] = useState<ClockAction>('clock_out');
  const [at, setAt] = useState('');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setProblem('');
    if (!mode) return;
    if (mode.type === 'add') setKind(shift?.status === 'missing_in' ? 'clock_in' : 'clock_out');
    else setKind(mode.entry.kind);
    setAt(localInput(base, timeZone));
  }, [mode]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!mode || busy) return;
    if (reason.trim().length < 3) { setProblem('Bitte eine Begründung angeben (mind. 3 Zeichen).'); return; }
    let input: CorrectionInput;
    if (mode.type === 'void') input = { action: 'void', entryId: mode.entry.id, reason };
    else {
      const iso = fromLocalInput(at, timeZone);
      if (!iso) { setProblem('Bitte Datum und Uhrzeit angeben.'); return; }
      if (Date.parse(iso) > Date.now() + 60_000) { setProblem('Bitte einen Zeitpunkt in der Vergangenheit wählen.'); return; }
      input = mode.type === 'add' ? { action: 'add', kind, occurredAt: iso, reason } : { action: 'change', entryId: mode.entry.id, kind, occurredAt: iso, reason };
    }
    setBusy(true);
    const answer = await correct(db, tenantId, editing.staffId, input);
    setBusy(false);
    if (!answer.ok) { setProblem(answer.error); return; }
    onSaved();
  }
  const title = mode?.type === 'void' ? 'Eintrag stornieren' : mode?.type === 'change' ? 'Eintrag ändern' : mode?.type === 'add' ? 'Eintrag nachtragen' : 'Schicht korrigieren';
  return <Sheet open onClose={onClose} title={title} subtitle={`${name}${shift ? ` · ${weekdayOf(shift.date)} ${formatDate(shift.date)}` : ''}`} error={problem || undefined}
    onSubmit={mode ? e => void submit(e) : undefined} dirty={!!reason.trim()}
    note="Nichts wird gelöscht: Der alte Eintrag bleibt mit Zeit, Person und Begründung im Protokoll."
    footer={close => <><Button variant="ghost" onClick={mode && shift ? () => onMode(null) : close}>{mode && shift ? 'Zurück' : 'Abbrechen'}</Button>
      {mode && <Button type="submit" variant={mode.type === 'void' ? 'danger' : 'primary'} busy={busy}>{mode.type === 'void' ? 'Stornieren' : 'Speichern'}</Button>}</>}>
    {!mode && <div className="timeclock-entries">
      <p className="muted">Welcher Eintrag ist falsch? Fehlt einer, „Eintrag nachtragen“.</p>
      <ul>{editing.entries.map(e => <li key={e.id}>
        <span>{entryLabel(e, timeZone)}</span>
        <span className="timeclock-entry-actions">
          <Button size="sm" variant="secondary" onClick={() => onMode({ type: 'change', entry: e })}>Ändern</Button>
          <Button size="sm" variant="ghost" onClick={() => onMode({ type: 'void', entry: e })}>Stornieren</Button>
        </span>
      </li>)}</ul>
      <Button variant="secondary" icon="plus" onClick={() => onMode({ type: 'add' })}>Eintrag nachtragen</Button>
    </div>}
    {mode && <div className="form-grid">
      {mode.type !== 'add' && <p className="timeclock-before">Vorher: {entryLabel(mode.entry, timeZone)}</p>}
      {mode.type !== 'void' && <>
        <Field label="Art">{id => <Select id={id} value={kind} onChange={e => setKind(e.target.value as ClockAction)}>
          {KINDS.map(k => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}</Select>}</Field>
        <Field label="Datum und Uhrzeit">{id => <input id={id} type="datetime-local" required value={at} onChange={e => setAt(e.target.value)} />}</Field>
      </>}
      <Field label="Begründung (Pflicht)" hint="z. B. „Gehen vergessen, laut Dienstplan 22:00“. Steht mit Datum und Person im Protokoll.">{(id, describedBy) =>
        <textarea id={id} aria-describedby={describedBy} rows={2} maxLength={300} required value={reason} onChange={e => setReason(e.target.value)} />}</Field>
    </div>}
  </Sheet>;
}

function correctionLine(c: Correction, timeZone: string) {
  const what = (x: Correction['before']) => (x ? `${KIND_LABELS[x.kind]} ${formatDateTime(x.occurredAt, timeZone)}` : '—');
  return { before: what(c.before), after: c.action === 'void' ? 'storniert' : what(c.after) };
}

function CorrectionLog({ report, only }: { report: MonthReport; only: string | null }) {
  const names = new Map(report.staff.map(s => [s.staff.id, staffName(s.staff)]));
  const list = report.corrections.filter(c => !only || c.staffRecordId === only);
  return <Panel className="panel-card" title="Korrekturen" description="Jede Änderung mit vorher und nachher, wer und wann, mit Begründung. Eine Korrektur löscht nie einen Eintrag.">
    {!list.length ? <p className="panel-body muted">Keine Korrekturen in diesem Monat.</p> : <div className="tbl-wrap"><table className="tbl tbl-stack">
      <thead><tr><th>Wann / wer</th>{!only && <th>Mitarbeiter</th>}<th>Art</th><th>Vorher</th><th>Nachher</th><th>Begründung</th></tr></thead>
      <tbody>{list.map(c => { const l = correctionLine(c, report.timeZone); return <tr key={c.id}>
        <td>{formatDateTime(c.at, report.timeZone)}<span className="sub">{[c.by, roleLabel(c.role)].filter(Boolean).join(' · ')}</span></td>
        {!only && <td className="m-inline">{names.get(c.staffRecordId) ?? ''}</td>}
        <td className="m-inline">{CORRECTION_LABELS[c.action]}</td>
        <td className="m-inline">{l.before}</td><td className="m-inline">{l.after}</td><td>{c.reason}</td>
      </tr>; })}</tbody>
    </table></div>}
  </Panel>;
}

// The printed monthly list: an overview of all employees (when printing all), then per employee a sheet with every shift,
// the totals, the hints, the corrections and the signature lines.
export function TimeSheets({ report, staff, tenantName, overview }: { report: MonthReport; staff: StaffMonth[]; tenantName: string; overview: boolean }) {
  return <div className="timeclock-sheets">
    {overview && <section className="timeclock-sheet">
      <header className="timeclock-sheet-head"><h2>Arbeitszeiten · Übersicht</h2>
        <dl><div><dt>Betrieb</dt><dd>{tenantName}</dd></div><div><dt>Monat</dt><dd>{monthLabel(report.month)}</dd></div></dl></header>
      <table className="timeclock-sheet-table">
        <thead><tr><th>Mitarbeiter</th><th>Tage</th><th>Arbeitszeit</th><th>dezimal</th><th>Pausen</th><th>Unvollständig</th><th>Hinweise</th></tr></thead>
        <tbody>{report.staff.map(s => <tr key={s.staff.id}><td>{staffName(s.staff)}</td><td>{s.totals.days}</td><td>{formatHours(s.totals.workMinutes)}</td>
          <td>{decimalHours(s.totals.workMinutes)}</td><td>{formatHours(s.totals.breakMinutes)}</td><td>{s.totals.missing || ''}</td><td>{s.totals.hints || ''}</td></tr>)}
          <tr className="timeclock-sum"><td>Summe</td><td /><td>{formatHours(report.workMinutes)}</td><td>{decimalHours(report.workMinutes)}</td><td /><td>{report.missing || ''}</td><td>{report.hints || ''}</td></tr>
        </tbody>
      </table>
    </section>}
    {staff.map(({ staff: member, shifts, totals }) => {
      const corrections = report.corrections.filter(c => c.staffRecordId === member.id);
      return <section key={member.id} className="timeclock-sheet">
        <header className="timeclock-sheet-head"><h2>Arbeitszeitnachweis</h2>
          <dl><div><dt>Betrieb</dt><dd>{tenantName}</dd></div><div><dt>Monat</dt><dd>{monthLabel(report.month)}</dd></div>
            <div><dt>Mitarbeiter</dt><dd>{staffName(member)}</dd></div>{member.weeklyHours != null && <div><dt>Wochenstunden</dt><dd>{member.weeklyHours}</dd></div>}</dl></header>
        <table className="timeclock-sheet-table">
          <thead><tr><th>Tag</th><th>Datum</th><th>Beginn</th><th>Ende</th><th>Pausen (Min.)</th><th>Arbeitszeit</th><th>Hinweise</th></tr></thead>
          <tbody>
            {shifts.map((s, i) => <tr key={i}><td>{weekdayOf(s.date)}</td><td>{formatDate(s.date)}</td>
              <td>{s.start ? formatTime(s.start, report.timeZone) : 'fehlt'}</td><td>{s.end ? formatTime(s.end, report.timeZone) : s.status === 'running' ? 'läuft' : 'fehlt'}</td>
              <td>{s.breakMinutes}</td><td>{s.workMinutes == null ? '' : formatHours(s.workMinutes)}</td>
              <td>{[shiftStatusLabel(s), ...s.hints.filter(h => h !== s.status).map(h => HINT_LABELS[h]), s.corrected ? 'K' : ''].filter(Boolean).join(', ')}</td></tr>)}
            {!shifts.length && <tr><td colSpan={7}>Keine Zeiten in diesem Monat.</td></tr>}
            <tr className="timeclock-sum"><td colSpan={4}>Summe: {totals.days} Arbeitstage</td><td>{totals.breakMinutes}</td><td>{formatHours(totals.workMinutes)} ({decimalHours(totals.workMinutes)})</td><td /></tr>
          </tbody>
        </table>
        {corrections.length > 0 && <><h3>Korrekturen</h3><table className="timeclock-sheet-table">
          <thead><tr><th>Wann</th><th>Wer</th><th>Vorher</th><th>Nachher</th><th>Begründung</th></tr></thead>
          <tbody>{corrections.map(c => { const l = correctionLine(c, report.timeZone); return <tr key={c.id}><td>{formatDateTime(c.at, report.timeZone)}</td>
            <td>{[c.by, roleLabel(c.role)].filter(Boolean).join(' · ')}</td><td>{l.before}</td><td>{l.after}</td><td>{c.reason}</td></tr>; })}</tbody>
        </table></>}
        <footer className="timeclock-sheet-foot">
          <p>K: korrigiert (siehe Korrekturen). {HINT_DISCLAIMER}</p>
          <p>{RETENTION_NOTE}</p>
          <div className="timeclock-sign"><span>Datum, Unterschrift Mitarbeiter</span><span>Datum, Unterschrift Arbeitgeber</span></div>
        </footer>
      </section>;
    })}
  </div>;
}

// ---------------------------------------------------------------------------------------------
// The page (Betrieb → Arbeitszeiten)
// ---------------------------------------------------------------------------------------------
export default function TimeClockPage({ db, tenantId, role, tenantName }: { db: any; tenantId: string; role: Role | null; tenantName: string }) {
  const manager = isManager(role);
  return <div className="timeclock-page">
    <PageHeader title="Arbeitszeiten" description={manager
      ? 'Monatsliste für Steuerberatung und Lohn mit Korrekturen und Protokoll. Gestempelt wird nur an den gemeinsamen Geräten (Küche, Kasse).'
      : 'Stempeluhr mit persönlicher PIN: Kommen, Pause, Gehen.'} />
    <div className="page-stack">
      {manager ? <MonthView db={db} tenantId={tenantId} tenantName={tenantName} /> : <TimeClockTerminal db={db} tenantId={tenantId} />}
    </div>
  </div>;
}
