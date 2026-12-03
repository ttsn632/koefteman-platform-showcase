// The table of Sortiment → Kalkulation (Calculation.tsx): one row per product from calculationRows. Rendering only.
// With a loyalty plan (loyaltyShareModel.ts) it adds the loyalty share, the margin after it, the price proposal and the
// row "Deckung Treuekosten / Monat".
import { euro } from './optionGroupModel';
import { missingCostsLabel, percent, type CalculationCategory, type CalculationRow } from './calculationModel';
import { shareText, type LoyaltyPlan, type LoyaltyRow } from './loyaltyShareModel';

const FOOD_SOURCE: Record<CalculationRow['foodSource'], string> = {
  own: '', purchase: 'aus Einkaufspreis', components: 'Summe der Bestandteile', missing: '',
};
const STATUS: Record<CalculationRow['status'], { label: string; tone: string }> = {
  ok: { label: 'Ziel erreicht', tone: 'on' }, below: { label: 'Unter Ziel', tone: 'warn' },
  no_target: { label: 'Kein Ziel', tone: 'off' }, incomplete: { label: 'Kosten fehlen', tone: 'warn' },
};

const signedEuro = (cents: number) => `${cents >= 0 ? '+' : '−'}${euro(Math.round(Math.abs(cents)))}`;
// "7,60 € (+10 ct)", "bleibt 3,50 €" or the price a "Summe minus …" menu inherits from its products.
function proposal(r: CalculationRow, l: LoyaltyRow) {
  if (l.proposalMode === 'none') return <span className="muted">–</span>;
  const step = l.proposalGrossCents - r.grossCents;
  const price = l.proposalMode === 'inherited' ? <>{euro(l.proposalGrossCents)}<small>erbt von den Produkten{step ? ` (+${step} ct)` : ''}</small></>
    : step ? <><strong>{euro(l.proposalGrossCents)}</strong><small>+{step} ct</small></> : <>bleibt {euro(r.grossCents)}</>;
  return <>{price}{l.soldPerMonth > 0 && <small>Deckung {signedEuro(l.coverageCents)} / Monat</small>}</>;
}

export function CalculationTable({ rows, categories, loyalty, coverage }: {
  rows: readonly CalculationRow[]; categories: readonly CalculationCategory[]; loyalty?: LoyaltyPlan | null; coverage?: string | null;
}) {
  const category = (id: string | null) => categories.find(c => c.id === id)?.name ?? 'Ohne Kategorie';
  const plan = loyalty ?? null;
  return <div className="product-table-wrap"><table className="product-table calculation-table">
    <thead><tr><th>Produkt</th><th>Netto-VK</th><th>Wareneinsatz</th><th>Verpackung</th><th>Zahlungsgebühr (Ø)</th>{plan && <th>Treueanteil</th>}<th>DB I</th><th>DB I %</th>
      {plan && <th>DB nach Treue</th>}<th>Ziel-DB %</th>{plan && <th>Preisvorschlag</th>}<th>Status</th></tr></thead>
    <tbody>{rows.map(r => {
      const missing = missingCostsLabel(r);
      const l = plan?.rows.get(r.productId);
      return <tr key={r.productId}>
      <td><strong>{r.name}</strong><small>{category(r.categoryId)}{r.isMenu ? ` · Menü, Standard: ${r.components.map(c => c.name).join(', ') || 'keine Bestandteile'}` : ''}</small>
        {missing && <small className="calculation-missing">{missing}</small>}</td>
      <td><strong>{euro(r.netCents)}</strong><small>brutto {euro(r.grossCents)}</small></td>
      <td>{r.foodCents == null ? <span className="muted">fehlt</span> : <>{euro(r.foodCents)}{FOOD_SOURCE[r.foodSource] && <small>{FOOD_SOURCE[r.foodSource]}</small>}</>}</td>
      <td>{euro(r.packagingCents)}</td>
      <td>{euro(r.feeCents)}</td>
      {plan && <td>{l ? shareText(l) : '–'}</td>}
      <td>{r.marginCents == null ? '–' : <strong>{euro(r.marginCents)}</strong>}</td>
      <td>{percent(r.marginPercent)}</td>
      {plan && <td>{l?.marginAfterCents == null ? '–' : <><strong>{euro(Math.round(l.marginAfterCents))}</strong><small>{percent(l.marginAfterPercent)}</small></>}</td>}
      <td>{percent(r.targetPercent)}</td>
      {plan && <td>{l ? proposal(r, l) : '–'}</td>}
      <td><span className={`status-pill ${STATUS[r.status].tone}`}>{STATUS[r.status].label}</span></td>
    </tr>})}</tbody>
    {plan && coverage && <tfoot><tr className="calculation-coverage"><td colSpan={12}><strong>{coverage}</strong></td></tr></tfoot>}
  </table></div>;
}
