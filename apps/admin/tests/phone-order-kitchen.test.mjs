// Phone orders go to the kitchen while unpaid (owner's word 13.11.2026, docs/KITCHEN_DELIVERY_UX.md "Telefon-Bestellungen"):
// on the kitchen board in every lane like an online pickup order, marked "Telefon · unbezahlt" until paid at pickup, with
// the pickup time asked for in the note. Unpaid Stripe/PayPal orders stay off the board exactly as before (202611111001).
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const D=await loadModule('../src/orderDisplay.ts');
const M=await loadModule('../src/orderModel.ts');

const food={product_id:'p-koefte',is_drink:false};
const drink={product_id:'p-ayran',is_drink:true};
const order=(over={})=>({id:'o',status:'confirmed',order_type:'pickup',channel:'phone',payment_method:'cash',payment_status:'pending',
 order_items:[food],notes:null,created_at:'2026-11-13T17:00:00.000Z',...over});

test('kitchen board: an unpaid phone order shows in every kitchen lane, cash or card',()=>{
 for(const payment_method of ['cash','card'])for(const status of ['confirmed','in_preparation','ready'])
  assert.equal(D.showsOnOpsBoard('kitchen',order({status,payment_method})),true,`${payment_method} ${status}`);
});

test('kitchen board: a paid phone order still shows; cancelled, picked up or drinks only does not',()=>{
 assert.equal(D.showsOnOpsBoard('kitchen',order({payment_status:'paid'})),true);
 for(const status of ['cancelled','picked_up'])assert.equal(D.showsOnOpsBoard('kitchen',order({status})),false,status);
 assert.equal(D.showsOnOpsBoard('kitchen',order({order_items:[drink]})),false);
});

test('kitchen board: every other unpaid channel is blocked exactly as before',()=>{
 // Theke: never, paid or not.
 for(const payment_status of ['pending','paid'])
  assert.equal(D.showsOnOpsBoard('kitchen',order({channel:'counter',payment_status})),false,payment_status);
 // Online Stripe/PayPal not paid: never, also when it was accepted before.
 for(const payment_method of ['stripe','paypal'])for(const payment_status of ['pending','failed','authorized'])for(const status of ['new','confirmed','in_preparation','ready'])
  assert.equal(D.showsOnOpsBoard('kitchen',order({channel:'online',payment_method,payment_status,status})),false,`${payment_method} ${payment_status} ${status}`);
 // Online card order still new and unpaid: waits as before (not actionable).
 assert.equal(D.showsOnOpsBoard('kitchen',order({channel:'online',payment_method:'card',status:'new'})),false);
 // Online paid or cash: as before.
 assert.equal(D.showsOnOpsBoard('kitchen',order({channel:'online',payment_method:'stripe',payment_status:'paid'})),true);
 assert.equal(D.showsOnOpsBoard('kitchen',order({channel:'online',status:'new'})),true);
});

test('kitchen badge: "Telefon · unbezahlt" until paid, then "Telefon"; other channels unchanged',()=>{
 for(const payment_status of ['pending','authorized','failed'])assert.equal(D.kitchenChannelLabel(order({payment_status})),'Telefon · unbezahlt',payment_status);
 assert.equal(D.kitchenChannelLabel(order({payment_status:'paid'})),'Telefon');
 assert.equal(D.kitchenChannelLabel(order({channel:'online'})),'Abholung');
 assert.equal(D.kitchenChannelLabel(order({channel:'online',order_type:'delivery'})),'Lieferung');
 assert.equal(D.kitchenChannelLabel(order({channel:'counter'})),'Theke');
 assert.equal(M.typeLabel(order()),'Telefon');
});

test('requested pickup time: clock time, full hour or minutes from arrival; only for phone orders',()=>{
 const at=notes=>D.requestedPickupTime(order({notes}));
 assert.equal(at('Abholung 18:30'),'18:30');
 assert.equal(at('um 9.45 bitte'),'09:45');
 assert.equal(at('18 Uhr'),'18:00');
 assert.equal(at('ca. 19uhr, klingeln'),'19:00');
 const in20=new Intl.DateTimeFormat('de-DE',{hour:'2-digit',minute:'2-digit'}).format(new Date(Date.parse('2026-11-13T17:20:00.000Z')));
 assert.equal(at('in 20 Min.'),in20);
 assert.equal(at('In 20 Minuten'),in20);
 for(const notes of [null,'','extra scharf, ohne Zwiebeln'])assert.equal(at(notes),null,String(notes));
 assert.equal(D.requestedPickupTime(order({channel:'online',notes:'18:30'})),null);
 assert.equal(D.requestedPickupTime(order({channel:'counter',notes:'18:30'})),null);
});
