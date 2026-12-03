// Menus in the order e-mail (supabase/functions/order-notifications/notifications.ts, docs/MENUES.md): {{order_items}}
// lists a menu's components under it, each with its options; other lines stay one line.
// Run: node --test supabase/tests/product_bundles/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadFunction} from '../load-function.mjs';

const fn=await loadFunction('order-notifications/notifications.ts');

// As the order RPC stores a Köfte Menü (supabase/tests/product_bundles M-04) and a plain Köfte with a sauce.
const MENU_OPTIONS=[
 {id:'s1',name:'Köfte Classic',group_id:'g1',product_id:'p1',price_delta_cents:0,included_cents:664,tax_rate:7},
 {id:'o1',name:'Knoblauch',group_id:'g2',parent_id:'s1',price_delta_cents:0,tax_rate:7},
 {id:'o2',name:'Käse',group_id:'g3',parent_id:'s1',price_delta_cents:100,tax_rate:19},
 {id:'s2',name:'Salat',group_id:'g4',product_id:'p2',price_delta_cents:100,included_cents:265,tax_rate:7},
 {id:'s3',name:'Cola',group_id:'g5',product_id:'p3',price_delta_cents:0,included_cents:221,tax_rate:19}];
const items=[{name:'Köfte Menü',quantity:2,lineTotalCents:2800,options:MENU_OPTIONS},
 {name:'Köfte im Brot',quantity:1,lineTotalCents:750,options:[{id:'o1',name:'Knoblauch',group_id:'g2',price_delta_cents:0,tax_rate:7}]},
 {name:'Cola',quantity:1,lineTotalCents:250}];

test('a menu lists its components indented, each with its options; other lines stay one line',()=>{
 assert.equal(fn.itemLines(items,'EUR'),[
  '2× Köfte Menü – 28,00 €',
  '   · Köfte Classic (Knoblauch, Käse)',
  '   · Salat',
  '   · Cola',
  '1× Köfte im Brot – 7,50 €',
  '1× Cola – 2,50 €'].join('\n'));
});

test('the confirmation e-mail carries the components in {{order_items}}',()=>{
 const p={event:'order_placed',template:{key:'order_placed',subject:'Bestellung',body:'{{order_items}}\nGesamt: {{order_total}}',enabled:true},
  order:{id:'o',orderNumber:'1',customerOrderNumber:'1',customerName:'Ada',customerEmail:'ada@example.invalid',orderType:'pickup',paymentMethod:'cash',
   totalCents:3800,deliveryFeeCents:0,vatBreakdown:null,estimatedReadyAt:null,items},
  tenant:{name:'Grill',currency:'EUR',timezone:'Europe/Berlin',phone:null,email:null,address:null},
  email:{senderName:null,senderEmail:'bestellung@grill.invalid',replyToEmail:null,brandName:'Grill',restaurantEmail:null,emailDomain:'grill.invalid',domainStatus:'verified',ordersLocalPart:null}};
 const r=fn.renderCustomerMail(p);
 assert.equal(r.ok,true,JSON.stringify(r));
 assert.match(r.mail.text,/^2× Köfte Menü – 28,00\s€\n   · Köfte Classic \(Knoblauch, Käse\)\n/);
 assert.match(r.mail.html,/<span class="km-muted"[^>]*>· Salat<\/span>/,'the summary block lists the components');
});

test('a payload without options (older e-mails, other lines) renders as before',()=>{
 assert.equal(fn.itemLines([{name:'Cola',quantity:2,lineTotalCents:500}],'EUR'),'2× Cola – 5,00 €');
 assert.equal(fn.itemLines([{name:'X',quantity:1,lineTotalCents:100,options:[{id:'o',name:'Ketchup',parent_id:'missing'}]}],'EUR'),'1× X – 1,00 €');
});
