// HACCP-Temperaturprotokoll (docs/HACCP_TEMPERATUREN.md): the database calls of the kitchen app and the admin page.
// Everything runs under the signed-in account (RLS): reads of devices, log and reminder settings; one round is written
// by record_haccp_readings_v1; devices and settings by owners and admins (policies of 202611251001). Funk-Thermometer
// (202612021431): sensor alarms are read under RLS and closed with close_haccp_sensor_alarm_v1; owners and admins map
// sensors (set_haccp_device_sensor_v1), read the connection state (get_haccp_sensor_status_v1) and reach SwitchBot only
// through the admin Worker (/api/haccp/switchbot/*), which keeps token and secret.
import {
  ALARM_COLUMNS, DEFAULT_SENSOR_ALARM_MINUTES, DEFAULT_SENSOR_MISSING_MINUTES, DEFAULT_SETTINGS, DEFAULT_TIME_ZONE, DEVICE_COLUMNS, READING_COLUMNS,
  addDays, localParts, recordErrorMessage,
  type DueRound, type HaccpDevice, type HaccpReading, type HaccpSettings, type OpeningHour, type Round, type SensorAlarm,
} from './haccpModel';

type Db = any;
type Answer<T> = { ok: true; data: T } | { ok: false; error: string };
const LOAD_ERROR = 'Die Temperaturen konnten nicht geladen werden. Bitte erneut versuchen.';

const toNumber = (value: unknown) => (typeof value === 'number' ? value : Number(value));
const device = (row: any): HaccpDevice => ({ ...row, max_celsius: toNumber(row.max_celsius), sort_order: Number(row.sort_order ?? 0) });
const reading = (row: any): HaccpReading => ({ ...row, celsius: toNumber(row.celsius), limit_celsius: toNumber(row.limit_celsius) });
const optionalNumber = (value: unknown) => (value == null ? null : toNumber(value));
const alarm = (row: any): SensorAlarm => ({ ...row, limit_celsius: toNumber(row.limit_celsius), last_celsius: optionalNumber(row.last_celsius),
  peak_celsius: optionalNumber(row.peak_celsius) });
const settingsOf = (row: any): HaccpSettings => (row ? {
  remindOpening: row.remind_opening !== false, remindClosing: row.remind_closing !== false,
  sensorAlarmMinutes: row.sensor_alarm_minutes == null ? DEFAULT_SENSOR_ALARM_MINUTES : Number(row.sensor_alarm_minutes),
  sensorMissingMinutes: row.sensor_missing_minutes == null ? DEFAULT_SENSOR_MISSING_MINUTES : Number(row.sensor_missing_minutes),
} : DEFAULT_SETTINGS);
const byOrder = (a: HaccpDevice, b: HaccpDevice) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'de');

// alarms: the open sensor alarms and those of yesterday and today.
export type HaccpDay = {
  devices: HaccpDevice[]; readings: HaccpReading[]; hours: OpeningHour[]; settings: HaccpSettings; timeZone: string; today: string; alarms: SensorAlarm[];
};

const PAGE = 1000;
// Every row of a query, page by page (the Data API returns at most 1000 rows per request; radio thermometers add a value
// every 15 minutes per device).
async function allRows(query: (from: number, to: number) => any): Promise<any[] | null> {
  const rows: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) return null;
    const page = Array.isArray(data) ? data : [];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

// Open alarms and the alarms that started from day on.
async function loadAlarms(db: Db, tenantId: string, since: string): Promise<SensorAlarm[]> {
  const { data, error } = await db.from('haccp_sensor_alarms').select(ALARM_COLUMNS).eq('tenant_id', tenantId)
    .or(`closed_at.is.null,started_at.gte.${since}`).order('started_at', { ascending: false }).limit(200);
  return error || !Array.isArray(data) ? [] : data.map(alarm);
}

export async function loadDevices(db: Db, tenantId: string): Promise<HaccpDevice[] | null> {
  const { data, error } = await db.from('haccp_devices').select(DEVICE_COLUMNS).eq('tenant_id', tenantId).order('sort_order').order('name');
  if (error) return null;
  return (Array.isArray(data) ? data : []).map(device).sort(byOrder);
}

// What the kitchen app needs for today: the devices, the log of yesterday and today (a closing after midnight), the
// opening hours, the reminder settings and the restaurant's time zone.
export async function loadHaccpDay(db: Db, tenantId: string, now = new Date()): Promise<Answer<HaccpDay>> {
  const tenant = await db.from('tenants').select('timezone').eq('id', tenantId).maybeSingle();
  const timeZone = typeof tenant?.data?.timezone === 'string' && tenant.data.timezone ? tenant.data.timezone : DEFAULT_TIME_ZONE;
  const today = localParts(now, timeZone).date;
  const [devices, log, hours, settings, alarms] = await Promise.all([
    loadDevices(db, tenantId),
    allRows((from, to) => db.from('haccp_temperature_readings').select(READING_COLUMNS).eq('tenant_id', tenantId).gte('business_date', addDays(today, -1))
      .order('entered_at').order('id').range(from, to)),
    db.from('tenant_opening_hours').select('weekday,is_closed,opens_at,closes_at').eq('tenant_id', tenantId).order('weekday'),
    db.from('haccp_settings').select('remind_opening,remind_closing,sensor_alarm_minutes,sensor_missing_minutes').eq('tenant_id', tenantId).maybeSingle(),
    loadAlarms(db, tenantId, `${addDays(today, -1)}T00:00:00Z`),
  ]);
  if (!devices || !log || hours.error) return { ok: false, error: LOAD_ERROR };
  return {
    ok: true,
    data: {
      devices, timeZone, today, alarms,
      readings: log.map(reading),
      hours: Array.isArray(hours.data) ? hours.data : [],
      settings: settingsOf(settings?.data),
    },
  };
}

// The log of a month, page by page.
export async function loadMonth(db: Db, tenantId: string, month: string): Promise<HaccpReading[] | null> {
  const next = addDays(`${month}-28`, 7).slice(0, 7);
  const rows = await allRows((from, to) => db.from('haccp_temperature_readings').select(READING_COLUMNS).eq('tenant_id', tenantId)
    .gte('business_date', `${month}-01`).lt('business_date', `${next}-01`).order('business_date').order('entered_at').order('id').range(from, to));
  return rows ? rows.map(reading) : null;
}

// The sensor alarms that started in a month (a day of margin on both sides for the time zone).
export async function loadMonthAlarms(db: Db, tenantId: string, month: string): Promise<SensorAlarm[] | null> {
  const next = addDays(`${month}-28`, 7).slice(0, 7);
  const { data, error } = await db.from('haccp_sensor_alarms').select(ALARM_COLUMNS).eq('tenant_id', tenantId)
    .gte('started_at', `${addDays(`${month}-01`, -1)}T00:00:00Z`).lt('started_at', `${addDays(`${next}-01`, 1)}T00:00:00Z`).order('started_at').limit(1000);
  return error || !Array.isArray(data) ? null : data.map(alarm);
}

export type RoundEntry = { deviceId: string; celsius: number; action?: string } | { coreType: string; product: string; celsius: number; action?: string };

// One round (all values or none). backfill: values measured earlier, for the day businessDate (required then).
export async function recordRound(db: Db, tenantId: string, { round, initials, entries, businessDate = null, backfill = false }:
  { round: Round | DueRound; initials: string; entries: RoundEntry[]; businessDate?: string | null; backfill?: boolean }): Promise<Answer<{ outOfLimit: number }>> {
  const { data, error } = await db.rpc('record_haccp_readings_v1', {
    p_tenant_id: tenantId, p_round: round, p_recorded_by_name: initials.trim(),
    p_entries: entries.map(e => ({ ...e, action: e.action?.trim() || undefined })),
    p_business_date: businessDate, p_backfill: backfill, p_source: 'admin_ui',
  });
  if (error) return { ok: false, error: recordErrorMessage(error) };
  return { ok: true, data: { outOfLimit: Number(data?.outOfLimit ?? 0) } };
}

export type DeviceDraft = { id?: string; name: string; kind: string; max_celsius: number; is_active: boolean; sort_order: number; external_id: string | null };

function deviceError(error: { code?: string } | null): string {
  if (error?.code === '23505') return 'Diesen Namen (oder diese Thermometer-ID) gibt es schon.';
  if (error?.code === '23503') return 'Das Gerät hat schon Einträge im Protokoll und bleibt deshalb erhalten. Bitte ausschalten statt löschen.';
  if (error?.code === '23514') return 'Bitte Name (bis 60 Zeichen) und einen Grenzwert zwischen -40 und 15 °C angeben.';
  if (error?.code === '42501') return 'Nur Inhaber und Admins eines aktiven Betriebs ändern die Geräte.';
  return 'Speichern hat nicht geklappt. Bitte erneut versuchen.';
}

export async function saveDevice(db: Db, tenantId: string, draft: DeviceDraft): Promise<Answer<null>> {
  const row = { name: draft.name.trim(), kind: draft.kind, max_celsius: draft.max_celsius, is_active: draft.is_active, sort_order: draft.sort_order,
    external_id: draft.external_id?.trim() || null };
  const { error } = draft.id
    ? await db.from('haccp_devices').update(row).eq('tenant_id', tenantId).eq('id', draft.id)
    : await db.from('haccp_devices').insert({ ...row, tenant_id: tenantId });
  return error ? { ok: false, error: deviceError(error) } : { ok: true, data: null };
}

export async function deleteDevice(db: Db, tenantId: string, id: string): Promise<Answer<null>> {
  const { error } = await db.from('haccp_devices').delete().eq('tenant_id', tenantId).eq('id', id);
  return error ? { ok: false, error: deviceError(error) } : { ok: true, data: null };
}

export async function saveSettings(db: Db, tenantId: string, settings: HaccpSettings): Promise<Answer<null>> {
  const { error } = await db.from('haccp_settings').upsert(
    { tenant_id: tenantId, remind_opening: settings.remindOpening, remind_closing: settings.remindClosing,
      sensor_alarm_minutes: settings.sensorAlarmMinutes ?? DEFAULT_SENSOR_ALARM_MINUTES, sensor_missing_minutes: settings.sensorMissingMinutes ?? DEFAULT_SENSOR_MISSING_MINUTES },
    { onConflict: 'tenant_id' });
  return error ? { ok: false, error: error.code === '42501' ? 'Nur Inhaber und Admins ändern die Erinnerung.' : 'Speichern hat nicht geklappt.' } : { ok: true, data: null };
}

// ---------------------------------------------------------------------------------------------
// Funk-Thermometer
// ---------------------------------------------------------------------------------------------
export function closeAlarmError(error: { code?: string; hint?: string } | null | undefined): string {
  switch (error?.hint) {
    case 'action_required': return 'Bitte die Maßnahme eintragen (mind. 3 Zeichen).';
    case 'invalid_name': return 'Bitte dein Kürzel eintragen.';
    case 'invalid_action': return 'Die Maßnahme braucht 3 bis 500 Zeichen.';
    case 'unknown_alarm': return 'Dieser Alarm ist schon erledigt. Bitte die Seite neu laden.';
  }
  if (error?.code === '42501') return 'Dafür fehlt die Berechtigung (oder der Betrieb ist gesperrt).';
  return 'Speichern hat nicht geklappt. Bitte erneut versuchen.';
}

// Closes a sensor alarm: the corrective action (required above the limit) and who.
export async function closeAlarm(db: Db, tenantId: string, alarmId: string, action: string, initials: string): Promise<Answer<null>> {
  const { error } = await db.rpc('close_haccp_sensor_alarm_v1', { p_tenant_id: tenantId, p_alarm_id: alarmId, p_action: action.trim() || null,
    p_initials: initials.trim(), p_source: 'admin_ui' });
  return error ? { ok: false, error: closeAlarmError(error) } : { ok: true, data: null };
}

export type SensorStatus = {
  connected: boolean; status: 'connected' | 'error' | null; connectedAt: string | null; lastSuccessAt: string | null; lastErrorCode: string | null;
  callsToday: number; dailyLimit: number; mappedDevices: number;
};
export async function loadSensorStatus(db: Db, tenantId: string): Promise<SensorStatus | null> {
  const { data, error } = await db.rpc('get_haccp_sensor_status_v1', { p_tenant_id: tenantId });
  return error || !data ? null : data as SensorStatus;
}

// Maps a SwitchBot thermometer to a cold store (externalId null: unmap).
export async function setDeviceSensor(db: Db, tenantId: string, deviceId: string, externalId: string | null, sensorName: string | null): Promise<Answer<null>> {
  const { error } = await db.rpc('set_haccp_device_sensor_v1', { p_tenant_id: tenantId, p_device_id: deviceId, p_external_id: externalId,
    p_sensor_name: sensorName, p_source: 'admin_ui' });
  if (!error) return { ok: true, data: null };
  if (error.code === '23505') return { ok: false, error: 'Dieses Thermometer misst schon ein anderes Gerät.' };
  if (error.code === '42501') return { ok: false, error: 'Nur Inhaber und Admins eines aktiven Betriebs ordnen Thermometer zu.' };
  return { ok: false, error: 'Zuordnen hat nicht geklappt. Bitte erneut versuchen.' };
}

export type SwitchBotThermometer = { id: string; name: string; type: string; cloud: boolean };

// A call of the admin Worker's SwitchBot routes under the signed-in account.
export async function switchBotCall<T>(db: Db, path: 'connect' | 'disconnect' | 'devices' | 'poll', tenantId: string, body: Record<string, unknown> = {}): Promise<Answer<T>> {
  let token: string | undefined;
  try { token = (await db.auth.getSession())?.data?.session?.access_token; } catch { token = undefined; }
  if (!token) return { ok: false, error: 'Bitte melde dich erneut an.' };
  try {
    const response = await fetch(`/api/haccp/switchbot/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ ...body, tenantId, source: 'admin_ui' }),
    });
    const payload = await response.json().catch(() => ({}));
    return response.ok ? { ok: true, data: payload as T } : { ok: false, error: typeof payload?.error === 'string' ? payload.error : 'SwitchBot-Aktion fehlgeschlagen.' };
  } catch {
    return { ok: false, error: 'Keine Verbindung. Bitte erneut versuchen.' };
  }
}
