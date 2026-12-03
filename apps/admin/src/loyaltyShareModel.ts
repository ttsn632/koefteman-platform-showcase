// The loyalty share of Sortiment → Kalkulation (docs/KALKULATION.md "Treueanteil", migration 202610300701, scout report
// 3.6 and 3.9 point 3): what each product has to carry so that the prices of all channels pay for the free rewards,
// the contribution margin after it, and a price proposal in 10-ct steps. Pure functions only, so the numbers are
// unit-testable; CalculationTable.tsx renders them. Proposals only: nothing changes a price.
// * Share (net) = the product's piece share (loyalty_cost_allocation_v1: sum K / U of the piece cards it counts on) +
//   the order share o x its net price; o x the net price of the calculation (a menu: its standard choice).
// * DB nach Treue = DB I - share.
// * Proposal: the gross share (share at the product's net/gross ratio; a menu at its own) rounded to whole 10-ct steps
//   on top of today's price. Then the coverage per month (pieces sold per month x (net increase - share)) is checked
//   over the assortment: while it is negative, the next 10 ct go to the product with a shortfall whose price is the
//   highest, so the step is the smallest share of its price (the customer notices it least). Menus in "Summe minus …"
//   get no own proposal: their price follows their products' proposals (inherited); fixed-price menus get their own.
import { calculationRows, type CalculationInput, type CalculationRow } from './calculationModel';
import { productPrice } from './optionGroupModel';

export type AllocationCard = {
  cardId: string; name: string; countUnit: 'item' | 'order'; stampsRequired: number; rewardCostCents: number | null;
  costPerUnitCents: number | null; unitsPerMonth: number; unitsSource: 'actual' | 'plan' | 'partial'; costPerMonthCents: number | null;
  allocation: 'piece' | 'order' | 'flat' | 'missing'; soldPerMonth: number | null; perPieceCents: number | null;
};
export type AllocationProduct = { productId: string; soldPerMonth: number; netCents: number; pieceCents: number; shareCents: number; sharePercent: number | null };
export type LoyaltyAllocation = {
  q: number; days: number; netRevenueCents: number | null; revenueSource: 'actual' | 'plan' | null; orderSharePercent: number | null;
  costPerMonthCents: number; unallocatedPerMonthCents: number; cards: AllocationCard[]; products: AllocationProduct[];
};
export type LoyaltyRow = {
  productId: string; shareCents: number; sharePercent: number | null; marginAfterCents: number | null; marginAfterPercent: number | null;
  soldPerMonth: number; proposalGrossCents: number; proposalMode: 'own' | 'inherited' | 'none'; coverageCents: number;
};
export type LoyaltyPlan = {
  rows: Map<string, LoyaltyRow>;
  // Per month over the products sold: what the proposals bring (net), what the shares need, and the difference.
  increaseCents: number; neededCents: number; coverageCents: number;
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const nonNegative = (v: unknown) => Math.max(0, num(v) ?? 0);
const oneOf = <T extends string>(v: unknown, values: readonly T[], fallback: T): T => (values.includes(v as T) ? v as T : fallback);
const list = <T,>(v: unknown, row: (raw: any) => T | null) => (Array.isArray(v) ? v.map(row).filter((r): r is T => r !== null) : []);

// The answer of loyalty_cost_allocation_v1, read defensively.
export function toAllocation(raw: any): LoyaltyAllocation {
  return {
    q: num(raw?.q) ?? 0.8, days: num(raw?.days) ?? 90, netRevenueCents: num(raw?.netRevenueCents),
    revenueSource: raw?.revenueSource === 'actual' || raw?.revenueSource === 'plan' ? raw.revenueSource : null,
    orderSharePercent: num(raw?.orderSharePercent), costPerMonthCents: nonNegative(raw?.costPerMonthCents),
    unallocatedPerMonthCents: nonNegative(raw?.unallocatedPerMonthCents),
    cards: list(raw?.cards, c => typeof c?.cardId !== 'string' ? null : {
      cardId: c.cardId, name: typeof c.name === 'string' ? c.name : '', countUnit: oneOf(c.countUnit, ['item', 'order'] as const, 'item'),
      stampsRequired: nonNegative(c.stampsRequired), rewardCostCents: num(c.rewardCostCents), costPerUnitCents: num(c.costPerUnitCents),
      unitsPerMonth: nonNegative(c.unitsPerMonth), unitsSource: oneOf(c.unitsSource, ['actual', 'plan', 'partial'] as const, 'actual'),
      costPerMonthCents: num(c.costPerMonthCents), allocation: oneOf(c.allocation, ['piece', 'order', 'flat', 'missing'] as const, 'missing'),
      soldPerMonth: num(c.soldPerMonth), perPieceCents: num(c.perPieceCents),
    }),
    products: list(raw?.products, p => typeof p?.productId !== 'string' ? null : {
      productId: p.productId, soldPerMonth: nonNegative(p.soldPerMonth), netCents: nonNegative(p.netCents), pieceCents: nonNegative(p.pieceCents),
      shareCents: nonNegative(p.shareCents), sharePercent: num(p.sharePercent),
    }),
  };
}

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };
// The allocation of the tenant at its planned q over the last 90 days, or the German reason it is missing.
export async function loadLoyaltyAllocation(db: RpcClient, tenantId: string): Promise<LoyaltyAllocation | { error: string }> {
  const { data, error } = await db.rpc('loyalty_cost_allocation_v1', { p_tenant_id: tenantId });
  if (error) return { error: error.code === '42501' ? 'Den Treueanteil sehen nur Inhaber und Admins.' : 'Der Treueanteil konnte nicht geladen werden.' };
  return toAllocation(data);
}

export const PRICE_STEP_CENTS = 10;
const MAX_STEPS = 1000;

// net / gross of a row: a product at its rate exactly, a menu at the ratio of its standard choice.
function netRatio(row: CalculationRow, input: CalculationInput) {
  if (row.grossCents <= 0) return 0;
  if (row.isMenu) return row.netCents / row.grossCents;
  const rate = Number(input.products.find(p => p.id === row.productId)?.tax_rate);
  return 100 / (100 + (Number.isFinite(rate) ? rate : 0));
}

// Loaded calculation / allocation belong to one tenant; never mix two tenants on screen or on save.
export const isForTenant = (tenantId: string, loaded: { tenantId: string } | null | undefined) =>
  !!loaded && loaded.tenantId === tenantId;
// Loyalty plan only when both sides were loaded for the tenant currently on screen.
export function loyaltyPlanForTenant(
  tenantId: string,
  data: { tenantId: string; input: CalculationInput } | null,
  allocation: { tenantId: string; value: LoyaltyAllocation | { error: string } } | null,
): LoyaltyPlan | null {
  if (!isForTenant(tenantId, data) || !isForTenant(tenantId, allocation)) return null;
  if ('error' in allocation!.value) return null;
  return loyaltyPlan(data!.input, allocation!.value);
}

// The loyalty rows and the price plan of the calculation for an allocation.
type PlanItem = { row: CalculationRow; share: number; ratio: number; mode: LoyaltyRow['proposalMode']; sold: number; gross: number; coverage: number };
export function loyaltyPlan(input: CalculationInput, allocation: LoyaltyAllocation): LoyaltyPlan {
  const o = (allocation.orderSharePercent ?? 0) / 100;
  const byProduct = new Map(allocation.products.map(p => [p.productId, p]));
  const items: PlanItem[] = calculationRows(input).map(row => {
    const a = byProduct.get(row.productId);
    const share = (a?.pieceCents ?? 0) + o * row.netCents;
    const ratio = netRatio(row, input);
    const mode: PlanItem['mode'] = row.grossCents <= 0 ? 'none' : row.isMenu && row.pricingMode !== 'fixed_plus_surcharges' ? 'inherited' : 'own';
    const steps = mode === 'own' && ratio > 0 ? Math.max(0, Math.round(share / ratio / PRICE_STEP_CENTS)) : 0;
    return { row, share, ratio, mode, sold: a?.soldPerMonth ?? 0, gross: row.grossCents + steps * PRICE_STEP_CENTS, coverage: 0 };
  });
  const own = items.filter(i => i.mode === 'own');
  // Inherited menus are priced with their products' proposals; then the coverage per item and in total.
  const evaluate = () => {
    // The step goes onto the product's own price (a fixed menu: its menu price; its surcharges stay).
    const steps = new Map(own.map(i => [i.row.productId, i.gross - i.row.grossCents]));
    const priced = new Map(calculationRows({ ...input, products: input.products.map(p => (steps.get(p.id) ? { ...p, selling_price_gross_cents: productPrice(p) + steps.get(p.id)! } : p)) })
      .map(r => [r.productId, r.grossCents]));
    for (const i of items) {
      if (i.mode === 'inherited') i.gross = priced.get(i.row.productId) ?? i.row.grossCents;
      i.coverage = i.sold * ((i.gross - i.row.grossCents) * i.ratio - i.share);
    }
    return items.reduce((sum, i) => sum + i.coverage, 0);
  };
  let total = evaluate();
  for (let n = 0; total < 0 && n < MAX_STEPS; n++) {
    const sold = own.filter(i => i.sold > 0);
    const short = sold.filter(i => i.coverage < 0);
    const pick = (short.length ? short : sold).reduce<PlanItem | null>((best, i) =>
      !best || i.gross > best.gross || (i.gross === best.gross && i.row.name.localeCompare(best.row.name, 'de') < 0) ? i : best, null);
    if (!pick) break;
    pick.gross += PRICE_STEP_CENTS;
    total = evaluate();
  }
  const rows = new Map<string, LoyaltyRow>(items.map(({ row: r, share, sold, gross, mode, coverage }) => {
    const marginAfter = r.marginCents == null ? null : r.marginCents - share;
    return [r.productId, {
      productId: r.productId, shareCents: share, sharePercent: r.netCents > 0 ? (share / r.netCents) * 100 : null,
      marginAfterCents: marginAfter, marginAfterPercent: marginAfter == null || r.netCents <= 0 ? null : (marginAfter / r.netCents) * 100,
      soldPerMonth: sold, proposalGrossCents: gross, proposalMode: mode, coverageCents: coverage,
    }];
  }));
  const increase = items.reduce((s, i) => s + i.sold * (i.gross - i.row.grossCents) * i.ratio, 0);
  const needed = items.reduce((s, i) => s + i.sold * i.share, 0);
  return { rows, increaseCents: increase, neededCents: needed, coverageCents: increase - needed };
}

const one = (n: number, digits = 1) => n.toFixed(digits).replace('.', ',');
// "9,4 ct · 1,34 %" (the share net and in % of the net price).
export const shareText = (row: Pick<LoyaltyRow, 'shareCents' | 'sharePercent'>) =>
  `${one(row.shareCents)} ct${row.sharePercent == null ? '' : ` · ${one(row.sharePercent, 2)} %`}`;
// The coverage line under the table ("Deckung Treuekosten / Monat").
export function coverageLine(plan: Pick<LoyaltyPlan, 'increaseCents' | 'neededCents' | 'coverageCents'>, allocation: Pick<LoyaltyAllocation, 'q' | 'days' | 'costPerMonthCents'>) {
  const euro = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;
  const sign = plan.coverageCents >= 0 ? '+' : '−';
  return `Deckung Treuekosten / Monat: Preisvorschläge bringen ${euro(plan.increaseCents)} netto, die Treueanteile brauchen ${euro(plan.neededCents)} `
    + `→ ${sign}${euro(Math.abs(plan.coverageCents))}. Treuekosten aller aktiven Karten: ${euro(allocation.costPerMonthCents)} je Monat `
    + `(q = ${allocation.q.toFixed(2).replace('.', ',')}, Absatz der letzten ${allocation.days} Tage).`;
}
// Hints on cards the share cannot fully see: reward cost missing, a new card without plan, order costs without net sales.
export function allocationNotes(allocation: LoyaltyAllocation): string[] {
  const notes: string[] = [];
  const missing = allocation.cards.filter(c => c.allocation === 'missing').map(c => c.name);
  if (missing.length) notes.push(`Ohne Prämienkosten nicht eingerechnet: ${missing.join(', ')} (Wareneinsatz der Prämie pflegen).`);
  const partial = allocation.cards.filter(c => c.unitsSource === 'partial').map(c => c.name);
  if (partial.length) notes.push(`Neue Karten ohne Planwert rechnen nur mit den bisher gezählten Einheiten: ${partial.join(', ')} („Erwartet je Monat“ eintragen).`);
  if (allocation.unallocatedPerMonthCents > 0) notes.push('Ohne Umsatz und ohne geplanten Netto-Umsatz lassen sich die Bestell-Karten nicht verteilen (Marketing → Treueprogramm → Netto-Umsatz je Monat).');
  return notes;
}
