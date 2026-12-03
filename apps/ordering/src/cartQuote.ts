// The server's price of the cart (quote_cart_v1, migration 202610231002, docs/PREISBERECHNUNG.md). The database
// prices the cart with the same function the order RPC uses (price_cart), so the cart, the checkout and the account
// page show the line totals, discounts, delivery fee, total and VAT the order will get. The shop only adds up its own
// line prices while no quote for the current cart is there; it never computes VAT or discounts itself. Promotions and
// coupons: migration 202610231501, buy X get Y and free products with a choice: 202610241301, docs/AKTIONEN_COUPONS.md.
// Pfand (migration 202611032301, docs/PFAND.md): depositCents of the quote, its own row "Pfand" above the total.
import { depositCents, parseVatBreakdown, type VatBreakdown } from '@koefteman/orders/vat';
import { LOYALTY_ACCOUNT_REQUIRED, LOYALTY_REWARD_UNAVAILABLE, orderItem } from './loyalty';

type Line = Parameters<typeof orderItem>[0];
type Rpc = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };

// What the price depends on besides the lines (cart_context). The cart drawer sends none (pickup). rewardChoices: the
// product the customer chose per free-product promotion ({promotion id: product id}).
export type RewardChoices = Record<string, string>;
export type QuoteContext = { orderType?: 'pickup' | 'delivery'; postalCode?: string; couponCode?: string; rewardChoices?: RewardChoices };
export type QuoteDelivery = { zoneName: string; feeCents: number; minimumOrderCents: number };
// code: price_cart's name for the refusal (product_unavailable, option_*, loyalty_*, delivery_*, cart_empty,
// tenant_unavailable); lineIndex: the refused line; missingCents: the gap to a delivery minimum.
export type QuoteError = { code: string; message: string; lineIndex: number | null; missingCents: number | null };
// A discount the cart gets: an automatic promotion or the coupon, with what it takes off the goods and the delivery fee.
export type QuoteDiscount = { label: string; code: string | null; discountCents: number; deliveryDiscountCents: number };
// The coupon code sent: applied, or the reason it does not apply (unknown, expired, min_order with missingCents, ...).
export type QuoteCoupon = { code: string; applied: boolean; reason: string | null; missingCents: number | null; label: string | null };
// A reward the cart can get by adding or choosing a product (price_cart's rewards): a buy-X-get-Y promotion whose
// reward piece is missing ("Pommes gratis dazunehmen?") or a free product to choose ("Getränk nach Wahl").
// missingQuantity: pieces still to add; chosenProductId: the choice the server took; products: what may be chosen,
// cheapest first (needsOptions: added through the product window).
export type RewardProduct = { productId: string; productName: string; priceCents: number; needsOptions: boolean };
export type QuoteReward = {
  promotionId: string; type: 'buy_x_get_y' | 'free_product'; label: string; code: string | null; percent: number; missingQuantity: number;
  chosenProductId: string | null; applied: boolean; products: RewardProduct[];
};
// A promotion the cart does not get and why (same reasons as the coupon); min_order with missingCents is the gap the shop
// shows as "Noch 3,50 € bis ..." (offers.ts).
export type QuoteNotApplied = { promotionId: string | null; source: 'automatic' | 'coupon'; label: string; reason: string; missingCents: number | null };
export type CartQuote = {
  ok: boolean; lineTotals: number[]; subtotalCents: number; discountCents: number; discounts: QuoteDiscount[]; delivery: QuoteDelivery | null;
  // depositCents: the Pfand of the cart (in totalCents, never discounted); 0 without one.
  deliveryFeeCents: number; deliveryDiscountCents: number; depositCents: number; totalCents: number | null; vatBreakdown: VatBreakdown | null;
  coupon: QuoteCoupon | null; notApplied: QuoteNotApplied[]; rewards: QuoteReward[]; error: QuoteError | null;
};

const cents = (v: unknown): v is number => Number.isInteger(v);
const text = (v: unknown) => (typeof v === 'string' ? v : '');

export function quoteContext(orderType: 'pickup' | 'delivery', postalCode = '', couponCode = '', rewardChoices: RewardChoices = {}): QuoteContext {
  const context: QuoteContext = orderType === 'delivery' && postalCode.trim() ? { orderType, postalCode } : { orderType };
  const withCode = couponCode.trim() ? { ...context, couponCode: couponCode.trim() } : context;
  return Object.keys(rewardChoices).length ? { ...withCode, rewardChoices } : withCode;
}

// The items the quote prices: exactly what the order sends.
export function quoteItems(cart: readonly Line[]) { return cart.map(orderItem); }

// quote_cart_v1's answer, or null when it is not one (rate limited, malformed).
export function parseCartQuote(raw: unknown): CartQuote | null {
  const q = raw as any;
  if (!q || typeof q.ok !== 'boolean' || !Array.isArray(q.lines) || !cents(q.subtotalCents)) return null;
  const lineTotals = q.lines.map((l: any) => l?.lineTotalCents);
  if (!lineTotals.every(cents)) return null;
  const d = q.delivery;
  const delivery = d && cents(d.feeCents) && cents(d.minimumOrderCents) ? { zoneName: text(d.zoneName), feeCents: d.feeCents, minimumOrderCents: d.minimumOrderCents } : null;
  const e = q.error;
  const error = q.ok ? null : { code: text(e?.code), message: text(e?.message), lineIndex: cents(e?.lineIndex) ? e.lineIndex : null, missingCents: cents(e?.missingCents) ? e.missingCents : null };
  if (q.ok && (!cents(q.totalCents) || !cents(q.deliveryFeeCents) || !cents(q.discountCents))) return null;
  const discounts: QuoteDiscount[] = q.ok && Array.isArray(q.discounts) ? q.discounts
    .filter((x: any) => cents(x?.discountCents) && cents(x?.deliveryDiscountCents))
    .map((x: any) => ({ label: text(x.label), code: typeof x.code === 'string' ? x.code : null, discountCents: x.discountCents, deliveryDiscountCents: x.deliveryDiscountCents })) : [];
  const c = q.ok ? q.coupon : null;
  const coupon = c && typeof c.code === 'string' ? { code: c.code, applied: c.applied === true, reason: typeof c.reason === 'string' ? c.reason : null,
    missingCents: cents(c.missingCents) ? c.missingCents : null, label: typeof c.label === 'string' ? c.label : null } : null;
  const rewards: QuoteReward[] = q.ok && Array.isArray(q.rewards) ? q.rewards
    .filter((r: any) => typeof r?.promotionId === 'string' && (r.type === 'buy_x_get_y' || r.type === 'free_product') && Array.isArray(r.products))
    .map((r: any) => ({
      promotionId: r.promotionId, type: r.type, label: text(r.label), code: typeof r.code === 'string' ? r.code : null,
      percent: typeof r.percent === 'number' ? r.percent : Number(r.percent) || 100, missingQuantity: cents(r.missingQuantity) ? r.missingQuantity : 0,
      chosenProductId: typeof r.chosenProductId === 'string' ? r.chosenProductId : null, applied: r.applied === true,
      products: r.products.filter((x: any) => typeof x?.productId === 'string' && cents(x.priceCents))
        .map((x: any) => ({ productId: x.productId, productName: text(x.productName), priceCents: x.priceCents, needsOptions: x.needsOptions === true })),
    })) : [];
  const notApplied: QuoteNotApplied[] = q.ok && Array.isArray(q.notApplied) ? q.notApplied
    .filter((x: any) => (x?.source === 'automatic' || x?.source === 'coupon') && typeof x.label === 'string' && typeof x.reason === 'string')
    .map((x: any) => ({ promotionId: typeof x.promotionId === 'string' ? x.promotionId : null, source: x.source, label: x.label, reason: x.reason, missingCents: cents(x.missingCents) ? x.missingCents : null })) : [];
  return {
    ok: q.ok, lineTotals, subtotalCents: q.subtotalCents, discountCents: q.ok ? q.discountCents : 0, discounts, delivery,
    deliveryFeeCents: q.ok ? q.deliveryFeeCents : delivery?.feeCents ?? 0, deliveryDiscountCents: q.ok && cents(q.deliveryDiscountCents) ? q.deliveryDiscountCents : 0,
    depositCents: q.ok ? depositCents(q.depositCents) : 0,
    totalCents: q.ok ? q.totalCents : null, vatBreakdown: q.ok ? parseVatBreakdown(q.vatBreakdown) : null, coupon, notApplied, rewards, error,
  };
}

// null when the quote cannot be had (offline, rate limited, an error of the API); the shop then shows its own sum.
export async function loadCartQuote(db: Rpc, tenantId: string, cart: readonly Line[], context: QuoteContext = {}): Promise<CartQuote | null> {
  try {
    const { data, error } = await db.rpc('quote_cart_v1', { p_tenant_id: tenantId, p_context: context, p_items: quoteItems(cart) });
    return error ? null : parseCartQuote(data);
  } catch { return null; }
}

// The shop's own Pfand of the cart while no quote is there: the products' deposits times their quantities (the deposit
// of an option's or a menu component's product comes with the quote).
export function ownDeposit(cart: readonly { quantity: number; product: { deposit_cents?: number | null } }[]) {
  return cart.reduce((sum, line) => sum + depositCents(line.product?.deposit_cents) * line.quantity, 0);
}
// The Pfand row of the cart: the quote's when it is there, else the shop's own.
export const cartDeposit = (quote: CartQuote | null, own: number) => (quote?.ok ? quote.depositCents : own);

// A discount's row above the total, as the checkout and the account's order list show it.
export const discountLabel = (d: { label: string; code: string | null }) => `${d.code ? `Gutschein ${d.code} · ` : ''}${d.label}`;

// The discounts of a placed order (list_customer_orders_v1: public.order_discounts), malformed rows left out.
export function orderDiscounts(raw: unknown): { label: string; code: string | null; discountCents: number }[] {
  return Array.isArray(raw) ? raw.filter((x: any) => cents(x?.discountCents) && typeof x.label === 'string')
    .map((x: any) => ({ label: x.label, code: typeof x.code === 'string' ? x.code : null, discountCents: x.discountCents })) : [];
}

// The amount of a cart line: the quote's when it priced all lineCount lines, else the shop's own.
export function lineAmount(quote: CartQuote | null, lineCount: number, index: number, ownCents: number) {
  return quote && quote.lineTotals.length === lineCount ? quote.lineTotals[index] : ownCents;
}

const money = (value: number, currency: string) => new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(value / 100);

export const DELIVERY_UNAVAILABLE = 'Lieferung ist aktuell nicht verfügbar.';
const DELIVERY_OUTSIDE_AREA = 'An diese Postleitzahl liefern wir aktuell nicht.';

// German text for a refusal the customer can act on, or null (no address yet, empty cart).
export function quoteProblem(quote: CartQuote | null, currency: string): string | null {
  const e = quote?.error;
  if (!e) return null;
  if (e.code === 'product_unavailable') return 'Ein Produkt im Warenkorb ist nicht mehr verfügbar. Bitte entferne es.';
  if (e.code.startsWith('option_')) return 'Die Auswahl einer Position passt nicht mehr. Bitte bearbeite sie im Warenkorb.';
  if (e.code === 'loyalty_account_required') return LOYALTY_ACCOUNT_REQUIRED;
  if (e.code === 'loyalty_reward_unavailable') return LOYALTY_REWARD_UNAVAILABLE;
  if (e.code === 'delivery_unavailable') return DELIVERY_UNAVAILABLE;
  if (e.code === 'delivery_outside_area') return DELIVERY_OUTSIDE_AREA;
  if (e.code === 'delivery_minimum_not_reached' && quote?.delivery && e.missingCents !== null)
    return `Der Mindestbestellwert für dieses Liefergebiet beträgt ${money(quote.delivery.minimumOrderCents, currency)}. Es fehlen noch ${money(e.missingCents, currency)}.`;
  if (e.code === 'tenant_unavailable') return 'Dieses Restaurant nimmt gerade keine Bestellungen an.';
  return null;
}

// German text for the order RPC's delivery refusals (price_cart's messages, raised without a hint), or null. The shop
// checks these with the quote first; this covers an order sent while no quote was there.
export function deliveryOrderError(error: unknown): string | null {
  const message = (error as { message?: string } | null)?.message;
  if (message === 'Delivery is currently unavailable') return DELIVERY_UNAVAILABLE;
  if (message === 'Delivery address is outside the delivery area') return DELIVERY_OUTSIDE_AREA;
  if (message === 'Minimum order value for delivery is not reached') return 'Der Mindestbestellwert für dieses Liefergebiet ist noch nicht erreicht.';
  return null;
}

// needs_account: the code is only for signed-in customers (a coupon "nur mit Kundenkonto", or one for new customers);
// the cart and the checkout show a way to sign in or register under it (couponNeedsSignIn).
export const COUPON_SIGN_IN_TEXT = 'Bitte melde dich an, um diesen Code zu nutzen.';
export const couponNeedsSignIn = (coupon: QuoteCoupon | null) => Boolean(coupon && !coupon.applied && coupon.reason === 'needs_account');

// German text for why a coupon code does not apply (price_cart's reasons; the order RPC raises them as hint
// coupon_<reason>, not_new_customer and usage_limit_customer both as coupon_not_available; reward_review: the account
// waits in the restaurant's Prüfliste, docs/BETRUGSSIGNALE.md), or null. not_combinable: a better promotion won; the order is still placed, with that one.
export function couponReasonText(reason: string | null, missingCents: number | null, currency: string): string | null {
  switch (reason) {
    case 'unknown': return 'Diesen Gutscheincode kennen wir nicht.';
    case 'not_started': return 'Dieser Gutschein gilt noch nicht.';
    case 'expired': return 'Dieser Gutschein ist abgelaufen.';
    case 'order_type': return 'Dieser Gutschein gilt nicht für diese Bestellart.';
    case 'needs_account': return COUPON_SIGN_IN_TEXT;
    case 'needs_verified_phone': return 'Dieser Gutschein gilt nur mit bestätigter Handynummer. Bestätige sie unter Mein Konto → Daten.';
    case 'not_new_customer': return 'Dieser Gutschein gilt nur für die erste Bestellung.';
    case 'reward_review': return 'Dein Kundenkonto wird vom Restaurant noch geprüft; bis dahin gilt dieser Gutschein nicht.';
    case 'usage_limit': return 'Dieser Gutschein ist bereits aufgebraucht.';
    case 'usage_limit_customer': return 'Du hast diesen Gutschein bereits eingelöst.';
    case 'not_available': return 'Dieser Gutschein kann für diese Bestellung nicht eingelöst werden.';
    case 'no_eligible_items': return 'Dieser Gutschein gilt für keinen Artikel im Warenkorb.';
    case 'min_order': return missingCents !== null ? `Für diesen Gutschein fehlen noch ${money(missingCents, currency)} Bestellwert.` : 'Der Mindestbestellwert für diesen Gutschein ist noch nicht erreicht.';
    case 'no_delivery_fee': return 'Dieser Gutschein gilt nur für Lieferungen mit Liefergebühr.';
    case 'not_combinable': return 'Eine bessere Aktion ist schon aktiv; der Gutschein lässt sich nicht mit ihr kombinieren.';
    case 'no_discount': return 'Mit diesem Gutschein gibt es hier nichts mehr zu sparen.';
    case 'needs_more_items': return 'Für diesen Gutschein fehlen noch Artikel im Warenkorb.';
    case 'reward_missing': return 'Für diesen Gutschein fehlt noch der Prämienartikel im Warenkorb.';
    default: return reason ? 'Dieser Gutschein kann nicht eingelöst werden.' : null;
  }
}

// What a reward offers: "gratis" or "50 % günstiger".
const rewardBenefit = (percent: number) => (percent >= 100 ? 'gratis' : `${percent.toLocaleString('de-DE')} % günstiger`);

// A reward whose pieces are in the cart but that does not apply: another promotion won, or took the pieces.
export const rewardSetAside = (reward: QuoteReward) => reward.missingQuantity <= 0 && !reward.applied;

// The question above a reward's products: one product to add ("Pommes gratis dazunehmen?"), several to choose from,
// or the choice already made (a free product the customer may still change).
export function rewardPrompt(reward: QuoteReward): string {
  const benefit = rewardBenefit(reward.percent);
  if (reward.missingQuantity <= 0) return `${benefit[0].toUpperCase()}${benefit.slice(1)} dabei – du kannst noch wechseln:`;
  if (reward.products.length === 1) return `${reward.products[0].productName} ${benefit} dazunehmen?`;
  return `${benefit[0].toUpperCase()}${benefit.slice(1)} dazu – wähle aus:`;
}

// The note under the coupon field: applied (with the promotion's label) or why not. In the cart (pickup) a code for
// delivery only says so instead of "not for this order type".
export function couponNote(coupon: QuoteCoupon | null, currency: string, inCart = false): string | null {
  if (!coupon) return null;
  if (coupon.applied) return `Gutschein ${coupon.code} eingelöst${coupon.label ? `: ${coupon.label}` : ''}.`;
  if (inCart && coupon.reason === 'order_type') return 'Dieser Gutschein gilt nur bei Lieferung; die Bestellart wählst du an der Kasse.';
  return couponReasonText(coupon.reason, coupon.missingCents, currency);
}

// Whether the coupon of the quote refuses the order (any reason but not_combinable: then the better promotion counts).
export function couponBlocksOrder(coupon: QuoteCoupon | null) {
  return Boolean(coupon && !coupon.applied && coupon.reason && coupon.reason !== 'not_combinable');
}

// The order RPC refused because the order would cost more than the total the shop showed (expectedTotalCents in the
// order context): null for any other answer, else the order's total (details) when it came with it. The shop asks for
// a fresh quote, shows that total and the customer confirms it by ordering again.
export function priceChangedTotal(error: unknown): { totalCents: number | null } | null {
  const e = error as { hint?: string; details?: unknown } | null;
  if (e?.hint !== 'price_changed') return null;
  const totalCents = typeof e.details === 'string' && /^\d+$/.test(e.details) ? Number(e.details) : null;
  return { totalCents };
}
export function priceChangedText(totalCents: number | null, currency: string) {
  return totalCents === null ? 'Der Preis deiner Bestellung hat sich geändert. Bitte prüfe den Gesamtbetrag und bestelle erneut.'
    : `Der Preis deiner Bestellung hat sich geändert: Gesamt jetzt ${money(totalCents, currency)}. Bitte prüfe ihn und bestelle erneut.`;
}

// German text for the order RPC's coupon refusal (hint coupon_<reason>), or null.
export function couponOrderError(error: unknown, currency: string): string | null {
  const hint = (error as { hint?: string } | null)?.hint;
  return typeof hint === 'string' && hint.startsWith('coupon_') ? couponReasonText(hint.slice('coupon_'.length), null, currency) : null;
}
