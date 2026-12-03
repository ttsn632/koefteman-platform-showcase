// Stamp-card loyalty in the shop (migrations 202610192131 and 202610300401, docs/TREUEPROGRAMM.md). The database counts
// the stamps and decides every redemption inside the order RPC; these helpers only show the progress and the card's
// rules, preview what the cart adds, put the reward line into the cart and translate the RPC's refusals. A reward
// line is the reward product (or one of the further rewards to choose from) with `reward` set; the order sends it with
// stamp_card_id, the base price is waived and chosen options are charged.
import { distinctLabels, formatEuro, productLabels } from '@koefteman/database/product-labels';

type CardProduct = { id: string; name: string; categoryName: string | null; priceCents: number | null };
type RewardProduct = CardProduct & { available: boolean };
export type OrderType = 'pickup' | 'delivery';
export type PaymentMethod = 'cash' | 'stripe' | 'paypal';
export type CardCategory = { id: string; name: string; exclude: boolean };
export type LoyaltyCard = {
  id: string; name: string; description: string | null; stampsRequired: number; stamps: number; rewardAvailable: boolean;
  rewardProduct: RewardProduct; rewardProducts: RewardProduct[]; qualifyingProducts: CardProduct[]; qualifyingCategories: CardCategory[];
  countUnit: 'item' | 'order'; allProducts: boolean; orderTypes: OrderType[] | null; paymentMethods: PaymentMethod[] | null;
  minOrderCents: number | null; oneOrderPerDay: boolean; timeFrom: string | null; timeUntil: string | null;
};
// categoryParents: parent per category id, loaded when a card names categories (subcategories count with their parent).
export type LoyaltyStatus = { signedIn: boolean; cards: LoyaltyCard[]; termsText: string | null; categoryParents?: Record<string, string | null> };
export type LoyaltyReward = { cardId: string; cardName: string };
type Line = { product: { id: string; category_id?: string | null }; quantity: number; options: { id: string }[]; component_options?: { id: string }[][]; preparation_note?: string; reward?: LoyaltyReward | null };
type Rpc = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>; from?: (table: string) => any };

export const LOYALTY_ACCOUNT_REQUIRED = 'Prämien gibt es nur mit Kundenkonto. Bitte logge dich ein oder entferne die Prämie aus dem Warenkorb.';
export const LOYALTY_REWARD_UNAVAILABLE = 'Diese Prämie ist nicht mehr verfügbar. Bitte entferne sie aus dem Warenkorb.';
export const ZERO_TOTAL_ONLINE = 'Eine Bestellung ohne Betrag kann nicht online bezahlt werden. Bitte wähle Barzahlung.';
export const ZERO_TOTAL_ONLINE_GUEST = 'Eine Bestellung ohne Betrag kann nicht online bezahlt werden. Barzahlung gibt es nur für registrierte Kunden – bitte einloggen oder Kundenkonto erstellen.';
export const zeroTotalOnlineMessage = (signedIn: boolean) => signedIn ? ZERO_TOTAL_ONLINE : ZERO_TOTAL_ONLINE_GUEST;
// "Gratis" only with what still costs (UWG, Anhang zu § 3 Abs. 3): paid extras and the delivery fee.
export const FREE_TERMS = 'Extras und Liefergebühr wie üblich';
export const COUNTING_NOTE = 'Es zählen nur abgeschlossene Bestellungen (abgeholt oder geliefert), die du eingeloggt mit deinem Kundenkonto über die Webseite aufgibst. Bestellungen an der Theke oder am Telefon zählen nicht.';
export const GUEST_HINT = 'Stempel sammelst du nur mit Kundenkonto: Es zählen nur Bestellungen, die du eingeloggt über die Webseite aufgibst.';
export const LOYALTY_TERMS_PATH = '/treueprogramm';

const ORDER_TYPES: OrderType[] = ['pickup', 'delivery'];
const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'stripe', 'paypal'];
const PAYMENT_LABELS: Record<PaymentMethod, string> = { cash: 'Barzahlung', stripe: 'Kartenzahlung online', paypal: 'PayPal' };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const count = (value: unknown) => (Number.isInteger(value) ? value as number : 0);
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const optionalText = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const details = (raw: any) => ({ categoryName: typeof raw.categoryName === 'string' ? raw.categoryName : null, priceCents: Number.isInteger(raw.priceCents) ? raw.priceCents : null });
const product = (raw: any): CardProduct => ({ id: raw.id, name: text(raw.name), ...details(raw) });
const rewardProduct = (raw: any): RewardProduct => ({ ...product(raw), available: raw.available === true });
const hasId = (raw: any) => typeof raw?.id === 'string';
// A filter list: null (no restriction) unless it names known values.
function filter<T extends string>(raw: unknown, known: T[]): T[] | null {
  const values = Array.isArray(raw) ? known.filter(value => raw.includes(value)) : [];
  return values.length ? values : null;
}
function card(raw: any): LoyaltyCard | null {
  if (!raw || typeof raw.id !== 'string' || !hasId(raw.rewardProduct)) return null;
  const reward = rewardProduct(raw.rewardProduct);
  const choices = Array.isArray(raw.rewardProducts) ? raw.rewardProducts.filter(hasId).map(rewardProduct).filter((p: RewardProduct) => p.id !== reward.id) : [];
  return {
    id: raw.id, name: text(raw.name), description: optionalText(raw.description), stampsRequired: count(raw.stampsRequired), stamps: count(raw.stamps),
    rewardAvailable: raw.rewardAvailable === true, rewardProduct: reward, rewardProducts: [reward, ...choices],
    qualifyingProducts: Array.isArray(raw.qualifyingProducts) ? raw.qualifyingProducts.filter(hasId).map(product) : [],
    qualifyingCategories: Array.isArray(raw.qualifyingCategories) ? raw.qualifyingCategories.filter(hasId).map((c: any) => ({ id: c.id, name: text(c.name), exclude: c.exclude === true })) : [],
    countUnit: raw.countUnit === 'order' ? 'order' : 'item', allProducts: raw.allProducts === true,
    orderTypes: filter(raw.orderTypes, ORDER_TYPES), paymentMethods: filter(raw.paymentMethods, PAYMENT_METHODS),
    minOrderCents: Number.isInteger(raw.minOrderCents) && raw.minOrderCents > 0 ? raw.minOrderCents : null, oneOrderPerDay: raw.oneOrderPerDay === true,
    timeFrom: TIME.test(text(raw.timeFrom)) ? raw.timeFrom : null, timeUntil: TIME.test(text(raw.timeUntil)) ? raw.timeUntil : null,
  };
}

export function toLoyaltyStatus(raw: any): LoyaltyStatus {
  return { signedIn: raw?.signedIn === true, termsText: optionalText(raw?.termsText),
    cards: Array.isArray(raw?.cards) ? raw.cards.map(card).filter((c: LoyaltyCard | null): c is LoyaltyCard => c !== null) : [] };
}

// null when the status cannot be loaded; the shop then shows no loyalty block and orders work as before. When a card
// names categories, the shop's categories (with parent) are loaded too, for the cart preview; without them the
// preview matches a product's own category only.
export async function loadLoyaltyStatus(db: Rpc, tenantId: string): Promise<LoyaltyStatus | null> {
  try {
    const { data, error } = await db.rpc('get_loyalty_status_v1', { p_tenant_id: tenantId });
    if (error) return null;
    const status = toLoyaltyStatus(data);
    if (!db.from || !status.cards.some(c => c.qualifyingCategories.length)) return status;
    const categories = await db.from('categories').select('id, parent_id').eq('tenant_id', tenantId);
    if (categories?.error || !Array.isArray(categories?.data)) return status;
    return { ...status, categoryParents: Object.fromEntries(categories.data.filter(hasId).map((c: any) => [c.id, typeof c.parent_id === 'string' ? c.parent_id : null])) };
  } catch { return null; }
}

export function stampsShown(card: LoyaltyCard) { return Math.min(card.stamps, card.stampsRequired); }
export function progressLabel(card: LoyaltyCard) { return `${stampsShown(card)}/${card.stampsRequired}`; }
// What the card counts: "Stempel" (pieces) or orders, named after the only order type a card counts.
export function unitNoun(card: LoyaltyCard, n: number) {
  if (card.countUnit === 'item') return 'Stempel';
  const only = card.orderTypes?.length === 1 ? card.orderTypes[0] : null;
  const [one, many] = only === 'delivery' ? ['Lieferung', 'Lieferungen'] : only === 'pickup' ? ['Abholung', 'Abholungen'] : ['Bestellung', 'Bestellungen'];
  return n === 1 ? one : many;
}

// Names of the card's products: each once, and products sharing a name told apart by category, price or both (see productLabels).
function cardLabels(card: LoyaltyCard) { return productLabels([...card.qualifyingProducts, ...card.rewardProducts]); }
function orList(items: string[]) { return items.length > 1 ? `${items.slice(0, -1).join(', ')} oder ${items[items.length - 1]}` : items[0] ?? ''; }
export function rewardLabel(card: LoyaltyCard, productId = card.rewardProduct.id) {
  return cardLabels(card).get(productId) ?? card.rewardProducts.find(p => p.id === productId)?.name ?? card.rewardProduct.name;
}
// The reward as the rule names it: one product, or the choice ("Latte, Cappuccino oder Tee nach Wahl").
export function rewardChoiceLabel(card: LoyaltyCard) {
  const labels = distinctLabels(card.rewardProducts.map(p => p.id), cardLabels(card));
  return labels.length > 1 ? `${orList(labels)} nach Wahl` : labels[0];
}
// "10× Köfte im Brot = 1× Köfte im Brot gratis, Extras und Liefergebühr wie üblich"; order cards: "10 Lieferungen = …".
export function cardRule(card: LoyaltyCard) {
  const included = card.qualifyingCategories.filter(c => !c.exclude).map(c => `Kategorie ${c.name}`);
  const items = [...distinctLabels(card.qualifyingProducts.map(p => p.id), cardLabels(card)), ...included].join(', ');
  const earn = card.countUnit === 'order'
    ? `${card.stampsRequired} ${unitNoun(card, card.stampsRequired)}${card.allProducts || !items ? '' : ` mit ${items}`}`
    : `${card.stampsRequired}× ${card.allProducts ? 'beliebiges Produkt' : items || 'ausgewählte Produkte'}`;
  return `${earn} = 1× ${rewardChoiceLabel(card)} gratis, ${FREE_TERMS}`;
}

function orderTypeCondition(types: OrderType[]) { return types[0] === 'delivery' ? 'nur Lieferungen' : 'nur Abholungen'; }
function paymentCondition(methods: PaymentMethod[]) { return `nur mit ${orList(methods.map(m => PAYMENT_LABELS[m]))}`; }
function minOrderCondition(cents: number) { return `ab ${formatEuro(cents)} Warenwert`; }
// The time window in the restaurant's time zone; "bis" is exclusive, so "until 11:00" reads "vor 11:00 Uhr".
export function timeCondition(from: string | null, until: string | null) {
  if (from && until) return `nur Bestellungen ab ${from} und vor ${until} Uhr`;
  if (until) return `nur Bestellungen vor ${until} Uhr`;
  return from ? `nur Bestellungen ab ${from} Uhr` : null;
}
const ONE_PER_DAY = 'höchstens 1 Bestellung pro Tag zählt';
// Every condition of the card besides what counts and the reward (§ 6 Abs. 1 Nr. 3 DDG: conditions shown clearly).
export function cardConditions(card: LoyaltyCard): string[] {
  const excluded = card.qualifyingCategories.filter(c => c.exclude).map(c => c.name);
  return [
    excluded.length ? `nicht aus Kategorie ${excluded.join(', ')}` : null,
    card.orderTypes?.length === 1 ? orderTypeCondition(card.orderTypes) : null,
    card.paymentMethods ? paymentCondition(card.paymentMethods) : null,
    card.minOrderCents ? minOrderCondition(card.minOrderCents) : null,
    card.oneOrderPerDay ? ONE_PER_DAY : null,
    timeCondition(card.timeFrom, card.timeUntil),
  ].filter((c): c is string => c !== null);
}
// What is left, read together with the reward badge: "Noch 3 Lieferungen bis" + "1× Menü XXL gratis".
export function remainingLead(card: LoyaltyCard) {
  const left = card.stampsRequired - stampsShown(card);
  return left > 0 ? `Noch ${left} ${unitNoun(card, left)} bis` : 'Prämie bereit:';
}
export function rewardBadge(card: LoyaltyCard) { return `1× ${rewardChoiceLabel(card)} gratis`; }
// The progress ring's accessible name: "Köfte-Karte: 7 von 10 Stempeln".
export function progressAriaLabel(card: LoyaltyCard) {
  const noun = unitNoun(card, card.stampsRequired);
  return `${card.name}: ${stampsShown(card)} von ${card.stampsRequired} ${noun === 'Stempel' && card.stampsRequired !== 1 ? 'Stempeln' : noun}`;
}

export function isRewardLine(line: Pick<Line, 'reward'>) { return Boolean(line.reward?.cardId); }

// The card's rewards the customer can order now; orderable: the product is in the shop's catalogue.
export function rewardChoices(card: LoyaltyCard, orderable: (productId: string) => boolean = () => true) {
  return card.rewardProducts.filter(p => p.available && orderable(p.id));
}

// Cards whose reward the customer can put into the cart now: enough stamps, a reward to order and not yet in the cart.
export function redeemableCards(status: LoyaltyStatus | null, cart: Pick<Line, 'reward'>[], orderable?: (productId: string) => boolean) {
  if (!status?.signedIn) return [];
  const inCart = new Set(cart.map(line => line.reward?.cardId).filter(Boolean));
  return status.cards.filter(c => c.rewardAvailable && !inCart.has(c.id) && rewardChoices(c, orderable).length > 0);
}

// Whether a product earns stamps on the card, like loyalty_card_covers: every product, a product of the card or of an
// included category (or a subcategory of it), and never one of an excluded category.
export function cardCovers(card: LoyaltyCard, product: Line['product'], parents: Record<string, string | null> = {}) {
  const path: string[] = [];
  for (let id = product.category_id ?? null; id && path.length < 20 && !path.includes(id); id = parents[id] ?? null) path.push(id);
  const hit = (exclude: boolean) => card.qualifyingCategories.some(c => c.exclude === exclude && path.includes(c.id));
  return !hit(true) && (card.allProducts || card.qualifyingProducts.some(p => p.id === product.id) || hit(false));
}

// What is known about the order being placed: order type and payment method once chosen, the goods value before
// discounts, and the order time in the restaurant's time zone. Unknown values do not hold a card back.
export type OrderContext = { orderType?: OrderType | null; paymentMethod?: string | null; goodsCents?: number | null; now?: Date; timeZone?: string | null };
// "HH:MM" of the moment in the time zone (Europe/Berlin when unknown or invalid).
export function localTime(now: Date, timeZone?: string | null) {
  const format = (zone: string) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  try { return format(timeZone || 'Europe/Berlin'); } catch { return format('Europe/Berlin'); }
}
// The card's condition this order misses, or null.
export function orderBlocker(card: LoyaltyCard, order: OrderContext): string | null {
  if (order.orderType && card.orderTypes && !card.orderTypes.includes(order.orderType)) return orderTypeCondition(card.orderTypes);
  if (order.paymentMethod && card.paymentMethods && !card.paymentMethods.includes(order.paymentMethod as PaymentMethod)) return paymentCondition(card.paymentMethods);
  if (card.minOrderCents && Number.isFinite(order.goodsCents) && (order.goodsCents as number) < card.minOrderCents) return minOrderCondition(card.minOrderCents);
  if (order.now && (card.timeFrom || card.timeUntil)) {
    const time = localTime(order.now, order.timeZone);
    if ((card.timeFrom && time < card.timeFrom) || (card.timeUntil && time >= card.timeUntil)) return timeCondition(card.timeFrom, card.timeUntil);
  }
  return null;
}

// What this cart adds to the card once the order is completed: the qualifying pieces (reward lines earn none) or one
// order, and the condition that keeps it from counting. With one counted order per day, an earlier order of the same
// day can still take the place; the database decides.
export type CardPreview = { stamps: number; blockedBy: string | null };
export function cardPreview(card: LoyaltyCard, cart: Line[], order: OrderContext = {}, parents?: Record<string, string | null>): CardPreview {
  const pieces = cart.reduce((sum, line) => sum + (!isRewardLine(line) && cardCovers(card, line.product, parents) ? line.quantity : 0), 0);
  if (!pieces) return { stamps: 0, blockedBy: null };
  const blockedBy = orderBlocker(card, order);
  return blockedBy ? { stamps: 0, blockedBy } : { stamps: card.countUnit === 'order' ? 1 : pieces, blockedBy: null };
}
export function stampsFromCart(card: LoyaltyCard, cart: Line[], order: OrderContext = {}, parents?: Record<string, string | null>) {
  return cardPreview(card, cart, order, parents).stamps;
}
function completion(orderType?: OrderType | null) {
  return orderType === 'delivery' ? 'sobald sie geliefert ist' : orderType === 'pickup' ? 'sobald sie abgeholt ist' : 'sobald sie abgeholt oder geliefert ist';
}
// The line under a card in the cart and checkout.
export function previewText(card: LoyaltyCard, preview: CardPreview, orderType?: OrderType | null) {
  if (preview.blockedBy) return `Diese Bestellung zählt hier nicht: ${preview.blockedBy}.`;
  if (!preview.stamps) return null;
  return `Mit dieser Bestellung: +${preview.stamps} ${unitNoun(card, preview.stamps)}, ${completion(orderType)}${card.oneOrderPerDay ? ' (falls heute noch keine Bestellung gezählt hat)' : ''}.`;
}
// The order RPC's item for a cart line.
export function orderItem(line: Line) {
  return { product_id: line.product.id, quantity: isRewardLine(line) ? 1 : line.quantity, option_ids: line.options.map(option => option.id),
    ...(Array.isArray(line.component_options) ? { component_options: line.component_options.map(list => list.map(option => option.id)) } : {}),
    preparation_note: line.preparation_note?.trim() || null, ...(isRewardLine(line) ? { stamp_card_id: line.reward!.cardId } : {}) };
}

// German text for the order RPC's loyalty refusals, or null for any other error.
export function loyaltyOrderError(error: unknown, signedIn: boolean): string | null {
  const e = error as { hint?: string; message?: string } | null;
  if (!e) return null;
  if (e.hint === 'loyalty_account_required') return LOYALTY_ACCOUNT_REQUIRED;
  if (e.hint === 'loyalty_reward_unavailable') return LOYALTY_REWARD_UNAVAILABLE;
  if (e.hint === 'zero_total_online_payment') return zeroTotalOnlineMessage(signedIn);
  return null;
}
