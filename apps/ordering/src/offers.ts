// Offers in the shop (plan B4, docs/AKTIONEN_COUPONS.md "Angebote im Shop (B4)"): the carousel on the start page, the page
// "Angebote" and the countdown read the restaurant's running automatic promotions (get_storefront_promotions_v1,
// migrations 202610231901 and 202610241301). The shop only words the rules the server sent; what a cart gets and the gap to the next
// minimum order come from the quote (quote_cart_v1, cartQuote.ts), never from the shop's own sums.
import type { CartQuote } from './cartQuote';

type Rpc = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };

export type OfferTarget = { kind: 'category' | 'product'; name: string };
// buy_x_get_y: buy buyQuantity of includes, get getQuantity of rewards (none: of includes) rewardPercent off; free_product:
// getQuantity of rewards from minOrderCents. includes and excludes are what the rule applies to (what is bought).
export type StorefrontOffer = {
  id: string; label: string; type: 'percent_off' | 'amount_off' | 'free_delivery' | 'buy_x_get_y' | 'free_product'; percent: number | null; amountCents: number | null;
  minOrderCents: number; startsAt: number | null; endsAt: number | null; orderTypes: ('pickup' | 'delivery')[]; newCustomersOnly: boolean;
  bundleRule: 'exclude' | 'include' | 'only'; includes: OfferTarget[]; excludes: OfferTarget[];
  buyQuantity: number | null; getQuantity: number | null; rewardPercent: number | null; repeatable: boolean; rewards: OfferTarget[];
};
// clockOffsetMs: the server's time minus the device's when the offers came, so countdowns follow the server's clock.
export type StorefrontOffers = { offers: StorefrontOffer[]; clockOffsetMs: number };

export const OFFERS_HASH = '#angebote';
const TYPES = ['percent_off', 'amount_off', 'free_delivery', 'buy_x_get_y', 'free_product'];
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;
const rewardPercent = (v: unknown) => { const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN; return Number.isFinite(n) && n > 0 && n <= 100 ? n : null; };
const cents = (v: unknown): v is number => Number.isInteger(v);
const time = (v: unknown) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
const targets = (v: unknown): OfferTarget[] => Array.isArray(v) ? v.filter((t: any) => (t?.kind === 'category' || t?.kind === 'product') && typeof t.name === 'string' && t.name.trim())
  .map((t: any) => ({ kind: t.kind, name: t.name })) : [];

// get_storefront_promotions_v1's answer; malformed offers are left out.
export function parseStorefrontOffers(raw: unknown, deviceNow = Date.now()): StorefrontOffers {
  const r = raw as any;
  const serverNow = time(r?.now);
  const offers = Array.isArray(r?.promotions) ? r.promotions.filter((o: any) => typeof o?.id === 'string' && typeof o.label === 'string' && o.label.trim()
      && TYPES.includes(o.type) && cents(o.minOrderCents)
      && (o.type !== 'percent_off' || (typeof o.percent === 'number' && o.percent > 0)) && (o.type !== 'amount_off' || cents(o.amountCents))
      && (o.type !== 'buy_x_get_y' || count(o.buyQuantity)) && (!['buy_x_get_y', 'free_product'].includes(o.type) || (count(o.getQuantity) && rewardPercent(o.rewardPercent) !== null)))
    .map((o: any): StorefrontOffer => ({
      id: o.id, label: o.label, type: o.type, percent: o.type === 'percent_off' ? o.percent : null, amountCents: o.type === 'amount_off' ? o.amountCents : null,
      minOrderCents: o.minOrderCents, startsAt: time(o.startsAt), endsAt: time(o.endsAt),
      orderTypes: Array.isArray(o.orderTypes) ? o.orderTypes.filter((t: unknown) => t === 'pickup' || t === 'delivery') : [],
      newCustomersOnly: o.newCustomersOnly === true, bundleRule: o.bundleRule === 'include' || o.bundleRule === 'only' ? o.bundleRule : 'exclude',
      includes: targets(o.includes), excludes: targets(o.excludes),
      buyQuantity: o.type === 'buy_x_get_y' ? o.buyQuantity : null, getQuantity: count(o.getQuantity) ? o.getQuantity : null,
      rewardPercent: rewardPercent(o.rewardPercent), repeatable: o.type === 'buy_x_get_y' && o.repeatable === true, rewards: targets(o.rewards),
    })) : [];
  return { offers, clockOffsetMs: serverNow === null ? 0 : serverNow - deviceNow };
}

// No offers when they cannot be had (offline, an error of the API): the shop then simply shows none.
export async function loadStorefrontOffers(db: Rpc, tenantId: string): Promise<StorefrontOffers> {
  try {
    const { data, error } = await db.rpc('get_storefront_promotions_v1', { p_tenant_id: tenantId });
    return error ? { offers: [], clockOffsetMs: 0 } : parseStorefrontOffers(data);
  } catch { return { offers: [], clockOffsetMs: 0 }; }
}

// The offers still running at now (server time): one that ends while the page is open leaves it.
export function runningOffers(offers: readonly StorefrontOffer[], now: number) {
  return offers.filter(o => (o.startsAt === null || o.startsAt <= now) && (o.endsAt === null || o.endsAt > now));
}

const money = (value: number, currency: string) => new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(value / 100);
const percentText = (p: number) => `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }).format(p)} %`;
const names = (list: OfferTarget[]) => list.map(t => t.name).join(', ');

const free = (percent: number | null) => (percent === null || percent >= 100 ? 'gratis' : `${percentText(percent)} günstiger`);
// The offer's value in big letters: "10 %", "3,00 €", "Gratis-Lieferung", "1 + 1 gratis", "2 + 1 50 % günstiger",
// "Gratis dazu".
export function offerValueText(offer: StorefrontOffer, currency: string) {
  if (offer.type === 'percent_off') return `−${percentText(offer.percent ?? 0)}`;
  if (offer.type === 'amount_off') return `−${money(offer.amountCents ?? 0, currency)}`;
  if (offer.type === 'buy_x_get_y') return `${offer.buyQuantity ?? 1} + ${offer.getQuantity ?? 1} ${free(offer.rewardPercent)}`;
  if (offer.type === 'free_product') return offer.rewardPercent === null || offer.rewardPercent >= 100 ? 'Gratis dazu' : `−${percentText(offer.rewardPercent)} dazu`;
  return 'Gratis-Lieferung';
}

// The offer's conditions, one short line each, as the restaurant set them.
export function offerConditions(offer: StorefrontOffer, currency: string): string[] {
  const lines: string[] = [];
  if (offer.type === 'buy_x_get_y') {
    lines.push(`Beim Kauf von ${offer.buyQuantity ?? 1}× ${offer.includes.length ? names(offer.includes) : 'einem Produkt'}`);
    lines.push(`${offer.getQuantity ?? 1}× ${offer.rewards.length ? names(offer.rewards) : 'davon'} ${free(offer.rewardPercent)}, das günstigste Stück`);
    if (offer.repeatable) lines.push('Gilt mehrfach je vollem Satz');
  }
  if (offer.type === 'free_product') lines.push(`${offer.getQuantity ?? 1}× ${offer.rewards.length ? names(offer.rewards) : 'ein Produkt'} nach Wahl ${free(offer.rewardPercent)}`);
  if (offer.type !== 'free_delivery') {
    if (offer.includes.length && offer.type !== 'buy_x_get_y') lines.push(`Auf ${names(offer.includes)}`);
    if (offer.excludes.length) lines.push(`Außer ${names(offer.excludes)}`);
    if (offer.bundleRule === 'only') lines.push('Nur auf Menüs');
    else if (offer.bundleRule === 'exclude') lines.push('Menüs ausgenommen');
  }
  if (offer.minOrderCents > 0) lines.push(`Ab ${money(offer.minOrderCents, currency)} Bestellwert`);
  if (offer.orderTypes.length === 1) lines.push(offer.orderTypes[0] === 'delivery' ? 'Nur bei Lieferung' : 'Nur bei Abholung');
  if (offer.newCustomersOnly) lines.push('Für Neukunden mit Kundenkonto');
  return lines;
}

const two = (n: number) => String(n).padStart(2, '0');
// The countdown of a time-limited offer: "Endet in 3 Tagen", "Endet morgen", then "Noch 05:12:09"; null without an end
// or once it is over.
export function countdownText(endsAt: number | null, now: number): string | null {
  if (endsAt === null || endsAt <= now) return null;
  const seconds = Math.floor((endsAt - now) / 1000);
  const days = Math.floor(seconds / 86400);
  if (days >= 2) return `Endet in ${days} Tagen`;
  if (days === 1) return 'Endet in 1 Tag';
  return `Noch ${two(Math.floor(seconds / 3600))}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`;
}

// The automatic promotion the cart is closest to: the smallest gap the quote names (notApplied, reason min_order).
export function nextThreshold(quote: CartQuote | null, offers: readonly StorefrontOffer[]): { label: string; missingCents: number } | null {
  if (!quote?.ok) return null;
  const freeDelivery = new Set(offers.filter(o => o.type === 'free_delivery').map(o => o.id));
  const gaps = quote.notApplied.filter(n => n.source === 'automatic' && n.reason === 'min_order' && n.missingCents !== null && n.missingCents > 0
    && !(quote.deliveryFeeCents === 0 && n.promotionId !== null && freeDelivery.has(n.promotionId)));
  if (!gaps.length) return null;
  const best = gaps.reduce((a, b) => (b.missingCents! < a.missingCents! ? b : a));
  return { label: best.label, missingCents: best.missingCents! };
}

export function thresholdText(threshold: { label: string; missingCents: number }, currency: string) {
  return `Noch ${money(threshold.missingCents, currency)} bis ${threshold.label}`;
}
