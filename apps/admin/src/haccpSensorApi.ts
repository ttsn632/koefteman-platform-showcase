// Funk-Thermometer (docs/HACCP_TEMPERATUREN.md "Funk-Thermometer (SwitchBot)", migration 202612021431): the admin
// Worker's SwitchBot routes and the cron job.
// * Routes (owners and admins of an active restaurant, authorizeTenant): connect (checks token and secret with
//   SwitchBot before they go to Vault; never for Usta, source 'ai'), disconnect, the account's thermometers for the
//   mapping, and "Jetzt abfragen" (one poll of this restaurant, at most once a minute). Token and secret are never
//   returned, logged or stored outside Vault.
// * Cron (every 5 minutes): polls the restaurants that are due (claim_haccp_sensor_polls_v1, every 15 minutes each),
//   stores the values (record_haccp_sensor_poll_v1), evaluates the alarms of every restaurant with an account
//   (evaluate_haccp_sensor_alarms_v1) and mails new alarms once to the alarm address or the owners
//   (claim_haccp_sensor_alarm_mails_v1, Resend). Logs ids, counts and codes only.
import {
  SwitchBotError, createSwitchBotClient, switchBotErrorMessage, type SwitchBotClient, type SwitchBotCredentials, type SwitchBotDevice,
} from '@koefteman/integrations/switchbot';

export type HaccpSensorEnv = { VITE_SUPABASE_URL?: string; SUPABASE_SERVICE_ROLE_KEY?: string; RESEND_API_KEY?: string };
type Access = { token: string; tenantId: string; userId: string; role: string; source: string; body: Record<string, unknown> };
export type HaccpSensorDeps = {
  json: (body: unknown, status?: number, errorClass?: string, reason?: string) => Response;
  authorizeTenant: (req: Request, env: HaccpSensorEnv, roles: string[]) => Promise<Access | Response>;
  serviceRpcJson: <T>(env: HaccpSensorEnv, name: string, args: Record<string, unknown>) => Promise<T>;
  // The platform sender of the alarm mails ("Name <address>"), or null when none is set.
  sender: (env: HaccpSensorEnv) => string | null;
  log: (level: 'info' | 'warn' | 'error', event: string, fields: Record<string, unknown>) => void;
  createClient?: (credentials: SwitchBotCredentials & { onCall: () => void }) => SwitchBotClient;
  fetch?: typeof fetch;
};

const MANAGERS = ['owner', 'admin'];
const TOKEN = /^[A-Za-z0-9]{16,255}$/;
const SECRET = /^[A-Za-z0-9]{8,128}$/;
const MAIL_TIMEOUT_MS = 10000;
export const HACCP_SENSOR_PATHS = ['/api/haccp/switchbot/connect', '/api/haccp/switchbot/disconnect', '/api/haccp/switchbot/devices',
  '/api/haccp/switchbot/poll'] as const;
export type HaccpSensorPath = (typeof HACCP_SENSOR_PATHS)[number];

type PollClaim = { tenantId: string; devices: { id: string; externalId: string }[] };
export type PollResult = { stored: number; calls: number; errorCode: string | null; failed: number };
export type AlarmMail = {
  id: string; tenantId: string; kind: 'out_of_range' | 'missing'; deviceName: string; limitCelsius: number; startedAt: string;
  lastCelsius: number | null; peakCelsius: number | null; lastReadingAt: string | null; unchanged?: boolean; tenantName: string; timezone: string;
  recipients: string[];
};

const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);
const rpcHint = (error: unknown) => (error as { hint?: string; code?: string } | null)?.hint ?? (error as { code?: string } | null)?.code;

function clientFor(deps: HaccpSensorDeps, credentials: SwitchBotCredentials, onCall: () => void): SwitchBotClient {
  return deps.createClient ? deps.createClient({ ...credentials, onCall }) : createSwitchBotClient({ ...credentials, onCall });
}

const visibleDevice = (d: SwitchBotDevice) => ({ id: d.id, name: d.name, type: d.type, cloud: d.cloud });

// ---------------------------------------------------------------------------------------------
// One poll of one restaurant
// ---------------------------------------------------------------------------------------------
// Reads each mapped device once (one call each) and stores the values. A device that is offline or not found is left
// out; SwitchBot refusing the credentials (or the day's limit) or braking (429) ends the poll at once.
export async function pollTenant(env: HaccpSensorEnv, deps: HaccpSensorDeps, claim: PollClaim): Promise<PollResult> {
  const credentials = await deps.serviceRpcJson<SwitchBotCredentials | null>(env, 'switchbot_credentials_v1', { p_tenant_id: claim.tenantId });
  if (!credentials?.token || !credentials?.secret) return { stored: 0, calls: 0, errorCode: 'not_connected', failed: 0 };
  let calls = 0;
  const client = clientFor(deps, credentials, () => { calls += 1; });
  const samples: { deviceId: string; externalId: string; celsius: number; humidity: number | null; battery: number | null }[] = [];
  let errorCode: string | null = null;
  let failed = 0;
  let lastFailure: string | null = null;
  for (const device of claim.devices) {
    try {
      const reading = await client.readTemperature(device.externalId);
      samples.push({ deviceId: device.id, externalId: device.externalId, celsius: reading.celsius, humidity: reading.humidity, battery: reading.battery });
    } catch (error) {
      const code = error instanceof SwitchBotError ? error.code : 'unavailable';
      if (code === 'unauthorized' || code === 'rate_limited') { errorCode = code; break; }
      failed += 1;
      lastFailure = code;
    }
  }
  if (!errorCode && !samples.length && lastFailure) errorCode = lastFailure;
  const result = await deps.serviceRpcJson<{ stored?: number }>(env, 'record_haccp_sensor_poll_v1', {
    p_tenant_id: claim.tenantId, p_samples: samples, p_calls: calls, p_error_code: errorCode,
  });
  return { stored: Number(result?.stored ?? 0), calls, errorCode, failed };
}

// ---------------------------------------------------------------------------------------------
// Alarm e-mails
// ---------------------------------------------------------------------------------------------
const decimal = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const celsius = (value: number | null | undefined) => (value == null || !Number.isFinite(Number(value)) ? '—' : `${decimal.format(Number(value))} °C`);
function localTime(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const options: Intl.DateTimeFormatOptions = { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' };
  try { return new Intl.DateTimeFormat('de-DE', { ...options, timeZone }).format(date); } catch { return new Intl.DateTimeFormat('de-DE', { ...options, timeZone: 'Europe/Berlin' }).format(date); }
}

// Subject and text of the e-mail of one alarm (plain text, German, no personal data).
export function alarmMail(alarm: AlarmMail): { subject: string; text: string } {
  const where = `${alarm.tenantName} · ${alarm.deviceName}`;
  if (alarm.kind === 'out_of_range') {
    return {
      subject: `Temperatur-Alarm: ${alarm.deviceName} über dem Grenzwert`,
      text: `${where}\n\nDas Funk-Thermometer meldet ${celsius(alarm.lastCelsius)} (Grenzwert ≤ ${celsius(alarm.limitCelsius)}), `
        + `über dem Grenzwert seit ${localTime(alarm.startedAt, alarm.timezone)} Uhr, höchstens ${celsius(alarm.peakCelsius)}.\n\n`
        + 'Bitte jetzt prüfen (Tür, Kühlung, Ware umlagern) und im Admin oder in der Küchen-App unter Temperaturen die Maßnahme zum Alarm eintragen. '
        + 'Ohne Maßnahme bleibt der Alarm offen.\n',
    };
  }
  if (alarm.unchanged) {
    return {
      subject: `Funk-Thermometer ohne Wert: ${alarm.deviceName}`,
      text: `${where}\n\nSeit ${localTime(alarm.startedAt, alarm.timezone)} Uhr haben sich die Werte des Funk-Thermometers nicht geändert`
        + ` (immer ${celsius(alarm.lastCelsius)}). Der Hub meldet vermutlich nur den letzten Wert eines Sensors, der nicht mehr misst.\n\n`
        + 'Bitte Sensor, Batterie und Hub prüfen und die Temperatur bis dahin von Hand messen und eintragen. '
        + 'Der Alarm schließt sich, sobald sich die Werte wieder ändern.\n',
    };
  }
  return {
    subject: `Funk-Thermometer ohne Wert: ${alarm.deviceName}`,
    text: `${where}\n\nSeit ${localTime(alarm.startedAt, alarm.timezone)} Uhr kam kein Wert vom Funk-Thermometer`
      + `${alarm.lastCelsius != null ? ` (letzter Wert ${celsius(alarm.lastCelsius)})` : ''}.\n\n`
      + 'Bitte Batterie, Hub und WLAN prüfen und die Temperatur bis dahin von Hand messen und eintragen. '
      + 'Der Alarm schließt sich, sobald wieder Werte kommen.\n',
  };
}

const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;

async function sendAlarmMail(env: HaccpSensorEnv, deps: HaccpSensorDeps, alarm: AlarmMail): Promise<'sent' | 'no_recipient' | 'not_configured' | 'failed'> {
  const to = (Array.isArray(alarm.recipients) ? alarm.recipients : []).filter(r => typeof r === 'string' && EMAIL.test(r)).slice(0, 10);
  if (!to.length) return 'no_recipient';
  const from = deps.sender(env);
  if (!from || !env.RESEND_API_KEY) return 'not_configured';
  const mail = alarmMail(alarm);
  const response = await (deps.fetch ?? fetch)('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': `haccp-sensor-alarm/${alarm.id}` },
    body: JSON.stringify({ from, to, subject: mail.subject, text: mail.text }),
    signal: AbortSignal.timeout(MAIL_TIMEOUT_MS),
  }).catch(() => null);
  return response?.ok ? 'sent' : 'failed';
}

export async function sendAlarmMails(env: HaccpSensorEnv, deps: HaccpSensorDeps): Promise<number> {
  const alarms = await deps.serviceRpcJson<AlarmMail[]>(env, 'claim_haccp_sensor_alarm_mails_v1', { p_limit: 20 });
  let sent = 0;
  for (const alarm of alarms ?? []) {
    const status = await sendAlarmMail(env, deps, alarm).catch(() => 'failed' as const);
    if (status === 'sent') sent += 1;
    else deps.log('warn', 'cron_job', { job: 'haccp_sensor_mail', outcome: status, tenantId: alarm.tenantId });
    await deps.serviceRpcJson(env, 'record_haccp_sensor_alarm_mail_v1', { p_alarm_id: alarm.id, p_status: status }).catch(() => null);
  }
  return sent;
}

// ---------------------------------------------------------------------------------------------
// The cron job
// ---------------------------------------------------------------------------------------------
export async function runHaccpSensors(env: HaccpSensorEnv, deps: HaccpSensorDeps): Promise<void> {
  const started = Date.now();
  let polled = 0, stored = 0, opened = 0, mailed = 0;
  try {
    const claims = await deps.serviceRpcJson<PollClaim[]>(env, 'claim_haccp_sensor_polls_v1', { p_limit: 20 });
    for (const claim of claims ?? []) {
      try {
        const result = await pollTenant(env, deps, claim);
        polled += 1; stored += result.stored;
        if (result.errorCode || result.failed) {
          deps.log('warn', 'cron_job', { job: 'haccp_sensor_poll', outcome: result.errorCode ?? 'device_failed', tenantId: claim.tenantId, count: result.failed });
        }
      } catch (error) {
        deps.log('warn', 'cron_job', { job: 'haccp_sensor_poll', outcome: 'failed', tenantId: claim.tenantId, errorName: errorName(error), reason: rpcHint(error) });
      }
    }
    const evaluation = await deps.serviceRpcJson<{ opened?: number }>(env, 'evaluate_haccp_sensor_alarms_v1', {});
    opened = Number(evaluation?.opened ?? 0);
    mailed = await sendAlarmMails(env, deps);
    deps.log('info', 'cron_job', { job: 'haccp_sensors', outcome: 'ok', count: stored, tenants: polled, opened, mailed, ms: Date.now() - started });
  } catch (error) {
    deps.log('error', 'cron_job', { job: 'haccp_sensors', outcome: 'failed', errorName: errorName(error), reason: rpcHint(error), ms: Date.now() - started });
  }
}

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------
function failure(deps: HaccpSensorDeps, error: unknown, fallback: string): Response {
  if (error instanceof SwitchBotError) {
    const status = error.code === 'unauthorized' ? 400 : error.code === 'rate_limited' ? 429 : 502;
    return deps.json({ error: switchBotErrorMessage(error), code: error.code }, status, 'provider_rejected', `switchbot_${error.code}`);
  }
  return deps.json({ error: fallback }, 502, 'upstream_error', rpcHint(error) ?? errorName(error));
}

export function createHaccpSensorRoutes(deps: HaccpSensorDeps): Record<HaccpSensorPath, (req: Request, env: HaccpSensorEnv) => Promise<Response>> {
  const manager = async (req: Request, env: HaccpSensorEnv) => {
    const access = await deps.authorizeTenant(req, env, MANAGERS);
    if (access instanceof Response) return access;
    if (!env.VITE_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return deps.json({ error: 'Der Server ist noch nicht eingerichtet.' }, 503, 'config_missing');
    return access;
  };
  return {
    // {tenantId, token, secret}: checks them with SwitchBot (device list, one call), then stores them in Vault.
    '/api/haccp/switchbot/connect': async (req, env) => {
      const access = await manager(req, env);
      if (access instanceof Response) return access;
      if (access.source === 'ai') return deps.json({ error: 'Zugangsdaten trägt nur ein Mensch im Admin ein.' }, 403, 'forbidden', 'ai_credentials');
      const token = typeof access.body.token === 'string' ? access.body.token.trim() : '';
      const secret = typeof access.body.secret === 'string' ? access.body.secret.trim() : '';
      if (!TOKEN.test(token) || !SECRET.test(secret)) {
        return deps.json({ error: 'Bitte Token und Secret aus der SwitchBot-App kopieren (Profil → Einstellungen → Entwickleroptionen).' }, 400, 'invalid_input', 'invalid_credentials');
      }
      let calls = 0;
      let devices: SwitchBotDevice[];
      try {
        devices = await clientFor(deps, { token, secret }, () => { calls += 1; }).listThermometers();
      } catch (error) {
        return failure(deps, error, 'SwitchBot ist gerade nicht erreichbar.');
      }
      try {
        await deps.serviceRpcJson(env, 'save_switchbot_account_v1', {
          p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_token: token, p_secret: secret, p_calls: calls, p_source: access.source,
        });
      } catch (error) {
        return failure(deps, error, 'Die Verbindung konnte nicht gespeichert werden.');
      }
      return deps.json({ connected: true, devices: devices.map(visibleDevice) });
    },
    '/api/haccp/switchbot/disconnect': async (req, env) => {
      const access = await manager(req, env);
      if (access instanceof Response) return access;
      try {
        await deps.serviceRpcJson(env, 'clear_switchbot_account_v1', { p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_source: access.source });
      } catch (error) {
        return failure(deps, error, 'Die Verbindung konnte nicht getrennt werden.');
      }
      return deps.json({ connected: false });
    },
    // The account's thermometers (one call), for mapping them to the cold stores.
    '/api/haccp/switchbot/devices': async (req, env) => {
      const access = await manager(req, env);
      if (access instanceof Response) return access;
      let credentials: SwitchBotCredentials | null;
      try {
        credentials = await deps.serviceRpcJson<SwitchBotCredentials | null>(env, 'switchbot_credentials_v1', { p_tenant_id: access.tenantId });
      } catch (error) {
        return failure(deps, error, 'Die Verbindung konnte nicht geladen werden.');
      }
      if (!credentials?.token) return deps.json({ error: 'SwitchBot ist nicht verbunden.' }, 409, 'not_connected');
      let calls = 0;
      let devices: SwitchBotDevice[] | null = null;
      let code: string | null = null;
      try {
        devices = await clientFor(deps, credentials, () => { calls += 1; }).listThermometers();
      } catch (error) {
        code = error instanceof SwitchBotError ? error.code : 'unavailable';
        await deps.serviceRpcJson(env, 'record_haccp_sensor_poll_v1', { p_tenant_id: access.tenantId, p_samples: [], p_calls: calls, p_error_code: code }).catch(() => null);
        return failure(deps, error, 'SwitchBot ist gerade nicht erreichbar.');
      }
      await deps.serviceRpcJson(env, 'record_haccp_sensor_poll_v1', { p_tenant_id: access.tenantId, p_samples: [], p_calls: calls, p_error_code: null }).catch(() => null);
      return deps.json({ devices: devices.map(visibleDevice) });
    },
    // "Jetzt abfragen": one poll of this restaurant now (at most once a minute), then its alarms.
    '/api/haccp/switchbot/poll': async (req, env) => {
      const access = await manager(req, env);
      if (access instanceof Response) return access;
      try {
        const claims = await deps.serviceRpcJson<PollClaim[]>(env, 'claim_haccp_sensor_polls_v1', { p_limit: 1, p_tenant_id: access.tenantId });
        const claim = (claims ?? [])[0];
        if (!claim) return deps.json({ error: 'Gerade erst abgefragt oder kein Thermometer zugeordnet. Bitte in einer Minute erneut versuchen.' }, 429, 'rate_limited', 'poll_not_due');
        const result = await pollTenant(env, deps, claim);
        const evaluation = await deps.serviceRpcJson<{ opened?: number }>(env, 'evaluate_haccp_sensor_alarms_v1', { p_tenant_id: access.tenantId });
        if (Number(evaluation?.opened ?? 0) > 0) await sendAlarmMails(env, deps).catch(() => 0);
        if (result.errorCode === 'unauthorized' || result.errorCode === 'rate_limited') return failure(deps, new SwitchBotError(result.errorCode), '');
        return deps.json({ stored: result.stored, failed: result.failed, devices: claim.devices.length });
      } catch (error) {
        return failure(deps, error, 'Die Abfrage hat nicht geklappt. Bitte erneut versuchen.');
      }
    },
  };
}
