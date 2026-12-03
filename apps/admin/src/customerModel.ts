// Client for the customer list and the newsletter (migration 202610281002, docs/KUNDEN_NEWSLETTER.md). The admin pages
// Kunden and Newsletter use exactly these calls, so an API or AI client with a member's JWT has the same capabilities
// (p_source 'api' or 'ai'). Owners and admins only; every read is written to the restaurant's read log, every change
// to the audit log. There is no call that confirms a subscription by hand or sends mail to the list.

export type CustomerKind = 'account' | 'guest';
export type CustomerKindFilter = CustomerKind | 'all';
export type NewsletterStatus = 'pending' | 'confirmed' | 'unsubscribed';
export type NewsletterFilter = NewsletterStatus | 'none' | 'all';
export type CustomerSort = 'last_order' | 'revenue' | 'orders' | 'name';
// Student mark (migration 202611131601, docs/SCHUELERANGEBOT.md): self-declared on /schueler or set here.
export type StudentFilter = 'all' | 'student' | 'not_student';
export type StudentMark = { source: 'self' | 'admin'; since: string; validUntil: string };
export type RaffleStatus = 'active' | 'awaiting_guardian' | 'awaiting_adult' | 'excluded';
export type RaffleLot = { participantNumber: number; status: RaffleStatus };
// Age rule of new accounts (docs/KUNDENKONTO_ALTER.md); null: account from before the rule, or a guest.
export type AgeCheck = 'undeclared' | 'awaiting_guardian' | 'active';
export type Customer = {
  kind: CustomerKind; customerId: string | null; name: string; email: string | null; phone: string | null; orders: number; revenueCents: number;
  firstOrderAt: string | null; lastOrderAt: string | null; registeredAt: string | null; newsletter: NewsletterStatus | null;
  student: StudentMark | null; raffle: RaffleLot | null; ageCheck: AgeCheck | null;
};
// raffle: accounts with a raffle entry (202611172001; 0 against an older database).
export type CustomerCounts = { customers: number; accounts: number; guests: number; subscribed: number; students: number; raffle: number };
export type CustomerList = { currency: string; counts: CustomerCounts; customers: Customer[]; hasMore: boolean };
export type CustomerQuery = { search: string; kind: CustomerKindFilter; newsletter: NewsletterFilter; sort: CustomerSort; student: StudentFilter };

export type Subscriber = {
  id: string; email: string; status: NewsletterStatus; requestedAt: string; confirmedAt: string | null; unsubscribedAt: string | null;
  expired: boolean; source: 'checkout' | 'shop_form' | 'account' | null;
};
export type SubscriberList = {
  canEdit: boolean; enabled: boolean; counts: Record<NewsletterStatus, number>; subscribers: Subscriber[]; hasMore: boolean;
};
export type ConsentEvent = {
  event: 'requested' | 'confirmed' | 'unsubscribed'; source: string; createdAt: string; consentVersion: string | null; consentText: string | null;
  networkRecorded: boolean;
};
type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };

export const PAGE_SIZE = 50;
export const DEFAULT_QUERY: CustomerQuery = { search: '', kind: 'all', newsletter: 'all', sort: 'last_order', student: 'all' };
export const RAFFLE_LABELS: Record<RaffleStatus, string> = { active: 'Los aktiv', awaiting_guardian: 'Los wartet auf Eltern vor Ort', awaiting_adult: 'Los wartet auf 18+-Bestätigung', excluded: 'Vom Gewinnspiel ausgeschlossen' };
export const AGE_CHECK_LABELS: Record<AgeCheck, string> = { undeclared: 'Alter fehlt', awaiting_guardian: 'Wartet auf Eltern', active: 'Aktiv' };
export const NEWSLETTER_LABELS: Record<NewsletterStatus, string> = { confirmed: 'Angemeldet', pending: 'Wartet auf Bestätigung', unsubscribed: 'Abgemeldet' };
export const SOURCE_LABELS: Record<string, string> = {
  checkout: 'Kasse im Shop', shop_form: 'Newsletter-Seite im Shop', account: 'Kundenkonto im Shop', confirm_link: 'Bestätigungslink', unsubscribe_link: 'Abmeldelink',
  one_click: 'Abmelden im E-Mail-Programm', admin_ui: 'Admin', api: 'API', ai: 'KI',
};
const EVENT_LABELS: Record<ConsentEvent['event'], string> = { requested: 'Anmeldung', confirmed: 'Bestätigt', unsubscribed: 'Abgemeldet' };

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const textOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const STATUSES: readonly NewsletterStatus[] = ['pending', 'confirmed', 'unsubscribed'];
const status = (v: unknown) => (STATUSES.includes(v as NewsletterStatus) ? v as NewsletterStatus : null);

export function studentMark(raw: any): StudentMark | null {
  return raw && (raw.source === 'self' || raw.source === 'admin') && typeof raw.validUntil === 'string'
    ? { source: raw.source, since: text(raw.since), validUntil: raw.validUntil } : null;
}
const RAFFLE_STATUSES: readonly RaffleStatus[] = ['active', 'awaiting_guardian', 'awaiting_adult', 'excluded'];
const AGE_CHECKS: readonly AgeCheck[] = ['undeclared', 'awaiting_guardian', 'active'];
function customer(raw: any): Customer | null {
  if (!raw || (raw.kind !== 'account' && raw.kind !== 'guest')) return null;
  return {
    kind: raw.kind, customerId: textOrNull(raw.customerId), name: text(raw.name), email: textOrNull(raw.email), phone: textOrNull(raw.phone),
    orders: count(raw.orders), revenueCents: count(raw.revenueCents), firstOrderAt: textOrNull(raw.firstOrderAt), lastOrderAt: textOrNull(raw.lastOrderAt),
    registeredAt: textOrNull(raw.registeredAt), newsletter: status(raw.newsletter), student: studentMark(raw.student),
    raffle: raw.raffle && Number.isInteger(raw.raffle.participantNumber) && RAFFLE_STATUSES.includes(raw.raffle.status)
      ? { participantNumber: raw.raffle.participantNumber, status: raw.raffle.status } : null,
    ageCheck: AGE_CHECKS.includes(raw.ageCheck) ? raw.ageCheck : null,
  };
}
export function toCustomerList(raw: any): CustomerList {
  const c = raw?.counts;
  return {
    currency: typeof raw?.currency === 'string' && raw.currency ? raw.currency : 'EUR',
    counts: { customers: count(c?.customers), accounts: count(c?.accounts), guests: count(c?.guests), subscribed: count(c?.subscribed), students: count(c?.students), raffle: count(c?.raffle) },
    customers: Array.isArray(raw?.customers) ? raw.customers.map(customer).filter((x: Customer | null): x is Customer => x !== null) : [],
    hasMore: raw?.hasMore === true,
  };
}
function subscriber(raw: any): Subscriber | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.email !== 'string' || !status(raw.status)) return null;
  return {
    id: raw.id, email: raw.email, status: raw.status, requestedAt: text(raw.requestedAt), confirmedAt: textOrNull(raw.confirmedAt),
    unsubscribedAt: textOrNull(raw.unsubscribedAt), expired: raw.expired === true,
    source: raw.source === 'checkout' || raw.source === 'shop_form' || raw.source === 'account' ? raw.source : null,
  };
}
export function toSubscriberList(raw: any): SubscriberList {
  return {
    canEdit: raw?.canEdit === true, enabled: raw?.settings?.enabled === true,
    counts: { pending: count(raw?.counts?.pending), confirmed: count(raw?.counts?.confirmed), unsubscribed: count(raw?.counts?.unsubscribed) },
    subscribers: Array.isArray(raw?.subscribers) ? raw.subscribers.map(subscriber).filter((x: Subscriber | null): x is Subscriber => x !== null) : [],
    hasMore: raw?.hasMore === true,
  };
}
export function toConsentEvents(raw: any): ConsentEvent[] {
  return (Array.isArray(raw?.events) ? raw.events : []).filter((e: any) => e && (e.event === 'requested' || e.event === 'confirmed' || e.event === 'unsubscribed'))
    .map((e: any) => ({ event: e.event, source: text(e.source), createdAt: text(e.createdAt), consentVersion: textOrNull(e.consentVersion),
      consentText: textOrNull(e.consentText), networkRecorded: e.networkRecorded === true }));
}

const when = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const day = (iso: string) => new Date(iso).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
export const money = (cents: number, currency: string) => new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100);

export function customerTitle(c: Customer) { return c.name || c.email || 'Ohne Namen'; }
// "Kundenkonto seit 01.10.2026 · 2 Bestellungen · 30,00 € · erste 18.10.2026, letzte 26.10.2026" and the like.
export function customerMeta(c: Customer, currency: string) {
  const parts = [c.kind === 'account' ? (c.registeredAt ? `Kundenkonto seit ${day(c.registeredAt)}` : 'Kundenkonto') : 'Gast'];
  parts.push(c.orders === 1 ? '1 Bestellung' : `${c.orders} Bestellungen`);
  if (c.orders) parts.push(money(c.revenueCents, currency));
  if (c.firstOrderAt && c.lastOrderAt) parts.push(c.orders > 1 ? `erste ${day(c.firstOrderAt)}, letzte ${day(c.lastOrderAt)}` : `am ${day(c.lastOrderAt)}`);
  return parts.join(' · ');
}
// The table footer: the page against the total for the whole list; with a search or filter the total does not apply
// (the counts are of all customers), so the matches shown, with + when there are more.
export function customerCountLabel(list: Pick<CustomerList, 'counts' | 'customers' | 'hasMore'>, filtered: boolean) {
  const shown = list.customers.length;
  return filtered ? `${shown}${list.hasMore ? '+' : ''} Treffer` : `1–${shown} von ${list.counts.customers}`;
}

export const customerDay = (iso: string | null) => (iso ? day(iso) : '—');
// Two letters for the avatar: first and last word of the name ("Anna Becker" -> "AB"), else the start of the e-mail.
export function customerInitials(c: Pick<Customer, 'name' | 'email'>) {
  const words = (c.name ?? '').split(/\s+/).filter(w => /\p{L}/u.test(w));
  const letters = words.length > 1 ? words[0][0] + words[words.length - 1][0] : words[0]?.slice(0, 2) || (c.email ?? '').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2) || '·';
  return letters.toLocaleUpperCase('de-DE');
}
export function customerContact(c: Customer) { return [c.email, c.phone].filter(Boolean).join(' · ') || '—'; }

// "Angemeldet seit 27.10.2026, 18:02 · über Kasse im Shop", "Link abgelaufen" and the like.
export function subscriberMeta(s: Subscriber) {
  const parts: string[] = [];
  if (s.status === 'confirmed' && s.confirmedAt) parts.push(`Bestätigt ${when(s.confirmedAt)}`);
  if (s.status === 'pending') parts.push(s.expired ? `Link abgelaufen (angefragt ${when(s.requestedAt)})` : `Angefragt ${when(s.requestedAt)}`);
  if (s.status === 'unsubscribed' && s.unsubscribedAt) parts.push(`Abgemeldet ${when(s.unsubscribedAt)}`);
  if (s.source) parts.push(`über ${SOURCE_LABELS[s.source]}`);
  return parts.join(' · ');
}
// One line of the proof: "27.10.2026, 18:02 · Anmeldung über Kasse im Shop (Text nl-2026-10-28, Anschluss gespeichert)".
export function consentEventText(e: ConsentEvent) {
  const extra = [e.event === 'requested' && e.consentVersion ? `Text ${e.consentVersion}` : null, e.networkRecorded ? 'Anschluss gespeichert' : null].filter(Boolean);
  return `${when(e.createdAt)} · ${EVENT_LABELS[e.event]} über ${SOURCE_LABELS[e.source] ?? e.source}${extra.length ? ` (${extra.join(', ')})` : ''}`;
}

export function customerError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return 'Nur Inhaber und Admins dürfen Kundendaten sehen und ändern.';
  if (error.code === 'P0002') return 'Diesen Eintrag gibt es nicht mehr. Bitte neu laden.';
  if (error.code === '22023') return error.message === 'already unsubscribed' ? 'Diese Adresse ist bereits abgemeldet.' : 'Die Anfrage ist ungültig.';
  if (error.code === 'PGRST202') return 'Diese Funktion ist noch nicht eingerichtet (Datenbank-Update fehlt).';
  return error.message ?? 'Das hat nicht geklappt. Bitte erneut versuchen.';
}
async function call(db: RpcClient, name: string, args: Record<string, unknown>): Promise<any> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(customerError(error));
  return data;
}

export async function loadCustomers(db: RpcClient, tenantId: string, query: CustomerQuery = DEFAULT_QUERY, offset = 0) {
  return toCustomerList(await call(db, 'list_customers_v1', {
    p_tenant_id: tenantId, p_search: query.search.trim() || null, p_kind: query.kind, p_newsletter: query.newsletter, p_sort: query.sort,
    p_limit: PAGE_SIZE, p_offset: offset, p_source: 'admin_ui',
    // Sent only when filtering, so the list keeps working against a database without the student migration.
    ...(query.student && query.student !== 'all' ? { p_student: query.student } : {}),
  }));
}
export async function loadSubscribers(db: RpcClient, tenantId: string, filter: NewsletterStatus | 'all' = 'all', search = '', offset = 0) {
  return toSubscriberList(await call(db, 'list_newsletter_subscribers_v1', {
    p_tenant_id: tenantId, p_status: filter === 'all' ? null : filter, p_search: search.trim() || null, p_limit: PAGE_SIZE, p_offset: offset, p_source: 'admin_ui',
  }));
}
export async function loadConsentEvents(db: RpcClient, tenantId: string, subscriberId: string) {
  return toConsentEvents(await call(db, 'get_newsletter_subscriber_v1', { p_tenant_id: tenantId, p_subscriber_id: subscriberId, p_source: 'admin_ui' }));
}
export async function setNewsletterEnabled(db: RpcClient, tenantId: string, enabled: boolean) {
  return (await call(db, 'set_newsletter_settings_v1', { p_tenant_id: tenantId, p_enabled: enabled, p_source: 'admin_ui' }))?.enabled === true;
}
export async function unsubscribeSubscriber(db: RpcClient, tenantId: string, subscriberId: string) {
  return subscriber(await call(db, 'unsubscribe_newsletter_subscriber_v1', { p_tenant_id: tenantId, p_subscriber_id: subscriberId, p_source: 'admin_ui' }));
}

// Sets or removes the student mark of a customer account (set_customer_student_v1, audited). Returns the new mark.
export async function setCustomerStudent(db: RpcClient, tenantId: string, customerId: string, student: boolean) {
  return studentMark((await call(db, 'set_customer_student_v1', { p_tenant_id: tenantId, p_customer_id: customerId, p_student: student, p_source: 'admin_ui' }))?.student);
}
// "Schüler/in seit 13.11.2026 (selbst eingetragen), gültig bis 31.07.2027".
export function studentMeta(mark: StudentMark) {
  return `${mark.source === 'self' ? 'Selbst eingetragen' : 'Im Admin gesetzt'}${mark.since ? ` am ${day(mark.since)}` : ''}, gültig bis ${day(mark.validUntil)}`;
}
