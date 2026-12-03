// Product options (docs/OPTION_RULES.md). Orders are checked and priced by the database (public.option_selection on
// public.product_option_config, supabase/migrations/202610221201_option_groups_complete.sql, free units since
// 202611281231_option_free_slots_charged_only.sql); optionSelection below
// is the same rule for the product dialog and the cart before the order exists. Both run the cases in
// supabase/tests/option_groups/cases.json. The shop reads the config with get_product_options_v1 (parseOptionConfig).
// Pure functions only.

export type OptionGroupConfig = {
  id: string; name: string; description?: string | null; minSelections: number; maxSelections: number | null; isRequired: boolean;
  freeSelectionCount: number; showImages?: boolean; showDescriptions?: boolean;
};
export type OptionItemConfig = {
  id: string; groupId: string; name: string; description?: string | null; imageUrl?: string | null; linkedProductId?: string | null;
  // The square crop of the linked product's photo (bucket product-images, <tenant>/<uuid>-square.<ext>), or null without
  // one (migration 202611281201_option_item_images.sql): the option tile of the shop, the Theke and the kitchen counter.
  imagePath?: string | null;
  chargeCents: number; taxRate: number | null; maxQuantity: number; defaultSelected?: boolean;
};
// Groups in display order, items in display order within their group.
export type OptionConfig = { groups: OptionGroupConfig[]; items: OptionItemConfig[] };
// One chosen unit: an option chosen twice is two entries.
export type ChosenOption = { id: string; name: string; groupId: string; chargeCents: number; taxRate: number | null };
export type OptionSelection =
  | { ok: true; chargeCents: number; options: ChosenOption[] }
  | { ok: false; error: 'unknown_option'; itemId: string | null }
  | { ok: false; error: 'option_quantity'; itemId: string }
  | { ok: false; error: 'too_few' | 'too_many'; groupId: string };

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n);

// A square product crop's object name in product-images (<tenant uuid>/<uuid>-square.<jpg|png|webp>), else null.
const SQUARE_IMAGE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-square\.(jpg|png|webp)$/;
export const squareImagePath = (path: unknown): string | null => (typeof path === 'string' && SQUARE_IMAGE.test(path) ? path : null);

// The fewest units a group needs: a required group at least one.
export const minimumUnits = (group: Pick<OptionGroupConfig, 'isRequired' | 'minSelections'>) =>
  group.isRequired ? Math.max(1, group.minSelections) : group.minSelections;

function offered(config: OptionConfig) {
  const groups = new Map(config.groups.map((g, pos) => [g.id, { group: g, pos }]));
  return { groups, items: new Map(config.items.filter(i => groups.has(i.groupId)).map(i => [i.id, i])) };
}

// The price of each chosen unit without checking the rules: per group the first freeSelectionCount units in
// selection order whose option costs extra (chargeCents > 0) are free, every other unit costs its option's
// chargeCents (a 0-€ option such as Chili-Öl never uses a free unit). Unknown ids are skipped. Ordered by group
// (config order), then selection order. The dialog uses it while a choice is still incomplete.
export function pricedUnits(config: OptionConfig, selection: readonly unknown[]): ChosenOption[] {
  const { groups, items } = offered(config);
  const used = new Map<string, number>();
  const units: (ChosenOption & { groupPos: number; pos: number })[] = [];
  selection.forEach((id, pos) => {
    const item = typeof id === 'string' ? items.get(id) : undefined;
    if (!item) return;
    const { group, pos: groupPos } = groups.get(item.groupId)!;
    const n = (used.get(group.id) ?? 0) + (item.chargeCents > 0 ? 1 : 0);
    used.set(group.id, n);
    units.push({ id: item.id, name: item.name, groupId: item.groupId, chargeCents: item.chargeCents > 0 && n <= group.freeSelectionCount ? 0 : item.chargeCents,
      taxRate: item.taxRate ?? null, groupPos, pos });
  });
  return units.sort((a, b) => a.groupPos - b.groupPos || a.pos - b.pos).map(({ groupPos: _g, pos: _p, ...unit }) => unit);
}

// The check and price of one selection (the chosen option ids in the order they were chosen, an id once per unit):
// 1. every id is an option of a group of the config ("unknown_option", the first in selection order);
// 2. no option more often than its maxQuantity ("option_quantity", the first in selection order);
// 3. per group the units, repeats included, are within minimum and maxSelections ("too_few" / "too_many", the first
//    group in config order);
// 4. priced as pricedUnits.
export function optionSelection(config: OptionConfig, selection: unknown): OptionSelection {
  if (!Array.isArray(selection)) return { ok: false, error: 'unknown_option', itemId: null };
  const { items } = offered(config);
  for (const id of selection) if (typeof id !== 'string' || !items.has(id)) return { ok: false, error: 'unknown_option', itemId: typeof id === 'string' ? id : null };
  const counts = new Map<string, number>();
  for (const id of selection as string[]) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const id of counts.keys()) if (counts.get(id)! > items.get(id)!.maxQuantity) return { ok: false, error: 'option_quantity', itemId: id };
  for (const group of config.groups) {
    const units = (selection as string[]).filter(id => items.get(id)!.groupId === group.id).length;
    if (units < minimumUnits(group)) return { ok: false, error: 'too_few', groupId: group.id };
    if (group.maxSelections !== null && units > group.maxSelections) return { ok: false, error: 'too_many', groupId: group.id };
  }
  const options = pricedUnits(config, selection);
  return { ok: true, chargeCents: options.reduce((sum, o) => sum + o.chargeCents, 0), options };
}

// How often an option is in the selection, and how many units a group has.
export const unitsOf = (selection: readonly string[], itemId: string) => selection.filter(id => id === itemId).length;
export function groupUnits(config: OptionConfig, selection: readonly string[], groupId: string) {
  const inGroup = new Set(config.items.filter(i => i.groupId === groupId).map(i => i.id));
  return selection.filter(id => inGroup.has(id)).length;
}

// What one more unit of an option would cost now (0 for a 0-€ option, and while the group still has free units:
// fewer chosen units that cost extra than freeSelectionCount).
export function nextUnitCharge(config: OptionConfig, selection: readonly string[], itemId: string) {
  const item = config.items.find(i => i.id === itemId);
  const group = item && config.groups.find(g => g.id === item.groupId);
  if (!item || !group) return 0;
  if (item.chargeCents <= 0) return item.chargeCents;
  const charged = new Set(config.items.filter(i => i.groupId === group.id && i.chargeCents > 0).map(i => i.id));
  return selection.filter(id => charged.has(id)).length < group.freeSelectionCount ? 0 : item.chargeCents;
}

// The answer of get_product_options_v1: null (product not available) is an empty config; malformed entries are
// dropped, together with the options of a dropped group. PostgREST may send the numeric tax rate as a string.
export function parseOptionConfig(raw: unknown): OptionConfig {
  const r = raw as { groups?: unknown; items?: unknown } | null;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
  const groups = (Array.isArray(r?.groups) ? r.groups : []).flatMap((g: any): OptionGroupConfig[] =>
    g && typeof g.id === 'string' && isInt(g.minSelections) && (g.maxSelections === null || isInt(g.maxSelections)) && isInt(g.freeSelectionCount)
      ? [{ id: g.id, name: typeof g.name === 'string' ? g.name : '', description: text(g.description), minSelections: g.minSelections,
        maxSelections: g.maxSelections, isRequired: g.isRequired === true, freeSelectionCount: g.freeSelectionCount,
        showImages: g.showImages === true, showDescriptions: g.showDescriptions === true }]
      : []);
  const groupIds = new Set(groups.map(g => g.id));
  const items = (Array.isArray(r?.items) ? r.items : []).flatMap((i: any): OptionItemConfig[] => {
    const rate = i?.taxRate == null || i.taxRate === '' ? null : Number(i.taxRate);
    return i && typeof i.id === 'string' && groupIds.has(i.groupId) && typeof i.name === 'string' && isInt(i.chargeCents) && isInt(i.maxQuantity) && i.maxQuantity >= 1
      ? [{ id: i.id, groupId: i.groupId, name: i.name, description: text(i.description), imageUrl: text(i.imageUrl),
        linkedProductId: typeof i.linkedProductId === 'string' ? i.linkedProductId : null, imagePath: squareImagePath(i.imagePath), chargeCents: i.chargeCents,
        taxRate: rate !== null && Number.isFinite(rate) ? rate : null, maxQuantity: i.maxQuantity, defaultSelected: i.defaultSelected === true }]
      : [];
  });
  return { groups, items };
}

// ---------------------------------------------------------------------------------------------
// The configurator (docs/OPTION_RULES.md "Schritte und Kacheln"): every product is chosen in the same steps, one per
// option group: first what the product is (Größe, Fleisch, …), then its ingredients (Zutaten, Extras), then its
// sauce, a drink last; groups of one kind keep their config order. The step order is display only: the selection
// (and with it which units are inklusive) stays in the order the guest chose.
// ---------------------------------------------------------------------------------------------
export type OptionStepKind = 'auswahl' | 'zutaten' | 'sosse' | 'getraenk';
export type OptionStep = { groupId: string; name: string; kind: OptionStepKind };

const SAUCE = /so(ß|ss)e|sauce|(^|[^\p{L}])dips?([^\p{L}]|$)/iu;
const DRINK = /getr(ä|ae)nk|drink/iu;
const INGREDIENT = /zutat|extra|belag|topping|salat|gemüse|gemuese/iu;
const STEP_RANK: Record<OptionStepKind, number> = { auswahl: 0, zutaten: 1, sosse: 2, getraenk: 3 };

// The kind of a group by its name: "Soße", "Pommes-Soße", "Saucen", "Dips" are sauces; "Getränk dazu" a drink;
// "Zutaten", "Extras", "Belag" ingredients; anything else (Größe, Fleisch, Teig) the product's own choice.
export function optionStepKind(name: string): OptionStepKind {
  if (SAUCE.test(name)) return 'sosse';
  if (DRINK.test(name)) return 'getraenk';
  if (INGREDIENT.test(name)) return 'zutaten';
  return 'auswahl';
}

// The steps of a config: one per group, in the order above.
export function optionSteps(config: Pick<OptionConfig, 'groups'>): OptionStep[] {
  return config.groups.map((g, pos) => ({ step: { groupId: g.id, name: g.name, kind: optionStepKind(g.name) }, pos }))
    .sort((a, b) => STEP_RANK[a.step.kind] - STEP_RANK[b.step.kind] || a.pos - b.pos).map(s => s.step);
}

// A part of a config (the groups given, their items) and the units of the selection in it, in selection order: what
// one step shows and checks.
export function configPart(config: OptionConfig, groupIds: readonly string[]): OptionConfig {
  const keep = new Set(groupIds);
  return { groups: config.groups.filter(g => keep.has(g.id)), items: config.items.filter(i => keep.has(i.groupId)) };
}
export function selectionPart(config: OptionConfig, selection: readonly string[], groupIds: readonly string[]): string[] {
  const keep = new Set(config.items.filter(i => groupIds.includes(i.groupId)).map(i => i.id));
  return selection.filter(id => keep.has(id));
}

// The check of one step: its groups' rules on its units (the units of the other groups do not count).
export function stepSelection(config: OptionConfig, selection: readonly string[], groupId: string): OptionSelection {
  return optionSelection(configPart(config, [groupId]), selectionPart(config, selection, [groupId]));
}

// The step index of the first group a selection fails on (too few, too many units), or null.
export function failingStep(config: OptionConfig, selection: readonly string[]): number | null {
  const at = optionSteps(config).findIndex(s => !stepSelection(config, selection, s.groupId).ok);
  return at < 0 ? null : at;
}

// The price a tile shows: a chosen option what its units cost, any other what one more unit costs now (0 while the
// group still has inklusive units; in a single-choice group what it costs instead of the current choice).
export function optionTileCharge(config: OptionConfig, selection: readonly string[], itemId: string): number {
  const item = config.items.find(i => i.id === itemId);
  const group = item && config.groups.find(g => g.id === item.groupId);
  if (!item || !group) return 0;
  if (selection.includes(itemId)) return pricedUnits(config, selection).filter(u => u.id === itemId).reduce((sum, u) => sum + u.chargeCents, 0);
  const others = group.maxSelections === 1 ? selection.filter(id => config.items.find(i => i.id === id)?.groupId !== group.id) : selection;
  return nextUnitCharge(config, others, itemId);
}

// The price rule of a group in words, from its data (docs/OPTION_RULES.md "Schritte und Kacheln"), in the wording the
// shop and the Theke share: the inklusive units, the options that cost nothing (they never use an inklusive unit) and
// what each further option costs. Examples: "Petersilie, Sumak-Zwiebel, Eisbergsalat, Tomate gratis · jede weitere
// Zutat +0,30 €"; "1 Soße gratis · Chili-Öl immer gratis · jede weitere Soße +0,30 €"; "2 Soßen gratis · …". Options of
// different prices say "ab" the cheapest. Empty for a single-choice group (each tile shows its price) and for a group
// where nothing costs extra. money: how the app writes an amount ("0,30 €").
const STEP_NOUN: Record<OptionStepKind, [string, string]> = { auswahl: ['', ''], zutaten: ['Zutat', 'Zutaten'], sosse: ['Soße', 'Soßen'], getraenk: ['Getränk', 'Getränke'] };
export function optionPriceHint(group: Pick<OptionGroupConfig, 'name' | 'maxSelections' | 'freeSelectionCount'>,
  items: readonly Pick<OptionItemConfig, 'name' | 'chargeCents'>[], money: (cents: number) => string): string {
  const charged = items.filter(i => i.chargeCents > 0);
  if (group.maxSelections === 1 || !charged.length) return '';
  const [one, many] = STEP_NOUN[optionStepKind(group.name)];
  const zero = items.filter(i => i.chargeCents <= 0).map(i => i.name);
  const free = group.freeSelectionCount;
  const low = Math.min(...charged.map(i => i.chargeCents));
  const price = `${charged.every(i => i.chargeCents === low) ? '' : 'ab '}+${money(low)}`;
  return [
    free > 0 ? [String(free), free === 1 ? one : many, 'gratis'].filter(Boolean).join(' ') : '',
    zero.length ? `${zero.join(', ')} ${free > 0 ? 'immer gratis' : 'gratis'}` : '',
    [free > 0 || zero.length ? 'jede weitere' : 'je', one, price].filter(Boolean).join(' '),
  ].filter(Boolean).join(' · ');
}

// The rule of a group in a few words under its name in the shop's dialog and the kiosk's (which shows the shop's):
// "Wähle 1", "Optional · 1 Auswahl", "Bis zu 3". With the group's options, a group of several choices where no option
// may be chosen twice says so ("Bis zu 3 · je Option 1×"), so "Bis zu 3" does not read as "3× Extra Fleisch". What is
// gratis and what costs extra is optionPriceHint's line.
export function ruleHint(group: OptionGroupConfig, items: readonly Pick<OptionItemConfig, 'maxQuantity'>[] = []): string {
  const min = minimumUnits(group), max = group.maxSelections;
  const choose = max === 1 && min === 0 ? 'Optional · 1 Auswahl' : max !== null && min === max ? `Wähle ${max}` : min > 0 && max !== null ? `Wähle ${min} bis ${max}` : min > 0 ? `Mindestens ${min}` : max !== null ? `Bis zu ${max}` : '';
  const onceEach = max !== 1 && items.length > 0 && items.every(i => i.maxQuantity <= 1);
  return [choose, onceEach ? 'je Option 1×' : ''].filter(Boolean).join(' · ');
}

// How often one option may be chosen, under its name when that is more than once: its own maximum, capped by the group's.
export function optionLimit(group: Pick<OptionGroupConfig, 'maxSelections'>, item: Pick<OptionItemConfig, 'maxQuantity'>): string {
  const limit = Math.min(item.maxQuantity, group.maxSelections ?? item.maxQuantity);
  return limit > 1 ? `bis zu ${limit}×` : '';
}
