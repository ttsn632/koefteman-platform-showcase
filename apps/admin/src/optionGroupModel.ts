// Option groups in the admin (Sortiment → Extras & Optionen, docs/OPTION_RULES.md): the editor's form, its checks
// (the same as save_option_group_v1), the payload of that audited RPC and the texts of the list. Pure functions only,
// so the rules are unit-testable without a browser; OptionCatalog.tsx renders them.

import type { ProductImageColumns } from './productImage';

export type OptionGroupRow = {
  id: string; name: string; description: string | null; min_selections: number; max_selections: number | null; is_required: boolean; is_active: boolean;
  sort_order: number; free_selection_count: number; charge_additional_from_product: boolean; show_images: boolean; show_descriptions: boolean;
  source_category_id: string | null;
};
export type OptionItemRow = {
  id: string; group_id: string; name: string; linked_product_id: string | null; price_delta_cents: number; price_override_cents: number | null;
  max_quantity: number; default_selected: boolean; is_active: boolean; sort_order: number;
};
// show_in_menus: the group also shows with the product inside a menu / combo ("auch bei Combos und Menüs anzeigen").
export type GroupLink = { group_id: string; product_id: string; show_in_menus: boolean };
export type CatalogProduct = { id: string; name: string; category_id: string | null; price_cents: number | null; selling_price_gross_cents: number | null; image_url: string | null; is_available: boolean; is_sold_out: boolean }
  // The photo of the product, the image of its options (docs/OPTION_RULES.md, "Bilder der Optionen").
  & ProductImageColumns;
export type CatalogCategory = { id: string; name: string; is_active: boolean };

// One option of the editor: a catalog product with its settings in this group. The surcharge is the text of the
// input ('' = the product's own price).
export type ItemForm = { productId: string; surcharge: string; maxQuantity: number; defaultSelected: boolean; isActive: boolean };
export type GroupForm = {
  id: string | null; name: string; description: string; multiple: boolean; isRequired: boolean; minSelections: number; maxSelections: number | null;
  freeSelectionCount: number; chargeAdditional: boolean; showImages: boolean; showDescriptions: boolean; isActive: boolean;
  source: 'products' | 'category'; categoryId: string; items: ItemForm[]; productIds: string[]; menuProductIds: string[];
};

export const MAX_UNITS = 20;
export const productPrice = (p: Pick<CatalogProduct, 'price_cents' | 'selling_price_gross_cents'> | undefined) => p?.selling_price_gross_cents ?? p?.price_cents ?? 0;
export const euro = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;
// "1,50", "1.5", "2" → cents; '' → null (the product's price); anything else → NaN.
export function parseEuro(text: string): number | null {
  const t = text.trim().replace(/\s*€$/, '');
  if (!t) return null;
  if (!/^\d{1,4}([.,]\d{1,2})?$/.test(t)) return NaN;
  return Math.round(Number(t.replace(',', '.')) * 100);
}
export const centsText = (cents: number | null) => (cents == null ? '' : (cents / 100).toFixed(2).replace('.', ','));

export const newItem = (productId: string): ItemForm => ({ productId, surcharge: '', maxQuantity: 1, defaultSelected: false, isActive: true });
export function newGroupForm(): GroupForm {
  return { id: null, name: '', description: '', multiple: false, isRequired: false, minSelections: 0, maxSelections: 1, freeSelectionCount: 0,
    chargeAdditional: true, showImages: false, showDescriptions: false, isActive: true, source: 'products', categoryId: '', items: [], productIds: [], menuProductIds: [] };
}

// The form of a saved group: its options that are products, in their order (options without a product are kept by
// the RPC and not edited here), the products it is offered with and those of them where it also shows in menus.
export function groupForm(row: OptionGroupRow, items: readonly OptionItemRow[], links: readonly GroupLink[], products: readonly CatalogProduct[]): GroupForm {
  const own = items.filter(i => i.group_id === row.id && i.linked_product_id).sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
  const first = products.find(p => p.id === own[0]?.linked_product_id);
  return {
    id: row.id, name: row.name, description: row.description ?? '', multiple: row.max_selections !== 1, isRequired: row.is_required,
    minSelections: row.min_selections, maxSelections: row.max_selections, freeSelectionCount: row.free_selection_count,
    chargeAdditional: row.charge_additional_from_product, showImages: row.show_images, showDescriptions: row.show_descriptions, isActive: row.is_active,
    source: row.source_category_id ? 'category' : 'products', categoryId: row.source_category_id ?? first?.category_id ?? '',
    items: own.map(i => ({ productId: i.linked_product_id!, surcharge: centsText(i.price_override_cents), maxQuantity: i.max_quantity, defaultSelected: i.default_selected, isActive: i.is_active })),
    productIds: links.filter(l => l.group_id === row.id).map(l => l.product_id),
    menuProductIds: links.filter(l => l.group_id === row.id && l.show_in_menus).map(l => l.product_id),
  };
}

// Single choice = exactly one option at most (no repeats); switching back to multiple keeps the numbers.
export function setMultiple(form: GroupForm, multiple: boolean): GroupForm {
  if (multiple) return { ...form, multiple, maxSelections: form.maxSelections === 1 ? Math.min(MAX_UNITS, Math.max(2, form.items.length)) : form.maxSelections };
  return { ...form, multiple, maxSelections: 1, minSelections: Math.min(form.minSelections, 1), freeSelectionCount: Math.min(form.freeSelectionCount, 1),
    items: form.items.map(i => ({ ...i, maxQuantity: 1 })), };
}

// The part of a form these helpers work on; a menu slot (menuModel.ts) has the same fields, so groups and slots share
// them (one selection engine).
type Picks = Pick<GroupForm, 'source' | 'categoryId' | 'items'>;

// With a category as source the options are all of that category's products (the ones already set keep their
// settings, new ones are added at the end); with a list they stay as chosen.
export function withCategory<F extends Picks>(form: F, categoryId: string, products: readonly CatalogProduct[]): F {
  if (form.source !== 'category') return { ...form, categoryId };
  const inCategory = products.filter(p => p.category_id === categoryId).map(p => p.id);
  const kept = form.items.filter(i => inCategory.includes(i.productId));
  return { ...form, categoryId, items: [...kept, ...inCategory.filter(id => !kept.some(i => i.productId === id)).map(newItem)] };
}
export function setSource<F extends Picks>(form: F, source: GroupForm['source'], products: readonly CatalogProduct[]): F {
  return source === 'category' ? withCategory({ ...form, source }, form.categoryId, products) : { ...form, source };
}
export function toggleProduct<F extends Picks>(form: F, productId: string): F {
  return form.items.some(i => i.productId === productId) ? { ...form, items: form.items.filter(i => i.productId !== productId) } : { ...form, items: [...form.items, newItem(productId)] };
}
export function moveItem<F extends Picks>(form: F, productId: string, step: -1 | 1): F {
  const from = form.items.findIndex(i => i.productId === productId), to = from + step;
  if (from < 0 || to < 0 || to >= form.items.length) return form;
  const items = [...form.items];
  [items[from], items[to]] = [items[to], items[from]];
  return { ...form, items };
}
export const updateItem = <F extends Picks>(form: F, productId: string, patch: Partial<ItemForm>): F =>
  ({ ...form, items: form.items.map(i => (i.productId === productId ? { ...i, ...patch } : i)) });

// "Angeboten bei": a product ticked on also shows the group in menus (the second box starts ticked), one ticked off
// loses both; the second box only changes whether the group shows with the product inside a menu / combo.
export function toggleOffered(form: GroupForm, productId: string): GroupForm {
  return form.productIds.includes(productId)
    ? { ...form, productIds: form.productIds.filter(x => x !== productId), menuProductIds: form.menuProductIds.filter(x => x !== productId) }
    : { ...form, productIds: [...form.productIds, productId], menuProductIds: [...form.menuProductIds.filter(x => x !== productId), productId] };
}
export const toggleInMenus = (form: GroupForm, productId: string): GroupForm => ({ ...form,
  menuProductIds: form.menuProductIds.includes(productId) ? form.menuProductIds.filter(x => x !== productId) : [...form.menuProductIds, productId] });
// Several choices, but none of the options may be chosen twice: "Höchstens 3" then means three different options, which
// reads like "3× Extra Fleisch" unless the editor says so.
export function onceEach(form: Pick<GroupForm, 'multiple' | 'maxSelections' | 'items'>) {
  const active = form.items.filter(i => i.isActive);
  return form.multiple && (form.maxSelections === null || form.maxSelections > 1) && active.length > 0 && active.every(i => i.maxQuantity === 1);
}

export const minimumUnits = (form: Pick<GroupForm, 'isRequired' | 'minSelections'>) => (form.isRequired ? Math.max(1, form.minSelections) : form.minSelections);

// The checks of save_option_group_v1, with a message for the owner (null = fine).
export function groupProblem(form: GroupForm, products: readonly CatalogProduct[]): string | null {
  const max = form.multiple ? form.maxSelections : 1, min = minimumUnits(form);
  const whole = (n: number) => Number.isInteger(n) && n >= 0;
  if (!form.name.trim()) return 'Bitte gib der Gruppe einen Namen.';
  if (form.name.trim().length > 80) return 'Der Name darf höchstens 80 Zeichen haben.';
  if (form.description.trim().length > 300) return 'Die Beschreibung darf höchstens 300 Zeichen haben.';
  if (!whole(min) || min > MAX_UNITS) return `Die Mindestauswahl muss zwischen 0 und ${MAX_UNITS} liegen.`;
  if (max !== null && (!Number.isInteger(max) || max < 1 || max > MAX_UNITS)) return `Die Höchstauswahl muss zwischen 1 und ${MAX_UNITS} liegen.`;
  if (max !== null && min > max) return `Die Mindestauswahl (${min}) ist größer als die Höchstauswahl (${max}).`;
  if (!whole(form.freeSelectionCount) || form.freeSelectionCount > MAX_UNITS) return `„Inklusive“ muss zwischen 0 und ${MAX_UNITS} liegen.`;
  if (max !== null && form.freeSelectionCount > max) return `Es können höchstens ${max} Auswahlen inklusive sein.`;
  if (form.source === 'category' && !form.categoryId) return 'Bitte wähle die Kategorie, deren Produkte angeboten werden.';
  if (!form.items.length) return 'Bitte wähle mindestens ein Produkt als Option.';
  for (const item of form.items) {
    const name = products.find(p => p.id === item.productId)?.name ?? 'Eine Option';
    const surcharge = parseEuro(item.surcharge);
    if (Number.isNaN(surcharge) || (surcharge !== null && surcharge > 100000)) return `${name}: Bitte gib den Aufpreis als Betrag ein, z. B. 1,50 (leer = Produktpreis).`;
    if (!Number.isInteger(item.maxQuantity) || item.maxQuantity < 1 || item.maxQuantity > MAX_UNITS) return `${name}: „Max. pro Option“ muss zwischen 1 und ${MAX_UNITS} liegen.`;
    if (max !== null && item.maxQuantity > max) return `${name}: Mehr als ${max}× passt nicht in die Gruppe (höchstens ${max} Auswahlen).`;
  }
  const active = form.items.filter(i => i.isActive);
  if (!active.length) return 'Mindestens eine Option muss aktiv sein.';
  if (max !== null && active.filter(i => i.defaultSelected).length > max) return `Es können höchstens ${max} Optionen vorausgewählt sein.`;
  if (min > active.reduce((sum, i) => sum + i.maxQuantity, 0)) return `Mit diesen Optionen kann niemand ${min} Auswahlen treffen.`;
  return null;
}

// The payload of save_option_group_v1 (key for key as the RPC checks it).
export function groupPayload(form: GroupForm) {
  const max = form.multiple ? form.maxSelections : 1;
  return {
    id: form.id, name: form.name.trim(), description: form.description.trim() || null, isRequired: form.isRequired, minSelections: minimumUnits(form),
    maxSelections: max, freeSelectionCount: form.freeSelectionCount, chargeAdditional: form.chargeAdditional, showImages: form.showImages,
    showDescriptions: form.showDescriptions, isActive: form.isActive, sourceCategoryId: form.source === 'category' ? form.categoryId : null,
    items: form.items.map(i => ({ productId: i.productId, priceOverrideCents: parseEuro(i.surcharge), maxQuantity: form.multiple ? i.maxQuantity : 1,
      defaultSelected: i.defaultSelected, isActive: i.isActive })),
    productIds: form.productIds, menuProductIds: form.productIds.filter(id => form.menuProductIds.includes(id)),
  };
}

// The RPC's refusals in German; anything else as the database said it.
const REFUSALS: [RegExp, string][] = [
  [/Only owners and admins/i, 'Nur Inhaber und Admins eines aktiven Betriebs können Optionsgruppen ändern.'],
  [/unknown product/, 'Ein Produkt gibt es in diesem Betrieb nicht (mehr). Bitte lade die Seite neu.'],
  [/unknown category/, 'Die Kategorie gibt es in diesem Betrieb nicht (mehr). Bitte lade die Seite neu.'],
  [/product not in source category/, 'Ein Produkt gehört nicht (mehr) zur gewählten Kategorie. Bitte lade die Seite neu.'],
  [/option group not found/, 'Die Gruppe gibt es unter Optionen nicht (mehr). Menü-Slots änderst du unter Sortiment → Menüs / Combos.'],
  [/option group has no options/, 'Mindestens eine Option muss aktiv sein.'],
  [/option group minimum not reachable/, 'Mit diesen Optionen kann niemand die Mindestauswahl treffen.'],
  [/invalid option group/, 'Die Einstellungen passen nicht zusammen. Bitte prüfe Auswahl, Inklusive und „Max. pro Option“.'],
];
export function optionGroupError(error: { message?: string } | null | undefined): string {
  const message = error?.message ?? '';
  return REFUSALS.find(([pattern]) => pattern.test(message))?.[1] ?? (message || 'Speichern fehlgeschlagen.');
}

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { message: string } | null }> };
export async function saveOptionGroup(db: RpcClient, tenantId: string, form: GroupForm): Promise<string> {
  const { data, error } = await db.rpc('save_option_group_v1', { p_tenant_id: tenantId, p_group: groupPayload(form), p_source: 'admin_ui' });
  if (error) throw new Error(optionGroupError(error));
  return data?.savedId as string;
}

// The rule of a group in the list: "Pflicht · Wähle 1", "Optional · bis zu 3 · 1 inklusive · weitere zum Produktpreis".
export function ruleSummary(row: Pick<OptionGroupRow, 'is_required' | 'min_selections' | 'max_selections' | 'free_selection_count' | 'charge_additional_from_product'>) {
  const min = row.is_required ? Math.max(1, row.min_selections) : row.min_selections, max = row.max_selections;
  const choose = max === 1 ? 'Einfachauswahl' : max !== null && min === max ? `genau ${max}` : max !== null ? (min > 0 ? `${min} bis ${max}` : `bis zu ${max}`) : min > 0 ? `mindestens ${min}` : 'beliebig viele';
  const parts = [row.is_required ? 'Pflicht' : 'Optional', choose];
  if (row.free_selection_count > 0) parts.push(`${row.free_selection_count} inklusive`);
  parts.push(row.charge_additional_from_product ? (row.free_selection_count > 0 ? 'weitere mit Aufpreis' : 'mit Aufpreis') : 'ohne Aufpreis');
  return parts.join(' · ');
}

// What a customer pays for one option in the shop (before "inklusive"): its surcharge in this group, else its
// product's price; nothing when the group charges nothing.
export function optionCharge(form: Pick<GroupForm, 'chargeAdditional'>, item: Pick<ItemForm, 'surcharge'>, product: CatalogProduct | undefined) {
  if (!form.chargeAdditional) return 0;
  const surcharge = parseEuro(item.surcharge);
  return surcharge !== null && !Number.isNaN(surcharge) ? surcharge : productPrice(product);
}
