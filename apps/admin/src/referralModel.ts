// Client for the tenant-scoped, audited referral RPCs (migrations 202610241401 and 202610241901, docs/EMPFEHLUNGEN.md).
// The admin page Marketing -> Empfehlungen uses exactly these calls, so an API or AI client with a member's JWT has the
// same capabilities. Pure functions besides the calls, so the form rules and texts are unit-testable without a browser.
import { euro, parseEuro } from './optionGroupModel';

export type ReferralStatus = 'pending' | 'held' | 'rewarded' | 'limit_reached' | 'rejected';
export type ReferralFilter = ReferralStatus | 'review';
export type ReferralDecision = 'cancelled' | 'fraud';
export type RewardStatus = 'held' | 'active' | 'revoked' | 'rejected';
export type ReferralSettings = {
  isEnabled: boolean; minOrderCents: number; referrerPromotionId: string | null; inviteePromotionId: string | null;
  maxRewardsPerPeriod: number | null; rewardPeriodDays: number; requiresApproval: boolean;
  // Optional offer for every customer account, once (202611181401): a coupon promotion or null.
  memberPromotionId: string | null;
};
export type ReferralStats = {
  codes: number; referrals: number; pending: number; held: number; rewarded: number; limitReached: number; rejected: number; qualified: number;
  cancelled: number; fraud: number; rewardsActive: number; rewardsRedeemed: number; rewardsHeld: number; rewardsRevoked: number;
  memberOffers: number; memberOffersRedeemed: number;
};
export type ReferralProgram = { canEdit: boolean; settings: ReferralSettings; stats: ReferralStats };
export type ReferralReward = {
  id: string; recipient: 'referrer' | 'invitee'; status: RewardStatus; holdReasons: string[]; code: string | null; label: string; redeemed: boolean;
  createdAt: string; decidedAt: string | null; revokedAt: string | null;
};
export type Referral = {
  id: string; claimedAt: string; status: ReferralStatus; holdReasons: string[]; qualifiedAt: string | null; decision: ReferralDecision | null; decidedAt: string | null;
  referrer: { customerId: string; name: string; code: string }; invitee: { customerId: string; name: string };
  qualifyingOrder: { id: string; orderNumber: string | null; status: string; paymentStatus: string; subtotalCents: number } | null; rewards: ReferralReward[];
};
export type ClaimRefusal = { id: string; createdAt: string; reason: string; referrer: { name: string; code: string }; invitee: { name: string } };
// A coupon promotion that can be a reward (get_promotions_v1, trigger coupon).
export type RewardOption = { id: string; name: string; publicLabel: string; isActive: boolean };

// What the settings form edits: numbers as the text of their inputs.
export type SettingsForm = {
  isEnabled: boolean; minOrder: string; referrerPromotionId: string; inviteePromotionId: string; brake: boolean; maxRewards: string; periodDays: string;
  requiresApproval: boolean; memberPromotionId: string;
};

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };
const text = (v: unknown) => (typeof v === 'string' ? v : '');
const idOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const intOrNull = (v: unknown) => (Number.isInteger(v) ? (v as number) : null);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const STATUSES: ReferralStatus[] = ['pending', 'held', 'rewarded', 'limit_reached', 'rejected'];
const REWARD_STATUSES: RewardStatus[] = ['held', 'active', 'revoked', 'rejected'];
const STAT_KEYS: (keyof ReferralStats)[] = ['codes', 'referrals', 'pending', 'held', 'rewarded', 'limitReached', 'rejected', 'qualified', 'cancelled', 'fraud',
  'rewardsActive', 'rewardsRedeemed', 'rewardsHeld', 'rewardsRevoked', 'memberOffers', 'memberOffersRedeemed'];

export function toProgram(raw: any): ReferralProgram {
  const s = raw?.settings ?? {};
  return {
    canEdit: raw?.canEdit === true,
    settings: { isEnabled: s.isEnabled === true, minOrderCents: count(s.minOrderCents), referrerPromotionId: idOrNull(s.referrerPromotionId),
      inviteePromotionId: idOrNull(s.inviteePromotionId), maxRewardsPerPeriod: intOrNull(s.maxRewardsPerPeriod),
      rewardPeriodDays: count(s.rewardPeriodDays) || 30, requiresApproval: s.requiresApproval === true, memberPromotionId: idOrNull(s.memberPromotionId) },
    stats: Object.fromEntries(STAT_KEYS.map(k => [k, count(raw?.stats?.[k])])) as ReferralStats,
  };
}
function reward(raw: any): ReferralReward | null {
  if (!raw || typeof raw.id !== 'string' || !REWARD_STATUSES.includes(raw.status)) return null;
  return { id: raw.id, recipient: raw.recipient === 'invitee' ? 'invitee' : 'referrer', status: raw.status, holdReasons: strings(raw.holdReasons), code: idOrNull(raw.code),
    label: text(raw.label), redeemed: raw.redeemed === true, createdAt: text(raw.createdAt), decidedAt: idOrNull(raw.decidedAt), revokedAt: idOrNull(raw.revokedAt) };
}
export function toReferral(raw: any): Referral | null {
  if (!raw || typeof raw.id !== 'string' || !STATUSES.includes(raw.status) || typeof raw.referrer?.code !== 'string') return null;
  const o = raw.qualifyingOrder;
  return {
    id: raw.id, claimedAt: text(raw.claimedAt), status: raw.status, holdReasons: strings(raw.holdReasons), qualifiedAt: idOrNull(raw.qualifiedAt),
    decision: raw.decision === 'cancelled' || raw.decision === 'fraud' ? raw.decision : null, decidedAt: idOrNull(raw.decidedAt),
    referrer: { customerId: text(raw.referrer.customerId), name: text(raw.referrer.name), code: text(raw.referrer.code) },
    invitee: { customerId: text(raw.invitee?.customerId), name: text(raw.invitee?.name) },
    qualifyingOrder: o && typeof o.id === 'string' ? { id: o.id, orderNumber: idOrNull(o.orderNumber), status: text(o.status), paymentStatus: text(o.paymentStatus),
      subtotalCents: count(o.subtotalCents) } : null,
    rewards: Array.isArray(raw.rewards) ? raw.rewards.map(reward).filter((r: ReferralReward | null): r is ReferralReward => r !== null) : [],
  };
}
function refusal(raw: any): ClaimRefusal | null {
  if (!raw || typeof raw.id !== 'string') return null;
  return { id: raw.id, createdAt: text(raw.createdAt), reason: text(raw.reason), referrer: { name: text(raw.referrer?.name), code: text(raw.referrer?.code) },
    invitee: { name: text(raw.invitee?.name) } };
}
export function rewardOptions(promotionsState: any): RewardOption[] {
  return (Array.isArray(promotionsState?.promotions) ? promotionsState.promotions : [])
    .filter((p: any) => p && typeof p.id === 'string' && p.trigger === 'coupon')
    .map((p: any) => ({ id: p.id, name: text(p.name), publicLabel: text(p.publicLabel), isActive: p.isActive === true }));
}

export function settingsForm(s: ReferralSettings): SettingsForm {
  return { isEnabled: s.isEnabled, minOrder: s.minOrderCents ? euro(s.minOrderCents).replace(' €', '') : '', referrerPromotionId: s.referrerPromotionId ?? '',
    inviteePromotionId: s.inviteePromotionId ?? '', brake: s.maxRewardsPerPeriod !== null, maxRewards: String(s.maxRewardsPerPeriod ?? 5),
    periodDays: String(s.rewardPeriodDays), requiresApproval: s.requiresApproval, memberPromotionId: s.memberPromotionId ?? '' };
}
const wholeNumber = (value: string) => (/^\d{1,7}$/.test(value.trim()) ? Number(value.trim()) : NaN);
export function settingsProblem(form: SettingsForm, rewards: RewardOption[]): string | null {
  const min = parseEuro(form.minOrder);
  if (Number.isNaN(min) || (min ?? 0) > 10000000) return 'Bitte einen gültigen Mindestbestellwert in € eingeben, z. B. 15,00.';
  if (form.isEnabled && !form.referrerPromotionId) return 'Zum Einschalten bitte die Belohnung für den Werbenden wählen.';
  for (const id of [form.referrerPromotionId, form.inviteePromotionId, form.memberPromotionId]) if (id && !rewards.some(r => r.id === id)) return 'Ein gewählter Coupon existiert nicht mehr. Bitte neu laden.';
  if (form.brake) {
    const max = wholeNumber(form.maxRewards);
    if (!(max >= 1 && max <= 1000)) return 'Höchstens … Belohnungen: eine ganze Zahl von 1 bis 1000.';
  }
  const days = wholeNumber(form.periodDays);
  if (!(days >= 1 && days <= 365)) return 'Zeitraum: eine ganze Zahl von 1 bis 365 Tagen.';
  return null;
}
// The payload of save_referral_settings_v1: every key, as the RPC requires.
export function settingsPayload(form: SettingsForm) {
  return { isEnabled: form.isEnabled, minOrderCents: parseEuro(form.minOrder) ?? 0, referrerPromotionId: form.referrerPromotionId || null,
    inviteePromotionId: form.inviteePromotionId || null, maxRewardsPerPeriod: form.brake ? wholeNumber(form.maxRewards) : null,
    rewardPeriodDays: wholeNumber(form.periodDays), requiresApproval: form.requiresApproval, memberPromotionId: form.memberPromotionId || null };
}

// The key figures: invited, qualified (first order completed), rewarded, "zur Prüfung" (rewards waiting) and revoked.
export function tiles(stats: ReferralStats) {
  return [
    { label: 'Eingeladen', value: stats.referrals, hint: `${stats.pending} warten auf die erste Bestellung` },
    { label: 'Qualifiziert', value: stats.qualified, hint: 'erste Bestellung ab Mindestwert abgeschlossen' },
    { label: 'Belohnt', value: stats.rewarded, hint: `${stats.rewardsRedeemed} Belohnungen eingelöst` },
    { label: 'Zur Prüfung', value: stats.rewardsHeld, hint: 'Belohnungen warten auf Freigabe', tone: stats.rewardsHeld ? 'danger' as const : 'neutral' as const },
    { label: 'Widerrufen', value: stats.rewardsRevoked, hint: `${stats.fraud} als Betrug, ${stats.cancelled} storniert` },
    // The offer for every customer account, once it has been taken.
    ...(stats.memberOffers ? [{ label: 'Konto-Angebot', value: stats.memberOffers, hint: `${stats.memberOffersRedeemed} eingelöst` }] : []),
  ];
}

export const FILTERS: { value: ReferralFilter | ''; label: string }[] = [
  { value: '', label: 'Alle' }, { value: 'review', label: 'Zur Prüfung' }, { value: 'pending', label: 'Warten' }, { value: 'rewarded', label: 'Belohnt' },
  { value: 'limit_reached', label: 'Bremse' }, { value: 'rejected', label: 'Abgelehnt' },
];
export type Tone = 'ok' | 'warn' | 'danger' | 'neutral';
export function referralStatus(r: Pick<Referral, 'status' | 'decision'>): { label: string; tone: Tone } {
  if (r.decision === 'fraud') return { label: 'Betrug', tone: 'danger' };
  if (r.decision === 'cancelled') return { label: 'Storniert', tone: 'neutral' };
  switch (r.status) {
    case 'pending': return { label: 'Wartet auf Bestellung', tone: 'neutral' };
    case 'held': return { label: 'Zur Prüfung', tone: 'warn' };
    case 'rewarded': return { label: 'Belohnt', tone: 'ok' };
    case 'limit_reached': return { label: 'Bremse: keine Belohnung', tone: 'neutral' };
    default: return { label: 'Abgelehnt', tone: 'danger' };
  }
}
export const HOLD_REASONS: Record<string, string> = {
  same_connection: 'gleiche Internetverbindung wie der Werbende', device_seen: 'Gerät schon von einem anderen Konto benutzt',
  same_address: 'Lieferadresse des Werbenden', address_seen: 'Lieferadresse hatte schon Bestellungen eines anderen Kunden',
  same_contact: 'E-Mail oder Telefon des Werbenden', contact_seen: 'E-Mail oder Telefon hatte schon Bestellungen eines anderen Kunden',
  invitee_phone_unverified: 'geworbenes Konto hat keine bestätigte Handynummer', referrer_phone_unverified: 'Werbender hat keine bestätigte Handynummer',
  manual_review: 'jede Belohnung wird geprüft (Einstellung)',
};
export const holdText = (reasons: string[]) => reasons.map(r => HOLD_REASONS[r] ?? r).join(' · ');
export const REFUSAL_REASONS: Record<string, string> = {
  self_referral: 'Selbstempfehlung (gleiches Konto, E-Mail, Telefon oder Gerät wie der Werbende)',
  already_referred: 'schon geworben (Konto, E-Mail, Telefon oder Gerät)', not_new_customer: 'kein Neukunde (hat schon bestellt)',
};
export function rewardText(g: ReferralReward) {
  const who = g.recipient === 'referrer' ? 'Werbender' : 'Freund';
  const state = g.status === 'held' ? 'zur Prüfung' : g.status === 'revoked' ? 'widerrufen' : g.status === 'rejected' ? 'abgelehnt'
    : g.redeemed ? `eingelöst${g.code ? ` (${g.code})` : ''}` : `Code ${g.code ?? '—'}`;
  return `${who}: ${g.label || 'Belohnung'} – ${state}`;
}
export function orderText(o: NonNullable<Referral['qualifyingOrder']>) {
  return `Bestellung ${o.orderNumber ? `Nr. ${o.orderNumber}` : 'ohne Nummer'} · ${euro(o.subtotalCents)} Warenwert`;
}
export const heldRewards = (r: Referral) => r.rewards.filter(g => g.status === 'held');
// Storno and Betrug: a referral marked as fraud is final; a rejected one can still be marked as fraud.
export const canCancel = (r: Pick<Referral, 'status' | 'decision'>) => r.status !== 'rejected' && r.decision === null;
export const canMarkFraud = (r: Pick<Referral, 'decision'>) => r.decision !== 'fraud';
export function cancelQuestion(r: Referral, fraud: boolean) {
  const open = r.rewards.filter(g => g.status === 'held' || (g.status === 'active' && !g.redeemed)).length;
  const used = r.rewards.some(g => g.status === 'active' && g.redeemed);
  return `${fraud ? 'Als Betrug markieren' : 'Empfehlung stornieren'}: ${r.referrer.name || 'Werbender'} → ${r.invitee.name || 'Freund'}? `
    + (open ? 'Offene Belohnungen werden abgelehnt bzw. widerrufen, ihre Codes ausgeschaltet. ' : '')
    + (used ? 'Eine schon eingelöste Belohnung bleibt, ihr Code wird ausgeschaltet. ' : '')
    + 'Die Empfehlung bekommt danach keine Belohnung mehr.' + (fraud ? ' Betrug lässt sich nicht zurücknehmen.' : '');
}

export function referralError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return 'Nur Inhaber und Admins eines aktiven Betriebs dürfen das ändern.';
  if (error.code === 'P0002') return 'Diese Empfehlung, Belohnung oder diesen Code gibt es nicht mehr. Bitte neu laden.';
  if (error.code === '22023') {
    if (error.message === 'reward not held') return 'Diese Belohnung wurde schon entschieden. Bitte neu laden.';
    if (error.message === 'referral closed') return 'Diese Empfehlung ist schon abgeschlossen. Bitte neu laden.';
    if (error.message === 'unknown promotion') return 'Ein gewählter Coupon existiert nicht mehr. Bitte neu laden.';
    if (error.message === 'not a coupon promotion') return 'Als Belohnung gehen nur Coupons (Marketing → Aktionen & Coupons).';
    return 'Die Einstellungen sind ungültig. Bitte Werte prüfen.';
  }
  return error.message ?? 'Speichern fehlgeschlagen. Bitte erneut versuchen.';
}

async function call(db: RpcClient, name: string, args: Record<string, unknown>): Promise<any> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(referralError(error));
  return data;
}
export async function loadProgram(db: RpcClient, tenantId: string): Promise<ReferralProgram | null> {
  const { data, error } = await db.rpc('get_referral_program_v1', { p_tenant_id: tenantId });
  return error ? null : toProgram(data);
}
export async function loadRewardOptions(db: RpcClient, tenantId: string): Promise<RewardOption[]> {
  const { data, error } = await db.rpc('get_promotions_v1', { p_tenant_id: tenantId });
  if (error) throw new Error(referralError(error));
  return rewardOptions(data);
}
export async function saveSettings(db: RpcClient, tenantId: string, form: SettingsForm) {
  return toProgram(await call(db, 'save_referral_settings_v1', { p_tenant_id: tenantId, p_settings: settingsPayload(form), p_source: 'admin_ui' }));
}
export const PAGE_SIZE = 50;
export async function loadReferrals(db: RpcClient, tenantId: string, filter: ReferralFilter | null, offset: number) {
  const data = await call(db, 'list_referrals_v1', { p_tenant_id: tenantId, p_status: filter, p_limit: PAGE_SIZE, p_offset: offset });
  return { referrals: (Array.isArray(data?.referrals) ? data.referrals : []).map(toReferral).filter((r: Referral | null): r is Referral => r !== null) as Referral[],
    hasMore: data?.hasMore === true };
}
export async function loadRefusals(db: RpcClient, tenantId: string, offset: number) {
  const data = await call(db, 'list_referral_refusals_v1', { p_tenant_id: tenantId, p_limit: PAGE_SIZE, p_offset: offset });
  return { refusals: (Array.isArray(data?.refusals) ? data.refusals : []).map(refusal).filter((r: ClaimRefusal | null): r is ClaimRefusal => r !== null) as ClaimRefusal[],
    hasMore: data?.hasMore === true };
}
export async function reviewReward(db: RpcClient, tenantId: string, rewardId: string, approve: boolean) {
  return call(db, 'review_referral_reward_v1', { p_tenant_id: tenantId, p_grant_id: rewardId, p_approve: approve, p_source: 'admin_ui' });
}
export async function cancelReferral(db: RpcClient, tenantId: string, referralId: string, fraud: boolean) {
  return call(db, 'cancel_referral_v1', { p_tenant_id: tenantId, p_referral_id: referralId, p_fraud: fraud, p_source: 'admin_ui' });
}
