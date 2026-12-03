import { useEffect, useMemo, useRef, useState } from 'react';
import { drinkPictures, menuPartKind, pricedMenu } from '@koefteman/orders/menus';
import { FoodDetails } from './FoodLabels';
import { lineFood, NOT_ORDERABLE, type StorefrontFoodInfo } from './foodInfo';
import { LineOptions } from './LineOptions';
import type { LoyaltyReward } from './loyalty';
import { selectionProblem, type CartOption } from './productOptions';
import { chargedMenu, checkMenu, chooseSlotOption, chooseUnitOption, menuCartParts, menuRunningTotal, menuSavings, menuSteps, slotConfig, stepCheck, unitOptions, type MenuStep, type MenuUnit, type StorefrontMenu } from './shopMenus';
import { ActionLabel, DialogPrice, MenuParts, MenuProgress, type MenuPart } from '@koefteman/shop-ui/dialog';
import { OptionGroups } from './OptionGroups';
import ProductVideoPlayer from './ProductVideoPlayer';
import type { ProductVideo } from './productVideos';

function money(cents: number, currency: string) { return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100); }
const FOOD_PENDING = 'Allergenangaben sind noch nicht verfügbar – derzeit nicht bestellbar';

export type MenuLineParts = { options: CartOption[]; component_options: CartOption[][]; unit_total_cents: number; preparation_note: string };

// The menu dialog (docs/MENUES.md): its parts (the slots) on top as tiles with the chosen product's picture (a drink
// without), one step per slot, after a slot one step per option group of each product chosen there (Zutaten, then
// Soße; menuFlow, the same as at the Theke), then a summary with the preparation note. A slot that offers one product only
// comes chosen (newMenuStart) and asks nothing: its part starts with that product's Zutaten. Prices come from the menu's
// server config and the shared rule; the order RPC prices the line again. initialStep: the key of the step to open
// (default: the first).
// image: the menu banner's carousel crop, the menu's photo or image address, else its video's poster (none: no image). wideImage: image is
// the menu banner's carousel crop (16:9), shown whole instead of cut to the drawer's image height. video: the menu
// product's video (productVideos.ts): a small preview below image that swaps places with it on tap (ProductVideoPlayer).
export function MenuDialog({ menu, product, image, wideImage = false, video = null, foodInfo, foodError, currency, reward, editing, initialUnits, initialStep, initialNote, onAdd, onShowAllergens }: {
  menu: StorefrontMenu; product: { id: string; name: string; description: string | null }; image?: string; wideImage?: boolean; video?: ProductVideo | null; foodInfo: StorefrontFoodInfo | null; foodError: string; currency: string;
  reward: LoyaltyReward | null; editing: boolean; initialUnits: MenuUnit[]; initialStep?: string; initialNote: string;
  onAdd: (parts: MenuLineParts) => void; onShowAllergens: () => void;
}) {
  const config = menu.config;
  const [units, setUnits] = useState<MenuUnit[]>(initialUnits);
  const [stepKey, setStepKey] = useState(initialStep ?? menuSteps(config, initialUnits)[0].key);
  const [note, setNote] = useState(initialNote);
  const [error, setError] = useState('');
  const stepsRef = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  const steps = useMemo(() => menuSteps(config, units), [config, units]);
  // A step that went away (its product was swapped) falls back to the first step of its slot.
  const found = steps.findIndex(s => s.key === stepKey);
  const index = found >= 0 ? found : Math.max(0, slotStart(steps, stepKey.split(':')[1] ?? ''));
  const step = steps[index];
  const openIndex = steps.findIndex(s => { const c = stepCheck(config, units, s); return c !== null && !c.result.ok; });
  useEffect(() => { if (moved.current) stepsRef.current?.scrollIntoView?.({ block: 'start' }); moved.current = true; }, [step.key]);

  const charged = chargedMenu(config, Boolean(reward));
  const total = menuRunningTotal(charged, units);
  const savings = reward ? 0 : menuSavings(config, units);
  const chosenOptions = units.flatMap(u => [{ id: u.itemId, name: config.slots.items.find(i => i.id === u.itemId)?.name ?? '' },
    ...u.options.map(id => ({ id, name: unitOptions(config, u.itemId).items.find(i => i.id === id)?.name ?? '' }))]);
  const food = foodInfo ? lineFood(foodInfo, product, chosenOptions, true) : null;
  const orderable = Boolean(food?.declared);
  const checked = checkMenu(config, units, Boolean(reward));
  const preview = checked.ok ? menuCartParts(config, checked.options) : null;

  function go(next: MenuStep) { setError(''); setStepKey(next.key); }
  function stepError(s: MenuStep) { const c = stepCheck(config, units, s); return c && !c.result.ok ? selectionProblem(c.config, c.result) : ''; }
  function forward() {
    if (step.kind !== 'summary') { const problem = stepError(step); if (problem) { setError(problem); return; } go(steps[index + 1]); return; }
    if (!checked.ok) {
      // The first step that does not pass shows why.
      const open = steps.find(s => stepError(s));
      if (open) { setStepKey(open.key); setError(stepError(open)); } else setError('Eine gewählte Option ist nicht mehr verfügbar. Bitte wähle neu.');
      return;
    }
    if (!orderable) { setError(foodInfo ? NOT_ORDERABLE : FOOD_PENDING); return; }
    const parts = menuCartParts(config, checked.options);
    onAdd({ ...parts, unit_total_cents: checked.menuPriceCents + checked.chargeCents, preparation_note: note.trim() });
  }
  function choose(result: { units: MenuUnit[]; error: string }) { setUnits(result.units); setError(result.error); }

  const slotName = (groupId: string) => config.slots.groups.find(g => g.id === groupId)?.name ?? '';
  const unitName = (u?: MenuUnit) => (u ? config.slots.items.find(i => i.id === u.itemId)?.name ?? '' : '');
  const optionGroupName = (u: MenuUnit | undefined, groupId: string) => (u ? unitOptions(config, u.itemId).groups.find(g => g.id === groupId)?.name ?? '' : '');
  const offer = menu.offer;
  return <>
    {video && image ? <ProductVideoPlayer key={video.src} video={video} image={image} name={product.name} wide={wideImage}/> : image && <img className={`drawer-product-image${wideImage ? ' is-banner' : ''}`} src={image} alt={wideImage ? '' : product.name}/>}
    <p className="drawer-label">{reward ? 'TREUEPRÄMIE' : editing ? 'POSITION BEARBEITEN' : 'MENÜ ZUSAMMENSTELLEN'}</p>
    <h2>{product.name}</h2>
    {reward ? <p className="drawer-base-price"><s>{money(menu.offer?.priceCents ?? config.priceCents, currency)}</s> GRATIS · {reward.cardName}<span className="vat-hint">inkl. MwSt.</span></p>
      : <DialogPrice price={money(offer?.priceCents ?? config.priceCents, currency)} was={offer && offer.savingsCents > 0 ? money(offer.singleCents, currency) : null} save={offer && offer.savingsCents > 0 ? `Du sparst ${money(offer.savingsCents, currency)}` : null}/>}
    {product.description && <p className="drawer-description">{product.description}</p>}
    <MenuProgress ref={stepsRef} names={[...config.slots.groups.map(g => g.name), 'Übersicht']} current={step.kind === 'summary' ? config.slots.groups.length : config.slots.groups.findIndex(g => g.id === step.groupId)}
      targets={[...config.slots.groups.map(g => slotStart(steps, g.id)), steps.length - 1]} openIndex={openIndex}
      title={step.kind === 'summary' ? 'Übersicht' : step.kind === 'options' ? `${optionGroupName(units[step.unitIndex], step.optionGroupId)} für ${unitName(units[step.unitIndex])}` : `${slotName(step.groupId)} wählen`}
      onGo={at => go(steps[at])}/>
    <MenuParts parts={menuParts(config, units, i => openIndex >= 0 && slotStart(steps, config.slots.groups[i]?.id ?? '') > openIndex)}
      current={step.kind === 'summary' ? -1 : config.slots.groups.findIndex(g => g.id === step.groupId)}
      onGo={i => { const at = slotStart(steps, config.slots.groups[i]?.id ?? ''); if (at >= 0) go(steps[at]); }}/>
    {step.kind === 'slot' && <div className="menu-step-body">
      <OptionGroups config={slotConfig(pricedMenu(charged), step.groupId)} selection={units.map(u => u.itemId).filter(id => slotConfig(config, step.groupId).items.some(i => i.id === id))} foodInfo={foodInfo} currency={currency} free="inklusive" slot onChoose={(itemId, change) => choose(chooseSlotOption(config, units, itemId, change))}/>
    </div>}
    {step.kind === 'options' && <div className="menu-step-body">
      <OptionGroups config={unitOptions(config, units[step.unitIndex]?.itemId ?? '')} groupIds={[step.optionGroupId]} selection={units[step.unitIndex]?.options ?? []} foodInfo={foodInfo} currency={currency} onChoose={(itemId, change) => choose(chooseUnitOption(config, units, step.unitIndex, itemId, change))}/>
    </div>}
    {step.kind === 'summary' && <div className="menu-step-body">
      <section className="option-section menu-summary"><h3>DEIN MENÜ</h3>
        {preview ? <div className="cart-line-options menu-summary-lines"><LineOptions line={preview} currency={currency}/></div> : <p>Bitte vervollständige deine Auswahl.</p>}
        {savings > 0 && <p className="menu-save-note">Du sparst {money(savings, currency)} gegenüber dem Einzelkauf.</p>}
      </section>
      {foodInfo && food ? <FoodDetails info={foodInfo} food={food} onShowAll={onShowAllergens}/> : foodError && <p className="food-missing-note">Allergeninformationen konnten nicht geladen werden. Bitte frag vor der Bestellung im Restaurant nach.</p>}
      <section className="option-section preparation-note-section"><h3>HINWEIS ZUR ZUBEREITUNG</h3><p>Optional – gilt nur für diese Position.</p><textarea value={note} maxLength={500} onChange={e => setNote(e.target.value)} placeholder="z. B. extra scharf, Fleisch gut durch, ohne Zwiebeln"/></section>
    </div>}
    {error && <div className="selection-error" role="alert">{error}</div>}
    <div className="drawer-footer menu-footer">
      <strong className="drawer-total">GESAMT · {money(total, currency)}<span className="drawer-vat-hint">inkl. MwSt.</span></strong>
      <div className="menu-actions">
        {index > 0 && <button className="menu-back-button" type="button" onClick={() => go(steps[index - 1])}>← ZURÜCK</button>}
        {step.kind !== 'summary'
          ? <button className="add-button" type="button" onClick={forward}><ActionLabel label="WEITER →"/></button>
          : <>{!orderable && <p className="not-orderable-note" id="menu-not-orderable" role="status">{foodInfo ? NOT_ORDERABLE : FOOD_PENDING}</p>}
            <button className="add-button" type="button" disabled={!orderable} aria-describedby={orderable ? undefined : 'menu-not-orderable'} onClick={forward}>{!orderable ? <ActionLabel label="NICHT BESTELLBAR"/> : editing ? <ActionLabel label="ÄNDERUNGEN SPEICHERN"/> : <ActionLabel label={reward ? 'PRÄMIE IN DEN WARENKORB' : 'IN DEN WARENKORB'} price={money(total, currency)}/>}</button></>}
      </div>
    </div>
  </>;
}

// The menu's parts as the shared tiles show them (@koefteman/shop-ui MenuParts): per slot the chosen product's picture
// (the slot's only product before a choice; a drink part a small picture of up to three of its drinks, drinkPictures),
// the product with its options, a check once the part passes. blocked: a slot whose steps cannot be opened yet.
function menuParts(config: StorefrontMenu['config'], units: MenuUnit[], blocked: (slotIndex: number) => boolean): MenuPart[] {
  return config.slots.groups.map((group, i) => {
    const items = config.slots.items.filter(item => item.groupId === group.id);
    const chosen = units.filter(u => items.some(item => item.id === u.itemId));
    const drink = menuPartKind(config, group.id) === 'getraenk';
    const shown = items.find(item => item.id === (chosen[0]?.itemId ?? (items.length === 1 ? items[0].id : '')));
    const image = drink ? null : shown?.imageUrl ?? null;
    const drinks = drink ? drinkPictures(items, item => Boolean(item.imageUrl)) : [];
    const text = chosen.map(u => { const own = unitOptions(config, u.itemId); const names = u.options.map(id => own.items.find(x => x.id === id)?.name).filter(Boolean);
      return `${items.find(item => item.id === u.itemId)?.name ?? ''}${names.length ? ` (${names.join(', ')})` : ''}`; }).join(' · ');
    return { id: group.id, name: group.name, text, done: chosen.length > 0 && stepsPass(config, units, group.id), disabled: blocked(i),
      image: image && <img src={image} alt="" loading="lazy"/>, drinks: drinks.map(d => <img key={d.id} src={d.imageUrl!} alt="" loading="lazy"/>),
      placeholder: drink ? '🥤' : (group.name[0] ?? '').toUpperCase() };
  });
}
// The index of a slot's first step (its choice, or the first options step of a preset product), or -1.
const slotStart = (steps: readonly MenuStep[], groupId: string) => steps.findIndex(s => s.kind !== 'summary' && s.groupId === groupId);
const stepsPass = (config: StorefrontMenu['config'], units: MenuUnit[], groupId: string) =>
  menuSteps(config, units).filter(s => s.kind !== 'summary' && s.groupId === groupId).every(s => stepCheck(config, units, s)?.result.ok !== false);
