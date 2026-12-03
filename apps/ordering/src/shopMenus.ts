// Menus in the shop (docs/MENUES.md): the menu section, the menu cards, the "Zum Menü machen" box and the step-by-step
// menu dialog. Configs and offers come from get_storefront_menus_v1 (migration 202610222341); the dialog checks and
// prices with the shared rule (menuSelection in @koefteman/orders/menus), and the order RPC prices every menu line
// again. A menu cart line keeps its slot choice as options (one entry per unit, in the rule's order) and per entry the
// options chosen for that product as component_options (the order RPC's component_options). A menu's banner
// (docs/MENU_BANNER.md, migration 202610231701) comes as two crops in the public Storage bucket menu-banners; the server
// leaves out a composed banner after its last day or once its printed price differs from the offer (migration 202611011801).
import { menuFlowCheck, menuPrice, menuSelection, menuStartStep, parseMenuConfig, presetMenuUnits, pricedMenu, shownMenuFlow, type MenuConfig, type MenuFlowStep, type MenuOption } from '@koefteman/orders/menus';
import { minimumUnits, pricedUnits, type OptionConfig, type OptionSelection } from '@koefteman/orders/options';
import { applyChoice, defaultSelection, type CartOption } from './productOptions';

// What a menu card or a "Zum Menü machen" box shows, computed by the server (menu_offer).
export type MenuOffer = { priceCents: number; singleCents: number; savingsCents: number };
// An option of the menu's first slot (a main dish) with the offer of the menu that starts with it.
export type MenuLead = { itemId: string; productId: string; offer: MenuOffer };
// The image addresses of a menu's banner: the carousel crop (16:9) and the card crop (4:3).
export type MenuBanner = { carousel: string; card: string };
export type StorefrontMenu = { productId: string; config: MenuConfig; offer: MenuOffer | null; leads: MenuLead[]; banner: MenuBanner | null };
export const MENU_BANNER_BUCKET = 'menu-banners';

const cents = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
function parseOffer(raw: any): MenuOffer | null {
  return raw && cents(raw.priceCents) && cents(raw.singleCents) && cents(raw.savingsCents)
    ? { priceCents: raw.priceCents, singleCents: raw.singleCents, savingsCents: raw.savingsCents } : null;
}
// A banner crop's object name (<tenant>/<uuid>-carousel|card.<ext>); anything else is not shown.
const BANNER_OBJECT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(carousel|card)\.(jpg|png|webp)$/;
function parseBanner(raw: any, publicUrl: ((path: string) => string) | undefined): MenuBanner | null {
  const ok = (path: unknown, preset: string): path is string => typeof path === 'string' && BANNER_OBJECT.test(path) && path.includes(`-${preset}.`);
  return publicUrl && ok(raw?.carousel, 'carousel') && ok(raw?.card, 'card') ? { carousel: publicUrl(raw.carousel), card: publicUrl(raw.card) } : null;
}
// The RPC's answer; malformed menus and leads without an offer are dropped. publicUrl turns a banner's object names
// into addresses; without it (or with a malformed banner) a menu has none and the shop shows the menu's image.
export function parseStorefrontMenus(raw: unknown, publicUrl?: (path: string) => string): StorefrontMenu[] {
  return (Array.isArray(raw) ? raw : []).flatMap((m: any): StorefrontMenu[] => {
    const config = m && typeof m.productId === 'string' ? parseMenuConfig(m.config) : null;
    if (!config) return [];
    const leads = (Array.isArray(m.leads) ? m.leads : []).flatMap((l: any): MenuLead[] => {
      const offer = parseOffer(l?.offer);
      return offer && typeof l.itemId === 'string' && typeof l.productId === 'string' ? [{ itemId: l.itemId, productId: l.productId, offer }] : [];
    });
    return [{ productId: m.productId, config, offer: parseOffer(m.offer), leads, banner: parseBanner(m.banner, publicUrl) }];
  });
}
type RpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
  storage?: { from(bucket: string): { getPublicUrl(path: string): { data: { publicUrl: string } } } };
};
export async function loadStorefrontMenus(supabase: RpcClient, tenantId: string): Promise<StorefrontMenu[]> {
  const { data, error } = await supabase.rpc('get_storefront_menus_v1', { p_tenant_id: tenantId });
  if (error) throw new Error(error.message);
  const storage = supabase.storage;
  return parseStorefrontMenus(data, storage ? path => storage.from(MENU_BANNER_BUCKET).getPublicUrl(path).data.publicUrl : undefined);
}
// The menus of the catalog. Without their config (get_storefront_menus_v1 failed) the menu products are left out of the
// catalog: they must not be offered through the plain product dialog.
type CatalogClient = RpcClient & { from(table: string): any };
export async function loadCatalogMenus(supabase: CatalogClient, tenantId: string): Promise<{ menus: StorefrontMenu[]; hiddenIds: Set<string> }> {
  try {
    return { menus: await loadStorefrontMenus(supabase, tenantId), hiddenIds: new Set() };
  } catch {
    const { data, error } = await supabase.from('product_bundles').select('product_id').eq('tenant_id', tenantId);
    if (error) throw new Error(error.message);
    return { menus: [], hiddenIds: new Set(((data ?? []) as { product_id: string }[]).map(b => b.product_id)) };
  }
}

// ---------------------------------------------------------------------------------------------
// The catalog: menus first in their own section, then the categories with the rest.
// ---------------------------------------------------------------------------------------------
type SectionCategory = { id: string; name: string };
type SectionProduct = { id: string; category_id: string | null };
export type CatalogSection<P> = { id: string; name: string; products: P[]; menus: boolean };
// The menu section is called like the category of the menus when they share one ("Menüs", "Combos"), else "Menüs".
// A category that held only menus is left out; the products without a category come last ("Weitere Gerichte").
export function catalogSections<P extends SectionProduct>(categories: readonly SectionCategory[], products: readonly P[], menuIds: ReadonlySet<string>): CatalogSection<P>[] {
  const menus = products.filter(p => menuIds.has(p.id));
  const rest = products.filter(p => !menuIds.has(p.id));
  const menuCategories = [...new Set(menus.map(p => p.category_id))];
  const shared = menuCategories.length === 1 ? categories.find(c => c.id === menuCategories[0]) : undefined;
  const sections: CatalogSection<P>[] = menus.length ? [{ id: shared?.id ?? 'menus', name: shared?.name ?? 'Menüs', products: menus, menus: true }] : [];
  for (const c of categories) {
    const items = rest.filter(p => p.category_id === c.id);
    if (items.length || !menuCategories.includes(c.id)) sections.push({ id: c.id, name: c.name, products: items, menus: false });
  }
  const loose = rest.filter(p => p.category_id === null || !categories.some(c => c.id === p.category_id));
  if (loose.length) sections.push({ id: 'none', name: 'Weitere Gerichte', products: loose, menus: false });
  return sections;
}

// The slots a "Zum Menü machen" box names after the main dish: "Beilage und Getränk".
export function leadExtras(menu: StorefrontMenu): string {
  const names = menu.config.slots.groups.slice(1).filter(g => minimumUnits(g) > 0).map(g => g.name);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} und ${names[names.length - 1]}` : names[0] ?? '';
}
// What the menu costs more than the main dish alone (the box's "für 4,00 € mehr").
export function leadExtraCents(menu: StorefrontMenu, lead: MenuLead) {
  return lead.offer.priceCents - (menu.config.products[lead.productId]?.priceCents ?? 0);
}

// ---------------------------------------------------------------------------------------------
// The dialog: one unit per chosen slot option (in the order chosen), each with the options of its product.
// ---------------------------------------------------------------------------------------------
export type MenuUnit = { itemId: string; options: string[] };
const NO_OPTIONS: OptionConfig = { groups: [], items: [] };
export const unitProduct = (menu: MenuConfig, itemId: string) => {
  const id = menu.slots.items.find(i => i.id === itemId)?.linkedProductId;
  return id ? menu.products[id] ?? null : null;
};
export const unitOptions = (menu: MenuConfig, itemId: string) => unitProduct(menu, itemId)?.options ?? NO_OPTIONS;
// The slot config of one slot only, so a slot step checks just its own slot.
export function slotConfig(menu: MenuConfig, groupId: string): OptionConfig {
  return { groups: menu.slots.groups.filter(g => g.id === groupId), items: menu.slots.items.filter(i => i.groupId === groupId) };
}

// The units after the slot choice became nextIds: the n-th unit of an option keeps the options it had, a new unit
// starts with its product's default options (none, defaultSelection).
export function reconcileUnits(menu: MenuConfig, units: readonly MenuUnit[], nextIds: readonly string[]): MenuUnit[] {
  const seen = new Map<string, number>();
  return nextIds.map(itemId => {
    const n = seen.get(itemId) ?? 0;
    seen.set(itemId, n + 1);
    const old = units.filter(u => u.itemId === itemId)[n];
    return old ? { itemId, options: [...old.options] } : { itemId, options: defaultSelection(unitOptions(menu, itemId)) };
  });
}
// A tap or step on a slot option (the same rules as options, docs/OPTION_RULES.md).
export function chooseSlotOption(menu: MenuConfig, units: readonly MenuUnit[], itemId: string, change: 'toggle' | 'add' | 'remove') {
  const next = applyChoice(menu.slots, units.map(u => u.itemId), itemId, change);
  return { units: reconcileUnits(menu, units, next.selection), error: next.error };
}
// A tap or step on an option of the product of one unit.
export function chooseUnitOption(menu: MenuConfig, units: readonly MenuUnit[], index: number, itemId: string, change: 'toggle' | 'add' | 'remove') {
  const unit = units[index];
  if (!unit) return { units: [...units], error: '' };
  const next = applyChoice(unitOptions(menu, unit.itemId), unit.options, itemId, change);
  return { units: units.map((u, i) => (i === index ? { ...u, options: next.selection } : u)), error: next.error };
}

// The steps (shownMenuFlow, the same as at the Theke): per slot in order its choice, then for each product chosen there
// one step per option group of it (Zutaten, then Soße), then the summary; a slot with one product only that has it
// chosen asks nothing itself. Keys stay the same while the choice changes, so the dialog stays on its step.
export type MenuStep = (MenuFlowStep & { number: number }) | { key: 'summary'; kind: 'summary' };
export function menuSteps(menu: MenuConfig, units: readonly MenuUnit[]): MenuStep[] {
  return [...shownMenuFlow(menu, units).map(step => ({ ...step, number: step.slotIndex + 1 })), { key: 'summary', kind: 'summary' }];
}
// Whether a step's choice passes the rule, with the rule's answer (its config names the groups for the message).
export function stepCheck(menu: MenuConfig, units: readonly MenuUnit[], step: MenuStep): { config: OptionConfig; result: OptionSelection } | null {
  return step.kind === 'summary' ? null : menuFlowCheck(menu, units, step);
}
// How a new menu dialog opens (the menu card, a reward): every slot with one product only has it chosen
// (presetMenuUnits), and the dialog starts at the first step that is open or asks for a product's options, e.g. the
// Zutaten of the Köfte im Brot of a Köfte-Menü, never at "Hauptgericht wählen" with one tile to tap.
export function newMenuStart(menu: MenuConfig): { units: MenuUnit[]; step: string } {
  const units = presetMenuUnits(menu).map(u => ({ itemId: u.itemId, options: defaultSelection(unitOptions(menu, u.itemId)) }));
  return { units, step: menuStartStep(menu, units)?.key ?? 'summary' };
}
// "Zum Menü machen" from a dish (the menu's first slot, its options chosen in the dish's dialog): the other preset
// slots come chosen too, and the dialog starts at the first step that is open, or that asks for the options of a
// product after the dish (Soße for the Pommes).
export function leadMenuStart(menu: MenuConfig, lead: MenuUnit): { units: MenuUnit[]; step: string } {
  const first = menu.slots.groups[0]?.id;
  const rest = presetMenuUnits(menu).filter(u => menu.slots.items.find(i => i.id === u.itemId)?.groupId !== first).map(u => u.itemId);
  const units = reconcileUnits(menu, [lead], [lead.itemId, ...rest]);
  return { units, step: menuStartStep(menu, units, 1)?.key ?? 'summary' };
}
// The first step whose choice is not complete, or the summary.
export function firstOpenStep(menu: MenuConfig, units: readonly MenuUnit[]): MenuStep {
  const steps = menuSteps(menu, units);
  return steps.find(s => { const c = stepCheck(menu, units, s); return c !== null && !c.result.ok; }) ?? steps[steps.length - 1];
}

// The choice as the order RPC takes it.
export const menuChoice = (units: readonly MenuUnit[]) => ({ optionIds: units.map(u => u.itemId), componentOptions: units.map(u => u.options) });
// The menu as charged (a loyalty reward waives the menu price in every price mode, like the order RPC: the fixed mode
// at 0, so it costs only its surcharges and options).
export const chargedMenu = (menu: MenuConfig, reward: boolean): MenuConfig =>
  (reward ? { ...pricedMenu(menu), priceCents: 0, pricingMode: undefined, pricingPercent: null, pricingAmountCents: null } : menu);
// The menu price of the chosen units by the menu's price mode (menuPrice: fixed, or their single prices less percent /
// amount).
const unitsPrice = (menu: MenuConfig, units: readonly MenuUnit[]) => menuPrice(menu, units.map(u => unitProduct(menu, u.itemId)?.priceCents ?? 0));
// The price while the choice is still incomplete: menu price, slot surcharges and the products' option charges.
export function menuRunningTotal(menu: MenuConfig, units: readonly MenuUnit[]) {
  const sum = (config: OptionConfig, ids: readonly string[]) => pricedUnits(config, ids).reduce((s, u) => s + u.chargeCents, 0);
  return unitsPrice(menu, units) + sum(pricedMenu(menu).slots, units.map(u => u.itemId)) + units.reduce((s, u) => s + sum(unitOptions(menu, u.itemId), u.options), 0);
}
// What the chosen products cost on their own minus what they cost in the menu (options cost the same either way).
export function menuSavings(menu: MenuConfig, units: readonly MenuUnit[]) {
  const single = units.reduce((s, u) => s + (unitProduct(menu, u.itemId)?.priceCents ?? 0), 0);
  const slots = pricedUnits(pricedMenu(menu).slots, units.map(u => u.itemId)).reduce((s, u) => s + u.chargeCents, 0);
  return single - unitsPrice(menu, units) - slots;
}

// The cart line of a checked choice: the slot units in the rule's order with their share of the menu price, and per
// unit its options (aligned with the units, as component_options).
export function menuCartParts(menu: MenuConfig, options: readonly MenuOption[]): { options: CartOption[]; component_options: CartOption[][] } {
  const linked = (config: OptionConfig, id: string) => config.items.find(i => i.id === id)?.linkedProductId ?? null;
  const units: CartOption[] = [];
  const components: CartOption[][] = [];
  for (const o of options) {
    if ('productId' in o) {
      units.push({ id: o.id, group_id: o.groupId, name: o.name, price_delta_cents: o.chargeCents, linked_product_id: o.productId, included_cents: o.includedCents });
      components.push([]);
    } else {
      const unit = units[units.length - 1];
      components[components.length - 1]?.push({ id: o.id, group_id: o.groupId, name: o.name, price_delta_cents: o.chargeCents,
        linked_product_id: unit ? linked(unitOptions(menu, unit.id), o.id) : null });
    }
  }
  return { options: units, component_options: components };
}
// A menu cart line back as units (editing it in the dialog, ordering it again).
export function lineUnits(line: { options: readonly { id: string }[]; component_options?: readonly (readonly { id: string }[])[] }): MenuUnit[] {
  return line.options.map((o, i) => ({ itemId: o.id, options: (line.component_options?.[i] ?? []).map(c => c.id) }));
}
// The check of a whole choice (the cart button), as the order RPC will run it.
export function checkMenu(menu: MenuConfig, units: readonly MenuUnit[], reward: boolean) {
  return menuSelection(chargedMenu(menu, reward), menuChoice(units));
}

// Whether a cart line is a menu (it carries component_options).
export const isMenuLine = (line: { component_options?: unknown }) => Array.isArray(line.component_options);
