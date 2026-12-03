// "ohne X" in the kitchen (migration 202611092101): a preselected option the customer deselected is stored on the line as
// removed_options and shows as "ohne Tomate" on the kitchen board model, the PassPRNT kitchen ticket and the Epson
// kitchen ticket. Lines without it (older orders, nothing removed) render as before. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadModule } from './load-module.mjs';

const orderModel = await loadModule('../src/orderModel.ts');
const thekePrint = await loadModule('../src/thekePrint.ts');
const sdp = await loadModule('../src/serverDirectPrint.ts');

// Köfte Classic with Petersilie, Sumak-Zwiebel and Eisbergsalat kept, Tomate deselected, Knoblauch-Soße added.
const classic = (extra = {}) => ({
  id: 'i1', order_id: 'o1', product_name: 'Köfte Classic', quantity: 1, line_total_cents: 900, preparation_note: null,
  options: [
    { id: 'petersilie', name: 'Petersilie', price_delta_cents: 0 },
    { id: 'sumak', name: 'Sumak-Zwiebel', price_delta_cents: 0 },
    { id: 'eisberg', name: 'Eisbergsalat', price_delta_cents: 0 },
    { id: 'knoblauch', name: 'Knoblauch-Soße', price_delta_cents: 50 },
  ],
  ...extra,
});
const order = items => ({ order_number: 12, order_type: 'pickup', channel: 'online', payment_method: 'cash', notes: null, order_items: items });

test('Classic with Tomate removed shows "ohne Tomate" next to the kept and added options', () => {
  const item = classic({ removed_options: [{ name: 'Tomate' }] });
  assert.deepEqual(orderModel.removedOptions(item), ['ohne Tomate']);
  assert.deepEqual(orderModel.namedOptions(item).map(o => o.name), ['Petersilie', 'Sumak-Zwiebel', 'Eisbergsalat', 'Knoblauch-Soße']);

  const html = thekePrint.buildKitchenTicketHtml(order([item]));
  assert.match(html, /<div class="opt ohne">ohne Tomate<\/div>/);
  assert.match(html, /<div class="opt">Knoblauch-Soße<\/div>/);

  const ticket = sdp.kitchenTicket({ order: { order_number: 12, order_type: 'pickup', payment_method: 'cash' }, items: [item] });
  assert.deepEqual(ticket.items[0].lines.map(l => l.text), ['Petersilie', 'Sumak-Zwiebel', 'Eisbergsalat', 'Knoblauch-Soße', 'ohne Tomate']);
  assert.equal(ticket.items[0].lines.at(-1).level, 1);
});

test('no removals and older lines show no "ohne" line; options stay as today', () => {
  for (const removed of [undefined, null, [], 'kaputt', [{}], [{ name: '  ' }]]) {
    const item = classic(removed === undefined ? {} : { removed_options: removed });
    assert.deepEqual(orderModel.removedOptions(item), []);
    const html = thekePrint.buildKitchenTicketHtml(order([item]));
    assert.doesNotMatch(html, />ohne /);
    assert.match(html, /<div class="opt">Knoblauch-Soße<\/div>/);
    const ticket = sdp.kitchenTicket({ order: { order_number: 12, order_type: 'pickup' }, items: [item] });
    assert.deepEqual(ticket.items[0].lines.map(l => l.text), ['Petersilie', 'Sumak-Zwiebel', 'Eisbergsalat', 'Knoblauch-Soße']);
  }
});

test('several removals keep their order; a menu shows them under the component they belong to', () => {
  const plain = classic({ removed_options: [{ name: 'Tomate' }, { name: 'Eisbergsalat' }] });
  assert.deepEqual(orderModel.removedOptions(plain), ['ohne Tomate', 'ohne Eisbergsalat']);

  // Köfte Menü: two Köfte Classic units (the second without Tomate) and Pommes; menu entries never count as the line's own.
  const menu = {
    id: 'm1', order_id: 'o1', product_name: 'Köfte Menü', quantity: 1, line_total_cents: 1150, preparation_note: null,
    options: [
      { id: 'slot-classic', name: 'Köfte Classic', price_delta_cents: 0, included_cents: 400, product_id: 'p1' },
      { id: 'slot-classic', name: 'Köfte Classic', price_delta_cents: 0, included_cents: 400, product_id: 'p1' },
      { id: 'tomate', name: 'Tomate', price_delta_cents: 0, parent_id: 'slot-classic' },
      { id: 'slot-pommes', name: 'Pommes', price_delta_cents: 0, included_cents: 350, product_id: 'p2' },
    ],
    removed_options: [{ name: 'Petersilie', component: 0 }, { name: 'Tomate', component: 0 }, { name: 'Petersilie', component: 1 }],
  };
  assert.deepEqual(orderModel.removedOptions(menu), []);
  const rows = orderModel.itemComponents(menu);
  assert.deepEqual(rows.map(r => [r.component.name, r.options.map(o => o.name), r.removed]), [
    ['Köfte Classic', [], ['ohne Petersilie', 'ohne Tomate']],
    ['Köfte Classic', ['Tomate'], ['ohne Petersilie']],
    ['Pommes', [], []],
  ]);
  const html = thekePrint.buildKitchenTicketHtml(order([menu]));
  assert.match(html, /<div class="opt">Köfte Classic<\/div><div class="opt2 ohne">ohne Petersilie<\/div><div class="opt2 ohne">ohne Tomate<\/div>/);
  const ticket = sdp.kitchenTicket({ order: { order_number: 12, order_type: 'pickup' }, items: [menu] });
  assert.deepEqual(ticket.items[0].lines.map(l => [l.text, l.level]), [
    ['Köfte Classic', 1], ['ohne Petersilie', 2], ['ohne Tomate', 2], ['Köfte Classic', 1], ['Tomate', 2], ['ohne Petersilie', 2], ['Pommes', 1],
  ]);

  // Identical units without options or removals still merge into one row, as before.
  const twice = { ...menu, options: menu.options.filter(o => !o.parent_id), removed_options: null };
  assert.deepEqual(orderModel.itemComponents(twice).map(r => r.component.name), ['2× Köfte Classic', 'Pommes']);
});
