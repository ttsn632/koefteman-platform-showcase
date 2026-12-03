// Theke orders skip the kitchen (owner's word 11.11.2026, docs/KITCHEN_DELIVERY_UX.md "Theke-Bestellungen"): never on the
// kitchen board, no kitchen ticket, ready at placement; online orders unchanged. Phone orders go to the kitchen since
// 13.11.2026 (phone-order-kitchen.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const M=await loadModule('../src/orderModel.ts');
const D=await loadModule('../src/orderDisplay.ts');
const P=await loadModule('../src/thekePrint.ts');

const ID='11111111-1111-4111-8111-111111111111';
const food={product_id:'p-koefte',is_drink:false};
const order=(over={})=>({id:ID,status:'confirmed',order_type:'pickup',channel:'online',payment_method:'cash',payment_status:'pending',order_items:[food],...over});
const STATUSES=['new','confirmed','in_preparation','ready'];

const THEKE=['counter'];

test('isThekeOrder: the channel counter only',()=>{
 for(const channel of THEKE)assert.equal(M.isThekeOrder({channel}),true,channel);
 for(const channel of ['online','phone',null,undefined])assert.equal(M.isThekeOrder({channel}),false,String(channel));
});

test('kitchen board: a Theke order never shows, paid or not, in any lane',()=>{
 for(const channel of THEKE)for(const status of STATUSES)for(const payment_status of ['paid','pending']){
  for(const payment_method of ['cash','card'])
   assert.equal(D.showsOnOpsBoard('kitchen',order({channel,status,payment_method,payment_status})),false,`${channel} ${status} ${payment_method} ${payment_status}`);
 }
});

test('kitchen board: online orders show as before, an unpaid non-cash online order still waits',()=>{
 for(const payment_method of ['card','stripe'])
  assert.equal(D.showsOnOpsBoard('kitchen',order({status:'new',payment_method,payment_status:'pending'})),false,payment_method);
 assert.equal(D.showsOnOpsBoard('kitchen',order({status:'new',payment_method:'stripe',payment_status:'paid'})),true);
 for(const channel of ['online',undefined]){
  assert.equal(D.showsOnOpsBoard('kitchen',order({channel,status:'new'})),true,String(channel));
  for(const status of ['confirmed','in_preparation','ready'])assert.equal(D.showsOnOpsBoard('kitchen',order({channel,status})),true,`${channel} ${status}`);
  assert.equal(D.showsOnOpsBoard('kitchen',order({channel,status:'cancelled'})),false);
 }
});

test('delivery board is not the kitchen: unchanged by the channel',()=>{
 for(const channel of THEKE)
  assert.equal(D.showsOnOpsBoard('delivery',order({channel,status:'ready',order_type:'delivery'})),D.showsOnOpsBoard('delivery',order({status:'ready',order_type:'delivery'})));
});

test('kitchen ticket at the tablet: none for a Theke or phone order; an online cash/card order still gets one',()=>{
 for(const channel of [...THEKE,'phone'])for(const payment_method of ['cash','card'])for(const payment_status of ['pending','paid'])
  assert.equal(P.onlineAutoPrintKind(order({channel,status:'new',payment_method,payment_status})),null,`${channel} ${payment_method} ${payment_status}`);
 assert.equal(P.onlineAutoPrintKind(order({status:'new'})),'kitchen');
 assert.equal(P.onlineAutoPrintKind(order({status:'new',payment_method:'card'})),'kitchen');
 assert.equal(P.onlineAutoPrintKind(order({status:'new',payment_method:'stripe',payment_status:'paid'})),'fiscal');
});

test('placing at the Theke: a Theke order skips the kitchen; a phone order only when it is drinks only',()=>{
 assert.equal(M.counterPlacementSkipsKitchen('counter'),true);
 assert.equal(M.counterPlacementSkipsKitchen('counter',false),true);
 assert.equal(M.counterPlacementSkipsKitchen('phone'),false);
 assert.equal(M.counterPlacementSkipsKitchen('phone',false),false);
 assert.equal(M.counterPlacementSkipsKitchen('phone',true),true);
 assert.equal(M.counterPlacementSkipsKitchen('online'),false);
});
