// Theke / counter POS (docs/THEKE.md): cart lines for create_counter_order_v1, catalog sections (menus first),
// cash given/change, option unit add/remove (same rules as the shop), and labels. Pure helpers so the board
// stays testable without a browser.
import { groupUnits, optionSteps, optionTileCharge, pricedUnits, stepSelection, unitsOf, type OptionConfig } from '@koefteman/orders/options';
import { menuFlowCheck, menuPartKind, menuPrice, menuStartStep, menuUnitConfig, presetMenuUnits, pricedMenu, shownMenuFlow, type MenuConfig, type MenuFlowStep, type MenuUnitChoice } from '@koefteman/orders/menus';
import { money } from './orderModel';
import type { Role } from './roleModel';
import { isComingSoon, localToday } from '@koefteman/orders/coming-soon';

export type CounterChannel = 'counter' | 'phone';
export type CounterPay = 'cash' | 'card';
export type CounterWhen = 'now' | 'later';

export type CounterProduct = {
  id: string; category_id: string | null; name: string; description: string | null;
  price_cents: number; selling_price_gross_cents: number | null; image_url: string | null;
  // The square crop of the product's photo (docs/PRODUKTFOTOS.md), shown on the tile instead of image_url.
  image_square_path?: string | null;
  is_available: boolean; is_sold_out: boolean; sort_order: number; tax_rate: number | string | null;
  // "Bald verfügbar" (migration 202611032001): not sold before its day, at the counter neither.
  coming_soon?: boolean | null; available_from?: string | null;
  // Pfand of one unit in cents (migration 202611032301, docs/PFAND.md); absent before that migration.
  deposit_cents?: number | null;
};
export type CounterCategory = { id: string; name: string; slug?: string | null; sort_order: number };
export type CounterCartLine = {
  key: string;
  productId: string | null;
  name: string;
  quantity: number;
  optionIds: string[];
  componentOptions: string[][];
  preparationNote: string;
  unitCents: number;
  isMenu: boolean;
  isFree: boolean;
  taxRate: number | null;
  // Pfand of one unit (counterLineDeposit); part of the total, never of unitCents. Absent: none.
  depositCents?: number;
  // What was chosen, for the cart only (optionDetail / menuDetail); never sent to create_counter_order_v1. Absent on
  // lines from before it existed (a stored Solo resume cart) and on lines without options.
  detail?: CounterLinePart[];
  // A menu's choice by product, for the kiosk's cart (menuLineParts); display only, like detail.
  menuParts?: MenuLinePart[];
};
// One part of a line's choice ("Knoblauch", "Köfte im Brot (Scharf)"); alert: worth a look before cashing (Scharf, Ohne …).
export type CounterLinePart = { text: string; alert?: boolean };
export type CounterSection = { id: string; name: string; products: CounterProduct[]; menus: boolean };

export const canAddFreeLine = (role: Role | null | undefined) =>
  role === 'owner' || role === 'admin';

export const productPriceCents = (p: Pick<CounterProduct, 'selling_price_gross_cents' | 'price_cents'>) =>
  p.selling_price_gross_cents ?? p.price_cents;

// Menus first (same shape as the shop catalog), then the categories in their order, then "Weitere"; a category with
// nothing to sell at the counter (empty, or holding only menus) is left out, so every tab leads to tiles.
// A coming-soon product is left out until its day (the order RPC refuses it too); today: the restaurant's calendar day.
export function counterSections(
  categories: readonly CounterCategory[], products: readonly CounterProduct[], menuIds: ReadonlySet<string>, today: string = localToday(),
): CounterSection[] {
  const available = products.filter(p => p.is_available && !p.is_sold_out && !isComingSoon(p, today));
  const menus = available.filter(p => menuIds.has(p.id));
  const rest = available.filter(p => !menuIds.has(p.id));
  const menuCategories = [...new Set(menus.map(p => p.category_id))];
  const shared = menuCategories.length === 1 ? categories.find(c => c.id === menuCategories[0]) : undefined;
  const sections: CounterSection[] = menus.length
    ? [{ id: 'menus', name: shared?.name ?? 'Menüs', products: menus, menus: true }] : [];
  for (const c of categories) {
    const items = rest.filter(p => p.category_id === c.id);
    if (items.length) sections.push({ id: c.id, name: c.name, products: items, menus: false });
  }
  const loose = rest.filter(p => p.category_id === null || !categories.some(c => c.id === p.category_id));
  if (loose.length) sections.push({ id: 'none', name: 'Weitere', products: loose, menus: false });
  return sections;
}

// The Pfand of one unit of a line, as the server counts it (public.line_deposit_cents, docs/PFAND.md): the product's own
// plus the products of its options and menu components. deposits: product id → deposit in cents.
export function counterLineDeposit(productId: string, linkedProductIds: readonly (string | null | undefined)[], deposits: ReadonlyMap<string, number>) {
  return [productId, ...linkedProductIds].reduce((sum, id) => sum + (id ? deposits.get(id) ?? 0 : 0), 0);
}
// Product id → deposit (only products with one).
export const productDeposits = (products: readonly Pick<CounterProduct, 'id' | 'deposit_cents'>[]) =>
  new Map(products.filter(p => typeof p.deposit_cents === 'number' && p.deposit_cents > 0).map(p => [p.id, p.deposit_cents as number]));

export function cartDepositCents(lines: readonly CounterCartLine[]) {
  return lines.reduce((sum, l) => sum + (l.depositCents ?? 0) * l.quantity, 0);
}

// What the order costs, as create_counter_order_v1 totals it: the lines plus their Pfand.
export function cartTotalCents(lines: readonly CounterCartLine[]) {
  return lines.reduce((sum, l) => sum + l.unitCents * l.quantity, 0) + cartDepositCents(lines);
}

export function toOrderItems(lines: readonly CounterCartLine[]) {
  return lines.filter(l => !l.isFree && l.productId).map(l => ({
    product_id: l.productId,
    quantity: l.quantity,
    option_ids: l.optionIds,
    ...(l.isMenu ? { component_options: l.componentOptions } : {}),
    ...(l.preparationNote.trim() ? { preparation_note: l.preparationNote.trim() } : {}),
  }));
}

export function toFreeItems(lines: readonly CounterCartLine[]) {
  return lines.filter(l => l.isFree).map(l => ({
    name: l.name,
    unitPriceCents: l.unitCents,
    quantity: l.quantity,
    taxRate: l.taxRate ?? 19,
    ...(l.preparationNote.trim() ? { preparationNote: l.preparationNote.trim() } : {}),
  }));
}

// Cash dialog: given amount in cents → change; null when given is below total.
export function cashChange(totalCents: number, givenCents: number | null) {
  if (givenCents == null || !Number.isFinite(givenCents)) return null;
  if (givenCents < totalCents) return { ok: false as const, missingCents: totalCents - givenCents };
  return { ok: true as const, changeCents: givenCents - totalCents };
}

export const CASH_PRESETS = (totalCents: number) => {
  const roundUp = (n: number) => Math.ceil(n / 100) * 100;
  const presets = [totalCents, 1000, 2000, 5000, 10000].filter((v, i, a) => v >= totalCents && a.indexOf(v) === i);
  const next = roundUp(totalCents + 1);
  if (next > totalCents && !presets.includes(next)) presets.splice(1, 0, next);
  return presets;
};

export const formatMoney = money;

// Option / menu-slot units (same semantics as the shop's productOptions addUnit/removeUnit/toggle/defaultSelection).
export function addOptionUnit(config: OptionConfig, selection: readonly string[], itemId: string): string[] {
  const item = config.items.find(i => i.id === itemId);
  const group = item && config.groups.find(g => g.id === item.groupId);
  if (!item || !group || unitsOf(selection, itemId) >= item.maxQuantity) return [...selection];
  if (group.maxSelections !== null && groupUnits(config, selection, group.id) >= group.maxSelections) return [...selection];
  return [...selection, itemId];
}

export function removeOptionUnit(selection: readonly string[], itemId: string): string[] {
  const last = selection.lastIndexOf(itemId);
  return last < 0 ? [...selection] : [...selection.slice(0, last), ...selection.slice(last + 1)];
}

export function toggleOptionUnit(config: OptionConfig, selection: readonly string[], itemId: string): string[] {
  const item = config.items.find(i => i.id === itemId);
  const group = item && config.groups.find(g => g.id === item.groupId);
  if (!item || !group) return [...selection];
  if (selection.includes(itemId)) return selection.filter(id => id !== itemId);
  if (group.maxSelections === 1) {
    const inGroup = new Set(config.items.filter(i => i.groupId === group.id).map(i => i.id));
    return [...selection.filter(id => !inGroup.has(id)), itemId];
  }
  if (group.maxSelections !== null && groupUnits(config, selection, group.id) >= group.maxSelections) return [...selection];
  return [...selection, itemId];
}

// The choice when a product (or a menu's product) opens: nothing, as in the shop (captain decision 28.11.2026):
// every group starts empty whatever an option's defaultSelected says.
export function defaultOptionSelection(_config: OptionConfig): string[] {
  return [];
}

export function applyOptionChoice(
  config: OptionConfig, selection: readonly string[], itemId: string, change: 'toggle' | 'add' | 'remove',
): string[] {
  if (change === 'remove') return removeOptionUnit(selection, itemId);
  if (change === 'add') return addOptionUnit(config, selection, itemId);
  return toggleOptionUnit(config, selection, itemId);
}

// ---------------------------------------------------------------------------------------------
// Cart lines: equal lines are one line with a quantity (the [− n +] stepper), never a free position.
// ---------------------------------------------------------------------------------------------
const sortedIds = (ids: readonly string[]) => [...ids].sort();
const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
// A menu's choice in any tap order: each unit with its own options, sorted.
const menuChoiceKey = (line: CounterCartLine) =>
  line.optionIds.map((id, i) => JSON.stringify([id, sortedIds(line.componentOptions[i] ?? [])])).sort();
// Same product with the same choice and note: one more of it is the same line, whatever order the options were tapped in.
export function sameCartItem(a: CounterCartLine, b: CounterCartLine) {
  if (a.isFree || b.isFree || !a.productId || a.productId !== b.productId || a.isMenu !== b.isMenu) return false;
  if (a.unitCents !== b.unitCents || (a.depositCents ?? 0) !== (b.depositCents ?? 0)) return false;
  if (a.preparationNote.trim() !== b.preparationNote.trim()) return false;
  if (a.isMenu) return sameList(menuChoiceKey(a), menuChoiceKey(b));
  return sameList(sortedIds(a.optionIds), sortedIds(b.optionIds));
}

export const MAX_LINE_QUANTITY = 99;

// The cart with the line added: onto an equal line (its quantity grows) or as a new line at the end.
export function addCartLine(cart: readonly CounterCartLine[], line: CounterCartLine): CounterCartLine[] {
  const at = cart.findIndex(l => sameCartItem(l, line));
  if (at < 0) return [...cart, line];
  return cart.map((l, i) => (i === at ? { ...l, quantity: Math.min(MAX_LINE_QUANTITY, l.quantity + line.quantity) } : l));
}

// The cart with one line's quantity changed by delta; at 0 the line is gone.
export function changeLineQuantity(cart: readonly CounterCartLine[], key: string, delta: number): CounterCartLine[] {
  return cart.flatMap(l => {
    if (l.key !== key) return [l];
    const quantity = Math.min(MAX_LINE_QUANTITY, l.quantity + delta);
    return quantity > 0 ? [{ ...l, quantity }] : [];
  });
}

// The cart without one line (its "Entfernen").
export const removeCartLine = (cart: readonly CounterCartLine[], key: string): CounterCartLine[] => cart.filter(l => l.key !== key);

// How many of a product the cart holds (the count badge on its tile).
export const productQuantity = (cart: readonly CounterCartLine[], productId: string) =>
  cart.reduce((sum, l) => sum + (l.productId === productId ? l.quantity : 0), 0);

// ---------------------------------------------------------------------------------------------
// What a line shows under its name.
// ---------------------------------------------------------------------------------------------
// Choices staff should notice before cashing: spicy, and anything left out.
export const isAlertOption = (name: string) => /(^|[^\p{L}])(scharf|ohne|acı)([^\p{L}]|$)/iu.test(name);

const unitLabels = (names: readonly string[]) => {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${n}× ${name}` : name));
};

// A single product's chosen options, in the config's group order ("Knoblauch", "2× Extra Köfte").
// The preselected options a choice left out, as the kitchen's „ohne X“ (order_items.removed_options): a preselected
// option without a unit, unless another option of its single-choice group took its place.
function removedDefaults(config: OptionConfig, optionIds: readonly string[]): string[] {
  return config.groups.flatMap(group => {
    const items = config.items.filter(i => i.groupId === group.id);
    const preselected = items.filter(i => i.defaultSelected).slice(0, group.maxSelections ?? undefined);
    if (group.maxSelections === 1 && items.some(i => optionIds.includes(i.id))) return [];
    return preselected.filter(i => i.name && !optionIds.includes(i.id)).map(i => `ohne ${i.name}`);
  });
}

// What a menu part tile shows as chosen: the chosen options only ("Knoblauch, 2× Extra Köfte"), no "ohne …" for a
// flagged default nobody took (that note is for the kitchen, on the cart line).
export const chosenOptionsText = (config: OptionConfig, optionIds: readonly string[]) =>
  unitLabels(pricedUnits(config, optionIds).map(o => o.name)).join(', ');

export function optionDetail(config: OptionConfig, optionIds: readonly string[]): CounterLinePart[] {
  const chosen = unitLabels(pricedUnits(config, optionIds).map(o => o.name)).map(text => ({ text, ...(isAlertOption(text) ? { alert: true } : {}) }));
  return [...chosen, ...removedDefaults(config, optionIds).map(text => ({ text, alert: true }))];
}

// A slot product's own options (the menu dialog's sauce, extras); none when it has no option groups.
export const menuUnitOptions = menuUnitConfig;

// One menu unit as text: the slot product with its options in brackets ("Köfte im Brot (Knoblauch)").
function menuUnitPart(menu: MenuConfig, itemId: string, options: readonly string[] | null | undefined): CounterLinePart {
  const name = menu.slots.items.find(i => i.id === itemId)?.name ?? '';
  const parts = optionDetail(menuUnitOptions(menu, itemId), options ?? []);
  const text = parts.length ? `${name} (${parts.map(p => p.text).join(', ')})` : name;
  return { text, ...(parts.some(p => p.alert) || isAlertOption(name) ? { alert: true } : {}) };
}

// A menu's choice: each chosen product with its options, in slot order ("Köfte im Brot (Knoblauch)", "Pommes", "Ayran").
export function menuDetail(menu: MenuConfig, optionIds: readonly string[], componentOptions: readonly (readonly string[] | null)[]): CounterLinePart[] {
  const groupPos = new Map(menu.slots.groups.map((g, i) => [g.id, i]));
  const slotOf = (id: string) => groupPos.get(menu.slots.items.find(i => i.id === id)?.groupId ?? '') ?? Number.MAX_SAFE_INTEGER;
  return optionIds.map((id, i) => ({ id, i })).sort((a, b) => slotOf(a.id) - slotOf(b.id) || a.i - b.i)
    .map(({ id, i }) => menuUnitPart(menu, id, componentOptions[i]));
}

// A menu's choice for the kiosk's cart (owner 02.12.2026: "im warenkorb ist die aufschlüsselung für die combos auch
// nicht sauber. da steht nicht welchem Unterprodukt im menü die jeweiligen zutaten gehören bzw. die soßen"): one part per
// chosen product, in slot order, saying whose options they are. A product with options: its name, then its options by
// step (Zutaten before Soße), every step after the first with its name ("Köfte im Brot" · "Petersilie, Tomate · Soße:
// Knoblauch"; "Pommes" · "Ketchup, Mayonnaise"); a product without: the part's name, then the product ("Getränk" ·
// "Fanta 0,33 l"). extraCents: what the product adds to the menu price (its slot surcharge and its options' charges, as
// menuDraftCents counts them); display only, the line's price stays unitCents.
export type MenuLinePart = { label: string; text: string; extraCents: number; alert?: boolean };
export function menuLineParts(menu: MenuConfig, optionIds: readonly string[], componentOptions: readonly (readonly string[] | null)[]): MenuLinePart[] {
  const groupPos = new Map(menu.slots.groups.map((g, i) => [g.id, i]));
  const slotOf = (id: string) => groupPos.get(menu.slots.items.find(i => i.id === id)?.groupId ?? '') ?? Number.MAX_SAFE_INTEGER;
  const charged = pricedMenu(menu).slots;
  return optionIds.map((id, i) => ({ id, i })).sort((a, b) => slotOf(a.id) - slotOf(b.id) || a.i - b.i).map(({ id, i }) => {
    const item = menu.slots.items.find(s => s.id === id);
    const name = item?.name ?? '';
    const config = menuUnitOptions(menu, id);
    const chosen = componentOptions[i] ?? [];
    const steps = optionSteps(config).flatMap(step => {
      const own = { groups: config.groups.filter(g => g.id === step.groupId), items: config.items.filter(o => o.groupId === step.groupId) };
      const names = [...unitLabels(pricedUnits(own, chosen).map(o => o.name)), ...removedDefaults(own, chosen)];
      return names.length ? [{ name: step.name, names }] : [];
    });
    // The first shown step's options follow the product's name directly, every later one after its step's name.
    const texts = steps.map((s, at) => (at === 0 ? s.names.join(', ') : `${s.name}: ${s.names.join(', ')}`));
    const extraCents = (charged.items.find(s => s.id === id)?.chargeCents ?? 0) + pricedUnits(config, chosen).reduce((sum, o) => sum + o.chargeCents, 0);
    const alert = steps.some(s => s.names.some(isAlertOption)) || isAlertOption(name);
    const slot = menu.slots.groups.find(g => g.id === item?.groupId)?.name ?? '';
    return { ...(texts.length ? { label: name, text: texts.join(' · ') } : { label: slot || name, text: slot ? name : '' }), extraCents, ...(alert ? { alert: true } : {}) };
  });
}

// ---------------------------------------------------------------------------------------------
// The menu dialog.
// ---------------------------------------------------------------------------------------------
// A new menu choice: a required slot that offers one product only is already chosen (presetMenuUnits, the same as in
// the shop), with that product's default options (none).
export function presetMenuChoice(menu: MenuConfig): { optionIds: string[]; componentOptions: string[][] } {
  const optionIds = presetMenuUnits(menu).map(u => u.itemId);
  return { optionIds, componentOptions: optionIds.map(id => defaultOptionSelection(menuUnitOptions(menu, id))) };
}

// What the option dialog's button shows while choosing: the product price plus the chosen options' charges.
export const optionDraftCents = (basePriceCents: number, config: OptionConfig, optionIds: readonly string[]) =>
  basePriceCents + pricedUnits(config, optionIds).reduce((sum, o) => sum + o.chargeCents, 0);
// What the menu dialog shows while choosing (like the shop's menuRunningTotal): the menu price of the units chosen so
// far (menuPrice) plus their slot surcharges (pricedMenu: none in a sum mode) and their options' charges; for a
// complete menu exactly menuSelection's menuPriceCents + chargeCents.
export function menuDraftCents(menu: MenuConfig, optionIds: readonly string[], componentOptions: readonly (readonly string[] | null)[]) {
  const charge = (config: OptionConfig, ids: readonly string[]) => pricedUnits(config, ids).reduce((sum, o) => sum + o.chargeCents, 0);
  const single = (id: string) => { const linked = menu.slots.items.find(i => i.id === id)?.linkedProductId; return (linked && menu.products[linked]?.priceCents) || 0; };
  return menuPrice(menu, optionIds.map(single)) + charge(pricedMenu(menu).slots, optionIds)
    + optionIds.reduce((sum, id, i) => sum + charge(menuUnitOptions(menu, id), componentOptions[i] ?? []), 0);
}

// ---------------------------------------------------------------------------------------------
// The configurator (docs/THEKE.md "Konfiguration"): every product in the same steps (its own choice, Zutaten, then
// Soße; optionSteps), a menu part by part (menuFlow). Options are square tiles with their price ("gratis", "+0,30 €").
// ---------------------------------------------------------------------------------------------
// A tile's price label: "gratis" (or "inklusive" for a menu's slot product) when it costs nothing, else "+0,30 €".
export function tilePrice(cents: number, free: 'gratis' | 'inklusive' = 'gratis'): { free: boolean; text: string } {
  return cents > 0 ? { free: false, text: `+${money(cents)}` } : { free: true, text: free };
}
export const optionTilePrice = (config: OptionConfig, selection: readonly string[], itemId: string) =>
  tilePrice(optionTileCharge(config, selection, itemId));

export type ThekeStep = { key: string; name: string; ok: boolean };
// A product's steps with the selection: one per option group in step order, each with whether it passes.
export function productSteps(config: OptionConfig, optionIds: readonly string[]): ThekeStep[] {
  return optionSteps(config).map(s => ({ key: s.groupId, name: s.name, ok: stepSelection(config, optionIds, s.groupId).ok }));
}

// A menu choice as units (one per entry of optionIds, with its component options).
export const menuUnits = (optionIds: readonly string[], componentOptions: readonly (readonly string[] | null)[]): MenuUnitChoice[] =>
  optionIds.map((itemId, i) => ({ itemId, options: componentOptions[i] ?? [] }));

// A menu's steps with the choice: per slot its choice, then the options of each product chosen there; the name of an
// options step is its option group's, with the product in front when the slot has more than one unit. A slot that
// offers one product only and has it set (presetMenuChoice) asks nothing: its part shows that product's steps only
// (shownMenuFlow, as in the shop; the choice step stays when the product has none, so every part has a step).
export function menuSteps(menu: MenuConfig, optionIds: readonly string[], componentOptions: readonly (readonly string[] | null)[]): (ThekeStep & { step: MenuFlowStep })[] {
  const units = menuUnits(optionIds, componentOptions);
  return shownMenuFlow(menu, units).map(step => {
    const ok = menuFlowCheck(pricedMenu(menu), units, step).result.ok;
    if (step.kind === 'slot') return { key: step.key, name: menu.slots.groups[step.slotIndex]?.name ?? '', ok, step };
    const unit = units[step.unitIndex];
    const own = menuUnitOptions(menu, unit?.itemId ?? '');
    const groupName = own.groups.find(g => g.id === step.optionGroupId)?.name ?? '';
    const several = units.filter(u => menu.slots.items.find(i => i.id === u.itemId)?.groupId === step.groupId).length > 1;
    const unitName = menu.slots.items.find(i => i.id === unit?.itemId)?.name ?? '';
    return { key: step.key, name: several ? `${unitName}: ${groupName}` : groupName, ok, step };
  });
}

// The step a new menu dialog opens on: the first that does not pass or that asks for a product's options (a preset
// "Köfte im Brot" still shows its Zutaten and Soße, so nobody skips asking for them; menuStartStep, as in the shop),
// else the first.
export function menuStartKey(menu: MenuConfig, optionIds: readonly string[], componentOptions: readonly (readonly string[] | null)[]): string {
  const units = menuUnits(optionIds, componentOptions);
  return (menuStartStep(menu, units) ?? shownMenuFlow(menu, units)[0])?.key ?? '';
}

// The step a dialog shows: the one with the key, else (it went away, e.g. its product was swapped) the first step of
// the same slot (a menu key's second part), else the first.
export function currentStep<T extends ThekeStep>(steps: readonly T[], key: string): { step: T | null; index: number } {
  let index = steps.findIndex(s => s.key === key);
  const slot = key.split(':')[1];
  if (index < 0 && slot) index = steps.findIndex(s => s.key.split(':')[1] === slot);
  if (index < 0) index = 0;
  return { step: steps[index] ?? null, index };
}

// A slot whose products are drinks shows no product picture on its part tile.
export const isDrinkPart = (menu: MenuConfig, groupId: string, drinkIds: ReadonlySet<string>) => {
  if (menuPartKind(menu, groupId) === 'getraenk') return true;
  const items = menu.slots.items.filter(i => i.groupId === groupId);
  return items.length > 0 && items.every(i => !!i.linkedProductId && drinkIds.has(i.linkedProductId));
};

// ---------------------------------------------------------------------------------------------
// Tile pictures: the photos and menu banners the admin keeps (docs/PRODUKTFOTOS.md, docs/MENU_BANNER.md).
// ---------------------------------------------------------------------------------------------
export type CounterTileImage = { kind: 'photo' | 'banner'; path: string } | { kind: 'url'; url: string } | null;
// The square product photo first (also a menu's: the tile shows the product, not a cut of its banner), else its image
// URL, else a menu's banner card crop; null: no picture.
export function counterTileImage(p: Pick<CounterProduct, 'image_square_path' | 'image_url'>, bannerCard?: string | null): CounterTileImage {
  if (p.image_square_path) return { kind: 'photo', path: p.image_square_path };
  if (p.image_url) return { kind: 'url', url: p.image_url };
  if (bannerCard) return { kind: 'banner', path: bannerCard };
  return null;
}
// get_storefront_menus_v1's banner: its card crop path, or null (no banner, or the shop hides it).
export const menuBannerCard = (raw: unknown): string | null => {
  const card = (raw as { card?: unknown } | null)?.card;
  return typeof card === 'string' && card ? card : null;
};
// Its 16:9 carousel crop (the shop's menu card and dialog banner).
export const menuBannerCarousel = (raw: unknown): string | null => {
  const carousel = (raw as { carousel?: unknown } | null)?.carousel;
  return typeof carousel === 'string' && carousel ? carousel : null;
};
// A menu's offer as the server computes it (menu_offer: price, single prices, saving), or null.
export type MenuOffer = { priceCents: number; singleCents: number; savingsCents: number };
export const menuOffer = (raw: unknown): MenuOffer | null => {
  const o = raw as Record<string, unknown> | null;
  const cents = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
  return o && typeof o === 'object' && cents(o.priceCents) && cents(o.singleCents) && cents(o.savingsCents)
    ? { priceCents: o.priceCents, singleCents: o.singleCents, savingsCents: o.savingsCents } : null;
};

// Lieferung am Telefon (migration 202611281601, docs/THEKE.md "Lieferung am Telefon"): a phone order may be delivered.
// The delivery area, the minimum order and the fee are the shop's own: the Theke asks quote_cart_v1 (the same price_cart
// the shop and create_counter_order_v1 use) for the cart and the postal code and only shows its answer; the order RPC
// checks it all again.
export type CounterOrderType = 'pickup' | 'delivery';
export type CounterAddress = { street: string; postalCode: string; city: string };
export const EMPTY_ADDRESS: CounterAddress = { street: '', postalCode: '', city: '' };

// Only a phone order is delivered; a Theke order ("Jetzt") is always handed over at the counter.
export const counterOrderType = (when: CounterWhen, orderType: CounterOrderType): CounterOrderType =>
  when === 'later' ? orderType : 'pickup';

export const addressComplete = (a: CounterAddress) => !!a.street.trim() && !!a.postalCode.trim() && !!a.city.trim();

// p_context of create_counter_order_v1: the order type, for a delivery the address in the shape the shop stores, and
// the total the Theke showed (with the delivery fee).
export function counterContext(orderType: CounterOrderType, address: CounterAddress, expectedTotalCents: number) {
  return orderType === 'delivery'
    ? { orderType, expectedTotalCents, deliveryAddress: { address_line1: address.street.trim(), postal_code: address.postalCode.trim(), city: address.city.trim() } }
    : { orderType, expectedTotalCents };
}

// The shop's delivery answer for the cart: the zone's fee and minimum, or why it does not deliver there.
export type DeliveryQuote =
  | { ok: true; feeCents: number; minimumOrderCents: number; zoneName: string }
  | { ok: false; reason: 'unavailable' | 'outside' | 'minimum' | 'other'; missingCents: number | null; minimumOrderCents: number | null };

const isCents = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

// quote_cart_v1's answer as a DeliveryQuote, or null when it is no answer (rate limited, malformed, offline).
export function parseDeliveryQuote(raw: unknown): DeliveryQuote | null {
  const q = raw as { ok?: unknown; deliveryFeeCents?: unknown; delivery?: { feeCents?: unknown; minimumOrderCents?: unknown; zoneName?: unknown } | null;
    error?: { code?: unknown; missingCents?: unknown } | null } | null;
  if (!q || typeof q.ok !== 'boolean') return null;
  const minimum = isCents(q.delivery?.minimumOrderCents) ? q.delivery!.minimumOrderCents as number : null;
  if (q.ok) {
    if (!isCents(q.deliveryFeeCents)) return null;
    return { ok: true, feeCents: q.deliveryFeeCents, minimumOrderCents: minimum ?? 0, zoneName: typeof q.delivery?.zoneName === 'string' ? q.delivery.zoneName : '' };
  }
  const code = typeof q.error?.code === 'string' ? q.error.code : '';
  const reason = code === 'delivery_unavailable' ? 'unavailable' : code === 'delivery_outside_area' ? 'outside'
    : code === 'delivery_minimum_not_reached' ? 'minimum' : 'other';
  return { ok: false, reason, missingCents: isCents(q.error?.missingCents) ? q.error!.missingCents as number : null, minimumOrderCents: minimum };
}

export const DELIVERY_OFF_TEXT = 'Lieferung ist gerade ausgeschaltet (Einstellungen → Lieferung) – nur Abholung.';

// The line under the address: the fee and minimum of the zone, or what stops the delivery.
export function deliveryQuoteText(q: DeliveryQuote): string {
  if (q.ok) return `Liefergebiet${q.zoneName ? ` ${q.zoneName}` : ''}: Liefergebühr ${money(q.feeCents)}${q.minimumOrderCents ? ` · Mindestbestellwert ${money(q.minimumOrderCents)}` : ''}`;
  if (q.reason === 'unavailable') return DELIVERY_OFF_TEXT;
  if (q.reason === 'outside') return 'An diese PLZ liefern wir nicht (außerhalb des Liefergebiets).';
  if (q.reason === 'minimum') {
    const min = q.minimumOrderCents !== null ? `Mindestbestellwert ${money(q.minimumOrderCents)}` : 'Mindestbestellwert nicht erreicht';
    return q.missingCents !== null ? `${min} – es fehlen noch ${money(q.missingCents)}.` : `${min}.`;
  }
  return 'Die Lieferung kann gerade nicht geprüft werden – Warenkorb prüfen.';
}

// German text for create_counter_order_v1's delivery refusals (the shop's price_cart messages and the desk's own
// hints), or null for any other error.
export function counterDeliveryError(error: { message?: string; hint?: string } | null | undefined): string | null {
  const message = error?.message ?? '';
  const hint = error?.hint ?? '';
  if (message === 'Delivery is currently unavailable') return DELIVERY_OFF_TEXT;
  if (message === 'Delivery address is outside the delivery area') return 'An diese PLZ liefern wir nicht (außerhalb des Liefergebiets).';
  if (message === 'Minimum order value for delivery is not reached') return 'Der Mindestbestellwert für dieses Liefergebiet ist noch nicht erreicht.';
  if (hint === 'delivery_address_required') return 'Für die Lieferung Straße, PLZ und Ort eintragen.';
  if (hint === 'delivery_phone_required') return 'Für die Lieferung eine Telefonnummer eintragen.';
  if (hint === 'delivery_needs_products') return 'Eine Lieferung braucht mindestens einen Artikel aus dem Sortiment.';
  if (hint === 'delivery_address_invalid') return 'Die Lieferadresse ist zu lang.';
  return null;
}
