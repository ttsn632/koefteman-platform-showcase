// Client for the raffle (Gewinnspiel, migrations 202611162001, 202611172001 and 202611201801, docs/GEWINNSPIEL.md): the
// draw overview with the advertising source, the Köfte im Brot products that give the extra lots, the student offer products, the parent's consent given in person at the food truck, the
// entry of a 14-17-year-old at the food truck and the exclusion. Kunden → Kunden uses exactly these calls, so an API or
// AI client with a member's JWT has the same capabilities (p_source 'api' or 'ai'). Owners and admins only; every read
// of the overview is written to the restaurant's read log, every change to the audit log (never the parent's name).
// Extra lots ("stamps") are counted by the database: one per Köfte im Brot (also inside a menu) in paid online orders
// since the account was created, no maximum; nothing here books one. Such an order also makes an account a participant
// on its own (source 'order', 202611251901).
import { customerError } from './customerModel';

export type RaffleEntryStatus = 'active' | 'awaiting_guardian' | 'awaiting_adult' | 'excluded';
export type GuardianOnsite = { guardianName: string; consentedOn: string; recordedAt: string | null; recordedBy: string | null };
// Where an entry came from: online (/gewinnspiel, with the UTM values of its link), onsite (entered at the food truck),
// schueler (/schueler, before 202611172001) or order (automatically with a paid online Köfte-im-Brot order).
export type RaffleSource = { kind: 'online' | 'onsite' | 'schueler' | 'order'; utmSource: string | null; utmMedium: string | null; utmCampaign: string | null };
export type RaffleEntry = {
  customerId: string; participantNumber: number; name: string; underEighteen: boolean; status: RaffleEntryStatus;
  stamps: number; lots: number; counts: boolean; registeredAt: string | null; guardianOnsite: GuardianOnsite | null;
  adultConfirmed: boolean; excludedAt: string | null; source: RaffleSource;
};
export type StampProduct = { id: string; name: string };
export type RaffleSourceTotal = RaffleSource & { participants: number; counting: number };
export type RaffleOverview = {
  raffleOpen: boolean; closesAt: string | null; lotProducts: StampProduct[]; stampProducts: StampProduct[];
  totals: { participants: number; counting: number; lots: number }; sources: RaffleSourceTotal[]; entries: RaffleEntry[];
  // For one customer without an entry: an objection is recorded, so no automatic entry (202611251901).
  objected: boolean;
};
type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };

export const RAFFLE_ENTRY_LABELS: Record<RaffleEntryStatus, string> = {
  active: 'Zählt', awaiting_guardian: 'Wartet auf Eltern vor Ort', awaiting_adult: 'Wartet auf 18+-Bestätigung', excluded: 'Ausgeschlossen',
};

const count = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
const text = (value: unknown) => typeof value === 'string' ? value : '';
const STATUSES: RaffleEntryStatus[] = ['active', 'awaiting_guardian', 'awaiting_adult', 'excluded'];
const KINDS = ['online', 'onsite', 'schueler', 'order'] as const;
const textOrNull = (value: unknown) => typeof value === 'string' && value ? value : null;
function toSource(raw: any): RaffleSource {
  return { kind: KINDS.includes(raw?.kind) ? raw.kind : 'schueler', utmSource: textOrNull(raw?.utmSource), utmMedium: textOrNull(raw?.utmMedium),
    utmCampaign: textOrNull(raw?.utmCampaign) };
}
// "tiktok · cpc · gewinnspiel-dez", "direkt" (online without a campaign), "am Wagen", "/schueler" or "automatisch (Bestellung)".
export function sourceLabel(source: RaffleSource): string {
  if (source.kind === 'onsite') return 'am Wagen';
  if (source.kind === 'order') return 'automatisch (Bestellung)';
  if (source.kind === 'schueler') return '/schueler';
  const utm = [source.utmSource, source.utmMedium, source.utmCampaign].filter(Boolean);
  return utm.length ? utm.join(' · ') : 'direkt';
}

function toOnsite(raw: any): GuardianOnsite | null {
  if (!raw || typeof raw !== 'object' || typeof raw.consentedOn !== 'string') return null;
  return { guardianName: text(raw.guardianName), consentedOn: raw.consentedOn, recordedAt: typeof raw.recordedAt === 'string' ? raw.recordedAt : null,
    recordedBy: typeof raw.recordedBy === 'string' && raw.recordedBy ? raw.recordedBy : null };
}
export function toRaffleEntry(raw: any): RaffleEntry | null {
  if (!raw || typeof raw !== 'object' || typeof raw.customerId !== 'string' || !Number.isInteger(raw.participantNumber) || !STATUSES.includes(raw.status)) return null;
  return { customerId: raw.customerId, participantNumber: raw.participantNumber, name: text(raw.name), underEighteen: raw.underEighteen === true,
    status: raw.status, stamps: count(raw.stamps), lots: Math.max(1, count(raw.lots)), counts: raw.counts === true && raw.status === 'active',
    registeredAt: typeof raw.registeredAt === 'string' ? raw.registeredAt : null, guardianOnsite: toOnsite(raw.guardianOnsite),
    adultConfirmed: raw.adultConfirmed === true, excludedAt: textOrNull(raw.excludedAt), source: toSource(raw.source) };
}
const toProducts = (raw: unknown): StampProduct[] => Array.isArray(raw)
  ? raw.filter(p => p && typeof p.id === 'string').map(p => ({ id: p.id, name: text(p.name) })) : [];
export function toRaffleOverview(raw: any): RaffleOverview {
  const entries = Array.isArray(raw?.entries) ? raw.entries.map(toRaffleEntry).filter((e: RaffleEntry | null): e is RaffleEntry => e !== null) : [];
  const sources = Array.isArray(raw?.sources) ? raw.sources.map((x: any) => ({ ...toSource(x), participants: count(x?.participants), counting: count(x?.counting) })) : [];
  return { raffleOpen: raw?.raffleOpen === true, closesAt: typeof raw?.closesAt === 'string' ? raw.closesAt : null,
    lotProducts: toProducts(raw?.lotProducts), stampProducts: toProducts(raw?.stampProducts),
    totals: { participants: count(raw?.totals?.participants), counting: count(raw?.totals?.counting), lots: count(raw?.totals?.lots) }, sources, entries,
    objected: raw?.objected === true };
}

async function call(db: RpcClient, name: string, args: Record<string, unknown>): Promise<any> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(raffleError(error));
  return data;
}
export function raffleError(error: { code?: string; message?: string }) {
  if (error.code === '22023' && error.message === 'consent not needed') return 'Ab 18 braucht es keine Zustimmung der Eltern.';
  if (error.code === '22023' && error.message === 'invalid input') return 'Bitte den Namen des Elternteils und ein Datum (nicht in der Zukunft) angeben.';
  if (error.code === '22023' && error.message === 'menu not allowed') return 'Ein Menü kann nicht gewählt werden: Das Köfte im Brot im Menü zählt schon von selbst.';
  if (error.code === 'P0002' && error.message === 'product not found') return 'Ein gewähltes Produkt gibt es nicht mehr. Bitte neu laden.';
  if (error.code === 'P0002' && error.message === 'raffle entry not found') return 'Dieses Konto nimmt nicht am Gewinnspiel teil.';
  if (error.code === 'P0002' && error.message === 'customer not found') return 'Diesen Kunden gibt es nicht mehr. Bitte neu laden.';
  if (error.code === '22023' && error.message === 'no customer account') return 'Dieser Kunde hat kein Kundenkonto. Für das Gewinnspiel braucht er eines (ab 14): Darüber benachrichtigen wir die Gewinner.';
  if (error.code === '22023' && error.message === 'account not active') return 'Das Kundenkonto ist noch nicht aktiv. Mit 14 oder 15 müssen die Eltern es zuerst per E-Mail bestätigen.';
  if (error.code === '22023' && error.message === 'already registered') return 'Dieses Konto nimmt schon am Gewinnspiel teil.';
  if (error.code === '22023' && error.message === 'raffle closed') return 'Der Teilnahmeschluss (05.12.2026, 17 Uhr) ist vorbei.';
  return customerError(error);
}

// The whole overview, or (customerId) just that account's entry for the customer panel.
export async function loadRaffle(db: RpcClient, tenantId: string, customerId: string | null = null) {
  return toRaffleOverview(await call(db, 'list_student_raffle_v1', { p_tenant_id: tenantId, p_source: 'admin_ui', p_customer_id: customerId }));
}
// Records (consent) or withdraws the parent's in-person consent; the recorder is the signed-in member.
export async function setGuardianOnsite(db: RpcClient, tenantId: string, customerId: string, consent: boolean, guardianName = '', consentedOn: string | null = null) {
  const data = await call(db, 'set_student_guardian_onsite_v1', { p_tenant_id: tenantId, p_customer_id: customerId, p_consent: consent,
    p_guardian_name: consent ? guardianName.trim() : null, p_consented_on: consent ? consentedOn : null, p_source: 'admin_ui' });
  return toOnsite(data?.guardianOnsite);
}
// A 14-17-year-old at the food truck with a parent who signed the consent form: entry and in-person consent in one step.
export async function addRaffleOnsite(db: RpcClient, tenantId: string, customerId: string, guardianName: string, consentedOn: string) {
  const data = await call(db, 'add_raffle_onsite_v1', { p_tenant_id: tenantId, p_customer_id: customerId, p_guardian_name: guardianName.trim(),
    p_consented_on: consentedOn, p_source: 'admin_ui' });
  return toOnsite(data?.guardianOnsite);
}
// Excludes an entry from the raffle (its lots no longer count) or takes that back. For an account without an entry it
// records the objection (no automatic entry is created) or takes it back; answers whether such an objection is recorded.
export async function setRaffleExcluded(db: RpcClient, tenantId: string, customerId: string, excluded: boolean) {
  const data = await call(db, 'set_raffle_excluded_v1', { p_tenant_id: tenantId, p_customer_id: customerId, p_excluded: excluded, p_source: 'admin_ui' });
  return data?.objected === true;
}
// The Köfte im Brot products: each one in a paid online order (also chosen inside a menu) is one extra lot. No menus.
export async function setLotProducts(db: RpcClient, tenantId: string, productIds: string[]) {
  return toProducts((await call(db, 'set_raffle_lot_products_v1', { p_tenant_id: tenantId, p_product_ids: productIds, p_source: 'admin_ui' }))?.lotProducts);
}
export async function setStampProducts(db: RpcClient, tenantId: string, productIds: string[]) {
  return toProducts((await call(db, 'set_student_stamp_products_v1', { p_tenant_id: tenantId, p_product_ids: productIds, p_source: 'admin_ui' }))?.stampProducts);
}

// The form's own check before anything is sent: null when fine.
export function onsiteProblem(guardianName: string, consentedOn: string, today: string): string | null {
  if (!guardianName.trim()) return 'Bitte den Namen des Elternteils eintragen (wie auf der Einverständniserklärung).';
  if (guardianName.trim().length > 120) return 'Der Name ist zu lang.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(consentedOn) || consentedOn > today) return 'Bitte das Datum der Unterschrift angeben (nicht in der Zukunft).';
  return null;
}

// The file for the draw: only the counting entries, one row per participant with the number of lots, nothing else
// (no name, no e-mail, no age), also after the deadline: it is downloaded once every order placed before 17:00 is
// completed (picked up and paid) or cancelled, in practice after closing time 20:00 on 05.12.2026, and the draw on
// 05.12.2026 after that uses it with an external random draw service. The winner is looked up by number in the admin afterwards.
export function raffleCsv(overview: RaffleOverview): string {
  const rows = overview.entries.filter(e => e.counts).map(e => `${e.participantNumber};${e.lots}`);
  return ['Teilnehmernummer;Lose', ...rows].join('\r\n') + '\r\n';
}

// The "Lostopf-Liste" for random.org's List Randomizer (owner, 25.11.2026): the same counting entries, one line per lot,
// each line only the participant number (a participant with 3 lots stands there 3 times), no header, nothing else.
// Plain text to paste in; the first line of the randomised list is the winner.
export function raffleLotList(overview: RaffleOverview): string {
  const lines = overview.entries.filter(e => e.counts).flatMap(e => Array.from({ length: e.lots }, () => String(e.participantNumber)));
  return lines.length ? lines.join('\n') + '\n' : '';
}

// "16.11.2026" from "2026-11-16".
export const day = (iso: string | null) => iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '—';
// "Eltern-Zustimmung vor Ort am 16.11.2026 (Eva Muster), eingetragen von …".
export function onsiteMeta(onsite: GuardianOnsite) {
  return `Erteilt am ${day(onsite.consentedOn)} (${onsite.guardianName})${onsite.recordedBy ? `, eingetragen von ${onsite.recordedBy}` : ''}`;
}
// Today in the restaurant's time zone (Europe/Berlin), as the date input wants it.
export function berlinToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
