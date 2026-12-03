// VAT contained in gross prices (docs/MWST_AUSWEIS.md). Placed orders are calculated by the database
// (public.vat_breakdown, supabase/migrations/202610201501_order_vat_display.sql); vatBreakdown below is the same
// calculation for the cart before the order exists. Both run the cases in supabase/tests/vat_display/cases.json.
// Pure functions only.

// A gross amount in cents at a rate in percent (7, 19, 5.5). A part without a rate makes the breakdown unknown.
export type VatPart = { rate: number | null | undefined; grossCents: number };
export type VatRate = { rate: number; grossCents: number; netCents: number; vatCents: number };
export type VatBreakdown = { rates: VatRate[]; grossCents: number; netCents: number; vatCents: number };

const isCents = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
const isRate = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100;
// Whole-number division of non-negative integers without a floating-point quotient.
const div = (a: number, b: number) => (a - (a % b)) / b;

// 1. Parts are summed per rate (a negative option surcharge reduces its rate's amount).
// 2. The delivery fee follows the goods: split over the rates in proportion to their gross amounts, whole cents by
//    largest remainder (ties: the higher rate first). Without any goods amount (only free rewards) the whole fee
//    goes to the highest rate.
// 3. Per rate the VAT is taken out of the gross sum once: gross * rate / (100 + rate), rounded half up to a cent,
//    in integers (rate in hundredths of a percent). net = gross - vat.
// Rates whose amount is 0 are left out. null when a part has no valid rate or amount, a rate sums below 0, or a
// delivery fee has no goods to follow.
export function vatBreakdown(parts: readonly VatPart[], deliveryFeeCents = 0): VatBreakdown | null {
  const fee = deliveryFeeCents ?? 0;
  if (!Array.isArray(parts) || !isCents(fee) || fee < 0) return null;
  if (fee > 0 && parts.length === 0) return null;
  const sums = new Map<number, number>();
  for (const part of parts) {
    if (!isRate(part?.rate) || !isCents(part.grossCents)) return null;
    const bp = Math.round(part.rate * 100);
    sums.set(bp, (sums.get(bp) ?? 0) + part.grossCents);
  }
  const groups = [...sums].map(([bp, gross]) => ({ bp, gross })).sort((a, b) => a.bp - b.bp);
  if (groups.some(g => g.gross < 0)) return null;
  const shares = feeShares(groups, fee);
  const rates = groups.map((g, i) => ({ bp: g.bp, total: g.gross + shares[i] })).filter(g => g.total > 0).map(({ bp, total }) => {
    const vat = div(2 * total * bp + 10000 + bp, 2 * (10000 + bp));
    return { rate: bp / 100, grossCents: total, netCents: total - vat, vatCents: vat };
  });
  const sum = (key: 'grossCents' | 'netCents' | 'vatCents') => rates.reduce((s, r) => s + r[key], 0);
  return { rates, grossCents: sum('grossCents'), netCents: sum('netCents'), vatCents: sum('vatCents') };
}

// Step 2 above: the delivery fee's share of each group (rate in hundredths of a percent, gross goods amount, at
// least one group), in the order of the groups.
function feeShares(groups: readonly { bp: number; gross: number }[], fee: number): number[] {
  const goods = groups.reduce((sum, g) => sum + g.gross, 0);
  const top = Math.max(...groups.map(g => g.bp));
  const shared = groups.map(g => goods > 0
    ? { bp: g.bp, base: div(fee * g.gross, goods), remainder: (fee * g.gross) % goods }
    : { bp: g.bp, base: g.bp === top ? fee : 0, remainder: 0 });
  let leftover = fee - shared.reduce((sum, g) => sum + g.base, 0);
  for (const g of [...shared].sort((a, b) => b.remainder - a.remainder || b.bp - a.bp)) { if (leftover <= 0) break; g.base += 1; leftover -= 1; }
  return shared.map(g => g.base);
}

// The delivery fee split over the rates of the goods exactly as vatBreakdown does it (the goods' gross amount per
// rate, an amount of 0 still names its rate), one entry per rate with a share above 0, ordered by rate. Empty for a
// fee of 0; null when there are no goods or an amount is not whole cents or below 0.
export function deliveryFeeShares(goods: readonly { rate: number; grossCents: number }[], deliveryFeeCents: number): { rate: number; cents: number }[] | null {
  if (!isCents(deliveryFeeCents) || deliveryFeeCents < 0) return null;
  if (deliveryFeeCents === 0) return [];
  const sums = new Map<number, number>();
  for (const part of goods) {
    if (!isRate(part?.rate) || !isCents(part.grossCents)) return null;
    const bp = Math.round(part.rate * 100);
    sums.set(bp, (sums.get(bp) ?? 0) + part.grossCents);
  }
  const groups = [...sums].map(([bp, gross]) => ({ bp, gross })).sort((a, b) => a.bp - b.bp);
  if (!groups.length || groups.some(g => g.gross < 0)) return null;
  const shares = feeShares(groups, deliveryFeeCents);
  return groups.map((g, i) => ({ rate: g.bp / 100, cents: shares[i] })).filter(s => s.cents > 0);
}

// The parts of one order line, as the database takes them from order_items: the product's share of the line (the
// unit price without the option surcharges and the menu components' shares) at the line's rate, each option
// surcharge plus a menu component's share of the menu price (includedCents, docs/MENUES.md) at the option's own rate
// (the linked product's rate), otherwise at the line's rate.
export type VatLine = { quantity: number; unitTotalCents: number; rate: number | null | undefined; options: readonly { chargeCents: number; includedCents?: number; rate?: number | null }[] };
export function lineVatParts(line: VatLine): VatPart[] {
  const amount = (o: VatLine['options'][number]) => o.chargeCents + (o.includedCents ?? 0);
  const charges = line.options.reduce((sum, o) => sum + amount(o), 0);
  return [
    { rate: line.rate, grossCents: (line.unitTotalCents - charges) * line.quantity },
    ...line.options.map(o => ({ rate: o.rate ?? line.rate, grossCents: amount(o) * line.quantity })),
  ];
}

// A breakdown as the order RPCs return it (vatBreakdown, null when unknown); anything malformed is unknown.
export function parseVatBreakdown(raw: unknown): VatBreakdown | null {
  const b = raw as Partial<VatBreakdown> | null;
  if (!b || !Array.isArray(b.rates) || !isCents(b.grossCents) || !isCents(b.netCents) || !isCents(b.vatCents)) return null;
  const rates = b.rates.filter((r): r is VatRate => !!r && isRate(r.rate) && isCents(r.grossCents) && isCents(r.netCents) && isCents(r.vatCents));
  if (rates.length !== b.rates.length) return null;
  return { rates, grossCents: b.grossCents, netCents: b.netCents, vatCents: b.vatCents };
}

// "7 %", "5,5 %" (German number format, no-break space).
export const formatVatRate = (rate: number) => `${String(rate).replace('.', ',')}\u00a0%`;
export const vatRateLabel = (rate: number) => `enthaltene MwSt. ${formatVatRate(rate)}`;

// Pfand (deposit) per product (docs/PFAND.md, owner's decision of 04.11.2026): its own amount next to the price, never
// part of the price, the price formula, the purchase price or the margin. The database adds it to an order
// (public.price_cart, migration 202611032301): per line the product's deposit plus the deposit of the products of its
// options and menu components, per unit; the order total includes it, and the VAT breakdown takes it as its own part at
// 19 % (DEPOSIT_TAX_RATE) after the delivery fee was split over the goods. The shop shows it next to the price
// ("zzgl. 0,25 € Pfand") and as its own row "Pfand" in cart and checkout, the receipt as its own position (receipt.ts).
export const DEPOSIT_TAX_RATE = 19;
export const DEPOSIT_LABEL = 'Pfand';
// A deposit in whole cents above 0 (0, null, anything else: none).
export const depositCents = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0);
// "zzgl. 0,25 € Pfand" next to a price (German format, no-break space); '' without a deposit.
export const depositNote = (value: unknown) => {
  const cents = depositCents(value);
  return cents ? `zzgl. ${(cents / 100).toFixed(2).replace('.', ',')}\u00a0€ ${DEPOSIT_LABEL}` : '';
};
