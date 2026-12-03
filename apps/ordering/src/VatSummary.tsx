import { vatRateLabel, type VatBreakdown } from '@koefteman/orders/vat';

function money(cents: number, currency: string) { return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100); }

// The VAT contained in a gross total, one row per rate; without a known breakdown only that prices include VAT.
export function VatSummary({ breakdown, currency }: { breakdown: VatBreakdown | null; currency: string }) {
  if (!breakdown || !breakdown.rates.length) return <p className="vat-summary vat-summary-plain">inkl. MwSt.</p>;
  return <dl className="vat-summary" aria-label="Enthaltene Mehrwertsteuer">{breakdown.rates.map(r => <div key={r.rate}><dt>{vatRateLabel(r.rate)}</dt><dd>{money(r.vatCents, currency)}</dd></div>)}</dl>;
}

export const PRICES_INCLUDE_VAT = 'Alle Preise inkl. MwSt.';
