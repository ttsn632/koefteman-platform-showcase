// Theke helpers (counterModel.ts) and kitchen channel labels (orderModel.typeLabel).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { loadModule } from './load-module.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const counter = await loadModule('../src/counterModel.ts');
const orderSource = readFileSync(join(root, 'src/orderModel.ts'), 'utf8');
const orderJs = ts.transpileModule(
  orderSource.replace(/from '@koefteman\/orders\/menus'/g, "from 'data:text/javascript,export const menuComponents=()=>[];export const plainOptions=(o)=>Array.isArray(o)?o:[]'"),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
).outputText;
const order = await import('data:text/javascript;base64,' + Buffer.from(orderJs).toString('base64'));
const sidebar = await loadModule('../src/sidebarModel.ts');

const EXTRAS = {
  groups: [{ id: 'extras', name: 'Extras', minSelections: 0, maxSelections: 3, isRequired: false, freeSelectionCount: 0 }],
  items: [
    { id: 'fleisch', groupId: 'extras', name: 'Fleisch', chargeCents: 150, taxRate: 7, maxQuantity: 3, defaultSelected: false },
    { id: 'kaese', groupId: 'extras', name: 'Käse', chargeCents: 100, taxRate: 7, maxQuantity: 1, defaultSelected: true },
  ],
};
const REQUIRED = {
  groups: [{ id: 'sauce', name: 'Sauce', minSelections: 1, maxSelections: 1, isRequired: true, freeSelectionCount: 0 }],
  items: [
    { id: 'normal', groupId: 'sauce', name: 'Normal', chargeCents: 0, taxRate: 7, maxQuantity: 1, defaultSelected: true },
    { id: 'scharf', groupId: 'sauce', name: 'Scharf', chargeCents: 0, taxRate: 7, maxQuantity: 1, defaultSelected: false },
  ],
};

test('cart totals and RPC payloads separate free lines', () => {
  const lines = [
    { key: '1', productId: 'p1', name: 'A', quantity: 2, optionIds: ['o1'], componentOptions: [], preparationNote: 'ohne', unitCents: 500, isMenu: false, isFree: false, taxRate: 7 },
    { key: '2', productId: null, name: 'Frei', quantity: 1, optionIds: [], componentOptions: [], preparationNote: '', unitCents: 100, isMenu: false, isFree: true, taxRate: 19 },
  ];
  assert.equal(counter.cartTotalCents(lines), 1100);
  assert.deepEqual(counter.toOrderItems(lines), [{ product_id: 'p1', quantity: 2, option_ids: ['o1'], preparation_note: 'ohne' }]);
  assert.deepEqual(counter.toFreeItems(lines), [{ name: 'Frei', unitPriceCents: 100, quantity: 1, taxRate: 19 }]);
});

test('cash change and presets', () => {
  assert.deepEqual(counter.cashChange(1150, 2000), { ok: true, changeCents: 850 });
  assert.deepEqual(counter.cashChange(1150, 1000), { ok: false, missingCents: 150 });
  assert.ok(counter.CASH_PRESETS(1150).every(c => c >= 1150));
});

test('kitchen typeLabel shows Theke / Telefon for desk channels', () => {
  assert.equal(order.typeLabel({ order_type: 'pickup', channel: 'counter' }), 'Theke');
  assert.equal(order.typeLabel({ order_type: 'pickup', channel: 'phone' }), 'Telefon');
  assert.equal(order.typeLabel({ order_type: 'pickup', channel: 'online' }), 'Abholung');
  assert.equal(order.displayPickupNumber({ order_number: 48213, pickup_number: 7, channel: 'counter' }), 48213);
  assert.equal(order.displayPickupNumber({ order_number: 48213, pickup_number: null, channel: 'online' }), 48213);
});

test('nav group Betrieb lists theke between orders and kitchen, the kiosks and the TV-Speisekarte right after the Theke (Chef-Chat after Übersicht)', () => {
  assert.deepEqual(sidebar.NAV_GROUPS.find(g => g.label === 'Betrieb')?.views, ['overview', 'chef', 'orders', 'theke', 'kiosks', 'menuBoards', 'kitchen', 'timeClock', 'delivery', 'products', 'ingredients']);
});

test('counterSections keeps menu tab id distinct from product categories', () => {
  const cats = [{ id: 'koefte', name: 'Köfte', sort_order: 1 }];
  const products = [
    { id: 'menu1', category_id: 'koefte', name: 'Menü', description: null, price_cents: 1150, selling_price_gross_cents: null, image_url: null, is_available: true, is_sold_out: false, sort_order: 1, tax_rate: 7 },
    { id: 'classic', category_id: 'koefte', name: 'Klassik', description: null, price_cents: 750, selling_price_gross_cents: null, image_url: null, is_available: true, is_sold_out: false, sort_order: 2, tax_rate: 7 },
  ];
  const sections = counter.counterSections(cats, products, new Set(['menu1']));
  assert.deepEqual(sections.map(s => s.id), ['menus', 'koefte']);
  assert.equal(sections.find(s => s.id === 'menus')?.name, 'Köfte');
  assert.deepEqual(sections.find(s => s.id === 'koefte')?.products.map(p => p.id), ['classic']);
});

test('counterSections leaves a coming-soon product out until its day ("Bald verfügbar", migration 202611032001)', () => {
  const cats = [{ id: 'koefte', name: 'Köfte', sort_order: 1 }];
  const base = { category_id: 'koefte', description: null, price_cents: 750, selling_price_gross_cents: null, image_url: null, is_available: true, is_sold_out: false, sort_order: 1, tax_rate: 7 };
  const products = [
    { ...base, id: 'classic', name: 'Klassik' },
    { ...base, id: 'spiess', name: 'Spießbraten', coming_soon: true, available_from: '2026-12-01' },
    { ...base, id: 'lahmacun', name: 'Lahmacun', coming_soon: true, available_from: null },
  ];
  assert.deepEqual(counter.counterSections(cats, products, new Set(), '2026-11-30')[0].products.map(p => p.id), ['classic']);
  assert.deepEqual(counter.counterSections(cats, products, new Set(), '2026-12-01')[0].products.map(p => p.id), ['classic', 'spiess'], 'from its day on');
});

test('addOptionUnit stacks up to maxQuantity; remove drops last unit', () => {
  assert.deepEqual(counter.addOptionUnit(EXTRAS, [], 'fleisch'), ['fleisch']);
  assert.deepEqual(counter.addOptionUnit(EXTRAS, ['fleisch'], 'fleisch'), ['fleisch', 'fleisch']);
  assert.deepEqual(counter.addOptionUnit(EXTRAS, ['fleisch', 'fleisch', 'fleisch'], 'fleisch'), ['fleisch', 'fleisch', 'fleisch']);
  assert.deepEqual(counter.addOptionUnit(EXTRAS, ['fleisch', 'fleisch', 'kaese'], 'fleisch'), ['fleisch', 'fleisch', 'kaese']);
  assert.deepEqual(counter.removeOptionUnit(['fleisch', 'kaese', 'fleisch'], 'fleisch'), ['fleisch', 'kaese']);
  assert.deepEqual(counter.applyOptionChoice(EXTRAS, ['fleisch'], 'fleisch', 'add'), ['fleisch', 'fleisch']);
  assert.deepEqual(counter.applyOptionChoice(EXTRAS, ['fleisch', 'fleisch'], 'fleisch', 'remove'), ['fleisch']);
});

test('defaultOptionSelection preselects nothing, like the shop, whatever defaultSelected says (captain 28.11.2026)', () => {
  assert.deepEqual(counter.defaultOptionSelection(REQUIRED), [], 'a required group starts empty too');
  assert.deepEqual(counter.defaultOptionSelection(EXTRAS), []);
  assert.deepEqual(counter.toggleOptionUnit(REQUIRED, ['normal'], 'scharf'), ['scharf']);
});

// Pfand (docs/PFAND.md): the till counts the deposit like the server (public.line_deposit_cents): the product's own plus
// the products of its options and menu components, per unit, part of the total create_counter_order_v1 checks.
test('Theke Pfand: per unit from the product and the products of its options, in the total, never in the line price', () => {
  const deposits = counter.productDeposits([{ id: 'cola', deposit_cents: 25 }, { id: 'ayran', deposit_cents: 15 }, { id: 'koefte', deposit_cents: 0 }, { id: 'alt' }]);
  assert.deepEqual([...deposits], [['cola', 25], ['ayran', 15]]);
  assert.equal(counter.counterLineDeposit('cola', [], deposits), 25);
  assert.equal(counter.counterLineDeposit('koefte', ['cola', 'cola', null, undefined, 'unknown'], deposits), 50, 'two Colas as option');
  const lines = [
    { key: 'a', productId: 'koefte', name: 'Köfte', quantity: 1, optionIds: [], componentOptions: [], preparationNote: '', unitCents: 750, isMenu: false, isFree: false, taxRate: 7, depositCents: 0 },
    { key: 'b', productId: 'cola', name: 'Cola', quantity: 2, optionIds: [], componentOptions: [], preparationNote: '', unitCents: 250, isMenu: false, isFree: false, taxRate: 19, depositCents: 25 },
    { key: 'c', productId: null, name: 'Frei', quantity: 1, optionIds: [], componentOptions: [], preparationNote: '', unitCents: 100, isMenu: false, isFree: true, taxRate: 19 },
  ];
  assert.equal(counter.cartDepositCents(lines), 50);
  assert.equal(counter.cartTotalCents(lines), 750 + 500 + 100 + 50, 'the total the server computes, so no price_changed');
  assert.deepEqual(counter.toOrderItems(lines).map(i => Object.keys(i).includes('deposit_cents') || Object.keys(i).includes('depositCents')), [false, false], 'the client never sends a deposit');
});

// Theke rebuild (Paket B): equal lines become one line with a quantity, the cart shows what was chosen, menus open
// with one-choice slots set, categories without anything to sell are hidden, tiles show the admin's photos and banners.
const line = (over = {}) => ({ key: 'k' + Math.random(), productId: 'koefte', name: 'Köfte im Brot', quantity: 1, optionIds: ['knoblauch'], componentOptions: [],
  preparationNote: '', unitCents: 890, isMenu: false, isFree: false, taxRate: 7, ...over });

test('cart: an equal line only grows its quantity; another choice, note, menu order or a free position stays its own line', () => {
  const a = line({ key: 'a', optionIds: ['knoblauch', 'kaese'] });
  let cart = counter.addCartLine([], a);
  cart = counter.addCartLine(cart, line({ key: 'b', optionIds: ['kaese', 'knoblauch'] }));
  assert.deepEqual(cart.map(l => [l.key, l.quantity]), [['a', 2]], 'single product: options in any order');
  cart = counter.addCartLine(cart, line({ key: 'c', optionIds: ['scharf'] }));
  cart = counter.addCartLine(cart, line({ key: 'd', optionIds: ['knoblauch', 'kaese'], preparationNote: 'ohne Zwiebeln' }));
  cart = counter.addCartLine(cart, line({ key: 'e', productId: null, isFree: true, name: 'Frei', optionIds: [] }));
  cart = counter.addCartLine(cart, line({ key: 'f', productId: null, isFree: true, name: 'Frei', optionIds: [] }));
  assert.deepEqual(cart.map(l => [l.key, l.quantity]), [['a', 2], ['c', 1], ['d', 1], ['e', 1], ['f', 1]]);
  const menu = (key, optionIds, componentOptions) => line({ key, productId: 'menu', isMenu: true, optionIds, componentOptions, unitCents: 1290 });
  let menus = counter.addCartLine([], menu('m1', ['brot', 'pommes'], [['knoblauch'], []]));
  menus = counter.addCartLine(menus, menu('m2', ['brot', 'pommes'], [['knoblauch'], []]));
  menus = counter.addCartLine(menus, menu('m3', ['brot', 'pommes'], [['scharf'], []]));
  assert.deepEqual(menus.map(l => [l.key, l.quantity]), [['m1', 2], ['m3', 1]], 'a menu compares its component options by position');
  menus = counter.addCartLine(menus, menu('m4', ['pommes', 'brot'], [[], ['knoblauch']]));
  assert.deepEqual(menus.map(l => [l.key, l.quantity]), [['m1', 3], ['m3', 1]], 'the same menu tapped in another order');
  menus = counter.addCartLine(menus, menu('m5', ['brot', 'pommes'], [['fleisch', 'knoblauch'], []]));
  menus = counter.addCartLine(menus, menu('m6', ['pommes', 'brot'], [[], ['knoblauch', 'fleisch']]));
  menus = counter.addCartLine(menus, menu('m7', ['brot', 'pommes'], [[], ['knoblauch']]));
  assert.deepEqual(menus.map(l => [l.key, l.quantity]), [['m1', 3], ['m3', 1], ['m5', 2], ['m7', 1]], 'options stay with their own product');
  assert.deepEqual([menus[0].optionIds, menus[0].componentOptions, menus[2].componentOptions], [['brot', 'pommes'], [['knoblauch'], []], [['fleisch', 'knoblauch'], []]],
    'the first line keeps its order for create_counter_order_v1');
  assert.deepEqual(counter.toOrderItems(cart)[0], { product_id: 'koefte', quantity: 2, option_ids: ['knoblauch', 'kaese'] }, 'the quantity goes to the RPC as before');
});

test('cart: the stepper changes a line by one, 0 removes it; the tile counts a product over its lines', () => {
  const cart = [line({ key: 'a', quantity: 2 }), line({ key: 'b', optionIds: ['scharf'] }), line({ key: 'c', productId: 'ayran', quantity: 3 })];
  assert.deepEqual(counter.changeLineQuantity(cart, 'a', -1).map(l => [l.key, l.quantity]), [['a', 1], ['b', 1], ['c', 3]]);
  assert.deepEqual(counter.changeLineQuantity(cart, 'b', -1).map(l => l.key), ['a', 'c']);
  assert.equal(counter.changeLineQuantity([line({ key: 'x', quantity: 99 })], 'x', 1)[0].quantity, 99, 'capped');
  assert.equal(counter.productQuantity(cart, 'koefte'), 3);
  assert.equal(counter.productQuantity(cart, 'cola'), 0);
  const stored = [{ key: 'old', productId: 'cola', name: 'Cola', quantity: 2, optionIds: [], componentOptions: [], preparationNote: '', unitCents: 250, isMenu: false, isFree: false, taxRate: 19, depositCents: 25 }];
  assert.equal(counter.cartTotalCents(stored), 550, 'a stored Solo resume cart without detail still totals');
});

// The kiosk's cart (owner 01.12.2026: "der user muss auch aus dem warenkorb entfernen können anzahl angeben und ändern
// können"): "Entfernen" takes a line out whatever its quantity; the total and the order items follow the quantities.
test('cart: Entfernen removes one line whatever its quantity; total and order items follow quantity changes', () => {
  const cola = { key: 'c', productId: 'cola', name: 'Cola', quantity: 1, optionIds: [], componentOptions: [], preparationNote: '', unitCents: 250, isMenu: false, isFree: false, taxRate: 19, depositCents: 25 };
  const koefte = { ...cola, key: 'k', productId: 'koefte', name: 'Köfte', unitCents: 890, taxRate: 7, depositCents: 0 };
  let cart = [cola, koefte];
  assert.equal(counter.cartTotalCents(cart), 250 + 25 + 890);
  cart = counter.changeLineQuantity(cart, 'c', 2);
  assert.equal(cart[0].quantity, 3);
  assert.equal(counter.cartTotalCents(cart), 3 * (250 + 25) + 890, 'quantity × (price + Pfand)');
  assert.equal(counter.cartDepositCents(cart), 75);
  assert.deepEqual(counter.toOrderItems(cart).map(i => [i.product_id, i.quantity]), [['cola', 3], ['koefte', 1]], 'the server prices the edited quantities');
  assert.deepEqual(counter.removeCartLine(cart, 'c').map(l => l.key), ['k'], 'Entfernen at quantity 3');
  assert.deepEqual(counter.removeCartLine(cart, 'x').map(l => l.key), ['c', 'k'], 'an unknown line changes nothing');
  assert.deepEqual(counter.changeLineQuantity(counter.changeLineQuantity(cart, 'k', -1), 'c', -3).map(l => l.key), [], '− down to 0 empties the cart');
});

const SAUCE = {
  groups: [{ id: 'sauce', name: 'Sauce', minSelections: 1, maxSelections: 1, isRequired: true, freeSelectionCount: 0 },
    { id: 'extras', name: 'Extras', minSelections: 0, maxSelections: null, isRequired: false, freeSelectionCount: 0 }],
  items: [
    { id: 'knoblauch', groupId: 'sauce', name: 'Knoblauch', chargeCents: 0, taxRate: 7, maxQuantity: 1, defaultSelected: true },
    { id: 'scharf', groupId: 'sauce', name: 'Scharf', chargeCents: 0, taxRate: 7, maxQuantity: 1, defaultSelected: false },
    { id: 'ohne', groupId: 'sauce', name: 'Ohne Sauce', chargeCents: 0, taxRate: 7, maxQuantity: 1, defaultSelected: false },
    { id: 'fleisch', groupId: 'extras', name: 'Extra Köfte', chargeCents: 250, taxRate: 7, maxQuantity: 3, defaultSelected: false },
  ],
};
const MENU = {
  priceCents: 1290,
  slots: {
    groups: [{ id: 'main', name: 'Hauptgericht', minSelections: 1, maxSelections: 1, isRequired: true, freeSelectionCount: 0 },
      { id: 'side', name: 'Beilage', minSelections: 1, maxSelections: 1, isRequired: true, freeSelectionCount: 0 },
      { id: 'drink', name: 'Getränk', minSelections: 1, maxSelections: 1, isRequired: true, freeSelectionCount: 0 }],
    items: [
      { id: 's-brot', groupId: 'main', name: 'Köfte im Brot', linkedProductId: 'brot', chargeCents: 0, taxRate: 7, maxQuantity: 1 },
      { id: 's-pommes', groupId: 'side', name: 'Pommes', linkedProductId: 'pommes', chargeCents: 0, taxRate: 7, maxQuantity: 1 },
      { id: 's-salat', groupId: 'side', name: 'Salat', linkedProductId: 'salat', chargeCents: 0, taxRate: 7, maxQuantity: 1 },
      { id: 's-ayran', groupId: 'drink', name: 'Ayran', linkedProductId: 'ayran', chargeCents: 0, taxRate: 7, maxQuantity: 1 },
      { id: 's-cola', groupId: 'drink', name: 'Cola', linkedProductId: 'cola', chargeCents: 50, taxRate: 19, maxQuantity: 1 },
    ],
  },
  products: {
    brot: { priceCents: 890, taxRate: 7, options: SAUCE }, pommes: { priceCents: 350, taxRate: 7, options: { groups: [], items: [] } },
    salat: { priceCents: 450, taxRate: 7, options: { groups: [], items: [] } }, ayran: { priceCents: 250, taxRate: 7, options: { groups: [], items: [] } },
    cola: { priceCents: 290, taxRate: 19, options: { groups: [], items: [] } },
  },
};

test('cart text: options in group order, repeats counted, "Scharf" and "Ohne …" marked; a menu as its products with their options', () => {
  assert.deepEqual(counter.optionDetail(SAUCE, ['fleisch', 'knoblauch', 'fleisch']), [{ text: 'Knoblauch' }, { text: '2× Extra Köfte' }]);
  assert.deepEqual(counter.optionDetail(SAUCE, ['scharf']), [{ text: 'Scharf', alert: true }]);
  assert.deepEqual(counter.optionDetail(SAUCE, ['ohne']), [{ text: 'Ohne Sauce', alert: true }]);
  assert.deepEqual(counter.optionDetail(SAUCE, ['fleisch']), [{ text: 'Extra Köfte' }, { text: 'ohne Knoblauch', alert: true }], 'a preselected sauce taken off');
  assert.deepEqual(counter.optionDetail(SAUCE, []), [{ text: 'ohne Knoblauch', alert: true }]);
  assert.deepEqual(counter.optionDetail({ groups: [], items: [] }, []), []);
  assert.equal(counter.isAlertOption('Bohnen'), false, 'only whole words');
  assert.deepEqual(counter.menuDetail(MENU, ['s-ayran', 's-brot', 's-pommes'], [[], ['knoblauch'], []]),
    [{ text: 'Köfte im Brot (Knoblauch)' }, { text: 'Pommes' }, { text: 'Ayran' }], 'slot order, not tap order');
  assert.deepEqual(counter.menuDetail(MENU, ['s-brot'], [['scharf', 'fleisch']])[0], { text: 'Köfte im Brot (Scharf, Extra Köfte)', alert: true });
  assert.deepEqual(counter.menuDetail(MENU, ['s-brot', 's-pommes'], [['fleisch'], []]),
    [{ text: 'Köfte im Brot (Extra Köfte, ohne Knoblauch)', alert: true }, { text: 'Pommes' }], 'a menu part without its preselected sauce');
});

test('kiosk cart: a menu by product, its options by step under the product they belong to, a surcharge per product', () => {
  assert.deepEqual(counter.menuLineParts(MENU, ['s-cola', 's-brot', 's-pommes'], [[], ['knoblauch', 'fleisch'], []]), [
    { label: 'Köfte im Brot', text: 'Extra Köfte · Sauce: Knoblauch', extraCents: 250 },
    { label: 'Beilage', text: 'Pommes', extraCents: 0 },
    { label: 'Getränk', text: 'Cola', extraCents: 50 },
  ], 'slot order; the first step\'s options right after the product (Extras before the Sauce), a later step named; a product without options under its part\'s name');
  assert.deepEqual(counter.menuLineParts(MENU, ['s-brot'], [['fleisch', 'fleisch']]),
    [{ label: 'Köfte im Brot', text: '2× Extra Köfte · Sauce: ohne Knoblauch', extraCents: 500, alert: true }], 'repeats counted, a taken-off default marked');
  assert.deepEqual(counter.menuLineParts(MENU, ['s-brot'], [['knoblauch']]),
    [{ label: 'Köfte im Brot', text: 'Knoblauch', extraCents: 0 }], 'only a later step chosen: its options right after the product');
});

test('menu dialog: a one-product slot is set without a sauce (nothing preselected); its Zutaten and Soße are steps of its part', () => {
  const preset = counter.presetMenuChoice(MENU);
  assert.deepEqual(preset, { optionIds: ['s-brot'], componentOptions: [[]] }, 'the sauce is the staff\'s choice');
  const steps = counter.menuSteps(MENU, preset.optionIds, preset.componentOptions);
  assert.deepEqual(steps.map(s => [s.key, s.name, s.ok]), [
    ['options:main:0:extras', 'Extras', true], ['options:main:0:sauce', 'Sauce', false],
    ['slot:side', 'Beilage', false], ['slot:drink', 'Getränk', false]],
    'Zutaten (Extras) before the Soße, whatever the config order; the preset one-product slot asks nothing; sauce missing');
  const plainMain = { ...MENU, products: { ...MENU.products, brot: { ...MENU.products.brot, options: { groups: [], items: [] } } } };
  assert.equal(counter.menuSteps(plainMain, ['s-brot'], [[]])[0].key, 'slot:main', 'a set slot whose product has no options keeps its step');
  assert.equal(counter.menuSteps(MENU, ['s-brot'], [['knoblauch']]).find(s => s.key === 'options:main:0:sauce').ok, true, 'with a sauce');
  assert.equal(counter.menuStartKey(MENU, preset.optionIds, preset.componentOptions), 'options:main:0:extras',
    'the preset Köfte im Brot shows its Zutaten first, then the sauce, so nobody skips asking for them');
  assert.equal(counter.menuStartKey(MENU, ['s-salat'], [[]]), 'slot:main', 'else the first open step');
  const withSlot = counter.menuSteps(MENU, ['s-salat'], [[]]);
  assert.deepEqual(counter.currentStep(withSlot, 'options:side:0:gone').step.key, 'slot:side', 'a step that went away falls back to its slot');
  assert.equal(counter.currentStep(steps, 'options:main:1:sauce').step.key, 'options:main:0:extras', 'or the first left of its part');
  assert.equal(counter.currentStep(steps, 'nope').index, 0);
  assert.equal(counter.isDrinkPart(MENU, 'drink', new Set()), true, 'by the slot name');
  assert.equal(counter.isDrinkPart(MENU, 'side', new Set(['pommes', 'salat'])), true, 'or when every product of the slot is a drink');
  assert.equal(counter.isDrinkPart(MENU, 'side', new Set(['pommes'])), false);
  assert.equal(counter.chosenOptionsText(SAUCE, []), '', 'a part tile names no "ohne Knoblauch" for a flagged default nobody took');
  assert.equal(counter.chosenOptionsText(SAUCE, ['fleisch', 'scharf', 'fleisch']), 'Scharf, 2× Extra Köfte', 'chosen ones in group order, repeats counted');
  assert.equal(counter.optionDraftCents(890, SAUCE, ['knoblauch', 'fleisch', 'fleisch']), 1390, 'live price in the option dialog');
});

test('menu dialog price: updated after every pick while incomplete, exactly menuSelection once complete, no slot surcharge in a sum mode', async () => {
  const { menuSelection } = await loadModule('../../../packages/orders/src/menus.ts');
  assert.equal(counter.menuDraftCents(MENU, ['s-brot'], [[]]), 1290, 'the listed price before any charge');
  assert.equal(counter.menuDraftCents(MENU, ['s-brot'], [['fleisch']]), 1540, 'an option charge counts before the menu is complete');
  assert.equal(counter.menuDraftCents(MENU, ['s-brot', 's-cola'], [['fleisch'], []]), 1590, 'and a slot surcharge');
  const complete = [['s-brot', 's-pommes', 's-cola'], [['knoblauch', 'fleisch'], [], []]];
  const sel = menuSelection(MENU, { optionIds: complete[0], componentOptions: complete[1] });
  assert.equal(counter.menuDraftCents(MENU, ...complete), sel.menuPriceCents + sel.chargeCents);
  const SUM = { ...MENU, pricingMode: 'sum_minus_percent', pricingPercent: 10 };
  assert.equal(counter.menuDraftCents(SUM, ['s-brot', 's-cola'], [[], []]), 1062, '890 + 290 less 10 %, the Cola surcharge not charged');
  const sumSel = menuSelection(SUM, { optionIds: complete[0], componentOptions: complete[1] });
  assert.equal(counter.menuDraftCents(SUM, ...complete), sumSel.menuPriceCents + sumSel.chargeCents);
});

test('product dialog: one step per group, Zutaten before Soße; the tile price says "gratis" or "+0,30 €"', () => {
  const ZS = {
    groups: [{ id: 'sauce', name: 'Soße', minSelections: 0, maxSelections: 3, isRequired: true, freeSelectionCount: 1 },
      { id: 'zutaten', name: 'Zutaten', minSelections: 0, maxSelections: null, isRequired: false, freeSelectionCount: 0 }],
    items: [
      { id: 'knoblauch', groupId: 'sauce', name: 'Knoblauchsoße', chargeCents: 30, taxRate: 7, maxQuantity: 1, defaultSelected: false },
      { id: 'samurai', groupId: 'sauce', name: 'Samurai', chargeCents: 30, taxRate: 7, maxQuantity: 1, defaultSelected: false },
      { id: 'petersilie', groupId: 'zutaten', name: 'Petersilie', chargeCents: 0, taxRate: 7, maxQuantity: 1, defaultSelected: true },
      { id: 'jalapeno', groupId: 'zutaten', name: 'Jalapeño', chargeCents: 30, taxRate: 7, maxQuantity: 1, defaultSelected: false },
    ],
  };
  assert.deepEqual(counter.productSteps(ZS, ['petersilie']), [{ key: 'zutaten', name: 'Zutaten', ok: true }, { key: 'sauce', name: 'Soße', ok: false }]);
  assert.deepEqual(counter.productSteps(ZS, ['petersilie', 'samurai']).map(s => s.ok), [true, true]);
  assert.deepEqual(counter.optionTilePrice(ZS, [], 'knoblauch'), { free: true, text: 'gratis' }, 'the first sauce is inklusive');
  assert.deepEqual(counter.optionTilePrice(ZS, ['samurai'], 'samurai'), { free: true, text: 'gratis' });
  assert.equal(counter.optionTilePrice(ZS, ['samurai'], 'knoblauch').text.replace(/\s/g, ' '), '+0,30 €', 'each further sauce');
  assert.equal(counter.optionTilePrice(ZS, ['petersilie'], 'jalapeno').text.replace(/\s/g, ' '), '+0,30 €');
  assert.deepEqual(counter.optionTilePrice(ZS, ['petersilie'], 'petersilie'), { free: true, text: 'gratis' });
  assert.deepEqual(counter.tilePrice(0, 'inklusive'), { free: true, text: 'inklusive' });
});

test('categories: menus first, then the categories in order; a category with nothing to sell is hidden', () => {
  const cats = [{ id: 'koefte', name: 'Köfte', sort_order: 1 }, { id: 'leer', name: 'Leer', sort_order: 2 }, { id: 'drinks', name: 'Getränke', sort_order: 3 }];
  const base = { description: null, price_cents: 300, selling_price_gross_cents: null, image_url: null, is_available: true, is_sold_out: false, sort_order: 1, tax_rate: 7 };
  const products = [
    { ...base, id: 'menu1', category_id: 'koefte', name: 'Köfte-Menü' },
    { ...base, id: 'ayran', category_id: 'drinks', name: 'Ayran' },
    { ...base, id: 'aus', category_id: 'leer', name: 'Aus', is_sold_out: true },
    { ...base, id: 'lose', category_id: null, name: 'Lose' },
  ];
  assert.deepEqual(counter.counterSections(cats, products, new Set(['menu1'])).map(s => [s.id, s.products.length]),
    [['menus', 1], ['drinks', 1], ['none', 1]], 'Köfte held only the menu, Leer only a sold-out product');
});

test('tiles: the square product photo (a menu too), else its image URL, else a menu\'s banner card; null without any', () => {
  assert.deepEqual(counter.counterTileImage({ image_square_path: 't/sq.webp', image_url: 'https://x/y.jpg' }, 't/card.webp'), { kind: 'photo', path: 't/sq.webp' });
  assert.deepEqual(counter.counterTileImage({ image_square_path: null, image_url: null }, 't/card.webp'), { kind: 'banner', path: 't/card.webp' });
  assert.deepEqual(counter.counterTileImage({ image_square_path: 't/sq.webp', image_url: 'https://x/y.jpg' }, null), { kind: 'photo', path: 't/sq.webp' });
  assert.deepEqual(counter.counterTileImage({ image_square_path: null, image_url: 'https://x/y.jpg' }), { kind: 'url', url: 'https://x/y.jpg' });
  assert.equal(counter.counterTileImage({ image_square_path: null, image_url: null }), null);
  assert.equal(counter.menuBannerCard({ carousel: 'a', card: 'b' }), 'b');
  assert.equal(counter.menuBannerCard(null), null, 'no banner, or the shop hides it');
  assert.equal(counter.menuBannerCard({ card: '' }), null);
});

test('menu dialog opens on the preset main dish while it has a sauce to check, else on the first open slot', () => {
  const plain = { ...MENU, products: { ...MENU.products, brot: { ...MENU.products.brot, options: { groups: [], items: [] } } } };
  const p2 = counter.presetMenuChoice(plain);
  assert.equal(counter.menuStartKey(plain, p2.optionIds, p2.componentOptions), 'slot:side', 'nothing to check: on to the side');
});
