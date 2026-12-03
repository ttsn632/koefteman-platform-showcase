// HACCP-Temperaturprotokoll (docs/HACCP_TEMPERATUREN.md, migration 202611251001): the pure part of the kitchen's
// temperature log. Limits of the owner's HACCP concept, the °C input, when the kitchen app asks for a round (from the
// opening hours), whether a round is complete, the monthly list in the layout of the paper list and its CSV.
// The database enforces every rule (limits from the device, corrective action when out of limit, who/when, backfill
// marking); these helpers only shape the input and the output.
// Funk-Thermometer (migration 202612021431): a sensor value is a log row with source 'sensor' and round 'spot'. The
// first sensor value inside a round's window counts as that round's value when nobody typed one in; the other sensor
// values are summarized per day. A value above the limit raises an alarm (haccp_sensor_alarms) whose corrective action
// is entered on the alarm.

export type DeviceKind = 'cooling' | 'freezer' | 'minced_meat' | 'poultry';
export type CoreType = 'koefte' | 'poultry' | 'hot_holding';
export type Round = 'opening' | 'closing' | 'spot';
export type DueRound = 'opening' | 'closing';

// Kinds of cold stores and their default upper limit (owner's HACCP concept: Kühlung ≤ 7, Hackfleisch ≤ 2, Geflügel ≤ 4,
// Tiefkühlung ≤ -18 °C). The admin pre-fills a new device's limit from them; the device row keeps its own limit.
export const DEVICE_KINDS: readonly { kind: DeviceKind; label: string; defaultMax: number }[] = [
  { kind: 'cooling', label: 'Kühlung', defaultMax: 7 },
  { kind: 'minced_meat', label: 'Hackfleisch', defaultMax: 2 },
  { kind: 'poultry', label: 'Geflügel', defaultMax: 4 },
  { kind: 'freezer', label: 'Tiefkühlung', defaultMax: -18 },
];
// Core temperature spot check: lower limits (Köfte ≥ 72, Geflügel ≥ 75, Heißhalten ≥ 65 °C), as haccp_core_min.
export const CORE_TYPES: readonly { type: CoreType; label: string; min: number }[] = [
  { type: 'koefte', label: 'Köfte', min: 72 },
  { type: 'poultry', label: 'Geflügel', min: 75 },
  { type: 'hot_holding', label: 'Heißhalten', min: 65 },
];
export const ROUND_LABELS: Record<Round, string> = { opening: 'Öffnung', closing: 'Schluss', spot: 'Stichprobe' };
// The slot of a backfilled value: only the day and the round are known.
export const BACKFILL_SLOT_LABELS: Record<DueRound, string> = { opening: 'morgens (Öffnung)', closing: 'abends (Schluss)' };
// The first day a value may be entered afterwards (owner, 25.11.2026: "ab dem 06.11.2026"), as in the migration.
export const BACKFILL_EARLIEST = '2026-11-06';
export const BACKFILL_HINT = 'Nur tatsächlich gemessene Werte eintragen (z. B. von Notizen). Nicht gemessene Tage leer lassen.';
// "Später erinnern": the reminder dialog comes back after this many minutes until the round is entered.
export const SNOOZE_MINUTES = 15;
export const NOT_RECORDED = 'nicht erfasst';

export const kindLabel = (kind: string) => DEVICE_KINDS.find(k => k.kind === kind)?.label ?? kind;
export const defaultMax = (kind: string) => DEVICE_KINDS.find(k => k.kind === kind)?.defaultMax ?? 7;
export const coreLabel = (type: string | null | undefined) => CORE_TYPES.find(c => c.type === type)?.label ?? (type ?? '');
export const coreMin = (type: string) => CORE_TYPES.find(c => c.type === type)?.min ?? null;

export type HaccpDevice = {
  id: string; name: string; kind: DeviceKind; max_celsius: number; is_active: boolean; sort_order: number; external_id: string | null;
  created_at: string | null; sensor_provider?: 'switchbot' | null; sensor_name?: string | null;
};
export type HaccpReading = {
  id: string; kind: 'device' | 'core'; device_id: string | null; device_name: string | null; core_type: CoreType | null; product: string | null;
  round: Round; celsius: number; limit_type: 'max' | 'min'; limit_celsius: number; out_of_limit: boolean; corrective_action: string | null;
  source: 'manual' | 'sensor'; business_date: string; measured_at: string | null; is_backfill: boolean; entered_at: string;
  recorded_role: string | null; recorded_by_name: string | null; sensor_unchanged?: boolean | null;
};
export type HaccpSettings = { remindOpening: boolean; remindClosing: boolean; sensorAlarmMinutes?: number; sensorMissingMinutes?: number };
export const DEFAULT_SENSOR_ALARM_MINUTES = 30;
export const DEFAULT_SENSOR_MISSING_MINUTES = 60;
export const DEFAULT_SETTINGS: HaccpSettings = { remindOpening: true, remindClosing: true, sensorAlarmMinutes: DEFAULT_SENSOR_ALARM_MINUTES, sensorMissingMinutes: DEFAULT_SENSOR_MISSING_MINUTES };
// An alarm of a radio thermometer: above the limit too long, or no value too long.
export type SensorAlarm = {
  id: string; device_id: string; device_name: string; kind: 'out_of_range' | 'missing'; limit_celsius: number; started_at: string; raised_at: string;
  last_celsius: number | null; peak_celsius: number | null; last_reading_at: string | null; ended_at: string | null; closed_at: string | null;
  closed_by_name: string | null; closed_role: string | null; corrective_action: string | null; values_unchanged: boolean;
};
export const ALARM_COLUMNS = 'id,device_id,device_name,kind,limit_celsius,started_at,raised_at,last_celsius,peak_celsius,last_reading_at,ended_at,closed_at,'
  + 'closed_by_name,closed_role,corrective_action,values_unchanged';
export const ALARM_KIND_LABELS: Record<SensorAlarm['kind'], string> = { out_of_range: 'über dem Grenzwert', missing: 'kein Wert' };
export const isSensorDevice = (d: Pick<HaccpDevice, 'sensor_provider'>) => !!d.sensor_provider;
export type OpeningHour = { weekday: number; is_closed: boolean; opens_at: string | null; closes_at: string | null };

// Columns the pages read (select lists).
export const DEVICE_COLUMNS = 'id,name,kind,max_celsius,is_active,sort_order,external_id,created_at,sensor_provider,sensor_name';
export const READING_COLUMNS = 'id,kind,device_id,device_name,core_type,product,round,celsius,limit_type,limit_celsius,out_of_limit,'
  + 'corrective_action,source,business_date,measured_at,is_backfill,entered_at,recorded_role,recorded_by_name,sensor_unchanged';

// ---------------------------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------------------------

// "3,5", "3.5", "-18", "−18" (typographic minus), " 4 " → the value rounded to one decimal; anything else, or outside
// -60…150 °C (what the database accepts), → null.
export function parseCelsius(text: string): number | null {
  const t = text.trim().replace(/[−–]/g, '-').replace(',', '.').replace(/\s*°\s*C?$/i, '');
  if (!/^-?\d{1,3}(?:\.\d+)?$/.test(t)) return null;
  const value = Math.round(Number(t) * 10) / 10;
  return Number.isFinite(value) && value >= -60 && value <= 150 ? (Object.is(value, -0) ? 0 : value) : null;
}

const decimal = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
// "3,5 °C", "-18,0 °C".
export const formatCelsius = (value: number | null | undefined) => (value == null || !Number.isFinite(Number(value)) ? '—' : `${decimal.format(Number(value))} °C`);
// "≤ 7,0 °C" for a cold store, "≥ 72,0 °C" for a core temperature.
export const limitText = (type: 'max' | 'min', limit: number) => `${type === 'max' ? '≤' : '≥'} ${formatCelsius(limit)}`;

export function isOutOfLimit(type: 'max' | 'min', limit: number, value: number | null): boolean {
  if (value == null) return false;
  return type === 'max' ? value > Number(limit) : value < Number(limit);
}

// The corrective action as the database wants it: trimmed, 3 to 500 characters.
export const actionValid = (text: string) => { const t = text.trim(); return t.length >= 3 && t.length <= 500; };
export const initialsValid = (text: string) => { const t = text.trim(); return t.length >= 1 && t.length <= 40; };

// ---------------------------------------------------------------------------------------------
// Days and times in the restaurant's time zone
// ---------------------------------------------------------------------------------------------
export const DEFAULT_TIME_ZONE = 'Europe/Berlin';

// The local date (YYYY-MM-DD), minutes since local midnight and ISO weekday (1 = Monday) of an instant.
export function localParts(now: Date, timeZone = DEFAULT_TIME_ZONE): { date: string; minutes: number; isoDow: number } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(now);
  }
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const dow = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')) + 1;
  return { date: `${get('year')}-${get('month')}-${get('day')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')), isoDow: dow };
}

// YYYY-MM-DD plus n days (calendar arithmetic, no time zone involved).
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export const isoWeekday = (date: string) => { const d = new Date(`${date}T12:00:00Z`).getUTCDay(); return d === 0 ? 7 : d; };
// "25.11.2026".
export const formatDate = (date: string | null | undefined) => (date && /^\d{4}-\d{2}-\d{2}/.test(date) ? `${date.slice(8, 10)}.${date.slice(5, 7)}.${date.slice(0, 4)}` : '—');
// "14:03" / "25.11.2026, 14:03" in the restaurant's time zone.
export function formatTime(iso: string | null | undefined, timeZone = DEFAULT_TIME_ZONE): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try { return new Intl.DateTimeFormat('de-DE', { timeZone, hour: '2-digit', minute: '2-digit' }).format(d); } catch { return ''; }
}
export function formatDateTime(iso: string | null | undefined, timeZone = DEFAULT_TIME_ZONE): string {
  if (!iso) return '';
  const p = localParts(new Date(iso), timeZone);
  return `${formatDate(p.date)}, ${formatTime(iso, timeZone)}`;
}
const minutesOf = (time: string | null) => {
  const m = /^(\d{1,2}):(\d{2})/.exec(time ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

// ---------------------------------------------------------------------------------------------
// When the kitchen app asks for a round
// ---------------------------------------------------------------------------------------------
// Opening round: from 30 minutes before opening until the closing round starts (so a missed opening keeps asking during
// the day). Closing round: from 30 minutes before closing until 3 hours after. Hours past midnight belong to the day
// they started on (that day's business date). A closed day (Ruhetag) asks for nothing.
export const OPENING_LEAD_MINUTES = 30;
export const CLOSING_LEAD_MINUTES = 30;
export const CLOSING_GRACE_MINUTES = 180;

export function roundWindows(hours: readonly OpeningHour[], date: string): { opening: [number, number]; closing: [number, number] } | null {
  const row = hours.find(h => Number(h.weekday) === isoWeekday(date));
  const opens = minutesOf(row?.opens_at ?? null);
  let closes = minutesOf(row?.closes_at ?? null);
  if (!row || row.is_closed || opens == null || closes == null || opens === closes) return null;
  if (closes < opens) closes += 1440;
  return {
    opening: [opens - OPENING_LEAD_MINUTES, closes - CLOSING_LEAD_MINUTES],
    closing: [closes - CLOSING_LEAD_MINUTES, closes + CLOSING_GRACE_MINUTES],
  };
}

// Minutes of an instant counted from the local midnight of date (so a time after midnight is 1440 + …).
export function minutesFrom(date: string, iso: string, timeZone = DEFAULT_TIME_ZONE): number | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const p = localParts(at, timeZone);
  const days = Math.round((Date.parse(`${p.date}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86_400_000);
  return days * 1440 + p.minutes;
}

// The sensor value that stands for a round: the first one measured inside the round's window of that day (Öffnung: from
// 30 minutes before opening; Schluss: from 30 minutes before closing until 3 hours after). None on a closed day. A row
// marked sensor_unchanged (the hub repeating a dead sensor's last value) is not a measurement and never counts.
export function sensorRoundValue(readings: readonly HaccpReading[], deviceId: string, date: string, round: DueRound,
  hours: readonly OpeningHour[], timeZone = DEFAULT_TIME_ZONE): HaccpReading | null {
  const windows = roundWindows(hours, date);
  if (!windows) return null;
  const [from, to] = windows[round];
  let best: { r: HaccpReading; at: number } | null = null;
  for (const r of readings) {
    if (r.source !== 'sensor' || r.sensor_unchanged || r.device_id !== deviceId || !r.measured_at) continue;
    const at = minutesFrom(date, r.measured_at, timeZone);
    if (at == null || at < from || at >= to) continue;
    if (!best || at < best.at) best = { r, at };
  }
  return best?.r ?? null;
}

const manualOf = (readings: readonly HaccpReading[]) => readings.filter(r => r.source !== 'sensor');

// A round of a day is complete when every active device has a value in it (live or backfilled), or, with the opening
// hours given, a sensor value inside the round's window.
export function roundComplete(devices: readonly HaccpDevice[], readings: readonly HaccpReading[], date: string, round: DueRound,
  hours?: readonly OpeningHour[], timeZone = DEFAULT_TIME_ZONE): boolean {
  const active = devices.filter(d => d.is_active);
  if (!active.length) return true;
  const have = new Set(manualOf(readings).filter(r => r.kind === 'device' && r.business_date === date && r.round === round).map(r => r.device_id));
  return active.every(d => have.has(d.id) || (!!hours && isSensorDevice(d) && !!sensorRoundValue(readings, d.id, date, round, hours, timeZone)));
}

// The round the kitchen app asks for now (dialog), or null: per the reminder settings, only while its window is open
// and it is not complete. Today's day is checked first, then yesterday's (a closing after midnight).
export function dueRound({ hours, devices, readings, settings, now, timeZone = DEFAULT_TIME_ZONE }:
  { hours: readonly OpeningHour[]; devices: readonly HaccpDevice[]; readings: readonly HaccpReading[]; settings: HaccpSettings; now: Date; timeZone?: string }):
  { round: DueRound; businessDate: string } | null {
  if (!devices.some(d => d.is_active)) return null;
  const local = localParts(now, timeZone);
  for (const [date, offset] of [[local.date, 0], [addDays(local.date, -1), 1440]] as const) {
    const windows = roundWindows(hours, date);
    if (!windows) continue;
    const at = local.minutes + offset;
    const inside = ([from, to]: [number, number]) => at >= from && at < to;
    if (settings.remindClosing && inside(windows.closing) && !roundComplete(devices, readings, date, 'closing', hours, timeZone)) return { round: 'closing', businessDate: date };
    if (settings.remindOpening && inside(windows.opening) && !roundComplete(devices, readings, date, 'opening', hours, timeZone)) return { round: 'opening', businessDate: date };
  }
  return null;
}

// "Später erinnern": the key of a due round and whether a snooze still holds.
export const dueKey = (due: { round: DueRound; businessDate: string }) => `${due.businessDate}:${due.round}`;
export const snoozeUntil = (now: Date) => now.getTime() + SNOOZE_MINUTES * 60_000;
export const snoozed = (until: number | undefined, now: Date) => until != null && now.getTime() < until;

// ---------------------------------------------------------------------------------------------
// Errors of record_haccp_readings_v1
// ---------------------------------------------------------------------------------------------
export function recordErrorMessage(error: { code?: string; hint?: string } | null | undefined): string {
  switch (error?.hint) {
    case 'action_required': return 'Ein Wert liegt außerhalb des Grenzwerts: bitte die Maßnahme eintragen.';
    case 'invalid_name': return 'Bitte dein Kürzel eintragen.';
    case 'invalid_value': return 'Bitte jede Temperatur als Zahl in °C eintragen (z. B. 4,5 oder -18).';
    case 'invalid_date': return `Dieser Tag geht nicht. Nachtragen ist vom ${formatDate(BACKFILL_EARLIEST)} bis heute möglich.`;
    case 'unknown_device': return 'Ein Gerät gibt es nicht mehr. Bitte die Seite neu laden.';
    case 'invalid_core': return 'Bitte Art und Produkt der Kerntemperatur angeben.';
    case 'invalid_entries': return 'Bitte mindestens einen Wert eintragen; eine Maßnahme braucht mindestens 3 Zeichen.';
  }
  if (error?.code === '42501') return 'Dafür fehlt die Berechtigung (oder der Betrieb ist gesperrt).';
  return 'Speichern hat nicht geklappt. Bitte erneut versuchen.';
}

// ---------------------------------------------------------------------------------------------
// Monthly list (paper layout) and CSV
// ---------------------------------------------------------------------------------------------
// gap none: no value is expected (a day after today, a round not due yet or switched off, a day before 06.11.2026 or
// before the device was created).
export type ReportCell = { values: HaccpReading[] } | { gap: 'missing' | 'closed' | 'none' };
// extra: further typed-in measurements of the device that day (round spot, e.g. a re-measurement after a corrective
// action). sensor: the radio thermometer's values of that day (the one standing for a round is in its cell too).
// alarms: the device's sensor alarms that started that day.
export type ReportRow = { date: string; opening: ReportCell; closing: ReportCell; extra: HaccpReading[]; sensor: HaccpReading[]; alarms: SensorAlarm[]; notes: string[] };
export type MonthReport = {
  month: string; days: string[];
  devices: { device: Pick<HaccpDevice, 'id' | 'name' | 'kind' | 'max_celsius'>; rows: ReportRow[] }[];
  core: HaccpReading[];
  // outOfLimit: typed-in values above/below the limit plus the sensor alarms above the limit (an excursion counts once).
  backfilled: number; outOfLimit: number; missing: number; sensorValues: number; alarms: number;
};

export function monthDays(month: string): string[] {
  if (!/^\d{4}-\d{2}$/.test(month)) return [];
  const days: string[] = [];
  for (let d = `${month}-01`; d.startsWith(month); d = addDays(d, 1)) days.push(d);
  return days;
}
export const monthLabel = (month: string) => {
  const names = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  return m ? `${names[Number(m[2]) - 1]} ${m[1]}` : month;
};

// "nachgetragen am 25.11.2026, 14:03 von AK" (backfill) or "" (live).
export function backfillNote(r: Pick<HaccpReading, 'is_backfill' | 'entered_at' | 'recorded_by_name'>, timeZone = DEFAULT_TIME_ZONE): string {
  return r.is_backfill ? `nachgetragen am ${formatDateTime(r.entered_at, timeZone)}${r.recorded_by_name ? ` von ${r.recorded_by_name}` : ''}` : '';
}

const byEntered = (a: HaccpReading, b: HaccpReading) => a.entered_at.localeCompare(b.entered_at);
const byMeasured = (a: HaccpReading, b: HaccpReading) => (a.measured_at ?? '').localeCompare(b.measured_at ?? '');

// "Alarm 14:05 über dem Grenzwert, höchstens 9,3 °C – Maßnahme (AK): Tür geschlossen" / "Alarm 02:10 kein Wert vom
// Funk-Thermometer – wieder Werte ab 03:00" / "… – von Hand geschlossen (AK) um 03:30" / "… – Maßnahme fehlt".
export function alarmNote(a: SensorAlarm, timeZone = DEFAULT_TIME_ZONE): string {
  const at = formatTime(a.started_at, timeZone);
  const head = a.kind === 'out_of_range'
    ? `Alarm ${at} über dem Grenzwert, höchstens ${formatCelsius(a.peak_celsius ?? a.last_celsius)}`
    : a.values_unchanged ? `Alarm ${at} Werte vom Funk-Thermometer unverändert` : `Alarm ${at} kein Wert vom Funk-Thermometer`;
  if (a.corrective_action) return `${head} – Maßnahme${a.closed_by_name ? ` (${a.closed_by_name})` : ''}: ${a.corrective_action}`;
  if (a.kind === 'missing') {
    if (!a.closed_at) return `${head} – offen`;
    if (a.closed_by_name === 'automatisch') return `${head} – wieder Werte ab ${formatTime(a.ended_at ?? a.closed_at, timeZone)}`;
    return `${head} – von Hand geschlossen${a.closed_by_name ? ` (${a.closed_by_name})` : ''} um ${formatTime(a.closed_at, timeZone)}`;
  }
  return `${head} – Maßnahme fehlt`;
}

// "Funk: 96 Werte, 2,1 bis 5,8 °C".
export function sensorSummary(values: readonly HaccpReading[]): string {
  if (!values.length) return '';
  const temps = values.map(r => Number(r.celsius));
  return `Funk: ${values.length} ${values.length === 1 ? 'Wert' : 'Werte'}, ${formatCelsius(Math.min(...temps)).replace(' °C', '')} bis ${formatCelsius(Math.max(...temps))}`;
}

// The list of one month: per device (active ones and any with values that month) one row per day with the opening and
// the closing values, a gap marked "nicht erfasst" for a round without a value that was due (an open day from
// 06.11.2026 and from the day the device was created, the round switched on in the reminder settings, its window opened
// by now; Ruhetag: closed; otherwise empty), and the notes of the day (corrective actions, backfill marks, extra
// measurements). Core checks listed apart.
export function buildMonthReport({ month, devices, readings, hours, settings, now, timeZone = DEFAULT_TIME_ZONE, alarms = [] }:
  { month: string; devices: readonly HaccpDevice[]; readings: readonly HaccpReading[]; hours: readonly OpeningHour[]; settings: HaccpSettings; now: Date; timeZone?: string;
    alarms?: readonly SensorAlarm[] }): MonthReport {
  const local = localParts(now, timeZone);
  const today = local.date;
  const days = monthDays(month);
  const inMonth = readings.filter(r => r.business_date.startsWith(month));
  const deviceReadings = inMonth.filter(r => r.kind === 'device');
  const withValues = new Set(deviceReadings.map(r => r.device_id));
  const shown = [...devices].filter(d => d.is_active || withValues.has(d.id))
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'de'));
  // A device that is gone but has values (cannot happen while the foreign key holds) still gets its rows by name.
  for (const r of deviceReadings) {
    if (r.device_id && !shown.some(d => d.id === r.device_id)) {
      shown.push({ id: r.device_id, name: r.device_name ?? '—', kind: 'cooling', max_celsius: r.limit_celsius, is_active: false, sort_order: 9999, external_id: null, created_at: null });
    }
  }
  let missing = 0;
  const switchedOn: Record<DueRound, boolean> = { opening: settings.remindOpening, closing: settings.remindClosing };
  const gapFor = (date: string, round: DueRound, start: string): ReportCell => {
    if (date > today || date < start) return { gap: 'none' };
    const windows = roundWindows(hours, date);
    if (!windows) return { gap: 'closed' };
    const at = date === today ? local.minutes : date === addDays(today, -1) ? local.minutes + 1440 : Infinity;
    if (!switchedOn[round] || at < windows[round][0]) return { gap: 'none' };
    missing += 1;
    return { gap: 'missing' };
  };
  const report = shown.map(device => {
    const created = device.created_at ? localParts(new Date(device.created_at), timeZone).date : '';
    const start = created > BACKFILL_EARLIEST ? created : BACKFILL_EARLIEST;
    return {
    device: { id: device.id, name: device.name, kind: device.kind, max_celsius: device.max_celsius },
    rows: days.map(date => {
      const of = (round: Round) => deviceReadings.filter(r => r.device_id === device.id && r.business_date === date && r.round === round && r.source !== 'sensor').sort(byEntered);
      const sensor = deviceReadings.filter(r => r.device_id === device.id && r.business_date === date && r.source === 'sensor').sort(byMeasured);
      const sensorFor = (round: DueRound) => sensorRoundValue(deviceReadings, device.id, date, round, hours, timeZone);
      const manualOpening = of('opening');
      const manualClosing = of('closing');
      const openingSensor = manualOpening.length ? null : sensorFor('opening');
      const closingSensor = manualClosing.length ? null : sensorFor('closing');
      const opening = openingSensor ? [openingSensor] : manualOpening;
      const closing = closingSensor ? [closingSensor] : manualClosing;
      const spot = of('spot');
      const dayAlarms = alarms.filter(a => a.device_id === device.id && localParts(new Date(a.started_at), timeZone).date === date)
        .sort((a, b) => a.started_at.localeCompare(b.started_at));
      const notes: string[] = [];
      if (sensor.length) notes.push(sensorSummary(sensor));
      for (const a of dayAlarms) notes.push(alarmNote(a, timeZone));
      for (const r of [...manualOpening, ...manualClosing, ...spot]) {
        const prefix = r.round === 'spot' ? `Zusatzmessung ${formatCelsius(r.celsius)}${r.measured_at ? ` um ${formatTime(r.measured_at, timeZone)}` : ''}` : ROUND_LABELS[r.round];
        if (r.corrective_action) notes.push(`${prefix}: ${r.corrective_action}`);
        else if (r.round === 'spot') notes.push(prefix);
        if (r.is_backfill) notes.push(`${ROUND_LABELS[r.round]} ${backfillNote(r, timeZone)}`);
      }
      return {
        date,
        opening: opening.length ? { values: opening } : gapFor(date, 'opening', start),
        closing: closing.length ? { values: closing } : gapFor(date, 'closing', start),
        extra: spot,
        sensor,
        alarms: dayAlarms,
        notes,
      };
    }),
    };
  });
  return {
    month, days, devices: report,
    core: inMonth.filter(r => r.kind === 'core').sort((a, b) => a.business_date.localeCompare(b.business_date) || byEntered(a, b)),
    backfilled: inMonth.filter(r => r.is_backfill).length,
    outOfLimit: inMonth.filter(r => r.out_of_limit && r.source !== 'sensor').length
      + alarms.filter(a => a.kind === 'out_of_range' && localParts(new Date(a.started_at), timeZone).date.startsWith(month)).length,
    missing,
    sensorValues: inMonth.filter(r => r.source === 'sensor').length,
    alarms: alarms.filter(a => localParts(new Date(a.started_at), timeZone).date.startsWith(month)).length,
  };
}

const ROLE_NAMES: Record<string, string> = { owner: 'Inhaber', admin: 'Admin', staff: 'Service', kitchen: 'Küche', cashier: 'Kasse', driver: 'Fahrer' };
const csvField = (value: string) => (/[;"\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const csvNumber = (value: number) => decimal.format(Number(value));

export const CSV_HEADER = ['Datum', 'Runde', 'Gerät / Produkt', 'Art', 'Temperatur (°C)', 'Grenzwert (°C)', 'Abweichung', 'Maßnahme',
  'Gemessen um', 'Erfasst am', 'Erfassung', 'Kürzel', 'Rolle', 'Quelle'];

// The CSV of a month (Excel in German: semicolons, decimal comma, BOM, CRLF): one line per value and one line
// "nicht erfasst" per gap of an open day; the device rounds first (day, round, device), then the core checks.
export function reportCsv(report: MonthReport, timeZone = DEFAULT_TIME_ZONE): string {
  const lines: string[][] = [];
  const valueLine = (r: HaccpReading, name: string, kind: string, roundLabel: string = ROUND_LABELS[r.round]) => [
    formatDate(r.business_date), roundLabel, name, kind, csvNumber(r.celsius),
    `${r.limit_type === 'max' ? '≤' : '≥'} ${csvNumber(r.limit_celsius)}`, r.out_of_limit ? 'ja' : 'nein', r.corrective_action ?? '',
    r.measured_at ? formatTime(r.measured_at, timeZone) : '', formatDateTime(r.entered_at, timeZone),
    r.is_backfill ? 'nachgetragen' : r.source === 'sensor' ? 'Sensor' : 'live', r.recorded_by_name ?? '', ROLE_NAMES[r.recorded_role ?? ''] ?? '',
    r.source === 'sensor' ? 'Sensor' : 'Eingabe'];
  for (const date of report.days) {
    for (const round of ['opening', 'closing', 'spot', 'sensor', 'alarm'] as const) {
      for (const { device, rows } of report.devices) {
        const row = rows.find(x => x.date === date)!;
        if (round === 'spot') {
          for (const r of row.extra) lines.push(valueLine(r, device.name, kindLabel(device.kind)));
          continue;
        }
        if (round === 'sensor') {
          // The sensor values that do not stand for a round already.
          const shown = new Set([row.opening, row.closing].flatMap(c => ('values' in c ? c.values.map(v => v.id) : [])));
          for (const r of row.sensor) if (!shown.has(r.id)) lines.push(valueLine(r, device.name, kindLabel(device.kind), 'Funk'));
          continue;
        }
        if (round === 'alarm') {
          for (const a of row.alarms) {
            lines.push([formatDate(date), 'Alarm', device.name, kindLabel(device.kind),
              a.kind === 'out_of_range' && (a.peak_celsius ?? a.last_celsius) != null ? csvNumber(Number(a.peak_celsius ?? a.last_celsius)) : '',
              `≤ ${csvNumber(a.limit_celsius)}`, a.kind === 'out_of_range' ? 'ja' : '', a.corrective_action ?? '', formatTime(a.started_at, timeZone),
              a.closed_at ? formatDateTime(a.closed_at, timeZone) : '', a.kind === 'out_of_range' ? 'Alarm über Grenzwert' : a.values_unchanged ? 'Alarm Werte unverändert' : 'Alarm kein Wert',
              a.closed_by_name ?? '', ROLE_NAMES[a.closed_role ?? ''] ?? '', 'Sensor']);
          }
          continue;
        }
        const cell = row[round];
        if ('values' in cell) for (const r of cell.values) lines.push(valueLine(r, device.name, kindLabel(device.kind), ROUND_LABELS[round]));
        else if (cell.gap === 'missing') lines.push([formatDate(date), ROUND_LABELS[round], device.name, kindLabel(device.kind), '', `≤ ${csvNumber(device.max_celsius)}`, '', '', '', '', NOT_RECORDED, '', '', '']);
      }
    }
  }
  for (const r of report.core) lines.push(valueLine(r, r.product ?? '', `Kerntemperatur ${coreLabel(r.core_type)}`));
  return '﻿' + [CSV_HEADER, ...lines].map(l => l.map(csvField).join(';')).join('\r\n') + '\r\n';
}
