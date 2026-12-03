import { optionPriceHint, optionTileCharge, unitsOf, type OptionConfig } from '@koefteman/orders/options';
import { FoodCodes, OptionSection, OptionTile } from '@koefteman/shop-ui/dialog';
import { combineFood, optionFood, type StorefrontFoodInfo } from './foodInfo';
import { groupFull, isSingleChoice, optionLimit, ruleHint } from './productOptions';

function money(cents: number, currency: string) { return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100); }

// The option groups of a config with the current selection (docs/OPTION_RULES.md): a product's options in the product
// dialog, a menu's slot or a chosen product's options in the menu dialog. Each option is a tile in a grid of four (a
// compact one of three on a phone, @koefteman/shop-ui options.css): its picture when the group shows pictures and it has one (round
// on a phone), its name, its price label ("gratis" or "+0,30 €" for one more unit now, so the labels turn to "+0,30 €"
// the moment the inklusive units are used; free: the word for 0, "inklusive" in a menu's slot), chosen = red edge, light
// red fill and a check mark. Under the rule of a group its description (kept in the admin) or, only for a group without
// one, its price rule (optionPriceHint: "1 Soße gratis · Chili-Öl immer gratis · jede weitere Soße +0,30 €"; not in a
// menu's slot, whose surcharges the tiles show). An option without allergen information cannot be chosen; an option that may be chosen several times gets
// a stepper. A group that shows images shows an option's image when it has one (docs/OPTION_RULES.md "Bilder der
// Optionen"); an option without stays a text tile, no empty frame. title: the heading level-3 text of a group (default
// its name); groupIds: only these groups (one step). slot: a menu's slot (the choice of its product, e.g. Pommesbrötchen
// or Pommesbrot, or its drink): on a phone two larger tiles in a row with the whole picture at the tile's width
// (.is-menu-slot) instead of the compact three; the options of a product (Zutaten, Soße) stay three in a row. The tiles
// and their section are the shared ones (@koefteman/shop-ui, the kiosk shows the same); this decides what they say.
export function OptionGroups({ config, selection, foodInfo, currency, onChoose, title, groupIds, free = 'gratis', slot = false }: {
  config: OptionConfig; selection: readonly string[]; foodInfo: StorefrontFoodInfo | null; currency: string;
  onChoose: (itemId: string, change: 'toggle' | 'add' | 'remove') => void; title?: (name: string) => string;
  groupIds?: readonly string[]; free?: string; slot?: boolean;
}) {
  const groups = groupIds ? config.groups.filter(g => groupIds.includes(g.id)) : config.groups;
  return <>{groups.map(group => {
    const groupItems = config.items.filter(item => item.groupId === group.id);
    const full = groupFull(config, selection, group);
    const single = isSingleChoice(group);
    const prices = free === 'gratis' && !group.description ? optionPriceHint(group, groupItems, cents => money(cents, currency)) : '';
    return <OptionSection key={group.id} title={title ? title(group.name) : group.name.toUpperCase()} description={group.description} hint={ruleHint(group, groupItems)}
      prices={prices} images={group.showImages} slot={slot}>{groupItems.map(item => {
        const count = unitsOf(selection, item.id);
        const declared = Boolean(foodInfo && optionFood(foodInfo, item.id));
        const charge = optionTileCharge(config, selection, item.id);
        return <OptionTile key={item.id} name={item.name}
          allergens={foodInfo && <FoodCodes info={foodInfo} food={combineFood(foodInfo, [{ name: item.name, declaration: optionFood(foodInfo, item.id) }])}/>}
          image={group.showImages && item.imageUrl && <img src={item.imageUrl} alt="" loading="lazy"/>}
          description={group.showDescriptions ? item.description : null} limit={optionLimit(group, item)}
          price={charge > 0 ? `+${money(charge, currency)}` : free} free={charge <= 0} count={count} quantity={item.maxQuantity > 1}
          toggleDisabled={!count && ((full && !single) || !declared)} addDisabled={count >= item.maxQuantity || full || !declared}
          onToggle={() => onChoose(item.id, 'toggle')} onAdd={() => onChoose(item.id, 'add')} onRemove={() => onChoose(item.id, 'remove')}/>;
      })}</OptionSection>;
  })}</>;
}

// The label of a dialog's main button and the steps of a dialog as numbered tabs: shared with the kiosk.
export { ActionLabel, OptionStepTabs } from '@koefteman/shop-ui/dialog';
