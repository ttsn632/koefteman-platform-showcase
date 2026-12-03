// Field-level encryption of the Personalbogen (docs/PERSONALBOGEN.md "Verschlüsselung"). The admin Worker encrypts the
// three envelopes of a staff record (employee_ct, employee_sensitive_ct, employment_ct, migration 202611051001) before it
// calls the RPCs and decrypts them after reading, so the database, its backups, the Supabase dashboard and every AI path
// only ever see ciphertext.
//
// * AES-256-GCM (WebCrypto), a random 96-bit IV per write.
// * Envelope: v1.<key-id>.<iv>.<ciphertext+tag>, base64url without padding (the shape the database checks).
// * Additional authenticated data: tenant, record and section. A ciphertext copied to another record, another
//   restaurant or another envelope of the same record does not decrypt.
// * The key is the Worker secret STAFF_DATA_KEY: one or more "<key-id>:<base64 of 32 random bytes>" entries separated
//   by commas. The first entry encrypts every write; all entries decrypt, so a rotation adds the new key in front and
//   keeps the old one until every record was saved again. The key never goes into the database, a response or a log
//   line, and no error message of this module carries key material or plaintext.

export type StaffSection = 'employee' | 'employee_sensitive' | 'employment';
export type EnvelopeContext = { tenantId: string; recordId: string; section: StaffSection };
export type StaffKeyring = { current: { id: string; key: CryptoKey }; keys: Map<string, CryptoKey> };
// Why a key or an envelope could not be used; codes only.
//   key_missing      STAFF_DATA_KEY is not set
//   key_invalid      STAFF_DATA_KEY is set but not in the format above (never says which part)
//   envelope_invalid the stored value is not an envelope of this format
//   unknown_key      the envelope names a key id that STAFF_DATA_KEY no longer holds (a lost key, docs/PERSONALBOGEN.md)
//   decrypt_failed   the key id is known but the envelope does not open: another key under the same id, or the
//                    ciphertext belongs to another record, restaurant or section, or it was changed
export type StaffCryptoCode = 'key_missing' | 'key_invalid' | 'envelope_invalid' | 'unknown_key' | 'decrypt_failed';

export class StaffCryptoError extends Error {
  override name = 'StaffCryptoError';
  constructor(readonly code: StaffCryptoCode) { super(`staff crypto: ${code}`); }
}

const VERSION = 'v1';
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;
const B64URL = /^[A-Za-z0-9_-]+$/;
const ENVELOPE = /^v1\.([A-Za-z0-9_-]{1,32})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{22,})$/;
// The database refuses longer envelopes (staff_record_envelope_ok).
export const MAX_ENVELOPE_LENGTH = 65536;
const SECTIONS: readonly StaffSection[] = ['employee', 'employee_sensitive', 'employment'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64(value: string): Uint8Array | null {
  const normal = value.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normal)) return null;
  try {
    const binary = atob(normal.padEnd(Math.ceil(normal.length / 4) * 4, '='));
    return Uint8Array.from(binary, c => c.charCodeAt(0));
  } catch { return null; }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

// tenant|record|section, lowercased ids; the version prefix keeps a later format from sharing AAD with this one.
function aad(ctx: EnvelopeContext): Uint8Array<ArrayBuffer> {
  if (!UUID.test(ctx.tenantId) || !UUID.test(ctx.recordId) || !SECTIONS.includes(ctx.section)) throw new StaffCryptoError('envelope_invalid');
  return encoder.encode(`koefteman-staff-record/${VERSION}|${ctx.tenantId.toLowerCase()}|${ctx.recordId.toLowerCase()}|${ctx.section}`);
}

// Imported keyrings per secret value, so a Worker isolate imports each key once.
const keyrings = new Map<string, Promise<StaffKeyring>>();

// The keyring of STAFF_DATA_KEY; throws StaffCryptoError('key_missing' | 'key_invalid').
export function staffKeyring(secret: string | undefined): Promise<StaffKeyring> {
  const value = (secret ?? '').trim();
  if (!value) return Promise.reject(new StaffCryptoError('key_missing'));
  let ring = keyrings.get(value);
  if (!ring) {
    ring = importKeyring(value);
    ring.catch(() => keyrings.delete(value));
    keyrings.set(value, ring);
  }
  return ring;
}

async function importKeyring(value: string): Promise<StaffKeyring> {
  const keys = new Map<string, CryptoKey>();
  let current: StaffKeyring['current'] | null = null;
  for (const entry of value.split(',')) {
    const split = entry.trim().indexOf(':');
    const id = entry.trim().slice(0, split), raw = split > 0 ? fromBase64(entry.trim().slice(split + 1).trim()) : null;
    if (split <= 0 || !KEY_ID.test(id) || keys.has(id) || !raw || raw.length !== 32) throw new StaffCryptoError('key_invalid');
    const key = await crypto.subtle.importKey('raw', raw as Uint8Array<ArrayBuffer>, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
      .catch(() => { throw new StaffCryptoError('key_invalid'); });
    raw.fill(0);
    keys.set(id, key);
    current ??= { id, key };
  }
  if (!current) throw new StaffCryptoError('key_invalid');
  return { current, keys };
}

// Encrypts one section (a JSON object) for one record of one restaurant with the current key.
export async function encryptEnvelope(ring: StaffKeyring, ctx: EnvelopeContext, value: Record<string, unknown>): Promise<string> {
  const data = aad(ctx);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: data, tagLength: 128 }, ring.current.key,
    encoder.encode(JSON.stringify(value))));
  const envelope = `${VERSION}.${ring.current.id}.${toBase64Url(iv)}.${toBase64Url(sealed)}`;
  if (envelope.length > MAX_ENVELOPE_LENGTH) throw new StaffCryptoError('envelope_invalid');
  return envelope;
}

// The key id an envelope was written with, or null when the value is not an envelope.
export function envelopeKeyId(envelope: string): string | null {
  return ENVELOPE.exec(envelope)?.[1] ?? null;
}

// Decrypts one section. Throws StaffCryptoError('envelope_invalid' | 'unknown_key' | 'decrypt_failed').
export async function decryptEnvelope(ring: StaffKeyring, ctx: EnvelopeContext, envelope: string): Promise<Record<string, unknown>> {
  const match = typeof envelope === 'string' && envelope.length <= MAX_ENVELOPE_LENGTH ? ENVELOPE.exec(envelope) : null;
  if (!match || !B64URL.test(match[2]) || !B64URL.test(match[3])) throw new StaffCryptoError('envelope_invalid');
  const data = aad(ctx);
  const key = ring.keys.get(match[1]);
  if (!key) throw new StaffCryptoError('unknown_key');
  const iv = fromBase64(match[2]), sealed = fromBase64(match[3]);
  if (!iv || iv.length !== 12 || !sealed || sealed.length < 16) throw new StaffCryptoError('envelope_invalid');
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as Uint8Array<ArrayBuffer>, additionalData: data, tagLength: 128 }, key,
      sealed as Uint8Array<ArrayBuffer>);
  } catch { throw new StaffCryptoError('decrypt_failed'); }
  let value: unknown;
  try { value = JSON.parse(decoder.decode(plain)); } catch { throw new StaffCryptoError('decrypt_failed'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new StaffCryptoError('decrypt_failed');
  return value as Record<string, unknown>;
}
