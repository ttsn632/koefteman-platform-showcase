// The lines of a cash-register receipt for a placed order (docs/BELEGE_KASSE.md "Belegzeilen"). Industry-neutral: a
// register module (HelloCash, docs/HELLOCASH.md) maps these lines to its own format and adds its article ids. Every
// amount is a gross amount in whole cents at the rate recorded when the order was placed; the lines add up to the
// order total and, per rate, to the VAT breakdown the customer saw (public.order_vat_breakdown, src/vat.ts).
// * A product: one line at its own price (the line's unit price without the option surcharges); a loyalty reward
//   is the same line at 0 € with "(Prämie)" in its name.
// * Each option with a surcharge: its own line at that surcharge and its own rate (the linked product's rate). A free
//   option (surcharge 0, e.g. a preselected standard ingredient the customer left as it was) is not a line: it sells
//   nothing, and 0,00 lines for options nobody chose confused customers (captain's word 11.11.2026). A negative
//   surcharge cannot be a line: it lists the option at 0 € and becomes a discount on the line it belongs to, which
//   must have the same rate.
// * A menu (captain's decision M1): a header line with the menu's name at what is left of the menu price after the
//   components' shares (normally 0 €), then each chosen product at its share of the menu price (included_cents,
//   single-price method) plus its own surcharge at its own rate, followed by that product's options.
// * Discounts (promotions, coupons, customer credit; docs/AKTIONEN_COUPONS.md, docs/GUTHABEN_PUNKTE.md): a price
//   reduction on the lines, never a line of its own. A line's share of them (order_items.discount_cents) is split over
//   its rates exactly as the VAT breakdown splits it (public.cart_vat_breakdown: in proportion to the gross per rate,
//   largest remainder, ties to the higher rate), then within a rate over the receipt lines in proportion to their
//   amounts (ties: the earlier line), and taken off as each receipt line's discount. A free product (100 % off) stays
//   at its price with a discount to 0 €.
// * The delivery fee: one line per rate, split over the rates of the discounted goods exactly as the VAT breakdown
//   splits it (in proportion to the gross amounts, largest remainder, ties to the higher rate). The delivery discount
//   (what is left of orders.discount_cents after the lines' shares: free delivery, credit) is split the same way and
//   taken off as the line's discount, so each line costs its share of the fee the customer paid.
// * The deposit (Pfand, docs/PFAND.md): an order line with a deposit (order_items.deposit_cents, per unit) is followed by
//   its own line "Pfand" at that amount, its quantity and 19 % (no article: a free position, like the delivery fee).
//   Discounts never touch it and the delivery fee is split over the goods without it, as in the VAT breakdown.
// Anything that would not add up is refused (ReceiptError) instead of producing a receipt with wrong taxes.
import { bundleShares } from './menus';
import { DEPOSIT_LABEL, DEPOSIT_TAX_RATE, deliveryFeeShares, type VatBreakdown } from './vat';

export type ReceiptLineKind = 'product' | 'reward' | 'option' | 'menu' | 'component' | 'delivery' | 'deposit';

export interface ReceiptLine {
  kind: ReceiptLineKind;
  name: string;
  quantity: number;
  // Gross price of one unit.
  unitCents: number;
  taxRate: number;
  // The platform product the line sells (for the register's article id), null for the delivery fee, the deposit and
  // options without a product.
  productId: string | null;
  // An absolute discount on the whole line (unitCents x quantity), from a negative option surcharge and the line's share
  // of the order's discounts.
  discountCents: number;
}

// An option as order_items.options records it.
export interface ReceiptOptionInput {
  id?: unknown;
  name?: unknown;
  price_delta_cents?: unknown;
  tax_rate?: unknown;
  product_id?: unknown;
  included_cents?: unknown;
  parent_id?: unknown;
}

export interface ReceiptItemInput {
  productId: string | null;
  name: string;
  quantity: number;
  // order_items.unit_price_cents: the unit price including all option surcharges.
  unitPriceCents: number;
  lineTotalCents: number;
  // order_items.discount_cents: the line's share of the order's discounts (promotions and customer credit), at most
  // lineTotalCents; absent means none.
  discountCents?: number | null;
  // order_items.deposit_cents: the deposit of one unit (Pfand); absent or 0 means none.
  depositCents?: number | null;
  taxRate: number | string | null;
  options: readonly ReceiptOptionInput[];
  isMenu: boolean;
  isReward: boolean;
}

export interface ReceiptOrderInput {
  items: readonly ReceiptItemInput[];
  deliveryFeeCents: number;
  // orders.discount_cents: all discounts of the order, the lines' shares plus the delivery discount.
  discountCents: number;
  totalCents: number;
  // The order's VAT breakdown; when given, the lines must match it per rate.
  vat?: VatBreakdown | null;
}

export type ReceiptErrorCode = 'invalid_item' | 'missing_rate' | 'negative_option' | 'total_mismatch' | 'vat_mismatch';

export class ReceiptError extends Error {
  override name = 'ReceiptError';
  constructor(readonly code: ReceiptErrorCode) { super(`receipt lines: ${code}`); }
}

// Why lines could not be built, in German for the admin.
export const RECEIPT_ERROR_MESSAGES: Record<ReceiptErrorCode, string> = {
  invalid_item: 'Eine Position der Bestellung ist unvollständig. Bitte die Bestellung prüfen und den Beleg an der Kasse buchen.',
  missing_rate: 'Für eine Position ist kein Steuersatz gespeichert (Bestellung von vor der MwSt.-Anzeige). Bitte den Beleg an der Kasse buchen.',
  negative_option: 'Eine Option mit Abschlag hat einen anderen Steuersatz als ihr Produkt. Das kann der Beleg nicht abbilden; bitte an der Kasse buchen.',
  total_mismatch: 'Die Belegzeilen ergeben nicht den Bestellwert. Es wurde nichts gebucht; bitte die Bestellung prüfen.',
  vat_mismatch: 'Die Belegzeilen passen nicht zur MwSt.-Aufteilung der Bestellung. Es wurde nichts gebucht; bitte die Bestellung prüfen.',
};

const isCents = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function rateOf(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

function centsOf(value: unknown, fallback: number | null = 0): number {
  if (value === undefined || value === null) {
    if (fallback === null) throw new ReceiptError('invalid_item');
    return fallback;
  }
  if (!isCents(value)) throw new ReceiptError('invalid_item');
  return value;
}

const text = (value: unknown, fallback: string) => (typeof value === 'string' && value.trim() ? value.trim() : fallback);
const productIdOf = (value: unknown) => (typeof value === 'string' && UUID.test(value) ? value : null);
const lineTotal = (line: ReceiptLine) => line.unitCents * line.quantity - line.discountCents;
// A rate in hundredths of a percent, so 7 and '7.00' are the same rate.
const bp = (rate: number) => Math.round(rate * 100);

export function receiptLines(order: ReceiptOrderInput): ReceiptLine[] {
  if (!Array.isArray(order.items) || !order.items.length) throw new ReceiptError('invalid_item');
  if (!isCents(order.discountCents) || order.discountCents < 0) throw new ReceiptError('invalid_item');
  // A discounted receipt is only booked when it can be checked against the order's VAT breakdown.
  if (order.discountCents > 0 && !order.vat) throw new ReceiptError('vat_mismatch');
  const lines: ReceiptLine[] = [];
  let lineDiscounts = 0;
  for (const item of order.items) {
    const own = itemLines(item);
    // Without the lines' shares a discount could not be placed (a context from before they were read).
    if (order.discountCents > 0 && (item.discountCents === undefined || item.discountCents === null)) throw new ReceiptError('invalid_item');
    const discount = centsOf(item.discountCents);
    if (discount < 0 || discount > item.lineTotalCents) throw new ReceiptError('invalid_item');
    takeOff(own, discount);
    lineDiscounts += discount;
    lines.push(...own);
    const deposit = centsOf(item.depositCents);
    if (deposit < 0) throw new ReceiptError('invalid_item');
    if (deposit > 0) lines.push({ kind: 'deposit', name: DEPOSIT_LABEL, quantity: item.quantity, unitCents: deposit, taxRate: DEPOSIT_TAX_RATE, productId: null, discountCents: 0 });
  }

  const fee = order.deliveryFeeCents ?? 0;
  const deliveryDiscount = order.discountCents - lineDiscounts;
  if (!isCents(fee) || fee < 0) throw new ReceiptError('invalid_item');
  if (deliveryDiscount < 0 || deliveryDiscount > fee) throw new ReceiptError('total_mismatch');
  const goods = lines.filter(l => l.kind !== 'deposit').map(l => ({ rate: l.taxRate, grossCents: lineTotal(l) }));
  const paid = deliveryFeeShares(goods, fee - deliveryDiscount);
  const off = deliveryFeeShares(goods, deliveryDiscount);
  if (!paid || !off) throw new ReceiptError('invalid_item');
  const feeRates = [...new Set([...paid, ...off].map(s => bp(s.rate)))].sort((a, b) => a - b);
  for (const rate of feeRates) {
    const discountCents = off.find(s => bp(s.rate) === rate)?.cents ?? 0;
    const unitCents = (paid.find(s => bp(s.rate) === rate)?.cents ?? 0) + discountCents;
    lines.push({ kind: 'delivery', name: feeRates.length > 1 ? `Liefergebühr (${String(rate / 100).replace('.', ',')} %)` : 'Liefergebühr',
      quantity: 1, unitCents, taxRate: rate / 100, productId: null, discountCents });
  }

  if (lines.reduce((sum, l) => sum + lineTotal(l), 0) !== order.totalCents) throw new ReceiptError('total_mismatch');
  if (order.vat) {
    const byRate = receiptGrossByRate(lines);
    const expected = order.vat.rates.map(r => ({ rate: r.rate, grossCents: r.grossCents }));
    if (byRate.length !== expected.length || byRate.some((r, i) => Math.round(r.rate * 100) !== Math.round(expected[i].rate * 100) || r.grossCents !== expected[i].grossCents)) {
      throw new ReceiptError('vat_mismatch');
    }
  }
  return lines;
}

// Gross per rate of the lines (rates with an amount of 0 left out), ordered by rate, like a VAT breakdown.
export function receiptGrossByRate(lines: readonly ReceiptLine[]): { rate: number; grossCents: number }[] {
  const sums = new Map<number, number>();
  for (const line of lines) sums.set(bp(line.taxRate), (sums.get(bp(line.taxRate)) ?? 0) + lineTotal(line));
  return [...sums].filter(([, gross]) => gross !== 0).sort((a, b) => a[0] - b[0]).map(([rate, grossCents]) => ({ rate: rate / 100, grossCents }));
}

// An order line's share of the discounts taken off its receipt lines: per rate as public.cart_vat_breakdown splits it
// (the rates highest first, weighted by their gross, bundleShares), then within the rate by the lines' amounts.
function takeOff(lines: readonly ReceiptLine[], discount: number) {
  if (discount === 0) return;
  const rates = [...new Set(lines.map(l => bp(l.taxRate)))].sort((a, b) => b - a);
  const ofRate = rates.map(rate => lines.filter(l => bp(l.taxRate) === rate));
  const perRate = bundleShares(discount, ofRate.map((own, i) => ({ weightCents: own.reduce((sum, l) => sum + lineTotal(l), 0), rate: rates[i] / 100 })));
  ofRate.forEach((own, i) => {
    if (perRate[i] === 0) return;
    bundleShares(perRate[i], own.map(l => ({ weightCents: lineTotal(l), rate: l.taxRate }))).forEach((cents, k) => { own[k].discountCents += cents; });
  });
}

function itemLines(item: ReceiptItemInput): ReceiptLine[] {
  const quantity = item.quantity;
  if (!Number.isSafeInteger(quantity) || quantity < 1 || !isCents(item.unitPriceCents) || item.unitPriceCents < 0
      || item.lineTotalCents !== item.unitPriceCents * quantity || !Array.isArray(item.options)) {
    throw new ReceiptError('invalid_item');
  }
  const rate = rateOf(item.taxRate);
  if (rate === null) throw new ReceiptError('missing_rate');
  const options = item.options.map(o => {
    const optionRate = o.tax_rate === undefined || o.tax_rate === null ? rate : rateOf(o.tax_rate);
    if (optionRate === null) throw new ReceiptError('missing_rate');
    return {
      id: typeof o.id === 'string' ? o.id : null, name: text(o.name, 'Option'), delta: centsOf(o.price_delta_cents),
      included: o.included_cents === undefined ? null : centsOf(o.included_cents, null), rate: optionRate,
      productId: productIdOf(o.product_id), parentId: typeof o.parent_id === 'string' ? o.parent_id : null,
    };
  });
  const surcharges = options.reduce((sum, o) => sum + o.delta + (o.included ?? 0), 0);
  const base = item.unitPriceCents - surcharges;
  if (base < 0) throw new ReceiptError('invalid_item');
  const name = item.isReward ? `${text(item.name, 'Artikel')} (Prämie)` : text(item.name, 'Artikel');
  const menu = item.isMenu || options.some(o => o.included !== null);

  const lines: ReceiptLine[] = [];
  const line = (kind: ReceiptLineKind, lineName: string, unitCents: number, taxRate: number, productId: string | null): ReceiptLine => {
    const l: ReceiptLine = { kind, name: lineName.slice(0, 150), quantity, unitCents, taxRate, productId, discountCents: 0 };
    lines.push(l);
    return l;
  };
  // An option line under its parent; a free option is no line, a negative surcharge is listed at 0 € and taken off
  // the parent line.
  const optionLine = (o: typeof options[number], parent: ReceiptLine) => {
    if (o.delta === 0) return;
    if (o.delta > 0) { line('option', o.name, o.delta, o.rate, o.productId); return; }
    if (bp(o.rate) !== bp(parent.taxRate)) throw new ReceiptError('negative_option');
    line('option', o.name, 0, o.rate, o.productId);
    parent.discountCents += -o.delta * quantity;
  };

  if (menu) {
    const header = line('menu', name, base, rate, item.productId);
    const components = options.filter(o => o.parentId === null);
    const known = new Set(components.map(c => c.id).filter(Boolean));
    if (options.some(o => o.parentId !== null && !known.has(o.parentId))) throw new ReceiptError('invalid_item');
    for (const component of components) {
      const share = (component.included ?? 0) + component.delta;
      if (share < 0) throw new ReceiptError('invalid_item');
      const componentLine = line('component', component.name, share, component.rate, component.productId);
      for (const o of options.filter(x => x.parentId !== null && x.parentId === component.id)) optionLine(o, componentLine);
    }
    if (header.discountCents > header.unitCents * quantity) throw new ReceiptError('invalid_item');
  } else {
    const product = line(item.isReward ? 'reward' : 'product', name, base, rate, item.productId);
    for (const o of options) optionLine(o, product);
  }
  if (lines.some(l => l.discountCents > l.unitCents * l.quantity)) throw new ReceiptError('negative_option');
  return lines;
}
