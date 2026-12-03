// Client for the tenant-scoped, audited stamp-card RPCs (migrations 202610192131, 202610300401 stamp card 2.0,
// 202610300531 cost plan; docs/TREUEPROGRAMM.md). The admin UI uses exactly these calls, so an API or AI client with a
// member's JWT has the same capabilities.
import { distinctLabels, formatEuro, productLabels } from '@koefteman/database/product-labels';

export type CountUnit = 'item' | 'order';
export type OrderType = 'pickup' | 'delivery';
// The payment methods a website order can have (card is the counter's).
export type PaymentMethod = 'cash' | 'stripe' | 'paypal';
export type CardCategory = { categoryId: string; exclude: boolean };
export type StampCard = {
  id: string;
  name: string;
  description: string | null;
  countUnit: CountUnit;
  stampsRequired: number;
  rewardProductId: string;
  rewardChoiceProductIds: string[];
  allProducts: boolean;
  qualifyingProductIds: string[];
  qualifyingCategories: CardCategory[];
  // null = no restriction.
  orderTypes: OrderType[] | null;
  paymentMethods: PaymentMethod[] | null;
  minOrderCents: number | null;
  oneOrderPerDay: boolean;
  timeFrom: string | null;
  timeUntil: string | null;
  // Plan for the cost preview: counted units per month from customer accounts; null = no plan.
  plannedUnitsPerMonth: number | null;
  isActive: boolean;
  createdAt: string;
  redeemed: number;
};
export type LoyaltySettings = { plannedRedemptionRate: number; costBudgetPercent: number; termsText: string | null; plannedNetRevenueCents: number | null };
export const DEFAULT_LOYALTY_SETTINGS: LoyaltySettings = { plannedRedemptionRate: 0.8, costBudgetPercent: 2, termsText: null, plannedNetRevenueCents: null };
// Reminder for the restaurant only (the shop's /treueprogramm shows the texts without it): the draft privacy section,
// and the draft terms while the restaurant has no own terms, need a legal check before going live.
export function loyaltyDraftNotice(settings: Pick<LoyaltySettings, 'termsText'>) {
  const drafts = settings.termsText ? 'den Datenschutzabschnitt' : 'die Teilnahmebedingungen und den Datenschutzabschnitt';
  return `ENTWURF – vor dem Livegang rechtlich prüfen lassen. Unter /treueprogramm zeigt der Shop bei aktiver Karte ${drafts} als Entwurf; den Datenschutzabschnitt übernimmst du in deine Datenschutzerklärung.`;
}
// What the form edits; id null for a card that is not saved yet. Order types and payment methods are the ticked boxes
// (all ticked = no restriction); minimum value and plan are the texts of their inputs ('' = none).
export type StampCardForm = Omit<StampCard, 'id' | 'createdAt' | 'redeemed' | 'description' | 'orderTypes' | 'paymentMethods' | 'minOrderCents' | 'timeFrom' | 'timeUntil' | 'plannedUnitsPerMonth'> & {
  id: string | null; description: string; orderTypes: OrderType[]; paymentMethods: PaymentMethod[]; minOrderText: string;
  timeFrom: string; timeUntil: string; plannedUnitsText: string;
};
export type LoyaltyState = { cards: StampCard[]; canEdit: boolean; settings: LoyaltySettings };
// A catalogue product as the form loads it (categories is the embedded category).
export type CatalogProduct = { id: string; name: string; is_available: boolean; price_cents: number; selling_price_gross_cents: number | null; category_id?: string | null; categories?: { name: string } | null };
export type CatalogCategory = { id: string; name: string; parent_id: string | null; sort_order?: number };
const categoryName = (p: CatalogProduct) => p.categories?.name ?? null;
const grossCents = (p: CatalogProduct) => p.selling_price_gross_cents ?? p.price_cents;

export const ORDER_TYPES: readonly OrderType[] = ['pickup', 'delivery'];
export const PAYMENT_METHODS: readonly PaymentMethod[] = ['cash', 'stripe', 'paypal'];
export const ORDER_TYPE_LABELS: Record<OrderType, string> = { pickup: 'Abholung', delivery: 'Lieferung' };
export const PAYMENT_LABELS: Record<PaymentMethod, string> = { cash: 'bar', stripe: 'Karte online (Stripe)', paypal: 'PayPal' };

// Picker entry: name, category and price, so products with the same name can be told apart.
export function productPickerLabel(p: CatalogProduct) {
  return [p.name, categoryName(p), Number.isInteger(grossCents(p)) ? formatEuro(grossCents(p)) : ''].filter(Boolean).join(' · ') + (p.is_available ? '' : ' (nicht verfügbar)');
}

// "vor 11:00", "ab 11:00", "11:00–14:00" or null.
export function timeWindowText(from: string | null, until: string | null) {
  if (from && until) return `${from}–${until} Uhr`;
  if (until) return `vor ${until} Uhr`;
  if (from) return `ab ${from} Uhr`;
  return null;
}
type RuleCard = Pick<StampCard, 'stampsRequired' | 'qualifyingProductIds' | 'rewardProductId'> & Partial<Pick<StampCard, 'countUnit' | 'allProducts' | 'qualifyingCategories'
  | 'rewardChoiceProductIds' | 'orderTypes' | 'paymentMethods' | 'minOrderCents' | 'oneOrderPerDay' | 'timeFrom' | 'timeUntil'>>;
// The conditions of a card in words ("ab 15,00 €", "nur Lieferung", ...), in a fixed order.
export function cardConditions(c: RuleCard): string[] {
  const out: string[] = [];
  if (c.orderTypes && c.orderTypes.length < ORDER_TYPES.length) out.push(`nur ${c.orderTypes.map(t => ORDER_TYPE_LABELS[t]).join(' oder ')}`);
  if (c.paymentMethods && c.paymentMethods.length < PAYMENT_METHODS.length) out.push(`nur ${c.paymentMethods.map(m => PAYMENT_LABELS[m]).join(' oder ')}`);
  if (c.minOrderCents) out.push(`ab ${formatEuro(c.minOrderCents)}`);
  if (c.oneOrderPerDay) out.push('höchstens 1 pro Tag');
  const window = timeWindowText(c.timeFrom ?? null, c.timeUntil ?? null);
  if (window) out.push(window);
  return out;
}
// The card's rule as the shop shows it: each product name once, same-named products told apart by category, price or
// both (see productLabels); categories by name, excluded ones with "ohne"; then the conditions in brackets.
export function cardRuleText(c: RuleCard, products: CatalogProduct[], categories: CatalogCategory[] = []) {
  const rewards = [c.rewardProductId, ...(c.rewardChoiceProductIds ?? []).filter(id => id !== c.rewardProductId)];
  const ids = new Set([...c.qualifyingProductIds, ...rewards]);
  const labels = productLabels(products.filter(p => ids.has(p.id)).map(p => ({ id: p.id, name: p.name, categoryName: categoryName(p), priceCents: grossCents(p) })));
  const nameOf = (id: string) => categories.find(g => g.id === id)?.name ?? 'Unbekannte Kategorie';
  const cats = c.qualifyingCategories ?? [];
  const included = [...distinctLabels(c.qualifyingProductIds, labels), ...cats.filter(x => !x.exclude).map(x => nameOf(x.categoryId))];
  const excluded = cats.filter(x => x.exclude).map(x => nameOf(x.categoryId));
  const what = (c.allProducts ? 'alle Produkte' : included.join(', ')) + (excluded.length ? ` ohne ${excluded.join(', ')}` : '');
  const counted = c.countUnit === 'order'
    ? `${c.stampsRequired} Bestellungen${c.allProducts && !excluded.length ? '' : ` mit ${what}`}`
    : `${c.stampsRequired}× ${what}`;
  const conditions = cardConditions(c);
  return `${counted}${conditions.length ? ` (${conditions.join(', ')})` : ''} = 1× ${distinctLabels(rewards, labels).join(' oder ')} gratis`;
}
type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };

export const MIN_STAMPS = 2;
export const MAX_STAMPS = 100;
export const MAX_QUALIFYING = 50;
export const MAX_CATEGORIES = 50;
export const MAX_REWARD_CHOICES = 20;
export const MAX_ACTIVE_CARDS = 10;
export const MAX_MIN_ORDER_CENTS = 100000;
export const MAX_PLANNED_UNITS = 1000000;
export const MAX_DESCRIPTION = 200;

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const textOrNull = (value: unknown) => (typeof value === 'string' && value ? value : null);
const intOrNull = (value: unknown) => (Number.isInteger(value) ? value as number : null);
const ids = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T[] | null =>
  Array.isArray(value) ? allowed.filter(x => value.includes(x)) : null;
function card(raw: any): StampCard | null {
  if (!raw || typeof raw.id !== 'string') return null;
  return {
    id: raw.id, name: text(raw.name), description: textOrNull(raw.description), countUnit: raw.countUnit === 'order' ? 'order' : 'item',
    stampsRequired: Number.isInteger(raw.stampsRequired) ? raw.stampsRequired : 0,
    rewardProductId: text(raw.rewardProductId), rewardChoiceProductIds: ids(raw.rewardChoiceProductIds),
    allProducts: raw.allProducts === true, qualifyingProductIds: ids(raw.qualifyingProductIds),
    qualifyingCategories: Array.isArray(raw.qualifyingCategories)
      ? raw.qualifyingCategories.filter((x: any) => x && typeof x.categoryId === 'string').map((x: any) => ({ categoryId: x.categoryId, exclude: x.exclude === true }))
      : [],
    orderTypes: oneOf(raw.orderTypes, ORDER_TYPES), paymentMethods: oneOf(raw.paymentMethods, PAYMENT_METHODS),
    minOrderCents: intOrNull(raw.minOrderCents), oneOrderPerDay: raw.oneOrderPerDay === true,
    timeFrom: textOrNull(raw.timeFrom), timeUntil: textOrNull(raw.timeUntil), plannedUnitsPerMonth: intOrNull(raw.plannedUnitsPerMonth),
    isActive: raw.isActive === true, createdAt: text(raw.createdAt), redeemed: Number.isInteger(raw.redeemed) ? raw.redeemed : 0,
  };
}
function settings(raw: any): LoyaltySettings {
  const number = (value: unknown, fallback: number) => { const n = Number(value); return value != null && Number.isFinite(n) ? n : fallback; };
  return {
    plannedRedemptionRate: number(raw?.plannedRedemptionRate, DEFAULT_LOYALTY_SETTINGS.plannedRedemptionRate),
    costBudgetPercent: number(raw?.costBudgetPercent, DEFAULT_LOYALTY_SETTINGS.costBudgetPercent),
    termsText: textOrNull(raw?.termsText), plannedNetRevenueCents: intOrNull(raw?.plannedNetRevenueCents),
  };
}

export function toLoyaltyState(raw: any): LoyaltyState {
  return { cards: Array.isArray(raw?.cards) ? raw.cards.map(card).filter((c: StampCard | null): c is StampCard => c !== null) : [], canEdit: raw?.canEdit === true, settings: settings(raw?.settings) };
}

export function newCardForm(): StampCardForm {
  return { id: null, name: 'Stempelkarte', description: '', countUnit: 'item', stampsRequired: 10, rewardProductId: '', rewardChoiceProductIds: [],
    allProducts: false, qualifyingProductIds: [], qualifyingCategories: [], orderTypes: [...ORDER_TYPES], paymentMethods: [...PAYMENT_METHODS],
    minOrderText: '', oneOrderPerDay: false, timeFrom: '', timeUntil: '', plannedUnitsText: '', isActive: true };
}
export function cardForm(c: StampCard): StampCardForm {
  const { createdAt: _createdAt, redeemed: _redeemed, minOrderCents, plannedUnitsPerMonth, ...rest } = c;
  return { ...rest, description: c.description ?? '', rewardChoiceProductIds: [...c.rewardChoiceProductIds], qualifyingProductIds: [...c.qualifyingProductIds],
    qualifyingCategories: c.qualifyingCategories.map(x => ({ ...x })), orderTypes: [...(c.orderTypes ?? ORDER_TYPES)], paymentMethods: [...(c.paymentMethods ?? PAYMENT_METHODS)],
    minOrderText: minOrderCents == null ? '' : (minOrderCents / 100).toFixed(2).replace('.', ','), timeFrom: c.timeFrom ?? '', timeUntil: c.timeUntil ?? '',
    plannedUnitsText: plannedUnitsPerMonth == null ? '' : String(plannedUnitsPerMonth) };
}

// Templates for the owner's examples (scout report 2.9, K1-K5) and "Latte vor 11". They set the rules; the owner picks
// the products, categories and the reward from the own catalogue (hint says which), so no template brings alcohol.
export type CardTemplate = { key: string; label: string; hint: string; form: Partial<StampCardForm> };
export const CARD_TEMPLATES: readonly CardTemplate[] = [
  { key: 'product', label: 'Produkt-Karte: 10 Köfte → 1 Köfte im Brot', hint: 'Köfte-Produkte oder die Kategorie Köfte wählen, Prämie: Köfte im Brot.',
    form: { name: 'Köfte-Karte', description: '10 Köfte sammeln, 1 Köfte im Brot gratis', countUnit: 'item', stampsRequired: 10 } },
  { key: 'drinks', label: 'Getränke-Karte: 25 Getränke → 1 Menü', hint: 'Die Kategorie der alkoholfreien Getränke wählen (Alkohol ausschließen), Prämie: Menü XXL.',
    form: { name: 'Getränke-Karte', description: '25 Getränke sammeln, 1 Menü gratis', countUnit: 'item', stampsRequired: 25 } },
  { key: 'webshop', label: 'Webshop-Karte: 10 Bestellungen ab 15 € → 1 Getränk nach Wahl', hint: 'Prämie und Prämien zur Wahl: alkoholfreie Getränke.',
    form: { name: 'Webshop-Karte', description: '10 Bestellungen ab 15 €, 1 Getränk nach Wahl gratis', countUnit: 'order', allProducts: true, minOrderText: '15,00', oneOrderPerDay: true, stampsRequired: 10 } },
  { key: 'delivery', label: 'Liefer-Karte: 10 Lieferungen ab 15 € → 1 Menü', hint: 'Prämie: Menü XXL.',
    form: { name: 'Liefer-Karte', description: '10 Lieferungen ab 15 €, 1 Menü gratis', countUnit: 'order', allProducts: true, orderTypes: ['delivery'], minOrderText: '15,00', oneOrderPerDay: true, stampsRequired: 10 } },
  { key: 'cash', label: 'Barzahlungs-Karte: 20× bar ab 15 € → 1 Spießbraten', hint: 'Prämie: Spießbraten.',
    form: { name: 'Bar-Karte', description: '20 Bestellungen bar ab 15 €, 1 Spießbraten gratis', countUnit: 'order', allProducts: true, paymentMethods: ['cash'], minOrderText: '15,00', oneOrderPerDay: true, stampsRequired: 20 } },
  { key: 'morning', label: 'Zeit-Karte: Latte vor 11 – 5× → 1 Latte gratis', hint: 'Den Latte als Produkt und als Prämie wählen.',
    form: { name: 'Latte vor 11', description: '5× Latte vor 11 Uhr, 1× Latte gratis', countUnit: 'item', timeUntil: '11:00', stampsRequired: 5 } },
];
export function templateForm(key: string): StampCardForm {
  const template = CARD_TEMPLATES.find(t => t.key === key);
  return { ...newCardForm(), ...template?.form };
}

// "15", "15,00", "15.5" → cents; '' → null; anything else → NaN.
export function parseCents(value: string): number | null {
  const t = value.trim().replace(/\s*€$/, '');
  if (!t) return null;
  if (!/^\d{1,6}([.,]\d{1,2})?$/.test(t)) return NaN;
  return Math.round(Number(t.replace(',', '.')) * 100);
}
// Whole units ("900") or German thousands ("1.500"); '' → null; anything else → NaN.
export function parseCount(value: string): number | null {
  const t = value.trim();
  if (!t) return null;
  if (/^\d{1,7}$/.test(t)) return Number(t);
  if (/^\d{1,3}(\.\d{3})+$/.test(t)) {
    const digits = t.replace(/\./g, '');
    return /^\d{1,7}$/.test(digits) ? Number(digits) : NaN;
  }
  return NaN;
}
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

// The first problem of the form in German, or null. Same bounds as save_loyalty_card_v1.
export function cardProblem(form: StampCardForm, cards: StampCard[]): string | null {
  const name = form.name.trim();
  if (!name || name.length > 80) return 'Bitte einen Namen mit höchstens 80 Zeichen eingeben.';
  if (form.description.trim().length > MAX_DESCRIPTION) return `Die Beschreibung darf höchstens ${MAX_DESCRIPTION} Zeichen haben.`;
  if (!Number.isInteger(form.stampsRequired) || form.stampsRequired < MIN_STAMPS || form.stampsRequired > MAX_STAMPS)
    return `Die Anzahl bis zur Prämie muss zwischen ${MIN_STAMPS} und ${MAX_STAMPS} liegen.`;
  const included = form.qualifyingCategories.filter(x => !x.exclude).length;
  if (!form.allProducts && !form.qualifyingProductIds.length && !included) return 'Bitte mindestens ein Produkt oder eine Kategorie wählen, die zählt.';
  if (form.qualifyingProductIds.length > MAX_QUALIFYING) return `Höchstens ${MAX_QUALIFYING} Produkte pro Karte.`;
  if (form.qualifyingCategories.length > MAX_CATEGORIES) return `Höchstens ${MAX_CATEGORIES} Kategorien pro Karte.`;
  if (!form.rewardProductId) return 'Bitte die Prämie wählen.';
  if (form.rewardChoiceProductIds.filter(id => id !== form.rewardProductId).length > MAX_REWARD_CHOICES) return `Höchstens ${MAX_REWARD_CHOICES} weitere Prämien zur Wahl.`;
  if (!form.orderTypes.length) return 'Bitte mindestens eine Bestellart wählen.';
  if (!form.paymentMethods.length) return 'Bitte mindestens eine Zahlart wählen.';
  const min = parseCents(form.minOrderText);
  if (Number.isNaN(min) || (min != null && min > MAX_MIN_ORDER_CENTS)) return 'Mindestwarenwert: Betrag in Euro bis 1.000,00 €, z. B. 15,00, oder leer.';
  if ((form.timeFrom && !TIME.test(form.timeFrom)) || (form.timeUntil && !TIME.test(form.timeUntil))) return 'Uhrzeiten bitte als HH:MM eingeben.';
  if (form.timeFrom && form.timeUntil && form.timeFrom >= form.timeUntil) return '„Ab“ muss vor „bis“ liegen (das Zeitfenster gilt innerhalb eines Tages).';
  const plan = parseCount(form.plannedUnitsText);
  if (Number.isNaN(plan) || (plan != null && plan > MAX_PLANNED_UNITS)) return `Planwert: ganze Zahl bis ${MAX_PLANNED_UNITS.toLocaleString('de-DE')} oder leer.`;
  if (form.isActive && cards.filter(c => c.isActive && c.id !== form.id).length >= MAX_ACTIVE_CARDS)
    return `Höchstens ${MAX_ACTIVE_CARDS} Karten können gleichzeitig aktiv sein.`;
  return null;
}

// The form as the card it would save (for the rule text and the cost preview while editing).
export type EditedCard = Omit<StampCard, 'id' | 'createdAt' | 'redeemed'> & { id: string | null };
export function formCard(form: StampCardForm): EditedCard {
  const min = parseCents(form.minOrderText), plan = parseCount(form.plannedUnitsText);
  return {
    id: form.id, name: form.name.trim(), description: form.description.trim() || null, countUnit: form.countUnit, stampsRequired: form.stampsRequired,
    rewardProductId: form.rewardProductId, rewardChoiceProductIds: form.rewardChoiceProductIds.filter(id => id !== form.rewardProductId),
    allProducts: form.allProducts, qualifyingProductIds: form.allProducts ? [] : form.qualifyingProductIds,
    qualifyingCategories: form.allProducts ? form.qualifyingCategories.filter(x => x.exclude) : form.qualifyingCategories,
    orderTypes: form.orderTypes.length === ORDER_TYPES.length ? null : ORDER_TYPES.filter(t => form.orderTypes.includes(t)),
    paymentMethods: form.paymentMethods.length === PAYMENT_METHODS.length ? null : PAYMENT_METHODS.filter(m => form.paymentMethods.includes(m)),
    minOrderCents: Number.isNaN(min) ? null : min, oneOrderPerDay: form.oneOrderPerDay,
    timeFrom: form.timeFrom || null, timeUntil: form.timeUntil || null, plannedUnitsPerMonth: Number.isNaN(plan) ? null : plan, isActive: form.isActive,
  };
}

export function loyaltyError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return 'Nur Inhaber und Admins eines aktiven Betriebs dürfen das ändern.';
  if (error.code === '23514') return `Höchstens ${MAX_ACTIVE_CARDS} Karten können gleichzeitig aktiv sein.`;
  if (error.code === 'P0002') return 'Diese Karte gibt es nicht mehr. Bitte neu laden.';
  if (error.code === '22023') return 'Die Karte ist ungültig. Bitte Name, Anzahl, Produkte, Kategorien und Bedingungen prüfen.';
  return error.message ?? 'Speichern fehlgeschlagen. Bitte erneut versuchen.';
}

export async function loadLoyaltyCards(db: RpcClient, tenantId: string): Promise<LoyaltyState | null> {
  const { data, error } = await db.rpc('get_loyalty_cards_v1', { p_tenant_id: tenantId });
  return error ? null : toLoyaltyState(data);
}

export async function saveLoyaltyCard(db: RpcClient, tenantId: string, form: StampCardForm) {
  const c = formCard(form);
  const { data, error } = await db.rpc('save_loyalty_card_v1', {
    p_tenant_id: tenantId,
    p_card: { id: c.id, name: c.name, description: c.description, countUnit: c.countUnit, stampsRequired: c.stampsRequired,
      rewardProductId: c.rewardProductId, rewardChoiceProductIds: c.rewardChoiceProductIds, allProducts: c.allProducts,
      qualifyingProductIds: c.qualifyingProductIds, qualifyingCategories: c.qualifyingCategories, orderTypes: c.orderTypes,
      paymentMethods: c.paymentMethods, minOrderCents: c.minOrderCents, oneOrderPerDay: c.oneOrderPerDay, timeFrom: c.timeFrom,
      timeUntil: c.timeUntil, plannedUnitsPerMonth: c.plannedUnitsPerMonth, isActive: c.isActive },
    p_source: 'admin_ui',
  });
  if (error) throw new Error(loyaltyError(error));
  return toLoyaltyState(data);
}

// The settings form: q ("0,8"), cost budget in % ("2") and the planned net sales per month in euros ("52.196,65").
export type SettingsForm = { rateText: string; budgetText: string; revenueText: string };
const decimal = (n: number) => String(n).replace('.', ',');
export function settingsForm(s: LoyaltySettings): SettingsForm {
  return { rateText: decimal(s.plannedRedemptionRate), budgetText: decimal(s.costBudgetPercent),
    revenueText: s.plannedNetRevenueCents == null ? '' : (s.plannedNetRevenueCents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) };
}
// "52.196,65", "52196,65", "52196.65", "52196" → cents; '' → null; anything else → NaN.
export function parseRevenue(value: string): number | null {
  const t = value.trim().replace(/\s*€$/, '').replace(/\s/g, '');
  if (!t) return null;
  let n: number;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(t) || /^\d{1,8}(,\d{1,2})?$/.test(t)) n = Number(t.replace(/\./g, '').replace(',', '.'));
  else if (/^\d{1,8}\.\d{1,2}$/.test(t)) n = Number(t);
  else return NaN;
  return Math.round(n * 100);
}
const parseDecimal = (value: string) => { const t = value.trim().replace(/\s*%$/, ''); return /^\d{1,2}([.,]\d{1,2})?$/.test(t) ? Number(t.replace(',', '.')) : NaN; };
export function settingsPayload(form: SettingsForm, current: LoyaltySettings):
  { ok: true; payload: { plannedRedemptionRate: number; costBudgetPercent: number; termsText: string | null; plannedNetRevenueCents: number | null } } | { ok: false; error: string } {
  const rate = parseDecimal(form.rateText), budget = parseDecimal(form.budgetText), revenue = parseRevenue(form.revenueText);
  if (Number.isNaN(rate) || rate < 0.1 || rate > 1) return { ok: false, error: 'Die Einlösequote q liegt zwischen 0,10 und 1,00 (z. B. 0,8).' };
  if (Number.isNaN(budget) || budget > 20) return { ok: false, error: 'Das Kostenbudget liegt zwischen 0 und 20 % (höchstens zwei Nachkommastellen).' };
  if (Number.isNaN(revenue) || revenue === 0 || (revenue != null && revenue > 1000000000))
    return { ok: false, error: 'Netto-Umsatz je Monat: Betrag größer als 0 € bis 10.000.000 €, z. B. 52.196,65, oder leer.' };
  return { ok: true, payload: { plannedRedemptionRate: rate, costBudgetPercent: budget, termsText: current.termsText, plannedNetRevenueCents: revenue } };
}
export async function saveLoyaltySettings(db: RpcClient, tenantId: string, payload: { plannedRedemptionRate: number; costBudgetPercent: number; termsText: string | null; plannedNetRevenueCents: number | null }) {
  const { data, error } = await db.rpc('save_loyalty_settings_v1', { p_tenant_id: tenantId, p_settings: payload, p_source: 'admin_ui' });
  if (error) throw new Error(error.code === '22023' ? 'Ungültige Werte, bitte die Eingaben prüfen.' : loyaltyError(error));
  return toLoyaltyState(data);
}
