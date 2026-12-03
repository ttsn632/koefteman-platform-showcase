// The payment badge on the kitchen board (owner's word 28.11.2026: "im küchendashboard muss auch stehen bezahlt und wie es
// bezahlt wurde"): every ticket reads "Bezahlt · Karte (SumUp)" / "Stripe" / "PayPal" / "Bar" (green) or "Offen · Bar bei
// Abholung" / "Offen · Bar bei Lieferung" (amber), from the order's payment_method and payment_status the kitchen already
// reads. Never an amount. Synthetic orders, jsdom with an in-memory Supabase stub; no network, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
import {mountKitchen} from './mount-kitchen.mjs';

const D=await loadModule('../src/orderDisplay.ts');

const order=(over={})=>({order_type:'pickup',payment_method:'cash',payment_status:'pending',...over});

test('paid: "Bezahlt ·" with how it was paid, green',()=>{
 for(const [payment_method,how] of [['card','Karte (SumUp)'],['stripe','Stripe'],['paypal','PayPal'],['cash','Bar']])
  for(const order_type of ['pickup','delivery'])
   assert.deepEqual(D.kitchenPaymentBadge(order({payment_method,payment_status:'paid',order_type})),{tone:'ok',label:`Bezahlt · ${how}`},`${payment_method} ${order_type}`);
});

test('open: cash (or card for a phone order) is collected at pickup or at the door, amber',()=>{
 for(const payment_status of ['pending','authorized']){
  assert.deepEqual(D.kitchenPaymentBadge(order({payment_status})),{tone:'warn',label:'Offen · Bar bei Abholung'});
  assert.deepEqual(D.kitchenPaymentBadge(order({payment_status,order_type:'delivery'})),{tone:'warn',label:'Offen · Bar bei Lieferung'});
  assert.deepEqual(D.kitchenPaymentBadge(order({payment_status,payment_method:'card'})),{tone:'warn',label:'Offen · Karte bei Abholung'});
  assert.deepEqual(D.kitchenPaymentBadge(order({payment_status,payment_method:'card',order_type:'delivery'})),{tone:'warn',label:'Offen · Karte bei Lieferung'});
 }
 // An open online payment never reaches the kitchen board (awaitsOnlinePayment); should one show, it reads as open.
 assert.deepEqual(D.kitchenPaymentBadge(order({payment_method:'paypal'})),{tone:'warn',label:'Offen · PayPal'});
});

test('refunded or failed stands out in red; an unknown method stays readable',()=>{
 assert.deepEqual(D.kitchenPaymentBadge(order({payment_method:'stripe',payment_status:'refunded'})),{tone:'danger',label:'Erstattet · Stripe'});
 assert.deepEqual(D.kitchenPaymentBadge(order({payment_method:'card',payment_status:'failed'})),{tone:'danger',label:'Fehlgeschlagen · Karte (SumUp)'});
 assert.deepEqual(D.kitchenPaymentBadge(order({payment_method:'voucher',payment_status:'paid'})),{tone:'ok',label:'Bezahlt · voucher'});
});

// The kitchen board of kueche.koefteman.example (role kitchen): one badge in every ticket's head, in every lane, no amount.
const TENANT='aaaaaaaa-0000-4000-8000-00000000000b';
const minutesAgo=m=>new Date(Date.now()-m*60000).toISOString();
const base={tenant_id:TENANT,order_type:'pickup',channel:'online',payment_method:'cash',payment_status:'pending',total_cents:1290,delivery_fee_cents:0,
 customer_phone:null,customer_email:null,delivery_address:null,delivery_seen_at:null,notes:null,estimated_ready_at:null,pickup_number:null,status:'confirmed',created_at:minutesAgo(4)};
const ORDERS=[
 {...base,id:'o-card',order_number:35412,customer_name:'Gast A',payment_method:'card',payment_status:'paid',channel:'phone',status:'in_preparation'},
 {...base,id:'o-paypal',order_number:35413,customer_name:'Gast B',payment_method:'paypal',payment_status:'paid'},
 {...base,id:'o-cash',order_number:35414,customer_name:'Gast C'},
 {...base,id:'o-delivery',order_number:35415,customer_name:'Gast D',order_type:'delivery',status:'ready'},
 {...base,id:'o-stripe',order_number:35416,customer_name:'Gast E',payment_method:'stripe',payment_status:'paid',order_type:'delivery'},
];
function stubDb(){
 const results=table=>table==='orders'?ORDERS:table==='tenant_users'?[{tenant_id:TENANT}]:[];
 return {
  auth:{async getUser(){return {data:{user:{id:'u-kitchen',email:'kueche@example.test'}}}},
   onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},async signOut(){return {error:null}},
   async getSession(){return {data:{session:{access_token:'jwt-u-kitchen'}}}}},
  from(table){const q={};for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
   q.maybeSingle=async()=>({data:table==='tenants'?{name:'Köfteman'}:null,error:null});q.single=q.maybeSingle;
   q.then=(resolve,reject)=>Promise.resolve({data:results(table).map(o=>({...o})),error:null}).then(resolve,reject);return q},
  async rpc(name){
   if(name==='get_tenant_access_v1')return {data:{role:'kitchen',tenantActive:true},error:null};
   if(name==='get_product_options_v1')return {data:{groups:[],items:[]},error:null};
   return {data:null,error:null}},
  channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){},
 };
}

test('kitchen board: every ticket shows paid or open and how, green or amber, without an amount',async()=>{
 const p=await mountKitchen({db:stubDb()});
 try{
  const tickets=p.$$('.kitchen-board article.ticket');
  const badges=Object.fromEntries(tickets.map(t=>[t.querySelector('.ticket-number').textContent,t.querySelector('.ticket-head .ticket-pay')]));
  assert.deepEqual(Object.fromEntries(Object.entries(badges).map(([nr,b])=>[nr,b?.textContent])),{
   'Nr. 35412':'Bezahlt · Karte (SumUp)','Nr. 35413':'Bezahlt · PayPal','Nr. 35414':'Offen · Bar bei Abholung',
   'Nr. 35415':'Offen · Bar bei Lieferung','Nr. 35416':'Bezahlt · Stripe',
  });
  assert.ok(badges['Nr. 35412'].querySelector('.badge-ok svg'),'paid: green with a tick');
  assert.ok(badges['Nr. 35414'].querySelector('.badge-warn .badge-dot'),'open: amber with a dot');
  assert.ok(badges['Nr. 35415'],'a finished (shrunk) ticket keeps its badge');
  for(const t of tickets)assert.doesNotMatch(t.textContent,/12,90|€/,'no amount on the kitchen board');
 }finally{await p.done()}
});
