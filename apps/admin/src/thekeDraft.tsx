// The configurator dialog of the Theke and the self-service kiosk (docs/THEKE.md "Konfiguration", docs/KIOSK.md): what
// is being chosen (a product with its options, or a menu part by part), its live price, the dialog's buttons and the cart
// line it becomes. The same steps and prices as the shop; the shared rules stay in @koefteman/orders and counterModel.
import { menuSelection, type MenuConfig } from '@koefteman/orders/menus';
import { optionSelection, type OptionConfig } from '@koefteman/orders/options';
import {
  counterLineDeposit, currentStep, formatMoney, menuDetail, menuLineParts, menuDraftCents, menuSteps, optionDetail, optionDraftCents, productPriceCents,
  productSteps, type CounterCartLine, type CounterProduct,
} from './counterModel';
import Button from './ui/Button';

export type Draft = {
  product: CounterProduct; isMenu: boolean; config: OptionConfig | null; menu: MenuConfig | null;
  optionIds: string[]; componentOptions: string[][]; note: string; stepKey: string;
};

// The price the dialog shows while choosing, updated after every pick: a menu its price with the parts and charges
// chosen so far (menuDraftCents; complete, exactly its price), a single product its price with the options chosen so far.
export function draftCents(draft: Draft) {
  if (draft.isMenu && draft.menu) return menuDraftCents(draft.menu, draft.optionIds, draft.componentOptions);
  return optionDraftCents(productPriceCents(draft.product), draft.config ?? { groups: [], items: [] }, draft.optionIds);
}

// The dialog's buttons: back to the step before, and on to the next step ("Weiter: Soße →"), on the last step
// "Hinzufügen" with the price; disabled with "Soße wählen" while the current step does not pass.
export function DraftAction({ draft, cents, onConfirm, onStep }: { draft: Draft; cents: number; onConfirm: () => void; onStep: (key: string) => void }) {
  const steps = draft.isMenu && draft.menu ? menuSteps(draft.menu, draft.optionIds, draft.componentOptions)
    : draft.config ? productSteps(draft.config, draft.optionIds) : [];
  const { step, index } = currentStep(steps, draft.stepKey);
  const before = index > 0 ? steps[index - 1] : null;
  const next = steps[index + 1] ?? null;
  return <>
    {before && <Button variant="secondary" size="lg" onClick={() => onStep(before.key)}>← Zurück</Button>}
    {step && !step.ok ? <Button size="lg" className="theke-sheet-go" disabled>{step.name} wählen</Button>
      : next ? <Button size="lg" className="theke-sheet-go" onClick={() => onStep(next.key)}>Weiter: {next.name} →</Button>
        : <Button size="lg" className="theke-sheet-go" onClick={onConfirm}>Hinzufügen · {formatMoney(cents)}</Button>}
  </>;
}


export function optionError(sel: Exclude<ReturnType<typeof optionSelection>, { ok: true }>, config: OptionConfig) {
  if (sel.error === 'too_few') return `Bitte „${config.groups.find(g => g.id === sel.groupId)?.name ?? 'Option'}“ wählen.`;
  if (sel.error === 'too_many') return 'Zu viele Optionen gewählt.';
  return 'Optionen prüfen.';
}
export function menuError(sel: Exclude<ReturnType<typeof menuSelection>, { ok: true }>) {
  if ('error' in sel && (sel.error === 'too_few' || sel.error === 'too_many')) return 'Menü-Slots unvollständig.';
  return 'Menü prüfen.';
}

// The cart line of a finished choice, or the step to open with the reason (a product's own choice, a menu part, its
// Zutaten or Soße not chosen yet). deposits: product id → Pfand (productDeposits); key: the new line's key.
export function draftLine(draft: Draft, deposits: ReadonlyMap<string, number>, key: string):
  { ok: true; line: CounterCartLine } | { ok: false; error: string; stepKey: string | null } {
  const taxRate = draft.product.tax_rate == null ? null : Number(draft.product.tax_rate);
  if (draft.isMenu && draft.menu) {
    const menu = draft.menu;
    const sel = menuSelection(menu, { optionIds: draft.optionIds, componentOptions: draft.componentOptions });
    if (!sel.ok) {
      const open = menuSteps(menu, draft.optionIds, draft.componentOptions).find(s => !s.ok);
      return { ok: false, error: open ? `Bitte „${open.name}“ wählen.` : menuError(sel), stepKey: open?.key ?? null };
    }
    return { ok: true, line: {
      key, productId: draft.product.id, name: draft.product.name, quantity: 1,
      optionIds: draft.optionIds, componentOptions: draft.componentOptions, preparationNote: draft.note,
      unitCents: sel.menuPriceCents + sel.chargeCents, isMenu: true, isFree: false, taxRate,
      detail: menuDetail(menu, draft.optionIds, draft.componentOptions),
      menuParts: menuLineParts(menu, draft.optionIds, draft.componentOptions),
      depositCents: counterLineDeposit(draft.product.id, sel.options.map(o => 'productId' in o ? o.productId
        : Object.values(menu.products).flatMap(p => p.options.items).find(i => i.id === o.id)?.linkedProductId), deposits),
    } };
  }
  const config = draft.config ?? { groups: [], items: [] };
  const sel = optionSelection(config, draft.optionIds);
  if (!sel.ok) {
    const open = productSteps(config, draft.optionIds).find(s => !s.ok);
    return { ok: false, error: optionError(sel, config), stepKey: open?.key ?? null };
  }
  return { ok: true, line: {
    key, productId: draft.product.id, name: draft.product.name, quantity: 1,
    optionIds: draft.optionIds, componentOptions: [], preparationNote: draft.note,
    unitCents: productPriceCents(draft.product) + sel.chargeCents, isMenu: false, isFree: false, taxRate,
    detail: optionDetail(config, draft.optionIds),
    depositCents: counterLineDeposit(draft.product.id, sel.options.map(o => config.items.find(i => i.id === o.id)?.linkedProductId), deposits),
  } };
}
