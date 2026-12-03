// Receipt lines (src/receipt.ts, docs/BELEGE_KASSE.md "Belegzeilen"): products, options, menus as header line plus
// components with their share and own rate (M1), loyalty rewards at 0 €, the delivery fee split per rate like the VAT
// breakdown, discounts (promotions, coupons, customer credit) taken off per rate like the VAT breakdown, and refusals
// instead of wrong taxes. The orders mirror what create_public_order_v1 writes; the discounted orders' line shares and
// VAT breakdowns are the answers of public.cart_promotions / cart_credit and cart_vat_breakdown. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const r=await load('receipt.ts');
const v=await load('vat.ts');
const K='11111111-1111-4111-8111-111111111111',P='22222222-2222-4222-8222-222222222222',C='33333333-3333-4333-8333-333333333333',
 M='44444444-4444-4444-8444-444444444444',CH='55555555-5555-4555-8555-555555555555';
const item=(over)=>({productId:K,name:'Köfte Classic',quantity:1,unitPriceCents:750,lineTotalCents:750,taxRate:'7.00',options:[],isMenu:false,isReward:false,...over});
const order=(items,over={})=>{
 const total=items.reduce((s,i)=>s+i.lineTotalCents,0)+(over.deliveryFeeCents??0);
 return {items,deliveryFeeCents:0,discountCents:0,totalCents:total,...over};
};
const simple=lines=>lines.map(l=>[l.kind,l.name,l.quantity,l.unitCents,l.taxRate,l.discountCents]);

test('a product with options: one line per product and per paid option, own rates; a free option is no line',()=>{
 const lines=r.receiptLines(order([item({quantity:2,unitPriceCents:900,lineTotalCents:1800,options:[
  {id:'o1',name:'Cheddar',price_delta_cents:100,tax_rate:19,product_id:CH},
  {id:'o2',name:'Extra scharf',price_delta_cents:50,tax_rate:7},
  {id:'o3',name:'Knoblauch',price_delta_cents:0,tax_rate:7}]})]));
 assert.deepEqual(simple(lines),[
  ['product','Köfte Classic',2,750,7,0],['option','Cheddar',2,100,19,0],['option','Extra scharf',2,50,7,0]]);
 assert.equal(lines[0].productId,K);
 assert.equal(lines[1].productId,CH);
 assert.equal(lines[2].productId,null);
});

test('free options (preselected standard ingredients) are no 0,00 lines; total and VAT split stay the same',()=>{
 // Captain's word 11.11.2026: options nobody chose stood on the receipt as 0,00. Köfte Classic 7,50 € with its free
 // standard ingredients Tomate, Salat, Zwiebeln (some with a linked product at 19 %) and a paid Cheddar +1,00 € (19 %).
 const vat={rates:[{rate:7,grossCents:1500,netCents:1402,vatCents:98},{rate:19,grossCents:200,netCents:168,vatCents:32}],grossCents:1700,netCents:1570,vatCents:130};
 const lines=r.receiptLines(order([item({quantity:2,unitPriceCents:850,lineTotalCents:1700,options:[
  {id:'t',name:'Tomate',price_delta_cents:0,tax_rate:7},
  {id:'s',name:'Salat',price_delta_cents:0,tax_rate:19,product_id:P},
  {id:'c',name:'Cheddar',price_delta_cents:100,tax_rate:19,product_id:CH},
  {id:'z',name:'Zwiebeln',price_delta_cents:0}]})],{vat}));
 assert.deepEqual(simple(lines),[['product','Köfte Classic',2,750,7,0],['option','Cheddar',2,100,19,0]]);
 assert.ok(lines.every(l=>l.unitCents>0));
 assert.equal(lines.reduce((s,l)=>s+l.unitCents*l.quantity-l.discountCents,0),1700);
 assert.deepEqual(r.receiptGrossByRate(lines),[{rate:7,grossCents:1500},{rate:19,grossCents:200}]);
 // Only free options: just the product line.
 assert.deepEqual(simple(r.receiptLines(order([item({options:[{id:'t',name:'Tomate',price_delta_cents:0},{id:'k',name:'Ketchup',price_delta_cents:0,tax_rate:19}]})]))),
  [['product','Köfte Classic',1,750,7,0]]);
 // Inside a menu: a component's free options are no lines either, its paid ones keep their price; components stay.
 const menu=r.receiptLines(order([item({productId:M,name:'Köfte Menü',unitPriceCents:1250,lineTotalCents:1250,isMenu:true,options:[
  {id:'s1',name:'Köfte Classic',product_id:K,price_delta_cents:0,included_cents:639,tax_rate:7},
  {id:'t1',name:'Tomate',parent_id:'s1',price_delta_cents:0,tax_rate:7},
  {id:'k1',name:'Käse',parent_id:'s1',price_delta_cents:100,tax_rate:7},
  {id:'s2',name:'Pommes',product_id:P,price_delta_cents:0,included_cents:298,tax_rate:7},
  {id:'m2',name:'Mayo',parent_id:'s2',price_delta_cents:0,tax_rate:19},
  {id:'s3',name:'Cola 0,33 l',product_id:C,price_delta_cents:0,included_cents:213,tax_rate:19}]})],
  {vat:{rates:[{rate:7,grossCents:1037,netCents:969,vatCents:68},{rate:19,grossCents:213,netCents:179,vatCents:34}],grossCents:1250,netCents:1148,vatCents:102}}));
 assert.deepEqual(simple(menu),[
  ['menu','Köfte Menü',1,0,7,0],['component','Köfte Classic',1,639,7,0],['option','Käse',1,100,7,0],
  ['component','Pommes',1,298,7,0],['component','Cola 0,33 l',1,213,19,0]]);
 // A discount on a line with free options lands on the paid lines only, exactly as before.
 const discounted=r.receiptLines(order([item({quantity:2,unitPriceCents:850,lineTotalCents:1700,discountCents:170,options:[
  {id:'t',name:'Tomate',price_delta_cents:0,tax_rate:7},{id:'c',name:'Cheddar',price_delta_cents:100,tax_rate:19,product_id:CH}]})],
  {totalCents:1530,discountCents:170,vat:{rates:[{rate:7,grossCents:1350,netCents:1262,vatCents:88},{rate:19,grossCents:180,netCents:151,vatCents:29}],grossCents:1530,netCents:1413,vatCents:117}}));
 assert.deepEqual(simple(discounted),[['product','Köfte Classic',2,750,7,150],['option','Cheddar',2,100,19,20]]);
});

test('menu (M1): header line at 0 €, components at their share of the menu price with their own rate, then their options',()=>{
 // docs/MENUES.md: Köfte Menü 11,50 € = Köfte 6,39 / Pommes 2,98 / Cola 2,13, plus Käse +1,00 on the Köfte.
 const menu=item({productId:M,name:'Köfte Menü',unitPriceCents:1250,lineTotalCents:1250,isMenu:true,options:[
  {id:'s1',name:'Köfte Classic',product_id:K,price_delta_cents:0,included_cents:639,tax_rate:7},
  {id:'k1',name:'Käse',parent_id:'s1',price_delta_cents:100,tax_rate:7},
  {id:'s2',name:'Pommes',product_id:P,price_delta_cents:0,included_cents:298,tax_rate:7},
  {id:'s3',name:'Cola 0,33 l',product_id:C,price_delta_cents:0,included_cents:213,tax_rate:19}]});
 const lines=r.receiptLines(order([menu]));
 assert.deepEqual(simple(lines),[
  ['menu','Köfte Menü',1,0,7,0],['component','Köfte Classic',1,639,7,0],['option','Käse',1,100,7,0],
  ['component','Pommes',1,298,7,0],['component','Cola 0,33 l',1,213,19,0]]);
 assert.deepEqual(lines.map(l=>l.productId),[M,K,null,P,C]);
 assert.deepEqual(r.receiptGrossByRate(lines),[{rate:7,grossCents:1037},{rate:19,grossCents:213}]);
});

test('menu: a slot surcharge belongs to its product; two menus multiply every line',()=>{
 // docs/MENUES.md: Salat +1,00 with weight 3,00 -> 6,64 / 2,65 (+1,00) / 2,21.
 const menu=item({productId:M,name:'Köfte Menü',quantity:2,unitPriceCents:1250,lineTotalCents:2500,isMenu:true,options:[
  {id:'s1',name:'Köfte Classic',product_id:K,price_delta_cents:0,included_cents:664,tax_rate:7},
  {id:'s2',name:'Salat',product_id:P,price_delta_cents:100,included_cents:265,tax_rate:7},
  {id:'s3',name:'Cola',product_id:C,price_delta_cents:0,included_cents:221,tax_rate:19}]});
 const lines=r.receiptLines(order([menu]));
 assert.deepEqual(simple(lines),[['menu','Köfte Menü',2,0,7,0],['component','Köfte Classic',2,664,7,0],['component','Salat',2,365,7,0],['component','Cola',2,221,19,0]]);
});

test('a loyalty reward is a 0 € line marked as reward; its paid options still count',()=>{
 const lines=r.receiptLines(order([item({unitPriceCents:100,lineTotalCents:100,isReward:true,options:[{id:'o',name:'Käse',price_delta_cents:100,tax_rate:7}]})]));
 assert.deepEqual(simple(lines),[['reward','Köfte Classic (Prämie)',1,0,7,0],['option','Käse',1,100,7,0]]);
 const menu=r.receiptLines(order([item({productId:M,name:'Köfte Menü',unitPriceCents:0,lineTotalCents:0,isMenu:true,isReward:true,options:[
  {id:'s1',name:'Köfte Classic',product_id:K,price_delta_cents:0,included_cents:0,tax_rate:7}]})]));
 assert.deepEqual(simple(menu),[['menu','Köfte Menü (Prämie)',1,0,7,0],['component','Köfte Classic',1,0,7,0]]);
});

test('delivery fee: one line per rate, split exactly like the VAT breakdown (docs/MWST_AUSWEIS.md example)',()=>{
 const items=[item({quantity:2,unitPriceCents:900,lineTotalCents:1800,options:[{id:'a',name:'Cheddar',price_delta_cents:100,tax_rate:19},{id:'b',name:'Extra scharf',price_delta_cents:50}]}),
  item({productId:C,name:'Cola',unitPriceCents:250,lineTotalCents:250,taxRate:19})];
 const o=order(items,{deliveryFeeCents:250});
 o.vat=v.vatBreakdown([{rate:7,grossCents:1500},{rate:19,grossCents:200},{rate:7,grossCents:100},{rate:19,grossCents:250}],250);
 const lines=r.receiptLines(o);
 assert.deepEqual(simple(lines.filter(l=>l.kind==='delivery')),[['delivery','Liefergebühr (7 %)',1,195,7,0],['delivery','Liefergebühr (19 %)',1,55,19,0]]);
 assert.deepEqual(r.receiptGrossByRate(lines),[{rate:7,grossCents:1795},{rate:19,grossCents:505}]);
 const single=r.receiptLines(order([item({})],{deliveryFeeCents:250}));
 assert.deepEqual(simple(single.filter(l=>l.kind==='delivery')),[['delivery','Liefergebühr',1,250,7,0]]);
 // Only free rewards: the whole fee goes to the highest rate of the order.
 const rewards=r.receiptLines(order([item({unitPriceCents:0,lineTotalCents:0,isReward:true}),item({productId:C,name:'Cola',unitPriceCents:0,lineTotalCents:0,taxRate:19,isReward:true})],{deliveryFeeCents:300}));
 assert.deepEqual(simple(rewards.filter(l=>l.kind==='delivery')),[['delivery','Liefergebühr',1,300,19,0]]);
});

test('the delivery split is the VAT breakdown\'s split for every shared case',async()=>{
 const {readFileSync}=await import('node:fs');
 const cases=JSON.parse(readFileSync(new URL('../../../supabase/tests/vat_display/cases.json',import.meta.url),'utf8')).filter(c=>c.expected&&c.deliveryFeeCents>0&&c.parts.every(p=>p.grossCents>=0));
 assert.ok(cases.length>0);
 for(const c of cases){
  const shares=v.deliveryFeeShares(c.parts,c.deliveryFeeCents);
  const goods=new Map();for(const p of c.parts)goods.set(p.rate,(goods.get(p.rate)??0)+p.grossCents);
  for(const rate of c.expected.rates)assert.equal((goods.get(rate.rate)??0)+(shares.find(s=>s.rate===rate.rate)?.cents??0),rate.grossCents,c.name);
 }
});

test('a negative option surcharge is listed at 0 € and taken off its product line',()=>{
 const lines=r.receiptLines(order([item({quantity:2,unitPriceCents:650,lineTotalCents:1300,options:[{id:'o',name:'Ohne Brot',price_delta_cents:-100,tax_rate:7}]})]));
 assert.deepEqual(simple(lines),[['product','Köfte Classic',2,750,7,200],['option','Ohne Brot',2,0,7,0]]);
 assert.throws(()=>r.receiptLines(order([item({unitPriceCents:650,lineTotalCents:650,options:[{id:'o',name:'Ohne Cola',price_delta_cents:-100,tax_rate:19}]})])),{code:'negative_option'});
});

// Discounts. A mixed cart: 2 × Köfte Classic 7,50 € (7 %) with Cheddar +1,00 € (19 %), a Cola 2,50 € (19 %), delivery
// 2,50 €. Each order line carries its share of the discounts (order_items.discount_cents); orders.discount_cents adds
// the delivery discount. Every VAT breakdown below is public.cart_vat_breakdown's answer for the same order.
const mixed=(koefteOff,colaOff)=>[item({quantity:2,unitPriceCents:850,lineTotalCents:1700,discountCents:koefteOff,options:[{id:'o1',name:'Cheddar',price_delta_cents:100,tax_rate:19,product_id:CH}]}),
 item({productId:C,name:'Cola',unitPriceCents:250,lineTotalCents:250,taxRate:19,discountCents:colaOff})];
const vatOf=(rates)=>({rates:rates.map(([rate,grossCents,netCents,vatCents])=>({rate,grossCents,netCents,vatCents})),
 grossCents:rates.reduce((s,x)=>s+x[1],0),netCents:rates.reduce((s,x)=>s+x[2],0),vatCents:rates.reduce((s,x)=>s+x[3],0)});
const discounted=(items,{fee=0,discount,vat})=>({items,deliveryFeeCents:fee,discountCents:discount,
 totalCents:items.reduce((s,i)=>s+i.lineTotalCents,0)+fee-discount,vat});
const paidTotal=lines=>lines.reduce((s,l)=>s+l.unitCents*l.quantity-l.discountCents,0);

test('percentage promotion on a mixed 7/19 cart: each line keeps its price, its share is split per rate like the VAT breakdown',()=>{
 // 10 % on the goods: the Köfte line carries 1,70 €, the Cola 0,25 €.
 const o=discounted(mixed(170,25),{fee:250,discount:195,vat:vatOf([[7,1542,1441,101],[19,463,389,74]])});
 const lines=r.receiptLines(o);
 assert.deepEqual(simple(lines),[
  ['product','Köfte Classic',2,750,7,150],['option','Cheddar',2,100,19,20],['product','Cola',1,250,19,25],
  ['delivery','Liefergebühr (7 %)',1,192,7,0],['delivery','Liefergebühr (19 %)',1,58,19,0]]);
 assert.deepEqual(r.receiptGrossByRate(lines),o.vat.rates.map(x=>({rate:x.rate,grossCents:x.grossCents})));
 assert.equal(paidTotal(lines),2005);
});

test('fixed-amount coupon: 5,00 € shared over the lines, a line\'s share split over its rates by largest remainder',()=>{
 // bundle_shares(500, [1700, 250]) = [436, 64]; the Köfte line's 4,36 € -> 0,51 € at 19 %, 3,85 € at 7 %.
 const o=discounted(mixed(436,64),{discount:500,vat:vatOf([[7,1115,1042,73],[19,335,282,53]])});
 const lines=r.receiptLines(o);
 assert.deepEqual(simple(lines),[['product','Köfte Classic',2,750,7,385],['option','Cheddar',2,100,19,51],['product','Cola',1,250,19,64]]);
 assert.deepEqual(r.receiptGrossByRate(lines),[{rate:7,grossCents:1115},{rate:19,grossCents:335}]);
 assert.equal(paidTotal(lines),1450);
});

test('customer credit: a price reduction on the lines and the delivery fee, the receipt costs what the customer paid',()=>{
 // cart_credit(1000, [1700, 250], 250): lines 7,73 € / 1,14 €, delivery 1,13 €. The delivery lines cost their share of
 // the fee the customer paid (1,37 €: 1,05 € / 0,32 €) plus their share of the delivery discount.
 const o=discounted(mixed(773,114),{fee:250,discount:1000,vat:vatOf([[7,923,863,60],[19,277,233,44]])});
 const lines=r.receiptLines(o);
 assert.deepEqual(simple(lines),[
  ['product','Köfte Classic',2,750,7,682],['option','Cheddar',2,100,19,91],['product','Cola',1,250,19,114],
  ['delivery','Liefergebühr (7 %)',1,192,7,87],['delivery','Liefergebühr (19 %)',1,58,19,26]]);
 assert.deepEqual(r.receiptGrossByRate(lines),[{rate:7,grossCents:923},{rate:19,grossCents:277}]);
 assert.equal(paidTotal(lines),1200);
 // Credit for everything: every line at 0 €, the receipt still lists what was sold; with no goods amount left the
 // delivery fee goes to the highest rate, as in the VAT breakdown.
 const all=r.receiptLines(discounted(mixed(1700,250),{fee:250,discount:2200,vat:vatOf([])}));
 assert.ok(all.every(l=>l.unitCents*l.quantity===l.discountCents));
 assert.deepEqual(simple(all.filter(l=>l.kind==='delivery')),[['delivery','Liefergebühr',1,250,19,250]]);
});

test('discount on a menu: split over the rates of its components, then over the lines of a rate',()=>{
 // Köfte Menü 12,50 € with 20 % off (2,50 €): 0,43 € at 19 % (Cola), 2,07 € at 7 % over Köfte, Käse and Pommes.
 const menu=item({productId:M,name:'Köfte Menü',unitPriceCents:1250,lineTotalCents:1250,isMenu:true,discountCents:250,options:[
  {id:'s1',name:'Köfte Classic',product_id:K,price_delta_cents:0,included_cents:639,tax_rate:7},
  {id:'k1',name:'Käse',parent_id:'s1',price_delta_cents:100,tax_rate:7},
  {id:'s2',name:'Pommes',product_id:P,price_delta_cents:0,included_cents:298,tax_rate:7},
  {id:'s3',name:'Cola 0,33 l',product_id:C,price_delta_cents:0,included_cents:213,tax_rate:19}]});
 const o=discounted([menu],{fee:250,discount:250,vat:vatOf([[7,1037,969,68],[19,213,179,34]])});
 const lines=r.receiptLines(o);
 assert.deepEqual(simple(lines),[
  ['menu','Köfte Menü',1,0,7,0],['component','Köfte Classic',1,639,7,128],['option','Käse',1,100,7,20],
  ['component','Pommes',1,298,7,59],['component','Cola 0,33 l',1,213,19,43],
  ['delivery','Liefergebühr (7 %)',1,207,7,0],['delivery','Liefergebühr (19 %)',1,43,19,0]]);
 assert.deepEqual(r.receiptGrossByRate(lines),[{rate:7,grossCents:1037},{rate:19,grossCents:213}]);
 assert.equal(paidTotal(lines),1250);
});

test('free items: a loyalty reward stays a 0 € line, a free product of a promotion is its price less a discount to 0 €, free delivery',()=>{
 // Loyalty reward Köfte (0 €), a Cola free by promotion (2,50 € off its line), free delivery (2,50 €).
 const items=[item({unitPriceCents:0,lineTotalCents:0,isReward:true,discountCents:0}),item({productId:C,name:'Cola',unitPriceCents:250,lineTotalCents:250,taxRate:19,discountCents:250}),
  item({productId:P,name:'Pommes',unitPriceCents:350,lineTotalCents:350,discountCents:0})];
 const o=discounted(items,{fee:250,discount:500,vat:vatOf([[7,350,327,23]])});
 const lines=r.receiptLines(o);
 assert.deepEqual(simple(lines),[['reward','Köfte Classic (Prämie)',1,0,7,0],['product','Cola',1,250,19,250],['product','Pommes',1,350,7,0],
  ['delivery','Liefergebühr',1,250,7,250]]);
 assert.deepEqual(r.receiptGrossByRate(lines),[{rate:7,grossCents:350}]);
 assert.equal(paidTotal(lines),350);
 // A negative option and a discount on the same line add up.
 const minus=r.receiptLines(discounted([item({quantity:2,unitPriceCents:650,lineTotalCents:1300,discountCents:130,options:[{id:'o',name:'Ohne Brot',price_delta_cents:-100,tax_rate:7}]})],
  {discount:130,vat:vatOf([[7,1170,1093,77]])}));
 assert.deepEqual(simple(minus),[['product','Köfte Classic',2,750,7,330],['option','Ohne Brot',2,0,7,0]]);
});

test('discounts that do not add up are refused',()=>{
 const vat=vatOf([[7,1542,1441,101],[19,463,389,74]]);
 // A line's share above its amount, below 0 or not whole cents.
 assert.throws(()=>r.receiptLines(discounted(mixed(1701,0),{discount:1701,vat})),{code:'invalid_item'});
 assert.throws(()=>r.receiptLines(discounted(mixed(-1,0),{discount:0,vat})),{code:'invalid_item'});
 assert.throws(()=>r.receiptLines(discounted(mixed(1.5,0),{discount:2,vat})),{code:'invalid_item'});
 // The lines carry more than the order's discount, or the rest is more than the delivery fee.
 assert.throws(()=>r.receiptLines(discounted(mixed(170,25),{fee:250,discount:100,vat})),{code:'total_mismatch'});
 assert.throws(()=>r.receiptLines(discounted(mixed(170,25),{fee:250,discount:500,vat})),{code:'total_mismatch'});
 // Without the order's VAT breakdown, or without the lines' shares, a discounted receipt is not booked.
 assert.throws(()=>r.receiptLines(discounted(mixed(170,25),{fee:250,discount:195,vat:null})),{code:'vat_mismatch'});
 assert.throws(()=>r.receiptLines(discounted(mixed(undefined,undefined),{fee:250,discount:250,vat:vatOf([[7,1500,1402,98],[19,450,378,72]])})),{code:'invalid_item'});
 // The lines' shares split differently from the VAT breakdown.
 assert.throws(()=>r.receiptLines(discounted(mixed(195,0),{fee:250,discount:195,vat})),{code:'vat_mismatch'});
});

test('refused instead of a wrong receipt: missing rate, totals and VAT that do not add up, broken lines',()=>{
 assert.throws(()=>r.receiptLines(order([item({taxRate:null})])),{code:'missing_rate'});
 assert.throws(()=>r.receiptLines({...order([item({})]),totalCents:751}),{code:'total_mismatch'});
 const o=order([item({})]);o.vat={rates:[{rate:19,grossCents:750,netCents:630,vatCents:120}],grossCents:750,netCents:630,vatCents:120};
 assert.throws(()=>r.receiptLines(o),{code:'vat_mismatch'});
 assert.throws(()=>r.receiptLines(order([item({lineTotalCents:700})])),{code:'invalid_item'});
 assert.throws(()=>r.receiptLines(order([])),{code:'invalid_item'});
 assert.throws(()=>r.receiptLines(order([item({options:[{id:'o',name:'X',price_delta_cents:1.5}]})])),{code:'invalid_item'});
 // An option of a component that is not in the menu.
 assert.throws(()=>r.receiptLines(order([item({isMenu:true,options:[{id:'s1',name:'Köfte',included_cents:750},{id:'x',name:'Käse',parent_id:'nope',price_delta_cents:0}]})])),{code:'invalid_item'});
 for(const code of ['invalid_item','missing_rate','negative_option','total_mismatch','vat_mismatch'])assert.ok(r.RECEIPT_ERROR_MESSAGES[code]);
});

// Pfand (docs/PFAND.md, migration 202611032301): its own line after the order line, 19 %, no article, never discounted,
// not part of the delivery split. The VAT breakdowns are what public.cart_vat_breakdown gives for these orders.
test('deposit: its own "Pfand" line at 19 % after its order line, quantity of the line, no article',()=>{
 const cola=item({productId:C,name:'Cola 0,33 l',quantity:2,unitPriceCents:250,lineTotalCents:500,taxRate:19,depositCents:25});
 const lines=r.receiptLines(order([item(),cola],{totalCents:750+500+50,
  vat:{rates:[{rate:7,grossCents:750,netCents:701,vatCents:49},{rate:19,grossCents:550,netCents:462,vatCents:88}],grossCents:1300,netCents:1163,vatCents:137}}));
 assert.deepEqual(simple(lines),[['product','Köfte Classic',1,750,7,0],['product','Cola 0,33 l',2,250,19,0],['deposit','Pfand',2,25,19,0]]);
 assert.equal(lines[2].productId,null);
 assert.deepEqual(r.receiptGrossByRate(lines),[{rate:7,grossCents:750},{rate:19,grossCents:550}]);
});

test('deposit with a discount and a delivery fee: the discount and the fee split only over the goods',()=>{
 // 10 % on the goods (Köfte 7,50 → 0,75; Ayran 7 % 2,50 → 0,25), delivery 2,50 split 7,50 : 2,50 over 7 %; Ayran
 // carries 0,25 € Pfand at 19 %.
 const ayran=item({productId:C,name:'Ayran',unitPriceCents:250,lineTotalCents:250,taxRate:7,depositCents:25,discountCents:25});
 const lines=r.receiptLines(order([item({discountCents:75}),ayran],{deliveryFeeCents:250,discountCents:100,totalCents:1000-100+250+25,
  vat:{rates:[{rate:7,grossCents:1150,netCents:1075,vatCents:75},{rate:19,grossCents:25,netCents:21,vatCents:4}],grossCents:1175,netCents:1096,vatCents:79}}));
 assert.deepEqual(simple(lines),[['product','Köfte Classic',1,750,7,75],['product','Ayran',1,250,7,25],['deposit','Pfand',1,25,19,0],['delivery','Liefergebühr',1,250,7,0]]);
});

test('deposit: a loyalty reward keeps its deposit; a deposit that does not add up is refused',()=>{
 const reward=item({productId:C,name:'Cola 0,33 l',unitPriceCents:0,lineTotalCents:0,taxRate:19,depositCents:25,isReward:true});
 assert.deepEqual(simple(r.receiptLines(order([reward],{totalCents:25}))),[['reward','Cola 0,33 l (Prämie)',1,0,19,0],['deposit','Pfand',1,25,19,0]]);
 assert.throws(()=>r.receiptLines(order([reward],{totalCents:0})),{code:'total_mismatch'});
 assert.throws(()=>r.receiptLines(order([item({depositCents:-5})],{totalCents:745})),{code:'invalid_item'});
 assert.throws(()=>r.receiptLines(order([item({depositCents:2.5})])),{code:'invalid_item'});
});
