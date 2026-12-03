// Options in the shop (src/productOptions.ts, docs/OPTION_RULES.md): choosing (tap, single choice, steps for an option
// allowed several times), the messages, the grouped display; the product dialog mounted in jsdom with the config of
// get_product_options_v1: images and descriptions as the group says, "N inklusive" on the first units chosen, no
// hard-coded drinks box, repeats in the cart and in the order's option_ids. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

const require=createRequire(import.meta.url);
const srcDir=new URL('../src/',import.meta.url);
const dir=mkdtempSync(join(tmpdir(),'product-options-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const transpile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
 .replace(/from ["']\.\/([A-Za-z]+)["']/g,"from './$1.mjs'")
 .replace(/from ["']@koefteman\/database\/password-recovery["']/g,"from './passwordRecoveryShared.mjs'")
 .replace(/from ["']@koefteman\/database\/auth-errors["']/g,"from './authErrorsShared.mjs'")
 .replace(/from ["']@koefteman\/database\/product-labels["']/g,"from './productLabelsShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/vat["']/g,"from './ordersVatShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/options["']/g,"from './ordersOptionsShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/menus["']/g,"from './ordersMenusShared.mjs'")
 .replace(/from ["']@koefteman\/shop-ui\/dialog["']/g,"from './shopUiDialog.mjs'")
 .replace(/from ["']@koefteman\/orders\/food["']/g,"from './ordersFoodShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/coming-soon["']/g,"from './ordersComingSoonShared.mjs'")
 .replace(/from ["']lucide-react["']/g,`from '${pathToFileURL(require.resolve('lucide-react')).href}'`)
 .replace(/from ["']react\/jsx-runtime["']/g,`from '${pathToFileURL(require.resolve('react/jsx-runtime')).href}'`)
 .replace(/from ["']react["']/g,`from '${pathToFileURL(require.resolve('react')).href}'`);
for(const file of readdirSync(srcDir).filter(f=>/\.tsx?$/.test(f)&&!['main.tsx','worker.ts'].includes(f)))
 writeFileSync(join(dir,file.replace(/\.tsx?$/,'.mjs')),transpile(readFileSync(new URL(file,srcDir),'utf8')));
for(const [name,path] of [['passwordRecoveryShared','database/src/passwordRecovery.ts'],['authErrorsShared','database/src/authErrors.ts'],
 ['productLabelsShared','database/src/productLabels.ts'],['ordersVatShared','orders/src/vat.ts'],['ordersOptionsShared','orders/src/options.ts'],['ordersMenusShared','orders/src/menus.ts'],['shopUiDialog','shop-ui/src/dialog.tsx'],['ordersFoodShared','orders/src/food.ts'],['ordersComingSoonShared','orders/src/coming-soon.ts']])
 writeFileSync(join(dir,`${name}.mjs`),transpile(readFileSync(new URL(`../../../packages/${path}`,import.meta.url),'utf8')).replace(/from ["']\.\/options(\.mjs)?["']/g,"from './ordersOptionsShared.mjs'"));
const load=name=>import(pathToFileURL(join(dir,name)).href);
const P=await load('productOptions.mjs');
const {default:OrderingApp}=await load('OrderingApp.mjs');
const {default:CheckoutFlow}=await load('CheckoutFlow.mjs');
const {createElement:h}=await import('react');

// The Köfte of supabase/tests/option_groups: Saucen (1 inklusive, max. 2, with images and descriptions), Extras
// (Extra Fleisch up to 3 times, Käse), Größe (one of two).
const group=(id,name,minSelections,maxSelections,freeSelectionCount,more={})=>({id,name,description:null,minSelections,maxSelections,isRequired:false,freeSelectionCount,showImages:false,showDescriptions:false,...more});
const item=(id,groupId,name,chargeCents,more={})=>({id,groupId,name,description:null,imageUrl:null,linkedProductId:`p-${id}`,chargeCents,taxRate:7,maxQuantity:1,defaultSelected:false,...more});
const CONFIG={groups:[group('sauce','Saucen',0,2,1,{showImages:true,showDescriptions:true,description:'Hausgemacht'}),group('extras','Extras',0,3,0),group('size','Größe',1,1,0,{isRequired:true})],
 items:[item('ketchup','sauce','Ketchup',50,{imageUrl:'/img/ketchup.png',description:'Tomate'}),item('trueffel','sauce','Trüffel-Mayo',200,{description:'Mit Trüffel'}),
  item('fleisch','extras','Extra Fleisch',300,{maxQuantity:3}),item('kaese','extras','Käse',100,{taxRate:19,defaultSelected:true}),
  item('normal','size','Normal',0,{defaultSelected:true}),item('gross','size','Groß',150)]};

test('choosing: tap on and off, a single-choice group swaps, a full group stays, steps up to the option\'s limit',()=>{
 assert.deepEqual(P.toggleOption(CONFIG,[],'ketchup'),['ketchup']);
 assert.deepEqual(P.toggleOption(CONFIG,['ketchup','kaese'],'ketchup'),['kaese']);
 assert.deepEqual(P.toggleOption(CONFIG,['ketchup','normal'],'gross'),['ketchup','gross'],'single choice swaps');
 assert.deepEqual(P.toggleOption(CONFIG,['fleisch','fleisch','kaese'],'trueffel'),['fleisch','fleisch','kaese','trueffel']);
 assert.deepEqual(P.toggleOption(CONFIG,['ketchup','trueffel'],'nope'),['ketchup','trueffel']);
 assert.deepEqual(P.addUnit(CONFIG,['fleisch'],'fleisch'),['fleisch','fleisch']);
 assert.deepEqual(P.addUnit(CONFIG,['fleisch','fleisch','fleisch'],'fleisch'),['fleisch','fleisch','fleisch'],'Extra Fleisch at most 3');
 assert.deepEqual(P.addUnit(CONFIG,['fleisch','fleisch','kaese'],'fleisch'),['fleisch','fleisch','kaese'],'Extras full (max. 3 units)');
 assert.deepEqual(P.removeUnit(['fleisch','kaese','fleisch'],'fleisch'),['fleisch','kaese'],'the last unit chosen goes');
 assert.deepEqual(P.removeUnit(['kaese'],'fleisch'),['kaese']);
 assert.deepEqual(P.defaultSelection(CONFIG),[],'nothing is preselected, whatever defaultSelected says (captain 28.11.2026)');
 assert.equal(P.groupFull(CONFIG,['ketchup','trueffel'],CONFIG.groups[0]),true);
 assert.equal(P.groupFull(CONFIG,['ketchup'],CONFIG.groups[0]),false);
});

test('messages, rule hints and the grouped display',()=>{
 assert.equal(P.selectionProblem(CONFIG,{ok:false,error:'too_few',groupId:'size'}),'Bitte wähle mindestens 1 Option für „Größe“.');
 assert.equal(P.selectionProblem(CONFIG,{ok:false,error:'too_many',groupId:'sauce'}),'Für „Saucen“ sind maximal 2 Auswahlen erlaubt.');
 assert.equal(P.selectionProblem(CONFIG,{ok:false,error:'too_many',groupId:'size'}),'Für „Größe“ ist nur eine Auswahl erlaubt.');
 assert.equal(P.selectionProblem(CONFIG,{ok:false,error:'option_quantity',itemId:'ketchup'}),'„Ketchup“ ist höchstens 1× wählbar.');
 assert.equal(P.selectionProblem(CONFIG,{ok:false,error:'unknown_option',itemId:'x'}),'Eine gewählte Option ist nicht mehr verfügbar. Bitte wähle neu.');
 assert.equal(P.selectionProblem(CONFIG,{ok:true,chargeCents:0,options:[]}),'');
 assert.equal(P.ruleHint(CONFIG.groups[0]),'Bis zu 2','what is gratis is the price rule\'s line');
 assert.equal(P.ruleHint(CONFIG.groups[2]),'Wähle 1');
 assert.equal(P.ruleHint(group('g','G',0,1,0)),'Optional · 1 Auswahl');
 assert.equal(P.ruleHint(group('g','G',2,4,0)),'Wähle 2 bis 4');
 assert.equal(P.ruleHint(group('g','G',1,null,2)),'Mindestens 1');
 assert.equal(P.ruleHint(group('g','G',0,null,0)),'');
 // "Bis zu 3" with every option allowed once is three different options, not "3× Extra Fleisch".
 const once=[item('a','g','A',0),item('b','g','B',0)];
 assert.equal(P.ruleHint(group('g','G',0,3,0),once),'Bis zu 3 · je Option 1×');
 assert.equal(P.ruleHint(group('g','G',0,3,0),[...once,item('c','g','C',0,{maxQuantity:3})]),'Bis zu 3','one option may repeat');
 assert.equal(P.ruleHint(group('g','G',0,1,0),once),'Optional · 1 Auswahl','single choice says nothing more');
 assert.equal(P.optionLimit(group('g','G',0,3,0),item('a','g','A',0)),'','once: no limit under the name');
 assert.equal(P.optionLimit(group('g','G',0,3,0),item('a','g','A',0,{maxQuantity:2})),'bis zu 2×','its own maximum, not the group\'s 3');
 assert.equal(P.optionLimit(group('g','G',0,2,0),item('a','g','A',0,{maxQuantity:5})),'bis zu 2×','capped by the group');
 assert.equal(P.optionLimit(group('g','G',0,null,0),item('a','g','A',0,{maxQuantity:4})),'bis zu 4×');
 const units=[{id:'fleisch',name:'Extra Fleisch',price_delta_cents:300},{id:'kaese',name:'Käse',price_delta_cents:100},{id:'fleisch',name:'Extra Fleisch',price_delta_cents:300}];
 assert.deepEqual(P.groupedOptions(units),[{id:'fleisch',name:'Extra Fleisch',count:2,cents:600},{id:'kaese',name:'Käse',count:1,cents:100}]);
 assert.deepEqual(P.groupedOptions(units).map(P.optionLabel),['2× Extra Fleisch','Käse']);
 assert.deepEqual(P.cartOptions(CONFIG,[{id:'kaese',name:'Käse',groupId:'extras',chargeCents:100,taxRate:19}]),
  [{id:'kaese',group_id:'extras',name:'Käse',price_delta_cents:100,linked_product_id:'p-kaese'}]);
});

// A Supabase client for the shop: rows per table, rpc answers per name. An eq filter applies to rows that have the
// column (the tests use one tenant, so rows leave out tenant_id and the like).
// Cash is only for registered customers, so the cash checkouts run signed in (contact data as the tests type it).
const REGISTERED={user:{id:'user-1',email:'ayse@example.de',user_metadata:{name:'Ayşe Yılmaz',phone:'0301234567'}}};
function shopSupabase({rows={},rpc={},session=null}={}){
 const calls=[];
 return {calls,
  from(table){const filters=[];const data=()=>(rows[table]??[]).filter(row=>filters.every(([column,value])=>!(column in row)||row[column]===value));
   const q={select:()=>q,eq:(column,value)=>{filters.push([column,value]);return q},order:()=>q,in:()=>q,maybeSingle:async()=>({data:data()[0]??null,error:null}),then:(resolve,reject)=>Promise.resolve({data:data(),error:null}).then(resolve,reject)};return q},
  async rpc(name,args){calls.push([name,args]);return rpc[name]?rpc[name](args):{data:null,error:null}},
  auth:{getSession:async()=>({data:{session}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
  channel:()=>({on(){return this},subscribe(){return this}}),removeChannel(){}};
}
async function mount(element){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://koefteman.de/',pretendToBeVisual:true}).window;
 const keys=['window','document','localStorage','sessionStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const settle=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 await act(async()=>{root.render(element)});await settle();
 const $=selector=>container.querySelector(selector);
 const choice=name=>[...container.querySelectorAll('.product-drawer .choice')].find(c=>c.querySelector('.choice-copy > span')?.textContent.startsWith(name));
 return {$,settle,choice,
  all:selector=>[...container.querySelectorAll(selector)],
  text:selector=>$(selector)?.textContent.replace(/\s/g,' ')??null,
  async click(el){await act(async()=>{el.dispatchEvent(new win.MouseEvent('click',{bubbles:true}))});await settle()},
  async type(el,value){await act(async()=>{Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new win.Event('input',{bubbles:true}))})},
  async submit(form){await act(async()=>{form.dispatchEvent(new win.Event('submit',{bubbles:true,cancelable:true}))});await settle()},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

const TENANT={id:'tenant-a',name:'Köfteman',currency:'EUR',domain:'koefteman.de'};
const product=(id,name,cents,category_id)=>({id,category_id,name,description:null,price_cents:cents,selling_price_gross_cents:cents,tax_rate:7,image_url:null,sort_order:0});
const none={allergens:[],additives:[]};
const FOOD={allergens:[],additives:[],products:{koefte:none,cola:none},optionItems:Object.fromEntries(CONFIG.items.map(i=>[i.id,none]))};

test('the dialog: no drinks box, one step per group (Größe, Zutaten, Soße), tiles with their price, images and descriptions as the group says, the first sauce included, the cart groups repeats',async()=>{
 const supabase=shopSupabase({rows:{tenants:[TENANT],categories:[{id:'cat',name:'Köfte',slug:'koefte',sort_order:0},{id:'drinks',name:'Getränke',slug:'getraenke',sort_order:1}],
  products:[product('koefte','Köfte im Brot',750,'cat'),product('cola','Cola',250,'drinks')]},
  rpc:{get_storefront_food_info_v1:async()=>({data:FOOD,error:null}),get_product_options_v1:async()=>({data:CONFIG,error:null})}});
 const shop=await mount(h(OrderingApp,{supabase}));
 const price=name=>shop.choice(name).querySelector('.choice-price').textContent.replace(/\s/g,' ');
 const button=text=>shop.all('.product-drawer button').find(b=>b.textContent.trim().startsWith(text));
 try{
  await shop.click(shop.$('.product-button'));
  assert.deepEqual(supabase.calls.find(([name])=>name==='get_product_options_v1')[1],{p_tenant_id:'tenant-a',p_product_id:'koefte'});
  assert.deepEqual(shop.all('.option-steps button').map(b=>[b.textContent,b.getAttribute('aria-current')]),[['1Größe','step'],['2Extras',null],['3Saucen',null]],
   'the product\'s own choice, then the Zutaten (Extras), then the Soße, whatever the config order');
  assert.deepEqual(shop.all('.product-drawer .option-section h3').map(e=>e.textContent),['ALLERGENE & ZUSATZSTOFFE','GRÖSSE','HINWEIS ZUR ZUBEREITUNG'],'no "ETWAS ZU TRINKEN?", one group per step');
  assert.deepEqual(shop.all('.option-rule').map(e=>e.textContent),['Wähle 1']);
  assert.deepEqual(shop.all('.option-price-rule'),[],'a single choice has no price rule: each tile says its price');
  assert.equal(shop.choice('Normal').querySelector('input').checked,false,'a required group starts empty too (defaultSelected preselects nothing)');
  assert.equal(shop.text('.drawer-total'),'GESAMT · 7,50 €inkl. MwSt.');
  assert.deepEqual([price('Normal'),price('Groß')],['gratis','+1,50 €']);
  await shop.click(shop.choice('Normal').querySelector('input'));
  assert.ok(shop.choice('Normal').classList.contains('is-on'),'a chosen tile is marked');
  await shop.click(shop.choice('Groß').querySelector('input'));
  assert.equal(shop.choice('Normal').querySelector('input').checked,false,'single choice swapped');
  assert.equal(shop.text('.drawer-total'),'GESAMT · 9,00 €inkl. MwSt.');
  assert.equal(button('IN DEN WARENKORB'),undefined,'not on the first step');
  await shop.click(button('WEITER'));
  assert.deepEqual(shop.all('.option-rule').map(e=>e.textContent),['Bis zu 3']);
  assert.deepEqual(shop.all('.option-price-rule').map(e=>e.textContent.replace(/\s/g,' ')),['je Zutat ab +1,00 €'],'nothing inklusive, options of two prices');
  assert.equal(shop.choice('Extra Fleisch').querySelector('.choice-limit').textContent,'bis zu 3×','the option\'s own limit');
  assert.equal(shop.choice('Käse').querySelector('.choice-limit'),null);
  assert.equal(shop.choice('Käse').querySelector('.choice-image'),null,'Extras show no images');
  assert.equal(shop.choice('Käse').querySelector('.choice-description'),null,'Extras show no descriptions');
  assert.equal(shop.choice('Käse').querySelector('input').checked,false,'defaultSelected preselects nothing');
  await shop.click(shop.choice('Käse').querySelector('input'));
  assert.equal(shop.text('.drawer-total'),'GESAMT · 10,00 €inkl. MwSt.');
  const plus=shop.choice('Extra Fleisch').querySelector('button[aria-label="Extra Fleisch hinzufügen"]');
  await shop.click(plus);
  await shop.click(shop.choice('Extra Fleisch').querySelector('button[aria-label="Extra Fleisch hinzufügen"]'));
  assert.equal(shop.choice('Extra Fleisch').querySelector('.choice-stepper span').textContent,'2');
  assert.equal(price('Extra Fleisch'),'+6,00 €');
  assert.equal(shop.choice('Extra Fleisch').querySelector('button[aria-label="Extra Fleisch hinzufügen"]').disabled,true,'Extras full: Käse + 2× Fleisch');
  await shop.click(button('← ZURÜCK'));
  assert.equal(shop.choice('Groß').querySelector('input').checked,true,'back on the first step, the choice kept');
  await shop.click(button('WEITER'));await shop.click(button('WEITER'));
  assert.deepEqual(shop.all('.option-steps button').map(b=>b.className),['is-done','is-done','is-current'],'the steps before are done');
  assert.deepEqual(shop.all('.option-rule').map(e=>e.textContent),['Bis zu 2 · je Option 1×']);
  assert.deepEqual(shop.all('.option-tiles-section p').map(e=>e.textContent),['Hausgemacht','Bis zu 2 · je Option 1×'],'a group with its own description shows it, no computed price rule beside it');
  assert.deepEqual(shop.all('.option-price-rule'),[]);
  assert.equal(shop.choice('Ketchup').querySelector('.choice-image img').getAttribute('src'),'/img/ketchup.png');
  assert.equal(shop.choice('Ketchup').querySelector('.choice-description').textContent,'Tomate');
  assert.equal(shop.choice('Trüffel-Mayo').querySelector('.choice-image'),null,'without an image the option is a text tile, no empty frame');
  assert.equal(price('Trüffel-Mayo'),'gratis','the first sauce is included');
  await shop.click(shop.choice('Trüffel-Mayo').querySelector('input'));
  assert.equal(price('Ketchup'),'+0,50 €','the next sauce costs');
  await shop.click(shop.choice('Ketchup').querySelector('input'));
  assert.equal(price('Trüffel-Mayo'),'gratis','Trüffel-Mayo chosen first stays included');
  assert.equal(price('Ketchup'),'+0,50 €');
  assert.equal(shop.text('.drawer-total'),'GESAMT · 16,50 €inkl. MwSt.');
  await shop.click(button('IN DEN WARENKORB'));
  assert.deepEqual(shop.all('.cart-line-options span').map(e=>e.textContent.replace(/\s/g,' ')).filter(t=>t.startsWith('+')),['+ Trüffel-Mayo','+ Ketchup · 0,50 €','+ Käse · 1,00 €','+ 2× Extra Fleisch · 6,00 €','+ Groß · 1,50 €']);
  assert.equal(shop.text('.cart-total'),'Gesamt16,50 €');
 }finally{await shop.done()}
});

test('the dialog: "Weiter" stops at a step that does not pass; adding with a step left open goes back to it',async()=>{
 const strict={...CONFIG,groups:CONFIG.groups.map(g=>g.id==='extras'?{...g,minSelections:2}:g),items:CONFIG.items.map(i=>({...i,defaultSelected:false}))};
 const supabase=shopSupabase({rows:{tenants:[TENANT],categories:[{id:'cat',name:'Köfte',slug:'koefte',sort_order:0}],products:[product('koefte','Köfte im Brot',750,'cat')]},
  rpc:{get_storefront_food_info_v1:async()=>({data:FOOD,error:null}),get_product_options_v1:async()=>({data:strict,error:null})}});
 const shop=await mount(h(OrderingApp,{supabase}));
 const button=text=>shop.all('.product-drawer button').find(b=>b.textContent.trim().startsWith(text));
 try{
  await shop.click(shop.$('.product-button'));
  await shop.click(button('WEITER'));
  assert.equal(shop.text('.selection-error'),'Bitte wähle mindestens 1 Option für „Größe“.');
  assert.equal(shop.$('.option-steps [aria-current="step"]').textContent,'1Größe','stays on the step');
  await shop.click(shop.all('.option-steps button').find(b=>b.textContent.endsWith('Saucen')));
  await shop.click(button('IN DEN WARENKORB'));
  assert.equal(shop.$('.option-steps [aria-current="step"]').textContent,'1Größe','the first open step, with the reason');
  assert.equal(shop.text('.selection-error'),'Bitte wähle mindestens 1 Option für „Größe“.');
  assert.equal(shop.all('.cart-line').length,0);
 }finally{await shop.done()}
});

test('the cart keeps the selection order: the same sauces chosen in another order cost differently and stay two lines',async()=>{
 const supabase=shopSupabase({rows:{tenants:[TENANT],categories:[{id:'cat',name:'Köfte',slug:'koefte',sort_order:0}],products:[product('koefte','Köfte im Brot',750,'cat')]},
  rpc:{get_storefront_food_info_v1:async()=>({data:FOOD,error:null}),get_product_options_v1:async()=>({data:CONFIG,error:null})}});
 const shop=await mount(h(OrderingApp,{supabase}));
 const add=async(first,second)=>{
  await shop.click(shop.$('.product-button'));
  await shop.click(shop.choice('Normal').querySelector('input'));
  await shop.click(shop.all('.option-steps button').find(b=>b.textContent.endsWith('Saucen')));
  await shop.click(shop.choice(first).querySelector('input'));
  await shop.click(shop.choice(second).querySelector('input'));
  await shop.click(shop.$('.add-button'));
 };
 try{
  await add('Ketchup','Trüffel-Mayo');
  await add('Trüffel-Mayo','Ketchup');
  await add('Trüffel-Mayo','Ketchup');
  const lines=shop.all('.cart-line');
  assert.equal(lines.length,2,'Ketchup first and Trüffel-Mayo first are two lines');
  assert.deepEqual(lines.map(l=>l.querySelector('.cart-line-options').textContent.replace(/\s/g,' ').match(/\+ [^+]*/g).slice(0,2).map(t=>t.trim())),
   [['+ Ketchup','+ Trüffel-Mayo · 2,00 €'],['+ Trüffel-Mayo','+ Ketchup · 0,50 €']]);
  assert.equal(shop.text('.cart-total'),'Gesamt25,50 €','9,50 € + 2 × 8,00 €: the same order again is merged');
 }finally{await shop.done()}
});

test('a sold-out product is not on the menu; one only sold as an option (not listed) is not either',async()=>{
 const supabase=shopSupabase({rows:{tenants:[TENANT],categories:[{id:'cat',name:'Köfte',slug:'koefte',sort_order:0}],
  products:[{...product('koefte','Köfte im Brot',750,'cat'),is_available:true,is_sold_out:false},{...product('teller','Köfte Teller',1150,'cat'),is_available:true,is_sold_out:true},
   {...product('ketchup','Ketchup',50,'cat'),is_available:false,is_sold_out:false}]},
  rpc:{get_storefront_food_info_v1:async()=>({data:FOOD,error:null})}});
 const shop=await mount(h(OrderingApp,{supabase}));
 try{
  assert.deepEqual(shop.all('.product-name').map(e=>e.textContent),['Köfte im Brot']);
 }finally{await shop.done()}
});

test('the dialog refuses an incomplete choice with the group\'s message',async()=>{
 const config={...CONFIG,items:CONFIG.items.map(i=>({...i,defaultSelected:false}))};
 const supabase=shopSupabase({rows:{tenants:[TENANT],categories:[{id:'cat',name:'Köfte',slug:'koefte',sort_order:0}],products:[product('koefte','Köfte im Brot',750,'cat')]},
  rpc:{get_storefront_food_info_v1:async()=>({data:FOOD,error:null}),get_product_options_v1:async()=>({data:config,error:null})}});
 const shop=await mount(h(OrderingApp,{supabase}));
 try{
  await shop.click(shop.$('.product-button'));
  await shop.click(shop.$('.add-button'));
  assert.equal(shop.text('.selection-error'),'Bitte wähle mindestens 1 Option für „Größe“.');
  assert.equal(shop.$('.cart-line'),null,'nothing added');
 }finally{await shop.done()}
});

test('checkout: a repeated option goes to the order RPC once per unit, in the cart\'s order',async()=>{
 const units=[{id:'trueffel',group_id:'sauce',name:'Trüffel-Mayo',price_delta_cents:0,linked_product_id:'p-trueffel'},{id:'fleisch',group_id:'extras',name:'Extra Fleisch',price_delta_cents:300,linked_product_id:'p-fleisch'},
  {id:'fleisch',group_id:'extras',name:'Extra Fleisch',price_delta_cents:300,linked_product_id:'p-fleisch'}];
 const cart=[{id:'l1',product:{id:'koefte',name:'Köfte im Brot',image_url:null},options:units,unit_total_cents:1350,quantity:1}];
 const supabase=shopSupabase({session:REGISTERED,rows:{products:[product('koefte','Köfte im Brot',750,'cat')]},rpc:{create_public_order_secure_v2:async()=>({data:{orderId:'o1',orderNumber:'1',totalCents:1350,deliveryFeeCents:0,vatBreakdown:null},error:null})}});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart,foodInfo:{...FOOD,optionItems:{...FOOD.optionItems}},onBack(){},onFinished(){}}));
 try{
  assert.ok(checkout.all('.summary-line span').some(e=>e.textContent.replace(/\s/g,' ')==='+ 2× Extra Fleisch · 6,00 €'),checkout.all('.summary-line span').map(e=>e.textContent).join(' | '));
  await checkout.type(checkout.$('input[autocomplete="name"]'),'Ayşe Yılmaz');
  await checkout.type(checkout.$('input[autocomplete="email"]'),'ayse@example.de');
  await checkout.type(checkout.$('input[autocomplete="tel"]'),'0301234567');
  await checkout.submit(checkout.$('form.checkout-grid'));
  const call=supabase.calls.find(([name])=>name==='create_public_order_secure_v2');
  assert.ok(call,'order placed');
  assert.deepEqual(call[1].p_items[0].option_ids,['trueffel','fleisch','fleisch']);
  assert.deepEqual(call[1].p_context,{expectedTotalCents:1350},'no coupon; the total the checkout showed');
 }finally{await checkout.done()}
});

// Shop v2 (docs/DESIGN_SYSTEM.md, "Shop v2"): the sticky category bar, product cards with "+", mini cards for sauces,
// cards also for a section with products without a photo, the cart column and the order type from the header.
test('the menu v2: chips mark their section, "+" adds a product without options at once and opens one with options, mini cards, cards without photos, the cart column leads to the checkout with the header\'s order type',async()=>{
 const NO_OPTIONS={groups:[],items:[]};
 const supabase=shopSupabase({rows:{tenants:[TENANT],categories:[{id:'cat',name:'Köfte',slug:'koefte',sort_order:0},{id:'drinks',name:'Getränke',slug:'getraenke',sort_order:1},{id:'sauces',name:'Saucen',slug:'saucen',sort_order:2}],
  products:[product('koefte','Köfte im Brot',750,'cat'),{...product('cola','Cola',250,'drinks'),image_url:'/img/cola.jpg'},product('aioli','Aioli',50,'sauces')]},
  rpc:{get_storefront_food_info_v1:async()=>({data:{...FOOD,products:{...FOOD.products,aioli:none}},error:null}),get_product_options_v1:async({p_product_id})=>({data:p_product_id==='koefte'?CONFIG:NO_OPTIONS,error:null})}});
 const shop=await mount(h(OrderingApp,{supabase}));
 try{
  assert.deepEqual(shop.all('.category-nav a').map(a=>a.textContent),['Köfte','Getränke','Saucen']);
  await shop.click(shop.all('.category-nav a')[1]);
  assert.deepEqual(shop.all('.category-nav a').map(a=>a.getAttribute('aria-current')),[null,'location',null],'the chip marks its section');
  assert.ok(!shop.$('#category-cat .pgrid').classList.contains('rows'),'Köfte has no photo: still cards, like every section');
  assert.equal(shop.$('#category-drinks .pc-img img').getAttribute('src'),'/img/cola.jpg');
  assert.ok(shop.$('#category-cat .pc-ph'),'a neutral slot instead of a drawing');
  assert.ok(shop.$('#category-sauces .pgrid').classList.contains('mini'),'sauces as mini cards');
  assert.equal(shop.$('#category-sauces .pc-img'),null,'without an image');
  assert.equal(shop.text('#category-cat .pc-hit'),'Köfte im Brot, 7,50 €');
  assert.equal(shop.text('.cart-panel .cp-empty'),'Noch leer. Tipp auf ein Gericht, um es hinzuzufügen.');
  const add=name=>shop.all('.pc .add').find(b=>b.getAttribute('aria-label')===`${name} hinzufügen`);
  await shop.click(add('Cola'));
  assert.equal(shop.$('.product-drawer.is-open'),null,'no window for a product without options');
  assert.equal(shop.$('.cart-drawer.is-open'),null,'and the cart stays closed');
  assert.equal(shop.text('.shop-toast'),'Cola im Warenkorb');
  assert.equal(shop.text('.shop-head .cart-count'),'1');
  await shop.click(add('Cola'));
  assert.deepEqual(shop.all('.cart-panel .cline').map(l=>l.textContent.replace(/\s/g,' ')),['2×Cola5,00 €'],'the same line counts up');
  assert.equal(shop.text('.cartbar'),'2Warenkorb ansehen5,00 €');
  await shop.click(add('Köfte im Brot'));
  assert.ok(shop.$('.product-drawer.is-open'),'a product with options opens its window');
  assert.ok(shop.$('.product-drawer .option-section'));
  const fewer=shop.$('.product-drawer [aria-label="Menge verringern"]'),more=shop.$('.product-drawer [aria-label="Menge erhöhen"]');
  assert.equal(fewer.disabled,true,'not below 1');
  await shop.click(more);
  assert.equal(shop.text('.drawer-quantity span'),'2');
  assert.equal(shop.text('.drawer-total'),'GESAMT · 15,00 €inkl. MwSt.','the stepper multiplies the total (nothing preselected)');
  await shop.click(shop.choice('Normal').querySelector('input'));
  await shop.click(shop.all('.option-steps button').at(-1));
  await shop.click(shop.$('.product-drawer .add-button'));
  assert.deepEqual(shop.all('.cart-panel .cline .q').map(q=>q.textContent),['2×','2×'],'the quantity goes in as one position');
  assert.match(shop.all('.cart-panel .cline')[1].textContent.replace(/\s/g,' '),/^2×Köfte im Brot15,00 €/);
  await shop.click(shop.$('.cart-drawer .drawer-close'));
  await shop.click(add('Köfte im Brot'));
  assert.equal(shop.text('.drawer-quantity span'),'1','a new window starts at 1');
  await shop.click(shop.$('.product-drawer .drawer-close'));
  const [pickup,delivery]=shop.all('.shop-mode [role="radio"]');
  assert.equal(pickup.getAttribute('aria-checked'),'true');
  await shop.click(delivery);
  assert.equal(shop.text('.cart-panel .cp-head span'),'Lieferung');
  await shop.click(shop.$('.cart-panel .b'));
  assert.ok(shop.$('.checkout-shell'),'the cart column leads to the checkout');
  assert.match(shop.$('.choice-card.active').textContent,/LIEFERUNG/i,'with the order type chosen in the header');
 }finally{await shop.done()}
});

// Option images (docs/OPTION_RULES.md "Bilder der Optionen", migration 202611281201): an option whose product has a
// photo carries its square crop in the config (imagePath); the shop shows it in a group that shows images, also when the
// product is only an option (not in the shop's product list). A malformed name is not shown.
test('the dialog: an option image from the config is the square crop of the product photo; without one a text row',async()=>{
 const T='b0a20000-0000-4000-8000-00000000000a',SQ=`${T}/b0a2c000-0000-4000-8000-000000000033-square.webp`;
 const config={...CONFIG,items:CONFIG.items.map(i=>i.id==='trueffel'?{...i,imagePath:SQ,linkedProductId:'trueffel-only'}:i.id==='ketchup'?{...i,imagePath:'https://evil.example/x-square.webp'}:i)};
 const supabase=shopSupabase({rows:{tenants:[TENANT],categories:[{id:'cat',name:'Köfte',slug:'koefte',sort_order:0}],products:[product('koefte','Köfte im Brot',750,'cat')]},
  rpc:{get_storefront_food_info_v1:async()=>({data:FOOD,error:null}),get_product_options_v1:async()=>({data:config,error:null})}});
 supabase.storage={from:bucket=>({getPublicUrl:path=>({data:{publicUrl:`https://db.example/storage/v1/object/public/${bucket}/${path}`}})})};
 const shop=await mount(h(OrderingApp,{supabase}));
 try{
  await shop.click(shop.$('.product-button'));
  const toStep=name=>shop.click(shop.all('.option-steps button').find(b=>b.textContent.endsWith(name)));
  await toStep('Saucen');
  assert.equal(shop.choice('Trüffel-Mayo').querySelector('.choice-image img').getAttribute('src'),`https://db.example/storage/v1/object/public/product-images/${SQ}`);
  assert.equal(shop.choice('Ketchup').querySelector('.choice-image img').getAttribute('src'),'/img/ketchup.png','a foreign address is ignored, the image URL stays');
  await toStep('Extras');
  assert.equal(shop.choice('Käse').querySelector('.choice-image'),null,'a group without images');
 }finally{await shop.done()}
});
