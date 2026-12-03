// The shop's product and menu dialog as plain pieces that show and report taps (docs/DESIGN_SYSTEM.md "Dialog-Bausteine"):
// the menu's progress, its parts, an option group's tiles, the step tabs and the label of the main button. They hold no
// state and know no prices or rules: the shop (apps/ordering MenuDialog, OptionGroups) and the kiosk (apps/admin
// KioskConfigurator) give them what to show from their own state and checks, so both look the same. Their look is in
// options.css and menu-dialog.css (both apps load them), the shop's tokens and dialog frame for a page outside the shop
// in papier.css.
import type { ReactNode, Ref } from 'react';
import { foodCodes, foodSummary, NOT_ORDERABLE, type CombinedFood, type StorefrontFoodInfo } from '@koefteman/orders/food';

// Where the guest is in the menu: "Schritt 2 von 5 · Beilage wählen" (announced on change) and a slim segmented bar (one
// segment per slot plus the summary: done, current, open; a segment jumps to its step once every step before it
// passes). targets: the step index each segment opens. bar: false shows only the line (the kiosk draws a line under each
// part instead, MenuPart steps).
export function MenuProgress({ ref, names, current, targets, openIndex, title, onGo, bar = true }: {
  ref?: Ref<HTMLDivElement>; names: string[]; current: number; targets: number[]; openIndex: number; title: string; onGo: (at: number) => void; bar?: boolean;
}) {
  return <div className="menu-progress" ref={ref}>
    <p className="menu-progress-title" aria-live="polite"><span className="menu-progress-count">Schritt {current + 1} von {names.length}</span> · <strong>{title}</strong></p>
    {bar && <ol className="menu-steps" aria-label="Schritte">
      {names.map((name, i) => <li key={i} className={i === current ? 'is-current' : i < current ? 'is-done' : ''}>
        <button type="button" disabled={openIndex >= 0 && targets[i] > openIndex} aria-current={i === current ? 'step' : undefined} aria-label={`Schritt ${i + 1}: ${name}${i < current ? ', erledigt' : ''}`} title={name} onClick={() => onGo(targets[i])}><span className="menu-step-bar"/></button>
      </li>)}
    </ol>}
  </div>;
}

// A part of a menu (a slot) as its tile shows it: the slot's name, what is chosen there (empty: "<name> wählen"), a check
// once it passes; disabled while a step before it does not pass. Its picture: image (the chosen product's, else the
// slot's only product's), or drinks (a drink part: up to three small drink photos side by side), else placeholder (a
// glyph or the slot's first letter) on an empty frame. image and drinks are the <img> elements, so each app loads its
// pictures its own way. steps (the kiosk only): a thin line under the tile, one segment per step of the part (done,
// current, open), as wide as the tile; without it the tile stands alone as in the shop.
export type MenuStepState = 'done' | 'current' | 'open';
export type MenuPart = { id: string; name: string; text: string; done: boolean; disabled: boolean; image?: ReactNode; drinks?: ReactNode[]; placeholder?: string; steps?: readonly MenuStepState[] };

// The menu's parts as tiles: per slot its picture, the slot and what is chosen, a check once the part passes. A tile
// jumps to its slot like its segment. current: the slot being chosen (-1: the summary).
export function MenuParts({ parts, current, onGo }: { parts: readonly MenuPart[]; current: number; onGo: (slotIndex: number) => void }) {
  return <ul className="menu-parts" aria-label="Bestandteile">{parts.map((part, i) => {
    const drinks = part.drinks ?? [];
    return <li key={part.id}><button type="button" className={`menu-part${i === current ? ' is-current' : ''}${part.done ? ' is-done' : ''}`} disabled={part.disabled}
      aria-current={i === current ? 'step' : undefined} onClick={() => onGo(i)}>
      {drinks.length > 0
        ? <span className={`menu-part-media is-drinks is-${drinks.length}`} aria-hidden="true">{drinks}</span>
        : <span className={`menu-part-media${part.image ? '' : ' is-empty'}`} aria-hidden="true">{part.image || part.placeholder}</span>}
      <span className="menu-part-copy"><strong>{part.name}</strong><span>{part.text || `${part.name} wählen`}</span></span>
    </button>{part.steps && <ol className="menu-part-steps" aria-hidden="true">{part.steps.map((state, n) => <li key={n} className={`is-${state}`}/>)}</ol>}</li>;
  })}</ul>;
}

// An option group of a step (docs/OPTION_RULES.md "Schritte und Kacheln"): its heading, its description (kept in the
// admin) or rule (hint: "Bis zu 6 · je Option 1×") and price rule (prices: "1 Soße gratis · jede weitere Soße +0,30 €"),
// then its options as tiles four in a row (options.css; on a phone three, a menu's slot two larger ones: slot). images:
// the group shows pictures (its tiles may carry one). The tiles are its children (OptionTile).
export function OptionSection({ title, description, hint, prices, images = false, slot = false, children }: {
  title: string; description?: string | null; hint?: string; prices?: string; images?: boolean; slot?: boolean; children: ReactNode;
}) {
  return <section className={`option-section option-tiles-section${images ? ' option-section-images' : ''}`}>
    <h3>{title}</h3>{description && <p>{description}</p>}{hint && <p className="option-rule">{hint}</p>}{prices && <p className="option-price-rule">{prices}</p>}
    <div className={`option-tiles${slot ? ' is-menu-slot' : ''}`}>{children}</div>
  </section>;
}

// One option as a tile: its picture (image: the <img>, only when the group shows pictures and the option has one: no
// empty frame), its name with an optional line under it (allergens: the allergen line, e.g. "Keine Hauptallergene"),
// its description and limit ("bis zu 3×"), its price label at the foot ("gratis" green, "+0,30 €"; free marks the
// green one) and, chosen (count > 0), red edge, light red fill and a check. A tap toggles it (a checkbox: toggleDisabled
// keeps it from being chosen); an option allowed several times (quantity) has − n + instead (addDisabled).
export type OptionTileProps = {
  name: string; allergens?: ReactNode; image?: ReactNode; description?: string | null; limit?: string;
  price: string; free: boolean; count: number; quantity?: boolean; toggleDisabled?: boolean; addDisabled?: boolean;
  onToggle: () => void; onAdd: () => void; onRemove: () => void;
};
export function OptionTile({ name, allergens, image, description, limit, price, free, count, quantity = false, toggleDisabled = false, addDisabled = false, onToggle, onAdd, onRemove }: OptionTileProps) {
  const body = <>{image && <span className="choice-image">{image}</span>}<span className="choice-copy"><span>{name}{allergens}</span>{description && <small className="choice-description">{description}</small>}{limit && <small className="choice-limit">{limit}</small>}</span><span className={`choice-price${free ? ' is-free' : ''}`}>{price}</span>{count > 0 && <span className="choice-check" aria-hidden="true"/>}</>;
  const on = count > 0 ? ' is-on' : '';
  return quantity
    ? <div className={`choice choice-tile choice-quantity${on}`}>{body}<span className="choice-stepper"><button type="button" aria-label={`${name} entfernen`} disabled={!count} onClick={onRemove}>−</button><span aria-live="polite">{count}</span><button type="button" aria-label={`${name} hinzufügen`} disabled={addDisabled} onClick={onAdd}>+</button></span></div>
    : <label className={`choice choice-tile${on}`}><input type="checkbox" checked={count > 0} disabled={toggleDisabled} onChange={onToggle}/>{body}</label>;
}

// The label of a dialog's main button ("IN DEN WARENKORB · 9,50 €"): on a narrow phone the words shorten with "…"
// (.add-label), the price stays whole (.add-price), so the label never runs over the button.
export function ActionLabel({ label, price }: { label: string; price?: string | null }) {
  return <><span className="add-label">{label}</span>{price && <span className="add-price">· {price}</span>}</>;
}

// The steps of a dialog as numbered tabs ("1 Zutaten", "2 Soße"): the ones behind the current step with a check once
// they pass, the current one solid; a tab jumps to its step. Nothing for a single step.
export function OptionStepTabs({ steps, current, done, onGo }: {
  steps: readonly { groupId: string; name: string }[]; current: number; done: (index: number) => boolean; onGo: (index: number) => void;
}) {
  if (steps.length < 2) return null;
  return <ol className="option-steps" aria-label="Schritte">{steps.map((step, i) => {
    const ok = i < current && done(i);
    return <li key={step.groupId}><button type="button" className={`${i === current ? 'is-current' : ''}${ok ? ' is-done' : ''}`.trim() || undefined}
      aria-current={i === current ? 'step' : undefined} onClick={() => onGo(i)}><span className="option-step-no" aria-hidden="true">{ok ? '✓' : i + 1}</span>{step.name}</button></li>;
  })}</ol>;
}

// The codes' label with a break opportunity after the slash: "Allergene/Zusatzstoffe:" is one word to the browser and
// would run past a narrow card on a phone (two cards side by side at 360 px) instead of wrapping.
const FOOD_LABEL = <>Allergene/<wbr/>Zusatzstoffe: </>;

// Compact menu codes ("A, G, 1", else "Keine Hauptallergene") for a product row, an option or a cart line, with the
// full names as its spoken form. Missing information is said, not blank: the shop cannot sell it; a cart line keeps the
// codes of its declared parts and names the parts without information. displayOnly (the kiosk, which shows the line
// but sells every option as before): an option without information shows no line instead of "nicht bestellbar".
export function FoodCodes({ info, food, displayOnly = false }: { info: StorefrontFoodInfo; food: CombinedFood; displayOnly?: boolean }) {
  const codes = foodCodes(info, food);
  if (!food.declared) {
    if (displayOnly) return null;
    return <span className="food-codes missing">{codes.length ? <>{FOOD_LABEL}{codes.join(', ')} · {NOT_ORDERABLE} ({food.missing.join(', ')})</> : NOT_ORDERABLE}</span>;
  }
  const summary = foodSummary(info, food);
  return <span className="food-codes" title={summary} aria-label={summary}>{codes.length ? <>{FOOD_LABEL}{codes.join(', ')}</> : 'Keine Hauptallergene'}</span>;
}

// A menu card (docs/MENU_BANNER.md): its banner (the 16:9 carousel crop, or in a tile the 4:3 card crop, shown whole)
// or, without one, a neutral card with its photo, "Menü", its name and "Du sparst …"; below it, in a tile or without
// a banner, name, single prices and price. A banner card has no caption: the price is printed on the banner. sr: what
// the button says to a screen reader; banner and image: the <img> elements (each app loads its pictures its own way);
// video: the play badge; badge: something more on the picture (the kiosk's count in the cart).
export function MenuCard({ name, sr, banner, image, save, price, was, tile = false, video = false, badge, onSelect }: {
  name: string; sr: string; banner?: ReactNode; image?: ReactNode; save?: string | null; price: string; was?: string | null;
  tile?: boolean; video?: boolean; badge?: ReactNode; onSelect: () => void;
}) {
  return <article className={`mc${tile ? ' tile' : ''}`}>
    <button type="button" className="mc-hit product-button" onClick={onSelect}><span className="sr-only">{sr}</span>
      <span className="mc-pic">{banner || <span className="mc-plain">{image}<span className="mc-plain-copy" aria-hidden="true"><span className="mc-tag">Menü</span><span className="mc-title">{name}</span>{save && <span className="mc-save">{save}</span>}</span></span>}{video && <span className="product-video-badge"><span className="sr-only">mit Video</span></span>}{badge}</span>
      {(tile || !banner) && <span className="mc-cap" aria-hidden="true"><b>{name}</b><span className="mc-pp">{was && <s className="was">{was}</s>}<span className="price">{price}</span></span></span>}</button>
  </article>;
}

// The price under a dialog's title: the price, for a menu cheaper than its parts the single prices struck through and
// "Du sparst …", then "inkl. MwSt.".
export function DialogPrice({ price, was, save }: { price: string; was?: string | null; save?: string | null }) {
  return <p className="drawer-base-price">{price}{was && <> <s className="menu-single-price">{was}</s> <span className="menu-save">{save}</span></>}<span className="vat-hint">inkl. MwSt.</span></p>;
}
