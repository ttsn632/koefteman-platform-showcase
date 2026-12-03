// Client for the tenant-scoped, audited promotion RPCs (migrations 202610231801, 202610241301, 202610241701 for the
// priority and the read-only credit balances, 202611261001 for "nur mit Kundenkonto", docs/AKTIONEN_COUPONS.md,
// docs/GUTHABEN_PUNKTE.md). The admin
// page Marketing -> Aktionen & Coupons uses exactly these calls, so an API or AI client with a member's JWT has the same
// capabilities. Pure functions besides the calls, so the form rules are unit-testable without a browser.
import { euro, parseEuro } from './optionGroupModel';

export type PromotionTrigger = 'automatic' | 'coupon';
export type PromotionType = 'percent_off' | 'amount_off' | 'free_delivery' | 'buy_x_get_y' | 'free_product';
export type TargetRole = 'qualifier' | 'reward';
export type OrderType = 'pickup' | 'delivery';
export type Audience = 'all' | 'new_customers';
export type BundleRule = 'exclude' | 'include' | 'only';
// One filter: a product (a menu is a product) or a category with its subcategories; exclude takes it out again. role:
// qualifier (what the rule applies to; buy_x_get_y: what the customer buys) or reward (buy_x_get_y and free_product: what
// comes free; none: the qualifier targets).
export type PromotionTarget = { productId: string | null; categoryId: string | null; exclude: boolean; role: TargetRole };
export type CouponCode = { id: string; code: string; maxUses: number | null; isActive: boolean; uses: number; deletable: boolean; createdAt: string };
// uses and discountCents count like the limits: orders neither cancelled nor refunded, payment not failed. deletable:
// no order at all (cancelled ones too) has a redemption, so the server lets it be deleted (and a code renamed).
export type Promotion = {
  id: string; name: string; publicLabel: string; trigger: PromotionTrigger; type: PromotionType; percent: number | null; amountCents: number | null;
  minOrderCents: number; startsAt: string | null; endsAt: string | null; orderTypes: OrderType[]; audience: Audience; newCustomerDays: number | null;
  bundleRule: BundleRule; isCombinable: boolean; usageLimitTotal: number | null; usageLimitPerCustomer: number | null; isActive: boolean; priority: number;
  targets: PromotionTarget[]; createdAt: string; updatedAt: string; uses: number; discountCents: number; deletable: boolean; codes: CouponCode[];
  buyQuantity: number | null; getQuantity: number | null; rewardPercent: number | null; repeatable: boolean;
  // A coupon only with a signed-in customer account: guests are asked to sign in (the server refuses the code for them).
  requiresAccount: boolean;
};
export type PromotionState = { canEdit: boolean; promotions: Promotion[] };
export type CatalogItem = { id: string; name: string };

// What the form edits: numbers as the text of their inputs, times as datetime-local values (the device's time zone).
// firstCode: the code a new coupon gets with it (further codes in the code list). buyQuantity, getQuantity, rewardPercent,
// repeatable: buy_x_get_y as saved (a new one: 1 + 1, 100 %, "Kaufe X – bekomme Y gratis"); the form does not change them. priority: 0 to
// 100, higher first. requiresAccount: coupons only (an automatic promotion saves it off).
export type PromotionForm = {
  id: string | null; name: string; publicLabel: string; trigger: PromotionTrigger; type: PromotionType; percent: string; amount: string; minOrder: string;
  startsAt: string; endsAt: string; pickup: boolean; delivery: boolean; audience: Audience; newCustomerDays: string; bundleRule: BundleRule;
  isCombinable: boolean; usageLimitTotal: string; usageLimitPerCustomer: string; isActive: boolean; targets: PromotionTarget[]; firstCode: string;
  buyQuantity: number; getQuantity: number; rewardPercent: number; repeatable: boolean;
  priority: string; requiresAccount: boolean;
};

export const TYPE_LABELS: Record<PromotionType, string> = { percent_off: 'Prozent-Rabatt', amount_off: 'Fester Betrag', free_delivery: 'Gratis-Lieferung',
  buy_x_get_y: 'Kaufe X – bekomme Y gratis', free_product: 'Gratisprodukt nach Wahl' };
// The types the form offers; a free_product is shown and switched here, and changed over the API.
export const EDITABLE_TYPES: PromotionType[] = ['percent_off', 'amount_off', 'free_delivery', 'buy_x_get_y'];
export const isEditable = (p: Pick<Promotion, 'type'>) => EDITABLE_TYPES.includes(p.type);
const isReward = (type: PromotionType) => type === 'buy_x_get_y' || type === 'free_product';
export const BUNDLE_RULE_LABELS: Record<BundleRule, string> = { exclude: 'Menüs ausgenommen', include: 'Menüs eingeschlossen', only: 'Nur Menüs' };
export const MAX_PROMOTIONS = 200;
export const MAX_CODES = 1000;
export const MAX_TARGETS = 100;
export const MAX_PRIORITY = 100;
export const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{2,39}$/;

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };
const text = (v: unknown) => (typeof v === 'string' ? v : '');
const idOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const intOrNull = (v: unknown) => (Number.isInteger(v) ? (v as number) : null);
const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);

function code(raw: any): CouponCode | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.code !== 'string') return null;
  return { id: raw.id, code: raw.code, maxUses: intOrNull(raw.maxUses), isActive: raw.isActive === true, uses: count(raw.uses), deletable: raw.deletable === true, createdAt: text(raw.createdAt) };
}
function promotion(raw: any): Promotion | null {
  if (!raw || typeof raw.id !== 'string' || !['automatic', 'coupon'].includes(raw.trigger) || !(raw.type in TYPE_LABELS)) return null;
  return {
    id: raw.id, name: text(raw.name), publicLabel: text(raw.publicLabel), trigger: raw.trigger, type: raw.type, percent: numOrNull(raw.percent),
    amountCents: intOrNull(raw.amountCents), minOrderCents: count(raw.minOrderCents), startsAt: idOrNull(raw.startsAt), endsAt: idOrNull(raw.endsAt),
    orderTypes: Array.isArray(raw.orderTypes) ? raw.orderTypes.filter((t: unknown): t is OrderType => t === 'pickup' || t === 'delivery') : [],
    audience: raw.audience === 'new_customers' ? 'new_customers' : 'all', newCustomerDays: intOrNull(raw.newCustomerDays),
    bundleRule: raw.bundleRule === 'include' || raw.bundleRule === 'only' ? raw.bundleRule : 'exclude', isCombinable: raw.isCombinable === true,
    usageLimitTotal: intOrNull(raw.usageLimitTotal), usageLimitPerCustomer: intOrNull(raw.usageLimitPerCustomer), isActive: raw.isActive === true,
    priority: count(raw.priority), targets: Array.isArray(raw.targets) ? raw.targets.filter((t: any) => t && (typeof t.productId === 'string' || typeof t.categoryId === 'string'))
      .map((t: any) => ({ productId: idOrNull(t.productId), categoryId: idOrNull(t.categoryId), exclude: t.exclude === true,
        role: t.role === 'reward' ? 'reward' as const : 'qualifier' as const })) : [],
    createdAt: text(raw.createdAt), updatedAt: text(raw.updatedAt), uses: count(raw.uses), discountCents: count(raw.discountCents), deletable: raw.deletable === true,
    codes: Array.isArray(raw.codes) ? raw.codes.map(code).filter((c: CouponCode | null): c is CouponCode => c !== null) : [],
    buyQuantity: intOrNull(raw.buyQuantity), getQuantity: intOrNull(raw.getQuantity), rewardPercent: numOrNull(raw.rewardPercent), repeatable: raw.repeatable === true,
    requiresAccount: raw.trigger === 'coupon' && raw.requiresAccount === true,
  };
}
export function toPromotionState(raw: any): PromotionState {
  return { canEdit: raw?.canEdit === true,
    promotions: Array.isArray(raw?.promotions) ? raw.promotions.map(promotion).filter((p: Promotion | null): p is Promotion => p !== null) : [] };
}

// datetime-local value ("2026-11-01T18:00") of an ISO time in the device's time zone, and back.
const pad = (n: number) => String(n).padStart(2, '0');
export function localInput(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function inputIso(value: string): string | null {
  if (!value.trim()) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
const centsInput = (cents: number | null) => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','));
const numberInput = (n: number | null) => (n == null ? '' : String(n).replace('.', ','));
// "12,5" → 12.5 with at most two decimals; '' → null; anything else → NaN.
export function parsePercent(value: string): number | null {
  const t = value.trim().replace(/\s*%$/, '');
  if (!t) return null;
  return /^\d{1,3}([.,]\d{1,2})?$/.test(t) ? Number(t.replace(',', '.')) : NaN;
}
// A whole number of at most 8 digits; '' → null; anything else → NaN.
export function parseCount(value: string): number | null {
  const t = value.trim();
  if (!t) return null;
  return /^\d{1,8}$/.test(t) ? Number(t) : NaN;
}
// A code as the database stores it: upper case without white space.
export const normalizeCode = (value: string) => value.replace(/\s/g, '').toUpperCase();

export function newPromotionForm(trigger: PromotionTrigger): PromotionForm {
  return { id: null, name: '', publicLabel: '', trigger, type: 'percent_off', percent: '', amount: '', minOrder: '', startsAt: '', endsAt: '', pickup: true,
    delivery: true, audience: 'all', newCustomerDays: '', bundleRule: 'exclude', isCombinable: false, usageLimitTotal: '',
    usageLimitPerCustomer: trigger === 'coupon' ? '1' : '', isActive: true, targets: [], firstCode: '', buyQuantity: 1, getQuantity: 1, rewardPercent: 100,
    repeatable: false, priority: '0', requiresAccount: false };
}
export function promotionForm(p: Promotion): PromotionForm {
  return { id: p.id, name: p.name, publicLabel: p.publicLabel, trigger: p.trigger, type: p.type, percent: numberInput(p.percent), amount: centsInput(p.amountCents),
    minOrder: p.minOrderCents ? centsInput(p.minOrderCents) : '', startsAt: localInput(p.startsAt), endsAt: localInput(p.endsAt),
    pickup: p.orderTypes.includes('pickup'), delivery: p.orderTypes.includes('delivery'), audience: p.audience, newCustomerDays: numberInput(p.newCustomerDays),
    bundleRule: p.bundleRule, isCombinable: p.isCombinable, usageLimitTotal: numberInput(p.usageLimitTotal), usageLimitPerCustomer: numberInput(p.usageLimitPerCustomer),
    isActive: p.isActive, targets: p.targets.map(t => ({ ...t })), firstCode: '', buyQuantity: p.buyQuantity ?? 1, getQuantity: p.getQuantity ?? 1,
    rewardPercent: p.rewardPercent ?? 100, repeatable: p.repeatable, priority: String(p.priority),
    requiresAccount: p.requiresAccount };
}
// Kaufe X – bekomme Y gratis: what the customer buys (one product or category, the qualifier target) and what comes free
// (none: the same product; else one product or category, the reward target). Both as a picker key: product id or "c:<category id>".
const targetKey = (t: PromotionTarget) => t.productId ?? `c:${t.categoryId}`;
const keyTarget = (key: string, role: TargetRole): PromotionTarget =>
  key.startsWith('c:') ? { productId: null, categoryId: key.slice(2), exclude: false, role } : { productId: key, categoryId: null, exclude: false, role };
export function bxgyPick(form: Pick<PromotionForm, 'targets'>, role: TargetRole) {
  const t = form.targets.find(x => x.role === role && !x.exclude);
  return t ? targetKey(t) : '';
}
// The form's targets with the picked one for role ('' removes it): every other include target of that role goes.
export function withBxgyPick(form: Pick<PromotionForm, 'targets'>, role: TargetRole, key: string): PromotionTarget[] {
  return [...form.targets.filter(t => t.role !== role || t.exclude), ...(key ? [keyTarget(key, role)] : [])];
}

// The first problem of the form in German, or null. Same rules as save_promotion_v1 (and save_coupon_code_v1 for the
// first code of a new coupon).
export function promotionProblem(form: PromotionForm, state: Pick<PromotionState, 'promotions'>): string | null {
  const name = form.name.trim(), label = form.publicLabel.trim();
  if (!name || name.length > 120) return 'Bitte einen internen Namen mit höchstens 120 Zeichen eingeben.';
  if (!label || label.length > 80) return 'Bitte eine Bezeichnung für den Shop mit höchstens 80 Zeichen eingeben.';
  if (form.type === 'percent_off') {
    const p = parsePercent(form.percent);
    if (p === null || Number.isNaN(p) || p <= 0 || p > 100) return 'Bitte einen Rabatt zwischen 0,01 und 100 % eingeben.';
  }
  if (form.type === 'amount_off') {
    const a = parseEuro(form.amount);
    if (a === null || Number.isNaN(a) || a < 1) return 'Bitte einen Rabattbetrag in Euro eingeben, z. B. 5,00.';
  }
  if (form.type === 'free_product') return 'Ein Gratisprodukt nach Wahl lässt sich hier nur ein- und ausschalten.';
  if (form.type === 'buy_x_get_y' && !bxgyPick(form, 'qualifier')) return 'Bitte wählen, was der Kunde kauft.';
  const min = parseEuro(form.minOrder);
  if (Number.isNaN(min)) return 'Bitte den Mindestbestellwert in Euro eingeben, z. B. 20,00, oder leer lassen.';
  if (form.startsAt && !inputIso(form.startsAt)) return 'Bitte einen gültigen Beginn wählen.';
  if (form.endsAt && !inputIso(form.endsAt)) return 'Bitte ein gültiges Ende wählen.';
  if (form.startsAt && form.endsAt && inputIso(form.startsAt)! >= inputIso(form.endsAt)!) return 'Das Ende muss nach dem Beginn liegen.';
  if (!form.pickup && !form.delivery) return 'Bitte Abholung, Lieferung oder beides wählen.';
  if (form.type === 'free_delivery' && !form.delivery) return 'Gratis-Lieferung gilt nur für Lieferungen.';
  if (form.audience === 'new_customers') {
    const days = parseCount(form.newCustomerDays);
    if (Number.isNaN(days) || (days !== null && (days < 1 || days > 3650))) return 'Bitte das Kundenkonto-Alter in Tagen (1 bis 3650) eingeben oder leer lassen.';
  }
  const total = parseCount(form.usageLimitTotal), perCustomer = parseCount(form.usageLimitPerCustomer);
  if (Number.isNaN(total) || (total !== null && (total < 1 || total > 10000000))) return 'Bitte das Gesamtlimit als ganze Zahl ab 1 eingeben oder leer lassen.';
  if (Number.isNaN(perCustomer) || (perCustomer !== null && (perCustomer < 1 || perCustomer > 10000))) return 'Bitte das Limit je Kunde als ganze Zahl von 1 bis 10000 eingeben oder leer lassen.';
  const priority = parseCount(form.priority);
  if (priority === null || Number.isNaN(priority) || priority > MAX_PRIORITY) return `Bitte die Priorität als ganze Zahl von 0 bis ${MAX_PRIORITY} eingeben (höher zuerst).`;
  if (form.type !== 'free_delivery' && form.targets.length > MAX_TARGETS) return `Höchstens ${MAX_TARGETS} Produkte und Kategorien je Aktion.`;
  if (form.id === null && state.promotions.length >= MAX_PROMOTIONS) return `Höchstens ${MAX_PROMOTIONS} Aktionen und Coupons pro Betrieb.`;
  if (form.id !== null && form.trigger === 'automatic' && state.promotions.find(p => p.id === form.id)?.codes.length)
    return 'Ein Coupon mit Codes bleibt ein Coupon. Erst die Codes löschen.';
  if (form.id === null && form.trigger === 'coupon') return codeProblem(form.firstCode, '', state);
  return null;
}
// The first problem of a code in German, or null; maxUses is the input text ('' = no limit of its own).
export function codeProblem(value: string, maxUses: string, state: Pick<PromotionState, 'promotions'>, codeId: string | null = null): string | null {
  const c = normalizeCode(value);
  if (!CODE_PATTERN.test(c)) return 'Ein Code hat 3 bis 40 Zeichen: Buchstaben A–Z, Ziffern, „-“ und „_“, ohne Umlaute.';
  if (state.promotions.some(p => p.codes.some(x => x.code === c && x.id !== codeId))) return `Den Code ${c} gibt es schon.`;
  const max = parseCount(maxUses);
  if (Number.isNaN(max) || (max !== null && max < 1)) return 'Bitte die Einlösungen je Code als ganze Zahl ab 1 eingeben oder leer lassen.';
  if (codeId === null && state.promotions.reduce((n, p) => n + p.codes.length, 0) >= MAX_CODES) return `Höchstens ${MAX_CODES} Codes pro Betrieb.`;
  return null;
}

// The payload of save_promotion_v1 for a form without problems.
export function promotionPayload(form: PromotionForm) {
  return {
    id: form.id, name: form.name.trim(), publicLabel: form.publicLabel.trim(), trigger: form.trigger, type: form.type,
    percent: form.type === 'percent_off' ? parsePercent(form.percent) : null, amountCents: form.type === 'amount_off' ? parseEuro(form.amount) : null,
    minOrderCents: parseEuro(form.minOrder) ?? 0, startsAt: inputIso(form.startsAt), endsAt: inputIso(form.endsAt),
    orderTypes: [...(form.pickup ? ['pickup'] : []), ...(form.delivery ? ['delivery'] : [])], audience: form.audience,
    newCustomerDays: form.audience === 'new_customers' ? parseCount(form.newCustomerDays) : null, bundleRule: form.bundleRule,
    isCombinable: form.isCombinable, usageLimitTotal: parseCount(form.usageLimitTotal), usageLimitPerCustomer: parseCount(form.usageLimitPerCustomer),
    isActive: form.isActive,
    targets: form.type === 'free_delivery' ? [] : form.targets.filter(t => t.role === 'qualifier' || isReward(form.type))
      .map(t => ({ ...(t.productId ? { productId: t.productId } : { categoryId: t.categoryId }), exclude: t.exclude, role: t.role })),
    buyQuantity: form.type === 'buy_x_get_y' ? form.buyQuantity : null, getQuantity: isReward(form.type) ? form.getQuantity : null,
    rewardPercent: isReward(form.type) ? form.rewardPercent : null, repeatable: form.type === 'buy_x_get_y' && form.repeatable,
    priority: parseCount(form.priority) ?? 0, requiresAccount: form.trigger === 'coupon' && form.requiresAccount,
  };
}

// Texts of the list. "10 %", "5,00 €", "Gratis-Lieferung", "Kaufe 1, bekomme 1 gratis", "1 Gratisprodukt nach Wahl".
const benefit = (percent: number | null | undefined) => (percent == null || percent >= 100 ? 'gratis' : `${numberInput(percent)} % günstiger`);
export function valueText(p: Pick<Promotion, 'type' | 'percent' | 'amountCents'> & Partial<Pick<Promotion, 'buyQuantity' | 'getQuantity' | 'rewardPercent' | 'repeatable'>>) {
  if (p.type === 'percent_off') return `${numberInput(p.percent)} %`;
  if (p.type === 'amount_off') return euro(p.amountCents ?? 0);
  if (p.type === 'buy_x_get_y') return `Kaufe ${p.buyQuantity ?? 1}, bekomme ${p.getQuantity ?? 1} ${benefit(p.rewardPercent)}${p.repeatable ? ' (mehrfach)' : ''}`;
  if (p.type === 'free_product') return `${p.getQuantity ?? 1} ${p.rewardPercent != null && p.rewardPercent < 100 ? `Produkt ${benefit(p.rewardPercent)}` : 'Gratisprodukt'} nach Wahl`;
  return 'Gratis-Lieferung';
}
const day = (iso: string) => new Date(iso).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export function targetText(t: PromotionTarget, products: CatalogItem[], categories: CatalogItem[]) {
  if (t.productId) return products.find(p => p.id === t.productId)?.name ?? 'Unbekanntes Produkt';
  return `Kategorie ${categories.find(c => c.id === t.categoryId)?.name ?? '—'}`;
}
// The rules in one line, e.g. "ab 20,00 € · nur Lieferung · nur Getränke · ohne Ayran · Menüs eingeschlossen · nur Neukunden · max. 1× je Kunde".
export function rulesText(p: Promotion, products: CatalogItem[], categories: CatalogItem[]) {
  const parts: string[] = [];
  if (p.minOrderCents) parts.push(`ab ${euro(p.minOrderCents)}`);
  if (p.orderTypes.length === 1) parts.push(p.orderTypes[0] === 'pickup' ? 'nur Abholung' : 'nur Lieferung');
  if (p.type !== 'free_delivery') {
    const qualifiers = p.targets.filter(t => t.role === 'qualifier'), rewards = p.targets.filter(t => t.role === 'reward' && !t.exclude);
    const only = qualifiers.filter(t => !t.exclude), without = qualifiers.filter(t => t.exclude);
    const reward = isReward(p.type);
    if (only.length) parts.push(`${p.type === 'buy_x_get_y' ? 'beim Kauf von' : 'nur'} ${only.map(t => targetText(t, products, categories)).join(', ')}`);
    if (without.length) parts.push(`ohne ${without.map(t => targetText(t, products, categories)).join(', ')}`);
    if (reward) parts.push(rewards.length ? `gratis: ${rewards.map(t => targetText(t, products, categories)).join(', ')}` : p.type === 'buy_x_get_y' ? 'gratis: das gleiche Produkt' : 'gratis: aus dem ganzen Sortiment');
    if (p.bundleRule !== 'exclude') parts.push(BUNDLE_RULE_LABELS[p.bundleRule]);
  }
  if (p.requiresAccount) parts.push('nur mit Kundenkonto');
  if (p.audience === 'new_customers') parts.push(p.newCustomerDays ? `nur Neukunden (Konto höchstens ${p.newCustomerDays} Tage alt)` : 'nur Neukunden');
  if (p.isCombinable) parts.push('kombinierbar');
  if (p.priority) parts.push(`Priorität ${p.priority}`);
  if (p.usageLimitTotal) parts.push(`max. ${p.usageLimitTotal}× insgesamt`);
  if (p.usageLimitPerCustomer) parts.push(`max. ${p.usageLimitPerCustomer}× je Kunde`);
  if (p.startsAt) parts.push(`ab ${day(p.startsAt)}`);
  if (p.endsAt) parts.push(`bis ${day(p.endsAt)}`);
  return parts.length ? parts.join(' · ') : 'auf alles außer Menüs, für alle';
}
export type PromotionStatus = { label: string; tone: 'ok' | 'warn' | 'neutral' };
// Whether the shop applies it now (as far as the promotion itself decides): off, planned, expired, used up, a coupon
// without an active code, or running.
export function promotionStatus(p: Promotion, now = new Date()): PromotionStatus {
  if (!p.isActive) return { label: 'Aus', tone: 'neutral' };
  if (p.endsAt && new Date(p.endsAt) <= now) return { label: 'Abgelaufen', tone: 'neutral' };
  if (p.startsAt && new Date(p.startsAt) > now) return { label: 'Geplant', tone: 'warn' };
  if (p.usageLimitTotal && p.uses >= p.usageLimitTotal) return { label: 'Aufgebraucht', tone: 'warn' };
  if (p.trigger === 'coupon' && !p.codes.some(c => c.isActive)) return { label: 'Kein aktiver Code', tone: 'warn' };
  return { label: 'Läuft', tone: 'ok' };
}
// "3× eingelöst · 15,00 € Rabatt".
export const usesText = (p: Pick<Promotion, 'uses' | 'discountCents'>) => `${p.uses}× eingelöst · ${euro(p.discountCents)} Rabatt`;
export const codeUsesText = (c: CouponCode) => (c.maxUses ? `${c.uses} von ${c.maxUses} eingelöst` : `${c.uses}× eingelöst`);
export function totals(promotions: Promotion[], now = new Date()) {
  return { running: promotions.filter(p => promotionStatus(p, now).label === 'Läuft').length,
    uses: promotions.reduce((n, p) => n + p.uses, 0), discountCents: promotions.reduce((n, p) => n + p.discountCents, 0) };
}

export function promotionError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return 'Nur Inhaber und Admins eines aktiven Betriebs dürfen das ändern.';
  if (error.code === '23514') return error.message === 'too many coupon codes' ? `Höchstens ${MAX_CODES} Codes pro Betrieb.` : `Höchstens ${MAX_PROMOTIONS} Aktionen und Coupons pro Betrieb.`;
  if (error.code === 'P0002') return 'Diese Aktion oder diesen Code gibt es nicht mehr. Bitte neu laden.';
  if (error.code === '23505') return 'Diesen Code gibt es in diesem Betrieb schon.';
  if (error.code === '23503') return error.message === 'promotion in use'
    ? 'Diese Aktion wurde schon eingelöst und bleibt für die Bestellungen erhalten. Bitte ausschalten statt löschen.'
    : 'Dieser Code wurde schon eingelöst: Er bleibt erhalten und behält seinen Text. Bitte ausschalten statt löschen.';
  if (error.code === '22023') {
    if (error.message === 'unknown product' || error.message === 'unknown category') return 'Ein gewähltes Produkt oder eine Kategorie gibt es nicht mehr. Bitte neu laden.';
    if (error.message === 'promotion has codes') return 'Ein Coupon mit Codes bleibt ein Coupon. Erst die Codes löschen.';
    if (error.message === 'not a coupon promotion') return 'Codes gibt es nur für Coupons.';
    if (error.message === 'invalid coupon code') return 'Ein Code hat 3 bis 40 Zeichen: Buchstaben A–Z, Ziffern, „-“ und „_“.';
    return 'Die Aktion ist ungültig. Bitte Werte, Zeitraum und Bestellart prüfen.';
  }
  return error.message ?? 'Speichern fehlgeschlagen. Bitte erneut versuchen.';
}

async function call(db: RpcClient, name: string, args: Record<string, unknown>): Promise<any> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(promotionError(error));
  return data;
}
export async function loadPromotions(db: RpcClient, tenantId: string): Promise<PromotionState | null> {
  const { data, error } = await db.rpc('get_promotions_v1', { p_tenant_id: tenantId });
  return error ? null : toPromotionState(data);
}
export async function savePromotion(db: RpcClient, tenantId: string, form: PromotionForm): Promise<PromotionState & { savedId: string | null }> {
  const data = await call(db, 'save_promotion_v1', { p_tenant_id: tenantId, p_promotion: promotionPayload(form), p_source: 'admin_ui' });
  return { ...toPromotionState(data), savedId: idOrNull(data?.savedId) };
}
export async function setPromotionActive(db: RpcClient, tenantId: string, promotionId: string, active: boolean) {
  return toPromotionState(await call(db, 'set_promotion_active_v1', { p_tenant_id: tenantId, p_promotion_id: promotionId, p_active: active, p_source: 'admin_ui' }));
}
export async function deletePromotion(db: RpcClient, tenantId: string, promotionId: string) {
  return toPromotionState(await call(db, 'delete_promotion_v1', { p_tenant_id: tenantId, p_promotion_id: promotionId, p_source: 'admin_ui' }));
}
// A new code (id null) of the promotion, or a change of an existing one.
export async function saveCouponCode(db: RpcClient, tenantId: string, c: { id: string | null; promotionId: string; code: string; maxUses: string; isActive: boolean }) {
  return toPromotionState(await call(db, 'save_coupon_code_v1', { p_tenant_id: tenantId, p_source: 'admin_ui',
    p_code: { id: c.id, promotionId: c.promotionId, code: normalizeCode(c.code), maxUses: parseCount(c.maxUses), isActive: c.isActive } }));
}
export async function deleteCouponCode(db: RpcClient, tenantId: string, codeId: string) {
  return toPromotionState(await call(db, 'delete_coupon_code_v1', { p_tenant_id: tenantId, p_code_id: codeId, p_source: 'admin_ui' }));
}

// The usage list (list_promotion_redemptions_v1): label, code and type as the order got them; counts says whether the
// use counts for the limits.
export type Redemption = {
  id: string; createdAt: string; promotionId: string; label: string; code: string | null; source: PromotionTrigger; discountCents: number;
  deliveryDiscountCents: number; orderId: string; orderNumber: number | null; orderType: string; orderStatus: string; paymentStatus: string;
  orderTotalCents: number; counts: boolean;
};
export const REDEMPTION_PAGE = 50;
function redemption(raw: any): Redemption | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.orderId !== 'string') return null;
  return { id: raw.id, createdAt: text(raw.createdAt), promotionId: text(raw.promotionId), label: text(raw.label), code: idOrNull(raw.code),
    source: raw.source === 'coupon' ? 'coupon' : 'automatic', discountCents: count(raw.discountCents), deliveryDiscountCents: count(raw.deliveryDiscountCents),
    orderId: raw.orderId, orderNumber: intOrNull(raw.orderNumber), orderType: text(raw.orderType), orderStatus: text(raw.orderStatus),
    paymentStatus: text(raw.paymentStatus), orderTotalCents: count(raw.orderTotalCents), counts: raw.counts === true };
}
export async function loadRedemptions(db: RpcClient, tenantId: string, promotionId: string | null, offset = 0) {
  const data = await call(db, 'list_promotion_redemptions_v1', { p_tenant_id: tenantId, p_promotion_id: promotionId, p_limit: REDEMPTION_PAGE, p_offset: offset });
  return { redemptions: Array.isArray(data?.redemptions) ? data.redemptions.map(redemption).filter((r: Redemption | null): r is Redemption => r !== null) : [],
    hasMore: data?.hasMore === true };
}
// "Bestellung #123 · 24.10.2026, 14:05 · Gutschein WILLKOMMEN" and the amount "−5,00 €".
export function redemptionText(r: Redemption) {
  const order = r.orderNumber != null ? `Bestellung #${r.orderNumber}` : 'Bestellung';
  return `${order} · ${r.createdAt ? day(r.createdAt) : '—'} · ${r.code ? `Gutschein ${r.code} · ${r.label}` : r.label}`;
}
export const redemptionAmount = (r: Redemption) => `−${euro(r.discountCents + r.deliveryDiscountCents)}`;
// Why a use does not count (any more), or null.
export function redemptionNote(r: Redemption) {
  if (r.counts) return null;
  if (r.orderStatus === 'cancelled') return 'storniert, zählt nicht';
  if (r.paymentStatus === 'refunded') return 'erstattet, zählt nicht';
  if (r.paymentStatus === 'failed') return 'Zahlung fehlgeschlagen, zählt nicht';
  return 'zählt nicht';
}

// The credit balances of the customer accounts (get_customer_credit_v1, docs/GUTHABEN_PUNKTE.md), read-only: credit is
// given by the service role; the price run uses it as its step 9.
export type CreditAccount = { customerId: string; name: string; balanceCents: number; entries: number; lastEntryAt: string };
export type CreditState = { totalCents: number; accounts: CreditAccount[] };
const cents = (v: unknown) => (Number.isInteger(v) ? (v as number) : 0);
export function toCreditState(raw: any): CreditState {
  return { totalCents: count(raw?.totalCents), accounts: Array.isArray(raw?.accounts) ? raw.accounts
    .filter((a: any) => a && typeof a.customerId === 'string')
    .map((a: any) => ({ customerId: a.customerId, name: text(a.name) || 'Ohne Namen', balanceCents: cents(a.balanceCents), entries: count(a.entries), lastEntryAt: text(a.lastEntryAt) })) : [] };
}
export async function loadCustomerCredit(db: RpcClient, tenantId: string): Promise<CreditState | null> {
  const { data, error } = await db.rpc('get_customer_credit_v1', { p_tenant_id: tenantId });
  return error ? null : toCreditState(data);
}
// "3 Buchungen · zuletzt 24.10.2026, 14:05".
export const creditMeta = (a: CreditAccount) => `${a.entries} ${a.entries === 1 ? 'Buchung' : 'Buchungen'}${a.lastEntryAt ? ` · zuletzt ${day(a.lastEntryAt)}` : ''}`;
