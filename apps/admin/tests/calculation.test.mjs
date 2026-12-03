// Sortiment → Kalkulation (src/calculationModel.ts, src/CalculationTable.tsx, docs/KALKULATION.md): net price, food
// cost (own, purchase price, sum of a menu's standard choice), packaging, average payment fee, contribution margin I and
// target; menus in the fixed and both sum modes; the product form's cost payload; the loader and the save calls with a
// mocked client; the table as rendered; the tab only for owners and admins. The figures of the products follow the scout
// report's synthetic example (Köfte im Brot, Softdrink, Menü XXL). The RPCs themselves: supabase/tests/product_costs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const m=await loadModule('../src/calculationModel.ts');
const {CalculationTable}=await loadModule('../src/CalculationTable.tsx');
const {assortmentTabs}=await loadModule('../src/assortmentModel.ts');
const {isManager}=await loadModule('../src/roleModel.ts');
const {createElement:h}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');

const product=(id,name,gross,tax_rate,more={})=>({id,name,category_id:'cat',price_cents:gross,selling_price_gross_cents:gross,tax_rate,sort_order:0,
 purchase_price_net_cents:null,food_cost_net_cents:null,packaging_cost_net_cents:null,...more});
const slot=(id,name,sort_order,more={})=>({id,name,description:null,min_selections:1,max_selections:1,is_required:true,is_active:true,sort_order,free_selection_count:0,
 charge_additional_from_product:true,show_images:true,show_descriptions:false,source_category_id:null,kind:'bundle_slot',...more});
const item=(id,group_id,linked_product_id,sort_order,more={})=>({id,group_id,name:linked_product_id,linked_product_id,price_delta_cents:0,price_override_cents:null,
 max_quantity:1,default_selected:false,is_active:true,sort_order,...more});
const link=(group_id,product_id,sort_order)=>({group_id,product_id,sort_order});

const PRODUCTS=[
 product('brot','Köfte im Brot',750,7,{food_cost_net_cents:220,packaging_cost_net_cents:20,sort_order:1}),
 product('soft','Softdrink 0,33 l',250,19,{purchase_price_net_cents:70,sort_order:2}),
 product('teller','Teller XXL',1450,7,{food_cost_net_cents:410,packaging_cost_net_cents:45,sort_order:3}),
 product('pommes','Pommes',350,7,{food_cost_net_cents:60,packaging_cost_net_cents:15,sort_order:4}),
 product('drink05','Getränk 0,5 l',320,'19.00',{purchase_price_net_cents:90,sort_order:5}),
 product('salat','Salat',400,7,{food_cost_net_cents:80,packaging_cost_net_cents:10,sort_order:6}),
 product('neu','Neues Produkt',500,7,{sort_order:7}),
 product('xxl','Menü XXL',1690,7,{sort_order:8}),
];
const MENUS=[{product_id:'xxl',pricing_mode:'fixed_plus_surcharges',pricing_percent:null,pricing_amount_cents:null}];
const SLOTS=[slot('s-main','Hauptgericht',1),slot('s-side','Beilage',2),slot('s-drink','Getränk',3),slot('s-extra','Extras',4,{is_required:false,min_selections:0,max_selections:3})];
const LINKS=[link('s-main','xxl',0),link('s-side','xxl',1),link('s-drink','xxl',2),link('s-extra','xxl',3)];
const ITEMS=[item('i-teller','s-main','teller',1),item('i-pommes','s-side','pommes',1),item('i-salat','s-side','salat',2,{price_override_cents:100}),
 item('i-soft','s-drink','soft',2),item('i-drink','s-drink','drink05',1),item('i-brot','s-extra','brot',1,{price_override_cents:300})];
const input=(over={})=>({products:PRODUCTS,menus:MENUS,slots:SLOTS,slotLinks:LINKS,slotItems:ITEMS,settings:m.DEFAULT_SETTINGS,...over});
const rowOf=(rows,id)=>rows.find(r=>r.productId===id);

test('a product: net price from the gross price at its rate, own food cost or else the purchase price, packaging, margin I',()=>{
 const rows=m.calculationRows(input());
 const brot=rowOf(rows,'brot');
 assert.deepEqual([brot.grossCents,brot.netCents,brot.foodCents,brot.foodSource,brot.packagingCents,brot.feeCents,brot.marginCents],[750,701,220,'own',20,0,461]);
 assert.equal(brot.marginPercent.toFixed(1),'65.8');
 assert.equal(brot.status,'no_target');
 const soft=rowOf(rows,'soft');
 assert.deepEqual([soft.netCents,soft.foodCents,soft.foodSource,soft.packagingCents,soft.marginCents],[210,70,'purchase',0,140]);
 assert.equal(soft.marginPercent.toFixed(1),'66.7');
 // An own food cost wins over the purchase price, also when it is 0.
 assert.equal(rowOf(m.calculationRows(input({products:PRODUCTS.map(p=>p.id==='soft'?{...p,food_cost_net_cents:0}:p)})),'soft').foodCents,0);
 const neu=rowOf(rows,'neu');
 assert.deepEqual([neu.foodCents,neu.foodSource,neu.marginCents,neu.marginPercent,neu.status,neu.missing],[null,'missing',null,null,'incomplete',['Neues Produkt']]);
 assert.deepEqual(rows.map(r=>r.productId),['brot','soft','teller','pommes','drink05','salat','neu','xxl'],'catalog order');
});

test('payment fee and target: the fee is a share of the gross price and lowers the margin; the target decides the status',()=>{
 const rows=m.calculationRows(input({settings:{paymentFeePercent:1.5,targetMarginPercent:65}}));
 const brot=rowOf(rows,'brot');
 assert.deepEqual([brot.feeCents,brot.marginCents,brot.targetPercent],[11,450,65]);
 assert.equal(brot.status,'below','64.2 % is below 65 %');
 // Softdrink: fee 3,75 ct → 4 ct, (210 - 70 - 4) / 210 = 64,8 %.
 assert.deepEqual([rowOf(rows,'soft').feeCents,rowOf(rows,'soft').marginCents,rowOf(rows,'soft').status],[4,136,'below']);
 assert.equal(rowOf(rows,'pommes').status,'ok');
 assert.equal(rowOf(m.calculationRows(input({settings:{paymentFeePercent:1.5,targetMarginPercent:64}})),'brot').status,'ok');
});

test('menu, fixed price: the standard choice (first product per required slot, optional slots only when pre-selected), price shares at each rate, costs of the components',()=>{
 const xxl=rowOf(m.calculationRows(input()),'xxl');
 assert.deepEqual(xxl.components.map(c=>c.productId),['teller','pommes','drink05'],'Getränk 0,5 l comes first in its slot, no extra');
 assert.equal(xxl.pricingMode,'fixed_plus_surcharges');
 // 16,90 € shared by 14,50 / 3,50 / 3,20: 11,56 € and 2,79 € at 7 %, 2,55 € at 19 % → 15,55 € net (scout report 3.3).
 assert.deepEqual([xxl.grossCents,xxl.netCents],[1690,1555]);
 assert.deepEqual([xxl.foodCents,xxl.foodSource,xxl.packagingCents,xxl.marginCents],[560,'components',60,935]);
 assert.equal(xxl.marginPercent.toFixed(1),'60.1');
 // The menu packaging comes on top of the components', an own food cost replaces their sum.
 const own=rowOf(m.calculationRows(input({products:PRODUCTS.map(p=>p.id==='xxl'?{...p,food_cost_net_cents:500,packaging_cost_net_cents:30}:p)})),'xxl');
 assert.deepEqual([own.foodCents,own.foodSource,own.packagingCents,own.marginCents],[500,'own',90,965]);
});

test('menu, fixed price: a pre-selected product with a surcharge is the standard and its surcharge is part of the price',()=>{
 const items=ITEMS.map(i=>i.id==='i-salat'?{...i,default_selected:true}:i.id==='i-brot'?{...i,default_selected:true}:i);
 const xxl=rowOf(m.calculationRows(input({slotItems:items})),'xxl');
 assert.deepEqual(xxl.components.map(c=>[c.productId,c.surchargeCents]),[['teller',0],['salat',100],['drink05',0],['brot',300]]);
 assert.equal(xxl.grossCents,1690+100+300);
 assert.equal(xxl.foodCents,410+80+90+220);
 assert.equal(xxl.packagingCents,45+10+0+20);
});

test('menu, sum minus percent / amount: the sum of the standard products\' single prices minus the discount, surcharges do not apply',()=>{
 const percentMenu=[{...MENUS[0],pricing_mode:'sum_minus_percent',pricing_percent:'10.00'}];
 const items=ITEMS.map(i=>i.id==='i-salat'?{...i,default_selected:true}:i);
 const p=rowOf(m.calculationRows(input({menus:percentMenu,slotItems:items})),'xxl');
 assert.equal(p.pricingMode,'sum_minus_percent');
 // 14,50 + 4,00 + 3,20 = 21,70 € minus 10 % (2,17 €) = 19,53 €; the salad's +1 € surcharge does not count.
 assert.equal(p.grossCents,1953);
 // Shares 13,05 € and 3,60 € at 7 %, 2,88 € at 19 %: 12,1963 + 3,3645 + 2,4202 = 17,98 € net.
 assert.equal(p.netCents,1798);
 assert.deepEqual([p.foodCents,p.packagingCents],[410+80+90,45+10]);
 const amount=rowOf(m.calculationRows(input({menus:[{...MENUS[0],pricing_mode:'sum_minus_amount',pricing_amount_cents:250}]})),'xxl');
 assert.equal(amount.grossCents,1450+350+320-250);
 assert.equal(amount.marginCents,amount.netCents-560-60);
 // Never below 0 €.
 assert.equal(rowOf(m.calculationRows(input({menus:[{...MENUS[0],pricing_mode:'sum_minus_amount',pricing_amount_cents:100000}]})),'xxl').grossCents,0);
});

test('menu: a component without food cost, a required slot without product, a menu without slots',()=>{
 const noCost=rowOf(m.calculationRows(input({products:PRODUCTS.map(p=>p.id==='drink05'?{...p,purchase_price_net_cents:null}:p)})),'xxl');
 assert.deepEqual([noCost.foodCents,noCost.status,noCost.missing],[null,'incomplete',['Getränk 0,5 l']]);
 // An own food cost on the menu replaces missing component costs.
 assert.equal(rowOf(m.calculationRows(input({products:PRODUCTS.map(p=>p.id==='drink05'?{...p,purchase_price_net_cents:null}:p.id==='xxl'?{...p,food_cost_net_cents:600}:p)})),'xxl').status,'no_target');
 const empty=rowOf(m.calculationRows(input({slotItems:ITEMS.filter(i=>i.group_id!=='s-drink')})),'xxl');
 assert.deepEqual(empty.missing,['Getränk: kein Produkt']);
 assert.equal(empty.status,'incomplete');
 // Own food cost must not override an unfilled required slot.
 const emptyOwn=rowOf(m.calculationRows(input({slotItems:ITEMS.filter(i=>i.group_id!=='s-drink'),products:PRODUCTS.map(p=>p.id==='xxl'?{...p,food_cost_net_cents:500}:p)})),'xxl');
 assert.deepEqual([emptyOwn.foodCents,emptyOwn.foodSource,emptyOwn.status,emptyOwn.missing],[500,'own','incomplete',['Getränk: kein Produkt']]);
 assert.equal(m.missingCostsLabel(emptyOwn),'Kosten fehlen: Getränk: kein Produkt');
 assert.equal(m.missingCostsLabel(empty),'Kosten fehlen: Getränk: kein Produkt','slot gap is not “ohne Wareneinsatz”');
 assert.equal(m.missingCostsLabel(noCost),'Ohne Wareneinsatz: Getränk 0,5 l');
 assert.equal(m.missingCostsLabel(rowOf(m.calculationRows(input()),'neu')),'Ohne Wareneinsatz: Neues Produkt');
 const bare=rowOf(m.calculationRows(input({slotLinks:[]})),'xxl');
 assert.deepEqual([bare.components,bare.grossCents,bare.netCents,bare.foodCents,bare.status],[[],1690,1579,null,'incomplete']);
 // Inactive slots and items, other kinds of groups and menus inside a slot do not count.
 const filtered=rowOf(m.calculationRows(input({slots:SLOTS.map(s=>s.id==='s-side'?{...s,is_active:false}:s),slotItems:[...ITEMS.map(i=>i.id==='i-drink'?{...i,is_active:false}:i),item('i-menu','s-main','xxl',0)]})),'xxl');
 assert.deepEqual(filtered.components.map(c=>c.productId),['teller','soft']);
});

test('menu: a slot with several picks takes up to each product\'s maximum quantity until its minimum is reached',()=>{
 const slots=[...SLOTS.filter(s=>s.id!=='s-side'),slot('s-side','Beilagen',2,{min_selections:3,max_selections:3})];
 const items=ITEMS.map(i=>i.id==='i-pommes'?{...i,max_quantity:2}:i);
 const xxl=rowOf(m.calculationRows(input({slots,slotItems:items})),'xxl');
 assert.deepEqual(xxl.components.map(c=>c.productId),['teller','pommes','pommes','salat','drink05']);
 assert.equal(xxl.foodCents,410+60+60+80+90);
});

test('summary: products, without food cost, below target',()=>{
 assert.deepEqual(m.calculationSummary(m.calculationRows(input({settings:{paymentFeePercent:0,targetMarginPercent:65}}))),{total:8,incomplete:1,below:1});
});

test('product form: euro texts to the set_product_costs_v1 payload, empty = null, invalid refused in German; change detection',()=>{
 assert.deepEqual(m.costsPayload('2,20','0.2'),{ok:true,payload:{foodCostNetCents:220,packagingCostNetCents:20}});
 assert.deepEqual(m.costsPayload('',' '),{ok:true,payload:{foodCostNetCents:null,packagingCostNetCents:null}});
 assert.deepEqual(m.costsPayload('0','0,00'),{ok:true,payload:{foodCostNetCents:0,packagingCostNetCents:0}});
 for(const bad of [['-1',''],['abc',''],['','1,234'],['12345','']])assert.match(m.costsPayload(...bad).error,/Betrag in Euro/,bad.join('|'));
 assert.equal(m.costText(220),'2,20');
 assert.equal(m.costText(null),'');
 assert.equal(m.costsChanged(undefined,{foodCostNetCents:null,packagingCostNetCents:null}),false);
 assert.equal(m.costsChanged({food_cost_net_cents:220,packaging_cost_net_cents:null},{foodCostNetCents:220,packagingCostNetCents:null}),false);
 assert.equal(m.costsChanged({food_cost_net_cents:220,packaging_cost_net_cents:null},{foodCostNetCents:220,packagingCostNetCents:0}),true);
 // Wipe guard: empty form vs stored row would clear; skip until product_cost_fields_v1 succeeded for the manager.
 const clear={foodCostNetCents:null,packagingCostNetCents:null};
 const stored={food_cost_net_cents:220,packaging_cost_net_cents:20};
 assert.equal(m.costsChanged(stored,clear),true);
 assert.equal(m.shouldSaveCosts(false,stored,clear),false);
 assert.equal(m.shouldSaveCosts(true,stored,clear),true);
 assert.equal(m.shouldSaveCosts(true,stored,{foodCostNetCents:220,packagingCostNetCents:20}),false);
});

test('settings: percent texts to the set_calculation_settings_v1 payload; the row as read, defaults without one',()=>{
 assert.deepEqual(m.settingsPayload('1,25','65'),{ok:true,payload:{paymentFeePercent:1.25,targetMarginPercent:65}});
 assert.deepEqual(m.settingsPayload('',''),{ok:true,payload:{paymentFeePercent:0,targetMarginPercent:null}});
 assert.match(m.settingsPayload('21','').error,/Zahlungsgebühr/);
 assert.match(m.settingsPayload('1,234','').error,/Zahlungsgebühr/);
 assert.match(m.settingsPayload('1','101').error,/Ziel/);
 assert.deepEqual(m.settingsFrom(null),{paymentFeePercent:0,targetMarginPercent:null});
 assert.deepEqual(m.settingsFrom({payment_fee_percent:'1.50',target_margin_percent:'65.00'}),{paymentFeePercent:1.5,targetMarginPercent:65});
 assert.equal(m.percentText(1.5),'1,5');
 assert.equal(m.percentText(null),'');
 assert.equal(m.percent(65.83),'65,8 %');
 assert.equal(m.percent(null),'–');
});

// A Supabase stub: every query builder call is recorded, the answer comes from answers[table or rpc name].
function stub(answers){
 const calls=[];
 const builder=(name,chain)=>{const b={select:c=>{chain.push(['select',c]);return b},eq:(k,v)=>{chain.push(['eq',k,v]);return b},order:k=>{chain.push(['order',k]);return b},
  maybeSingle:()=>{chain.push(['maybeSingle']);return Promise.resolve(answers[name]??{data:null,error:null})},
  then:(ok,ko)=>Promise.resolve(answers[name]??{data:[],error:null}).then(ok,ko)};return b};
 return {calls,from(t){const chain=[];calls.push(['from',t,chain]);return builder(t,chain)},rpc(n,a){calls.push(['rpc',n,a]);return Promise.resolve(answers[n]??{data:[],error:null})}};
}

test('loader: products with purchase price and costs of the tenant, menus, slots and settings; the first error wins',async()=>{
 const db=stub({products:{data:[{id:'soft',name:'Softdrink',category_id:null,price_cents:250,selling_price_gross_cents:250,tax_rate:19,sort_order:1}],error:null},
  product_internal_fields_v1:{data:[{product_id:'soft',purchase_price_net_cents:70}],error:null},
  product_cost_fields_v1:{data:[{product_id:'soft',food_cost_net_cents:null,packaging_cost_net_cents:5}],error:null},
  tenant_calculation_settings:{data:{payment_fee_percent:'1.20',target_margin_percent:null},error:null}});
 const result=await m.loadCalculation(db,'tenant-a');
 assert.deepEqual(result.input.products,[{id:'soft',name:'Softdrink',category_id:null,price_cents:250,selling_price_gross_cents:250,tax_rate:19,sort_order:1,
  food_cost_net_cents:null,packaging_cost_net_cents:5,purchase_price_net_cents:70}]);
 assert.deepEqual(result.input.settings,{paymentFeePercent:1.2,targetMarginPercent:null});
 assert.deepEqual(db.calls.filter(c=>c[0]==='rpc'),[['rpc','product_internal_fields_v1',{p_tenant_id:'tenant-a'}],['rpc','product_cost_fields_v1',{p_tenant_id:'tenant-a'}]]);
 for(const c of db.calls.filter(c=>c[0]==='from'))assert.deepEqual(c[2].find(x=>x[0]==='eq'),['eq','tenant_id','tenant-a'],c[1]+' is tenant-bound');
 assert.deepEqual(db.calls.find(c=>c[1]==='product_option_groups')[2].filter(x=>x[0]==='eq'),[['eq','tenant_id','tenant-a'],['eq','kind','bundle_slot']]);
 assert.deepEqual(await m.loadCalculation(stub({product_cost_fields_v1:{data:null,error:{message:'kaputt'}}}),'tenant-a'),{error:'kaputt'});
});

test('save calls: the audited RPCs with source admin_ui; refusals in German',async()=>{
 const db=stub({});
 assert.equal(await m.saveCosts(db,'tenant-a','p1',{foodCostNetCents:220,packagingCostNetCents:null}),null);
 assert.equal(await m.saveSettings(db,'tenant-a',{paymentFeePercent:1.2,targetMarginPercent:65}),null);
 assert.deepEqual(db.calls,[
  ['rpc','set_product_costs_v1',{p_tenant_id:'tenant-a',p_product_id:'p1',p_costs:{foodCostNetCents:220,packagingCostNetCents:null},p_source:'admin_ui'}],
  ['rpc','set_calculation_settings_v1',{p_tenant_id:'tenant-a',p_settings:{paymentFeePercent:1.2,targetMarginPercent:65},p_source:'admin_ui'}]]);
 assert.match(await m.saveCosts(stub({set_product_costs_v1:{data:null,error:{code:'42501',message:'x'}}}),'t','p',{foodCostNetCents:1,packagingCostNetCents:1}),/nur Inhaber und Admins/);
 assert.match(await m.saveSettings(stub({set_calculation_settings_v1:{data:null,error:{code:'22023',message:'x'}}}),'t',{paymentFeePercent:1,targetMarginPercent:null}),/Ungültige Werte/);
});

test('table: one row per product with net price, costs, fee, margin, target and status; menus name their standard choice and what is missing',()=>{
 const rows=m.calculationRows(input({settings:{paymentFeePercent:0,targetMarginPercent:65}}));
 const html=renderToStaticMarkup(h(CalculationTable,{rows,categories:[{id:'cat',name:'Köfte',sort_order:0}]}));
 for(const head of ['Netto-VK','Wareneinsatz','Verpackung','Zahlungsgebühr (Ø)','DB I','DB I %','Ziel-DB %','Status'])assert.ok(html.includes(`<th>${head}</th>`),head);
 assert.match(html,/<strong>Köfte im Brot<\/strong><small>Köfte<\/small><\/td><td><strong>7,01 €<\/strong><small>brutto 7,50 €<\/small><\/td><td>2,20 €<\/td><td>0,20 €<\/td><td>0,00 €<\/td><td><strong>4,61 €<\/strong><\/td><td>65,8 %<\/td><td>65,0 %<\/td><td><span class="status-pill on">Ziel erreicht<\/span>/);
 assert.match(html,/0,70 €<small>aus Einkaufspreis<\/small>/);
 assert.match(html,/Menü, Standard: Teller XXL, Pommes, Getränk 0,5 l/);
 assert.match(html,/5,60 €<small>Summe der Bestandteile<\/small>/);
 assert.match(html,/Ohne Wareneinsatz: Neues Produkt<\/small><\/td><td><strong>4,67 €<\/strong><small>brutto 5,00 €<\/small><\/td><td><span class="muted">fehlt<\/span><\/td>/);
 assert.match(html,/<span class="status-pill warn">Kosten fehlen<\/span>/);
 assert.match(html,/<span class="status-pill warn">Unter Ziel<\/span>/);
 const emptyOwnRows=m.calculationRows(input({slotItems:ITEMS.filter(i=>i.group_id!=='s-drink'),products:PRODUCTS.map(p=>p.id==='xxl'?{...p,food_cost_net_cents:500}:p),settings:{paymentFeePercent:0,targetMarginPercent:65}}));
 const emptyOwnHtml=renderToStaticMarkup(h(CalculationTable,{rows:emptyOwnRows,categories:[{id:'cat',name:'Köfte',sort_order:0}]}));
 assert.match(emptyOwnHtml,/Kosten fehlen: Getränk: kein Produkt/);
 assert.equal(emptyOwnHtml.includes('Ohne Wareneinsatz: Getränk: kein Produkt'),false);
 assert.match(emptyOwnHtml,/>5,00 €</);
 assert.match(emptyOwnHtml,/<span class="status-pill warn">Kosten fehlen<\/span>/);
});

test('Sortiment: assortmentTabs includes Kalkulation only for owners and admins',()=>{
 assert.deepEqual(['owner','admin','staff','cashier','kitchen','driver',null].filter(isManager),['owner','admin']);
 const base=['products','categories','options','menus','allergens','media'];
 assert.deepEqual(assortmentTabs('owner'),[...base,'calculation']);
 assert.deepEqual(assortmentTabs('admin'),[...base,'calculation']);
 for(const role of ['staff','cashier','kitchen','driver',null])assert.deepEqual(assortmentTabs(role),base,String(role));
});

// Loyalty share (src/loyaltyShareModel.ts, migration 202610300701): the scout report's table 3.6 at q = 0.8. K1 (10 Köfte
// -> Köfte im Brot) lies on 3,150 Köfte a month, K2 (25 drinks -> Menü XXL) on 2,100 Softdrinks, the order cards K3-K5
// cost 292.68 € of 52,196.65 € net sales (0.5607 %). Menü XXL has a fixed price; its standard choice gives 15.55 € net.
const S=await loadModule('../src/loyaltyShareModel.ts');
const REPORT=[
 product('brot','Köfte im Brot',750,7,{food_cost_net_cents:220,packaging_cost_net_cents:20,sort_order:1}),
 product('teller','Köfte-Teller',1290,7,{food_cost_net_cents:380,packaging_cost_net_cents:45,sort_order:2}),
 product('pommes','Pommes',350,7,{food_cost_net_cents:60,packaging_cost_net_cents:15,sort_order:3}),
 product('soft','Softdrink 0,33 l',250,19,{food_cost_net_cents:70,sort_order:4}),
 product('xxl','Menü XXL',1690,7,{food_cost_net_cents:560,packaging_cost_net_cents:45,sort_order:5}),
 product('spiess','Spießbraten',1390,7,{food_cost_net_cents:460,packaging_cost_net_cents:40,sort_order:6}),
 product('tellerxxl','Teller XXL',1450,7,{food_cost_net_cents:410,sort_order:7}),
 product('drink05','Getränk 0,5 l',320,19,{food_cost_net_cents:90,sort_order:8}),
];
const REPORT_SLOTS=[slot('r-main','Hauptgericht',1),slot('r-side','Beilage',2),slot('r-drink','Getränk',3)];
const REPORT_LINKS=[link('r-main','xxl',0),link('r-side','xxl',1),link('r-drink','xxl',2)];
const REPORT_ITEMS=[item('ri-1','r-main','tellerxxl',1),item('ri-2','r-side','pommes',1),item('ri-3','r-drink','drink05',1)];
const reportInput=(over={})=>({products:REPORT,menus:[{product_id:'xxl',pricing_mode:'fixed_plus_surcharges',pricing_percent:null,pricing_amount_cents:null}],
 slots:REPORT_SLOTS,slotLinks:REPORT_LINKS,slotItems:REPORT_ITEMS,settings:m.DEFAULT_SETTINGS,...over});
const K1=17280/3150, K2=11904/2100, O=29268/5219665.26*100;
const allocationProduct=(productId,soldPerMonth,pieceCents=0)=>({productId,soldPerMonth,netCents:0,pieceCents,shareCents:0,sharePercent:null});
const ALLOCATION=S.toAllocation({q:0.8,days:90,netRevenueCents:5219665.26,revenueSource:'actual',orderSharePercent:O,costPerMonthCents:58452,unallocatedPerMonthCents:0,
 cards:[{cardId:'k1',name:'K1',countUnit:'item',stampsRequired:10,rewardCostCents:240,costPerUnitCents:19.2,unitsPerMonth:900,unitsSource:'plan',costPerMonthCents:17280,allocation:'piece',soldPerMonth:3150,perPieceCents:K1}],
 products:[allocationProduct('brot',2200,K1),allocationProduct('teller',950,K1),allocationProduct('pommes',1600),allocationProduct('soft',2100,K2),
  allocationProduct('xxl',350),allocationProduct('spiess',300),allocationProduct('tellerxxl',0),allocationProduct('drink05',0)]});

test('loyalty share: table 3.6 (B net and in % of the net price) and DB nach Treue = DB I minus the share',()=>{
 const plan=S.loyaltyPlan(reportInput(),ALLOCATION);
 const share=id=>plan.rows.get(id);
 assert.deepEqual(['brot','teller','pommes','soft','xxl','spiess'].map(id=>share(id).shareCents.toFixed(1)),['9.4','12.2','1.8','6.8','8.7','7.3']);
 assert.deepEqual(['brot','teller','pommes','soft','xxl','spiess'].map(id=>share(id).sharePercent.toFixed(2)),['1.34','1.02','0.56','3.26','0.56','0.56']);
 const brot=rowOf(m.calculationRows(reportInput()),'brot');
 assert.equal(share('brot').marginAfterCents,brot.marginCents-share('brot').shareCents);
 assert.equal(share('brot').marginAfterPercent.toFixed(1),'64.4');
 assert.equal(S.shareText(share('brot')),'9,4 ct · 1,34 %');
 // A product without a food cost has a share but no margin after it.
 const plain=S.loyaltyPlan(reportInput({products:REPORT.map(p=>p.id==='pommes'?{...p,food_cost_net_cents:null}:p)}),ALLOCATION);
 assert.equal(plain.rows.get('pommes').marginAfterCents,null);
 assert.equal(plain.rows.get('pommes').shareCents.toFixed(1),'1.8');
});

test('price plan in 10-ct steps: the proposals of table 3.6 and the coverage per month (+70.91 €)',()=>{
 const plan=S.loyaltyPlan(reportInput(),ALLOCATION);
 const proposal=id=>plan.rows.get(id).proposalGrossCents;
 // Rounded steps first (Köfte-Teller +10 ct); the shortfall goes to the product where 10 ct are the smallest part of its price.
 assert.deepEqual(['brot','teller','pommes','soft','xxl','spiess'].map(proposal),[760,1310,350,260,1700,1400]);
 assert.deepEqual(['brot','teller','pommes','soft','xxl','spiess'].map(id=>plan.rows.get(id).proposalMode),['own','own','own','own','own','own']);
 const coverage=['brot','teller','pommes','soft','xxl','spiess'].map(id=>Math.round(plan.rows.get(id).coverageCents)/100);
 for(const [i,expected] of [-1.55,61.23,-29.35,32.69,1.69,6.18].entries())assert.ok(Math.abs(coverage[i]-expected)<0.1,`coverage ${i}: ${coverage[i]} vs ${expected}`);
 assert.ok(Math.abs(plan.coverageCents/100-70.91)<0.3,String(plan.coverageCents));
 assert.ok(Math.abs(plan.increaseCents/100-619.89)<0.3 && Math.abs(plan.neededCents/100-548.98)<0.3,`${plan.increaseCents} ${plan.neededCents}`);
 // Products without sales get the rounded step and no coverage.
 assert.deepEqual([proposal('tellerxxl'),plan.rows.get('tellerxxl').coverageCents],[1450+10,0]);
 assert.match(S.coverageLine(plan,ALLOCATION),/^Deckung Treuekosten \/ Monat: Preisvorschläge bringen 619,\d\d € netto, die Treueanteile brauchen 548,\d\d € → \+70,\d\d €\. Treuekosten aller aktiven Karten: 584,52 € je Monat \(q = 0,80, Absatz der letzten 90 Tage\)\.$/);
 // Without any loyalty cost nothing changes.
 const none=S.loyaltyPlan(reportInput(),S.toAllocation({q:0.8,days:90,orderSharePercent:0,products:[]}));
 assert.ok([...none.rows.values()].every(r=>r.shareCents===0&&r.proposalGrossCents===rowOf(m.calculationRows(reportInput()),r.productId).grossCents));
});

test('menus: "Summe minus …" inherit the proposals of their products, a fixed menu gets its own',()=>{
 const spar=product('spar','Spar-Menü',0,7,{sort_order:9});
 const input2=reportInput({products:[...REPORT,spar],menus:[...reportInput().menus,{product_id:'spar',pricing_mode:'sum_minus_percent',pricing_percent:'10.00',pricing_amount_cents:null}],
  slots:[...REPORT_SLOTS,slot('s1','Köfte',4),slot('s2','Getränk',5)],slotLinks:[...REPORT_LINKS,link('s1','spar',0),link('s2','spar',1)],
  slotItems:[...REPORT_ITEMS,item('si-1','s1','brot',1),item('si-2','s2','soft',1)]});
 const allocation={...ALLOCATION,products:[...ALLOCATION.products,allocationProduct('spar',100)]};
 const plan=S.loyaltyPlan(input2,allocation);
 const row=plan.rows.get('spar');
 // 7,50 + 2,50 = 10,00 € - 10 % = 9,00 €; with the proposals 7,60 + 2,60 = 10,20 € - 1,02 € = 9,18 €.
 assert.deepEqual([row.proposalMode,row.proposalGrossCents],['inherited',918]);
 assert.equal(plan.rows.get('xxl').proposalMode,'own');
 assert.ok(row.shareCents>0 && row.coverageCents!==0);
});

test('allocation answer: read defensively; notes for cards without cost, without plan and order costs without sales',()=>{
 const a=S.toAllocation({q:'0.80',days:90,orderSharePercent:null,costPerMonthCents:-5,unallocatedPerMonthCents:120,
  cards:[{cardId:'a',name:'Latte vor 11',countUnit:'item',allocation:'missing',unitsSource:'actual'},{cardId:'b',name:'Neu',countUnit:'order',allocation:'order',unitsSource:'partial'},{name:'ohne id'}],
  products:[{productId:'p',soldPerMonth:'3',pieceCents:-1,shareCents:2},{shareCents:1}]});
 assert.deepEqual([a.q,a.orderSharePercent,a.costPerMonthCents,a.cards.length,a.products.length,a.products[0].soldPerMonth,a.products[0].pieceCents],[0.8,null,0,2,1,3,0]);
 assert.deepEqual(S.allocationNotes(a),['Ohne Prämienkosten nicht eingerechnet: Latte vor 11 (Wareneinsatz der Prämie pflegen).',
  'Neue Karten ohne Planwert rechnen nur mit den bisher gezählten Einheiten: Neu („Erwartet je Monat“ eintragen).',
  'Ohne Umsatz und ohne geplanten Netto-Umsatz lassen sich die Bestell-Karten nicht verteilen (Marketing → Treueprogramm → Netto-Umsatz je Monat).']);
 assert.deepEqual(S.toAllocation(null).products,[]);
});

test('allocation loader: one call of loyalty_cost_allocation_v1 for the tenant; refusals in German',async()=>{
 const db=stub({loyalty_cost_allocation_v1:{data:{q:0.8,days:90,products:[]},error:null}});
 const a=await S.loadLoyaltyAllocation(db,'tenant-a');
 assert.deepEqual(db.calls,[['rpc','loyalty_cost_allocation_v1',{p_tenant_id:'tenant-a'}]]);
 assert.equal(a.q,0.8);
 assert.deepEqual(await S.loadLoyaltyAllocation(stub({loyalty_cost_allocation_v1:{data:null,error:{code:'42501'}}}),'t'),{error:'Den Treueanteil sehen nur Inhaber und Admins.'});
 assert.deepEqual(await S.loadLoyaltyAllocation(stub({loyalty_cost_allocation_v1:{data:null,error:{code:'XX000'}}}),'t'),{error:'Der Treueanteil konnte nicht geladen werden.'});
});

test('tenant guard: Speichern and loyalty plan only when data and allocation belong to the current tenant',()=>{
 assert.equal(S.isForTenant('b',null),false);
 assert.equal(S.isForTenant('b',{tenantId:'a'}),false);
 assert.equal(S.isForTenant('b',{tenantId:'b'}),true);
 // A→B before B's calculation lands: A's assortment must not pair with B's shares, Speichern stays off.
 const dataA={tenantId:'a',input:reportInput()};
 const allocB={tenantId:'b',value:ALLOCATION};
 assert.equal(S.loyaltyPlanForTenant('b',dataA,allocB),null);
 assert.equal(S.isForTenant('b',dataA),false);
 // Same tenant on both sides: plan is built; a load error on the share side yields no plan.
 const dataB={tenantId:'b',input:reportInput()};
 const plan=S.loyaltyPlanForTenant('b',dataB,allocB);
 assert.equal(plan.rows.get('brot').shareCents.toFixed(1),'9.4');
 assert.equal(S.loyaltyPlanForTenant('b',dataB,{tenantId:'b',value:{error:'fehlt'}}),null);
 assert.equal(S.loyaltyPlanForTenant('b',null,allocB),null);
});

test('table with the loyalty plan: Treueanteil, DB nach Treue, Preisvorschlag and the row Deckung Treuekosten / Monat',()=>{
 const rows=m.calculationRows(reportInput());
 const plan=S.loyaltyPlan(reportInput(),ALLOCATION);
 const html=renderToStaticMarkup(h(CalculationTable,{rows,categories:[],loyalty:plan,coverage:S.coverageLine(plan,ALLOCATION)}));
 for(const head of ['Treueanteil','DB nach Treue','Preisvorschlag'])assert.ok(html.includes(`<th>${head}</th>`),head);
 assert.match(html,/<td>9,4 ct · 1,34 %<\/td><td><strong>4,61 €<\/strong><\/td><td>65,8 %<\/td><td><strong>4,52 €<\/strong><small>64,4 %<\/small><\/td><td>–<\/td><td><strong>7,60 €<\/strong><small>\+10 ct<\/small><small>Deckung −1,5\d € \/ Monat<\/small><\/td>/);
 assert.match(html,/bleibt 3,50 €<small>Deckung −29,3\d € \/ Monat<\/small>/);
 assert.match(html,/<tfoot><tr class="calculation-coverage"><td colSpan="12"><strong>Deckung Treuekosten \/ Monat: /i);
 // Without a plan the table stays as before.
 assert.equal(renderToStaticMarkup(h(CalculationTable,{rows,categories:[]})).includes('Treueanteil'),false);
});
