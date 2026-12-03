// Menus (src/menus.ts, docs/MENUES.md). The shared cases are the ones supabase/tests/product_bundles runs against
// public.menu_selection and public.bundle_shares, so the shop and the placed order check, price and share a menu the
// same way. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {load} from './load.mjs';

const m=await load('menus.ts');
const {configs,cases,shareCases}=JSON.parse(readFileSync(new URL('../../../supabase/tests/product_bundles/cases.json',import.meta.url),'utf8'));
// A case's config, with its price mode ("pricing", migration 202610241702) when it has one.
const configOf=c=>({...configs[c.config],...c.pricing});

test('shared cases: the same results as the database check',()=>{
 assert.ok(cases.length>=25);
 for(const c of cases)assert.deepEqual(m.menuSelection(configOf(c),c.selection),c.expected,c.name);
});

test('shared share cases: the same results as the database split',()=>{
 assert.ok(shareCases.length>=8);
 for(const c of shareCases)assert.deepEqual(m.bundleShares(c.priceCents,c.parts),c.expected,c.name);
});

test('every accepted menu shares exactly its price, and charges what its parts charge',()=>{
 for(const c of cases.filter(c=>c.expected.ok)){
  const opts=c.expected.options;
  const config=configOf(c);
  if(!config.pricingMode)assert.equal(c.expected.menuPriceCents,config.priceCents,c.name);
  assert.equal(opts.filter(o=>'includedCents' in o).reduce((s,o)=>s+o.includedCents,0),c.expected.menuPriceCents,c.name);
  assert.equal(opts.reduce((s,o)=>s+o.chargeCents,0),c.expected.chargeCents,c.name);
  assert.ok(opts.every(o=>'includedCents' in o?o.includedCents>=0:typeof o.parentId==='string'),c.name);
 }
});

test('the spec menu: 11,50 € with Salat +1 € and options on the Köfte',()=>{
 const r=m.menuSelection(configs.koefteMenu,{optionIds:['classic','salat','cola'],componentOptions:[['knoblauch','ketchup','kaese-x'],[],[]]});
 assert.equal(r.chargeCents,250,'salad +1 €, the second sauce 0.50 €, cheese 1.00 €');
 assert.deepEqual(r.options.map(o=>[o.name,o.chargeCents,o.includedCents??null,o.parentId??null]),[
  ['Köfte Classic',0,664,null],['Knoblauch',0,null,'classic'],['Ketchup',50,null,'classic'],['Käse',100,null,'classic'],
  ['Salat',100,265,null],['Cola',0,221,null]]);
});

test('a placed line read back: components with their options, plain options apart',()=>{
 const stored=[
  {id:'s1',name:'Köfte Classic',product_id:'p1',price_delta_cents:0,included_cents:639},
  {id:'o1',name:'Knoblauch',parent_id:'s1',price_delta_cents:0},
  {id:'s2',name:'Pommes',product_id:'p2',price_delta_cents:0,included_cents:298},
  {id:'s1',name:'Köfte Classic',product_id:'p1',price_delta_cents:0,included_cents:213},
  {id:'o2',name:'Käse',parent_id:'s1',price_delta_cents:100},
  {id:'o3',name:'Ketchup',price_delta_cents:50}];
 assert.deepEqual(m.menuComponents(stored).map(c=>[c.component.name,c.options.map(o=>o.name)]),
  [['Köfte Classic',['Knoblauch']],['Pommes',[]],['Köfte Classic',['Käse']]],'an option belongs to the last unit of its parent before it');
 assert.deepEqual(m.plainOptions(stored).map(o=>o.name),['Ketchup']);
 assert.deepEqual(m.menuComponents(null),[]);
 assert.deepEqual(m.menuComponents([{id:'x',name:'Sauce',price_delta_cents:0}]),[],'a line that is not a menu has no components');
});

test('the config as get_storefront_menus_v1 sends it: parsed like option configs; a product without a price is dropped',()=>{
 assert.equal(m.parseMenuConfig(null),null);
 assert.equal(m.parseMenuConfig({slots:{}}),null,'no menu price');
 const c=m.parseMenuConfig({priceCents:1150,taxRate:'7.00',slots:configs.koefteMenu.slots,products:{...configs.koefteMenu.products,broken:{priceCents:'x'}}});
 assert.equal(c.priceCents,1150);
 assert.deepEqual(Object.keys(c.products).sort(),Object.keys(configs.koefteMenu.products).sort());
 assert.equal(m.parseMenuConfig({priceCents:1,slots:null,products:{p:{priceCents:250,taxRate:'19.00',options:null}}}).products.p.taxRate,19,'PostgREST may send the rate as a string');
 for(const c0 of cases.filter(c=>c.config==='koefteMenu'&&!c.pricing))assert.deepEqual(m.menuSelection(m.parseMenuConfig(configs.koefteMenu),c0.selection),c0.expected,c0.name);
});

test('price modes (migration 202610241702): the config keeps a valid mode, a sum mode without a valid value is no menu',()=>{
 const raw={...configs.koefteMenu,pricingMode:'sum_minus_percent',pricingPercent:'10.00',pricingAmountCents:null};
 const c=m.parseMenuConfig(raw);
 assert.equal(c.pricingMode,'sum_minus_percent');
 assert.equal(c.pricingPercent,10,'PostgREST may send the numeric percent as a string');
 for(const c0 of cases.filter(c=>c.pricing?.pricingPercent===10))assert.deepEqual(m.menuSelection(c,c0.selection),c0.expected,c0.name);
 assert.equal(m.parseMenuConfig({...raw,pricingPercent:null}),null);
 assert.equal(m.parseMenuConfig({...raw,pricingPercent:0}),null);
 assert.equal(m.parseMenuConfig({...raw,pricingPercent:100.5}),null);
 assert.equal(m.parseMenuConfig({...raw,pricingMode:'sum_minus_amount',pricingPercent:null,pricingAmountCents:200}).pricingAmountCents,200);
 assert.equal(m.parseMenuConfig({...raw,pricingMode:'sum_minus_amount',pricingPercent:null,pricingAmountCents:0}),null);
 const fixed=m.parseMenuConfig({...configs.koefteMenu,pricingMode:'fixed_plus_surcharges',pricingPercent:null,pricingAmountCents:null});
 assert.equal(fixed.pricingMode,undefined,'the fixed mode is the default');
});

test('menuPrice: the fixed price, or the sum less percent (half up) or amount (not below 0)',()=>{
 assert.equal(m.menuPrice({priceCents:1150},[750,350,250]),1150);
 assert.equal(m.menuPrice({priceCents:1150,pricingMode:'sum_minus_percent',pricingPercent:10},[750,350,250]),1215);
 assert.equal(m.menuPrice({priceCents:0,pricingMode:'sum_minus_percent',pricingPercent:12.5},[750,350,250]),1181);
 assert.equal(m.menuPrice({priceCents:0,pricingMode:'sum_minus_percent',pricingPercent:0.01},[5000]),4999,'0,5 Cent off rounds half up to 1 Cent');
 assert.equal(m.menuPrice({priceCents:0,pricingMode:'sum_minus_percent',pricingPercent:100},[750,350]),0);
 assert.equal(m.menuPrice({priceCents:0,pricingMode:'sum_minus_amount',pricingAmountCents:200},[750,350,250]),1150);
 assert.equal(m.menuPrice({priceCents:0,pricingMode:'sum_minus_amount',pricingAmountCents:5000},[750]),0);
 assert.equal(m.menuPrice({priceCents:0,pricingMode:'sum_minus_amount',pricingAmountCents:200},[]),0,'nothing chosen');
 const priced=m.pricedMenu({...configs.koefteMenu,pricingMode:'sum_minus_amount',pricingAmountCents:200});
 assert.ok(priced.slots.items.every(i=>i.chargeCents===0),'no slot surcharges in a sum mode');
 assert.ok(configs.koefteMenu.slots.items.some(i=>i.chargeCents>0),'the config itself is unchanged');
});

// The menu configurator (docs/MENUES.md "Schritte"): parts are slots; a part's steps are its choice, then per chosen
// product its option groups, Zutaten before Soße.
test('menu flow: slot, then the chosen product\'s Zutaten and Soße; the n-th unit of a slot; each step checks its own part',()=>{
 const grp=(id,name,more={})=>({id,name,minSelections:0,maxSelections:null,isRequired:false,freeSelectionCount:0,...more});
 const itm=(id,groupId,linkedProductId=null,chargeCents=0)=>({id,groupId,name:id,linkedProductId,chargeCents,taxRate:7,maxQuantity:2});
 const own={groups:[grp('sauce','Soße',{isRequired:true,maxSelections:2,freeSelectionCount:1}),grp('zutaten','Zutaten')],items:[itm('knoblauch','sauce',null,30),itm('tomate','zutaten',null,30)]};
 const menu={priceCents:1400,products:{brot:{priceCents:900,taxRate:7,options:own},cola:{priceCents:250,taxRate:19,options:{groups:[],items:[]}}},
  slots:{groups:[grp('main','Hauptgericht',{isRequired:true,maxSelections:2}),grp('drink','Getränk',{isRequired:true,maxSelections:1})],
   items:[itm('s-brot','main','brot'),itm('s-cola','drink','cola')]}};
 assert.deepEqual(m.menuFlow(menu,[]).map(s=>s.key),['slot:main','slot:drink']);
 const units=[{itemId:'s-cola',options:[]},{itemId:'s-brot',options:[]},{itemId:'s-brot',options:['knoblauch']}];
 assert.deepEqual(m.menuFlow(menu,units).map(s=>s.key),['slot:main','options:main:0:zutaten','options:main:0:sauce','options:main:1:zutaten','options:main:1:sauce','slot:drink']);
 const flow=m.menuFlow(menu,units);
 assert.equal(flow[2].unitIndex,1,'the first Köfte is the second entry of option_ids');
 assert.deepEqual(m.menuFlowCheck(menu,units,flow[2]).result,{ok:false,error:'too_few',groupId:'sauce'});
 assert.equal(m.menuFlowCheck(menu,units,flow[4]).result.ok,true);
 assert.equal(m.menuFlowCheck(menu,units,flow[0]).result.ok,true,'two Köfte in a slot of up to two');
 assert.deepEqual(m.menuFlowPart(menu,units,flow[0]).selection,['s-brot','s-brot']);
 assert.deepEqual(m.menuFlowPart(menu,units,flow[4]),{config:{groups:[own.groups[0]],items:[own.items[0]]},selection:['knoblauch']});
 assert.equal(m.menuPartKind(menu,'drink'),'getraenk');
 assert.deepEqual(m.menuUnitConfig(menu,'s-cola'),{groups:[],items:[]});
});

// The Köfte-Menü: Köfte im Brot and Pommes are the only products of their slots, the drink is chosen. The dialog (shop
// and Theke) opens with both chosen, right at the Zutaten of the Köfte im Brot (captain, 29.11.2026: "muss ich im ersten
// schritt wieder köfte im brot anklicken, das ist unnötig").
test('a new menu: one-product slots come chosen, ask nothing themselves, and the dialog opens at the first part\'s Zutaten',()=>{
 const grp=(id,name,more={})=>({id,name,minSelections:0,maxSelections:null,isRequired:false,freeSelectionCount:0,...more});
 const itm=(id,groupId,linkedProductId=null,chargeCents=0,name=id)=>({id,groupId,name,linkedProductId,chargeCents,taxRate:7,maxQuantity:1});
 const brot={groups:[grp('zutaten','Zutaten'),grp('sosse','Soße',{freeSelectionCount:1})],items:[itm('petersilie','zutaten'),itm('jalapeno','zutaten',null,30),itm('knoblauch','sosse',null,30)]};
 const pommes={groups:[grp('psosse','Soßen zu Pommes',{freeSelectionCount:2})],items:[itm('ketchup','psosse',null,30)]};
 const none={groups:[],items:[]};
 const menu={priceCents:1400,products:{brot:{priceCents:900,taxRate:7,options:brot},pommes:{priceCents:400,taxRate:7,options:pommes},cola:{priceCents:300,taxRate:19,options:none},fanta:{priceCents:300,taxRate:19,options:none}},
  slots:{groups:[grp('main','Hauptgericht',{isRequired:true,maxSelections:1}),grp('side','Beilage',{isRequired:true,maxSelections:1}),grp('drink','Getränk',{isRequired:true,maxSelections:1}),grp('more','Extras')],
   items:[itm('s-brot','main','brot'),itm('s-pommes','side','pommes'),itm('s-cola','drink','cola'),itm('s-fanta','drink','fanta'),itm('s-dip','more','pommes')]}};
 const units=m.presetMenuUnits(menu);
 assert.deepEqual(units,[{itemId:'s-brot',options:[]},{itemId:'s-pommes',options:[]}],'the drink has a choice, the optional Extras slot stays empty');
 assert.deepEqual(m.shownMenuFlow(menu,units).map(s=>s.key),['options:main:0:zutaten','options:main:0:sosse','options:side:0:psosse','slot:drink','slot:more'],
  'no "Hauptgericht wählen" and no "Beilage wählen": their parts start with the product\'s steps');
 assert.deepEqual(m.shownMenuFlow(menu,[]).map(s=>s.key),['slot:main','slot:side','slot:drink','slot:more'],'not chosen (an older line): the choice step stays');
 assert.equal(m.menuStartStep(menu,units).key,'options:main:0:zutaten','opens at Zutaten for Köfte im Brot, not at a tile to tap');
 assert.equal(m.menuStartStep(menu,units,1).key,'options:side:0:psosse','made from the dish: its own part is done, on to the Pommes sauce');
 const done=[{itemId:'s-brot',options:[]},{itemId:'s-pommes',options:[]},{itemId:'s-cola',options:[]}];
 assert.equal(m.menuStartStep(menu,done,3),null,'nothing open and nothing to ask: the summary');
 const two={...menu,slots:{...menu.slots,groups:menu.slots.groups.map(g=>g.id==='main'?{...g,minSelections:2,maxSelections:2}:g)}};
 assert.deepEqual(m.presetMenuUnits(two).map(u=>u.itemId),['s-brot','s-brot','s-pommes'],'as often as the slot needs');
 const noOptions={...menu,products:{...menu.products,pommes:{...menu.products.pommes,options:none}}};
 assert.deepEqual(m.shownMenuFlow(noOptions,units).map(s=>s.key).slice(0,3),['options:main:0:zutaten','options:main:0:sosse','slot:side'],'a product without options keeps its part\'s step');
});

test('the drink part\'s picture: up to three drinks with a photo, Cola, Fanta and Gazoz first',()=>{
 const d=(name,photo=true)=>({name,photo});
 const pick=items=>m.drinkPictures(items,x=>x.photo).map(x=>x.name);
 assert.deepEqual(pick([d('Ayran'),d('Gazoz 0,33 l'),d('Vio still'),d('Fanta 0,33 l'),d('Coca-Cola 0,33 l')]),['Coca-Cola 0,33 l','Fanta 0,33 l','Gazoz 0,33 l']);
 assert.deepEqual(pick([d('Ayran'),d('Coca-Cola',false),d('Vio still'),d('Uludağ')]),['Ayran','Vio still','Uludağ'],'without those, the slot\'s order');
 assert.deepEqual(pick([d('Cola Zero'),d('Coca-Cola')]),['Cola Zero','Coca-Cola']);
 assert.deepEqual(pick([d('Ayran',false)]),[],'no photo: no picture (the symbol)');
});
