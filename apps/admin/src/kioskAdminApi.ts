// Betrieb › Kiosk (docs/KIOSK.md): what the admin page calls. Owners and admins only; the database and the Worker check
// it again. Pairing, the list and "Kiosk trennen" are RPCs (audited); the kiosk's own SumUp Solo is paired through the
// admin Worker, which talks to SumUp with the business's keys (never shown here).

export type Kiosk = {
  id: string; name: string; createdAt: string; lastSeenAt: string | null; online: boolean;
  readerId: string | null; readerName: string | null; readerModel: string | null; cardReady: boolean;
};
export type KioskPairing = { code: string; expiresAt: string; name: string };
export type KioskDb = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { message?: string; code?: string } | null }>;
  auth: { getSession(): Promise<{ data: { session: { access_token?: string } | null } }> };
};

const RPC_ERRORS: Record<string, string> = {
  '42501': 'Nur Inhaber und Admins dürfen Kiosks verwalten.',
  '22023': 'Bitte einen Namen (höchstens 60 Zeichen) eingeben.',
};
const failure = (error: { message?: string; code?: string }) => new Error(RPC_ERRORS[error.code ?? ''] ?? error.message ?? 'Fehlgeschlagen.');

const text = (v: unknown) => (typeof v === 'string' ? v : null);
export function parseKiosks(raw: unknown): Kiosk[] {
  return (Array.isArray(raw) ? raw : []).flatMap(k => (k && typeof k.id === 'string' && typeof k.name === 'string' ? [{
    id: k.id, name: k.name, createdAt: text(k.createdAt) ?? '', lastSeenAt: text(k.lastSeenAt), online: k.online === true,
    readerId: text(k.readerId), readerName: text(k.readerName), readerModel: text(k.readerModel), cardReady: k.cardReady === true,
  }] : []));
}

export async function loadKiosks(db: KioskDb, tenantId: string): Promise<Kiosk[]> {
  const { data, error } = await db.rpc('list_kiosks_v1', { p_tenant_id: tenantId, p_source: 'admin_ui' });
  if (error) throw failure(error);
  return parseKiosks(data);
}

export async function createKioskPairing(db: KioskDb, tenantId: string, name: string): Promise<KioskPairing> {
  const { data, error } = await db.rpc('create_kiosk_pairing_v1', { p_tenant_id: tenantId, p_name: name.trim(), p_source: 'admin_ui' });
  if (error) throw failure(error);
  return data as KioskPairing;
}

export async function revokeKiosk(db: KioskDb, tenantId: string, kioskId: string): Promise<void> {
  const { error } = await db.rpc('revoke_kiosk_v1', { p_tenant_id: tenantId, p_kiosk_id: kioskId, p_source: 'admin_ui' });
  if (error) throw failure(error);
}

// The kiosk's Solo through the admin Worker (kioskApi.ts).
async function workerCall(db: KioskDb, path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data } = await db.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Bitte melde dich erneut an.');
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...body, source: 'admin_ui' }),
  });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) throw new Error(typeof payload.error === 'string' ? payload.error : 'SumUp-Aktion fehlgeschlagen.');
  return payload;
}

// The pairing code the Solo shows (oberes Menü → Verbindungen → API → Verbinden): 8–9 letters/digits.
export const normalizeSoloCode = (input: string) => input.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 9);
export const isSoloCode = (code: string) => /^[A-Z0-9]{8,9}$/.test(code);

export function pairKioskSolo(db: KioskDb, tenantId: string, kioskId: string, pairingCode: string) {
  return workerCall(db, '/api/kiosk/solo/pair', { tenantId, kioskId, pairingCode });
}
export function unpairKioskSolo(db: KioskDb, tenantId: string, kioskId: string) {
  return workerCall(db, '/api/kiosk/solo/unpair', { tenantId, kioskId });
}

// "zuletzt gesehen" in German time.
export function lastSeenText(kiosk: Pick<Kiosk, 'online' | 'lastSeenAt'>, now = new Date()): string {
  if (kiosk.online) return 'Online';
  if (!kiosk.lastSeenAt) return 'Noch nie verbunden';
  const at = new Date(kiosk.lastSeenAt);
  if (Number.isNaN(at.getTime())) return 'Offline';
  const sameDay = at.toDateString() === now.toDateString();
  const fmt = new Intl.DateTimeFormat('de-DE', sameDay ? { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }
    : { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
  return `Offline · zuletzt ${fmt.format(at)}`;
}
