// Client for the read-only marketing statistics RPC (migrations 202610241601 / 202610251001, docs/MARKETING_STATISTIKEN.md).
// The admin page Marketing -> Statistiken uses exactly this call, so an API or AI client with a member's JWT gets the same numbers.
import { formatEuro } from '@koefteman/database/product-labels';
import { TYPE_LABELS } from './promotionModel';
import { STEP_LABELS, UPSELL_STEPS, type UpsellStep } from './upsellModel';

// Whole calendar days, YYYY-MM-DD, both included; the server reads them in the restaurant's time zone.
export type StatsRange = { from: string; to: string };
export type RangePreset = 'today' | '7d' | '30d' | 'month' | 'lastMonth' | 'custom';
export const RANGE_PRESETS: readonly { value: RangePreset; label: string }[] = [
  { value: 'today', label: 'Heute' }, { value: '7d', label: '7 Tage' }, { value: '30d', label: '30 Tage' },
  { value: 'month', label: 'Dieser Monat' }, { value: 'lastMonth', label: 'Letzter Monat' }, { value: 'custom', label: 'Zeitraum' },
];
export const MAX_RANGE_DAYS = 366;

// trigger: automatic/coupon as in promotions; "referral" is reported by the RPC for uses of personal referral reward codes
// (coupon_codes.is_referral_reward), not a promotions.trigger value. A type this page has no label for is shown as is.
export type PromotionTrigger = 'automatic' | 'coupon' | 'referral';
export type PromotionStats = {
  promotionId: string; name: string; publicLabel: string; trigger: PromotionTrigger; type: string; isActive: boolean;
  uses: number; revenueCents: number; discountCents: number; deliveryDiscountCents: number;
};
export type CouponStats = { codeId: string; code: string; promotionId: string; promotionName: string; uses: number; revenueCents: number; discountCents: number };
export type UpsellRuleStats = { ruleId: string; name: string; step: UpsellStep; isActive: boolean; shown: number; accepted: number; extraCents: number };
export type StatsTotals = {
  orders: number; revenueCents: number; discountedOrders: number; discountedRevenueCents: number; uses: number; couponUses: number;
  discountCents: number; deliveryDiscountCents: number;
};
// Referral funnel of the range (docs/EMPFEHLUNGEN.md): claimed → qualified → rewarded; held/refused/revoked as side counts.
export type ReferralFunnelStats = {
  claimed: number; pending: number; qualified: number; rewarded: number; held: number; rewardsRedeemed: number;
  refused: number; revoked: number; cancelled: number; fraud: number;
};
export type MarketingStats = {
  range: StatsRange & { timeZone: string }; totals: StatsTotals; promotions: PromotionStats[]; coupons: CouponStats[];
  upselling: { shown: number; accepted: number; extraCents: number; rules: UpsellRuleStats[] };
  referrals: ReferralFunnelStats;
};
type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };

const pad = (n: number) => String(n).padStart(2, '0');
// The device's calendar day of a date, YYYY-MM-DD.
export const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dayNumber = (day: string) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) / 86400000;
const validDay = (day: string) => DAY.test(day) && isoDay(new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)))) === day;

// The range of a preset on the device's calendar: today, the last 7 or 30 days with today, this month so far, last month.
// custom keeps the given range.
export function presetRange(preset: RangePreset, now: Date, custom?: StatsRange): StatsRange {
  const today = isoDay(now);
  const back = (days: number) => isoDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days));
  switch (preset) {
    case 'today': return { from: today, to: today };
    case '7d': return { from: back(6), to: today };
    case '30d': return { from: back(29), to: today };
    case 'month': return { from: isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), to: today };
    case 'lastMonth': return { from: isoDay(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: isoDay(new Date(now.getFullYear(), now.getMonth(), 0)) };
    case 'custom': return custom ?? { from: today, to: today };
  }
}

// The first problem of a range in German, or null. Same rules as get_marketing_stats_v1.
export function rangeProblem(range: StatsRange): string | null {
  if (!validDay(range.from) || !validDay(range.to)) return 'Bitte Anfang und Ende des Zeitraums wählen.';
  if (range.from > range.to) return 'Der Anfang liegt nach dem Ende.';
  if (dayNumber(range.to) - dayNumber(range.from) + 1 > MAX_RANGE_DAYS) return `Höchstens ${MAX_RANGE_DAYS} Tage auf einmal.`;
  return null;
}

// "24.10.2026" or "01.10. – 24.10.2026".
export function rangeText(range: StatsRange) {
  const de = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}.`;
  if (range.from === range.to) return `${de(range.from)}${range.from.slice(0, 4)}`;
  return range.from.slice(0, 4) === range.to.slice(0, 4) ? `${de(range.from)} – ${de(range.to)}${range.to.slice(0, 4)}`
    : `${de(range.from)}${range.from.slice(0, 4)} – ${de(range.to)}${range.to.slice(0, 4)}`;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const list = <T,>(v: unknown, row: (raw: any) => T | null) => (Array.isArray(v) ? v.map(row).filter((r): r is T => r !== null) : []);
const TRIGGERS: readonly PromotionTrigger[] = ['automatic', 'coupon', 'referral'];
const REFERRAL_KEYS: (keyof ReferralFunnelStats)[] = [
  'claimed', 'pending', 'qualified', 'rewarded', 'held', 'rewardsRedeemed', 'refused', 'revoked', 'cancelled', 'fraud',
];
export const emptyReferralFunnel = (): ReferralFunnelStats => Object.fromEntries(REFERRAL_KEYS.map(k => [k, 0])) as ReferralFunnelStats;

function promotion(raw: any): PromotionStats | null {
  if (!raw || typeof raw.promotionId !== 'string' || !TRIGGERS.includes(raw.trigger)) return null;
  return { promotionId: raw.promotionId, name: text(raw.name), publicLabel: text(raw.publicLabel), trigger: raw.trigger, type: text(raw.type),
    isActive: raw.isActive === true, uses: count(raw.uses), revenueCents: count(raw.revenueCents), discountCents: count(raw.discountCents),
    deliveryDiscountCents: count(raw.deliveryDiscountCents) };
}
function coupon(raw: any): CouponStats | null {
  if (!raw || typeof raw.codeId !== 'string') return null;
  return { codeId: raw.codeId, code: text(raw.code), promotionId: text(raw.promotionId), promotionName: text(raw.promotionName), uses: count(raw.uses),
    revenueCents: count(raw.revenueCents), discountCents: count(raw.discountCents) };
}
function upsellRule(raw: any): UpsellRuleStats | null {
  if (!raw || typeof raw.ruleId !== 'string' || !UPSELL_STEPS.includes(raw.step)) return null;
  return { ruleId: raw.ruleId, name: text(raw.name), step: raw.step, isActive: raw.isActive === true, shown: count(raw.shown), accepted: count(raw.accepted),
    extraCents: count(raw.extraCents) };
}

export function toMarketingStats(raw: any, asked: StatsRange): MarketingStats {
  const t = raw?.totals ?? {};
  const u = raw?.upselling ?? {};
  const r = raw?.referrals ?? {};
  return {
    range: { from: DAY.test(raw?.range?.from) ? raw.range.from : asked.from, to: DAY.test(raw?.range?.to) ? raw.range.to : asked.to, timeZone: text(raw?.range?.timeZone) },
    totals: { orders: count(t.orders), revenueCents: count(t.revenueCents), discountedOrders: count(t.discountedOrders), discountedRevenueCents: count(t.discountedRevenueCents),
      uses: count(t.uses), couponUses: count(t.couponUses), discountCents: count(t.discountCents), deliveryDiscountCents: count(t.deliveryDiscountCents) },
    promotions: list(raw?.promotions, promotion),
    coupons: list(raw?.coupons, coupon),
    upselling: { shown: count(u.shown), accepted: count(u.accepted), extraCents: count(u.extraCents), rules: list(u.rules, upsellRule) },
    referrals: Object.fromEntries(REFERRAL_KEYS.map(k => [k, count(r[k])])) as ReferralFunnelStats,
  };
}

// "25 %" of part in whole, or null without a whole.
export const percentText = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)} %` : null);

// Buy X get Y and free product of choice (migration 202610241301): their uses are redemptions like any other promotion's,
// so their numbers are the promotion rows of these types; the discount is the value of the reward pieces given.
export const REWARD_TYPES: readonly string[] = ['buy_x_get_y', 'free_product'];
export const rewardPromotions = (s: Pick<MarketingStats, 'promotions'>) => s.promotions.filter(p => REWARD_TYPES.includes(p.type));

// "Aktion · Prozent-Rabatt" / "Coupon · …" / "Empfehlung · …" (", ausgeschaltet" when switched off now).
export function promotionKind(p: Pick<PromotionStats, 'trigger' | 'type' | 'isActive'>) {
  const type = (TYPE_LABELS as Record<string, string>)[p.type] ?? p.type;
  const kind = p.trigger === 'coupon' ? 'Coupon' : p.trigger === 'referral' ? 'Empfehlung' : 'Aktion';
  return `${kind} · ${type}${p.isActive ? '' : ' · ausgeschaltet'}`;
}
// Whether the range has any referral-funnel activity (for the empty state next to orders and upselling).
export const referralFunnelActive = (r: ReferralFunnelStats) => REFERRAL_KEYS.some(k => r[k] > 0);
// "3× eingelöst · 45,00 € Umsatz · Ø 15,00 €".
export function usesStatsText(s: Pick<PromotionStats, 'uses' | 'revenueCents'>) {
  return `${s.uses}× eingelöst · ${formatEuro(s.revenueCents)} Umsatz${s.uses ? ` · Ø ${formatEuro(Math.round(s.revenueCents / s.uses))}` : ''}`;
}
// "−4,50 € Rabatt" (", davon 2,50 € Lieferung").
export function discountText(s: Pick<PromotionStats, 'discountCents'> & Partial<Pick<PromotionStats, 'deliveryDiscountCents'>>) {
  return `−${formatEuro(s.discountCents)}${s.deliveryDiscountCents ? ` (davon ${formatEuro(s.deliveryDiscountCents)} Lieferung)` : ''}`;
}
// "Beim Hinzufügen · 12× angezeigt · 3× angenommen (25 %) · 7,50 € Mehrumsatz".
export function upsellStatsText(r: Pick<UpsellRuleStats, 'step' | 'shown' | 'accepted' | 'extraCents'>) {
  const rate = percentText(r.accepted, r.shown);
  return `${STEP_LABELS[r.step]} · ${r.shown}× angezeigt · ${r.accepted}× angenommen${rate ? ` (${rate})` : ''} · ${formatEuro(r.extraCents)} Mehrumsatz`;
}

export function statsError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return 'Nur Inhaber und Admins sehen die Marketing-Statistiken.';
  if (error.code === '22023') return `Der Zeitraum ist ungültig (höchstens ${MAX_RANGE_DAYS} Tage, Anfang vor Ende).`;
  return 'Die Statistiken konnten nicht geladen werden. Bitte erneut versuchen.';
}

export async function loadMarketingStats(db: RpcClient, tenantId: string, range: StatsRange): Promise<MarketingStats> {
  const { data, error } = await db.rpc('get_marketing_stats_v1', { p_tenant_id: tenantId, p_from: range.from, p_to: range.to });
  if (error) throw new Error(statsError(error));
  return toMarketingStats(data, range);
}

// Werbe-Tracking (migration 202610291301, docs/WERBE_TRACKING.md): banner decisions and server purchase events of the
// range, aggregates only (get_tracking_consent_stats_v1, the same call for API and AI clients). Google Ads (migration
// 202610292141) counts among the vendors allowed; it has no server purchase events.
export type AdStatsProvider = 'meta' | 'tiktok';
export type AdPurchaseStats = { provider: AdStatsProvider; sent: number; test: number; waiting: number; skipped: number; failed: number };
export type AdTrackingStats = {
  active: boolean; decisions: { grant: number; deny: number; change: number; withdraw: number }; visitors: number;
  allowed: { any: number; meta: number; tiktok: number; google_ads: number; google_analytics: number }; purchases: AdPurchaseStats[];
};
export const AD_PROVIDER_LABELS: Record<AdStatsProvider, string> = { meta: 'Meta (Facebook/Instagram)', tiktok: 'TikTok' };

function adPurchase(raw: any): AdPurchaseStats | null {
  if (!raw || !(raw.provider in AD_PROVIDER_LABELS)) return null;
  return { provider: raw.provider, sent: count(raw.sent), test: count(raw.test), waiting: count(raw.waiting), skipped: count(raw.skipped), failed: count(raw.failed) };
}
export function toAdTrackingStats(raw: any): AdTrackingStats {
  const d = raw?.decisions ?? {}, a = raw?.allowed ?? {};
  return {
    active: raw?.active === true,
    decisions: { grant: count(d.grant), deny: count(d.deny), change: count(d.change), withdraw: count(d.withdraw) },
    visitors: count(raw?.visitors),
    allowed: { any: count(a.any), meta: count(a.meta), tiktok: count(a.tiktok), google_ads: count(a.google_ads), google_analytics: count(a.google_analytics) },
    purchases: list(raw?.purchases, adPurchase),
  };
}
// The block shows while a channel is on or the range has numbers (a channel switched off later keeps its history).
export const adTrackingVisible = (s: AdTrackingStats) => s.active || s.visitors > 0 || s.purchases.length > 0;
// "12 gesendet · 2 Test · 1 wartet · 3 nicht gesendet · 1 abgelehnt" (zero parts left out).
export function adPurchaseText(p: AdPurchaseStats) {
  const parts = [`${p.sent} gesendet`];
  if (p.test) parts.push(`${p.test} Test`);
  if (p.waiting) parts.push(`${p.waiting} ${p.waiting === 1 ? 'wartet' : 'warten'}`);
  if (p.skipped) parts.push(`${p.skipped} nicht gesendet`);
  if (p.failed) parts.push(`${p.failed} abgelehnt`);
  return parts.join(' · ');
}

export async function loadAdTrackingStats(db: RpcClient, tenantId: string, range: StatsRange): Promise<AdTrackingStats> {
  const { data, error } = await db.rpc('get_tracking_consent_stats_v1', { p_tenant_id: tenantId, p_from: range.from, p_to: range.to, p_source: 'admin_ui' });
  if (error) throw new Error(statsError(error));
  return toAdTrackingStats(data);
}

// Treueprogramm (migration 202610300701, docs/TREUEPROGRAMM.md "Treuekosten"): the monthly actual-vs-plan check of the
// stamp cards, aggregates only (get_loyalty_cost_stats_v1, the same call for API and AI clients). Rewards redeemed in the
// range at their cost snapshot, open claims now, the redemption rate of the last 12 months and the loyalty revenue
// (pieces sold x today's loyalty share) against the cost with a traffic light.
export type CoverageLight = 'green' | 'yellow' | 'red' | 'none';
export type LoyaltyCostStats = {
  active: boolean; redeemed: number; costCents: number; withoutCost: number;
  cards: { cardId: string; name: string; isActive: boolean; redeemed: number; costCents: number }[];
  plannedCostCents: number; plannedRedemptionRate: number | null;
  openClaims: { rewards: number; fractions: number; costCents: number; withoutCost: number };
  redemptionRate: { redeemed: number; open: number; rate: number | null };
  loyaltyRevenueCents: number; coverage: { ratio: number | null; light: CoverageLight };
};
const amount = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const maybe = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const LIGHTS: readonly CoverageLight[] = ['green', 'yellow', 'red', 'none'];
export function toLoyaltyCostStats(raw: any): LoyaltyCostStats {
  const o = raw?.openClaims ?? {}, r = raw?.redemptionRate ?? {}, c = raw?.coverage ?? {};
  return {
    active: raw?.active === true, redeemed: count(raw?.redeemed), costCents: amount(raw?.costCents), withoutCost: count(raw?.withoutCost),
    cards: list(raw?.cards, x => (typeof x?.cardId !== 'string' ? null
      : { cardId: x.cardId, name: text(x.name), isActive: x.isActive === true, redeemed: count(x.redeemed), costCents: amount(x.costCents) })),
    plannedCostCents: amount(raw?.plannedCostCents), plannedRedemptionRate: maybe(raw?.plannedRedemptionRate),
    openClaims: { rewards: count(o.rewards), fractions: amount(o.fractions), costCents: amount(o.costCents), withoutCost: amount(o.withoutCost) },
    redemptionRate: { redeemed: count(r.redeemed), open: amount(r.open), rate: maybe(r.rate) },
    loyaltyRevenueCents: amount(raw?.loyaltyRevenueCents),
    coverage: { ratio: maybe(c.ratio), light: LIGHTS.includes(c.light) ? c.light : 'none' },
  };
}
// The block shows while the tenant has a stamp card (a card switched off keeps its history) or rewards in the range.
export const loyaltyStatsVisible = (s: LoyaltyCostStats) => s.active || s.redeemed > 0;
const rateText = (q: number) => q.toFixed(2).replace('.', ',');
export const COVERAGE_LABELS: Record<CoverageLight, string> = { green: 'Gedeckt', yellow: 'Knapp', red: 'Nicht gedeckt', none: 'Keine Kosten' };
// The coverage in a sentence with the hint what to do: green fine, yellow / red adjust prices or thresholds.
export function coverageText(s: LoyaltyCostStats) {
  const share = s.coverage.ratio == null ? '' : ` (${Math.round(s.coverage.ratio * 100)} % der Treuekosten)`;
  switch (s.coverage.light) {
    case 'none': return 'Im Zeitraum wurde keine Prämie mit Kosten eingelöst.';
    case 'green': return `Der Treueanteil in den Preisen deckt die Prämien${share}.`;
    case 'yellow': return `Knapp gedeckt${share}: Preise prüfen (Sortiment → Kalkulation, Preisvorschlag) oder Schwellen erhöhen.`;
    case 'red': return `Nicht gedeckt${share}: Preise anpassen (Sortiment → Kalkulation, Preisvorschlag) oder Schwellen erhöhen bzw. günstigere Prämien wählen.`;
  }
}
// "q = 0,62 in 12 Monaten (Plan 0,80)"; without rewards "noch keine".
export function redemptionRateText(s: LoyaltyCostStats) {
  const plan = s.plannedRedemptionRate == null ? '' : ` (Plan ${rateText(s.plannedRedemptionRate)})`;
  return s.redemptionRate.rate == null ? `noch keine Prämie${plan}` : `q = ${rateText(s.redemptionRate.rate)} in 12 Monaten${plan}`;
}
export async function loadLoyaltyCostStats(db: RpcClient, tenantId: string, range: StatsRange): Promise<LoyaltyCostStats> {
  const { data, error } = await db.rpc('get_loyalty_cost_stats_v1', { p_tenant_id: tenantId, p_from: range.from, p_to: range.to });
  if (error) throw new Error(statsError(error));
  return toLoyaltyCostStats(data);
}
