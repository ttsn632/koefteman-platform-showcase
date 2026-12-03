// Zeiterfassung (docs/ZEITERFASSUNG.md, migration 202612021401): the pure part of the time clock and the monthly list.
// Which buttons the clock offers, the PIN rules, the messages, and from the log of a month: the entries that count (no
// voided or replaced row), the shifts (Kommen to Gehen with their breaks), work and break minutes, the totals per
// employee, the hints (missing clock-out, ArbZG rest, break and maximum time; orientation, not legal advice), the
// correction log with before and after, and the CSV for the tax advisor.
// The database enforces every rule (server time, PIN, state machine, corrections only as new rows with a reason, owner/
// admin only); these helpers only shape the input and the output.
import { DEFAULT_TIME_ZONE, addDays, formatDate, formatDateTime, formatTime, localParts, monthLabel } from './haccpModel';
import { ROLE_LABELS, type Role } from './roleModel';

export { formatDate, formatDateTime, formatTime, monthLabel, DEFAULT_TIME_ZONE };

export type ClockAction = 'clock_in' | 'clock_out' | 'break_start' | 'break_end';
export type ClockState = 'out' | 'in' | 'break';

// The big buttons of the clock.
export const ACTION_LABELS: Record<ClockAction, string> = { clock_in: 'Kommen', break_start: 'Pause', break_end: 'Pause beenden', clock_out: 'Gehen' };
// The kinds of entries in the list and the correction dialog.
export const KIND_LABELS: Record<ClockAction, string> = { clock_in: 'Kommen', break_start: 'Pause Beginn', break_end: 'Pause Ende', clock_out: 'Gehen' };
export const KINDS: readonly ClockAction[] = ['clock_in', 'break_start', 'break_end', 'clock_out'];
export const STATE_LABELS: Record<ClockState, string> = { out: 'nicht da', in: 'da', break: 'in Pause' };
// A shift still open after this many hours counts as a missing clock-out (as staff_time_state in the database).
export const OPEN_SHIFT_HOURS = 16;
// After a punch the clock shows the confirmation this long and then goes back to the names.
export const CONFIRM_SECONDS = 5;
export const HINT_DISCLAIMER = 'Hinweise nach dem Arbeitszeitgesetz (Ruhezeit, Pausen, Höchstarbeitszeit) sind eine Orientierung, keine Rechtsberatung. Ausnahmen (z. B. § 5 Abs. 2, § 7 ArbZG, Tarifvertrag) prüft der Betrieb selbst.';
export const RETENTION_NOTE = 'Aufzeichnungen nach § 17 MiLoG (Gastronomie: § 2a SchwarzArbG) spätestens nach 7 Tagen und mindestens 2 Jahre aufbewahren. Einträge werden nicht geändert und erst mit dem Personalbogen gelöscht; Fehler korrigiert der Inhaber mit Begründung.';

const isAction = (value: unknown): value is ClockAction => typeof value === 'string' && (KINDS as readonly string[]).includes(value);
export const isClockState = (value: unknown): value is ClockState => value === 'out' || value === 'in' || value === 'break';

// What the clock offers in each state (the database checks the same).
export function actionsFor(state: ClockState): ClockAction[] {
  if (state === 'in') return ['break_start', 'clock_out'];
  if (state === 'break') return ['break_end', 'clock_out'];
  return ['clock_in'];
}

// ---------------------------------------------------------------------------------------------
// PIN (4 to 6 digits, not all the same digit, not a straight run; as set_staff_time_pin_v1)
// ---------------------------------------------------------------------------------------------
export const PIN_MIN = 4;
export const PIN_MAX = 6;
export const pinValid = (pin: string) => /^[0-9]{4,6}$/.test(pin);
export const pinWeak = (pin: string) => /^(.)\1+$/.test(pin) || '01234567890'.includes(pin) || '09876543210'.includes(pin);
export function pinProblem(pin: string, repeat: string): string {
  if (!pinValid(pin)) return 'Die PIN hat 4 bis 6 Ziffern.';
  if (pinWeak(pin)) return 'Diese PIN ist zu leicht zu erraten (z. B. 1111 oder 1234). Bitte eine andere wählen.';
  if (pin !== repeat) return 'Die beiden Eingaben sind verschieden.';
  return '';
}

// ---------------------------------------------------------------------------------------------
// The clock's tiles and answers
// ---------------------------------------------------------------------------------------------
export type RosterTile = { id: string; name: string; state: ClockState; since: string | null; missingOut: boolean; lockedUntil: string | null };

export function rosterOf(data: any): RosterTile[] {
  const list = Array.isArray(data?.staff) ? data.staff : [];
  return list.filter((t: any) => typeof t?.id === 'string' && typeof t?.name === 'string').map((t: any) => ({
    id: t.id, name: t.name, state: isClockState(t.state) ? t.state : 'out', since: typeof t.since === 'string' ? t.since : null,
    missingOut: t.missingOut === true, lockedUntil: typeof t.lockedUntil === 'string' ? t.lockedUntil : null,
  }));
}

// "da seit 09:02", "in Pause seit 12:30", "nicht da".
export function tileStatus(tile: RosterTile, timeZone = DEFAULT_TIME_ZONE): string {
  if (tile.state === 'out') return STATE_LABELS.out;
  return tile.since ? `${STATE_LABELS[tile.state]} seit ${formatTime(tile.since, timeZone)}` : STATE_LABELS[tile.state];
}

export type PunchAnswer =
  | { ok: true; action: ClockAction; at: string; state: ClockState; name: string; missingOut: boolean }
  | { ok: false; error: 'wrong_pin'; attemptsLeft: number }
  | { ok: false; error: 'locked'; lockedUntil: string | null }
  | { ok: false; error: 'no_pin' | 'invalid_action' | 'not_allowed' | 'not_found' | 'unavailable' };

export function punchAnswerOf(data: any, error: { code?: string } | null): PunchAnswer {
  if (error) {
    if (error.code === '42501') return { ok: false, error: 'not_allowed' };
    if (error.code === 'P0002') return { ok: false, error: 'not_found' };
    return { ok: false, error: 'unavailable' };
  }
  if (data?.ok === true && isAction(data.action)) {
    return { ok: true, action: data.action, at: String(data.at ?? ''), state: isClockState(data.state) ? data.state : 'out', name: String(data.name ?? ''), missingOut: data.missingOut === true };
  }
  if (data?.error === 'wrong_pin') return { ok: false, error: 'wrong_pin', attemptsLeft: Math.max(0, Number(data.attemptsLeft) || 0) };
  if (data?.error === 'locked') return { ok: false, error: 'locked', lockedUntil: typeof data.lockedUntil === 'string' ? data.lockedUntil : null };
  if (data?.error === 'no_pin' || data?.error === 'invalid_action') return { ok: false, error: data.error };
  return { ok: false, error: 'unavailable' };
}

export function punchMessage(answer: PunchAnswer, timeZone = DEFAULT_TIME_ZONE): string {
  if (answer.ok) {
    const time = formatTime(answer.at, timeZone);
    const done: Record<ClockAction, string> = { clock_in: 'Kommen', break_start: 'Pause', break_end: 'Pause beendet', clock_out: 'Gehen' };
    return `${done[answer.action]} ${time} Uhr gebucht.`;
  }
  switch (answer.error) {
    case 'wrong_pin': return answer.attemptsLeft === 1 ? 'PIN falsch. Noch 1 Versuch, dann ist die Stempeluhr für diese Person gesperrt.'
      : `PIN falsch. Noch ${answer.attemptsLeft} Versuche.`;
    case 'locked': return `Zu viele falsche PINs. Gesperrt${answer.lockedUntil ? ` bis ${formatTime(answer.lockedUntil, timeZone)} Uhr` : ''}. Inhaber oder Admin können eine neue PIN setzen.`;
    case 'no_pin': return 'Für diese Person ist keine PIN gesetzt. Inhaber oder Admin setzen sie unter Personal.';
    case 'invalid_action': return 'Das passt nicht zum aktuellen Stand (z. B. schon gestempelt). Bitte neu wählen.';
    case 'not_allowed': return 'Mit diesem Konto kann hier nicht gestempelt werden.';
    case 'not_found': return 'Diese Person ist nicht (mehr) im Team.';
    default: return 'Keine Verbindung. Bitte erneut versuchen.';
  }
}

// ---------------------------------------------------------------------------------------------
// The log of a month
// ---------------------------------------------------------------------------------------------
export type TimeEntry = {
  id: string; seq: number; staffRecordId: string; kind: ClockAction; occurredAt: string; origin: 'clock' | 'correction';
  replacesId: string | null; isVoid: boolean; reason: string | null; enteredAt: string; recordedRole: Role | null; recordedBy: string | null;
};
export type TimeStaff = { id: string; firstName: string; lastName: string; weeklyHours: number | null; startDate: string | null; exitDate: string | null; hasPin: boolean };
export type MonthData = { timeZone: string; month: string; serverTime: string; staff: TimeStaff[]; entries: TimeEntry[] };

export function monthDataOf(data: any, month: string): MonthData {
  const entries: TimeEntry[] = (Array.isArray(data?.entries) ? data.entries : []).filter((e: any) => typeof e?.id === 'string' && isAction(e.kind)).map((e: any) => ({
    id: e.id, seq: Number(e.seq) || 0, staffRecordId: String(e.staffRecordId), kind: e.kind, occurredAt: String(e.occurredAt),
    origin: e.origin === 'correction' ? 'correction' : 'clock', replacesId: typeof e.replacesId === 'string' ? e.replacesId : null,
    isVoid: e.isVoid === true, reason: typeof e.reason === 'string' ? e.reason : null, enteredAt: String(e.enteredAt ?? ''),
    recordedRole: typeof e.recordedRole === 'string' ? e.recordedRole as Role : null, recordedBy: typeof e.recordedBy === 'string' ? e.recordedBy : null,
  }));
  const staff: TimeStaff[] = (Array.isArray(data?.staff) ? data.staff : []).filter((s: any) => typeof s?.id === 'string').map((s: any) => ({
    id: s.id, firstName: String(s.firstName ?? ''), lastName: String(s.lastName ?? ''),
    weeklyHours: s.weeklyHours == null ? null : Number(s.weeklyHours), startDate: s.startDate ?? null, exitDate: s.exitDate ?? null, hasPin: s.hasPin === true,
  }));
  return { timeZone: typeof data?.timeZone === 'string' && data.timeZone ? data.timeZone : DEFAULT_TIME_ZONE, month, serverTime: String(data?.serverTime ?? ''), staff, entries };
}

const byTime = (a: TimeEntry, b: TimeEntry) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt) || a.seq - b.seq;

// The entries that count: not voided and not replaced by a correction.
export function effectiveEntries(entries: readonly TimeEntry[]): TimeEntry[] {
  const replaced = new Set(entries.map(e => e.replacesId).filter(Boolean));
  return entries.filter(e => !e.isVoid && !replaced.has(e.id)).sort(byTime);
}

export type Correction = {
  id: string; staffRecordId: string; at: string; by: string | null; role: Role | null; action: 'add' | 'change' | 'void';
  before: { kind: ClockAction; occurredAt: string } | null; after: { kind: ClockAction; occurredAt: string } | null; reason: string;
};

// Every correction with before and after, newest first.
export function correctionsOf(entries: readonly TimeEntry[]): Correction[] {
  const byId = new Map(entries.map(e => [e.id, e]));
  return entries.filter(e => e.origin === 'correction').map(e => {
    const old = e.replacesId ? byId.get(e.replacesId) : undefined;
    return {
      id: e.id, staffRecordId: e.staffRecordId, at: e.enteredAt, by: e.recordedBy, role: e.recordedRole,
      action: e.isVoid ? 'void' as const : e.replacesId ? 'change' as const : 'add' as const,
      before: old ? { kind: old.kind, occurredAt: old.occurredAt } : null,
      after: e.isVoid ? null : { kind: e.kind, occurredAt: e.occurredAt }, reason: e.reason ?? '',
    };
  }).sort((a, b) => b.at.localeCompare(a.at));
}

export const CORRECTION_LABELS: Record<Correction['action'], string> = { add: 'nachgetragen', change: 'geändert', void: 'storniert' };
export const roleLabel = (role: Role | null) => (role ? ROLE_LABELS[role] ?? role : '');

// ---------------------------------------------------------------------------------------------
// Shifts, minutes and hints
// ---------------------------------------------------------------------------------------------
export type HintCode = 'missing_out' | 'missing_in' | 'break_open' | 'over_10h' | 'break_short' | 'rest_short';
export const HINT_LABELS: Record<HintCode, string> = {
  missing_out: 'Gehen fehlt',
  missing_in: 'Kommen fehlt',
  break_open: 'Pause ohne Ende',
  over_10h: 'über 10 Std. (§ 3 ArbZG)',
  break_short: 'Pause zu kurz (§ 4 ArbZG)',
  rest_short: 'Ruhezeit unter 11 Std. (§ 5 ArbZG)',
};
// Hints that mean the record itself is incomplete (an owner or admin should correct it).
export const MISSING_HINTS: readonly HintCode[] = ['missing_out', 'missing_in', 'break_open'];

export type Break = { start: string | null; end: string | null };
export type Shift = {
  staffRecordId: string; date: string; start: string | null; end: string | null; breaks: Break[];
  status: 'complete' | 'running' | 'missing_out' | 'missing_in';
  // Minutes of work (span minus breaks) and of breaks; null when the shift has no start or no end.
  workMinutes: number | null; breakMinutes: number;
  corrected: boolean; hints: HintCode[]; entryIds: string[];
};

const minutesBetween = (from: string, to: string) => Math.max(0, Math.floor((Date.parse(to) - Date.parse(from)) / 60_000));

// The shifts of one employee from his entries that count (sorted). A Kommen while a shift is open closes the open one as
// "Gehen fehlt"; Pause or Gehen without Kommen starts a shift "Kommen fehlt"; a shift still open is running while it
// began less than 16 hours ago (work counted until now), otherwise "Gehen fehlt".
export function buildShifts(staffRecordId: string, entries: readonly TimeEntry[], now: Date, timeZone = DEFAULT_TIME_ZONE): Shift[] {
  const shifts: Shift[] = [];
  let cur: Shift | null = null;
  const open = (start: string | null): Shift => ({ staffRecordId, date: '', start, end: null, breaks: [], status: start ? 'running' : 'missing_in', workMinutes: null, breakMinutes: 0, corrected: false, hints: [], entryIds: [] });
  const lastBreak = (s: Shift) => s.breaks[s.breaks.length - 1];
  const finish = (s: Shift) => { shifts.push(s); cur = null; };
  for (const e of [...entries].sort(byTime)) {
    if (e.kind === 'clock_in') {
      if (cur) { (cur as Shift).status = (cur as Shift).start ? 'missing_out' : 'missing_in'; finish(cur); }
      cur = open(e.occurredAt);
    } else {
      if (!cur) cur = open(null);
      const s: Shift = cur;
      const brk = lastBreak(s);
      if (e.kind === 'break_start') {
        if (brk && brk.end == null) { if (!s.hints.includes('break_open')) s.hints.push('break_open'); }
        else s.breaks.push({ start: e.occurredAt, end: null });
      } else if (e.kind === 'break_end') {
        if (brk && brk.end == null) brk.end = e.occurredAt;
        else { s.breaks.push({ start: null, end: e.occurredAt }); if (!s.hints.includes('break_open')) s.hints.push('break_open'); }
      } else {
        // Gehen during a break: the clock ends the break at the same instant; a correction might not.
        if (brk && brk.end == null) { brk.end = e.occurredAt; if (!s.hints.includes('break_open')) s.hints.push('break_open'); }
        s.end = e.occurredAt;
        s.status = s.start ? 'complete' : 'missing_in';
      }
    }
    const s = cur as Shift | null;
    const target = s ?? shifts[shifts.length - 1];
    target.entryIds.push(e.id);
    if (e.origin === 'correction') target.corrected = true;
    if (e.kind === 'clock_out' && s) finish(s);
  }
  if (cur) {
    const s = cur as Shift;
    if (s.start && Date.parse(s.start) > now.getTime() - OPEN_SHIFT_HOURS * 3_600_000) s.status = 'running';
    else s.status = s.start ? 'missing_out' : 'missing_in';
    shifts.push(s);
  }
  for (const s of shifts) {
    s.date = localParts(new Date((s.start ?? s.end ?? s.breaks[0]?.start ?? s.breaks[0]?.end)!), timeZone).date;
    const until = s.status === 'running' ? now.toISOString() : s.end;
    s.breakMinutes = s.breaks.reduce((sum, b) => sum + (b.start && (b.end ?? (s.status === 'running' ? until : null)) ? minutesBetween(b.start, (b.end ?? until)!) : 0), 0);
    s.workMinutes = s.start && until && (s.status === 'complete' || s.status === 'running') ? Math.max(0, minutesBetween(s.start, until) - s.breakMinutes) : null;
    if (s.status === 'missing_out') s.hints.unshift('missing_out');
    if (s.status === 'missing_in') s.hints.unshift('missing_in');
  }
  return shifts;
}

// Breaks that count for § 4 ArbZG: blocks of at least 15 minutes.
const countedBreakMinutes = (s: Shift) => s.breaks.reduce((sum, b) => {
  if (!b.start || !b.end) return sum;
  const m = minutesBetween(b.start, b.end);
  return m >= 15 ? sum + m : sum;
}, 0);

// The ArbZG hints of an employee's shifts (in place): per day more than 10 hours of work (§ 3), too little break (§ 4:
// more than 6 hours at least 30 minutes, more than 9 hours at least 45 minutes, in blocks of 15 minutes; on the day's last
// shift), and less than 11 hours of rest between the end of one day's work and the next day's start (§ 5; on the later
// shift). Orientation only, see HINT_DISCLAIMER.
export function addWorkTimeHints(shifts: Shift[]): Shift[] {
  const days = new Map<string, Shift[]>();
  for (const s of shifts) days.set(s.date, [...(days.get(s.date) ?? []), s]);
  for (const list of days.values()) {
    const work = list.reduce((sum, s) => sum + (s.workMinutes ?? 0), 0);
    const pause = list.reduce((sum, s) => sum + countedBreakMinutes(s), 0);
    const last = list[list.length - 1];
    if (work > 600) last.hints.push('over_10h');
    if ((work > 540 && pause < 45) || (work > 360 && pause < 30)) last.hints.push('break_short');
  }
  let previousEnd: { date: string; end: string } | null = null;
  for (const s of shifts) {
    if (previousEnd && s.start && s.date !== previousEnd.date && Date.parse(s.start) - Date.parse(previousEnd.end) < 11 * 3_600_000) s.hints.push('rest_short');
    if (s.end && s.status === 'complete') previousEnd = { date: s.date, end: s.end };
  }
  return shifts;
}

export type StaffMonth = {
  staff: TimeStaff; shifts: Shift[];
  totals: { days: number; workMinutes: number; breakMinutes: number; shifts: number; missing: number; hints: number; corrected: number };
};
export type MonthReport = { month: string; timeZone: string; staff: StaffMonth[]; corrections: Correction[]; workMinutes: number; missing: number; hints: number };

// The monthly list: per employee the shifts that begin in the month (business date in the restaurant's time zone),
// with hints and totals; employees without shifts are listed with zero; the corrections of the month's rows.
export function buildMonthReport(data: MonthData, now: Date): MonthReport {
  const effective = effectiveEntries(data.entries);
  const inMonth = (date: string) => date.slice(0, 7) === data.month;
  const staff = data.staff.map(member => {
    const all = addWorkTimeHints(buildShifts(member.id, effective.filter(e => e.staffRecordId === member.id), now, data.timeZone));
    const shifts = all.filter(s => inMonth(s.date));
    const totals = {
      days: new Set(shifts.filter(s => (s.workMinutes ?? 0) > 0 || s.status !== 'complete').map(s => s.date)).size,
      workMinutes: shifts.reduce((sum, s) => sum + (s.workMinutes ?? 0), 0),
      breakMinutes: shifts.reduce((sum, s) => sum + s.breakMinutes, 0),
      shifts: shifts.length,
      missing: shifts.filter(s => s.hints.some(h => MISSING_HINTS.includes(h))).length,
      hints: shifts.filter(s => s.hints.some(h => !MISSING_HINTS.includes(h))).length,
      corrected: shifts.filter(s => s.corrected).length,
    };
    return { staff: member, shifts, totals };
  });
  // A correction belongs to the month of its new time (or, when voided, of the time it voided).
  const corrections = correctionsOf(data.entries).filter(c => {
    const at = c.after?.occurredAt ?? c.before?.occurredAt;
    return !!at && inMonth(localParts(new Date(at), data.timeZone).date);
  });
  return {
    month: data.month, timeZone: data.timeZone, staff, corrections,
    workMinutes: staff.reduce((sum, s) => sum + s.totals.workMinutes, 0),
    missing: staff.reduce((sum, s) => sum + s.totals.missing, 0),
    hints: staff.reduce((sum, s) => sum + s.totals.hints, 0),
  };
}

// ---------------------------------------------------------------------------------------------
// Formatting and CSV
// ---------------------------------------------------------------------------------------------
// 450 → "7:30", 0 → "0:00".
export const formatHours = (minutes: number | null | undefined) => (minutes == null ? '—' : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`);
const decimal = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// 450 → "7,50".
export const decimalHours = (minutes: number | null | undefined) => (minutes == null ? '' : decimal.format(minutes / 60));
export const staffName = (s: Pick<TimeStaff, 'firstName' | 'lastName'>) => `${s.firstName} ${s.lastName}`.trim();
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
export const weekdayOf = (date: string) => { const d = new Date(`${date}T12:00:00Z`).getUTCDay(); return WEEKDAYS[(d + 6) % 7]; };
export const shiftStatusLabel = (s: Shift) => (s.status === 'running' ? 'läuft' : s.status === 'complete' ? '' : HINT_LABELS[s.status]);
// The first and the last day of a month ("2026-12" → 2026-12-01, 2026-12-31).
export const monthStart = (month: string) => `${month}-01`;
export const monthEnd = (month: string) => addDays(`${addDays(`${month}-28`, 7).slice(0, 7)}-01`, -1);

// Excel in German: semicolons, CRLF, BOM; a cell that starts with = + - @ gets an apostrophe (no formulas).
const csvCell = (value: string) => {
  const v = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return /[;"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
export const CSV_HEADER = ['Mitarbeiter', 'Datum', 'Tag', 'Kommen', 'Gehen', 'Pausen (Min.)', 'Arbeitszeit (Std.:Min.)', 'Arbeitszeit (Std. dezimal)',
  'Status', 'Korrigiert', 'Hinweise'];

// One line per shift and one total line per employee ("Summe Monat").
export function monthCsv(report: MonthReport, onlyStaffId?: string): string {
  const lines: string[][] = [];
  for (const { staff, shifts, totals } of report.staff) {
    if (onlyStaffId && staff.id !== onlyStaffId) continue;
    const name = staffName(staff);
    for (const s of shifts) {
      lines.push([name, formatDate(s.date), weekdayOf(s.date), s.start ? formatTime(s.start, report.timeZone) : '', s.end ? formatTime(s.end, report.timeZone) : '',
        String(s.breakMinutes), s.workMinutes == null ? '' : formatHours(s.workMinutes), decimalHours(s.workMinutes), shiftStatusLabel(s),
        s.corrected ? 'ja' : 'nein', s.hints.filter(h => !(h === s.status)).map(h => HINT_LABELS[h]).join(', ')]);
    }
    lines.push([name, `Summe ${monthLabel(report.month)}`, '', '', '', String(totals.breakMinutes), formatHours(totals.workMinutes), decimalHours(totals.workMinutes),
      `${totals.days} Arbeitstage`, totals.corrected ? `${totals.corrected} korrigiert` : '', totals.missing ? `${totals.missing} unvollständig` : '']);
  }
  return '﻿' + [CSV_HEADER, ...lines].map(l => l.map(csvCell).join(';')).join('\r\n') + '\r\n';
}

// "2026-12-02T09:05" (datetime-local) of an instant in the restaurant's time zone, and back.
export function localInput(iso: string, timeZone = DEFAULT_TIME_ZONE): string {
  const p = localParts(new Date(iso), timeZone);
  return `${p.date}T${String(Math.floor(p.minutes / 60)).padStart(2, '0')}:${String(p.minutes % 60).padStart(2, '0')}`;
}
// The instant of a wall-clock time in the time zone (DST-safe: corrected by the zone's offset at that instant).
export function fromLocalInput(value: string, timeZone = DEFAULT_TIME_ZONE): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const wanted = Number(m[2]) * 60 + Number(m[3]);
  let guess = Date.parse(`${m[1]}T${m[2]}:${m[3]}:00Z`);
  for (let i = 0; i < 3; i++) {
    const p = localParts(new Date(guess), timeZone);
    const dayShift = p.date === m[1] ? 0 : p.date < m[1] ? 1440 : -1440;
    const diff = wanted - (p.minutes - dayShift);
    if (diff === 0) return new Date(guess).toISOString();
    guess += diff * 60_000;
  }
  return new Date(guess).toISOString();
}

export function correctionErrorMessage(error: { code?: string; hint?: string } | null | undefined): string {
  switch (error?.hint) {
    case 'invalid_reason': return 'Bitte eine Begründung angeben (3 bis 300 Zeichen).';
    case 'invalid_time': return 'Bitte einen Zeitpunkt in der Vergangenheit wählen.';
    case 'invalid_kind': return 'Bitte die Art wählen (Kommen, Pause, Gehen).';
    case 'not_current': return 'Dieser Eintrag wurde inzwischen schon korrigiert. Bitte die Liste neu laden.';
    case 'no_change': return 'Es wurde nichts geändert.';
    case 'entry_not_found': case 'record_not_found': return 'Eintrag oder Person nicht gefunden. Bitte die Liste neu laden.';
  }
  if (error?.code === '42501') return 'Nur Inhaber und Admins eines aktiven Betriebs korrigieren Arbeitszeiten.';
  return 'Speichern hat nicht geklappt. Bitte erneut versuchen.';
}

export function pinErrorMessage(error: { code?: string; hint?: string } | null | undefined): string {
  if (error?.hint === 'invalid_pin') return 'Die PIN hat 4 bis 6 Ziffern.';
  if (error?.hint === 'weak_pin') return 'Diese PIN ist zu leicht zu erraten. Bitte eine andere wählen.';
  if (error?.code === '42501') return 'Nur Inhaber und Admins setzen PINs.';
  if (error?.code === 'P0002') return 'Diese Person wurde nicht gefunden.';
  return 'Die PIN konnte nicht gespeichert werden. Bitte erneut versuchen.';
}
