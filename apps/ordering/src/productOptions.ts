// Options in the shop's product dialog (docs/OPTION_RULES.md). The config comes from get_product_options_v1, the same
// one the order RPC prices with; choosing, checking and pricing use the shared rule in @koefteman/orders/options. The
// selection is the list of chosen option ids in the order they were chosen, an id once per unit; the order RPC gets
// it unchanged as option_ids, so "N inklusive" goes to the same units in the dialog and in the order.
import { groupUnits, minimumUnits, optionSelection, unitsOf, parseOptionConfig, type ChosenOption, type OptionConfig, type OptionGroupConfig, type OptionItemConfig, type OptionSelection } from '@koefteman/orders/options';

// An option of a cart line, one entry per unit (as order_items.options). A menu's slot choice also carries its share
// of the menu price (included_cents, as order_items.options; docs/MENUES.md).
export type CartOption = { id: string; group_id: string; name: string; price_delta_cents: number; linked_product_id: string | null; included_cents?: number };

type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }> };
export async function loadProductOptions(supabase: RpcClient, tenantId: string, productId: string): Promise<OptionConfig> {
  const { data, error } = await supabase.rpc('get_product_options_v1', { p_tenant_id: tenantId, p_product_id: productId });
  if (error) throw new Error(error.message);
  return parseOptionConfig(data);
}

// A single-choice group (at most one unit): choosing another option replaces the choice, like a radio button.
export const isSingleChoice = (group: Pick<OptionGroupConfig, 'maxSelections'>) => group.maxSelections === 1;

// Tapping an option that can be chosen once: off when chosen, otherwise on (replacing the choice of a single-choice
// group). Returns the selection unchanged when the group is full; the dialog then says so.
export function toggleOption(config: OptionConfig, selection: readonly string[], itemId: string): string[] {
  const item = config.items.find(i => i.id === itemId);
  const group = item && config.groups.find(g => g.id === item.groupId);
  if (!item || !group) return [...selection];
  if (selection.includes(itemId)) return selection.filter(id => id !== itemId);
  if (isSingleChoice(group)) {
    const inGroup = new Set(config.items.filter(i => i.groupId === group.id).map(i => i.id));
    return [...selection.filter(id => !inGroup.has(id)), itemId];
  }
  return groupFull(config, selection, group) ? [...selection] : [...selection, itemId];
}

// One more unit of an option that may be chosen several times (up to its maxQuantity and the group's max), or one
// less (the last one chosen goes, so the included units stay where they were).
export function addUnit(config: OptionConfig, selection: readonly string[], itemId: string): string[] {
  const item = config.items.find(i => i.id === itemId);
  const group = item && config.groups.find(g => g.id === item.groupId);
  if (!item || !group || unitsOf(selection, itemId) >= item.maxQuantity || groupFull(config, selection, group)) return [...selection];
  return [...selection, itemId];
}
export function removeUnit(selection: readonly string[], itemId: string): string[] {
  const last = selection.lastIndexOf(itemId);
  return last < 0 ? [...selection] : [...selection.slice(0, last), ...selection.slice(last + 1)];
}
export const groupFull = (config: OptionConfig, selection: readonly string[], group: OptionGroupConfig) =>
  group.maxSelections !== null && groupUnits(config, selection, group.id) >= group.maxSelections;

// A tap ("toggle") or a step ("add" / "remove") on an option: the next selection, or the reason it stays as it is
// (the group is full).
export function applyChoice(config: OptionConfig, selection: readonly string[], itemId: string, change: 'toggle' | 'add' | 'remove'): { selection: string[]; error: string } {
  const next = change === 'remove' ? removeUnit(selection, itemId) : change === 'add' ? addUnit(config, selection, itemId) : toggleOption(config, selection, itemId);
  if (next.length !== selection.length || next.some((id, i) => id !== selection[i])) return { selection: next, error: '' };
  const group = config.groups.find(g => g.id === config.items.find(i => i.id === itemId)?.groupId);
  return { selection: [...selection], error: group && groupFull(config, selection, group) ? `In „${group.name}“ sind maximal ${group.maxSelections} Auswahlen möglich.` : '' };
}

// The choice when a product opens: nothing (captain decision 28.11.2026, "es ist nie nirgendswo was vorausgewählt"):
// every group starts empty whatever an option's defaultSelected says; a group with a minimum waits for the customer.
export function defaultSelection(_config: OptionConfig): string[] {
  return [];
}

// The options of a product added without its dialog (an upsell, a reward): the defaults (none), as an untouched
// dialog adds them. null when they do not pass the rule (a group with a minimum); the dialog has to open then.
export async function defaultCartOptions(supabase: RpcClient, tenantId: string, productId: string): Promise<CartOption[] | null> {
  const config = await loadProductOptions(supabase, tenantId, productId);
  const result = optionSelection(config, defaultSelection(config));
  return result.ok ? cartOptions(config, result.options) : null;
}

// The rule of a group in a few words and how often one option may be chosen: shared with the kiosk, which shows the
// shop's dialog (@koefteman/orders/options).
export { optionLimit, ruleHint } from '@koefteman/orders/options';

// The cart's options from a checked selection, with their linked product (as order_items.options).
export function cartOptions(config: OptionConfig, chosen: readonly ChosenOption[]): CartOption[] {
  return chosen.map(o => ({ id: o.id, group_id: o.groupId, name: o.name, price_delta_cents: o.chargeCents,
    linked_product_id: config.items.find(i => i.id === o.id)?.linkedProductId ?? null }));
}

// What the customer is told when a selection does not pass the rule.
export function selectionProblem(config: OptionConfig, result: OptionSelection): string {
  if (result.ok) return '';
  const groupName = (id: string) => config.groups.find(g => g.id === id)?.name ?? 'diese Auswahl';
  if (result.error === 'too_few') {
    const group = config.groups.find(g => g.id === result.groupId);
    const n = group ? minimumUnits(group) : 1;
    return `Bitte wähle mindestens ${n} Option${n === 1 ? '' : 'en'} für „${groupName(result.groupId)}“.`;
  }
  if (result.error === 'too_many') {
    const max = config.groups.find(g => g.id === result.groupId)?.maxSelections;
    return `Für „${groupName(result.groupId)}“ ${max === 1 ? 'ist nur eine Auswahl' : `sind maximal ${max} Auswahlen`} erlaubt.`;
  }
  if (result.error === 'option_quantity') {
    const item = config.items.find(i => i.id === result.itemId);
    return `„${item?.name ?? 'Diese Option'}“ ist höchstens ${item?.maxQuantity ?? 1}× wählbar.`;
  }
  return 'Eine gewählte Option ist nicht mehr verfügbar. Bitte wähle neu.';
}

// Cart, checkout and account list an option chosen several times once, with its count and the sum of its units.
export function groupedOptions<T extends { id: string; name: string; price_delta_cents: number }>(options: readonly T[]) {
  const rows: { id: string; name: string; count: number; cents: number }[] = [];
  for (const o of options) {
    const row = rows.find(r => r.id === o.id);
    if (row) { row.count += 1; row.cents += Number(o.price_delta_cents) || 0; } else rows.push({ id: o.id, name: o.name, count: 1, cents: Number(o.price_delta_cents) || 0 });
  }
  return rows;
}
export const optionLabel = (row: { name: string; count: number }) => `${row.count > 1 ? `${row.count}× ` : ''}${row.name}`;
