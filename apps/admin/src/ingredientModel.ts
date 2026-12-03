// Verwaltung -> Zutaten (docs/ZUTATEN.md, migration 202611052001): the ingredients a business buys (not its products),
// each with what the supplier sells (unit and quantity), its gross price and, optionally, the supplier. Owners and
// admins read the table (RLS) and write through save_ingredient_v1 / delete_ingredient_v1, the same audited RPCs an
// API client calls; Usta (source 'ai') is refused, the owner types the prices. No recipes, no link to products, no
// change to a product's price or EK: those are later steps.

export type PurchaseUnit = 'kg' | 'g' | 'l' | 'ml' | 'piece' | 'pack';
export const PURCHASE_UNITS: readonly PurchaseUnit[] = ['kg', 'g', 'l', 'ml', 'piece', 'pack'];
export const UNIT_LABELS: Record<PurchaseUnit, string> = { kg: 'kg', g: 'g', l: 'l', ml: 'ml', piece: 'Stück', pack: 'Packung' };
// The unit a price per unit is shown in: grams per kilogram and millilitres per litre, the others as bought.
const PER_UNIT: Record<PurchaseUnit, { label: string; factor: number }> = {
  kg: { label: 'kg', factor: 1 }, g: { label: 'kg', factor: 1000 }, l: { label: 'l', factor: 1 }, ml: { label: 'l', factor: 1000 },
  piece: { label: 'Stück', factor: 1 }, pack: { label: 'Packung', factor: 1 },
};

export type Ingredient = {
  id: string; name: string; purchaseUnit: PurchaseUnit; purchaseQuantity: number; grossPriceCents: number | null; supplier: string | null;
  updatedAt: string | null;
};
// The form of the edit panel, as typed (German decimal comma allowed).
export type IngredientForm = { name: string; purchaseUnit: PurchaseUnit; quantity: string; price: string; supplier: string };
export const EMPTY_FORM: IngredientForm = { name: '', purchaseUnit: 'kg', quantity: '1', price: '', supplier: '' };

export const NAME_MAX = 120;
export const SUPPLIER_MAX = 120;
export const QUANTITY_MAX = 100000;
export const PRICE_MAX_CENTS = 10000000;

const isUnit = (value: unknown): value is PurchaseUnit => typeof value === 'string' && (PURCHASE_UNITS as string[]).includes(value);

// A row of public.ingredients (or the RPC answer) as the page uses it; null when it is not an ingredient.
export function normalizeIngredient(row: Record<string, unknown> | null | undefined): Ingredient | null {
  if (!row || typeof row !== 'object') return null;
  const unit = row.purchase_unit ?? row.purchaseUnit;
  const quantity = Number(row.purchase_quantity ?? row.purchaseQuantity);
  const price = row.gross_price_cents ?? row.grossPriceCents;
  const supplier = row.supplier;
  if (typeof row.id !== 'string' || typeof row.name !== 'string' || !isUnit(unit) || !(quantity > 0)) return null;
  return {
    id: row.id, name: row.name, purchaseUnit: unit, purchaseQuantity: quantity,
    grossPriceCents: price === null || price === undefined ? null : Number(price),
    supplier: typeof supplier === 'string' && supplier ? supplier : null,
    updatedAt: typeof (row.updated_at ?? row.updatedAt) === 'string' ? String(row.updated_at ?? row.updatedAt) : null,
  };
}

const collator = new Intl.Collator('de-DE', { sensitivity: 'base' });
export const sortIngredients = (list: Ingredient[]) => [...list].sort((a, b) => collator.compare(a.name, b.name));

// "12,90" / "12.90" / "12" / "1.290,50" -> cents; '' -> null (no price yet); anything else -> undefined.
export function parseEuro(input: string): number | null | undefined {
  const text = input.trim().replace(/\s|€/g, '');
  if (!text) return null;
  let normalized = text;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(text)) normalized = text.replace(/\./g, '').replace(',', '.');
  else if (/^\d+(,\d{1,2})?$/.test(text)) normalized = text.replace(',', '.');
  else if (!/^\d+(\.\d{1,2})?$/.test(text)) return undefined;
  const cents = Math.round(Number(normalized) * 100);
  return Number.isSafeInteger(cents) ? cents : undefined;
}

// "0,5" / "10" / "2.25" / "1.000" (thousands) -> number with at most three decimals; anything else (also 0) -> undefined.
export function parseQuantity(input: string): number | undefined {
  const trimmed = input.trim();
  const text = /^[1-9]\d{0,2}(\.\d{3})+$/.test(trimmed) ? trimmed.replace(/\./g, '') : trimmed.replace(',', '.');
  if (!/^\d+(\.\d{1,3})?$/.test(text)) return undefined;
  const value = Number(text);
  return value > 0 && value <= QUANTITY_MAX ? value : undefined;
}

const decimal = (value: number, digits: number) => value.toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: digits });
export const euro = (cents: number) => (cents / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
// "10 kg", "0,5 l", "50 Stück", "1 Packung".
export const purchaseText = (i: Pick<Ingredient, 'purchaseUnit' | 'purchaseQuantity'>) => `${decimal(i.purchaseQuantity, 3)} ${UNIT_LABELS[i.purchaseUnit]}`;
// The gross price per kg, l, piece or pack ("2,58 €/kg"); null without a price.
export function unitPriceText(i: Pick<Ingredient, 'purchaseUnit' | 'purchaseQuantity' | 'grossPriceCents'>) {
  if (i.grossPriceCents === null) return null;
  const per = PER_UNIT[i.purchaseUnit];
  return `${euro(Math.round(i.grossPriceCents / (i.purchaseQuantity / per.factor)))}/${per.label}`;
}

export function formOf(i: Ingredient): IngredientForm {
  return {
    name: i.name, purchaseUnit: i.purchaseUnit, quantity: decimal(i.purchaseQuantity, 3).replace(/\./g, ''),
    price: i.grossPriceCents === null ? '' : (i.grossPriceCents / 100).toFixed(2).replace('.', ','), supplier: i.supplier ?? '',
  };
}

const clean = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ');

// The problem that keeps the form from saving, '' when none. list: the business's ingredients (for the name check).
export function ingredientFormProblem(form: IngredientForm, list: Ingredient[] = [], id: string | null = null) {
  const name = clean(form.name);
  if (!name) return 'Bitte einen Namen eingeben.';
  if (name.length > NAME_MAX) return `Der Name hat höchstens ${NAME_MAX} Zeichen.`;
  if (list.some(i => i.id !== id && i.name.toLocaleLowerCase('de-DE') === name.toLocaleLowerCase('de-DE'))) return `„${name}“ gibt es schon.`;
  if (!isUnit(form.purchaseUnit)) return 'Bitte eine Einheit wählen.';
  if (parseQuantity(form.quantity) === undefined) return 'Die Menge ist eine Zahl über 0 mit höchstens drei Nachkommastellen, z. B. 10 oder 0,5.';
  const price = parseEuro(form.price);
  if (price === undefined || (price !== null && price > PRICE_MAX_CENTS)) return 'Der Bruttopreis ist ein Betrag in Euro, z. B. 12,90 (oder leer lassen).';
  if (clean(form.supplier).length > SUPPLIER_MAX) return `Der Lieferant hat höchstens ${SUPPLIER_MAX} Zeichen.`;
  return '';
}

// The p_ingredient of save_ingredient_v1 for a form without problems.
export function ingredientPayload(form: IngredientForm) {
  return {
    name: clean(form.name), purchaseUnit: form.purchaseUnit, purchaseQuantity: parseQuantity(form.quantity) ?? 0,
    grossPriceCents: parseEuro(form.price) ?? null, supplier: clean(form.supplier) || null,
  };
}

type DbError = { code?: string; message?: string; hint?: string };
type Db = {
  from(table: string): any;
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: DbError | null }>;
};

export function ingredientErrorMessage(error: DbError) {
  switch (error.hint) {
    case 'duplicate_name': return 'Diese Zutat gibt es schon.';
    case 'invalid_ingredient': return 'Bitte Name, Einheit, Menge und Preis prüfen.';
    case 'not_found': return 'Diese Zutat gibt es nicht mehr. Bitte die Seite neu laden.';
    case 'ai_not_allowed': return 'Einkaufspreise tragen Inhaber und Admins selbst ein.';
  }
  if (error.code === '42501') return 'Dafür fehlt die Berechtigung (nur Inhaber und Admins eines aktiven Betriebs).';
  return 'Nicht gespeichert. Bitte erneut versuchen.';
}

export async function loadIngredients(db: Db, tenantId: string): Promise<Ingredient[]> {
  const { data, error } = await db.from('ingredients').select('id,name,purchase_unit,purchase_quantity,gross_price_cents,supplier,updated_at')
    .eq('tenant_id', tenantId).order('name');
  if (error) throw new Error('Die Zutaten konnten nicht geladen werden.');
  return sortIngredients(((data ?? []) as Record<string, unknown>[]).map(normalizeIngredient).filter((i): i is Ingredient => i !== null));
}

export async function saveIngredient(db: Db, tenantId: string, id: string | null, form: IngredientForm): Promise<Ingredient> {
  const { data, error } = await db.rpc('save_ingredient_v1',
    { p_tenant_id: tenantId, p_ingredient_id: id, p_ingredient: ingredientPayload(form), p_source: 'admin_ui' });
  if (error) throw new Error(ingredientErrorMessage(error));
  const saved = normalizeIngredient(data as Record<string, unknown>);
  if (!saved) throw new Error('Nicht gespeichert. Bitte erneut versuchen.');
  return saved;
}

export async function deleteIngredient(db: Db, tenantId: string, id: string): Promise<void> {
  const { error } = await db.rpc('delete_ingredient_v1', { p_tenant_id: tenantId, p_ingredient_id: id, p_source: 'admin_ui' });
  if (error) throw new Error(ingredientErrorMessage(error));
}

// The list filtered by name or supplier (search field of the table).
export function filterIngredients(list: Ingredient[], query: string) {
  const q = query.trim().toLocaleLowerCase('de-DE');
  if (!q) return list;
  return list.filter(i => i.name.toLocaleLowerCase('de-DE').includes(q) || (i.supplier ?? '').toLocaleLowerCase('de-DE').includes(q));
}

// The foot line: "12 Zutaten · 3 ohne Preis".
export function ingredientCountText(list: Ingredient[]) {
  const missing = list.filter(i => i.grossPriceCents === null).length;
  const count = list.length === 1 ? '1 Zutat' : `${list.length} Zutaten`;
  return missing ? `${count} · ${missing} ohne Preis` : count;
}
