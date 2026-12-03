// Kundendisplay, live mitschauen (docs/KUNDENDISPLAY.md "Live mitschauen"): the product or menu open in the Theke's
// configurator as the display shows it ("Wird zusammengestellt"), and the queue that sends the Theke's state. Pure (no
// React, no Supabase), so the Theke's tests cover it without a browser. Only catalogue data leaves here: the product's
// id, name, picture and prices and the names of the chosen options. Never the kitchen note of the sheet, never anything
// about the customer.
import { pricedUnits, type OptionConfig } from '@koefteman/orders/options';
import { pricedMenu, type MenuConfig } from '@koefteman/orders/menus';
import {
  counterLineDeposit, currentStep, menuDraftCents, menuSteps, menuUnitOptions, optionDraftCents, productSteps, type CounterTileImage,
} from './counterModel';
import type { DisplayBuilding, DisplayChoice, DisplayImage } from './customerDisplayModel';

// What the Theke's open sheet holds (Counter.tsx Draft), minus the note.
export type DisplayDraft = {
  product: { id: string; name: string };
  // The product's price (productPriceCents); a menu's comes from its config.
  basePriceCents: number;
  config: OptionConfig | null; menu: MenuConfig | null;
  optionIds: readonly string[]; componentOptions: readonly (readonly string[])[]; stepKey: string;
};

// A tile picture as a public Storage object (bucket + path) the display may load; a plain image URL only when it is
// such an object's public address, otherwise none (the display never loads another address).
const PUBLIC_OBJECT = /\/storage\/v1\/object\/public\/(product-images|menu-banners)\/([^?#]+)$/;
export function displayImage(image: CounterTileImage): DisplayImage | undefined {
  if (!image) return undefined;
  if (image.kind !== 'url') return { bucket: image.kind === 'banner' ? 'menu-banners' : 'product-images', path: image.path };
  const match = PUBLIC_OBJECT.exec(image.url.split(/[?#]/)[0] ?? '');
  if (!match) return undefined;
  try { return { bucket: match[1], path: decodeURIComponent(match[2]) }; } catch { return undefined; }
}

// The chosen units of one option config, equal ones together ("2× Extra Köfte" with both surcharges), in group order.
function optionChoices(config: OptionConfig, optionIds: readonly string[], sub: boolean): DisplayChoice[] {
  const out: (DisplayChoice & { id: string; count: number })[] = [];
  for (const unit of pricedUnits(config, optionIds)) {
    const seen = out.find(c => c.id === unit.id);
    if (seen) { seen.count += 1; seen.cents += unit.chargeCents; continue; }
    const group = config.groups.find(g => g.id === unit.groupId)?.name ?? '';
    out.push({ id: unit.id, count: 1, group, text: unit.name, cents: unit.chargeCents, ...(sub ? { sub: true } : {}) });
  }
  return out.map(({ id: _id, count, ...c }) => ({ ...c, text: count > 1 ? `${count}× ${c.text}` : c.text }));
}

// A menu priced as the sum of its chosen products (minus a percent or an amount): there is no fixed base price, so the
// display shows each product's own single price instead of a base line, and the menu's discount as a line of its own.
export const isSumPricedMenu = (menu: Pick<MenuConfig, 'pricingMode'>) =>
  menu.pricingMode === 'sum_minus_percent' || menu.pricingMode === 'sum_minus_amount';
const singlePrice = (menu: MenuConfig, itemId: string) => {
  const linked = menu.slots.items.find(i => i.id === itemId)?.linkedProductId;
  return (linked && menu.products[linked]?.priceCents) || 0;
};
export const MENU_DISCOUNT_TEXT = 'Menü-Rabatt';

// A menu's choice in slot order: each chosen product with its slot surcharge (a sum-priced menu: its single price),
// then its own options (sub).
function menuChoices(menu: MenuConfig, optionIds: readonly string[], componentOptions: readonly (readonly string[])[]): DisplayChoice[] {
  const slots = pricedMenu(menu).slots;
  const sum = isSumPricedMenu(menu);
  // The slot surcharge of each unit, in selection order (pricedUnits orders by slot; equal ids keep their order).
  const priced = pricedUnits(slots, optionIds);
  const taken = new Map<string, number>();
  const chargeOf = (id: string) => {
    const n = taken.get(id) ?? 0;
    taken.set(id, n + 1);
    return priced.filter(u => u.id === id)[n]?.chargeCents ?? 0;
  };
  const units = optionIds.map((id, i) => ({ id, i, cents: sum ? singlePrice(menu, id) : chargeOf(id) }));
  const groupPos = new Map(slots.groups.map((g, pos) => [g.id, pos]));
  const slotOf = (id: string) => groupPos.get(slots.items.find(item => item.id === id)?.groupId ?? '') ?? Number.MAX_SAFE_INTEGER;
  return units.filter(u => slots.items.some(item => item.id === u.id))
    .sort((a, b) => slotOf(a.id) - slotOf(b.id) || a.i - b.i)
    .flatMap(u => {
      const item = slots.items.find(x => x.id === u.id)!;
      const group = slots.groups.find(g => g.id === item.groupId)?.name ?? '';
      return [{ group, text: item.name, cents: u.cents }, ...optionChoices(menuUnitOptions(menu, u.id), componentOptions[u.i] ?? [], true)];
    });
}

// The products whose Pfand one unit of the item carries besides its own, as the Theke counts them on add
// (Counter.tsx confirmDraft → counterLineDeposit): the products linked to the chosen options, for a menu the product of
// each chosen unit and the products linked to that unit's options.
function linkedProducts(draft: DisplayDraft): (string | null | undefined)[] {
  const { menu, config } = draft;
  const ofOptions = (c: OptionConfig, ids: readonly string[]) =>
    pricedUnits(c, ids).map(u => c.items.find(i => i.id === u.id)?.linkedProductId);
  if (menu) {
    return draft.optionIds.flatMap((id, i) => {
      const item = menu.slots.items.find(x => x.id === id);
      return item ? [item.linkedProductId, ...ofOptions(menuUnitOptions(menu, id), draft.componentOptions[i] ?? [])] : [];
    });
  }
  return config ? ofOptions(config, draft.optionIds) : [];
}

// The block for the display: name, picture, base price, the choices so far with their surcharges, the item's price so
// far (the same as the sheet's title: optionDraftCents / menuDraftCents), its Pfand (deposits: product id → cents, as
// productDeposits) and the step being chosen. A sum-priced menu has no base line (noBase): its lines are the products'
// single prices, the options' surcharges and the menu's discount, and they add up to the item's price.
export function displayBuilding(draft: DisplayDraft, image: CounterTileImage, deposits: ReadonlyMap<string, number> = new Map()): DisplayBuilding {
  const { menu, config } = draft;
  const choices = menu ? menuChoices(menu, draft.optionIds, draft.componentOptions)
    : config ? optionChoices(config, draft.optionIds, false) : [];
  const priceCents = menu ? menuDraftCents(menu, draft.optionIds, draft.componentOptions)
    : optionDraftCents(draft.basePriceCents, config ?? { groups: [], items: [] }, draft.optionIds);
  const noBase = !!menu && isSumPricedMenu(menu);
  const lines = choices.reduce((sum, c) => sum + c.cents, 0);
  if (noBase && priceCents !== lines) choices.push({ group: '', text: MENU_DISCOUNT_TEXT, cents: priceCents - lines });
  const steps = menu ? menuSteps(menu, draft.optionIds, draft.componentOptions) : config ? productSteps(config, draft.optionIds) : [];
  const step = currentStep(steps, draft.stepKey).step?.name ?? '';
  const img = displayImage(image);
  const depositCents = counterLineDeposit(draft.product.id, linkedProducts(draft), deposits);
  return {
    kind: menu ? 'menu' : 'product',
    productId: draft.product.id,
    name: draft.product.name,
    ...(img ? { image: img } : {}),
    baseCents: noBase ? 0 : Math.max(0, priceCents - lines),
    priceCents,
    ...(depositCents > 0 ? { depositCents } : {}),
    ...(noBase ? { noBase: true } : {}),
    choices,
    ...(step ? { step } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// Sending: every tap changes the state, so the Theke does not send each one. A change waits PUBLISH_DELAY_MS for the
// next tap (a quick series of taps is one request), but never longer than PUBLISH_MAX_WAIT_MS after the first unsent
// change, so the display follows a long series too. One request at a time: a change made meanwhile is sent when it
// returns, so an older state can never overtake a newer one. The last state is always sent (open, each choice, add,
// cancel). A burst of taps is at most one request per PUBLISH_DELAY_MS (and one in flight); the display reads once a
// second anyway.
// ---------------------------------------------------------------------------------------------
export const PUBLISH_DELAY_MS = 200;
export const PUBLISH_MAX_WAIT_MS = 800;

type Timers = { setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (handle: unknown) => void; now: () => number };
const realTimers: Timers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

export type PublishQueue = {
  // A new state (JSON) to send after the delay; the same state as the last one pushed is ignored.
  push(json: string): void;
  // Send the latest state now (or right after the request in flight): the heartbeat and "refresh".
  flush(): void;
  // Stop: nothing more is sent (the Theke unmounts).
  stop(): void;
};

export function publishQueue(send: (json: string) => Promise<unknown>, timers: Timers = realTimers,
  delayMs = PUBLISH_DELAY_MS, maxWaitMs = PUBLISH_MAX_WAIT_MS): PublishQueue {
  let latest: string | null = null;
  let sent: string | null = null;
  let timer: unknown = null;
  let firstUnsent: number | null = null;
  let inFlight = false;
  let again = false;
  let stopped = false;

  const clear = () => { if (timer !== null) { timers.clearTimeout(timer); timer = null; } };
  const fire = () => {
    clear();
    if (stopped || latest === null) return;
    if (inFlight) { again = true; return; }
    const json = latest;
    sent = json; firstUnsent = null; inFlight = true;
    void Promise.resolve().then(() => send(json)).catch(() => {}).finally(() => {
      inFlight = false;
      if (again) { again = false; if (latest !== sent) fire(); }
    });
  };
  return {
    push(json) {
      if (stopped || json === latest) return;
      latest = json;
      const now = timers.now();
      firstUnsent ??= now;
      clear();
      timer = timers.setTimeout(fire, Math.max(0, Math.min(delayMs, firstUnsent + maxWaitMs - now)));
    },
    flush() {
      if (stopped || latest === null) return;
      sent = null;
      fire();
    },
    stop() { stopped = true; clear(); },
  };
}
