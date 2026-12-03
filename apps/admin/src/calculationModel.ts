// The calculation of Sortiment → Kalkulation (docs/KALKULATION.md, migration 202610300301): per product the net selling
// price, the variable costs (food cost and packaging, net), the average payment fee and the contribution margin I
// against the target. Pure functions only, so the rules are unit-testable without a browser; Calculation.tsx renders
// them. The loyalty share per product (stage 1, PR 5) is loyaltyShareModel.ts.
// * Food cost of a product: its own value (food_cost_net_cents), else its purchase price; neither = missing.
// * A menu is calculated for its standard choice (standardChoice): its food cost is its own value, else the sum of the
//   chosen products'; its packaging is theirs plus the menu packaging (the menu's own packaging_cost_net_cents). Its
//   price is the one the shop charges for that choice (menuPrice, the fixed price plus surcharges or the sum minus % /
//   amount), its net price the shares of that price by product (bundleShares) at each product's rate.
// * Payment fee: the average fee in % of the gross price (cash counts 0, so it is the mix over all payment methods);
//   payment fees carry no VAT, so the fee is a net cost as it is.
// * Contribution margin I = net price - food cost - packaging - payment fee.
import { bundleShares, menuPrice, type MenuPricingMode } from '@koefteman/orders/menus';
import { menuSlots, type SlotLink, type SlotRow } from './menuModel';
import { centsText, minimumUnits, parseEuro, productPrice, type OptionItemRow } from './optionGroupModel';

export type CalculationProduct = {
  id: string; name: string; category_id: string | null; price_cents: number | null; selling_price_gross_cents: number | null;
  tax_rate: number | string; sort_order: number; purchase_price_net_cents: number | null;
  food_cost_net_cents: number | null; packaging_cost_net_cents: number | null;
};
// product_cost_fields_v1: owners and admins only.
export type ProductCostRow = { product_id: string; food_cost_net_cents: number | null; packaging_cost_net_cents: number | null };
export type CalculationMenu = { product_id: string; pricing_mode: string; pricing_percent: number | string | null; pricing_amount_cents: number | null };
// tenant_calculation_settings; no row = fee 0 %, no target.
export type CalculationSettings = { paymentFeePercent: number; targetMarginPercent: number | null };
export const DEFAULT_SETTINGS: CalculationSettings = { paymentFeePercent: 0, targetMarginPercent: null };
export type SettingsRow = { payment_fee_percent: number | string; target_margin_percent: number | string | null;
  price_factor?: number | string; price_fee_percent?: number | string };
// Usta's price formula (migration 202611030801; the price itself is computed only in packages/agents/src/priceFormula.ts):
// gross cost × factor + payment costs (a net cost made gross first, the VAT never added twice), rounded up to ,00 / ,50 / ,90. Here only its two settings, edited in this
// view: no row (or no value) = the database defaults, factor 3 and 7 %; limits as in set_price_formula_v1.
export type PriceFormula = { factor: number; feePercent: number };
export const DEFAULT_FORMULA: PriceFormula = { factor: 3, feePercent: 7 };
const PRICE_FACTOR_MIN = 1, PRICE_FACTOR_MAX = 20, PRICE_FEE_MAX = 30;
export function formulaFrom(row: SettingsRow | null | undefined): PriceFormula {
  const factor = row?.price_factor == null ? NaN : Number(row.price_factor), fee = row?.price_fee_percent == null ? NaN : Number(row.price_fee_percent);
  return {
    factor: factor >= PRICE_FACTOR_MIN && factor <= PRICE_FACTOR_MAX ? factor : DEFAULT_FORMULA.factor,
    feePercent: fee >= 0 && fee <= PRICE_FEE_MAX ? fee : DEFAULT_FORMULA.feePercent,
  };
}

export type FoodSource = 'own' | 'purchase' | 'components' | 'missing';
export type StandardUnit = { productId: string; name: string; surchargeCents: number };
export type CalculationRow = {
  productId: string; name: string; categoryId: string | null; isMenu: boolean; pricingMode: MenuPricingMode | null;
  grossCents: number; netCents: number; foodCents: number | null; foodSource: FoodSource; packagingCents: number; feeCents: number;
  marginCents: number | null; marginPercent: number | null; targetPercent: number | null;
  status: 'ok' | 'below' | 'no_target' | 'incomplete';
  // A menu's standard choice; missing: products (or "Slot: kein Produkt") without a food cost.
  components: StandardUnit[]; missing: string[];
};
export type CalculationInput = {
  products: readonly CalculationProduct[]; menus: readonly CalculationMenu[];
  slots: readonly SlotRow[]; slotLinks: readonly SlotLink[]; slotItems: readonly OptionItemRow[]; settings: CalculationSettings;
};

const rate = (p: Pick<CalculationProduct, 'tax_rate'>) => { const n = Number(p.tax_rate); return Number.isFinite(n) ? n : 0; };
const net = (grossCents: number, taxRate: number) => (grossCents * 100) / (100 + taxRate);
const PRICING_MODES: readonly MenuPricingMode[] = ['fixed_plus_surcharges', 'sum_minus_percent', 'sum_minus_amount'];
const pricingMode = (menu: CalculationMenu): MenuPricingMode =>
  (PRICING_MODES as readonly string[]).includes(menu.pricing_mode) ? menu.pricing_mode as MenuPricingMode : 'fixed_plus_surcharges';
// The food cost of a product on its own (not a menu): its own value, else the purchase price.
export function productFood(p: Pick<CalculationProduct, 'food_cost_net_cents' | 'purchase_price_net_cents'>): { cents: number | null; source: FoodSource } {
  if (p.food_cost_net_cents != null) return { cents: p.food_cost_net_cents, source: 'own' };
  if (p.purchase_price_net_cents != null) return { cents: p.purchase_price_net_cents, source: 'purchase' };
  return { cents: null, source: 'missing' };
}

// The standard choice of a menu: per active slot in the menu's order its pre-selected products first, then the others
// in the slot's order, until the slot's minimum (at least the pre-selected ones, at most its maximum) is reached; a
// product counts up to its maximum quantity in a slot with several picks. Only real products that are not menus count.
// Sold out does not matter: the calculation is about the menu, not today's stock. A required unit no product can fill
// is named in "missing" ("Getränk: kein Produkt").
export function standardChoice(menuId: string, input: Pick<CalculationInput, 'products' | 'menus' | 'slots' | 'slotLinks' | 'slotItems'>) {
  const byId = new Map(input.products.map(p => [p.id, p]));
  const menuIds = new Set(input.menus.map(m => m.product_id));
  const units: StandardUnit[] = [], missing: string[] = [];
  for (const slot of menuSlots(menuId, input.slots.filter(s => s.kind === 'bundle_slot' && s.is_active), input.slotLinks)) {
    const items = input.slotItems
      .filter(i => i.group_id === slot.id && i.is_active && i.linked_product_id && byId.has(i.linked_product_id) && !menuIds.has(i.linked_product_id))
      .sort((a, b) => Number(b.default_selected) - Number(a.default_selected) || a.sort_order - b.sort_order);
    const multiple = slot.max_selections !== 1;
    const defaults = items.filter(i => i.default_selected).reduce((n, i) => n + (multiple ? i.max_quantity : 1), 0);
    let left = Math.max(minimumUnits({ isRequired: slot.is_required, minSelections: slot.min_selections }), Math.min(defaults, slot.max_selections ?? defaults));
    for (const item of items) {
      if (!left) break;
      const take = Math.min(left, multiple ? Math.max(1, item.max_quantity) : 1);
      const product = byId.get(item.linked_product_id!)!;
      for (let n = 0; n < take; n++) units.push({ productId: product.id, name: product.name, surchargeCents: Math.max(0, item.price_override_cents ?? 0) });
      left -= take;
    }
    if (left > 0) missing.push(`${slot.name}: kein Produkt`);
  }
  return { units, missing };
}

function row(p: CalculationProduct, input: CalculationInput): CalculationRow {
  const menu = input.menus.find(m => m.product_id === p.id);
  const fee = input.settings.paymentFeePercent;
  let grossCents: number, netExact: number, food: { cents: number | null; source: FoodSource }, packagingCents: number;
  let components: StandardUnit[] = [], missing: string[] = [];
  // Own food cost may replace missing component costs, but never an unfilled required slot.
  let requiredSlotEmpty = false;
  if (!menu) {
    grossCents = productPrice(p); netExact = net(grossCents, rate(p)); food = productFood(p); packagingCents = p.packaging_cost_net_cents ?? 0;
    if (food.cents == null) missing = [p.name];
  } else {
    const byId = new Map(input.products.map(x => [x.id, x]));
    const choice = standardChoice(p.id, input);
    components = choice.units; missing = [...choice.missing]; requiredSlotEmpty = choice.missing.length > 0;
    const mode = pricingMode(menu), sum = mode !== 'fixed_plus_surcharges';
    const parts = components.map(u => ({ product: byId.get(u.productId)!, surcharge: sum ? 0 : u.surchargeCents }));
    const menuCents = menuPrice({ priceCents: productPrice(p), pricingMode: mode, pricingPercent: menu.pricing_percent == null ? null : Number(menu.pricing_percent),
      pricingAmountCents: menu.pricing_amount_cents }, parts.map(x => productPrice(x.product)));
    const shares = bundleShares(menuCents, parts.map(x => ({ weightCents: Math.max(0, productPrice(x.product) - x.surcharge), rate: rate(x.product) })));
    grossCents = menuCents + parts.reduce((s, x) => s + x.surcharge, 0);
    // No component: the menu price at the menu's own rate.
    netExact = parts.length ? parts.reduce((s, x, i) => s + net(shares[i] + x.surcharge, rate(x.product)), 0) : net(grossCents, rate(p));
    const own = p.food_cost_net_cents;
    const foods = parts.map(x => ({ x, food: productFood(x.product).cents }));
    if (own != null) food = { cents: own, source: 'own' };
    else {
      const unknown = foods.filter(f => f.food == null).map(f => f.x.product.name);
      missing.push(...unknown.filter((n, i) => unknown.indexOf(n) === i));
      food = missing.length || !parts.length ? { cents: null, source: 'missing' } : { cents: foods.reduce((s, f) => s + f.food!, 0), source: 'components' };
    }
    packagingCents = parts.reduce((s, x) => s + (x.product.packaging_cost_net_cents ?? 0), 0) + (p.packaging_cost_net_cents ?? 0);
  }
  const netCents = Math.round(netExact);
  const feeCents = Math.round((grossCents * fee) / 100);
  const marginCents = food.cents == null ? null : netCents - food.cents - packagingCents - feeCents;
  const marginPercent = marginCents == null || netCents <= 0 ? null : (marginCents / netCents) * 100;
  const target = input.settings.targetMarginPercent;
  const status = requiredSlotEmpty || marginCents == null ? 'incomplete' : target == null ? 'no_target' : marginPercent != null && marginPercent >= target ? 'ok' : 'below';
  return {
    productId: p.id, name: p.name, categoryId: p.category_id, isMenu: !!menu, pricingMode: menu ? pricingMode(menu) : null,
    grossCents, netCents, foodCents: food.cents, foodSource: food.source, packagingCents, feeCents, marginCents, marginPercent,
    targetPercent: target, status, components, missing,
  };
}

// Every product of the tenant (also those sold only as an option or in a menu), in the catalog's order.
export function calculationRows(input: CalculationInput): CalculationRow[] {
  return [...input.products].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'de')).map(p => row(p, input));
}

export function calculationSummary(rows: readonly CalculationRow[]) {
  return { total: rows.length, incomplete: rows.filter(r => r.status === 'incomplete').length, below: rows.filter(r => r.status === 'below').length };
}

// The products as the catalog loads them, with the cost fields of product_cost_fields_v1 (none for other roles).
export function withCosts<P extends { id: string }>(products: readonly P[], costs: readonly ProductCostRow[]): (P & Pick<ProductCostRow, 'food_cost_net_cents' | 'packaging_cost_net_cents'>)[] {
  const byId = new Map(costs.map(c => [c.product_id, c]));
  return products.map(p => ({ ...p, food_cost_net_cents: byId.get(p.id)?.food_cost_net_cents ?? null, packaging_cost_net_cents: byId.get(p.id)?.packaging_cost_net_cents ?? null }));
}

export function settingsFrom(row: SettingsRow | null | undefined): CalculationSettings {
  if (!row) return DEFAULT_SETTINGS;
  const target = row.target_margin_percent == null ? null : Number(row.target_margin_percent);
  return { paymentFeePercent: Number(row.payment_fee_percent) || 0, targetMarginPercent: target != null && Number.isFinite(target) ? target : null };
}

// "1,5" / "1.25" / "" → a percent with at most two decimals within [0, max]; '' → null; anything else → NaN.
export function parsePercentText(text: string, max: number): number | null {
  const t = text.trim().replace(/\s*%$/, '');
  if (!t) return null;
  if (!/^\d{1,3}([.,]\d{1,2})?$/.test(t)) return NaN;
  const n = Number(t.replace(',', '.'));
  return n <= max ? n : NaN;
}
export const percentText = (n: number | null) => (n == null ? '' : String(n).replace('.', ','));
// The payload of set_calculation_settings_v1, or the German reason it cannot be saved.
export function settingsPayload(feeText: string, targetText: string): { ok: true; payload: { paymentFeePercent: number; targetMarginPercent: number | null } } | { ok: false; error: string } {
  const fee = parsePercentText(feeText, 20), target = parsePercentText(targetText, 100);
  if (Number.isNaN(fee)) return { ok: false, error: 'Die Zahlungsgebühr muss zwischen 0 und 20 % liegen (höchstens zwei Nachkommastellen).' };
  if (Number.isNaN(target)) return { ok: false, error: 'Der Ziel-Deckungsbeitrag muss zwischen 0 und 100 % liegen (höchstens zwei Nachkommastellen) oder leer sein.' };
  return { ok: true, payload: { paymentFeePercent: fee ?? 0, targetMarginPercent: target } };
}

// The payload of set_price_formula_v1 (factor 1 to 20, payment costs 0 to 30 %, at most two decimals; both required), or
// the German reason it cannot be saved.
export function formulaPayload(factorText: string, feeText: string): { ok: true; payload: { priceFactor: number; priceFeePercent: number } } | { ok: false; error: string } {
  const factor = parsePercentText(factorText, PRICE_FACTOR_MAX), fee = parsePercentText(feeText, PRICE_FEE_MAX);
  if (factor === null || Number.isNaN(factor) || factor < PRICE_FACTOR_MIN) return { ok: false, error: `Der Faktor muss zwischen ${PRICE_FACTOR_MIN} und ${PRICE_FACTOR_MAX} liegen (höchstens zwei Nachkommastellen).` };
  if (fee === null || Number.isNaN(fee)) return { ok: false, error: `Die Zahlungskosten der Preisformel müssen zwischen 0 und ${PRICE_FEE_MAX} % liegen (höchstens zwei Nachkommastellen).` };
  return { ok: true, payload: { priceFactor: factor, priceFeePercent: fee } };
}

// The purchase price of the product form typed gross, as the supplier bills it (owner's word of 04.11.2026): the net
// one that is stored (purchase_price_net_cents), the gross without the product's VAT rate, rounded half up to the cent,
// in the net field's format ("2,14" at 7 % → "2.00"); '' when the gross is empty or unusable or the rate is outside 0–100 %.
export function purchaseNetFromGross(grossText: string, taxRate: number): string {
  const gross = parseEuro(grossText);
  if (gross === null || Number.isNaN(gross) || !Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) return '';
  return (Math.round(gross * 10000 / (10000 + Math.round(taxRate * 100))) / 100).toFixed(2);
}

// The cost fields of the product form ('' = empty) and the payload of set_product_costs_v1, or the German reason.
export const costText = (cents: number | null) => centsText(cents);
export function costsPayload(foodText: string, packagingText: string): { ok: true; payload: { foodCostNetCents: number | null; packagingCostNetCents: number | null } } | { ok: false; error: string } {
  const food = parseEuro(foodText), packaging = parseEuro(packagingText);
  if (Number.isNaN(food) || Number.isNaN(packaging)) return { ok: false, error: 'Wareneinsatz und Verpackung: Betrag in Euro, z. B. 2,20 (höchstens 9.999,99 €).' };
  return { ok: true, payload: { foodCostNetCents: food, packagingCostNetCents: packaging } };
}
export const costsChanged = (row: Pick<ProductCostRow, 'food_cost_net_cents' | 'packaging_cost_net_cents'> | undefined, payload: { foodCostNetCents: number | null; packagingCostNetCents: number | null }) =>
  (row?.food_cost_net_cents ?? null) !== payload.foodCostNetCents || (row?.packaging_cost_net_cents ?? null) !== payload.packagingCostNetCents;
// set_product_costs_v1 only after product_cost_fields_v1 succeeded for the current manager session (never wipe from an unloaded form).
export const shouldSaveCosts = (costsLoaded: boolean, row: Pick<ProductCostRow, 'food_cost_net_cents' | 'packaging_cost_net_cents'> | undefined, payload: { foodCostNetCents: number | null; packagingCostNetCents: number | null }) =>
  costsLoaded && costsChanged(row, payload);
export const percent = (n: number | null) => (n == null ? '–' : `${n.toFixed(1).replace('.', ',')} %`);
// incomplete detail: "Ohne Wareneinsatz" only when a food cost is missing; empty required slots use "Kosten fehlen".
export const missingCostsLabel = (row: Pick<CalculationRow, 'foodCents' | 'missing'>) => {
  if (row.missing.length === 0) return null;
  const slotGap = row.missing.some(m => m.endsWith(': kein Produkt'));
  return `${slotGap || row.foodCents != null ? 'Kosten fehlen' : 'Ohne Wareneinsatz'}: ${row.missing.join(', ')}`;
};

// Everything the view needs, read for one tenant. Costs and settings come back only for owners and admins (the view is
// theirs); for anyone else the products would show without costs.
type Answer<T> = { data: T | null; error: { message: string } | null };
export type CalculationCategory = { id: string; name: string; sort_order: number };
export async function loadCalculation(db: any, tenantId: string): Promise<{ input: CalculationInput; categories: CalculationCategory[]; formula: PriceFormula } | { error: string }> {
  const [products, internal, costs, menus, slots, items, links, settings, categories] = await Promise.all([
    db.from('products').select('id,name,category_id,price_cents,selling_price_gross_cents,tax_rate,sort_order').eq('tenant_id', tenantId),
    db.rpc('product_internal_fields_v1', { p_tenant_id: tenantId }),
    db.rpc('product_cost_fields_v1', { p_tenant_id: tenantId }),
    db.from('product_bundles').select('product_id,pricing_mode,pricing_percent,pricing_amount_cents').eq('tenant_id', tenantId),
    db.from('product_option_groups').select('*').eq('tenant_id', tenantId).eq('kind', 'bundle_slot'),
    db.from('product_option_group_items').select('*').eq('tenant_id', tenantId).order('sort_order'),
    db.from('product_option_group_products').select('group_id,product_id,sort_order').eq('tenant_id', tenantId),
    db.from('tenant_calculation_settings').select('payment_fee_percent,target_margin_percent,price_factor,price_fee_percent').eq('tenant_id', tenantId).maybeSingle(),
    db.from('categories').select('id,name,sort_order').eq('tenant_id', tenantId),
  ]) as Answer<any>[];
  const failed = [products, internal, costs, menus, slots, items, links, settings, categories].find(a => a.error);
  if (failed) return { error: failed.error!.message };
  const purchase = new Map<string, number | null>((internal.data ?? []).map((r: { product_id: string; purchase_price_net_cents: number | null }) => [r.product_id, r.purchase_price_net_cents]));
  const rows = withCosts((products.data ?? []) as Omit<CalculationProduct, 'purchase_price_net_cents' | 'food_cost_net_cents' | 'packaging_cost_net_cents'>[], costs.data ?? [])
    .map(p => ({ ...p, purchase_price_net_cents: purchase.get(p.id) ?? null }));
  return {
    input: { products: rows, menus: menus.data ?? [], slots: slots.data ?? [], slotItems: items.data ?? [], slotLinks: links.data ?? [], settings: settingsFrom(settings.data) },
    categories: categories.data ?? [],
    formula: formulaFrom(settings.data),
  };
}

export async function saveSettings(db: any, tenantId: string, payload: { paymentFeePercent: number; targetMarginPercent: number | null }): Promise<string | null> {
  const { error } = await db.rpc('set_calculation_settings_v1', { p_tenant_id: tenantId, p_settings: payload, p_source: 'admin_ui' });
  return error ? refusal(error) : null;
}
export async function saveFormula(db: any, tenantId: string, payload: { priceFactor: number; priceFeePercent: number }): Promise<string | null> {
  const { error } = await db.rpc('set_price_formula_v1', { p_tenant_id: tenantId, p_settings: payload, p_source: 'admin_ui' });
  return error ? refusal(error) : null;
}
export async function saveCosts(db: any, tenantId: string, productId: string, payload: { foodCostNetCents: number | null; packagingCostNetCents: number | null }): Promise<string | null> {
  const { error } = await db.rpc('set_product_costs_v1', { p_tenant_id: tenantId, p_product_id: productId, p_costs: payload, p_source: 'admin_ui' });
  return error ? refusal(error) : null;
}
export function refusal(error: { code?: string; message?: string }): string {
  if (error.code === '42501') return 'Kosten und Kalkulation dürfen nur Inhaber und Admins eines aktiven Betriebs ändern.';
  if (error.code === '22023') return 'Ungültige Werte, bitte die Eingaben prüfen.';
  if (error.code === 'P0002') return 'Das Produkt gibt es nicht mehr.';
  return error.message ?? 'Speichern fehlgeschlagen.';
}
