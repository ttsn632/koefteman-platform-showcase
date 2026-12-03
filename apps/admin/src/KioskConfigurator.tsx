// The kiosk's product dialog (docs/KIOSK.md "Produktdialog"). Owner 01.12.2026: "kannst du es nicht so aussehen lassen
// wie am dialog auf der webseite? die ist übersichtlicher mit den kategorien im menü", "kannst du auch css ähnlich
// machen wie webseite also stil etc.?": it is the shop's dialog, built from the shop's own pieces (@koefteman/shop-ui:
// MenuProgress, MenuParts, OptionSection, OptionTile, OptionStepTabs, ActionLabel, and the shop's CSS) in the shop's
// look ("Papier": beige, Inter): the label ("MENÜ ZUSAMMENSTELLEN"), the title, for a menu "Schritt 2 von 4 · Zutaten
// für Köfte im Brot" and its parts as tiles (picture, what is chosen, a line per part, a green check), the
// step's option group with its rule and tiles ("gratis" / "+0,30 €"), a menu's "Übersicht" with the kitchen note, and
// the footer "GESAMT · 14,00 €" with "← ZURÜCK" and "WEITER →" / "IN DEN WARENKORB · 14,00 €". A product goes step by
// step too, with the shop's numbered tabs. On top, as in the shop (owner 01.12.2026: "bei den menüs ist es aber nicht
// gleich wie auf der webseite"): the menu's banner (a product its photo), compact beside label, title, price with the
// struck single prices and "Du sparst …", "inkl. MwSt." and the description, so a step still fits the iPad without
// scrolling (the tiles take the room that is left: kioskTileGrid; only a step that cannot fit scrolls). Under an
// option's name the shop's allergen line (food: get_storefront_food_info_v1), only shown: every option can be chosen as
// before. Prices and checks stay with the kiosk's own rules (@koefteman/orders, counterModel, thekeDraft); this file
// only shows and chooses.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { drinkPictures, menuPartKind, pricedMenu, type MenuConfig } from '@koefteman/orders/menus';
import { minimumUnits, optionLimit, optionPriceHint, optionSteps, ruleHint, stepSelection, unitsOf, type OptionConfig, type OptionGroupConfig, type OptionItemConfig } from '@koefteman/orders/options';
import { ActionLabel, DialogPrice, FoodCodes, MenuParts, MenuProgress, OptionSection, OptionStepTabs, OptionTile, type MenuPart, type MenuStepState } from '@koefteman/shop-ui/dialog';
import { combineFood, optionFood, type StorefrontFoodInfo } from '@koefteman/orders/food';
import { applyOptionChoice, currentStep, formatMoney, menuDetail, menuSteps, menuUnitOptions, optionTilePrice, productSteps, tilePrice, type MenuOffer } from './counterModel';
import { ThekeImg, reconcileComponentOptions } from './ThekeConfigurator';
import { draftCents, type Draft } from './thekeDraft';
import type { ThekeImageSrc } from './thekeCatalog';
import { kioskTileGrid } from './kioskModel';

type Change = 'toggle' | 'add' | 'remove';
type TileItem = Pick<OptionItemConfig, 'id' | 'name' | 'maxQuantity' | 'linkedProductId' | 'imagePath'>;
export type KioskThumb = (item: TileItem) => ThekeImageSrc | null;

// A menu's last step: its summary with the kitchen note (as the shop's "Übersicht").
export const SUMMARY_STEP = 'summary';

// One step's option group with what is chosen in it and how a tap changes the choice.
export type Panel = {
  key: string; title: string; group: OptionGroupConfig; required: boolean; ok: boolean; single: boolean; full: boolean;
  items: OptionItemConfig[]; selected: readonly string[];
  // slot: a menu's slot (the choice of its product or drink: "inklusive" for 0, no price rule); prices: its price rule.
  slot: boolean; prices: string;
  // drinks: a menu's drink part (its tiles show the drink large: KioskConfigurator StepTiles, kiosk.css .is-drinks).
  drinks?: boolean;
  price: (id: string) => { free: boolean; text: string };
  choose: (id: string, change: Change) => void;
};

// choose: how a tap changes the draft, applied to the draft as it is then (two quick taps both count).
function groupPanel(config: OptionConfig, groupId: string, selected: readonly string[], key: string, title: string,
  choose: Panel['choose'], price: (id: string) => { free: boolean; text: string }, slot: boolean): Panel | null {
  const group = config.groups.find(g => g.id === groupId);
  if (!group) return null;
  const items = config.items.filter(i => i.groupId === groupId);
  const units = selected.filter(id => items.some(i => i.id === id)).length;
  return {
    key, title, group, required: minimumUnits(group) > 0, ok: stepSelection(config, selected, groupId).ok,
    single: group.maxSelections === 1, full: group.maxSelections != null && units >= group.maxSelections, items, selected,
    slot, prices: slot || group.description ? '' : optionPriceHint(group, items, formatMoney), price, choose,
  };
}

// The panels of a draft: a product's groups in step order; a menu's steps (menuSteps: its parts' choices, then each
// chosen product's groups; a part that offers one product only shows that product's groups).
export function draftPanels(draft: Draft, setDraft: (update: (d: Draft) => Draft) => void): Panel[] {
  if (draft.isMenu && draft.menu) {
    const menu: MenuConfig = draft.menu;
    const charged = pricedMenu(menu);
    return menuSteps(menu, draft.optionIds, draft.componentOptions).flatMap(s => {
      const step = s.step;
      if (step.kind === 'slot') {
        const panel = groupPanel(menu.slots, step.groupId, draft.optionIds, s.key, s.name,
          (id, change) => setDraft(d => {
            const ids = applyOptionChoice(menu.slots, d.optionIds, id, change);
            const comps = reconcileComponentOptions(menu, d.optionIds, d.componentOptions, ids);
            // A one-choice part (the drink) is done with the tap: on to the next step, as at the Theke and in the shop.
            const group = menu.slots.groups.find(g => g.id === step.groupId);
            let stepKey = d.stepKey;
            if (change === 'toggle' && group?.maxSelections === 1 && ids.includes(id)) {
              const after = menuSteps(menu, ids, comps);
              const at = after.findIndex(x => x.key === s.key);
              if (at >= 0) stepKey = after[at + 1]?.key ?? SUMMARY_STEP;
            }
            return { ...d, optionIds: ids, componentOptions: comps, stepKey };
          }),
          id => tilePrice(charged.slots.items.find(i => i.id === id)?.chargeCents ?? 0, 'inklusive'), true);
        return panel ? [{ ...panel, drinks: menuPartKind(menu, step.groupId) === 'getraenk' }] : [];
      }
      const unitIndex = step.unitIndex;
      const config = menuUnitOptions(menu, draft.optionIds[unitIndex] ?? '');
      const chosen = draft.componentOptions[unitIndex] ?? [];
      const panel = groupPanel(config, step.optionGroupId, chosen, s.key, s.name,
        (id, change) => setDraft(d => {
          const own = menuUnitOptions(menu, d.optionIds[unitIndex] ?? '');
          const next = applyOptionChoice(own, d.componentOptions[unitIndex] ?? [], id, change);
          return { ...d, componentOptions: d.optionIds.map((_, i) => (i === unitIndex ? next : [...(d.componentOptions[i] ?? [])])) };
        }),
        id => optionTilePrice(config, chosen, id), false);
      return panel ? [panel] : [];
    });
  }
  const config = draft.config;
  if (!config) return [];
  return optionSteps(config).flatMap(step => {
    const panel = groupPanel(config, step.groupId, draft.optionIds, step.groupId, step.name,
      (id, change) => setDraft(d => ({ ...d, optionIds: applyOptionChoice(config, d.optionIds, id, change) })),
      id => optionTilePrice(config, draft.optionIds, id), false);
    return panel ? [panel] : [];
  });
}

// A text on one line that never wraps or is cut (kiosk.css .ki-fit): its font size follows its length and the width of
// the box it stands in (cqi), at most max (em of the parent's size, the size the design gives it); min: a floor for a text
// that may take a second line instead.
export function fitStyle(text: string, max = 1, min?: number): CSSProperties {
  const fit = `min(${max}em, calc(100cqi / ${(Math.max(8, text.length) * 0.56).toFixed(2)}))`;
  return { fontSize: min ? `max(${min}em, ${fit})` : fit };
}

// The tiles of a step's group, in the room the step has: measured, kioskTileGrid picks the columns (four as in the shop,
// more when the rows would get too low) and the tiles' height, so the step never scrolls. A menu's drink part
// (is-drinks; owner 02.12.2026: "die bilder für die getränke sind nicht einheitlich. getränkebilder können auch größer
// werden") gives its tiles' height to the picture: the price label sits on the picture's corner, name and allergen line
// on one line each.
function StepTiles({ panel, thumb, food, children }: { panel: Panel; thumb?: KioskThumb; food: StorefrontFoodInfo | null; children?: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = body.current?.querySelector<HTMLElement>('.option-tiles');
    if (!el) return;
    const measure = () => setRoom(r => (r.width === el.clientWidth && r.height === el.clientHeight ? r : { width: el.clientWidth, height: el.clientHeight }));
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [panel.key]);
  const grid = kioskTileGrid(panel.items.length, room.width, room.height);
  const group = panel.group;
  return <div ref={body} className={`ki-step${panel.drinks ? ' is-drinks' : ''}`} style={{ ['--ki-cols' as string]: grid.cols, ['--ki-rows' as string]: Math.max(1, Math.ceil(panel.items.length / grid.cols)),
    ['--ki-tile-h' as string]: grid.height ? `${grid.height}px` : 'auto' }}>
    <OptionSection title={group.name.toUpperCase()} description={group.description} hint={ruleHint(group, panel.items)} prices={panel.prices}
      images={group.showImages} slot={panel.slot}>
      {panel.items.map(item => {
        const count = unitsOf(panel.selected, item.id);
        const label = panel.price(item.id);
        const src = group.showImages ? thumb?.(item) ?? null : null;
        return <OptionTile key={item.id} name={item.name} image={src && <ThekeImg image={src} width={240} height={240} />}
          allergens={food && <FoodCodes info={food} food={combineFood(food, [{ name: item.name, declaration: optionFood(food, item.id) }])} displayOnly />}
          description={group.showDescriptions ? item.description : null} limit={optionLimit(group, item)}
          price={label.text} free={label.free} count={count} quantity={item.maxQuantity > 1}
          toggleDisabled={!count && panel.full && !panel.single} addDisabled={count >= item.maxQuantity || panel.full}
          onToggle={() => panel.choose(item.id, 'toggle')} onAdd={() => panel.choose(item.id, 'add')} onRemove={() => panel.choose(item.id, 'remove')} />;
      })}
    </OptionSection>
    {children}
  </div>;
}

// The kitchen note ("HINWEIS ZUR ZUBEREITUNG"), as in the shop's dialog.
function NoteSection({ note, onNote }: { note: string; onNote: (note: string) => void }) {
  return <section className="option-section preparation-note-section"><h3>HINWEIS ZUR ZUBEREITUNG</h3><p>Optional – gilt nur für diese Position.</p>
    <textarea value={note} maxLength={500} onChange={e => onNote(e.target.value)} placeholder="z. B. extra scharf, Fleisch gut durch, ohne Zwiebeln" /></section>;
}

// What the dialog shows above its steps: the picture (a menu's 16:9 banner, banner: true; else the product's photo), the
// price (a menu the server's offer price), the offer (single prices and saving), the description.
export type DialogHead = { image: ThekeImageSrc | null; banner: boolean; priceCents: number; offer: MenuOffer | null; description: string | null };

// The dialog's box. error: why the choice cannot go on (set by onError and by Kiosk's onConfirm); slotThumb: a menu
// part's product picture, optionThumb: an option's; food: the allergen information (null: no line).
export function KioskDialog({ draft, setDraft, error, onError, onConfirm, onClose, slotThumb, optionThumb, head, food }: {
  draft: Draft; setDraft: (update: (d: Draft) => Draft) => void; error: string; onError: (error: string) => void;
  onConfirm: () => void; onClose: () => void; slotThumb: KioskThumb; optionThumb: KioskThumb; head: DialogHead; food: StorefrontFoodInfo | null;
}) {
  const panels = draftPanels(draft, setDraft);
  const total = formatMoney(draftCents(draft));
  const go = (key: string) => { onError(''); setDraft(d => ({ ...d, stepKey: key })); };
  const setNote = (note: string) => setDraft(d => ({ ...d, note }));
  const menu = draft.isMenu ? draft.menu : null;
  // The menu steps the guest has been on in this dialog (a step counts as done only once seen and passing: a preset
  // "Köfte im Brot" whose Zutaten and Soße pass from the start is not done before the guest went through them).
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  let shownKey = '';

  let label = 'PRODUKT AUSWÄHLEN';
  let progress: ReactNode = null;
  let body: ReactNode = null;
  let back: (() => void) | null = null;
  let forward: { label: string; price?: string; run: () => void };
  if (menu) {
    label = 'MENÜ ZUSAMMENSTELLEN';
    const flow = menuSteps(menu, draft.optionIds, draft.componentOptions);
    const summary = draft.stepKey === SUMMARY_STEP || flow.length === 0;
    const { step, index: at } = currentStep(flow, draft.stepKey);
    const index = summary ? flow.length : at;
    const openIndex = flow.findIndex(s => !s.ok);
    const groups = menu.slots.groups;
    const slotStart = (groupId: string) => flow.findIndex(s => s.step.groupId === groupId);
    const slotIndex = summary || !step ? groups.length : groups.findIndex(g => g.id === step.step.groupId);
    // As the shop's: "Zutaten für Köfte im Brot", "Getränk wählen", "Übersicht".
    const flowStep = summary ? null : step?.step ?? null;
    const unitId = flowStep?.kind === 'options' ? draft.optionIds[flowStep.unitIndex] ?? '' : '';
    const title = !flowStep ? 'Übersicht' : flowStep.kind === 'options'
      ? `${menuUnitOptions(menu, unitId).groups.find(g => g.id === flowStep.optionGroupId)?.name ?? ''} für ${menu.slots.items.find(i => i.id === unitId)?.name ?? ''}`
      : `${groups[flowStep.slotIndex]?.name ?? ''} wählen`;
    const goAt = (i: number) => go(i >= flow.length ? SUMMARY_STEP : flow[i].key);
    shownKey = summary ? SUMMARY_STEP : step?.key ?? '';
    const visited = new Set(seen).add(shownKey);
    // Owner 02.12.2026: "mach unter jede kategorie beim menü wie köfte im brot einen sauberen balken, köfte im brot zwei
    // saubere linien, pommes zwei saubere linien, getränk eine linie", "ja aber in der breite von dem bestandteil": no
    // bar over the parts, each part its own line (MenuPart steps), the line "Schritt 2 von 4 · …" stays.
    progress = <>
      <MenuProgress names={[...groups.map(g => g.name), 'Übersicht']} current={slotIndex} bar={false}
        targets={[...groups.map(g => slotStart(g.id)), flow.length]} openIndex={openIndex} title={title} onGo={goAt} />
      <MenuParts parts={menuParts(menu, draft, flow, openIndex, slotThumb, shownKey, visited)} current={summary ? -1 : slotIndex}
        onGo={i => { const first = slotStart(groups[i]?.id ?? ''); if (first >= 0) goAt(first); }} />
    </>;
    const panel = summary ? null : panels.find(p => p.key === step?.key) ?? null;
    body = panel
      ? <StepTiles key={panel.key} panel={panel} thumb={panel.slot ? slotThumb : optionThumb} food={food} />
      : <div className="ki-step ki-summary">
        <section className="option-section menu-summary"><h3>DEIN MENÜ</h3>
          <div className="cart-line-options menu-summary-lines">{menuDetail(menu, draft.optionIds, draft.componentOptions).map((part, i) => <span key={i}>{part.text}</span>)}</div>
        </section>
        <NoteSection note={draft.note} onNote={setNote} />
      </div>;
    if (index > 0) back = () => goAt(index - 1);
    forward = summary
      ? { label: 'IN DEN WARENKORB', price: total, run: onConfirm }
      : { label: 'WEITER →', run: () => { if (step && !step.ok) { onError(`Bitte „${step.name}“ wählen.`); return; } goAt(index + 1); } };
  } else {
    const config = draft.config ?? { groups: [], items: [] };
    const steps = productSteps(config, draft.optionIds);
    const { step, index } = currentStep(steps, draft.stepKey);
    const last = index >= steps.length - 1;
    progress = <OptionStepTabs steps={steps.map(s => ({ groupId: s.key, name: s.name }))} current={index} done={i => steps[i]?.ok ?? false} onGo={i => go(steps[i].key)} />;
    const panel = panels.find(p => p.key === step?.key) ?? null;
    body = panel && <StepTiles key={panel.key} panel={panel} thumb={optionThumb} food={food}>{last && <NoteSection note={draft.note} onNote={setNote} />}</StepTiles>;
    if (index > 0) back = () => go(steps[index - 1].key);
    forward = last
      ? { label: 'IN DEN WARENKORB', price: total, run: onConfirm }
      : { label: 'WEITER →', run: () => { if (step && !step.ok) { onError(`Bitte „${step.name}“ wählen.`); return; } go(steps[index + 1].key); } };
  }

  useEffect(() => { if (shownKey) setSeen(s => (s.has(shownKey) ? s : new Set(s).add(shownKey))); }, [shownKey]);

  return <div className="ki-dlg-box shop-ui" role="dialog" aria-modal="true" aria-labelledby="ki-dlg-title">
    <button type="button" className="ki-dlg-x" aria-label="Schließen" onClick={onClose}>
      <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>
    </button>
    <div className="ki-dlg-head">
      {head.image && <span className={`ki-dlg-media${head.banner ? ' is-banner' : ''}`} aria-hidden="true"><ThekeImg image={head.image} width={head.banner ? 800 : 400} height={head.banner ? 450 : 400} /></span>}
      <div className="ki-dlg-copy">
        <p className="drawer-label">{label}</p>
        <h2 id="ki-dlg-title">{draft.product.name}</h2>
        <DialogPrice price={formatMoney(head.priceCents)} was={head.offer && head.offer.savingsCents > 0 ? formatMoney(head.offer.singleCents) : null}
          save={head.offer && head.offer.savingsCents > 0 ? `Du sparst ${formatMoney(head.offer.savingsCents)}` : null} />
        {head.description && <p className="drawer-description">{head.description}</p>}
      </div>
    </div>
    {progress}
    {body}
    {error && <div className="selection-error" role="alert">{error}</div>}
    <div className="drawer-footer menu-footer">
      <strong className="drawer-total">GESAMT · {total}<span className="drawer-vat-hint">inkl. MwSt.</span></strong>
      <div className="menu-actions">
        {back && <button className="menu-back-button" type="button" onClick={back}>← ZURÜCK</button>}
        <button className="add-button" type="button" onClick={forward.run}><ActionLabel label={forward.label} price={forward.price} /></button>
      </div>
    </div>
  </div>;
}

// A menu's parts as the shop shows them (MenuParts): per slot the chosen product's picture (the slot's only product
// before a choice; a drink part up to three of its drinks), what is chosen with its options; a part opens once every
// step before it passes. Under each part its line, one segment per step of the part ("Köfte im Brot" Zutaten and
// Soße: two): current (shownKey), done (seen and passing) or open; a part that asks nothing one segment, done once the
// guest is past it. The green check once every segment is done.
function menuParts(menu: MenuConfig, draft: Draft, flow: ReturnType<typeof menuSteps>, openIndex: number, thumb: KioskThumb,
  shownKey: string, seen: ReadonlySet<string>): MenuPart[] {
  return menu.slots.groups.map((group, slot) => {
    const items = menu.slots.items.filter(item => item.groupId === group.id);
    const units = draft.optionIds.map((id, u) => ({ id, u })).filter(x => items.some(item => item.id === x.id));
    const drink = menuPartKind(menu, group.id) === 'getraenk';
    const shown = items.find(item => item.id === (units[0]?.id ?? (items.length === 1 ? items[0].id : '')));
    const src = drink || !shown ? null : thumb(shown);
    const drinks = drink ? drinkPictures(items, item => thumb(item) !== null) : [];
    const text = units.map(x => {
      const own = menuUnitOptions(menu, x.id);
      const names = (draft.componentOptions[x.u] ?? []).map(id => own.items.find(o => o.id === id)?.name).filter(Boolean);
      return `${items.find(item => item.id === x.id)?.name ?? ''}${names.length ? ` (${names.join(', ')})` : ''}`;
    }).join(' · ');
    const own = flow.filter(s => s.step.groupId === group.id);
    const first = flow.findIndex(s => s.step.groupId === group.id);
    const past = seen.has(SUMMARY_STEP) || flow.some(s => s.step.slotIndex > slot && seen.has(s.key));
    const steps: MenuStepState[] = own.length > 0
      ? own.map(s => (s.key === shownKey ? 'current' : s.ok && seen.has(s.key) ? 'done' : 'open'))
      : [past ? 'done' : 'open'];
    return { id: group.id, name: group.name, text, done: units.length > 0 && steps.every(s => s === 'done'), steps, disabled: openIndex >= 0 && first > openIndex,
      image: src && <ThekeImg image={src} width={120} height={120} />,
      drinks: drinks.map(d => { const s = thumb(d); return s && <ThekeImg key={d.id} image={s} width={120} height={120} />; }),
      placeholder: drink ? '🥤' : (group.name[0] ?? '').toUpperCase() };
  });
}
