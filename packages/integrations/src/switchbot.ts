// SwitchBot cloud API v1.1 client for the Funk-Thermometer of the HACCP log (docs/HACCP_TEMPERATUREN.md). Signing per
// https://github.com/OpenWonderLabs/SwitchBotAPI: headers Authorization (token), t (ms), nonce (UUID) and
// sign = base64(HMAC-SHA256(key = secret, data = token + t + nonce)), upper-cased. Token and secret never appear in an
// error, a log or a return value. Only the device list and the status of thermometer-type devices are read.

export const SWITCHBOT_API_BASE = 'https://api.switch-bot.com';
export const SWITCHBOT_TIMEOUT_MS = 10000;

// Device types that report a temperature (the doc's deviceType strings, compared without spaces and case).
const THERMOMETER_TYPES = new Set(['meter', 'meterplus', 'woiosensor', 'meterpro', 'meterpro(co2)', 'hub2']);
export const isThermometerType = (type: unknown) => typeof type === 'string' && THERMOMETER_TYPES.has(type.replace(/\s+/g, '').toLowerCase());

export type SwitchBotCredentials = { token: string; secret: string };
export type SwitchBotDevice = { id: string; name: string; type: string; cloud: boolean; hubId: string | null };
export type SwitchBotReading = { celsius: number; humidity: number | null; battery: number | null };

// unauthorized: HTTP 401 (token/secret refused, or the day's 10,000 calls are used up); rate_limited: HTTP 429;
// offline: the device or its hub is offline (161/171); not_found: 152; unavailable: network, timeout, 5xx, 190;
// invalid_response: anything the client cannot read.
export type SwitchBotErrorCode = 'unauthorized' | 'rate_limited' | 'offline' | 'not_found' | 'unavailable' | 'invalid_response';
export class SwitchBotError extends Error {
  override name = 'SwitchBotError';
  constructor(readonly code: SwitchBotErrorCode, readonly status: number | null = null) { super(`SwitchBot ${code}`); }
}

export function switchBotErrorMessage(error: unknown): string {
  const code = error instanceof SwitchBotError ? error.code : 'unavailable';
  switch (code) {
    case 'unauthorized': return 'SwitchBot lehnt Token oder Secret ab (oder das Tageslimit von 10.000 Abfragen ist erreicht).';
    case 'rate_limited': return 'SwitchBot bremst gerade die Abfragen. Bitte später erneut versuchen.';
    case 'offline': return 'Das Thermometer oder sein Hub ist offline.';
    case 'not_found': return 'Dieses Thermometer gibt es im SwitchBot-Konto nicht (mehr).';
    case 'invalid_response': return 'SwitchBot hat unerwartet geantwortet.';
    default: return 'SwitchBot ist gerade nicht erreichbar. Bitte später erneut versuchen.';
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export type SwitchBotClientOptions = SwitchBotCredentials & {
  fetch?: Fetch; now?: () => number; nonce?: () => string; timeoutMs?: number;
  // Called once per HTTP request sent (for the daily call budget).
  onCall?: () => void;
};

function base64(bytes: ArrayBuffer): string {
  let text = '';
  for (const b of new Uint8Array(bytes)) text += String.fromCharCode(b);
  return btoa(text);
}

// The signature headers of one request.
export async function switchBotHeaders(token: string, secret: string, t: number, nonce: string): Promise<Record<string, string>> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sign = base64(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${token}${t}${nonce}`))).toUpperCase();
  return { authorization: token, sign, t: String(t), nonce, 'content-type': 'application/json; charset=utf8' };
}

export function createSwitchBotClient(options: SwitchBotClientOptions) {
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => Date.now());
  const nonce = options.nonce ?? (() => crypto.randomUUID());

  async function get(path: string): Promise<any> {
    const headers = await switchBotHeaders(options.token, options.secret, now(), nonce());
    options.onCall?.();
    let res: Response;
    try {
      res = await doFetch(`${SWITCHBOT_API_BASE}${path}`, { method: 'GET', headers, signal: AbortSignal.timeout(options.timeoutMs ?? SWITCHBOT_TIMEOUT_MS) });
    } catch {
      throw new SwitchBotError('unavailable');
    }
    if (res.status === 401 || res.status === 403) throw new SwitchBotError('unauthorized', res.status);
    if (res.status === 429) throw new SwitchBotError('rate_limited', res.status);
    if (!res.ok) throw new SwitchBotError(res.status >= 500 ? 'unavailable' : 'invalid_response', res.status);
    const payload = await res.json().catch(() => null) as { statusCode?: unknown; body?: unknown } | null;
    if (!payload || typeof payload !== 'object') throw new SwitchBotError('invalid_response', res.status);
    switch (payload.statusCode) {
      case 100: return payload.body;
      case 152: throw new SwitchBotError('not_found', res.status);
      case 161: case 171: throw new SwitchBotError('offline', res.status);
      case 190: throw new SwitchBotError('unavailable', res.status);
      default: throw new SwitchBotError('invalid_response', res.status);
    }
  }

  return {
    // The account's devices that report a temperature.
    async listThermometers(): Promise<SwitchBotDevice[]> {
      const body = await get('/v1.1/devices');
      const list = Array.isArray(body?.deviceList) ? body.deviceList : null;
      if (!list) throw new SwitchBotError('invalid_response');
      return list.filter((d: any) => d && typeof d.deviceId === 'string' && isThermometerType(d.deviceType)).map((d: any) => ({
        id: d.deviceId, name: typeof d.deviceName === 'string' ? d.deviceName.slice(0, 80) : d.deviceId, type: d.deviceType,
        cloud: d.enableCloudService !== false, hubId: typeof d.hubDeviceId === 'string' && d.hubDeviceId ? d.hubDeviceId : null,
      }));
    },
    // The current temperature of one device (°C, as SwitchBot reports it; no timestamp in the answer).
    async readTemperature(deviceId: string): Promise<SwitchBotReading> {
      if (!/^[A-Za-z0-9_:-]{4,128}$/.test(deviceId)) throw new SwitchBotError('not_found');
      const body = await get(`/v1.1/devices/${encodeURIComponent(deviceId)}/status`);
      const celsius = typeof body?.temperature === 'number' ? body.temperature : Number.NaN;
      if (!Number.isFinite(celsius) || celsius < -60 || celsius > 150) throw new SwitchBotError('invalid_response');
      return {
        celsius,
        humidity: typeof body.humidity === 'number' ? body.humidity : null,
        battery: typeof body.battery === 'number' ? body.battery : null,
      };
    },
  };
}
export type SwitchBotClient = ReturnType<typeof createSwitchBotClient>;
