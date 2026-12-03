// Client for the tenant-scoped, audited Prüfliste RPCs (migration 202610241501, docs/BETRUGSSIGNALE.md). The admin page
// Marketing -> Prüfliste uses exactly these calls, so an API or AI client with a member's JWT has the same capabilities.
// The database never returns a hash or a raw value of a signal, only which kind of value matched.

export type ReviewStatus = 'open' | 'approved' | 'rejected';
export type ReviewFilter = ReviewStatus | 'all';
export type ReviewReason = 'registration_cluster' | 'account_match' | 'order_match' | 'payment_match' | 'referral_match' | 'reward_hold';
export type MatchKind = 'email' | 'phone' | 'address' | 'payment' | 'connection';
export type FraudMatch = {
  customerId: string | null; customerName: string | null; customerEmail: string | null; orderId: string | null; orderNumber: number | null;
  orderName: string | null; deletedAccount: boolean; kinds: MatchKind[]; lastAt: string;
};
export type FraudReview = {
  id: string; reason: ReviewReason; signals: string[]; registrations: number | null; windowHours: number | null; status: ReviewStatus;
  note: string | null; createdAt: string; decidedAt: string | null; expiresAt: string | null; accountDeleted: boolean;
  customer: { id: string; name: string; email: string | null; createdAt: string } | null; order: { id: string; number: number | null } | null;
  matches: FraudMatch[];
};
// The only setting; retention (90 days, also after account deletion), connection window and cluster are fixed (F3).
export type FraudSettings = { connectionCheck: boolean };
export type FraudState = {
  canEdit: boolean; settings: FraudSettings; counts: Record<ReviewStatus, number>; reviews: FraudReview[]; hasMore: boolean;
};
type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };

export const DEFAULT_SETTINGS: FraudSettings = { connectionCheck: true };
export const PAGE_SIZE = 50;

export const REASON_LABELS: Record<ReviewReason, string> = {
  registration_cluster: 'Viele Konten von einem Anschluss',
  account_match: 'Neues Konto passt zu einem anderen',
  order_match: 'Erste Bestellung passt zu einem anderen Kunden',
  payment_match: 'Zahlungsmittel schon von einem anderen Kunden benutzt',
  referral_match: 'Empfehlung: Werber und Geworbener passen zusammen',
  reward_hold: 'Neukundenvorteil angehalten',
};
// reward_eligibility_v1 reasons as the Prüfliste names them.
export const SIGNAL_LABELS: Record<string, string> = {
  email_match: 'gleiche E-Mail-Adresse (auch mit Punkten oder +Zusatz)', phone_match: 'gleiche Telefonnummer',
  address_match: 'gleiche Lieferadresse', payment_match: 'gleiche Karte oder gleiches PayPal-Konto',
  connection_match: 'gleicher Internetanschluss kurz zuvor', referrer_match: 'passt zum Werber',
  disposable_email: 'Wegwerf-E-Mail-Adresse', phone_unverified: 'Telefonnummer nicht bestätigt',
};
export const KIND_LABELS: Record<MatchKind, string> = {
  email: 'E-Mail', phone: 'Telefon', address: 'Adresse', payment: 'Zahlungsmittel', connection: 'Anschluss',
};
export const STATUS_LABELS: Record<ReviewStatus, string> = { open: 'Offen', approved: 'Freigegeben', rejected: 'Gesperrt' };

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const textOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const intOrNull = (v: unknown) => (Number.isInteger(v) ? (v as number) : null);
const KINDS: readonly MatchKind[] = ['email', 'phone', 'address', 'payment', 'connection'];
const REASONS = Object.keys(REASON_LABELS) as ReviewReason[];
const STATUSES: readonly ReviewStatus[] = ['open', 'approved', 'rejected'];

function match(raw: any): FraudMatch | null {
  if (!raw || typeof raw !== 'object') return null;
  return {
    customerId: textOrNull(raw.customerId), customerName: textOrNull(raw.customerName), customerEmail: textOrNull(raw.customerEmail),
    orderId: textOrNull(raw.orderId), orderNumber: intOrNull(raw.orderNumber), orderName: textOrNull(raw.orderName),
    deletedAccount: raw.deletedAccount === true, kinds: Array.isArray(raw.kinds) ? raw.kinds.filter((k: unknown) => KINDS.includes(k as MatchKind)) : [],
    lastAt: text(raw.lastAt),
  };
}
function review(raw: any): FraudReview | null {
  if (!raw || typeof raw.id !== 'string' || !REASONS.includes(raw.reason) || !STATUSES.includes(raw.status)) return null;
  const c = raw.customer, o = raw.order;
  return {
    id: raw.id, reason: raw.reason, status: raw.status, note: textOrNull(raw.note),
    signals: Array.isArray(raw.signals) ? raw.signals.filter((s: unknown): s is string => typeof s === 'string') : [],
    registrations: intOrNull(raw.details?.registrations), windowHours: intOrNull(raw.details?.windowHours),
    createdAt: text(raw.createdAt), decidedAt: textOrNull(raw.decidedAt), expiresAt: textOrNull(raw.expiresAt), accountDeleted: raw.accountDeleted === true,
    customer: c && typeof c.id === 'string' ? { id: c.id, name: text(c.name), email: textOrNull(c.email), createdAt: text(c.createdAt) } : null,
    order: o && typeof o.id === 'string' ? { id: o.id, number: intOrNull(o.number) } : null,
    matches: Array.isArray(raw.matches) ? raw.matches.map(match).filter((m: FraudMatch | null): m is FraudMatch => m !== null) : [],
  };
}
function settings(raw: any): FraudSettings {
  return { connectionCheck: typeof raw?.connectionCheck === 'boolean' ? raw.connectionCheck : DEFAULT_SETTINGS.connectionCheck };
}

export function toFraudState(raw: any): FraudState {
  return {
    canEdit: raw?.canEdit === true, settings: settings(raw?.settings),
    counts: { open: count(raw?.counts?.open), approved: count(raw?.counts?.approved), rejected: count(raw?.counts?.rejected) },
    reviews: Array.isArray(raw?.reviews) ? raw.reviews.map(review).filter((r: FraudReview | null): r is FraudReview => r !== null) : [],
    hasMore: raw?.hasMore === true,
  };
}

const when = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// "Kunde Zwei · zwei@example.de" or "Konto gelöscht".
export function reviewTitle(r: FraudReview) {
  if (r.customer) return [r.customer.name || 'Ohne Namen', r.customer.email].filter(Boolean).join(' · ');
  return r.accountDeleted ? 'Konto gelöscht' : 'Unbekanntes Konto';
}
// Why it is in the list: the reason, a registration cluster with its numbers, then the matched kinds of values.
export function reviewReasonText(r: Pick<FraudReview, 'reason' | 'registrations' | 'windowHours' | 'signals'>) {
  const head = r.reason === 'registration_cluster' && r.registrations !== null && r.windowHours !== null
    ? `${r.registrations} neue Konten in ${r.windowHours} Std. vom selben Anschluss` : REASON_LABELS[r.reason];
  const signals = r.signals.map(s => SIGNAL_LABELS[s]).filter(Boolean);
  return signals.length ? `${head}: ${signals.join(', ')}` : head;
}
// One matched identity: "Kunde Eins (eins@example.de) · Telefon, Adresse" or "Bestellung #12 (Gast) · Adresse".
export function matchText(m: FraudMatch) {
  const who = m.customerId ? `${m.customerName || 'Ohne Namen'}${m.customerEmail ? ` (${m.customerEmail})` : ''}`
    : m.orderId ? `Bestellung${m.orderNumber !== null ? ` #${m.orderNumber}` : ''} (${m.orderName ? `Gast ${m.orderName}` : 'Gast'})`
    : 'Gelöschtes Konto';
  return `${who} · ${m.kinds.map(k => KIND_LABELS[k]).join(', ') || '—'}`;
}
// "Eingetragen 24.10.2026, 14:05 · Entscheidung bis 22.01.2027, 14:05 gespeichert" and the like.
export function reviewMeta(r: FraudReview) {
  const parts = [`Eingetragen ${when(r.createdAt)}`];
  if (r.decidedAt) parts.push(`${STATUS_LABELS[r.status]} ${when(r.decidedAt)}`);
  if (r.order?.number != null) parts.push(`Bestellung #${r.order.number}`);
  parts.push(r.expiresAt ? `gelöscht am ${when(r.expiresAt)}` : 'gilt, solange das Konto besteht');
  return parts.join(' · ');
}

export function fraudError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return 'Nur Inhaber und Admins eines aktiven Betriebs dürfen das.';
  if (error.code === 'P0002') return 'Diesen Eintrag gibt es nicht mehr. Bitte neu laden.';
  if (error.code === '23505') return 'Für dieses Konto ist schon ein Eintrag offen.';
  if (error.code === '22023') return error.message === 'invalid settings' ? 'Die Einstellung ist ungültig.' : 'Die Entscheidung ist ungültig (Notiz höchstens 500 Zeichen).';
  return error.message ?? 'Speichern fehlgeschlagen. Bitte erneut versuchen.';
}

async function call(db: RpcClient, name: string, args: Record<string, unknown>): Promise<any> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(fraudError(error));
  return data;
}

export async function loadFraud(db: RpcClient, tenantId: string, status: ReviewFilter = 'open', offset = 0): Promise<FraudState | null> {
  const { data, error } = await db.rpc('get_marketing_fraud_v1', { p_tenant_id: tenantId, p_status: status, p_limit: PAGE_SIZE, p_offset: offset });
  return error ? null : toFraudState(data);
}
export async function decideReview(db: RpcClient, tenantId: string, reviewId: string, status: ReviewStatus, note: string | null) {
  return toFraudState(await call(db, 'decide_marketing_fraud_review_v1', {
    p_tenant_id: tenantId, p_review_id: reviewId, p_status: status, p_note: note?.trim() || null, p_source: 'admin_ui',
  }));
}
export async function saveFraudSettings(db: RpcClient, tenantId: string, next: FraudSettings) {
  return toFraudState(await call(db, 'set_marketing_fraud_settings_v1', {
    p_tenant_id: tenantId, p_settings: { connectionCheck: next.connectionCheck }, p_source: 'admin_ui',
  }));
}
