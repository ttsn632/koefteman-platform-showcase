// Standard Web Push from the admin Worker (docs/USTA_APP.md "Push"): VAPID (RFC 8292) and the encrypted payload
// (RFC 8291, aes128gcm), with WebCrypto only. No third-party messaging service: the message goes straight to the push
// service of the person's browser (Apple, Google, Mozilla, Microsoft), which only forwards an encrypted blob it cannot
// read. What we send is never personal: a generic title and the event's id (ustaEvents.ts pushPayload); the app loads
// the details after the person's own login.
//
// Keys: USTA_PUSH_VAPID_PUBLIC_KEY (the uncompressed P-256 point, base64url, 65 bytes; the browser needs it to
// subscribe) and USTA_PUSH_VAPID_PRIVATE_KEY (the private scalar d, base64url, 32 bytes; a Worker secret, never in the
// repository, a log or a chat) and USTA_PUSH_VAPID_SUBJECT (mailto: or https: contact for the push services). Without
// all three nothing is sent (pushConfig returns null).

export type PushSubscriptionKeys = { endpoint: string; p256dh: string; auth: string };
export type VapidConfig = { publicKey: string; privateKey: string; subject: string };
export type PushResult = { ok: true; status: number } | { ok: false; status: number; gone: boolean; reason: string };

// The push services a subscription may point to. The Worker POSTs to the endpoint, so an endpoint outside this list is
// refused (no request to an arbitrary host): Apple (Safari, iOS home-screen apps), Google (Chrome, Edge on Android),
// Mozilla (Firefox) and Microsoft (Edge on Windows).
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];
const B64URL = /^[A-Za-z0-9_-]+$/;
const MAX_ENDPOINT = 1024;

export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT) return false;
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && PUSH_HOSTS.some(host => host.test(url.hostname));
}

export function base64UrlDecode(value: string): Uint8Array {
  if (!B64URL.test(value.replace(/=+$/, ''))) throw new Error('invalid base64url');
  const b64 = value.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// The keys a browser hands over with its subscription: p256dh an uncompressed P-256 point (65 bytes starting 0x04),
// auth 16 random bytes.
export function validSubscriptionKeys(p256dh: unknown, auth: unknown): boolean {
  try {
    if (typeof p256dh !== 'string' || typeof auth !== 'string') return false;
    const key = base64UrlDecode(p256dh);
    return key.length === 65 && key[0] === 4 && base64UrlDecode(auth).length === 16;
  } catch {
    return false;
  }
}

export function pushConfig(env: { USTA_PUSH_VAPID_PUBLIC_KEY?: string; USTA_PUSH_VAPID_PRIVATE_KEY?: string; USTA_PUSH_VAPID_SUBJECT?: string }): VapidConfig | null {
  const publicKey = env.USTA_PUSH_VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.USTA_PUSH_VAPID_PRIVATE_KEY?.trim();
  const subject = env.USTA_PUSH_VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject || !/^(mailto:|https:\/\/)/.test(subject)) return null;
  try {
    const point = base64UrlDecode(publicKey);
    if (point.length !== 65 || point[0] !== 4 || base64UrlDecode(privateKey).length !== 32) return null;
  } catch {
    return null;
  }
  return { publicKey, privateKey, subject };
}

const enc = new TextEncoder();
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
// WebCrypto wants an ArrayBuffer-backed view; copying keeps the types strict on every runtime.
const buf = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer as ArrayBuffer;

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', buf(ikm), 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: buf(salt), info: buf(info) }, key, length * 8));
}

// RFC 8291 with the aes128gcm content coding (RFC 8188), one record. The salt and the sender's key pair are new for
// every message; the browser's auth secret binds the result to its subscription.
export async function encryptPayload(sub: Pick<PushSubscriptionKeys, 'p256dh' | 'auth'>, payload: Uint8Array,
  fixed?: { salt: Uint8Array; keys: CryptoKeyPair }): Promise<Uint8Array> {
  const uaPublic = base64UrlDecode(sub.p256dh);
  const authSecret = base64UrlDecode(sub.auth);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const local = fixed?.keys ?? await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey('raw', buf(uaPublic), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as EcdhKeyDeriveParams, local.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', buf(cek), 'AES-GCM', false, ['encrypt']);
  // The payload and the delimiter of the last (only) record.
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(nonce) }, key, buf(concat(payload, new Uint8Array([2])))));
  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

// The VAPID token for one push service (aud: its origin), valid 12 hours, signed ES256 with the private key.
export async function vapidAuthorization(endpoint: string, config: VapidConfig, now = Date.now()): Promise<string> {
  const point = base64UrlDecode(config.publicKey);
  const jwk = { kty: 'EC', crv: 'P-256', x: base64UrlEncode(point.slice(1, 33)), y: base64UrlEncode(point.slice(33, 65)), d: config.privateKey, ext: true };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (value: unknown) => base64UrlEncode(enc.encode(JSON.stringify(value)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: config.subject })}`;
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, buf(enc.encode(unsigned))));
  return `vapid t=${unsigned}.${base64UrlEncode(signature)}, k=${config.publicKey}`;
}

// One push. 404 and 410 mean the subscription is gone (revoked in the browser, app removed): the caller deletes it.
// The answer body of the push service is never read or logged (it may echo the endpoint).
export async function sendPush(sub: PushSubscriptionKeys, payload: unknown, config: VapidConfig,
  options: { ttlSeconds?: number; urgency?: 'normal' | 'high'; fetcher?: typeof fetch } = {}): Promise<PushResult> {
  if (!isPushEndpoint(sub.endpoint) || !validSubscriptionKeys(sub.p256dh, sub.auth)) return { ok: false, status: 0, gone: true, reason: 'invalid_subscription' };
  const body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)));
  let res: Response;
  try {
    res = await (options.fetcher ?? fetch)(sub.endpoint, {
      method: 'POST',
      headers: {
        authorization: await vapidAuthorization(sub.endpoint, config),
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(options.ttlSeconds ?? 6 * 3600),
        urgency: options.urgency ?? 'normal',
      },
      body: buf(body),
    });
  } catch {
    return { ok: false, status: 0, gone: false, reason: 'unreachable' };
  }
  if (res.ok) return { ok: true, status: res.status };
  const gone = res.status === 404 || res.status === 410;
  return { ok: false, status: res.status, gone, reason: gone ? 'subscription_gone' : `push_${res.status}` };
}
