// Menus / combos (docs/MENUES.md). Orders are checked and priced by the database (public.menu_selection on
// public.product_menu_config, supabase/migrations/202610222101_product_bundles.sql); menuSelection below is the same
// rule for the shop's menu dialog and cart before the order exists. Both run the cases in
// supabase/tests/product_bundles/cases.json. The shop reads the config with get_storefront_menus_v1 (parseMenuConfig).
// menuComponents reads a placed menu line back (order_items.options) for the boards, the account and the e-mail.
// Pure functions only.
import { configPart, minimumUnits, optionSelection, optionStepKind, optionSteps, parseOptionConfig, selectionPart, stepSelection, type ChosenOption, type OptionConfig, type OptionSelection, type OptionStepKind } from './options';

// A product a slot offers: its single selling price, its rate and its own options.
export type MenuProductConfig = { priceCents: number; taxRate: number | null; options: OptionConfig };
// How a menu is priced (product_bundles.pricing_mode, migration 202610241702): the fixed menu price plus slot surcharges,
// or the sum of the chosen products' single prices minus a percentage or a fixed amount (slot surcharges do not apply).
export type MenuPricingMode = 'fixed_plus_surcharges' | 'sum_minus_percent' | 'sum_minus_amount';
// The slots are the menu's option config (groups of kind bundle_slot); products by id. Without pricingMode the menu has
// the fixed price.
export type MenuConfig = {
  priceCents: number; slots: OptionConfig; products: Record<string, MenuProductConfig>;
  pricingMode?: MenuPricingMode; pricingPercent?: number | null; pricingAmountCents?: number | null;
};
// The slot choice (as option_ids) and per entry the options of the product chosen there (as component_options).
export type MenuChoice = { optionIds: unknown; componentOptions?: unknown };
// A chosen product (with its share of the menu price) or one of its options (with the product's unit id).
export type MenuOption = ChosenOption & ({ productId: string; includedCents: number } | { parentId: string });
export type MenuSelection =
  | { ok: true; chargeCents: number; menuPriceCents: number; options: MenuOption[] }
  | Exclude<OptionSelection, { ok: true }>
  | (Exclude<OptionSelection, { ok: true }> & { componentIndex: number })
  | { ok: false; error: 'component_mismatch' };

// The share of a price per part, summing to the price:
// 1. each part gets price * weight / sum of weights, rounded down to a cent;
// 2. the cents left go one each to the largest remainders (ties: the higher rate, then the earlier part);
// 3. without any weight the whole price goes to the first part with the highest rate.
export type SharePart = { weightCents: number; rate: number | null | undefined };
export function bundleShares(priceCents: number, parts: readonly SharePart[]): number[] {
  if (!parts.length) return [];
  const price = BigInt(priceCents);
  const weights = parts.map(p => BigInt(Math.max(0, Math.trunc(p.weightCents || 0))));
  const rate = (p: SharePart) => p.rate ?? 0;
  const total = weights.reduce((sum, w) => sum + w, 0n);
  if (total === 0n) {
    const top = parts.reduce((best, p, i) => (rate(p) > rate(parts[best]) ? i : best), 0);
    return parts.map((_, i) => (i === top ? priceCents : 0));
  }
  const shares = weights.map(w => (price * w) / total);
  const order = weights.map((w, i) => ({ i, remainder: (price * w) % total }))
    .sort((a, b) => (a.remainder === b.remainder ? rate(parts[b.i]) - rate(parts[a.i]) || a.i - b.i : a.remainder > b.remainder ? -1 : 1));
  let leftover = price - shares.reduce((sum, s) => sum + s, 0n);
  for (const { i } of order) { if (leftover <= 0n) break; shares[i] += 1n; leftover -= 1n; }
  return shares.map(Number);
}

const isSumMode = (menu: Pick<MenuConfig, 'pricingMode'>) => menu.pricingMode === 'sum_minus_percent' || menu.pricingMode === 'sum_minus_amount';
// The menu price of a choice whose products have these single prices: the fixed price, or their sum minus
// round(sum * percent / 100) (half up) or minus the amount, never below 0.
export function menuPrice(menu: Pick<MenuConfig, 'priceCents' | 'pricingMode' | 'pricingPercent' | 'pricingAmountCents'>, singlePrices: readonly number[]): number {
  if (!isSumMode(menu)) return menu.priceCents ?? 0;
  const sum = singlePrices.reduce((s, p) => s + (p ?? 0), 0);
  if (menu.pricingMode === 'sum_minus_amount') return Math.max(0, sum - (menu.pricingAmountCents ?? 0));
  // Percent with at most two decimals: sum * hundredths / 10000, half up in whole numbers.
  return sum - Math.floor((sum * Math.round((menu.pricingPercent ?? 0) * 100) + 5000) / 10000);
}
// The menu as priced: in a sum mode the slots' options cost nothing of their own (the products' single prices make the
// price), as product_menu_config sends them.
export function pricedMenu(menu: MenuConfig): MenuConfig {
  return isSumMode(menu) ? { ...menu, slots: { ...menu.slots, items: menu.slots.items.map(i => ({ ...i, chargeCents: 0 })) } } : menu;
}

// The check and price of a menu choice:
// 0. in a sum mode the slots' options cost 0 (pricedMenu);
// 1. the slots by optionSelection (its error is the answer);
// 2. componentOptions is absent / null or one list (or null) per entry of optionIds ("component_mismatch");
// 3. per chosen unit in the order the slots return them (slot order, then selection order) its product's options by
//    optionSelection, an error with "componentIndex" (the unit's position in optionIds);
// 4. the menu price (menuPrice: fixed, or the chosen products' sum minus percent / amount) shared by bundleShares,
//    weight: the product's single selling price minus the unit's surcharge (at least 0), rate: the product's.
export function menuSelection(config: MenuConfig, choice: MenuChoice): MenuSelection {
  const menu = pricedMenu(config);
  const slots = optionSelection(menu.slots, choice.optionIds);
  if (!slots.ok) return slots;
  const ids = choice.optionIds as string[];
  const lists = choice.componentOptions ?? ids.map(() => []);
  if (!Array.isArray(lists) || lists.length !== ids.length || lists.some(l => l !== null && !Array.isArray(l))) return { ok: false, error: 'component_mismatch' };
  const seen = new Map<string, number>();
  const units: { slot: ChosenOption; productId: string; product: MenuProductConfig; options: ChosenOption[] }[] = [];
  let chargeCents = slots.chargeCents;
  for (const slot of slots.options) {
    // The n-th unit of an option in the slots' answer is its n-th occurrence in optionIds.
    const occurrence = seen.get(slot.id) ?? 0;
    seen.set(slot.id, occurrence + 1);
    const index = ids.reduce<number[]>((at, id, i) => (id === slot.id ? [...at, i] : at), [])[occurrence];
    const productId = menu.slots.items.find(i => i.id === slot.id)?.linkedProductId ?? null;
    const product = productId ? menu.products[productId] : undefined;
    if (!productId || !product) return { ok: false, error: 'unknown_option', itemId: slot.id };
    const chosen = optionSelection(product.options ?? { groups: [], items: [] }, Array.isArray(lists[index]) ? lists[index] : []);
    if (!chosen.ok) return { ...chosen, componentIndex: index };
    chargeCents += chosen.chargeCents;
    units.push({ slot, productId, product, options: chosen.options });
  }
  const menuPriceCents = menuPrice(menu, units.map(u => u.product.priceCents ?? 0));
  const shares = bundleShares(menuPriceCents, units.map(u => ({ weightCents: Math.max(0, (u.product.priceCents ?? 0) - u.slot.chargeCents), rate: u.product.taxRate })));
  const options = units.flatMap((u, i): MenuOption[] => [
    { ...u.slot, productId: u.productId, includedCents: shares[i] },
    ...u.options.map(o => ({ ...o, parentId: u.slot.id })),
  ]);
  return { ok: true, chargeCents, menuPriceCents, options };
}

// A menu's config as get_storefront_menus_v1 sends it (product_menu_config): null when it is not one. Slots and each
// product's options are parsed like any option config; a product without a valid price is dropped (its slot option
// is then refused like an unknown one). PostgREST may send the numeric tax rate as a string.
export function parseMenuConfig(raw: unknown): MenuConfig | null {
  const r = raw as { priceCents?: unknown; slots?: unknown; products?: unknown; pricingMode?: unknown; pricingPercent?: unknown; pricingAmountCents?: unknown } | null;
  if (!r || typeof r !== 'object' || !Number.isSafeInteger(r.priceCents)) return null;
  const rate = (v: unknown) => { const n = v == null || v === '' ? NaN : Number(v); return Number.isFinite(n) ? n : null; };
  const products: Record<string, MenuProductConfig> = {};
  if (r.products && typeof r.products === 'object') {
    for (const [id, p] of Object.entries(r.products as Record<string, any>)) {
      if (p && typeof p === 'object' && Number.isSafeInteger(p.priceCents)) products[id] = { priceCents: p.priceCents, taxRate: rate(p.taxRate), options: parseOptionConfig(p.options) };
    }
  }
  const config: MenuConfig = { priceCents: r.priceCents as number, slots: parseOptionConfig(r.slots), products };
  // A sum mode without a valid value is not a menu the shop can price.
  if (r.pricingMode === 'sum_minus_percent') {
    const percent = rate(r.pricingPercent);
    return percent !== null && percent > 0 && percent <= 100 ? { ...config, pricingMode: r.pricingMode, pricingPercent: percent } : null;
  }
  if (r.pricingMode === 'sum_minus_amount') {
    return Number.isSafeInteger(r.pricingAmountCents) && (r.pricingAmountCents as number) > 0
      ? { ...config, pricingMode: r.pricingMode, pricingAmountCents: r.pricingAmountCents as number } : null;
  }
  return config;
}

// A placed line's options (order_items.options): a menu's components, each with the options chosen for it. A component
// is an entry with included_cents; its options follow it with parent_id. Empty for a line that is not a menu.
export type StoredOption = { id?: string; name?: string; price_delta_cents?: number; included_cents?: number; parent_id?: string; product_id?: string };
export type MenuComponent<T extends StoredOption> = { component: T; options: T[] };
export function menuComponents<T extends StoredOption>(options: unknown): MenuComponent<T>[] {
  const components: MenuComponent<T>[] = [];
  for (const x of (Array.isArray(options) ? options : []) as T[]) {
    if (!x || typeof x !== 'object') continue;
    if (typeof x.included_cents === 'number') components.push({ component: x, options: [] });
    else if (typeof x.parent_id === 'string') [...components].reverse().find(c => c.component.id === x.parent_id)?.options.push(x);
  }
  return components;
}
// The options of a line that are neither a component nor a component's option (a menu line has none).
export function plainOptions<T extends StoredOption>(options: unknown): T[] {
  return ((Array.isArray(options) ? options : []) as T[]).filter(x => x && typeof x === 'object' && typeof x.included_cents !== 'number' && typeof x.parent_id !== 'string');
}

// ---------------------------------------------------------------------------------------------
// The menu configurator (docs/MENUES.md "Schritte"): the menu's parts are its slots in slot order (Hauptgericht,
// Beilage, Getränk); a part's steps are the slot's choice, then for every product chosen there its own option groups
// as optionSteps orders them (Zutaten, then Soße). A unit is a chosen slot option with its options (one entry of
// option_ids with its component_options).
// ---------------------------------------------------------------------------------------------
export type MenuUnitChoice = { itemId: string; options: readonly string[] };
export type MenuFlowStep =
  | { key: string; kind: 'slot'; groupId: string; slotIndex: number }
  | { key: string; kind: 'options'; groupId: string; slotIndex: number; unitIndex: number; unitNumber: number; optionGroupId: string };

const NO_OPTIONS: OptionConfig = { groups: [], items: [] };
// A slot option's own options (its product's option config); none when it has no groups.
export function menuUnitConfig(menu: MenuConfig, itemId: string): OptionConfig {
  const linked = menu.slots.items.find(i => i.id === itemId)?.linkedProductId;
  return (linked && menu.products[linked]?.options) || NO_OPTIONS;
}

// The kind of a part by its slot's name ("Getränk" is a drink: its tile shows no product picture).
export const menuPartKind = (menu: MenuConfig, groupId: string): OptionStepKind =>
  optionStepKind(menu.slots.groups.find(g => g.id === groupId)?.name ?? '');

// The steps of a menu with these units: per slot its choice, then per unit chosen there (in selection order) one step
// per option group of its product. Keys: "slot:<slot>", "options:<slot>:<n-th unit of the slot>:<option group>".
export function menuFlow(menu: MenuConfig, units: readonly MenuUnitChoice[]): MenuFlowStep[] {
  const steps: MenuFlowStep[] = [];
  menu.slots.groups.forEach((group, slotIndex) => {
    steps.push({ key: `slot:${group.id}`, kind: 'slot', groupId: group.id, slotIndex });
    let unitNumber = 0;
    units.forEach((unit, unitIndex) => {
      if (menu.slots.items.find(i => i.id === unit.itemId)?.groupId !== group.id) return;
      for (const step of optionSteps(menuUnitConfig(menu, unit.itemId))) {
        steps.push({ key: `options:${group.id}:${unitNumber}:${step.groupId}`, kind: 'options', groupId: group.id, slotIndex, unitIndex, unitNumber, optionGroupId: step.groupId });
      }
      unitNumber += 1;
    });
  });
  return steps;
}

// What a step shows and checks: a slot its option config and the units chosen in it; an options step its unit's one
// option group and the unit's options in it.
export function menuFlowPart(menu: MenuConfig, units: readonly MenuUnitChoice[], step: MenuFlowStep): { config: OptionConfig; selection: string[] } {
  if (step.kind === 'slot') {
    const config = configPart(menu.slots, [step.groupId]);
    return { config, selection: selectionPart(menu.slots, units.map(u => u.itemId), [step.groupId]) };
  }
  const unit = units[step.unitIndex];
  const own = unit ? menuUnitConfig(menu, unit.itemId) : NO_OPTIONS;
  return { config: configPart(own, [step.optionGroupId]), selection: selectionPart(own, unit?.options ?? [], [step.optionGroupId]) };
}
export function menuFlowCheck(menu: MenuConfig, units: readonly MenuUnitChoice[], step: MenuFlowStep): { config: OptionConfig; result: OptionSelection } {
  if (step.kind === 'slot') {
    const part = menuFlowPart(menu, units, step);
    return { config: part.config, result: optionSelection(part.config, part.selection) };
  }
  const unit = units[step.unitIndex];
  const own = unit ? menuUnitConfig(menu, unit.itemId) : NO_OPTIONS;
  return { config: configPart(own, [step.optionGroupId]), result: stepSelection(own, unit?.options ?? [], step.optionGroupId) };
}

// A new menu choice: a required slot that offers one product only has nothing to choose, so that product is chosen
// (as often as the slot needs, minimumUnits), without options. Every other slot starts empty. Shop and Theke open a
// menu like this, so "Köfte im Brot" of a Köfte-Menü is never tapped first.
export function presetMenuUnits(menu: MenuConfig): MenuUnitChoice[] {
  const units: MenuUnitChoice[] = [];
  for (const group of menu.slots.groups) {
    const items = menu.slots.items.filter(i => i.groupId === group.id);
    if (items.length === 1 && minimumUnits(group) >= 1) for (let k = 0; k < minimumUnits(group); k++) units.push({ itemId: items[0].id, options: [] });
  }
  return units;
}

// The steps a dialog shows (menuFlow): a slot that offers one product only, has it chosen and has steps for that
// product's options asks nothing itself; its part starts with the product's first step (Zutaten). A slot whose product
// has no options keeps its choice step, so every part has a step.
export function shownMenuFlow(menu: MenuConfig, units: readonly MenuUnitChoice[]): MenuFlowStep[] {
  return menuFlow(menu, units).filter((step, _, all) => {
    if (step.kind !== 'slot') return true;
    const group = menu.slots.groups[step.slotIndex];
    const offered = menu.slots.items.filter(i => i.groupId === step.groupId);
    const preset = offered.length === 1 && minimumUnits(group) >= 1
      && units.filter(u => u.itemId === offered[0].id).length >= minimumUnits(group);
    return !preset || !all.some(s => s.kind === 'options' && s.slotIndex === step.slotIndex);
  });
}

// The step a menu opens on: the first one that does not pass, or that asks for a chosen product's options (a preset
// "Köfte im Brot" still shows its Zutaten and Soße, so nobody skips them). fromSlot: the parts before it are done
// already (a menu made from a dish whose options were chosen in its own dialog); their steps open only when they do
// not pass. null when every step passes and none asks for options (the shop then opens its summary).
export function menuStartStep(menu: MenuConfig, units: readonly MenuUnitChoice[], fromSlot = 0): MenuFlowStep | null {
  return shownMenuFlow(menu, units).find(s => !menuFlowCheck(menu, units, s).result.ok || (s.kind === 'options' && s.slotIndex >= fromSlot)) ?? null;
}

// The small picture of a drink part (docs/MENUES.md "Schritte"): up to three of its drinks that have a photo, Cola,
// Fanta and Gazoz first, then the slot's order; none without photos (the tile shows its symbol then).
const DRINK_PICTURE_ORDER = [/cola/iu, /fanta/iu, /gazoz/iu];
export function drinkPictures<T extends { name: string }>(items: readonly T[], hasPicture: (item: T) => boolean, max = 3): T[] {
  const rank = (item: T) => { const at = DRINK_PICTURE_ORDER.findIndex(r => r.test(item.name)); return at < 0 ? DRINK_PICTURE_ORDER.length : at; };
  return items.map((item, pos) => ({ item, pos })).filter(x => hasPicture(x.item))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.pos - b.pos).slice(0, max).map(x => x.item);
}
