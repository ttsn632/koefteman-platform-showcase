// Cost preview of the stamp cards (docs/TREUEPROGRAMM.md "Kostenvorschau", scout report 3.1, 3.4 and 3.9 point 4): a
// free reward costs its variable cost c (food cost + packaging, net; calculationModel.ts), not 0 € and not its price.
// Pure functions only, so the numbers are unit-testable; LoyaltySettings.tsx renders them.
// * A card with N stamps and redemption rate q costs k = q × c ÷ N per counted unit (a piece or an order); "q = 1" is
//   the upper bound when every reward is redeemed. With rewards to choose from, c is the dearest of them.
// * Per month: K = E × k with E the planned counted units per month (plannedUnitsPerMonth).
// * Shares: c in % of the reward's net price; k in % of the net price of the counted products (item cards; a range
//   when they differ, the highest share at the cheapest product) or of the minimum goods value (order cards; at most,
//   since every counted order is worth at least that).
// * Budget: Σ K of the active cards ÷ planned net sales per month (all channels), against cost_budget_percent; that
//   share is also the flat surcharge on all net prices that pays for the cards.
import { formatEuro } from '@koefteman/database/product-labels';
import { calculationRows, type CalculationInput, type CalculationRow } from './calculationModel';
import { MAX_STAMPS, MIN_STAMPS, type CatalogCategory, type LoyaltySettings, type StampCard } from './loyaltyModel';

export type CostCard = Pick<StampCard, 'name' | 'countUnit' | 'stampsRequired' | 'rewardProductId' | 'rewardChoiceProductIds' | 'allProducts'
  | 'qualifyingProductIds' | 'qualifyingCategories' | 'minOrderCents' | 'plannedUnitsPerMonth' | 'isActive'> & { id: string | null };
export type CardCost = {
  // The reward the cost is based on (the dearest one to choose from) and the products without a food cost.
  rewardProductId: string | null; rewardCostCents: number | null; rewardNetCents: number | null; rewardSharePercent: number | null; missing: string[];
  perUnitFullCents: number | null; perUnitCents: number | null;
  unitSharePercent: { min: number; max: number } | null; minOrderSharePercent: number | null;
  rewardsPerMonth: number | null; monthCents: number | null; monthFullCents: number | null;
};

// The calculation rows by product (net price, food cost, packaging) for the preview.
export const costRows = (input: CalculationInput) => new Map(calculationRows(input).map(r => [r.productId, r]));
const variableCost = (row: CalculationRow | undefined) => (row && row.foodCents != null && row.status !== 'incomplete' ? row.foodCents + row.packagingCents : null);

// The products a card counts: the named ones and those of the included categories with their subcategories (or all),
// never those of an excluded category or its subcategories; an exclusion wins.
export function countedProductIds(card: Pick<CostCard, 'allProducts' | 'qualifyingProductIds' | 'qualifyingCategories'>, rows: ReadonlyMap<string, CalculationRow>, categories: readonly CatalogCategory[]) {
  const parent = new Map(categories.map(c => [c.id, c.parent_id]));
  const within = (categoryId: string | null, ids: Set<string>) => {
    for (let id = categoryId, depth = 0; id && depth < 50; id = parent.get(id) ?? null, depth++) if (ids.has(id)) return true;
    return false;
  };
  const included = new Set(card.qualifyingCategories.filter(x => !x.exclude).map(x => x.categoryId));
  const excluded = new Set(card.qualifyingCategories.filter(x => x.exclude).map(x => x.categoryId));
  const named = new Set(card.qualifyingProductIds);
  return [...rows.values()].filter(r => !within(r.categoryId, excluded)
    && (card.allProducts || named.has(r.productId) || within(r.categoryId, included))).map(r => r.productId);
}

export function cardCost(card: CostCard, rows: ReadonlyMap<string, CalculationRow>, categories: readonly CatalogCategory[], q: number): CardCost {
  const rewardIds = [card.rewardProductId, ...card.rewardChoiceProductIds.filter(id => id !== card.rewardProductId)].filter(Boolean);
  const missing = rewardIds.filter(id => variableCost(rows.get(id)) == null).map(id => rows.get(id)?.name ?? 'Unbekanntes Produkt');
  const priced = rewardIds.map(id => ({ id, cost: variableCost(rows.get(id)) })).filter((x): x is { id: string; cost: number } => x.cost != null);
  // Every reward needs its cost: the dearest one is unknown while one is missing.
  const dearest = missing.length || !priced.length ? null : priced.reduce((a, b) => (b.cost > a.cost ? b : a));
  const c = dearest?.cost ?? null;
  const rewardNet = dearest ? rows.get(dearest.id)!.netCents : null;
  const n = Number.isInteger(card.stampsRequired) && card.stampsRequired >= MIN_STAMPS && card.stampsRequired <= MAX_STAMPS
    ? card.stampsRequired : null;
  const perUnitFull = c == null || n == null ? null : c / n;
  const perUnit = perUnitFull == null ? null : perUnitFull * q;
  let unitShare: CardCost['unitSharePercent'] = null;
  if (perUnit != null && card.countUnit === 'item') {
    const nets = countedProductIds(card, rows, categories).map(id => rows.get(id)!.netCents).filter(x => x > 0);
    if (nets.length) unitShare = { min: (perUnit / Math.max(...nets)) * 100, max: (perUnit / Math.min(...nets)) * 100 };
  }
  const e = card.plannedUnitsPerMonth;
  return {
    rewardProductId: dearest?.id ?? null, rewardCostCents: c, rewardNetCents: rewardNet,
    rewardSharePercent: c == null || !rewardNet ? null : (c / rewardNet) * 100, missing,
    perUnitFullCents: perUnitFull, perUnitCents: perUnit, unitSharePercent: unitShare,
    minOrderSharePercent: perUnit != null && card.countUnit === 'order' && card.minOrderCents ? (perUnit / card.minOrderCents) * 100 : null,
    rewardsPerMonth: e == null || n == null ? null : (e * q) / n,
    monthCents: e == null || perUnit == null ? null : e * perUnit, monthFullCents: e == null || perUnitFull == null ? null : e * perUnitFull,
  };
}

// The active cards as they would be after saving the form: the edited card replaces its saved version (a new one is
// added); a card switched off drops out.
export function cardsAfterSave(cards: readonly CostCard[], edited: CostCard | null): CostCard[] {
  const others = cards.filter(c => !edited || c.id !== edited.id || edited.id === null);
  return [...others, ...(edited ? [edited] : [])].filter(c => c.isActive);
}

export type Budget = {
  monthCents: number; cards: number; withoutPlan: string[]; sharePercent: number | null; budgetPercent: number; overBudget: boolean;
};
export function budget(cards: readonly CostCard[], rows: ReadonlyMap<string, CalculationRow>, categories: readonly CatalogCategory[], s: LoyaltySettings): Budget {
  let monthCents = 0, counted = 0;
  const withoutPlan: string[] = [];
  for (const card of cards.filter(c => c.isActive)) {
    const month = cardCost(card, rows, categories, s.plannedRedemptionRate).monthCents;
    if (month == null) withoutPlan.push(card.name); else { monthCents += month; counted++; }
  }
  const revenue = s.plannedNetRevenueCents;
  const sharePercent = revenue != null && revenue !== 0 ? (monthCents / revenue) * 100 : null;
  return { monthCents, cards: counted, withoutPlan, sharePercent, budgetPercent: s.costBudgetPercent, overBudget: sharePercent != null && sharePercent > s.costBudgetPercent };
}

const one = (n: number) => n.toFixed(1).replace('.', ',');
export const ctText = (cents: number) => `${one(cents)} ct`;
export const percentText = (n: number) => `${one(n)} %`;
export const rateText = (q: number) => q.toFixed(2).replace('.', ',');
const euroText = (cents: number) => formatEuro(Math.round(cents));
const unitWord = (card: Pick<CostCard, 'countUnit'>) => (card.countUnit === 'order' ? 'gezählter Bestellung' : 'gezähltem Stück');

// The preview of one card in German sentences ("Kostenvorschau" in the form and under each card).
export function costLines(card: CostCard, cost: CardCost, q: number): string[] {
  if (!card.rewardProductId) return ['Kostenvorschau: erst die Prämie wählen.'];
  if (cost.rewardCostCents == null) return [`Kostenvorschau fehlt: Wareneinsatz fehlt bei ${cost.missing.join(', ') || 'der Prämie'} (Sortiment → Produkt → Wareneinsatz und Verpackung).`];
  if (cost.perUnitFullCents == null || cost.perUnitCents == null)
    return [`Kostenvorschau: bitte eine Anzahl zwischen ${MIN_STAMPS} und ${MAX_STAMPS} eingeben.`];
  const lines = [`Prämie zu variablen Kosten: ${euroText(cost.rewardCostCents)}`
    + (cost.rewardSharePercent == null ? '' : `, das sind ${percentText(cost.rewardSharePercent)} ihres Netto-Preises von ${euroText(cost.rewardNetCents!)}`)
    + (card.rewardChoiceProductIds.some(id => id !== card.rewardProductId) ? ' (die teuerste Prämie zur Wahl)' : '') + '.'];
  let unit = `Kosten je ${unitWord(card)}: ${ctText(cost.perUnitFullCents)} (bei q = ${rateText(q)}: ${ctText(cost.perUnitCents)})`;
  if (cost.unitSharePercent) {
    const { min, max } = cost.unitSharePercent;
    unit += `, das sind ${one(min) === one(max) ? percentText(max) : `${one(min)} bis ${percentText(max)}`} vom Netto-Preis des gezählten Produkts`;
  }
  if (cost.minOrderSharePercent != null) unit += `, höchstens ${percentText(cost.minOrderSharePercent)} einer Bestellung ab ${euroText(card.minOrderCents!)} (brutto)`;
  lines.push(unit + '.');
  if (cost.monthCents == null) lines.push('Monatskosten: Planwert „erwartet je Monat“ eintragen.');
  else lines.push(`Pro Monat bei ${card.plannedUnitsPerMonth!.toLocaleString('de-DE')} ${card.countUnit === 'order' ? 'Bestellungen' : 'Stück'}: `
    + `${one(cost.rewardsPerMonth!)} Prämien, ${euroText(cost.monthCents)} (q = 1: ${euroText(cost.monthFullCents!)}).`);
  return lines;
}

// The short hint under the key figure "Treuekosten je Monat"; cards left out of the sum are named.
export function budgetHint(b: Budget): string {
  const share = b.sharePercent == null ? `Budget ${percentText(b.budgetPercent)} · Umsatz fehlt` : `${percentText(b.sharePercent)} vom Netto-Umsatz · Budget ${percentText(b.budgetPercent)}`;
  return b.withoutPlan.length ? `${share} · ohne Planwert oder Kosten: ${b.withoutPlan.join(', ')}` : share;
}

// The budget line: all active cards per month and their share of the planned net sales, with the warning.
export function budgetLines(b: Budget): { lines: string[]; warning: string | null } {
  const lines = [`Alle aktiven Karten zusammen: ${euroText(b.monthCents)} je Monat (${b.cards} ${b.cards === 1 ? 'Karte' : 'Karten'} mit Planwert)`
    + (b.sharePercent == null ? '.' : `, das sind ${percentText(b.sharePercent)} vom geplanten Netto-Umsatz (Budget ${percentText(b.budgetPercent)}).`)];
  if (b.withoutPlan.length) lines.push(`Ohne Planwert oder Kosten nicht eingerechnet: ${b.withoutPlan.join(', ')}.`);
  if (b.sharePercent == null) lines.push('Für die Budget-Prüfung den Netto-Umsatz je Monat eintragen.');
  const warning = b.overBudget
    ? `Über dem Budget: Die Treuekosten liegen bei ${percentText(b.sharePercent!)} vom Netto-Umsatz, erlaubt sind ${percentText(b.budgetPercent)}. `
      + `Nötiger Aufschlag etwa ${percentText(b.sharePercent!)} auf alle Netto-Preise (z. B. ${ctText(b.sharePercent!)} je Euro) – oder Schwelle erhöhen bzw. eine günstigere Prämie wählen.`
    : null;
  return { lines, warning };
}
