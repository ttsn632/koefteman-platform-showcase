// Epson Server Direct Print (docs/EPSON_NETZDRUCK.md): the pure parts of the admin Worker's SDP endpoint. HTTP Digest
// (RFC 7616, MD5, qop auth) with a stateless nonce signed by the Worker, so no session store is needed; the kitchen
// ticket of a claimed job in the neutral shape of the ePOS renderer; German text for the printer's ePOS error codes.
// Workers have no MD5 in WebCrypto, so it is implemented here (only for Digest, never for anything secret at rest).
import type { KitchenTicket } from '@koefteman/documents/epos-print';
import { displayPickupNumber, driverTicket, itemComponents, namedOptions, removedOptions, rewardCard, typeLabel, type OrderItem } from './orderModel';

export const SDP_PATH = '/api/print/sdp';
export const SDP_REALM = 'koefteman-print';
// The printer asks every 5 seconds; a nonce lives 5 minutes, then the printer is told it is stale and logs in again.
export const SDP_NONCE_TTL_SEC = 300;
export const SDP_POLL_SECONDS = 5;
export const SDP_ID = /^kp[0-9a-f]{12}$/;

const SHIFTS = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
const CONSTANTS = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

/** MD5 of the UTF-8 bytes of text, as 32 lower-case hex digits. */
export function md5Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const blocks = ((bytes.length + 8) >>> 6) + 1;
  const words = new Uint32Array(blocks * 16);
  for (let i = 0; i < bytes.length; i++) words[i >> 2]! |= bytes[i]! << ((i % 4) * 8);
  words[bytes.length >> 2]! |= 0x80 << ((bytes.length % 4) * 8);
  words[blocks * 16 - 2] = (bytes.length * 8) >>> 0;
  words[blocks * 16 - 1] = Math.floor(bytes.length / 0x20000000);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let offset = 0; offset < words.length; offset += 16) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const next = d; d = c; c = b;
      const x = (a + f + CONSTANTS[i]! + words[offset + g]!) | 0;
      b = (b + ((x << SHIFTS[i]!) | (x >>> (32 - SHIFTS[i]!)))) | 0;
      a = next;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  return [a0, b0, c0, d0].map(v => Array.from({ length: 4 }, (_, i) => ((v >>> (i * 8)) & 255).toString(16).padStart(2, '0')).join('')).join('');
}

export type DigestAuth = { username: string; realm: string; nonce: string; uri: string; response: string; qop: string | null; nc: string | null; cnonce: string | null; algorithm: string | null };

/** The fields of an "Authorization: Digest ..." header, or null when it is not a complete Digest header. */
export function parseDigest(header: string | null): DigestAuth | null {
  if (!header || header.length > 2000 || !/^Digest\s+/i.test(header)) return null;
  const fields: Record<string, string> = {};
  for (const m of header.replace(/^Digest\s+/i, '').matchAll(/([A-Za-z]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*))/g)) {
    fields[m[1]!.toLowerCase()] = (m[2] ?? m[3] ?? '').replace(/\\(.)/g, '$1');
  }
  const { username, realm, nonce, uri, response } = fields;
  if (!username || !realm || !nonce || !uri || !response || !/^[0-9a-f]{32}$/i.test(response)) return null;
  const qop = fields.qop ?? null;
  if (qop !== null && (qop !== 'auth' || !fields.nc || !fields.cnonce)) return null;
  return { username, realm, nonce, uri, response: response.toLowerCase(), qop, nc: fields.nc ?? null, cnonce: fields.cnonce ?? null, algorithm: fields.algorithm ?? null };
}

/** Whether the Digest response proves the password (MD5, with or without qop auth). Compared in constant time. */
export function digestMatches(auth: DigestAuth, method: string, password: string): boolean {
  if (auth.algorithm !== null && auth.algorithm.toUpperCase() !== 'MD5') return false;
  const ha1 = md5Hex(`${auth.username}:${auth.realm}:${password}`);
  const ha2 = md5Hex(`${method}:${auth.uri}`);
  const expected = auth.qop ? md5Hex(`${ha1}:${auth.nonce}:${auth.nc}:${auth.cnonce}:${auth.qop}:${ha2}`) : md5Hex(`${ha1}:${auth.nonce}:${ha2}`);
  let diff = expected.length ^ auth.response.length;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ (auth.response.charCodeAt(i) || 0);
  return diff === 0;
}

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');

async function nonceSignature(key: CryptoKey, issued: number) {
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`sdp-nonce|${issued}`))).slice(0, 32);
}

/** A nonce the Worker can check later without storing it: the issue time and its HMAC. */
export async function issueNonce(key: CryptoKey, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  return `${nowSec}-${await nonceSignature(key, nowSec)}`;
}

/** 'ok' for a nonce this Worker issued within the TTL, 'stale' for an older one, 'invalid' otherwise. */
export async function checkNonce(key: CryptoKey, nonce: string, nowSec = Math.floor(Date.now() / 1000)): Promise<'ok' | 'stale' | 'invalid'> {
  const m = /^(\d{10})-([0-9a-f]{32})$/.exec(nonce);
  if (!m) return 'invalid';
  const issued = Number(m[1]);
  if (m[2] !== await nonceSignature(key, issued) || issued > nowSec + 60) return 'invalid';
  return nowSec - issued > SDP_NONCE_TTL_SEC ? 'stale' : 'ok';
}

/** The WWW-Authenticate challenge the printer answers with its Digest login. */
export function digestChallenge(nonce: string, stale = false): string {
  return `Digest realm="${SDP_REALM}", qop="auth", algorithm=MD5, nonce="${nonce}"${stale ? ', stale=true' : ''}`;
}

// The printer's ePOS answer codes (ePOS-Print XML response code) as the admin shows them.
export const EPOS_ERROR_MESSAGES: Record<string, string> = {
  EPTR_COVER_OPEN: 'Der Deckel des Druckers ist offen.',
  EPTR_REC_EMPTY: 'Im Drucker ist kein Papier.',
  EPTR_AUTOMATICAL: 'Der Drucker meldet einen Fehler (z. B. Papierstau). Bitte am Drucker prüfen.',
  EPTR_CUTTER: 'Der Abschneider des Druckers klemmt.',
  EPTR_MECHANICAL: 'Der Drucker meldet einen mechanischen Fehler.',
  EPTR_UNRECOVERABLE: 'Der Drucker meldet einen schweren Fehler. Bitte aus- und wieder einschalten.',
  EX_TIMEOUT: 'Der Drucker hat nicht rechtzeitig gedruckt.',
  DeviceNotFound: 'Der Drucker hat das Gerät "local_printer" nicht gefunden.',
  SchemaError: 'Der Drucker konnte die Druckdaten nicht lesen.',
  PrintSystemError: 'Der Drucker meldet einen Systemfehler.',
};

export function eposErrorMessage(code: string): string {
  return EPOS_ERROR_MESSAGES[code] ?? `Der Drucker hat nicht gedruckt (${code || 'ohne Code'}).`;
}

export type KitchenContext = {
  order?: { order_number?: number; order_type?: 'pickup' | 'delivery'; channel?: 'online' | 'counter' | 'phone' | null; payment_method?: string;
    notes?: string | null; created_at?: string | null;
    // The Fahrer-Bon of a phone delivery (claim_print_job_v1, migration 202611281601); absent on every other ticket.
    delivery?: { customer_name?: string | null; customer_phone?: string | null; delivery_address?: Record<string, unknown> | null;
      total_cents?: number | null; payment_status?: string | null } | null } | null;
  items?: Array<Pick<OrderItem, 'product_name' | 'quantity' | 'options' | 'preparation_note' | 'loyalty_reward' | 'removed_options'>> | null;
};

function paymentLabel(method: string | undefined): string {
  if (method === 'cash') return 'Bar';
  if (method === 'card') return 'Karte';
  return method ?? '';
}

function berlinTime(iso: string | null | undefined): string {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(ms) ? '' : new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }).format(new Date(ms));
}

/** The kitchen ticket of a claimed job: the same lines as the PassPRNT kitchen ticket, plus the time it came in. */
export function kitchenTicket(context: KitchenContext): KitchenTicket {
  const order = context.order;
  if (!order || typeof order.order_number !== 'number' || !order.order_type) throw new Error('kitchen ticket without order');
  const items = (context.items ?? []).map(raw => {
    const item = { ...raw, options: Array.isArray(raw.options) ? raw.options : [] } as OrderItem;
    const lines: KitchenTicket['items'][number]['lines'] = [];
    for (const row of itemComponents(item)) {
      lines.push({ text: row.component.name ?? '', level: 1 });
      for (const option of row.options) if (option.name) lines.push({ text: option.name, level: 2 });
      for (const text of row.removed) lines.push({ text, level: 2 });
    }
    for (const option of namedOptions(item)) if (option.name) lines.push({ text: option.name, level: 1 });
    for (const text of removedOptions(item)) lines.push({ text, level: 1 });
    return { title: `${item.quantity}x ${item.product_name}`, reward: rewardCard(item), lines, note: item.preparation_note?.trim() || null };
  });
  const view = { order_number: order.order_number, order_type: order.order_type, channel: order.channel ?? null };
  return {
    number: String(displayPickupNumber(view)),
    meta: [typeLabel(view), paymentLabel(order.payment_method), berlinTime(order.created_at)].filter(Boolean).join(' - '),
    items,
    orderNote: typeof order.notes === 'string' && order.notes.trim() ? order.notes.trim() : null,
    delivery: order.delivery ? driverTicket({ ...order.delivery, order_type: order.order_type, channel: order.channel ?? null,
      payment_method: order.payment_method ?? '' }) : null,
  };
}
