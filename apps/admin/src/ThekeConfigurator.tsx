// The Theke's product configurator (docs/THEKE.md "Konfiguration"): every product in the same steps (its own choice,
// Zutaten, then Soße), a menu part by part with its parts on top as tiles (the chosen product's picture, a drink part
// a small picture of up to three of its drinks). Options are square tiles in a grid of four (compact, three in a row on
// a phone): name, price label ("gratis", "+0,30 €", live: once the inklusive units are used the others say
// "+0,30 €"), chosen = red edge, light red fill and a check mark, the text stays dark. Pricing and checks stay with the
// shared rule (@koefteman/orders/options, menus); this file only shows and chooses.
import { minimumUnits, optionPriceHint, unitsOf, type OptionConfig, type OptionItemConfig } from '@koefteman/orders/options';
import { drinkPictures, pricedMenu, type MenuConfig } from '@koefteman/orders/menus';
import { money } from './orderModel';
import {
  applyOptionChoice, chosenOptionsText, currentStep, defaultOptionSelection, isDrinkPart, menuSteps, menuUnitOptions, optionTilePrice,
  productSteps, tilePrice, type ThekeStep,
} from './counterModel';
import type { ThekeImageSrc } from './thekeCatalog';
import Icon from './ui/Icon';

type Change = 'toggle' | 'add' | 'remove';
type TileItem = Pick<OptionItemConfig, 'id' | 'name' | 'maxQuantity' | 'linkedProductId' | 'imagePath'>;
// The square image of an option or a slot product (docs/OPTION_RULES.md "Bilder der Optionen"), or null: text only.
type Thumb = (item: TileItem) => ThekeImageSrc | null;

// A tile picture: the small variant, the stored file when the variant does not load (transformation refused).
export function ThekeImg({ image, width, height, className }: { image: ThekeImageSrc; width: number; height: number; className?: string }) {
  return <img key={image.src} className={className} src={image.src} alt="" loading="lazy" decoding="async" width={width} height={height}
    onError={e => {
      const img = e.currentTarget;
      if (img.dataset.fallback || image.fallback === image.src) return;
      img.dataset.fallback = '1';
      img.src = image.fallback;
    }} />;
}

// The steps as numbered tabs: the ones behind the current step with a check once they pass, the current one solid;
// each jumps to its step.
function StepTabs({ steps, index, onStep }: { steps: readonly ThekeStep[]; index: number; onStep: (key: string) => void }) {
  if (steps.length < 2) return null;
  return <ol className="theke-cfg-steps" aria-label="Schritte">{steps.map((s, i) => (
    <li key={s.key}><button type="button" className={`theke-cfg-step${i === index ? ' on' : ''}${s.ok && i < index ? ' done' : ''}`}
      aria-current={i === index ? 'step' : undefined} onClick={() => onStep(s.key)}>
      {s.ok && i < index ? <Icon name="check" size={16} /> : <span className="theke-cfg-step-no">{i + 1}</span>}{s.name}
    </button></li>
  ))}</ol>;
}

// The rule of a group in a few words: "Pflicht · bis zu 3", with its price rule for a product's options
// (optionPriceHint, the shop's wording): "Pflicht · bis zu 3 · 1 Soße gratis · Chili-Öl immer gratis · jede weitere
// Soße +0,30 €". A menu's slot (priceRule off) has none: its tiles show the surcharges.
export function ruleText(group: OptionConfig['groups'][number], items: readonly OptionItemConfig[], priceRule: boolean) {
  const min = minimumUnits(group);
  return [min > 0 ? (min > 1 ? `mindestens ${min}` : 'Pflicht') : 'optional',
    group.maxSelections === 1 ? 'eine Auswahl' : group.maxSelections != null ? `bis zu ${group.maxSelections}` : '',
    priceRule ? optionPriceHint(group, items, money) : ''].filter(Boolean).join(' · ');
}

// One group's options as square tiles. price: the label of an option; thumb: its picture (menu slot products);
// priceRule: say the group's price rule (a product's options, not a menu's slot).
export function OptionTiles({ config, groupId, selected, onChoose, price, thumb, priceRule = true }: {
  config: OptionConfig; groupId: string; selected: readonly string[]; onChoose: (id: string, change: Change) => void;
  price: (item: TileItem) => { free: boolean; text: string }; thumb?: Thumb; priceRule?: boolean;
}) {
  const group = config.groups.find(g => g.id === groupId);
  if (!group) return null;
  const items = config.items.filter(i => i.groupId === groupId);
  const units = selected.filter(id => items.some(i => i.id === id)).length;
  const full = group.maxSelections != null && units >= group.maxSelections;
  return <section className="theke-cfg-group" aria-label={group.name}>
    <p className="theke-cfg-rule"><strong>{group.name}</strong> · {ruleText(group, items, priceRule)}</p>
    <div className="theke-opts">{items.map(item => {
      const count = unitsOf(selected, item.id);
      const label = price(item);
      const src = thumb?.(item) ?? null;
      const body = <>
        {src && <span className="theke-opt-img"><ThekeImg image={src} width={160} height={160} /></span>}
        <span className="theke-opt-name">{count > 1 ? `${count}× ${item.name}` : item.name}</span>
        <span className={`theke-opt-price${label.free ? ' free' : ''}`}>{label.text}</span>
        {count > 0 && <span className="theke-opt-check" aria-hidden="true"><Icon name="check" size={16} /></span>}
      </>;
      const cls = `theke-opt${count ? ' on' : ''}${src ? ' with-img' : ''}`;
      if (item.maxQuantity > 1) {
        return <div key={item.id} className={`${cls} qty`} role="group" aria-label={item.name}>
          {body}
          <span className="theke-opt-stepper">
            <button type="button" aria-label={`${item.name} entfernen`} disabled={!count} onClick={() => onChoose(item.id, 'remove')}>−</button>
            <output aria-live="polite">{count}</output>
            <button type="button" aria-label={`${item.name} hinzufügen`} disabled={count >= item.maxQuantity || full}
              onClick={() => onChoose(item.id, 'add')}>+</button>
          </span>
        </div>;
      }
      const single = group.maxSelections === 1;
      return <button key={item.id} type="button" className={cls} aria-pressed={count > 0} disabled={!count && full && !single}
        onClick={() => onChoose(item.id, 'toggle')}>{body}</button>;
    })}</div>
  </section>;
}

export function NoteField({ note, onNote }: { note: string; onNote: (n: string) => void }) {
  return <label className="theke-note-field"><span className="sr-only">Hinweis für die Küche</span>
    <input value={note} onChange={e => onNote(e.target.value)} placeholder="Hinweis für die Küche (optional), z. B. ohne Zwiebeln" /></label>;
}

// A single product: its steps as tabs, the current step's tiles (with the option's image when it has one), the note.
export function ProductConfigurator({ config, optionIds, onChange, stepKey, onStep, note, onNote, thumbFor }: {
  config: OptionConfig; optionIds: string[]; onChange: (ids: string[]) => void; stepKey: string; onStep: (key: string) => void;
  note: string; onNote: (n: string) => void; thumbFor?: Thumb;
}) {
  const steps = productSteps(config, optionIds);
  const { step, index } = currentStep(steps, stepKey);
  return <>
    <StepTabs steps={steps} index={index} onStep={onStep} />
    {step && <OptionTiles config={config} groupId={step.key} selected={optionIds}
      onChoose={(id, change) => onChange(applyOptionChoice(config, optionIds, id, change))}
      price={item => optionTilePrice(config, optionIds, item.id)} thumb={thumbFor} />}
    <NoteField note={note} onNote={onNote} />
  </>;
}

// After a slot change: every unit keeps its options where it stays, a new one starts with its product's defaults.
export function reconcileComponentOptions(menu: MenuConfig, prevIds: string[], prevComps: string[][], nextIds: string[]): string[][] {
  const seen = new Map<string, number>();
  return nextIds.map(itemId => {
    const n = seen.get(itemId) ?? 0;
    seen.set(itemId, n + 1);
    const prevIndex = prevIds.reduce<number[]>((at, id, i) => (id === itemId ? [...at, i] : at), [])[n];
    if (prevIndex != null) return [...(prevComps[prevIndex] ?? [])];
    return defaultOptionSelection(menuUnitOptions(menu, itemId));
  });
}

// A menu: its parts (slots) on top as tiles with the chosen product's picture (a drink part up to three of its drinks), the current part's
// steps as tabs, the current step's tiles, the kitchen note.
export function MenuConfigurator({ menu, optionIds, componentOptions, stepKey, onStep, onOptions, note, onNote, thumbFor, optionThumbFor, drinkIds }: {
  menu: MenuConfig; optionIds: string[]; componentOptions: string[][]; stepKey: string; onStep: (key: string) => void;
  onOptions: (ids: string[], comps: string[][]) => void; note: string; onNote: (n: string) => void;
  thumbFor: (item: Pick<OptionItemConfig, 'id' | 'linkedProductId'>) => ThekeImageSrc | null; drinkIds: ReadonlySet<string>;
  // The images of the chosen products' options (Zutaten, Soße).
  optionThumbFor?: Thumb;
}) {
  const steps = menuSteps(menu, optionIds, componentOptions);
  const { step, index } = currentStep(steps, stepKey);
  const flow = step?.step;
  const slotIndex = flow?.slotIndex ?? 0;
  const partSteps = steps.filter(s => s.step.slotIndex === slotIndex);
  const charged = pricedMenu(menu);

  const pickSlot = (itemId: string, change: Change) => {
    if (!flow) return;
    const next = applyOptionChoice(menu.slots, optionIds, itemId, change);
    const comps = reconcileComponentOptions(menu, optionIds, componentOptions, next);
    onOptions(next, comps);
    // A one-choice slot is done with the tap: on to the next step (the product's Zutaten, or the next part).
    const group = menu.slots.groups[flow.slotIndex];
    if (change === 'toggle' && group?.maxSelections === 1 && next.includes(itemId)) {
      const after = menuSteps(menu, next, comps);
      const at = after.findIndex(s => s.key === flow.key);
      if (at >= 0 && after[at + 1]) onStep(after[at + 1].key);
    }
  };
  const setUnitOptions = (unitIndex: number, ids: string[]) =>
    onOptions(optionIds, optionIds.map((_, i) => (i === unitIndex ? ids : [...(componentOptions[i] ?? [])])));

  return <>
    <div className="theke-parts" role="list" aria-label="Bestandteile">{menu.slots.groups.map((g, i) => {
      const items = menu.slots.items.filter(item => item.groupId === g.id);
      const units = optionIds.map((id, u) => ({ id, u })).filter(x => items.some(item => item.id === x.id));
      const drink = isDrinkPart(menu, g.id, drinkIds);
      const shown = units[0]?.id ?? (items.length === 1 ? items[0].id : null);
      const src = drink || !shown ? null : thumbFor(items.find(item => item.id === shown)!);
      const drinks = drink ? drinkPictures(items, item => thumbFor(item) !== null) : [];
      const names = units.map(x => items.find(item => item.id === x.id)?.name ?? '');
      const detail = units.map(x => chosenOptionsText(menuUnitOptions(menu, x.id), componentOptions[x.u] ?? [])).filter(Boolean).join(' · ');
      const done = steps.filter(s => s.step.slotIndex === i).every(s => s.ok);
      const first = steps.find(s => s.step.slotIndex === i);
      return <div role="listitem" key={g.id}><button type="button" className={`theke-part${i === slotIndex ? ' on' : ''}${done ? ' done' : ''}`}
        aria-pressed={i === slotIndex} onClick={() => first && onStep(first.key)}>
        {drinks.length > 0
          ? <span className={`theke-part-media drink is-drinks is-${drinks.length}`} aria-hidden="true">
            {drinks.map(item => <ThekeImg key={item.id} image={thumbFor(item)!} width={72} height={72} />)}
          </span>
          : <span className={`theke-part-media${drink ? ' drink' : ''}`} aria-hidden="true">
            {src ? <ThekeImg image={src} width={72} height={72} /> : drink ? '🥤' : initials(g.name)}
          </span>}
        <span className="theke-part-text">
          <strong>{names.length ? names.join(', ') : g.name}</strong>
          <span>{names.length ? (detail || g.name) : `${g.name} wählen`}</span>
        </span>
        {done && <span className="theke-part-check" aria-hidden="true"><Icon name="check" size={16} /></span>}
      </button></div>;
    })}</div>
    <StepTabs steps={partSteps} index={partSteps.findIndex(s => s.key === step?.key)} onStep={onStep} />
    {flow?.kind === 'slot' && <OptionTiles config={menu.slots} groupId={flow.groupId} selected={optionIds} onChoose={pickSlot}
      price={item => tilePrice(charged.slots.items.find(i => i.id === item.id)?.chargeCents ?? 0, 'inklusive')} priceRule={false}
      thumb={isDrinkPart(menu, flow.groupId, drinkIds) ? undefined : thumbFor} />}
    {flow?.kind === 'options' && (() => {
      const unitIndex = flow.unitIndex;
      const config = menuUnitOptions(menu, optionIds[unitIndex] ?? '');
      const chosen = componentOptions[unitIndex] ?? [];
      return <OptionTiles config={config} groupId={flow.optionGroupId} selected={chosen}
        onChoose={(id, change) => setUnitOptions(unitIndex, applyOptionChoice(config, chosen, id, change))}
        price={item => optionTilePrice(config, chosen, item.id)} thumb={optionThumbFor} />;
    })()}
    <NoteField note={note} onNote={onNote} />
  </>;
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toLocaleUpperCase('de-DE');
