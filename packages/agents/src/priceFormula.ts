// Usta's price formula, the one place it lives (docs/USTA_SORTIMENT.md "Preis aus dem Einkaufspreis"). The owner's word of
// 03.11.2026: "nimm bitte 7% als gebühr"; of 04.11.2026 (the VAT was counted twice): the purchase price is gross, the
// selling price gross = EK brutto × factor × (1 + payment costs). A gross price Usta suggests from a cost:
//   gross cost × factor (default 3) → + payment costs (default 7 %)
//   → rounded UP to the next nice price: the next ending ,00, ,50 or ,90 at or above the result (6,87 → 6,90;
//   6,42 → 6,50; 6,91 → 7,00; 6,50 stays 6,50). Rounding up keeps the formula's margin; nothing is ever rounded down.
// The VAT is in the gross cost already and never added again. A net cost (a stored purchase price or food cost, or an
// EK the person named net) is made gross first: net × (1 + VAT of the product, 7 or 19 %, vatRule.ts), so a net cost
// gives net × factor × (1 + fee) × (1 + VAT).
// Every step is rounded to whole cents (half up) before the next, so the calculation line adds up as shown:
//   "EK brutto 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €"; net: "EK 2,00 € + 7 % MwSt. = 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €".
// Factor and fee are set per tenant (tenant_calculation_settings.price_factor / price_fee_percent, migration
// 202611030801; Sortiment → Kalkulation); without a setting the defaults apply. Pure: no I/O, integers only.
// The cost is the purchase price as the person names it: net, or gross as the supplier bills it (owner's word of
// 04.11.2026, costBasis.ts); the product then stores the net purchase price (netFromGross). A stored cost (food cost,
// purchase price) is net; a stored gross EK (purchase_price_gross_cents) is gross. The same formula in SQL:
// usta_formula_price (migration 202611032901), for the price check when the EK changes.

export const DEFAULT_PRICE_FACTOR = 3;
export const DEFAULT_PRICE_FEE_PERCENT = 7;
export const PRICE_FACTOR_MIN = 1;
export const PRICE_FACTOR_MAX = 20;
export const PRICE_FEE_MAX = 30;
// The endings a suggested price rounds up to, in cents of the euro.
export const NICE_ENDINGS = [0, 50, 90] as const;

export interface PriceFormula { factor: number; feePercent: number }
export const DEFAULT_PRICE_FORMULA: PriceFormula = { factor: DEFAULT_PRICE_FACTOR, feePercent: DEFAULT_PRICE_FEE_PERCENT };

// A stored setting as it arrives (numeric columns come as numbers or strings); anything unusable falls back to the default.
const hundredths = (v: unknown) => { const n = typeof v === 'string' && v.trim() ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) : null; };
export function priceFormulaFrom(raw: { priceFactor?: unknown; priceFeePercent?: unknown } | null | undefined): PriceFormula {
  const f = hundredths(raw?.priceFactor), p = hundredths(raw?.priceFeePercent);
  return {
    factor: f !== null && f >= PRICE_FACTOR_MIN * 100 && f <= PRICE_FACTOR_MAX * 100 ? f / 100 : DEFAULT_PRICE_FACTOR,
    feePercent: p !== null && p >= 0 && p <= PRICE_FEE_MAX * 100 ? p / 100 : DEFAULT_PRICE_FEE_PERCENT,
  };
}

// a × b ÷ d for non-negative integers, rounded half up, without floating point.
const mulDiv = (a: number, b: number, d: number) => Math.floor((a * b * 2 + d) / (2 * d));

// The next nice price at or above cents (endings NICE_ENDINGS).
export function roundNice(cents: number): number {
  const euros = Math.floor(cents / 100), rest = cents - euros * 100;
  const ending = NICE_ENDINGS.find(e => e >= rest);
  return ending === undefined ? (euros + 1) * 100 : euros * 100 + ending;
}

export interface PriceCalculation {
  costCents: number; factor: number; feePercent: number; taxRate: number;
  // The gross cost the formula starts from: the cost itself when it is gross, else the net cost × (1 + VAT).
  costGrossCents: number;
  // grossCents: the gross price before rounding (afterFeeCents); priceCents: rounded up to a nice price.
  afterFactorCents: number; afterFeeCents: number; grossCents: number; priceCents: number;
  // The calculation as one line for the proposal card.
  line: string;
}

const euro = (cents: number) => `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const number = (n: number) => n.toLocaleString('de-DE', { maximumFractionDigits: 2 });

// The net purchase price of a gross one (whole cents): the gross EK without the VAT of the purchase (7 or 19, the
// product's rate by vatRule.ts), rounded half up ("2,14 € brutto, 7 %" → 2,00 €). null when unusable.
export function netFromGross(grossCents: number, taxRate: number): number | null {
  if (!Number.isSafeInteger(grossCents) || grossCents <= 0 || (taxRate !== 7 && taxRate !== 19)) return null;
  return mulDiv(grossCents, 100, 100 + taxRate);
}

// The suggested gross price for a cost (whole cents) and the product's VAT rate (7 or 19). costLabel names the
// cost in the line ("EK", "EK brutto", "Wareneinsatz"); costIsGross: the cost includes the VAT (a gross EK), else it is
// net and made gross first. null when the cost or rate is unusable.
export function suggestPrice(costCents: number, taxRate: number, formula: PriceFormula = DEFAULT_PRICE_FORMULA, costLabel = 'EK', costIsGross = false): PriceCalculation | null {
  if (!Number.isSafeInteger(costCents) || costCents <= 0 || (taxRate !== 7 && taxRate !== 19)) return null;
  const { factor, feePercent } = priceFormulaFrom({ priceFactor: formula.factor, priceFeePercent: formula.feePercent });
  const costGrossCents = costIsGross ? costCents : mulDiv(costCents, 100 + taxRate, 100);
  const afterFactorCents = mulDiv(costGrossCents, Math.round(factor * 100), 100);
  const afterFeeCents = mulDiv(afterFactorCents, 10000 + Math.round(feePercent * 100), 10000);
  const grossCents = afterFeeCents;
  const priceCents = roundNice(grossCents);
  const line = [
    `${costLabel} ${euro(costCents)}`,
    ...(costIsGross ? [] : [`+ ${taxRate} % MwSt. = ${euro(costGrossCents)}`]),
    `× ${number(factor)} = ${euro(afterFactorCents)}`,
    ...(feePercent ? [`+ ${number(feePercent)} % = ${euro(afterFeeCents)}`] : []),
    `→ ${euro(priceCents)}`,
  ].join(' ');
  return { costCents, factor, feePercent, taxRate, costGrossCents, afterFactorCents, afterFeeCents, grossCents, priceCents, line };
}

// The formula as words for the prompt, so the model can explain it without seeing any cost.
export function priceFormulaText(formula: PriceFormula = DEFAULT_PRICE_FORMULA): string {
  return `Einkaufspreis brutto (inkl. MwSt.; ein Netto-EK zuerst plus MwSt. des Produkts) × ${number(formula.factor)}, plus ${number(formula.feePercent)} % Zahlungskosten, aufgerundet auf ,00 / ,50 / ,90 (keine MwSt. obendrauf)`;
}
