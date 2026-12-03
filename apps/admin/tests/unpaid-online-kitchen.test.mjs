// An aborted, failed or still open Stripe/PayPal payment keeps the order out of the kitchen (owner's word 11.11.2026:
// "Wenn ein Kunde Zahlung abbricht landet es trotzdem in der Küche das soll nicht passieren."); once the payment is paid
// it reaches the kitchen as before. Cash and card orders are unchanged. The database side (accept refused, no kitchen
// ticket) is in supabase/tests/unpaid_online_kitchen.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const D=await loadModule('../src/orderDisplay.ts');
const A=await loadModule('../src/orderActions.ts');
const K=await loadModule('../src/kitchenAgentModel.ts');

const ID='11111111-1111-4111-8111-111111111111';
const food={product_id:'p-koefte',is_drink:false};
const order=(over={})=>({id:ID,status:'new',order_type:'pickup',channel:'online',payment_method:'stripe',payment_status:'pending',order_items:[food],...over});
const KITCHEN_STATUSES=['new','confirmed','in_preparation','ready'];

test('aborted, failed or open online payment: never on the kitchen board, in any lane',()=>{
 for(const payment_method of ['stripe','paypal'])for(const payment_status of ['pending','authorized','failed','refunded'])for(const status of KITCHEN_STATUSES){
  const o=order({payment_method,payment_status,status});
  assert.equal(D.awaitsOnlinePayment(o),true,`${payment_method} ${payment_status}`);
  assert.equal(D.showsOnOpsBoard('kitchen',o),false,`${payment_method} ${payment_status} ${status}`);
 }
});

test('payment succeeds later: the same order reaches the kitchen as new, then accepted and in preparation',()=>{
 for(const payment_method of ['stripe','paypal']){
  assert.equal(D.showsOnOpsBoard('kitchen',order({payment_method})),false,'still open');
  for(const status of KITCHEN_STATUSES){
   const o=order({payment_method,payment_status:'paid',status});
   assert.equal(D.awaitsOnlinePayment(o),false);
   assert.equal(D.showsOnOpsBoard('kitchen',o),true,`${payment_method} paid ${status}`);
  }
 }
});

test('cash and card orders reach the kitchen as before, paid or not',()=>{
 for(const payment_method of ['cash','card'])for(const payment_status of ['pending','paid']){
  assert.equal(D.awaitsOnlinePayment(order({payment_method,payment_status})),false);
  for(const status of ['confirmed','in_preparation','ready'])
   assert.equal(D.showsOnOpsBoard('kitchen',order({payment_method,payment_status,status})),true,`${payment_method} ${payment_status} ${status}`);
 }
 assert.equal(D.showsOnOpsBoard('kitchen',order({payment_method:'cash'})),true,'new cash order');
});

test('accepting an unpaid online order: the refusal of the database in words, nothing follows the accept',async()=>{
 const updates=[];const rpcs=[];
 const db={from(table){const chain={update(patch){updates.push({table,patch});return chain},eq(){return chain},
  then(resolve,reject){return Promise.resolve({data:null,error:{code:'22023',message:'online order is not paid yet',hint:'online_payment_open'}}).then(resolve,reject)}};return chain},
  rpc(name){rpcs.push(name);return Promise.resolve({data:null,error:null})}};
 const r=await A.acceptOrder(db,'t',ID);
 assert.deepEqual(r.error,{message:A.ONLINE_PAYMENT_OPEN});
 assert.match(r.error.message,/erst nach der Zahlung/);
 assert.deepEqual(updates.map(u=>u.patch.status),['confirmed'],'only the refused accept, no drinks-only follow-up');
 assert.deepEqual(rpcs,[],'no receipts kick for a refused accept');
});

test('Usta: accept_order_v1 refused for an unpaid online order, in words',()=>{
 assert.equal(K.acceptError({code:'22023',hint:'online_payment_open',message:'online order is not paid yet'}),A.ONLINE_PAYMENT_OPEN);
});
