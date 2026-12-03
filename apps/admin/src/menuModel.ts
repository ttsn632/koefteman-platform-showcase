// Menus / combos in the admin (Sortiment → Menüs / Combos, docs/MENUES.md): the editor's form, its checks (the same as
// save_product_bundle_v1), the payload of that audited RPC, the price check and the texts of the list. A menu is a
// product with slots; a slot is an option group of kind bundle_slot, so the list helpers of optionGroupModel.ts work on
// slots too. Pure functions only, so the rules are unit-testable without a browser; MenuCatalog.tsx renders them.
// The price mode (fixed menu price, or the sum of the chosen products minus % / amount, migration 202610241702) is saved
// by set_menu_pricing_v1 after the menu.
import { menuPrice, type MenuPricingMode } from '@koefteman/orders/menus';
import {
  centsText, euro, minimumUnits, parseEuro, productPrice, MAX_UNITS,
  type CatalogCategory, type CatalogProduct, type ItemForm, type OptionGroupRow, type OptionItemRow,
} from './optionGroupModel';

export type MenuProduct = CatalogProduct & { description: string | null; tax_rate: number | string };
export type SlotRow = OptionGroupRow & { kind: string };
export type SlotLink = { group_id: string; product_id: string; sort_order: number };

export type SlotForm = {
  key: string; id: string | null; name: string; description: string; multiple: boolean; isRequired: boolean; minSelections: number;
  maxSelections: number | null; isActive: boolean; source: 'products' | 'category'; categoryId: string; items: ItemForm[];
};
// pricingValue: the percent ("10", "12,5") or the amount ("2,00") of a sum mode; pricingSaved: the mode as loaded
// (pricingKey), so saving calls set_menu_pricing_v1 only when it changed.
export type MenuForm = {
  id: string | null; name: string; description: string; imageUrl: string; price: string; categoryId: string; isAvailable: boolean; slots: SlotForm[];
  pricingMode: MenuPricingMode; pricingValue: string; pricingSaved: string;
};
// A menu's price mode as product_bundles stores it.
export type MenuPricingRow = { pricing_mode: string; pricing_percent: number | string | null; pricing_amount_cents: number | null };
export const PRICING_MODES: readonly { value: MenuPricingMode; label: string }[] = [
  { value: 'fixed_plus_surcharges', label: 'Fester Menüpreis' },
  { value: 'sum_minus_percent', label: 'Summe minus %' },
  { value: 'sum_minus_amount', label: 'Summe minus Betrag' },
];
export const isSumPricing = (form: Pick<MenuForm, 'pricingMode'>) => form.pricingMode !== 'fixed_plus_surcharges';

export const MAX_SLOTS = 10;
export const MENU_CATEGORY = 'Menüs';
// Starting points for a new slot; every value stays editable.
export const SLOT_PRESETS: readonly { name: string; isRequired: boolean; minSelections: number; maxSelections: number | null }[] = [
  { name: 'Hauptgericht', isRequired: true, minSelections: 1, maxSelections: 1 },
  { name: 'Beilage', isRequired: true, minSelections: 1, maxSelections: 1 },
  { name: 'Getränk', isRequired: true, minSelections: 1, maxSelections: 1 },
  { name: 'Extras', isRequired: false, minSelections: 0, maxSelections: 3 },
];

let nextKey = 0;
const slotKey = () => `new-${++nextKey}`;

// The ids of the menus among the products (product_bundles rows).
export const menuIdSet = (bundles: readonly { product_id: string }[]) => new Set(bundles.map(b => b.product_id));
// What a slot may offer: real products that are not menus.
export const slotProducts = (products: readonly CatalogProduct[], menuIds: ReadonlySet<string>) => products.filter(p => !menuIds.has(p.id));

export function newSlotForm(preset: Partial<Pick<SlotForm, 'name' | 'isRequired' | 'minSelections' | 'maxSelections'>> = {}, categoryId = ''): SlotForm {
  const isRequired = preset.isRequired ?? true, maxSelections = preset.maxSelections === undefined ? 1 : preset.maxSelections;
  return { key: slotKey(), id: null, name: preset.name ?? '', description: '', multiple: maxSelections !== 1, isRequired,
    minSelections: preset.minSelections ?? (isRequired ? 1 : 0), maxSelections, isActive: true, source: 'products', categoryId, items: [] };
}

// A new menu: in the category "Menüs" when there is one, not yet in the shop, with a main dish slot to start from.
export function newMenuForm(categories: readonly CatalogCategory[]): MenuForm {
  const menus = categories.find(c => c.name.trim().toLowerCase() === MENU_CATEGORY.toLowerCase());
  return { id: null, name: '', description: '', imageUrl: '', price: '', categoryId: menus?.id ?? '', isAvailable: false, slots: [newSlotForm(SLOT_PRESETS[0])],
    ...pricingFields(null) };
}

// The form's price mode from the stored one (none: the fixed price).
function pricingFields(row: MenuPricingRow | null | undefined): Pick<MenuForm, 'pricingMode' | 'pricingValue' | 'pricingSaved'> {
  const mode: MenuPricingMode = row?.pricing_mode === 'sum_minus_percent' || row?.pricing_mode === 'sum_minus_amount' ? row.pricing_mode : 'fixed_plus_surcharges';
  const value = mode === 'sum_minus_percent' ? String(Number(row?.pricing_percent ?? 0)).replace('.', ',')
    : mode === 'sum_minus_amount' ? centsText(row?.pricing_amount_cents ?? null) : '';
  const form = { pricingMode: mode, pricingValue: value };
  return { ...form, pricingSaved: pricingKey(form) };
}
// "10", "12,5", "12.50" → 10, 12.5; '' → null; anything else → NaN.
export function parsePercent(text: string): number | null {
  const t = text.trim().replace(/\s*%$/, '');
  if (!t) return null;
  return /^\d{1,3}([.,]\d{1,2})?$/.test(t) ? Number(t.replace(',', '.')) : NaN;
}
// The argument of set_menu_pricing_v1 (key for key as the RPC checks it).
export function menuPricingPayload(form: Pick<MenuForm, 'pricingMode' | 'pricingValue'>) {
  return { mode: form.pricingMode, percent: form.pricingMode === 'sum_minus_percent' ? parsePercent(form.pricingValue) : null,
    amountCents: form.pricingMode === 'sum_minus_amount' ? parseEuro(form.pricingValue) : null };
}
export const pricingKey = (form: Pick<MenuForm, 'pricingMode' | 'pricingValue'>) => JSON.stringify(menuPricingPayload(form));
// The price in the menu list: "11,50 €", "Summe −10 %", "Summe −2,00 €".
export function pricingLabel(form: Pick<MenuForm, 'pricingMode' | 'pricingValue' | 'price'>): string {
  if (form.pricingMode === 'sum_minus_percent') return `Summe −${form.pricingValue} %`;
  if (form.pricingMode === 'sum_minus_amount') return `Summe −${form.pricingValue} €`;
  return `${form.price} €`;
}

// The form of a saved menu: its slots in their order, each with the options that are products (in their order).
export function menuForm(product: MenuProduct, groups: readonly SlotRow[], items: readonly OptionItemRow[], links: readonly SlotLink[],
  products: readonly CatalogProduct[], pricing?: MenuPricingRow | null): MenuForm {
  return {
    id: product.id, name: product.name, description: product.description ?? '', imageUrl: product.image_url ?? '', price: centsText(productPrice(product)),
    categoryId: product.category_id ?? '', isAvailable: product.is_available, slots: menuSlots(product.id, groups, links).map(g => slotForm(g, items, products)),
    ...pricingFields(pricing),
  };
}
export function menuSlots<G extends Pick<SlotRow, 'id' | 'kind' | 'sort_order' | 'name'>>(menuId: string, groups: readonly G[], links: readonly SlotLink[]): G[] {
  const order = new Map(links.filter(l => l.product_id === menuId).map(l => [l.group_id, l.sort_order]));
  return groups.filter(g => g.kind === 'bundle_slot' && order.has(g.id))
    .sort((a, b) => order.get(a.id)! - order.get(b.id)! || a.sort_order - b.sort_order || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
function slotForm(row: SlotRow, items: readonly OptionItemRow[], products: readonly CatalogProduct[]): SlotForm {
  const own = items.filter(i => i.group_id === row.id && i.linked_product_id).sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
  const first = products.find(p => p.id === own[0]?.linked_product_id);
  return {
    key: row.id, id: row.id, name: row.name, description: row.description ?? '', multiple: row.max_selections !== 1, isRequired: row.is_required,
    minSelections: row.min_selections, maxSelections: row.max_selections, isActive: row.is_active,
    source: row.source_category_id ? 'category' : 'products', categoryId: row.source_category_id ?? first?.category_id ?? '',
    items: own.map(i => ({ productId: i.linked_product_id!, surcharge: centsText(i.price_override_cents), maxQuantity: i.max_quantity, defaultSelected: i.default_selected, isActive: i.is_active })),
  };
}

// Slots of the form, by key.
export const updateSlot = (form: MenuForm, key: string, change: (slot: SlotForm) => SlotForm): MenuForm =>
  ({ ...form, slots: form.slots.map(s => (s.key === key ? change(s) : s)) });
export function addSlot(form: MenuForm, slot: SlotForm): MenuForm {
  return form.slots.length >= MAX_SLOTS ? form : { ...form, slots: [...form.slots, slot] };
}
export const removeSlot = (form: MenuForm, key: string): MenuForm => ({ ...form, slots: form.slots.filter(s => s.key !== key) });
export function moveSlot(form: MenuForm, key: string, step: -1 | 1): MenuForm {
  const from = form.slots.findIndex(s => s.key === key), to = from + step;
  if (from < 0 || to < 0 || to >= form.slots.length) return form;
  const slots = [...form.slots];
  [slots[from], slots[to]] = [slots[to], slots[from]];
  return { ...form, slots };
}
// Single choice = one product, once; multiple keeps the numbers (at least 2 as the maximum).
export function setSlotMultiple(slot: SlotForm, multiple: boolean): SlotForm {
  if (multiple) return { ...slot, multiple, maxSelections: slot.maxSelections === 1 ? Math.min(MAX_UNITS, Math.max(2, slot.items.length)) : slot.maxSelections };
  return { ...slot, multiple, maxSelections: 1, minSelections: Math.min(slot.minSelections, 1), items: slot.items.map(i => ({ ...i, maxQuantity: 1 })) };
}
// The presets not used yet by a slot of that name.
export const unusedPresets = (form: MenuForm) => SLOT_PRESETS.filter(p => !form.slots.some(s => s.name.trim().toLowerCase() === p.name.toLowerCase()));

const IMAGE_URL = /^(https?:\/\/|\/)\S+$/;
// The checks of save_product_bundle_v1, with a message for the owner (null = fine).
export function menuProblem(form: MenuForm, products: readonly CatalogProduct[], menuIds: ReadonlySet<string>): string | null {
  const name = form.name.trim(), price = parseEuro(form.price), image = form.imageUrl.trim();
  if (!name) return 'Bitte gib dem Menü einen Namen.';
  if (name.length > 80) return 'Der Name darf höchstens 80 Zeichen haben.';
  if (form.description.trim().length > 500) return 'Die Beschreibung darf höchstens 500 Zeichen haben.';
  if (image && (image.length > 2000 || !IMAGE_URL.test(image))) return 'Die Bild-URL muss mit https:// oder / beginnen und darf keine Leerzeichen enthalten.';
  if (form.pricingMode === 'fixed_plus_surcharges' && (price === null || Number.isNaN(price) || price > 100000)) return 'Bitte gib den Menüpreis als Betrag ein, z. B. 11,50.';
  if (form.pricingMode === 'sum_minus_percent') {
    const percent = parsePercent(form.pricingValue);
    if (percent === null || Number.isNaN(percent) || percent <= 0 || percent > 100) return 'Bitte gib den Rabatt auf die Summe in Prozent ein, z. B. 10 (höchstens 100, zwei Nachkommastellen).';
  }
  if (form.pricingMode === 'sum_minus_amount') {
    const amount = parseEuro(form.pricingValue);
    if (amount === null || Number.isNaN(amount) || amount < 1 || amount > 100000) return 'Bitte gib den Rabatt auf die Summe als Betrag ein, z. B. 2,00.';
  }
  if (!form.slots.length) return 'Ein Menü braucht mindestens einen Slot, z. B. „Hauptgericht“.';
  if (form.slots.length > MAX_SLOTS) return `Ein Menü hat höchstens ${MAX_SLOTS} Slots.`;
  if (!form.slots.some(s => s.isActive)) return 'Mindestens ein Slot muss aktiv sein.';
  for (const [index, slot] of form.slots.entries()) {
    const label = slot.name.trim() ? `„${slot.name.trim()}“` : `Slot ${index + 1}`;
    const max = slot.multiple ? slot.maxSelections : 1, min = minimumUnits(slot);
    if (!slot.name.trim()) return `Slot ${index + 1}: Bitte gib dem Slot einen Namen, z. B. „Beilage“.`;
    if (slot.name.trim().length > 80) return `${label}: Der Name darf höchstens 80 Zeichen haben.`;
    if (slot.description.trim().length > 300) return `${label}: Die Beschreibung darf höchstens 300 Zeichen haben.`;
    if (!Number.isInteger(min) || min < 0 || min > MAX_UNITS) return `${label}: Die Mindestauswahl muss zwischen 0 und ${MAX_UNITS} liegen.`;
    if (max !== null && (!Number.isInteger(max) || max < 1 || max > MAX_UNITS)) return `${label}: Die Höchstauswahl muss zwischen 1 und ${MAX_UNITS} liegen.`;
    if (max !== null && min > max) return `${label}: Die Mindestauswahl (${min}) ist größer als die Höchstauswahl (${max}).`;
    if (slot.source === 'category' && !slot.categoryId) return `${label}: Bitte wähle die Kategorie, deren Produkte angeboten werden.`;
    if (!slot.items.length) return `${label}: Bitte wähle mindestens ein Produkt.`;
    if (new Set(slot.items.map(i => i.productId)).size !== slot.items.length) return `${label}: Ein Produkt steht doppelt im Slot.`;
    for (const item of slot.items) {
      const product = products.find(p => p.id === item.productId), itemName = product?.name ?? 'Ein Produkt';
      const surcharge = parseEuro(item.surcharge);
      if (menuIds.has(item.productId)) return `${label}: ${itemName} ist selbst ein Menü. Ein Menü kann kein Menü enthalten.`;
      if (Number.isNaN(surcharge) || (surcharge !== null && surcharge > 100000)) return `${label}: ${itemName}: Bitte gib den Aufpreis als Betrag ein, z. B. 1,00 (leer = im Menüpreis enthalten).`;
      if (!Number.isInteger(item.maxQuantity) || item.maxQuantity < 1 || item.maxQuantity > MAX_UNITS) return `${label}: ${itemName}: „Bis zu“ muss zwischen 1 und ${MAX_UNITS} liegen.`;
      if (max !== null && item.maxQuantity > max) return `${label}: ${itemName}: Mehr als ${max}× passt nicht in den Slot.`;
    }
    const active = slot.items.filter(i => i.isActive);
    if (!active.length) return `${label}: Mindestens ein Produkt muss aktiv sein.`;
    if (max !== null && active.filter(i => i.defaultSelected).length > max) return `${label}: Es können höchstens ${max} Produkte vorausgewählt sein.`;
    if (min > active.reduce((sum, i) => sum + i.maxQuantity, 0)) return `${label}: Mit diesen Produkten kann niemand ${min} auswählen.`;
  }
  return null;
}

// The payload of save_product_bundle_v1 (key for key as the RPC checks it). In a sum mode the menu product's price is
// only nominal (the admin list and HelloCash show it): the cheapest choice by the mode when the products are given.
export function menuPayload(form: MenuForm, products?: readonly CatalogProduct[]) {
  const nominal = isSumPricing(form) ? (products && cheapestChoice(form, products)?.menuCents) ?? parseEuro(form.price) ?? 0 : parseEuro(form.price);
  return {
    id: form.id, name: form.name.trim(), description: form.description.trim() || null, imageUrl: form.imageUrl.trim() || null,
    priceCents: Number.isNaN(nominal) ? 0 : nominal, categoryId: form.categoryId || null, isAvailable: form.isAvailable,
    slots: form.slots.map(s => ({
      id: s.id, name: s.name.trim(), description: s.description.trim() || null, isRequired: s.isRequired, minSelections: minimumUnits(s),
      maxSelections: s.multiple ? s.maxSelections : 1, isActive: s.isActive, sourceCategoryId: s.source === 'category' ? s.categoryId : null,
      items: s.items.map(i => ({ productId: i.productId, priceOverrideCents: parseEuro(i.surcharge), maxQuantity: s.multiple ? i.maxQuantity : 1,
        defaultSelected: i.defaultSelected, isActive: i.isActive })),
    })),
  };
}

// The RPC's refusals in German; anything else as the database said it.
const REFUSALS: [RegExp, string][] = [
  [/Only owners and admins/i, 'Nur Inhaber und Admins eines aktiven Betriebs können Menüs ändern.'],
  [/menu in menu/, 'Ein Menü kann kein Menü enthalten. Bitte entferne das Menü aus dem Slot.'],
  [/menu not found/, 'Das Menü gibt es nicht (mehr). Bitte lade die Seite neu.'],
  [/slot not found/, 'Ein Slot wurde inzwischen gelöscht. Bitte lade die Seite neu.'],
  [/unknown product/, 'Ein Produkt gibt es in diesem Betrieb nicht (mehr). Bitte lade die Seite neu.'],
  [/unknown category/, 'Eine Kategorie gibt es in diesem Betrieb nicht (mehr). Bitte lade die Seite neu.'],
  [/product not in source category/, 'Ein Produkt gehört nicht (mehr) zur gewählten Kategorie. Bitte lade die Seite neu.'],
  [/slot has no products/, 'Jeder Slot braucht mindestens ein aktives Produkt.'],
  [/slot minimum not reachable/, 'In einem Slot kann niemand die Mindestauswahl treffen.'],
  [/menu has no active slot/, 'Mindestens ein Slot muss aktiv sein.'],
  [/invalid menu pricing/, 'Der Preis-Modus passt nicht. Bitte prüfe Prozent bzw. Betrag.'],
  [/invalid menu/, 'Die Einstellungen passen nicht zusammen. Bitte prüfe Preis, Bild-URL und die Auswahl der Slots.'],
];
export function menuError(error: { message?: string } | null | undefined): string {
  const message = error?.message ?? '';
  return REFUSALS.find(([pattern]) => pattern.test(message))?.[1] ?? (message || 'Speichern fehlgeschlagen.');
}

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { message: string } | null }> };
// Saves the menu, then its price mode when that changed (set_menu_pricing_v1, audited like the menu).
export async function saveMenu(db: RpcClient, tenantId: string, form: MenuForm, products?: readonly CatalogProduct[]): Promise<string> {
  const { data, error } = await db.rpc('save_product_bundle_v1', { p_tenant_id: tenantId, p_menu: menuPayload(form, products), p_source: 'admin_ui' });
  if (error) throw new Error(menuError(error));
  const id = data?.savedId as string;
  if (pricingKey(form) !== form.pricingSaved) {
    const priced = await db.rpc('set_menu_pricing_v1', { p_tenant_id: tenantId, p_product_id: id, p_pricing: menuPricingPayload(form), p_source: 'admin_ui' });
    if (priced.error) throw new Error(`Menü gespeichert, den Preis-Modus aber nicht: ${menuError(priced.error)}`);
  }
  return id;
}

// The rule of a slot: "Pflicht · 1 wählen", "Optional · bis zu 3", "Pflicht · 1 bis 2".
export function slotRule(slot: Pick<SlotForm, 'isRequired' | 'minSelections' | 'maxSelections' | 'multiple'>) {
  const min = minimumUnits(slot), max = slot.multiple ? slot.maxSelections : 1;
  const choose = max !== null && min === max ? `${max} wählen` : max !== null ? (min > 0 ? `${min} bis ${max}` : `bis zu ${max}`) : min > 0 ? `mindestens ${min}` : 'beliebig viele';
  return `${slot.isRequired ? 'Pflicht' : 'Optional'} · ${choose}`;
}

// What the customer pays for the cheapest choice and what the same products cost on their own: per active slot the
// minimum units, picking the active, available products with the lowest surcharge (then the lowest price). In a sum
// mode there are no surcharges and the menu costs the chosen products less the percent or amount (menuPrice). null
// when a required choice cannot be made (nothing available) or the price or the mode's value is not valid.
export function cheapestChoice(form: MenuForm, products: readonly CatalogProduct[]): { menuCents: number; singleCents: number } | null {
  const sum = isSumPricing(form);
  const price = sum ? 0 : parseEuro(form.price);
  const pricing = menuPricingPayload(form);
  if (price === null || Number.isNaN(price) || (sum && (pricing.percent ?? pricing.amountCents) === null) || Number.isNaN(pricing.percent ?? pricing.amountCents)) return null;
  let menuCents = price, singleCents = 0;
  for (const slot of form.slots.filter(s => s.isActive)) {
    let left = minimumUnits(slot);
    const offers = slot.items.map(i => ({ item: i, product: products.find(p => p.id === i.productId) }))
      .filter(o => o.item.isActive && o.product && !o.product.is_sold_out)
      .map(o => ({ ...o, surcharge: sum ? 0 : Math.max(0, parseEuro(o.item.surcharge) || 0) }))
      .sort((a, b) => a.surcharge - b.surcharge || productPrice(a.product) - productPrice(b.product));
    for (const o of offers) {
      const take = Math.min(left, slot.multiple ? o.item.maxQuantity : 1);
      menuCents += take * o.surcharge; singleCents += take * productPrice(o.product); left -= take;
      if (!left) break;
    }
    if (left > 0) return null;
  }
  if (sum) menuCents = menuPrice({ priceCents: 0, pricingMode: form.pricingMode, pricingPercent: pricing.percent, pricingAmountCents: pricing.amountCents }, [singleCents]);
  return { menuCents, singleCents };
}

// The text of the price check under the editor.
export function priceCheck(form: MenuForm, products: readonly CatalogProduct[]): { tone: 'info' | 'warn'; text: string } {
  const choice = cheapestChoice(form, products);
  if (!choice) return { tone: 'warn', text: 'Mit den verfügbaren Produkten lässt sich das Menü gerade nicht zusammenstellen.' };
  const saving = choice.singleCents - choice.menuCents;
  return saving > 0
    ? { tone: 'info', text: `Günstigste Wahl: ${euro(choice.menuCents)} statt einzeln ${euro(choice.singleCents)}, der Kunde spart ${euro(saving)}.` }
    : { tone: 'warn', text: `Günstigste Wahl: ${euro(choice.menuCents)}, einzeln ${euro(choice.singleCents)}. Das Menü ist nicht günstiger als die Produkte einzeln.` };
}

// The menu's nominal tax rate as the server sets it: the rate of the first active product of the first active slot.
export function mainDish(form: MenuForm, products: readonly MenuProduct[]): MenuProduct | null {
  for (const slot of form.slots.filter(s => s.isActive)) {
    const item = slot.items.find(i => i.isActive);
    if (item) return products.find(p => p.id === item.productId) ?? null;
  }
  return null;
}

// Sold-out products of the active slots, and the required slots that nobody can complete because of them (the menu is
// then not orderable): "Getränk: Cola ausverkauft".
export function soldOutState(form: Pick<MenuForm, 'slots'>, products: readonly CatalogProduct[]) {
  const byId = new Map(products.map(p => [p.id, p]));
  const slots = form.slots.filter(s => s.isActive).map(s => {
    const active = s.items.filter(i => i.isActive && byId.has(i.productId));
    const soldOut = active.filter(i => byId.get(i.productId)!.is_sold_out).map(i => byId.get(i.productId)!.name);
    const available = active.filter(i => !byId.get(i.productId)!.is_sold_out).reduce((sum, i) => sum + (s.multiple ? i.maxQuantity : 1), 0);
    return { name: s.name, soldOut, blocked: available < minimumUnits(s) };
  });
  return { slots: slots.filter(s => s.soldOut.length || s.blocked), blocked: slots.some(s => s.blocked) };
}
