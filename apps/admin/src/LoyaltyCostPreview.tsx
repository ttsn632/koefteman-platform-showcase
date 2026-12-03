// The cost preview of a stamp card and the budget of all active cards (loyaltyCostModel.ts). No data access, so it
// renders in tests.
import Notice from './ui/Notice';
import { budget, budgetLines, cardCost, costLines, type CostCard } from './loyaltyCostModel';
import type { CalculationRow } from './calculationModel';
import type { CatalogCategory, LoyaltySettings } from './loyaltyModel';

export function CardCostLines({ card, rows, categories, settings }: { card: CostCard; rows: ReadonlyMap<string, CalculationRow>; categories: readonly CatalogCategory[]; settings: LoyaltySettings }) {
  const lines = costLines(card, cardCost(card, rows, categories, settings.plannedRedemptionRate), settings.plannedRedemptionRate);
  return <>{lines.map(line => <span key={line}>{line}<br /></span>)}</>;
}

export function CostPreview({ card, activeCards, rows, categories, settings }:
  { card: CostCard; activeCards: readonly CostCard[]; rows: ReadonlyMap<string, CalculationRow>; categories: readonly CatalogCategory[]; settings: LoyaltySettings }) {
  const total = budgetLines(budget(activeCards, rows, categories, settings));
  return <div className="span-2 loyalty-cost-preview">
    <Notice tone="info" title="Kostenvorschau"><br /><CardCostLines card={card} rows={rows} categories={categories} settings={settings} />
      {total.lines.map(line => <span key={line}>{line}<br /></span>)}</Notice>
    {total.warning && <Notice tone="warn" title="Budget">{total.warning}</Notice>}
  </div>;
}
