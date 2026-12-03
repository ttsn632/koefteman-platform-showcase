// Menus in the shop (src/shopMenus.ts, src/MenuDialog.tsx, docs/MENUES.md): the menu section first, the menu card
// with the server's offer, the step-by-step dialog (slot, then the chosen product's options, then the summary), the
// cart line with its components and the server's VAT per rate (quote_cart_v1), the order RPC's component_options, the "Zum Menü machen" box and
// the other upselling suggestions (src/upsell.ts, docs/UPSELLING.md).
// The shop mounted in jsdom with a stubbed Supabase. No network.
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
const dir=mkdtempSync(join(tmpdir(),'shop-menus-'));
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

const M=await load('shopMenus.mjs');
const {cartComponents,storedLine}=await load('LineOptions.mjs');
const {cartLineFood}=await load('foodInfo.mjs');
const {orderItem}=await load('loyalty.mjs');
const {CART_STORAGE_KEY}=await load('shopStorage.mjs');
const {default:OrderingApp}=await load('OrderingApp.mjs');
const U=await load('upsell.mjs');
const {default:CheckoutFlow}=await load('CheckoutFlow.mjs');
const {createElement:h}=await import('react');

// The Köfte Menü of the spec (11,50 €): Hauptgericht (Köfte Classic 7,50 €, Chili 8,00 €), Beilage (Pommes 3,50 €,
// Salat 4,00 € at +1 €), Getränk (Cola 2,50 € at 19 %, Ayran 2,00 €), Extras (0 to 3, Extra Fleisch 3,00 € at +3 €,
// up to three times). The Köfte Classic has its sauce (required, 1 inklusive, max. 2) and Käse (+1 €, 19 %).
const group=(id,name,min,max,required,free=0)=>({id,name,description:null,minSelections:min,maxSelections:max,isRequired:required,freeSelectionCount:free,showImages:false,showDescriptions:false});
const item=(id,groupId,name,chargeCents,linkedProductId,taxRate=7,maxQuantity=1)=>({id,groupId,name,description:null,imageUrl:null,linkedProductId,chargeCents,taxRate,maxQuantity,defaultSelected:false});
const KOEFTE_OPTIONS={groups:[group('sauce','Sauce',0,2,true,1),group('extras','Extras',0,3,false)],
 items:[item('knoblauch','sauce','Knoblauch',50,'p-knoblauch'),item('ketchup','sauce','Ketchup',50,'p-ketchup'),item('kaese','extras','Käse',100,'p-kaese',19)]};
const NONE={groups:[],items:[]};
const CONFIG={pricingMode:'fixed_plus_surcharges',priceCents:1150,taxRate:7,
 slots:{groups:[group('main','Hauptgericht',1,1,true),group('side','Beilage',1,1,true),group('drink','Getränk',1,1,true),group('more','Extras',0,3,false)],
  items:[item('s-classic','main','Köfte Classic',0,'classic'),item('s-chili','main','Köfte Chili',0,'chili'),item('s-pommes','side','Pommes',0,'pommes'),item('s-salat','side','Salat',100,'salat'),
   item('s-cola','drink','Cola',0,'cola',19),item('s-ayran','drink','Ayran',0,'ayran'),item('s-fleisch','more','Extra Fleisch',300,'fleisch',7,3)]},
 products:{classic:{priceCents:750,taxRate:7,options:KOEFTE_OPTIONS},chili:{priceCents:800,taxRate:7,options:NONE},pommes:{priceCents:350,taxRate:7,options:NONE},
  salat:{priceCents:400,taxRate:7,options:NONE},cola:{priceCents:250,taxRate:19,options:NONE},ayran:{priceCents:200,taxRate:7,options:NONE},fleisch:{priceCents:300,taxRate:7,options:NONE}}};
const MENUS=[{productId:'menu',config:CONFIG,offer:{priceCents:1150,singleCents:1250,savingsCents:100,optionIds:['s-classic','s-pommes','s-ayran']},
 leads:[{itemId:'s-classic',productId:'classic',offer:{priceCents:1150,singleCents:1250,savingsCents:100}},{itemId:'s-chili',productId:'chili',offer:{priceCents:1150,singleCents:1300,savingsCents:150}},{itemId:'s-broken',productId:'x',offer:null}]},
 {productId:'broken',config:null}];
const menu=M.parseStorefrontMenus(MENUS)[0];

test('the RPC answer: a menu without a config and a lead without an offer are dropped',()=>{
 const menus=M.parseStorefrontMenus(MENUS);
 assert.deepEqual(menus.map(m=>m.productId),['menu']);
 assert.deepEqual(menus[0].leads.map(l=>l.itemId),['s-classic','s-chili']);
 assert.deepEqual(M.parseStorefrontMenus(null),[]);
});

test('the catalog: menus first, named like their category; a category with only menus goes; mixed categories make "Menüs"',()=>{
 const categories=[{id:'koefte',name:'Köfte'},{id:'combos',name:'Combos'},{id:'empty',name:'Leer'}];
 const p=(id,category_id)=>({id,category_id});
 const sections=M.catalogSections(categories,[p('classic','koefte'),p('menu','combos'),p('loose',null)],new Set(['menu']));
 assert.deepEqual(sections.map(s=>[s.id,s.name,s.products.map(x=>x.id),s.menus]),[['combos','Combos',['menu'],true],['koefte','Köfte',['classic'],false],['empty','Leer',[],false],['none','Weitere Gerichte',['loose'],false]]);
 const mixed=M.catalogSections(categories,[p('classic','koefte'),p('menu','combos'),p('lunch','koefte')],new Set(['menu','lunch']));
 assert.deepEqual(mixed.map(s=>[s.id,s.name,s.products.map(x=>x.id)]),[['menus','Menüs',['menu','lunch']],['koefte','Köfte',['classic']],['empty','Leer',[]]]);
 assert.deepEqual(M.catalogSections(categories,[p('classic','koefte')],new Set()).map(s=>s.id),['koefte','combos','empty'],'without menus as before');
});

test('the steps: per slot, then one step per option group of the product chosen there (Zutaten before Soße), then the summary; the first open step',()=>{
 assert.deepEqual(M.menuSteps(CONFIG,[]).map(s=>s.key),['slot:main','slot:side','slot:drink','slot:more','summary']);
 const units=[{itemId:'s-classic',options:['knoblauch']},{itemId:'s-pommes',options:[]}];
 assert.deepEqual(M.menuSteps(CONFIG,units).map(s=>s.key),['slot:main','options:main:0:extras','options:main:0:sauce','slot:side','slot:drink','slot:more','summary'],
  'the Extras (Zutaten) before the Sauce, whatever the config order');
 assert.equal(M.firstOpenStep(CONFIG,units).key,'slot:drink');
 assert.equal(M.firstOpenStep(CONFIG,[{itemId:'s-classic',options:[]}]).key,'options:main:0:sauce','the Köfte still needs its sauce');
 assert.deepEqual(M.stepCheck(CONFIG,[{itemId:'s-classic',options:['kaese']}],M.menuSteps(CONFIG,[{itemId:'s-classic',options:[]}])[1]).result.ok,true,'an options step checks its own group only');
 assert.equal(M.firstOpenStep(CONFIG,[...units,{itemId:'s-cola',options:[]}]).key,'summary');
 const check=M.stepCheck(CONFIG,[],M.menuSteps(CONFIG,[])[0]);
 assert.deepEqual(check.result,{ok:false,error:'too_few',groupId:'main'});
});

test('choosing: a single-choice slot swaps and the new product starts with its own defaults; options stay with their unit',()=>{
 let r=M.chooseSlotOption(CONFIG,[],'s-classic','toggle');
 assert.deepEqual(r.units,[{itemId:'s-classic',options:[]}]);
 r=M.chooseUnitOption(CONFIG,r.units,0,'knoblauch','toggle');
 r=M.chooseUnitOption(CONFIG,r.units,0,'kaese','toggle');
 assert.deepEqual(r.units[0].options,['knoblauch','kaese']);
 const withSide=M.chooseSlotOption(CONFIG,r.units,'s-salat','toggle').units;
 assert.deepEqual(withSide,[{itemId:'s-classic',options:['knoblauch','kaese']},{itemId:'s-salat',options:[]}],'another slot keeps the Köfte\'s options');
 assert.deepEqual(M.chooseSlotOption(CONFIG,withSide,'s-chili','toggle').units,[{itemId:'s-salat',options:[]},{itemId:'s-chili',options:[]}]);
 let extras=M.chooseSlotOption(CONFIG,[],'s-fleisch','add').units;
 extras=M.chooseSlotOption(CONFIG,extras,'s-fleisch','add').units;
 assert.equal(extras.length,2);
 const full=M.chooseSlotOption(CONFIG,[...extras,{itemId:'s-fleisch',options:[]}],'s-fleisch','add');
 assert.equal(full.units.length,3);
 assert.equal(full.error,'In „Extras“ sind maximal 3 Auswahlen möglich.');
});

test('a menu priced as the sum minus 10 % (migration 202610241702): no slot surcharges, the sum of the products less 10 %',()=>{
 // As product_menu_config sends a sum mode: the slots' options cost 0.
 const sum={...CONFIG,pricingMode:'sum_minus_percent',pricingPercent:10,slots:{...CONFIG.slots,items:CONFIG.slots.items.map(i=>({...i,chargeCents:0}))}};
 const units=[{itemId:'s-classic',options:['knoblauch','ketchup','kaese']},{itemId:'s-salat',options:[]},{itemId:'s-cola',options:[]}];
 assert.equal(M.menuRunningTotal(sum,units),1260+150,'(7,50 + 4,00 + 2,50) less 10 % = 12,60, plus the second sauce 0,50 and Käse 1,00');
 assert.equal(M.menuSavings(sum,units),140,'the 10 % off 14,00 €');
 const r=M.checkMenu(sum,units,false);
 assert.equal(r.ok,true);
 assert.equal(r.menuPriceCents,1260);
 assert.equal(r.chargeCents,150);
 assert.deepEqual(r.options.filter(o=>'includedCents' in o).map(o=>o.includedCents),[675,360,225]);
 const reward=M.checkMenu(sum,units,true);
 assert.equal(reward.menuPriceCents,0,'a reward waives the menu price in a sum mode too');
 assert.equal(reward.chargeCents,150,'and costs only the options');
 assert.equal(M.menuRunningTotal(M.chargedMenu(sum,true),units),150);
 assert.equal(M.menuRunningTotal(sum,[{itemId:'s-chili',options:[]}]),720,'while incomplete: the chosen products less 10 %');
});

test('the shop dialog in a sum mode: a slot tile shows no surcharge the menu does not charge, and choosing it leaves the total',async()=>{
 const {MenuDialog}=await load('MenuDialog.mjs');
 const sum={...CONFIG,pricingMode:'sum_minus_percent',pricingPercent:10};
 const s=await mount(h('div',{className:'product-drawer'},h(MenuDialog,{menu:{config:sum,offer:null},product:{id:'menu',name:'Köfte Menü',description:null},foodInfo:null,foodError:'',currency:'EUR',
  reward:null,editing:false,initialUnits:[{itemId:'s-classic',options:[]}],initialStep:'slot:side',initialNote:'',onAdd(){},onShowAllergens(){}})));
 try{
  assert.equal(s.choice('Salat').querySelector('.choice-price').textContent,'inklusive','the raw +1,00 € of the slot is not charged in a sum mode');
  await pick(s,'Salat');
  assert.equal(s.text('.drawer-total'),'GESAMT · 10,35 €inkl. MwSt.','(7,50 + 4,00) less 10 %, no slot surcharge');
 }finally{await s.done()}
});

test('price, saving and the cart line of the spec menu: Köfte Classic (Knoblauch, Ketchup, Käse), Salat +1 €, Cola',()=>{
 const units=[{itemId:'s-classic',options:['knoblauch','ketchup','kaese']},{itemId:'s-salat',options:[]},{itemId:'s-cola',options:[]}];
 assert.equal(M.menuRunningTotal(CONFIG,units),1400,'11,50 + Salat 1,00 + second sauce 0,50 + Käse 1,00');
 assert.equal(M.menuSavings(CONFIG,units),150,'7,50 + 4,00 + 2,50 on their own against 11,50 + 1,00');
 const r=M.checkMenu(CONFIG,units,false);
 assert.equal(r.ok,true);
 const parts=M.menuCartParts(CONFIG,r.options);
 assert.deepEqual(parts.options.map(o=>[o.id,o.price_delta_cents,o.included_cents,o.linked_product_id]),[['s-classic',0,664,'classic'],['s-salat',100,265,'salat'],['s-cola',0,221,'cola']]);
 assert.deepEqual(parts.component_options.map(l=>l.map(o=>[o.id,o.price_delta_cents,o.linked_product_id])),[[['knoblauch',0,'p-knoblauch'],['ketchup',50,'p-ketchup'],['kaese',100,'p-kaese']],[],[]]);
 assert.deepEqual(M.lineUnits(parts),units);
 assert.equal(M.checkMenu(CONFIG,units,true).options.filter(o=>'includedCents' in o).every(o=>o.includedCents===0),true,'a reward waives the menu price');
 // The order RPC's line.
 const line={product:{id:'menu'},quantity:1,unit_total_cents:1400,...parts};
 assert.deepEqual(orderItem({...line,product:{id:'menu'},preparation_note:' ohne Zwiebeln '}),{product_id:'menu',quantity:1,option_ids:['s-classic','s-salat','s-cola'],
  component_options:[['knoblauch','ketchup','kaese'],[],[]],preparation_note:'ohne Zwiebeln'});
 assert.equal('component_options' in orderItem({product:{id:'cola'},quantity:1,options:[]}),false,'not for other products');
});

test('display: components with their options, repeats without options as one row; a placed line read back the same way',()=>{
 const o=(id,name,cents=0)=>({id,name,price_delta_cents:cents});
 const rows=cartComponents({options:[o('s-classic','Köfte Classic'),o('s-fleisch','Extra Fleisch',300),o('s-fleisch','Extra Fleisch',300)],component_options:[[o('knoblauch','Knoblauch'),o('kaese','Käse',100)],[],[]]});
 assert.deepEqual(rows.map(r=>[r.name,r.count,r.cents,r.options.map(x=>x.name)]),[['Köfte Classic',1,0,['Knoblauch','Käse']],['Extra Fleisch',2,600,[]]]);
 const stored=[{id:'s-classic',name:'Köfte Classic',price_delta_cents:0,included_cents:664,product_id:'classic'},{id:'knoblauch',name:'Knoblauch',parent_id:'s-classic',price_delta_cents:0},{id:'s-cola',name:'Cola',price_delta_cents:0,included_cents:221,product_id:'cola'}];
 assert.deepEqual(storedLine(stored),{options:[o('s-classic','Köfte Classic'),o('s-cola','Cola')],component_options:[[o('knoblauch','Knoblauch')],[]]});
 assert.deepEqual(storedLine([o('ketchup','Ketchup',50)]),{options:[o('ketchup','Ketchup',50)]});
});

test('allergens: a menu needs no declaration of its own, every chosen product and option does',()=>{
 const none={allergens:[],additives:[]};
 const info={allergens:[],additives:[],products:{},optionItems:{'s-classic':none,knoblauch:none}};
 const line={product:{id:'menu',name:'Köfte Menü'},options:[{id:'s-classic',name:'Köfte Classic'}],component_options:[[{id:'knoblauch',name:'Knoblauch'}]]};
 assert.equal(cartLineFood(info,line).declared,true);
 assert.deepEqual(cartLineFood(info,{...line,component_options:[[{id:'ketchup',name:'Ketchup'}]]}).missing,['Ketchup']);
 assert.equal(cartLineFood(info,{...line,component_options:undefined}).declared,false,'not a menu line: the product needs its own');
});

const TENANT={id:'tenant-a',name:'Köfteman',currency:'EUR',domain:'koefteman.de'};
const product=(id,name,cents,category_id,tax_rate=7)=>({id,category_id,name,description:null,price_cents:cents,selling_price_gross_cents:cents,tax_rate,image_url:null,sort_order:0});
const none={allergens:[],additives:[]};
const FOOD={allergens:[],additives:[],products:Object.fromEntries(['classic','chili','pommes','salat','cola','ayran','fleisch'].map(id=>[id,none])),
 optionItems:Object.fromEntries([...CONFIG.slots.items,...KOEFTE_OPTIONS.items].map(i=>[i.id,none]))};
function shop(withProduct=p=>p){
 return shopSupabase({rows:{tenants:[TENANT],categories:[{id:'koefte',name:'Köfte',slug:'koefte',sort_order:0},{id:'drinks',name:'Getränke',slug:'getraenke',sort_order:1},{id:'menus',name:'Menüs',slug:'menues',sort_order:9}],
  products:[product('classic','Köfte Classic',750,'koefte'),product('chili','Köfte Chili',800,'koefte'),product('cola','Cola',250,'drinks',19),product('menu','Köfte Menü',1150,'menus')].map(withProduct)},
  rpc:{get_storefront_food_info_v1:async()=>({data:FOOD,error:null}),get_storefront_menus_v1:async()=>({data:MENUS,error:null}),
   get_product_options_v1:async({p_product_id})=>({data:p_product_id==='classic'?KOEFTE_OPTIONS:NONE,error:null}),quote_cart_v1:async()=>({data:QUOTE,error:null}),
   get_upsell_suggestion_v1:async args=>({data:UPSELL(args),error:null}),accept_upsell_suggestion_v1:async()=>({data:{accepted:true},error:null})}});
}
// get_upsell_suggestion_v1 as the server answers for the default rule (the best menu of a main dish), "Cola zur Köfte"
// on adding a Köfte Classic and "Köfte Chili" before paying; nothing in the cart.
const offer={impressionId:'',ruleId:'',headline:null,imageUrl:null,needsOptions:false};
function UPSELL({p_step,p_product_id}){
 const lead=p_step==='product'&&MENUS[0].leads.find(l=>l.productId===p_product_id&&l.offer);
 if(lead)return {...offer,impressionId:`i-menu-${p_product_id}`,ruleId:'r-menu',step:'product',kind:'menu',productId:'menu',productName:'Köfte Menü',
  priceCents:lead.offer.priceCents,savingsCents:lead.offer.savingsCents,needsOptions:true,leadItemId:lead.itemId};
 if(p_step==='add'&&p_product_id==='classic')return {...offer,impressionId:'i-add',ruleId:'r-cola',step:'add',kind:'product',productId:'cola',productName:'Cola',priceCents:250};
 if(p_step==='checkout')return {...offer,impressionId:'i-checkout',ruleId:'r-chili',step:'checkout',headline:'Lust auf mehr?',kind:'product',productId:'chili',productName:'Köfte Chili',priceCents:800};
 return null;
}
// quote_cart_v1's answer for the spec menu (Köfte Classic with Knoblauch, Ketchup, Käse; Salat; Cola): the Käse and the Cola at 19 %.
const QUOTE={ok:true,orderType:'pickup',lines:[{productId:'menu',lineTotalCents:1400}],subtotalCents:1400,discounts:[],discountCents:0,delivery:null,deliveryFeeCents:0,
 deliveryDiscountCents:0,totalCents:1400,vatBreakdown:{rates:[{rate:7,grossCents:1079,netCents:1008,vatCents:71},{rate:19,grossCents:321,netCents:270,vatCents:51}],grossCents:1400,netCents:1278,vatCents:122}};
const pick=async(s,name)=>{const c=s.choice(name);await s.click(c.querySelector('input')??c.querySelector('button[aria-label$="hinzufügen"]'))};
const button=(s,text)=>s.all('.product-drawer button').find(b=>b.textContent.trim().startsWith(text));
const toStep=async(s,name)=>s.click(s.all('.option-steps button').find(b=>b.textContent.endsWith(name)));
const parts=s=>s.all('.menu-part').map(b=>b.textContent.replace(/\s/g,' '));

test('the shop: menus first with their offer; the dialog step by step, the Köfte\'s options after its slot, the cart line',async()=>{
 const supabase=shop();
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  assert.deepEqual(s.all('.category-title').map(e=>e.textContent),['Menüs','Köfte','Getränke'],'the menu category comes first although it is sorted last');
  assert.deepEqual(s.all('.category-nav a').map(e=>e.textContent),['Menüs','Köfte','Getränke'],'the sticky bar names the same sections');
  assert.equal(s.text('#category-menus .mc-cap .price'),'11,50 €');
  assert.equal(s.text('#category-menus .mc-cap .was'),'12,50 €');
  assert.equal(s.text('#category-menus .mc-save'),'Du sparst 1,00 €','without a banner the neutral card names the saving');
  await s.click(s.$('#category-menus .mc-hit'));
  assert.ok(!supabase.calls.some(([name,args])=>name==='get_product_options_v1'&&args.p_product_id==='menu'),'a menu is not opened as a product');
  assert.equal(s.text('.menu-progress-title'),'Schritt 1 von 5 · Hauptgericht wählen');
  assert.equal(s.$('.menu-progress-title').getAttribute('aria-live'),'polite','the step is announced');
  const segments=()=>s.all('.menu-steps button').map(b=>[b.getAttribute('aria-label'),b.getAttribute('aria-current'),b.disabled]);
  assert.deepEqual(segments(),[['Schritt 1: Hauptgericht','step',false],['Schritt 2: Beilage',null,true],['Schritt 3: Getränk',null,true],['Schritt 4: Extras',null,true],['Schritt 5: Übersicht',null,true]],
   'one segment per slot and the summary; later ones open once the steps before them pass');
  assert.deepEqual(parts(s),['HHauptgerichtHauptgericht wählen','BBeilageBeilage wählen','🥤GetränkGetränk wählen','EExtrasExtras wählen'],'the parts on top, the drink without a picture');
  await s.click(button(s,'WEITER'));
  assert.equal(s.text('.selection-error'),'Bitte wähle mindestens 1 Option für „Hauptgericht“.');
  await pick(s,'Köfte Classic');
  await s.click(button(s,'WEITER'));
  assert.equal(s.text('.menu-progress-title'),'Schritt 1 von 5 · Extras für Köfte Classic','the options of a dish belong to its slot, Zutaten first');
  assert.equal(parts(s)[0],'HHauptgerichtKöfte Classic');
  assert.equal(s.$('.menu-part[aria-current="step"]').textContent.startsWith('H'),true,'the current part');
  await pick(s,'Käse');
  await s.click(button(s,'WEITER'));
  assert.equal(s.text('.menu-progress-title'),'Schritt 1 von 5 · Sauce für Köfte Classic','then the sauce');
  await pick(s,'Knoblauch');await pick(s,'Ketchup');
  assert.equal(s.text('.drawer-total'),'GESAMT · 13,00 €inkl. MwSt.');
  await s.click(button(s,'WEITER'));
  await pick(s,'Salat');await s.click(button(s,'WEITER'));
  await pick(s,'Cola');await s.click(button(s,'WEITER'));
  assert.equal(s.text('.menu-progress-title'),'Schritt 4 von 5 · Extras wählen');
  assert.deepEqual(s.all('.menu-steps li').map(li=>li.className),['is-done','is-done','is-done','is-current',''],'done, current, open');
  assert.deepEqual(parts(s).slice(0,3),['HHauptgerichtKöfte Classic (Käse, Knoblauch, Ketchup)','BBeilageSalat','🥤GetränkCola'],'each part with what is chosen, in the order chosen');
  assert.deepEqual(s.all('.menu-part').map(b=>b.classList.contains('is-done')),[true,true,true,false]);
  await s.click(button(s,'WEITER'));
  assert.equal(s.text('.menu-progress-title'),'Schritt 5 von 5 · Übersicht');
  assert.equal(s.$('.menu-part[aria-current="step"]'),null,'the summary is no part');
  assert.equal(s.$('.menu-steps [aria-current="step"]').getAttribute('aria-label'),'Schritt 5: Übersicht');
  await s.click(s.all('.menu-steps button')[1]);
  assert.equal(s.text('.menu-progress-title'),'Schritt 2 von 5 · Beilage wählen','a done segment jumps back to its step');
  await s.click(s.all('.menu-steps button')[4]);
  assert.equal(s.text('.menu-summary-lines'),'Köfte Classic+ Knoblauch+ Ketchup · 0,50 €+ Käse · 1,00 €Salat · +1,00 €Cola');
  assert.equal(s.text('.menu-save-note'),'Du sparst 1,50 € gegenüber dem Einzelkauf.');
  await s.click(button(s,'IN DEN WARENKORB'));
  assert.equal(s.text('.cart-line-top'),'Köfte Menü14,00 €');
  await s.wait(200);
  const quoted=supabase.calls.filter(([name])=>name==='quote_cart_v1').at(-1)[1];
  assert.deepEqual(quoted.p_items,[{product_id:'menu',quantity:1,option_ids:['s-classic','s-salat','s-cola'],component_options:[['knoblauch','ketchup','kaese'],[],[]],preparation_note:null}],'the server prices the menu line with its components');
  assert.deepEqual(s.all('.cart-drawer .vat-summary dt').map(dt=>`${dt.textContent} ${dt.nextSibling.textContent}`.replace(/\s/g,' ')),['enthaltene MwSt. 7 % 0,71 €','enthaltene MwSt. 19 % 0,51 €']);
  // Tapping the line opens it again on the summary.
  await s.click(s.$('.cart-line-edit'));
  assert.equal(s.text('.product-drawer .drawer-label'),'POSITION BEARBEITEN');
  assert.ok(s.$('.menu-summary'));
 }finally{await s.done()}
});

test('"Zum Menü machen": the box at a main dish opens the menu on the next open step with the dish and its options',async()=>{
 const supabase=shop();
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  const open=async name=>s.click(s.all('.product-button').find(b=>b.textContent.includes(name)));
  await open('Köfte Chili');
  assert.equal(s.text('.make-menu'),'ALS MENÜKöfte Menü für 11,50 €+ Beilage und Getränk für 3,50 € mehrDu sparst 1,50 €ZUM MENÜ MACHEN →');
  await s.click(s.$('.drawer-close'));
  await open('Cola');
  assert.equal(s.$('.make-menu'),null,'only for a main dish');
  await s.click(s.$('.drawer-close'));
  await open('Köfte Classic');
  await toStep(s,'Sauce');
  await pick(s,'Ketchup');
  await s.click(s.$('.make-menu-button'));
  assert.equal(s.text('.product-drawer h2'),'Köfte Menü');
  assert.equal(s.text('.menu-progress-title'),'Schritt 2 von 5 · Beilage wählen');
  assert.equal(parts(s)[0],'HHauptgerichtKöfte Classic (Ketchup)');
  assert.deepEqual(supabase.calls.filter(([name])=>name==='get_upsell_suggestion_v1').map(([,a])=>[a.p_step,a.p_product_id]),
   [['product','chili'],['product','cola'],['product','classic']],'one product-window suggestion per opening of a product, none for the menu itself');
  // The menu added: the suggestion is reported with the line as the order sends it, once.
  await pick(s,'Salat');await s.click(button(s,'WEITER'));
  await pick(s,'Cola');await s.click(button(s,'WEITER'));
  await s.click(button(s,'WEITER'));
  await s.click(button(s,'IN DEN WARENKORB'));
  assert.equal(s.text('.cart-line-top'),'Köfte Menü12,50 €');
  assert.deepEqual(supabase.calls.filter(([name])=>name==='accept_upsell_suggestion_v1').map(([,a])=>a),[{p_tenant_id:'tenant-a',p_impression_id:'i-menu-classic',
   p_item:{product_id:'menu',quantity:1,option_ids:['s-classic','s-salat','s-cola'],component_options:[['ketchup'],[],[]],preparation_note:null}}]);
 }finally{await s.done()}
});

test('upselling: one suggestion on adding, none twice, taken straight into the cart and reported; one before paying',async()=>{
 const supabase=shop();
 const s=await mount(h(OrderingApp,{supabase}));
 const accepts=()=>supabase.calls.filter(([name])=>name==='accept_upsell_suggestion_v1').map(([,a])=>a);
 try{
  await s.click(s.all('.product-button').find(b=>b.textContent.includes('Köfte Classic')));
  await toStep(s,'Sauce');
  await pick(s,'Knoblauch');
  await s.click(s.$('.add-button'));
  assert.equal(s.text('.cart-drawer .upsell-title'),'Dazu Cola?');
  assert.equal(s.text('.cart-drawer .upsell-detail'),'Cola · 2,50 €');
  assert.deepEqual(supabase.calls.filter(([name,a])=>name==='get_upsell_suggestion_v1'&&a.p_step==='add').map(([,a])=>[a.p_product_id,a.p_items.map(i=>i.product_id)]),[['classic',['classic']]]);
  assert.deepEqual(accepts(),[],'the menu box was not taken');
  await s.click(s.$('.cart-drawer .upsell-card .make-menu-button'));
  assert.deepEqual(s.all('.cart-line-top').map(e=>e.textContent.replace(/\s/g,' ')),['Köfte Classic7,50 €','Cola2,50 €']);
  assert.equal(s.$('.cart-drawer .upsell-card'),null,'taken: gone');
  assert.deepEqual(accepts(),[{p_tenant_id:'tenant-a',p_impression_id:'i-add',p_item:{product_id:'cola',quantity:1,option_ids:[],preparation_note:null}}]);
  // The cart opened again: the cart step (nothing to suggest here); not again on changing a quantity.
  await s.click(s.$('.drawer-close'));
  await s.click(s.$('.cart-trigger'));
  await s.click(s.all('.quantity-control button')[1]);
  assert.deepEqual(supabase.calls.filter(([name])=>name==='get_upsell_suggestion_v1').map(([,a])=>a.p_step),['product','add','cart']);
  assert.equal(s.$('.cart-drawer .upsell-card'),null);
  // Before paying: the restaurant's headline; "Nein, danke" hides it.
  await s.click(s.$('.checkout-button'));
  assert.equal(s.text('.checkout-summary-column .upsell-title'),'Lust auf mehr?');
  assert.equal(s.text('.checkout-summary-column .upsell-detail'),'Köfte Chili · 8,00 €');
  await s.click(s.$('.upsell-dismiss'));
  assert.equal(s.$('.upsell-card'),null);
  assert.equal(accepts().length,1);
 }finally{await s.done()}
});

// An upsell or a reward added without the product window: it takes the options an untouched window has, and since the
// captain's decision of 28.11.2026 nothing is preselected, whatever defaultSelected says: no options at all.
const POMMES_BROETCHEN={groups:[group('saucen','Saucen',0,2,false)],
 items:[{...item('pb-ketchup','saucen','Ketchup',0,null),defaultSelected:true},{...item('pb-mayo','saucen','Mayo',0,null),defaultSelected:true},item('pb-chili','saucen','Chili',0,null)]};
const pbReward={promotionId:'p4',source:'automatic',label:'1 Köfte → Pommesbrötchen gratis',code:null,type:'buy_x_get_y',percent:100,quantity:1,
 missingQuantity:1,chosenProductId:null,applied:false,products:[{productId:'pb',productName:'Pommesbrötchen',priceCents:450,needsOptions:false}]};
function defaultsShop(rpc={}){
 return shopSupabase({session:REGISTERED,rows:{tenants:[TENANT],categories:[{id:'koefte',name:'Köfte',slug:'koefte',sort_order:0},{id:'drinks',name:'Getränke',slug:'getraenke',sort_order:1}],
  products:[product('classic','Köfte Classic',750,'koefte'),product('pb','Pommesbrötchen',450,'koefte'),product('cola','Cola',250,'drinks',19)]},
  rpc:{get_storefront_food_info_v1:async()=>({data:{...FOOD,products:{...FOOD.products,pb:none},optionItems:{...FOOD.optionItems,'pb-ketchup':none,'pb-mayo':none,'pb-chili':none}},error:null}),
   get_storefront_menus_v1:async()=>({data:[],error:null}),get_product_options_v1:async({p_product_id})=>({data:p_product_id==='pb'?POMMES_BROETCHEN:NONE,error:null}),
   quote_cart_v1:async()=>({data:QUOTE,error:null}),accept_upsell_suggestion_v1:async()=>({data:{accepted:true},error:null}),...rpc}});
}
const storedCart=()=>JSON.parse(localStorage.getItem(CART_STORAGE_KEY)).map(line=>[line.product.id,line.options.map(o=>o.id)]);

test('upselling: "+ HINZUFÜGEN" adds the product as an untouched window would (nothing preselected) and reports it',async()=>{
 const supabase=defaultsShop({get_upsell_suggestion_v1:async({p_step,p_product_id})=>({data:p_step==='add'&&p_product_id==='cola'?{...offer,impressionId:'i-pb',ruleId:'r-pb',step:'add',kind:'product',
  productId:'pb',productName:'Pommesbrötchen',priceCents:450}:null,error:null})});
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  await s.click(s.all('.product-button').find(b=>b.textContent.includes('Cola')));
  await s.click(s.$('.add-button'));
  assert.equal(s.text('.cart-drawer .upsell-title'),'Dazu Pommesbrötchen?');
  await s.click(s.$('.cart-drawer .upsell-card .make-menu-button'));
  assert.equal(s.$('.product-drawer.is-open'),null,'no product window');
  assert.deepEqual(storedCart(),[['cola',[]],['pb',[]]]);
  assert.deepEqual(supabase.calls.filter(([name])=>name==='accept_upsell_suggestion_v1').map(([,a])=>a.p_item),
   [{product_id:'pb',quantity:1,option_ids:[],preparation_note:null}]);
 }finally{await s.done()}
});

test('checkout: a buy-X-get-Y reward without required options goes into the cart without options (nothing preselected)',async()=>{
 const supabase=defaultsShop({quote_cart_v1:async()=>({data:{...QUOTE,rewards:[pbReward]},error:null})});
 const s=await mount(h(OrderingApp,{supabase}),[{id:'l1',product:{id:'classic',name:'Köfte Classic',image_url:null},options:[],unit_total_cents:750,quantity:1,preparation_note:''}]);
 try{
  await s.click(s.$('.cart-icon-trigger'));
  await s.click(s.$('.checkout-button'));
  await s.wait(200);
  await s.click(s.$('.reward-offer-product'));
  assert.deepEqual(storedCart(),[['classic',[]],['pb',[]]]);
 }finally{await s.done()}
});

test('checkout: a menu line sends its slot choice and its components\' options, and shows the components',async()=>{
 const o=(id,name,cents,linked,included)=>({id,group_id:'g',name,price_delta_cents:cents,linked_product_id:linked,...(included===undefined?{}:{included_cents:included})});
 const cart=[{id:'l1',product:{id:'menu',name:'Köfte Menü',image_url:null},options:[o('s-classic','Köfte Classic',0,'classic',639),o('s-pommes','Pommes',0,'pommes',298),o('s-cola','Cola',0,'cola',213)],
  component_options:[[o('knoblauch','Knoblauch',0,'p-knoblauch')],[],[]],unit_total_cents:1150,quantity:2}];
 const supabase=shopSupabase({session:REGISTERED,rows:{products:[product('menu','Köfte Menü',1150,'menus'),product('classic','Köfte Classic',750,'koefte'),product('pommes','Pommes',350,'koefte'),product('cola','Cola',250,'drinks',19)]},
  rpc:{get_storefront_menus_v1:async()=>({data:MENUS,error:null}),create_public_order_secure_v2:async()=>({data:{orderId:'o1',orderNumber:'1',totalCents:2300,deliveryFeeCents:0,vatBreakdown:null},error:null}),
   quote_cart_v1:async()=>({data:{...QUOTE,lines:[{productId:'menu',lineTotalCents:2300}],subtotalCents:2300,totalCents:2300,
    vatBreakdown:{rates:[{rate:7,grossCents:1876,netCents:1753,vatCents:123},{rate:19,grossCents:424,netCents:356,vatCents:68}],grossCents:2300,netCents:2109,vatCents:191}},error:null})}});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart,foodInfo:FOOD,onBack(){},onFinished(){}}));
 try{
  await checkout.wait(200);
  assert.deepEqual(checkout.all('.summary-line .line-component').map(e=>e.textContent),['Köfte Classic+ Knoblauch','Pommes','Cola']);
  assert.deepEqual(checkout.all('.sticky-summary .vat-summary dt').map(dt=>`${dt.textContent} ${dt.nextSibling.textContent}`.replace(/\s/g,' ')),['enthaltene MwSt. 7 % 1,23 €','enthaltene MwSt. 19 % 0,68 €'],'the server\'s breakdown');
  await checkout.type(checkout.$('input[autocomplete="name"]'),'Ayşe Yılmaz');
  await checkout.type(checkout.$('input[autocomplete="email"]'),'ayse@example.de');
  await checkout.type(checkout.$('input[autocomplete="tel"]'),'0301234567');
  await checkout.submit(checkout.$('form.checkout-grid'));
  const call=supabase.calls.find(([name])=>name==='create_public_order_secure_v2');
  assert.deepEqual(call[1].p_items,[{product_id:'menu',quantity:2,option_ids:['s-classic','s-pommes','s-cola'],component_options:[['knoblauch'],[],[]],preparation_note:null}]);
 }finally{await checkout.done()}
});

test('menus that cannot be loaded are left out of the catalog, not offered as plain products',async()=>{
 const supabase=shopSupabase({rows:{tenants:[TENANT],categories:[{id:'koefte',name:'Köfte',slug:'koefte',sort_order:0},{id:'menus',name:'Menüs',slug:'menues',sort_order:9}],
  products:[product('classic','Köfte Classic',750,'koefte'),product('menu','Köfte Menü',1150,'menus')],product_bundles:[{product_id:'menu'}]},
  rpc:{get_storefront_food_info_v1:async()=>({data:FOOD,error:null}),get_storefront_menus_v1:async()=>({data:null,error:{message:'unavailable'}}),
   get_product_options_v1:async()=>({data:NONE,error:null})}});
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  assert.equal(s.$('.ordering-error'),null);
  assert.deepEqual(s.all('.product-button').map(b=>b.textContent.includes('Köfte Menü')),[false],'only the Köfte Classic is listed');
  assert.equal(s.$('.make-menu'),null);
 }finally{await s.done()}
});

test('a stored menu line whose menu cannot be loaded stays as it is: no plain dialog, a notice, still removable and sent with its components',async()=>{
 const o=(id,name,cents,linked,included)=>({id,group_id:'g',name,price_delta_cents:cents,linked_product_id:linked,...(included===undefined?{}:{included_cents:included})});
 const stored=[{id:'l1',product:{id:'menu',name:'Köfte Menü',image_url:null},options:[o('s-classic','Köfte Classic',0,'classic',639),o('s-pommes','Pommes',0,'pommes',298),o('s-cola','Cola',0,'cola',213)],
  component_options:[[o('knoblauch','Knoblauch',0,'p-knoblauch')],[],[]],unit_total_cents:1150,quantity:1,preparation_note:''}];
 const supabase=shopSupabase({rows:{tenants:[TENANT],categories:[{id:'koefte',name:'Köfte',slug:'koefte',sort_order:0}],products:[product('classic','Köfte Classic',750,'koefte')],product_bundles:[{product_id:'menu'}]},
  rpc:{get_storefront_food_info_v1:async()=>({data:FOOD,error:null}),get_storefront_menus_v1:async()=>({data:null,error:{message:'unavailable'}})}});
 const s=await mount(h(OrderingApp,{supabase}),stored);
 try{
  await s.click(s.$('.cart-icon-trigger'));
  await s.click(s.$('.cart-line-edit'));
  assert.equal(s.$('.product-drawer.is-open'),null,'the plain product dialog stays closed');
  assert.ok(!supabase.calls.some(([name])=>name==='get_product_options_v1'));
  assert.equal(s.text('.cart-line [role="status"]'),'Dieses Menü kann gerade nicht bearbeitet werden. Du kannst es entfernen oder so bestellen.');
  assert.deepEqual(JSON.parse(localStorage.getItem(CART_STORAGE_KEY))[0].component_options,stored[0].component_options,'the line keeps its components');
  await s.click(s.$('.remove-line'));
  assert.equal(s.$('.cart-line'),null);
 }finally{await s.done()}
});

test('upselling: the server\'s suggestion is read strictly; the restaurant\'s headline wins over the shop\'s text',()=>{
 const base={impressionId:'i',ruleId:'r',step:'add',headline:null,kind:'product',productId:'p',productName:'Ayran',imageUrl:null,priceCents:200,needsOptions:false};
 assert.deepEqual(U.parseSuggestion(base),{...base,savingsCents:0,leadItemId:null});
 assert.equal(U.parseSuggestion(null),null);
 assert.equal(U.parseSuggestion({code:'rate_limited',retryAfterSeconds:3}),null,'rate limited');
 assert.equal(U.parseSuggestion({...base,priceCents:2.5}),null,'a price in whole cents only');
 assert.equal(U.parseSuggestion({...base,step:'banner'}),null,'unknown step');
 assert.equal(U.parseSuggestion({...base,kind:'menu'}),null,'a menu needs its main dish');
 assert.equal(U.parseSuggestion({...base,kind:'menu',leadItemId:'s',savingsCents:150}).savingsCents,150);
 assert.deepEqual(['add','cart','checkout'].map(step=>U.suggestionTitle({...base,step})),['Dazu Ayran?','Passt dazu: Ayran','Noch Ayran dazu?']);
 assert.equal(U.suggestionTitle({...base,headline:'Dazu ein Ayran?'}),'Dazu ein Ayran?');
 assert.deepEqual(U.pendingFor({impressionId:'i',productId:'p'},'p'),{impressionId:'i',productId:'p'});
 assert.equal(U.pendingFor({impressionId:'i',productId:'p'},'q'),null);
});

// A Supabase client for the shop (as in product-options.test.mjs): rows per table, rpc answers per name. An eq filter applies to rows that have the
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
// phone: the window answers matchMedia as a phone (below 640 px) would; without it jsdom has no matchMedia (a wide screen).
async function mount(element,storedCart,{phone=false}={}){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://koefteman.de/',pretendToBeVisual:true}).window;
 const keys=['window','document','localStorage','sessionStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 if(storedCart)win.localStorage.setItem(CART_STORAGE_KEY,JSON.stringify(storedCart));
 if(phone)win.matchMedia=query=>({matches:/max-width: 639px/.test(query),media:query,addEventListener(){},removeEventListener(){}});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const settle=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 await act(async()=>{root.render(element)});await settle();
 const $=selector=>container.querySelector(selector);
 const choice=name=>[...container.querySelectorAll('.product-drawer .choice')].find(c=>c.querySelector('.choice-copy > span')?.textContent.startsWith(name));
 return {$,settle,choice,wait:ms=>act(()=>new Promise(resolve=>setTimeout(resolve,ms))),
  all:selector=>[...container.querySelectorAll(selector)],
  text:selector=>$(selector)?.textContent.replace(/\s/g,' ')??null,
  async click(el){await act(async()=>{el.dispatchEvent(new win.MouseEvent('click',{bubbles:true}))});await settle()},
  async type(el,value){await act(async()=>{Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new win.Event('input',{bubbles:true}))})},
  async submit(form){await act(async()=>{form.dispatchEvent(new win.Event('submit',{bubbles:true,cancelable:true}))});await settle()},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}


// Menu banners (docs/MENU_BANNER.md): get_storefront_menus_v1 names the two crops in the public bucket menu-banners.
const BT='b0a20000-0000-4000-8000-00000000000a',BR='b0a2b000-0000-4000-8000-000000000022';
const BANNER={carousel:`${BT}/${BR}-carousel.webp`,card:`${BT}/${BR}-card.webp`};
const publicUrl=path=>`https://db.example/storage/v1/object/public/menu-banners/${path}`;

test('banner: both crops become public addresses; a malformed, swapped or foreign name, or no Storage client, means no banner',()=>{
 const parse=(banner,url=publicUrl)=>M.parseStorefrontMenus([{...MENUS[0],banner}],url)[0].banner;
 assert.deepEqual(parse(BANNER),{carousel:publicUrl(BANNER.carousel),card:publicUrl(BANNER.card)});
 assert.equal(parse(null),null);
 assert.equal(M.parseStorefrontMenus([{...MENUS[0],banner:BANNER}])[0].banner,null,'no Storage client');
 assert.equal(parse({carousel:BANNER.card,card:BANNER.carousel}),null,'swapped');
 assert.equal(parse({...BANNER,card:`${BT}/../x-card.webp`}),null,'path');
 assert.equal(parse({...BANNER,carousel:'https://evil.example/x-carousel.webp'}),null,'address');
 assert.equal(parse({carousel:BANNER.carousel}),null,'one crop');
});

test('the shop on a phone: the menus as tiles, two in a row, the banner\'s card crop whole with name and price below; a tap opens the menu dialog',async()=>{
 const withBanner=shop();
 withBanner.storage={from:bucket=>({getPublicUrl:path=>({data:{publicUrl:`https://db.example/storage/v1/object/public/${bucket}/${path}`}})})};
 const plain=withBanner.rpc;withBanner.rpc=async(name,args)=>name==='get_storefront_menus_v1'?(withBanner.calls.push([name,args]),{data:[{...MENUS[0],banner:BANNER},MENUS[1]],error:null}):plain.call(withBanner,name,args);
 let s=await mount(h(OrderingApp,{supabase:withBanner}),undefined,{phone:true});
 try{
  assert.equal(s.$('#category-menus .mrow'),null,'nothing to swipe on a phone');
  assert.equal(s.$('#category-menus .mrow-btn'),null);
  const tiles=s.all('#category-menus .mgrid > .mc.tile');
  assert.equal(tiles.length,1);
  assert.equal(tiles[0].querySelector('.mc-img').getAttribute('src'),publicUrl(BANNER.card),'the card crop (4:3) on the tile');
  assert.equal(s.text('#category-menus .mc-cap b'),'Köfte Menü','the tile names the menu below its banner');
  assert.equal(s.text('#category-menus .mc-cap .was'),'12,50 €');
  assert.equal(s.text('#category-menus .mc-cap .price'),'11,50 €');
  assert.equal(tiles[0].querySelector('.mc-hit .sr-only').textContent.replace(/\s/g,' '),'Köfte Menü für 11,50 €, statt 12,50 €. Menü zusammenstellen');
  assert.equal(tiles[0].querySelector('.mc-cap').closest('button'),tiles[0].querySelector('.mc-hit'),'name and price are part of the tile\'s button');
  assert.equal(tiles[0].querySelector('.mc-cap').getAttribute('aria-hidden'),'true','the button names menu and price once');
  await s.click(tiles[0].querySelector('.mc-cap .price'));
  assert.equal(s.text('.menu-progress-title'),'Schritt 1 von 5 · Hauptgericht wählen','the tile opens the menu dialog');
 }finally{await s.done()}
 s=await mount(h(OrderingApp,{supabase:shop()}),undefined,{phone:true});
 try{
  assert.ok(s.$('#category-menus .mgrid .mc.tile .mc-plain'),'without a banner a neutral tile');
  assert.equal(s.text('#category-menus .mc-save'),'Du sparst 1,00 €','the saving as before');
  assert.equal(s.text('#category-menus .mc-cap b'),'Köfte Menü');
 }finally{await s.done()}
 // The tiles at 320, 375 and 414 px: two columns that never grow past the screen, the banner whole in its 4:3 box, a
 // name that wraps instead of pushing the price out; from 640 px the swipe row as before.
 const {JSDOM}=require('jsdom');
 const doc=new JSDOM('<!doctype html><body><div class="mgrid"><article class="mc tile"><button class="mc-hit"><span class="mc-pic"><img class="mc-img"></span><span class="mc-cap"><b>Pommesbrötchen-Menü</b><s class="was">6,25 €</s><span class="price">6,00 €</span></span></button></article></div></body>').window.document;
 const value=cssAt(['shop-v2.css','../../../packages/shop-ui/src/menu-card.css']);
 const grid=doc.querySelector('.mgrid'),img=doc.querySelector('.mc-img'),name=doc.querySelector('.mc-cap b');
 for(const width of [320,375,414]){
  assert.equal(value(grid,'grid-template-columns',width),'repeat(2,minmax(0,1fr))',`${width} px: two tiles in a row`);
  assert.deepEqual([value(img,'aspect-ratio',width),value(img,'object-fit',width)],['4/3','contain'],`${width} px: the banner whole`);
  assert.equal(value(name,'white-space',width),'normal',`${width} px: the name wraps`);
 }
});

test('the shop\'s order (owner 30.11.2026): the Menüs section first, then the start block (closed notice), then the other sections; on a phone too',async()=>{
 for(const phone of [false,true]){
  const supabase=shop();
  const plain=supabase.rpc;supabase.rpc=async(name,args)=>name==='get_order_acceptance_status_v1'?{data:{accepting_orders:false,state:'paused',paused_until:null,next_opening_at:null,timezone:'Europe/Berlin'},error:null}:plain.call(supabase,name,args);
  const s=await mount(h(OrderingApp,{supabase}),undefined,{phone});
  try{
   const top=s.$('main > .shop-top'),menus=s.$('#category-menus'),notice=s.$('main .hero .ordering-notice.is-closed'),koefte=s.$('#category-koefte');
   assert.ok(top&&menus&&notice&&koefte,`${phone?'phone':'wide'}: all parts shown`);
   const before=(a,b)=>Boolean(a.compareDocumentPosition(b)&4);// 4: DOCUMENT_POSITION_FOLLOWING
   assert.ok(before(top,menus),'the pickup/delivery place and the page title come before the menus');
   assert.ok(before(menus,notice),'the closed notice comes after the menus');
   assert.ok(before(notice,koefte),'and before the other sections');
   assert.equal(s.all('.catalog > .cat')[0],menus,'the Menüs section is the first section');
  }finally{await s.done()}
 }
});

test('banner from product photos (202611011801): the server alone decides the end date in the restaurant\'s zone; without its banner the menu stays',()=>{
 const gone=M.parseStorefrontMenus([{...MENUS[0],banner:null}],publicUrl)[0];
 assert.equal(gone.banner,null,'past its last day or with a different price the server sends no banner');
 assert.equal(gone.productId,MENUS[0].productId,'the menu itself stays');
});

test('the shop: the menus are the only swipe row, a banner fills its card and heads the menu dialog; without one a neutral card',async()=>{
 const withBanner=shop();
 withBanner.storage={from:bucket=>({getPublicUrl:path=>({data:{publicUrl:`https://db.example/storage/v1/object/public/${bucket}/${path}`}})})};
 const plain=withBanner.rpc;withBanner.rpc=async(name,args)=>name==='get_storefront_menus_v1'?(withBanner.calls.push([name,args]),{data:[{...MENUS[0],banner:BANNER},MENUS[1]],error:null}):plain.call(withBanner,name,args);
 let s=await mount(h(OrderingApp,{supabase:withBanner}));
 try{
  const row=s.$('#category-menus .mrow');
  assert.equal(row.getAttribute('role'),'region');
  assert.equal(row.getAttribute('tabindex'),'0','the row is reachable by keyboard');
  assert.equal(row.getAttribute('aria-label'),'Menüs, nach links und rechts wischen');
  assert.equal(s.all('.mrow').length,1,'only the menus swipe');
  assert.deepEqual(s.all('#category-menus .mrow-btn').map(b=>b.getAttribute('aria-label')),['Vorheriges Menü','Nächstes Menü']);
  const cards=s.all('#category-menus .mc-hit');
  assert.equal(cards.length,1);
  assert.equal(cards[0].querySelector('img').getAttribute('src'),publicUrl(BANNER.carousel),'the carousel crop (16:9) on the card');
  assert.equal(cards[0].textContent.replace(/\s/g,' '),'Köfte Menü für 11,50 €, statt 12,50 €. Menü zusammenstellen');
  assert.equal(s.$('#category-menus .mc-cap'),null,'a banner card has no caption: the banner shows name and price (owner 17.11.2026)');
  await s.click(cards[0]);
  const image=s.$('.product-drawer .drawer-product-image');
  assert.equal(image.getAttribute('src'),publicUrl(BANNER.carousel));
  assert.ok(image.classList.contains('is-banner'));
  assert.equal(image.getAttribute('alt'),'','the banner carries name and price as pixels; the dialog says them as text right below');
  assert.equal(s.text('.menu-progress-title'),'Schritt 1 von 5 · Hauptgericht wählen','the card opens the menu dialog');
 }finally{await s.done()}
 const expired=shop();
 expired.storage=withBanner.storage;
 const plainExpired=expired.rpc;expired.rpc=async(name,args)=>name==='get_storefront_menus_v1'?{data:[{...MENUS[0],banner:null},MENUS[1]],error:null}:plainExpired.call(expired,name,args);
 s=await mount(h(OrderingApp,{supabase:expired}));
 try{
  assert.equal(s.$('#category-menus .mc-img'),null,'a banner the server leaves out (past its last day, price changed) leaves the coupon row');
  assert.ok(s.$('#category-menus .mc-plain'),'the menu stays, as a neutral card');
 }finally{await s.done()}
 s=await mount(h(OrderingApp,{supabase:shop()}));
 try{
  assert.equal(s.$('#category-menus .mc-img'),null,'no banner, no banner image');
  assert.ok(s.$('#category-menus .mc-plain'),'a neutral card instead');
  await s.click(s.$('#category-menus .mc-hit'));
  assert.equal(s.$('.product-drawer .drawer-product-image'),null,'no photo, no image in the dialog');
 }finally{await s.done()}
});

// Product photos (docs/PRODUKTFOTOS.md): products name the 4:3 crop and its small copy in the public bucket product-images.
const P=await load('productPhotos.mjs');
const PR='b0a2c000-0000-4000-8000-000000000022';
const PHOTO={image_wide_path:`${BT}/${PR}-wide.webp`,image_small_path:`${BT}/${PR}-small.webp`};
const photoUrl=path=>`https://db.example/storage/v1/object/public/product-images/${path}`;
const withStorage=supabase=>{supabase.storage={from:bucket=>({getPublicUrl:path=>({data:{publicUrl:`https://db.example/storage/v1/object/public/${bucket}/${path}`}})})};return supabase};

test('product photo: both files become public addresses; a malformed, swapped or foreign name, or no Storage client, means no photo',()=>{
 assert.deepEqual(P.productPhoto(PHOTO,photoUrl),{wide:photoUrl(PHOTO.image_wide_path),small:photoUrl(PHOTO.image_small_path)});
 assert.equal(P.productPhoto(PHOTO),null,'no Storage client');
 assert.equal(P.productPhoto({},photoUrl),null);
 assert.equal(P.productPhoto({image_wide_path:PHOTO.image_small_path,image_small_path:PHOTO.image_wide_path},photoUrl),null,'swapped');
 assert.equal(P.productPhoto({...PHOTO,image_small_path:'https://evil.example/x-small.webp'},photoUrl),null,'address');
 assert.equal(P.productPhoto({...PHOTO,image_wide_path:`${BT}/${PR}-square.webp`},photoUrl),null,'the square crop is not for the shop');
 assert.equal(P.photoSrcSet(P.productPhoto(PHOTO,photoUrl)),`${photoUrl(PHOTO.image_small_path)} 480w, ${photoUrl(PHOTO.image_wide_path)} 1200w`);
 assert.equal(P.photoAddresses(withStorage({}))('x'),'https://db.example/storage/v1/object/public/product-images/x');
 assert.equal(P.photoAddresses(null),undefined);
});

test('a choice or upsell suggestion linked to a product with a photo shows its small crop, also over an image URL; without a photo its image URL stays',()=>{
 const photo=P.productPhoto(PHOTO,photoUrl);const photoOf=id=>id===PR?photo:null;
 const config={groups:[{id:'g'}],items:[{id:'a',linkedProductId:PR,imageUrl:null},{id:'b',linkedProductId:PR,imageUrl:'https://x/old.jpg'},{id:'c',linkedProductId:null,imageUrl:null},{id:'d',linkedProductId:'other',imageUrl:'https://x/own.jpg'},{id:'e',linkedProductId:'other',imageUrl:null}]};
 const out=P.withProductPhotos(config,photoOf);
 assert.deepEqual(out.items.map(i=>i.imageUrl),[photo.small,photo.small,null,'https://x/own.jpg',null]);
 assert.equal(out.groups,config.groups);
 assert.equal(P.linkedImage(null,PR,photoOf),photo.small);
 assert.equal(P.linkedImage('https://x/s.jpg','other',photoOf),'https://x/s.jpg');
 const SQ=`${BT}/${PR}-square.webp`;
 const squared=P.withProductPhotos({groups:[],items:[{id:'a',linkedProductId:PR,imageUrl:null,imagePath:SQ},{id:'b',linkedProductId:'only-option',imageUrl:null,imagePath:SQ},
  {id:'c',linkedProductId:PR,imageUrl:null,imagePath:`${BT}/${PR}-wide.webp`},{id:'d',linkedProductId:null,imageUrl:'https://x/own.jpg',imagePath:null}]},photoOf,photoUrl);
 assert.deepEqual(squared.items.map(i=>i.imageUrl),[photoUrl(SQ),photoUrl(SQ),photo.small,'https://x/own.jpg'],
  'the square crop from the config comes first, also for a product only offered as an option; only a -square object counts');
 assert.equal(P.withProductPhotos({groups:[],items:[{id:'a',linkedProductId:null,imagePath:SQ}]},photoOf).items[0].imageUrl,null,'no Storage client, no address');
});

test('the shop: a product photo fills the product card (small copy, lazy, with sizes) and heads the product dialog; without one a neutral slot with the shop\'s logo, a card like every other',async()=>{
 const supabase=withStorage(shop(p=>p.id==='classic'||p.id==='menu'?{...p,...PHOTO}:p));
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  assert.equal(P.PRODUCT_PHOTO_COLUMNS,'image_wide_path, image_small_path');
  const card=name=>s.all('.pc').find(c=>c.querySelector('.pc-n').textContent===name);
  const row=card('Köfte Classic').querySelector('.product-image');
  assert.equal(row.getAttribute('src'),photoUrl(PHOTO.image_small_path),'the small copy in the row');
  assert.equal(row.getAttribute('srcset'),`${photoUrl(PHOTO.image_small_path)} 480w, ${photoUrl(PHOTO.image_wide_path)} 1200w`);
  assert.equal(row.getAttribute('sizes'),P.CARD_SIZES);
  assert.equal(row.getAttribute('loading'),'lazy');
  assert.deepEqual([row.getAttribute('width'),row.getAttribute('height')],['480','360']);
  assert.ok(row.classList.contains('is-photo'));
  assert.equal(card('Köfte Chili').querySelector('.product-image'),null,'without a photo no drawing');
  assert.ok(card('Köfte Chili').querySelector('.pc-ph .site-logo'),'but a neutral slot with the shop\'s logo');
  assert.equal(card('Köfte Chili').closest('.pgrid').classList.contains('rows'),false,'the section stays cards while a photo is missing (owner 30.11.2026)');
  assert.equal(s.$('.pc-img picture'),null,'every card the 4:3 copy, no square source');
  assert.equal(s.$('#category-menus .mc-plain .product-image').getAttribute('src'),photoUrl(PHOTO.image_small_path),'a menu without banner shows its photo');
  await s.click(card('Köfte Classic').querySelector('.product-button'));
  const image=s.$('.product-drawer .drawer-product-image');
  assert.equal(image.getAttribute('src'),photoUrl(PHOTO.image_wide_path),'the 4:3 crop in the dialog');
  assert.equal(image.getAttribute('sizes'),P.DIALOG_SIZES);
  assert.ok(image.classList.contains('is-photo'));
 }finally{await s.done()}
});

// A section with products without a photo (Falafel, Spießbraten, Beilagen, Getränke) shows on a phone exactly like every
// other section (owner 30.11.2026, "ja wie die anderen produkte auch wie immer"): cards two in a row, the photo-less one
// with the beige slot and the shop's logo, its price on the card's foot like every other card; no row list. A deposit
// note ("zzgl. 0,25 € Pfand") stands above the price, so the prices of a row stay on one height.
test('a phone shows a section with photo-less products as cards like every other, the slot with the logo on beige',()=>{
 const {JSDOM}=require('jsdom');
 const doc=new JSDOM('<!doctype html><body><div class="pgrid"><article class="pc no-photo"><div class="pc-img"><span class="pc-ph"><img class="site-logo"></span></div><div class="pc-b"><h3 class="pc-n">Falafel 5er</h3><div class="pc-f"><span class="pc-pr"><span class="price">2,25 €</span><small class="deposit-note">zzgl. 0,25 € Pfand</small></span></div></div></article></div></body>').window.document;
 const value=cssAt(['shop-v2.css']);
 const grid=doc.querySelector('.pgrid'),box=doc.querySelector('.pc-img'),logo=doc.querySelector('.pc-ph .site-logo'),foot=doc.querySelector('.pc-f'),price=doc.querySelector('.pc-pr');
 for(const width of [320,375,414]){
  assert.equal(value(grid,'grid-template-columns',width),'repeat(2,minmax(0,1fr))',`${width} px: two cards in a row`);
  assert.equal(value(box,'aspect-ratio',width),'4/3',`${width} px: the picture slot as on every card`);
  assert.equal(value(box,'background',width),'var(--food-bg)',`${width} px: the beige food ground`);
  assert.deepEqual([value(logo,'max-width',width),value(logo,'opacity',width)],['56%','.45'],`${width} px: the logo small and muted`);
  assert.equal(value(foot,'margin-top',width),'auto',`${width} px: the price on the card's foot`);
  assert.equal(value(foot,'align-items',width),'flex-end',`${width} px: the price line keeps its place at the foot`);
  assert.deepEqual([value(price,'flex-direction',width),value(price,'padding-bottom',width)],['column-reverse','10px'],`${width} px: a deposit note above the price, never pushing it up`);
 }
});

test('the shop before the photo migration: an unknown photo column loads the products without photos',async()=>{
 const supabase=withStorage(shop());
 const plainFrom=supabase.from.bind(supabase);let tries=0;
 supabase.from=table=>{const q=plainFrom(table);if(table!=='products')return q;const select=q.select;
  q.select=columns=>{if(String(columns).includes('image_wide_path')){tries++;const failing={...q,then:(resolve,reject)=>Promise.resolve({data:null,error:{code:'42703',message:'column products.image_wide_path does not exist'}}).then(resolve,reject)};for(const k of ['eq','order'])failing[k]=()=>failing;return failing}return select(columns)};return q};
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  assert.equal(tries,3,'with "Bald verfügbar", with videos, then with photos only, then without all of them');
  assert.equal(s.$('.ordering-error'),null,'no error');
  assert.ok(s.all('.pc-n').some(n=>n.textContent==='Köfte Classic'),'products shown');
 }finally{await s.done()}
});

// Product videos (docs/PRODUKTVIDEOS.md): products name the video and its poster in the public bucket product-videos.
const V=await load('productVideos.mjs');
const VID='b0a2c000-0000-4000-8000-000000000031';
const VIDEO={video_path:`${BT}/${VID}.mp4`,video_poster_path:`${BT}/${VID}-poster.webp`};
const videoUrl=path=>`https://db.example/storage/v1/object/public/product-videos/${path}`;

test('product video: video and poster become public addresses; a malformed or foreign name, or no Storage client, means no video',()=>{
 assert.deepEqual(V.productVideo(VIDEO,videoUrl),{src:videoUrl(VIDEO.video_path),poster:videoUrl(VIDEO.video_poster_path)});
 assert.equal(V.productVideo(VIDEO),null,'no Storage client');
 assert.equal(V.productVideo({},videoUrl),null);
 assert.equal(V.productVideo({...VIDEO,video_poster_path:null},videoUrl),null,'no poster');
 assert.equal(V.productVideo({...VIDEO,video_path:'https://evil.example/x.mp4'},videoUrl),null,'address');
 assert.equal(V.productVideo({...VIDEO,video_path:`${BT}/${VID}.avi`},videoUrl),null,'avi');
 assert.equal(V.productVideo({video_path:VIDEO.video_poster_path,video_poster_path:VIDEO.video_path},videoUrl),null,'swapped');
 assert.equal(V.videoAddresses(withStorage({}))('x'),'https://db.example/storage/v1/object/public/product-videos/x');
 assert.equal(V.PRODUCT_VIDEO_COLUMNS,'video_path, video_poster_path');
});

test('the shop: a product video puts a play badge on the card; a video-only product plays it on tap in the product window, muted and inline',async()=>{
 const supabase=withStorage(shop(p=>p.id==='classic'?{...p,...PHOTO,...VIDEO}:p.id==='chili'?{...p,...VIDEO}:p.id==='cola'?{...p,...VIDEO,image_url:'https://img.example/cola.jpg'}:p));
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  const row=name=>s.all('.pc').find(r=>r.textContent.includes(name));
  assert.ok(row('Köfte Classic').querySelector('.product-video-badge'),'play badge');
  assert.match(row('Köfte Classic').textContent,/mit Video/);
  assert.equal(row('Köfte Classic').querySelector('.product-image').getAttribute('src'),photoUrl(PHOTO.image_small_path),'the photo stays the card image');
  assert.equal(row('Cola').querySelector('.product-image').getAttribute('src'),'https://img.example/cola.jpg','an image address comes before the poster too');
  assert.equal(row('Köfte Chili').querySelector('.product-image').getAttribute('src'),videoUrl(VIDEO.video_poster_path),'without a photo the poster');
  assert.equal(s.$('.mc .product-video-badge'),null,'no video, no badge');
  assert.equal(s.$('video'),null,'nothing plays in the list');
  await s.click(row('Köfte Chili').querySelector('.product-button'));
  const start=s.$('.product-drawer .drawer-video-start');
  assert.ok(start,'play button');
  assert.match(start.getAttribute('aria-label'),/Video von Köfte Chili abspielen \(ohne Ton\)/);
  assert.equal(start.querySelector('img').getAttribute('src'),videoUrl(VIDEO.video_poster_path),'the poster until play');
  assert.equal(s.$('.product-drawer .drawer-media-thumb'),null,'no preview below without a photo');
  assert.equal(s.$('.product-drawer video'),null,'no autoplay');
  await s.click(start);
  const video=s.$('.product-drawer video');
  assert.equal(video.getAttribute('src'),videoUrl(VIDEO.video_path));
  assert.equal(video.getAttribute('poster'),videoUrl(VIDEO.video_poster_path));
  assert.ok(video.muted||video.hasAttribute('muted'),'muted');
  assert.ok(video.hasAttribute('playsinline'),'inline');
  assert.ok(video.hasAttribute('controls'),'controls (sound only by choice)');
  assert.equal(video.hasAttribute('autoplay'),false);
 }finally{await s.done()}
});

test('the shop: a product with a photo and a video shows the photo on top and the video below; a tap swaps the two, back and forth',async()=>{
 const supabase=withStorage(shop(p=>p.id==='classic'?{...p,...PHOTO,...VIDEO}:p));
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  await s.click(s.all('.pc').find(r=>r.textContent.includes('Köfte Classic')).querySelector('.product-button'));
  const head=()=>s.$('.product-drawer > .drawer-product-image');
  assert.equal(head().tagName,'IMG');
  assert.equal(head().getAttribute('src'),photoUrl(PHOTO.image_wide_path),'the photo on top');
  assert.equal(s.$('.product-drawer .drawer-video-start'),null,'no play button over the photo');
  assert.equal(s.$('.product-drawer video'),null,'no autoplay');
  let thumb=s.$('.product-drawer .drawer-media-thumb');
  assert.match(thumb.getAttribute('aria-label'),/Video von Köfte Classic abspielen \(ohne Ton\)/);
  assert.equal(thumb.querySelector('img').getAttribute('src'),videoUrl(VIDEO.video_poster_path),'the video below as its poster');
  assert.ok(thumb.querySelector('.video-play'),'with a play symbol');
  await s.click(thumb);
  assert.equal(head().tagName,'VIDEO','the video on top');
  assert.equal(head().getAttribute('src'),videoUrl(VIDEO.video_path));
  assert.ok(head().muted||head().hasAttribute('muted'),'muted');
  assert.ok(head().hasAttribute('playsinline'),'inline');
  assert.ok(head().hasAttribute('controls'),'controls');
  thumb=s.$('.product-drawer .drawer-media-thumb');
  assert.match(thumb.getAttribute('aria-label'),/Foto von Köfte Classic anzeigen/);
  assert.equal(thumb.querySelector('img').getAttribute('src'),photoUrl(PHOTO.image_wide_path),'the photo below');
  assert.equal(thumb.querySelector('.video-play'),null);
  await s.click(thumb);
  assert.equal(head().tagName,'IMG','the photo back on top');
  assert.equal(s.$('.product-drawer video'),null,'the video stops');
  assert.match(s.$('.product-drawer .drawer-media-thumb').getAttribute('aria-label'),/Video von/);
 }finally{await s.done()}
});

test('the shop catalog: a product or menu card with a photo and a video shows the photo with the play badge; with a video only, the poster',async()=>{
 const cardImage=card=>card.querySelector('.product-image').getAttribute('src');
 let s=await mount(h(OrderingApp,{supabase:withStorage(shop(p=>p.id==='classic'||p.id==='menu'?{...p,...PHOTO,...VIDEO}:p.id==='chili'?{...p,...VIDEO}:p))}));
 try{
  const card=name=>s.all('.pc').find(c=>c.querySelector('.pc-n').textContent===name);
  assert.equal(cardImage(card('Köfte Classic')),photoUrl(PHOTO.image_small_path),'product card: the photo, not the poster');
  assert.ok(card('Köfte Classic').querySelector('.product-video-badge'),'product card: the play badge stays');
  assert.equal(cardImage(card('Köfte Chili')),videoUrl(VIDEO.video_poster_path),'product card with a video only: the poster');
  assert.ok(card('Köfte Chili').querySelector('.product-video-badge'));
  const menuCard=s.$('#category-menus .mc');
  assert.equal(menuCard.querySelector('.mc-img'),null,'a menu without a banner');
  assert.equal(cardImage(menuCard),photoUrl(PHOTO.image_small_path),'menu card: the photo, not the poster');
  assert.ok(menuCard.querySelector('.product-video-badge'),'menu card: the play badge stays');
  assert.equal(s.$('.catalog video'),null,'no video plays on a card');
 }finally{await s.done()}
 s=await mount(h(OrderingApp,{supabase:withStorage(shop(p=>p.id==='menu'?{...p,...VIDEO}:p))}));
 try{
  const menuCard=s.$('#category-menus .mc');
  assert.equal(cardImage(menuCard),videoUrl(VIDEO.video_poster_path),'menu card with a video only: the poster');
  assert.ok(menuCard.querySelector('.product-video-badge'));
 }finally{await s.done()}
});

test('the shop: a menu product with a video gets the play button in the menu dialog; the banner, else the poster, until the tap',async()=>{
 const supabase=withStorage(shop(p=>p.id==='menu'?{...p,...VIDEO}:p));
 let s=await mount(h(OrderingApp,{supabase}));
 try{
  assert.ok(s.$('.mc .product-video-badge'),'play badge on the menu card');
  await s.click(s.$('.mc .product-button'));
  const start=s.$('.product-drawer .drawer-video-start');
  assert.ok(start,'play button in the menu dialog');
  assert.equal(start.querySelector('img').getAttribute('src'),videoUrl(VIDEO.video_poster_path),'without banner or photo the poster');
  assert.equal(s.$('.product-drawer video'),null,'no autoplay');
  assert.equal(s.text('.menu-progress-title'),'Schritt 1 von 5 · Hauptgericht wählen','still the menu dialog');
  await s.click(start);
  const video=s.$('.product-drawer video');
  assert.equal(video.getAttribute('src'),videoUrl(VIDEO.video_path));
  assert.ok(video.muted||video.hasAttribute('muted'),'muted');
  assert.ok(video.hasAttribute('playsinline'),'inline');
 }finally{await s.done()}
 const withBanner=withStorage(shop(p=>p.id==='menu'?{...p,...VIDEO}:p));
 const plain=withBanner.rpc;withBanner.rpc=async(name,args)=>name==='get_storefront_menus_v1'?{data:[{...MENUS[0],banner:BANNER},MENUS[1]],error:null}:plain.call(withBanner,name,args);
 s=await mount(h(OrderingApp,{supabase:withBanner}));
 try{
  await s.click(s.$('.mc .product-button'));
  const image=s.$('.product-drawer > .drawer-product-image');
  assert.equal(image.getAttribute('src'),publicUrl(BANNER.carousel),'the banner on top');
  assert.ok(image.classList.contains('is-banner'));
  assert.equal(image.getAttribute('alt'),'','decorative next to the video as well');
  const thumb=s.$('.product-drawer .drawer-media-thumb');
  assert.equal(thumb.querySelector('img').getAttribute('src'),videoUrl(VIDEO.video_poster_path),'the video below');
  await s.click(thumb);
  assert.equal(s.$('.product-drawer > .drawer-product-image').tagName,'VIDEO','the video on top');
  assert.equal(s.$('.product-drawer .drawer-media-thumb img').getAttribute('src'),publicUrl(BANNER.carousel),'the banner below');
 }finally{await s.done()}
});

test('the shop before the video migration: an unknown video column keeps the photos',async()=>{
 const supabase=withStorage(shop(p=>p.id==='classic'?{...p,...PHOTO}:p));
 const plainFrom=supabase.from.bind(supabase);let tries=0;
 supabase.from=table=>{const q=plainFrom(table);if(table!=='products')return q;const select=q.select;
  q.select=columns=>{if(String(columns).includes('video_path')){tries++;const failing={...q,then:(resolve,reject)=>Promise.resolve({data:null,error:{code:'42703',message:'column products.video_path does not exist'}}).then(resolve,reject)};for(const k of ['eq','order'])failing[k]=()=>failing;return failing}return select(columns)};return q};
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  assert.equal(tries,2,'with "Bald verfügbar", then with videos, then with the photos');
  assert.equal(s.$('.ordering-error'),null,'no error');
  assert.equal(s.all('.pc').find(r=>r.textContent.includes('Köfte Classic')).querySelector('.product-image').getAttribute('src'),photoUrl(PHOTO.image_small_path));
 }finally{await s.done()}
});

// "Bald verfügbar" (migration 202611032001, @koefteman/orders/coming-soon): a coming-soon product is shown greyed out with
// its note, cannot be opened or added, and leaves a cart kept from an earlier visit; from its day it is an ordinary card.
test('"Bald verfügbar": greyed out with "Ab 01.12." or "Bald verfügbar", no "+", not opened, out of a kept cart; from its day orderable',async()=>{
 const soon={chili:{coming_soon:true,available_from:'2999-12-01'},cola:{coming_soon:true,available_from:null},classic:{coming_soon:true,available_from:'2000-01-01'}};
 const supabase=shop(p=>({...p,coming_soon:false,available_from:null,...soon[p.id]}));
 const kept=[{id:'line-chili',product:product('chili','Köfte Chili',800,'koefte'),options:[],quantity:1,unit_total_cents:800},
  {id:'line-classic',product:product('classic','Köfte Classic',750,'koefte'),options:[],quantity:1,unit_total_cents:750}];
 const s=await mount(h(OrderingApp,{supabase}),kept);
 try{
  const card=name=>s.all('.pc').find(c=>c.querySelector('.pc-n')?.textContent===name);
  assert.ok(card('Köfte Chili').classList.contains('is-soon'),'greyed out');
  assert.equal(card('Köfte Chili').querySelector('.pc-soon').textContent,'Ab 01.12.');
  assert.equal(card('Köfte Chili').querySelector('button'),null,'nothing to tap: no "+", no card button');
  assert.equal(card('Köfte Chili').getAttribute('aria-disabled'),'true');
  assert.match(card('Köfte Chili').querySelector('.pc-soon-note').textContent,/Noch nicht bestellbar.*ab 01\.12\. bestellbar/);
  assert.ok(card('Cola').classList.contains('is-soon'));
  assert.equal(card('Cola').querySelector('.pc-soon').textContent,'Bald verfügbar');
  assert.ok(!card('Köfte Classic').classList.contains('is-soon'),'its day has passed: an ordinary card');
  assert.ok(card('Köfte Classic').querySelector('button.add'),'with its "+"');
  assert.deepEqual(JSON.parse(localStorage.getItem(CART_STORAGE_KEY)).map(l=>l.product.id),['classic'],'the coming-soon line left the kept cart');
  assert.match(s.$('.shop-toast').textContent,/Köfte Chili: noch nicht bestellbar/);
 }finally{await s.done()}
});

// UX report P0: names for the icon buttons, visible labels and fitting keyboards at the checkout, and the reason a
// product cannot be ordered readable next to the disabled button instead of inside it.
test('the shop: icon buttons have names, checkout fields have labels and keyboards, "not orderable" is said outside the button',async()=>{
 const supabase=shop();
 const answer=supabase.rpc;
 supabase.rpc=async(name,args)=>name==='get_storefront_food_info_v1'
  ?(supabase.calls.push([name,args]),{data:{...FOOD,products:Object.fromEntries(Object.entries(FOOD.products).filter(([id])=>id!=='chili'))},error:null})
  :answer.call(supabase,name,args);
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  // The cards name no codes (owner 17.11.2026); only a product without information says so on its card.
  const card=name=>s.all('.pc').find(c=>c.querySelector('.pc-n')?.textContent===name);
  assert.equal(card('Köfte Chili').querySelector('.pc-a').textContent,'Allergenangaben fehlen – derzeit nicht bestellbar');
  assert.equal(card('Cola').querySelector('.pc-a'),null,'a declared product shows no allergen line on its card');
  assert.doesNotMatch(s.$('.catalog').textContent,/Allergene\/Zusatzstoffe|Keine Hauptallergene/,'no codes on any card');
  const open=async name=>s.click(s.all('.product-button').find(b=>b.textContent.includes(name)));
  await open('Köfte Chili');
  const add=s.$('.product-drawer .add-button');
  assert.equal(add.disabled,true);
  assert.equal(add.textContent,'NICHT BESTELLBAR');
  const note=s.$('.product-drawer .not-orderable-note');
  assert.equal(note.textContent,'Allergenangaben fehlen – derzeit nicht bestellbar');
  assert.equal(add.getAttribute('aria-describedby'),note.id);
  assert.equal(s.$('.product-drawer .drawer-close').getAttribute('aria-label'),'Produktauswahl schließen');
  assert.equal(s.$('.product-drawer .drawer-close').parentElement.className,'drawer-close-bar','the close button hangs in the sticky bar');
  assert.equal(s.$('.product-drawer').firstElementChild.className,'drawer-close-bar','first in the window, so it stays at its top while it scrolls');
  await s.click(s.$('.product-drawer .drawer-close'));
  await open('Cola');
  assert.equal(s.$('.product-drawer .not-orderable-note'),null);
  await s.click(s.$('.product-drawer .add-button'));
  if(!s.$('.cart-drawer.is-open'))await s.click(s.$('.cart-trigger'));
  assert.equal(s.$('.cart-drawer .drawer-close').getAttribute('aria-label'),'Warenkorb schließen');
  assert.deepEqual(s.all('.cart-drawer .quantity-control button').map(b=>b.getAttribute('aria-label')),['Menge von Cola verringern','Menge von Cola erhöhen']);
  await s.click(s.$('.checkout-button'));
  const field=label=>s.all('.checkout-shell label').find(l=>l.querySelector('span')?.textContent===label)?.querySelector('input');
  assert.equal(field('Telefon').type,'tel');
  assert.equal(field('Telefon').getAttribute('autocomplete'),'tel');
  await s.click(s.all('.choice-card').find(b=>b.textContent.startsWith('KUNDENKONTO')));
  const account=s.$('.account-fields');
  assert.deepEqual([...account.querySelectorAll('label > span')].map(e=>e.textContent),['E-Mail','Passwort']);
  assert.equal(account.querySelectorAll('input[placeholder]').length,0,'labels, not only placeholders');
  await s.click(s.$('.account-tabs button:last-child'));
  assert.deepEqual([...s.$('.account-fields').querySelectorAll('label > span')].map(e=>e.textContent),['Name','Telefonnummer','E-Mail','Passwort','Passwort wiederholen','Wie alt bist du? (in Jahren)',
   'Ich bin mindestens 16 oder meine Eltern sind einverstanden.']);
  assert.equal(field('Wie alt bist du? (in Jahren)').type,'number','the age in years, not a range');
  assert.equal(field('Telefonnummer').type,'tel');
  await s.click(s.all('.choice-card').find(b=>b.textContent.startsWith('LIEFERUNG')));
  assert.equal(field('PLZ').getAttribute('inputmode'),'numeric');
  assert.equal(field('PLZ').getAttribute('autocomplete'),'postal-code');
 }finally{await s.done()}
});

// On a phone two product cards share a row (about 140 px of text at 360 px): their text column must be allowed to
// shrink and a word too long for it ("Allergene/Zusatzstoffe:", long product names) must break instead of running past
// the card's edge. The same holds for the mini cards (toppings), the menu card's copy and the upsell card.
test('shop cards: text wraps inside the card on a phone',()=>{
 const css=['shop-v2.css','../../../packages/shop-ui/src/menu-card.css','menu.css'].map(f=>readFileSync(new URL(f,srcDir),'utf8')).join('\n');
 const rules=[...css.replace(/\/\*[\s\S]*?\*\//g,'').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([,sel,body])=>({sel:sel.trim(),body:body.replace(/\s/g,'')}));
 const has=(sel,decl)=>rules.some(r=>r.sel===sel&&r.body.split(';').includes(decl));
 for(const sel of ['.pc-b','.mc-plain-copy','.upsell-copy']){
  assert.ok(has(sel,'min-width:0'),`${sel} may shrink below its longest word`);
  assert.ok(has(sel,'overflow-wrap:anywhere'),`${sel} breaks a word too long for the card`);
 }
 assert.ok(has('.pc.mini .pc-a','min-width:0'),'the codes line of a mini card may shrink');
});

// On a phone (up to 520 px) a menu's slot, the choice of its product or drink (Pommesbrötchen, Pommesbrot …), shows two
// larger tiles in a row with the whole picture at the tile's width (Auftrag des Inhabers 30.11.2026); the options of a
// product (Zutaten, Soße) stay compact tiles three in a row; above 520 px all tiles stay four in a row. The winning
// value is resolved over the real options.css (packages/shop-ui) at each width (cssAt).
// cssAt(files): the winning value of a property for an element at a viewport width, resolved over the shop's real
// stylesheets: only rules whose @media holds at that width (max-width / min-width in px; any other at-rule, e.g.
// prefers-reduced-motion or @keyframes, never holds), then specificity, then source order.
function cssAt(files){
 const css=files.map(f=>readFileSync(new URL(f,srcDir),'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g,'');
 const rules=[];
 for(let i=0,head=0,media=null;i<css.length;i++){
  if(css[i]==='{'){const prelude=css.slice(head,i).trim();
   if(prelude.startsWith('@')){assert.equal(media,null,`no nested at-rule: ${prelude}`);media=prelude;head=i+1;continue}
   const close=css.indexOf('}',i);rules.push({sels:prelude.split(',').map(x=>x.trim()),body:css.slice(i+1,close),media});i=close;head=i+1}
  else if(css[i]==='}'){media=null;head=i+1}
 }
 const holds=(media,width)=>{if(media===null)return true;if(!media.startsWith('@media'))return false;
  const conds=[...media.slice(6).matchAll(/\(([^)]*)\)/g)].map(m=>m[1].replace(/\s/g,''));
  return conds.length>0&&conds.every(c=>{const m=c.match(/^(max|min)-width:(\d+)px$/);return m&&(m[1]==='max'?width<=Number(m[2]):width>=Number(m[2]))})};
 const spec=sel=>{const s=sel.replace(/:(?:not|has)\(([^)]*)\)/g,' $1');return [(s.match(/#[\w-]+/g)||[]).length,(s.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g)||[]).length,(s.replace(/[.#:\[][\w-]+(\([^)]*\))?|\[[^\]]*\]/g,' ').match(/[a-z][\w-]*/gi)||[]).length]};
 const cmp=(a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2];
 return (el,prop,width)=>{let best=null;
  for(const r of rules){if(!holds(r.media,width))continue;
   const m=r.body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`));if(!m)continue;
   for(const sel of r.sels){let ok=false;try{ok=el.matches(sel)}catch{}
    if(ok){const sp=spec(sel);if(!best||cmp(sp,best.sp)>=0)best={sp,value:m[1].trim()}}}}
  return best?.value};
}
test('menu slot tiles: two in a row on a phone with the whole picture, Zutaten and Soße three in a row',()=>{
 const {JSDOM}=require('jsdom');
 const doc=new JSDOM('<!doctype html><body>'
  +'<div class="option-tiles is-menu-slot"><label class="choice choice-tile"><input type="radio"><span class="choice-image"><img alt=""></span><span class="choice-copy"><span>Pommesbrot</span></span></label></div>'
  +'<div class="option-tiles" id="options"><label class="choice choice-tile"><input type="checkbox"><span class="choice-copy"><span>Zwiebeln</span></span></label></div></body>').window.document;
 const value=cssAt(['../../../packages/shop-ui/src/options.css']);
 const slot=doc.querySelector('.is-menu-slot'),options=doc.querySelector('#options');
 const picture=slot.querySelector('.choice-image'),img=slot.querySelector('img');
 for(const width of [320,375,430]){
  assert.equal(value(slot,'grid-template-columns',width),'repeat(2,minmax(0,1fr))',`${width} px: a menu's slot two in a row`);
  assert.equal(value(options,'grid-template-columns',width),'repeat(3,minmax(0,1fr))',`${width} px: Zutaten and Soße three in a row`);
  assert.equal(value(picture,'width',width),'100%',`${width} px: the slot picture at the tile's width`);
  assert.equal(value(picture,'aspect-ratio',width),'1',`${width} px: the slot picture square`);
  assert.equal(value(img,'object-fit',width),'contain',`${width} px: the whole product, no crop at the sides`);
 }
 for(const el of [slot,options])assert.equal(value(el,'grid-template-columns',1024),'repeat(4,minmax(0,1fr))','1024 px: four in a row, desktop unchanged');
});

// Prices on one height (owner 30.11.2026, "die preise müssen bei den kacheln immer auf gleicher höhe sein"): the tiles of
// a row are equally tall and the price sits at each tile's foot on one line, however many lines the name takes. Menu
// tiles: the caption fills the tile, name on top, single price and price in its last row. Option tiles (Zutaten, Soße,
// a menu's slot): the price label pushed to the foot, under the − n + of a tile that has one.
test('tile prices on one height: menu tiles and option tiles keep the price at the tile\'s foot on one line',()=>{
 const {JSDOM}=require('jsdom');
 const doc=new JSDOM('<!doctype html><body><div class="mgrid"><article class="mc tile"><button class="mc-hit"><span class="mc-pic"></span><span class="mc-cap"><b>Pommesbrötchen-Menü</b><span class="mc-pp"><s class="was">6,25 €</s><span class="price">6,00 €</span></span></span></button></article></div>'
  +'<div class="pgrid"><article class="pc"><div class="pc-b"><h3 class="pc-n">Catering-Platte</h3><div class="pc-f"><span class="pc-pr"><span class="price">129,00 €</span></span><button class="add"></button></div></div></article></div>'
  +'<div class="option-tiles is-menu-slot"><label class="choice choice-tile" id="pic"><input type="radio"><span class="choice-image"><img alt=""></span><span class="choice-copy"><span>Pommesbrot</span></span><span class="choice-price">+0,50 €</span></label></div>'
  +'<div class="option-tiles"><label class="choice choice-tile" id="text"><input type="checkbox"><span class="choice-copy"><span>Rotkohl und Weißkohl</span></span><span class="choice-price is-free">inklusive</span></label>'
  +'<div class="choice choice-tile choice-quantity" id="qty"><span class="choice-image"><img alt=""></span><span class="choice-copy"><span>Extra Köfte</span></span><span class="choice-price">+2,50 €</span><span class="choice-stepper"></span></div></div></body>').window.document;
 const shop=cssAt(['shop-v2.css','../../../packages/shop-ui/src/menu-card.css']),options=cssAt(['../../../packages/shop-ui/src/options.css']);
 const cap=doc.querySelector('.mc-cap'),$=(sel)=>doc.querySelector(sel);
 for(const width of [320,375,414]){
  assert.equal(shop(cap,'flex',width),'1',`${width} px: the caption fills the menu tile`);
  assert.equal(shop(cap,'flex-direction',width),'column',`${width} px: name on top, prices below`);
  assert.equal(shop($('.mc-pp'),'margin-top',width),'auto',`${width} px: single price and price at the caption's foot`);
  // A price of 100 € or more at 320 px leaves no room for both on one line: the price keeps the foot (the first,
  // bottom line), the single price moves above it instead of pushing the price past the tile's edge.
  assert.deepEqual([shop($('.mc-pp'),'flex-wrap',width),shop($('.mc-cap .price'),'order',width)],['wrap-reverse','-1'],`${width} px: the price keeps the foot`);
  for(const sel of ['.mc-cap .was','.mc-cap .price'])assert.equal(shop($(sel),'white-space',width),'nowrap',`${width} px: ${sel} on one line`);
 }
 // Product cards: the price on one line next to the "+"; below 360 px smaller, so 129,00 € still fits a 320 px card.
 for(const width of [320,375,414,1280])assert.equal(shop($('.pc-f .price'),'white-space',width),'nowrap',`${width} px: a card's price on one line`);
 assert.deepEqual([320,359,360].map(width=>shop($('.pc-f .price'),'font-size',width)),['14px','14px','16px'],'the card price smaller only below 360 px');
 for(const width of [320,375,414,1280]){
  for(const id of ['pic','text'])assert.equal(options($(`#${id} .choice-price`),'white-space',width),'nowrap',`${width} px: the label on one line`);
  assert.equal(options($('#pic .choice-price'),'margin-top',width),'auto',`${width} px: the label at the foot of a tile with picture`);
  assert.equal(options($('#text .choice-copy'),'margin-block',width),'auto',`${width} px: a text tile centres its name above the label`);
  assert.equal(options($('#text .choice-price'),'margin-top',width),'0',`${width} px: a text tile's label stays at the foot`);
  assert.equal(options($('#qty .choice-stepper'),'margin-top',width),'auto',`${width} px: − n + and the label at the foot`);
  assert.deepEqual([options($('#qty .choice-price'),'order',width),options($('#qty .choice-price'),'margin-top',width)],['1','0'],`${width} px: the label under − n +`);
 }
});

// The close button of the product window and the cart: 44 x 44, top right, sticky while the window scrolls, a
// near-solid backdrop for any photo, corners from the preset (Papier 5 px, Mint round). The allergen pills and the
// menu's current step take their look from preset tokens too. Resolved by jsdom's cascade over the real stylesheets,
// in the order main.tsx loads them, under each preset.
test('product window: the close button, the allergen pills and the menu progress follow the preset',()=>{
 const {JSDOM}=require('jsdom');
 const css=['../../../packages/shop-ui/src/menu-dialog.css','shop-v2.css','menu.css','food-info.css','themes/mint.css'].map(f=>`<style>${readFileSync(new URL(f,srcDir),'utf8')}</style>`).join('');
 for(const [theme,radius] of [['',/^5px$/],['mint',/^999px$/]]){
  const {window}=new JSDOM(`<!doctype html><html${theme?` data-shop-theme="${theme}"`:''}><head>${css}</head><body>`
   +'<aside class="drawer cart-drawer is-open"><div class="drawer-close-bar"><button class="drawer-close" type="button">x</button></div></aside>'
   +'<ul class="food-pills"><li class="food-pill">Gluten</li></ul>'
   +'<ol class="menu-steps"><li class="is-done"><button type="button"><span class="menu-step-bar"></span></button></li><li class="is-current"><button type="button"><span class="menu-step-bar"></span></button></li><li><button type="button"><span class="menu-step-bar"></span></button></li></ol>'
   +'</body></html>');
  const doc=window.document,root=window.getComputedStyle(doc.documentElement);
  const resolve=v=>{for(let i=0;i<8&&/var\(/.test(v);i++)v=v.replace(/var\((--[\w-]+)(?:,([^()]*))?\)/g,(_,name,fallback)=>root.getPropertyValue(name).trim()||(fallback??'').trim());return v.trim()};
  const style=(sel,prop)=>resolve(window.getComputedStyle(doc.querySelector(sel)).getPropertyValue(prop));
  const label=theme||'papier';
  assert.equal(style('.drawer-close','width'),'44px',`${label}: close button width`);
  assert.equal(style('.drawer-close','height'),'44px',`${label}: close button height`);
  assert.equal(style('.drawer-close','position'),'absolute',`${label}: close button sits on the bar`);
  assert.equal(style('.drawer-close-bar','position'),'sticky',`${label}: the bar stays at the top while the window scrolls`);
  assert.match(style('.drawer-close','border-radius'),radius,`${label}: close button corners`);
  assert.ok(style('.drawer-close','background'),`${label}: close button has a backdrop`);
  assert.match(style('.food-pill','border-radius'),radius,`${label}: pill corners`);
  assert.equal(style('.menu-steps button','height'),'44px',`${label}: each step is a 44 px hit area`);
  const bar=li=>style(`.menu-steps li${li} .menu-step-bar`,'background');
  assert.ok(bar('.is-current'),`${label}: the current step has a colour`);
  assert.notEqual(bar('.is-current'),bar(':not([class])'),`${label}: the current step stands out from the open ones`);
 }
});

// The checkout's numbered section headings ("01 ABHOLUNG ODER LIEFERUNG", "02 KUNDE" …) keep the title next to its
// number; only a heading with a plain label and a trailing value ("DEINE BESTELLUNG" … total) pushes the value right.
// The winning margin-left is resolved by specificity, then source order, over the shop's real stylesheet.
test('checkout headings: a numbered title sits next to its number, a trailing value stays right',()=>{
 const {JSDOM}=require('jsdom');
 const doc=new JSDOM('<!doctype html><body>'
  +'<div class="section-heading" id="numbered"><span class="section-no">01</span><strong>ABHOLUNG ODER LIEFERUNG</strong></div>'
  +'<div class="section-heading" id="valued"><span>DEINE BESTELLUNG</span><strong>12,50 €</strong></div></body>').window.document;
 const css=readFileSync(new URL('shop-v2.css',srcDir),'utf8').replace(/\/\*[\s\S]*?\*\//g,'');
 const spec=sel=>{const s=sel.replace(/:not\(([^)]*)\)/g,' $1');return [(s.match(/#[\w-]+/g)||[]).length,(s.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g)||[]).length,(s.replace(/[.#:\[][\w-]+(\([^)]*\))?|\[[^\]]*\]/g,' ').match(/[a-z][\w-]*/gi)||[]).length]};
 const cmp=(a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2];
 const marginLeft=el=>{let best=null;let order=0;
  for(const [,sels,body] of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)){order++;const m=body.match(/(?:^|;)\s*margin-left\s*:\s*([^;]+)/);if(!m)continue;
   for(const sel of sels.split(',').map(x=>x.trim())){let ok=false;try{ok=el.matches(sel)}catch{}
    if(ok){const sp=spec(sel);if(!best||cmp(sp,best.sp)>=0)best={sp,order,value:m[1].trim()}}}}
  return best?.value};
 assert.equal(marginLeft(doc.querySelector('#numbered strong')),'0','the title follows its number');
 assert.equal(marginLeft(doc.querySelector('#valued strong')),'auto','the order total stays right-aligned');
});

test('shop styles: input borders reach 3:1 on the paper, a locked payment keeps its hint readable',()=>{
 const css=['styles.css','customer-account.css','coupon.css','preparation-note.css'].map(f=>readFileSync(new URL(f,srcDir),'utf8')).join('\n');
 const rules=[...css.replace(/\/\*[\s\S]*?\*\//g,'').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([,sel,body])=>({sel:sel.trim(),body}));
 const inputRules=rules.filter(r=>/\b(input|textarea)\b/.test(r.sel)&&/border:1pxsolid/.test(r.body.replace(/\s/g,'')));
 assert.ok(inputRules.length>=5,'all text fields found');
 for(const r of inputRules)assert.match(r.body.replace(/\s/g,''),/border:1pxsolid#8a857c/,r.sel);
 const lum=hex=>{const c=[0,2,4].map(i=>parseInt(hex.slice(i+1,i+3),16)/255).map(v=>v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4);return 0.2126*c[0]+0.7152*c[1]+0.0722*c[2]};
 const ratio=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return (x+0.05)/(y+0.05)};
 assert.ok(ratio('#8a857c','#fbf1dc')>=3,'WCAG 1.4.11 against the paper');
 const locked=rules.filter(r=>r.sel==='.payment-row.locked');
 assert.ok(locked.length>0);
 for(const r of locked)assert.doesNotMatch(r.body,/opacity/,'the whole row (and its hint) is no longer faded');
 assert.ok(rules.some(r=>r.sel.includes('.payment-row.locked .payment-title')&&/opacity/.test(r.body)),'only the title and the radio look disabled');
});

// Pfand (docs/PFAND.md, migration 202611032301): "zzgl. 0,25 € Pfand" at the price of the card and of the product
// window, the cart's own row "Pfand" above the total (the quote's), and before the migration the shop loads without it.
test('Pfand: the note at the price, the cart row from the quote, and the shop before the deposit migration',async()=>{
 const supabase=shop(p=>p.id==='cola'?{...p,deposit_cents:25}:p);
 supabase.rpc=(rpc=>async(name,args)=>name==='quote_cart_v1'
  ?{data:{ok:true,orderType:'pickup',lines:[{productId:'cola',lineTotalCents:250,depositCents:25}],subtotalCents:250,discounts:[],discountCents:0,delivery:null,
    deliveryFeeCents:0,deliveryDiscountCents:0,depositCents:25,totalCents:275,vatBreakdown:{rates:[{rate:19,grossCents:275,netCents:231,vatCents:44}],grossCents:275,netCents:231,vatCents:44}},error:null}
  :rpc(name,args))(supabase.rpc.bind(supabase));
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  const card=name=>s.all('.pc').find(c=>c.querySelector('.pc-n')?.textContent===name);
  assert.equal(card('Cola').querySelector('.deposit-note').textContent,'zzgl. 0,25 € Pfand');
  assert.equal(card('Köfte Classic').querySelector('.deposit-note'),null,'no deposit, no note');
  await s.click(card('Cola').querySelector('button.add'));
  if(!s.$('.cart-drawer.is-open'))await s.click(s.$('.cart-trigger'));
  await new Promise(r=>setTimeout(r,300));
  const row=s.$('.cart-drawer .cart-deposit');
  assert.ok(row,'Pfand row in the cart');
  assert.match(row.textContent,/^Pfand0,25\s€$/);
  assert.match(s.$('.cart-drawer .cart-total').textContent,/2,75\s€/,'the total includes it');
 }finally{await s.done()}
 // Before the migration: the column is unknown, the products load without it.
 const old=shop();const plainFrom=old.from.bind(old);let refused=0;
 old.from=table=>{const q=plainFrom(table);if(table!=='products')return q;const select=q.select;
  q.select=columns=>{if(String(columns).includes('deposit_cents')){refused++;const failing={...q,then:(resolve,reject)=>Promise.resolve({data:null,error:{code:'42703',message:'column products.deposit_cents does not exist'}}).then(resolve,reject)};for(const k of ['eq','order'])failing[k]=()=>failing;return failing}return select(columns)};return q};
 const o=await mount(h(OrderingApp,{supabase:old}));
 try{
  assert.equal(refused,1,'asked once with the deposit');
  assert.equal(o.$('.ordering-error'),null,'no error');
  assert.ok(o.all('.pc-n').some(n=>n.textContent==='Cola'),'products shown');
 }finally{await o.done()}
});

// The cart panel next to the menu (desktop) shows the server's Pfand: a menu with a Cola brings 0,25 €, which only the
// quote knows (the Cola may be offered only in menus). The panel stays a preview before discounts (the checkout applies
// the offer's 1,15 € off): its goods plus that Pfand, 11,75 €.
test('the cart panel shows the quote\'s Pfand of a menu\'s Cola',async()=>{
 const supabase=shop();
 supabase.rpc=(rpc=>async(name,args)=>name==='quote_cart_v1'
  ?{data:{ok:true,orderType:'pickup',lines:[{productId:'menu',lineTotalCents:1150,depositCents:25}],subtotalCents:1150,discounts:[],discountCents:115,delivery:null,
    deliveryFeeCents:0,deliveryDiscountCents:0,depositCents:25,totalCents:1060,vatBreakdown:null},error:null}
  :rpc(name,args))(supabase.rpc.bind(supabase));
 const line={id:'l1',product:{id:'menu',name:'Köfte Menü',price_cents:1150,deposit_cents:0},quantity:1,unit_total_cents:1150,preparation_note:'',
  options:[{id:'s-classic',group_id:'main',name:'Köfte Classic',price_delta_cents:0,linked_product_id:'classic'},{id:'s-cola',group_id:'drink',name:'Cola',price_delta_cents:0,linked_product_id:'cola'}],
  component_options:[[],[]]};
 const s=await mount(h(OrderingApp,{supabase}),[line]);
 try{
  await s.wait(300);
  assert.equal(s.$('.cart-drawer.is-open'),null,'the drawer stays closed');
  assert.match(s.$('.cart-panel .deposit-row').textContent,/^Pfand0,25\s€$/);
  assert.match(s.$('.cart-panel .t').textContent,/11,75\s€/);
  assert.match(s.$('.cart-panel button.block .sum').textContent,/11,75\s€/);
 }finally{await s.done()}
});


// The Köfte-Menü as Köfteman sells it (captain, 29.11.2026): Köfte im Brot and Pommes are the only products of their
// slots, the drink is chosen (Cola, Fanta, Gazoz with photos, Ayran without). Köfte im Brot: Zutaten (four gratis, the
// rest +0,30 €) and Soße (1 gratis, Chili-Öl 0 €); Pommes: Soßen zu Pommes (2 gratis, Chili-Öl 0 €).
const KIB_OPTIONS={groups:[group('zutaten','Zutaten',0,null,false),group('sosse','Soße',0,3,false,1)],
 items:[...['Petersilie','Sumak-Zwiebel','Eisbergsalat','Tomate'].map(n=>item(`z-${n}`,'zutaten',n,0,`p-${n}`)),item('z-jalapeno','zutaten','Jalapeño',30,'p-jalapeno'),
  ...['Knoblauch','Joghurt','Samurai'].map(n=>item(`s-${n}`,'sosse',n,30,`p-${n}`)),item('s-chili','sosse','Chili-Öl',0,'p-chili')]};
const PS_OPTIONS={groups:[group('psosse','Soßen zu Pommes',0,null,false,2)],
 items:[...['Ketchup','Mayo','Samurai'].map(n=>item(`ps-${n}`,'psosse',n,30,`p-${n}`)),item('ps-chili','psosse','Chili-Öl',0,'p-chili')]};
const drinkSlot=(id,name,linked,imageUrl)=>({...item(id,'drink',name,0,linked,19),imageUrl});
const KM_CONFIG={pricingMode:'fixed_plus_surcharges',priceCents:1400,taxRate:7,
 slots:{groups:[group('main','Hauptgericht',1,1,true),group('side','Beilage',1,1,true),group('drink','Getränk',1,1,true)],
  items:[item('s-kib','main','Köfte im Brot',0,'kib'),item('s-pommes','side','Pommes',0,'pommes'),drinkSlot('s-ayran','Ayran','ayran',null),
   drinkSlot('s-gazoz','Gazoz','gazoz','/img/gazoz.png'),drinkSlot('s-fanta','Fanta','fanta','/img/fanta.png'),drinkSlot('s-cola','Coca-Cola','cola','/img/cola.png')]},
 products:{kib:{priceCents:900,taxRate:7,options:KIB_OPTIONS},pommes:{priceCents:400,taxRate:7,options:PS_OPTIONS},
  ...Object.fromEntries(['ayran','gazoz','fanta','cola'].map(id=>[id,{priceCents:300,taxRate:19,options:NONE}]))}};
const KM_FOOD={allergens:[],additives:[],products:Object.fromEntries(['km','kib','pommes','ayran','gazoz','fanta','cola'].map(id=>[id,none])),
 optionItems:Object.fromEntries([...KM_CONFIG.slots.items,...KIB_OPTIONS.items,...PS_OPTIONS.items].map(i=>[i.id,none]))};
const kmShop=()=>shopSupabase({rows:{tenants:[TENANT],categories:[{id:'menus',name:'Menüs',slug:'menues',sort_order:0}],products:[product('km','Köfte-Menü',1400,'menus')]},
 rpc:{get_storefront_food_info_v1:async()=>({data:KM_FOOD,error:null}),get_storefront_menus_v1:async()=>({data:[{productId:'km',config:KM_CONFIG,offer:{priceCents:1400,singleCents:1600,savingsCents:200},leads:[]}],error:null}),
  get_product_options_v1:async()=>({data:NONE,error:null}),quote_cart_v1:async()=>({data:null,error:null})}});

test('the Köfte-Menü dialog opens at "Zutaten für Köfte im Brot": nothing to tap first; price labels turn live; Chili-Öl stays gratis; the drink part has drink photos',async()=>{
 const s=await mount(h(OrderingApp,{supabase:kmShop()}));
 const price=name=>s.choice(name).querySelector('.choice-price').textContent.replace(/\s/g,' ');
 const prices=()=>s.all('.product-drawer .choice').map(c=>`${c.querySelector('.choice-copy > span').firstChild.textContent} ${c.querySelector('.choice-price').textContent.replace(/\s/g,' ')}`);
 try{
  await s.click(s.$('#category-menus .mc-hit'));
  assert.equal(s.text('.menu-progress-title'),'Schritt 1 von 4 · Zutaten für Köfte im Brot','the first step is the Köfte\'s Zutaten, no "Hauptgericht wählen"');
  assert.equal(button(s,'← ZURÜCK'),undefined,'it is the first step');
  assert.deepEqual(parts(s),['HHauptgerichtKöfte im Brot','BBeilagePommes','GetränkGetränk wählen'],'Köfte im Brot and Pommes come chosen');
  assert.deepEqual(s.all('.menu-part-media.is-drinks img').map(i=>i.getAttribute('src')),['/img/cola.png','/img/fanta.png','/img/gazoz.png'],'Cola, Fanta, Gazoz instead of a placeholder');
  assert.equal(s.$('.menu-part-media.is-drinks').classList.contains('is-3'),true);
  assert.equal(s.text('.option-price-rule'),'Petersilie, Sumak-Zwiebel, Eisbergsalat, Tomate gratis · jede weitere Zutat +0,30 €');
  assert.deepEqual(prices(),['Petersilie gratis','Sumak-Zwiebel gratis','Eisbergsalat gratis','Tomate gratis','Jalapeño +0,30 €']);
  assert.deepEqual(s.all('.product-drawer .option-tiles').map(e=>e.className),['option-tiles'],'the Zutaten stay compact tiles, three in a row');
  await s.click(button(s,'WEITER'));
  assert.equal(s.text('.menu-progress-title'),'Schritt 1 von 4 · Soße für Köfte im Brot');
  assert.equal(s.text('.option-price-rule'),'1 Soße gratis · Chili-Öl immer gratis · jede weitere Soße +0,30 €');
  assert.deepEqual(prices(),['Knoblauch gratis','Joghurt gratis','Samurai gratis','Chili-Öl gratis']);
  await pick(s,'Chili-Öl');
  assert.deepEqual(prices(),['Knoblauch gratis','Joghurt gratis','Samurai gratis','Chili-Öl gratis'],'Chili-Öl keeps the free sauce');
  await pick(s,'Samurai');
  assert.deepEqual(prices(),['Knoblauch +0,30 €','Joghurt +0,30 €','Samurai gratis','Chili-Öl gratis'],'1 Soße gratis used: the others at once +0,30 €');
  assert.equal(s.text('.drawer-total'),'GESAMT · 14,00 €inkl. MwSt.');
  await s.click(button(s,'WEITER'));
  assert.equal(s.text('.menu-progress-title'),'Schritt 2 von 4 · Soßen zu Pommes für Pommes','the Pommes part starts with its sauces, no "Beilage wählen"');
  assert.equal(s.text('.option-price-rule'),'2 Soßen gratis · Chili-Öl immer gratis · jede weitere Soße +0,30 €');
  await pick(s,'Ketchup');
  assert.equal(price('Mayo'),'gratis','one of two free sauces left');
  await pick(s,'Mayo');
  assert.deepEqual(prices(),['Ketchup gratis','Mayo gratis','Samurai +0,30 €','Chili-Öl gratis'],'two chosen: the rest +0,30 €, Chili-Öl gratis');
  await pick(s,'Samurai');
  assert.equal(s.text('.drawer-total'),'GESAMT · 14,30 €inkl. MwSt.','the label said what it costs');
  await s.click(button(s,'← ZURÜCK'));
  assert.equal(s.text('.menu-progress-title'),'Schritt 1 von 4 · Soße für Köfte im Brot','back goes to the Köfte\'s last step');
  await s.click(s.all('.menu-part')[2]);
  assert.equal(s.text('.menu-progress-title'),'Schritt 3 von 4 · Getränk wählen');
  assert.deepEqual(s.all('.product-drawer .option-tiles').map(e=>e.className),['option-tiles is-menu-slot'],'the slot\'s choice: two larger tiles in a row on a phone');
  await pick(s,'Fanta');
  await s.click(button(s,'WEITER'));
  assert.equal(s.text('.menu-progress-title'),'Schritt 4 von 4 · Übersicht');
  const add=button(s,'IN DEN WARENKORB');
  assert.deepEqual([...add.children].map(e=>[e.className,e.textContent.replace(/\s/g,' ')]),[['add-label','IN DEN WARENKORB'],['add-price','· 14,30 €']],
   'the words can shorten, the price stays whole');
 }finally{await s.done()}
});

test('starts: a new Köfte-Menü at the Köfte\'s Zutaten; "Zum Menü machen" from the Köfte at the Pommes sauce, its Zutaten kept',()=>{
 const menu=M.parseStorefrontMenus([{productId:'km',config:KM_CONFIG,leads:[]}])[0].config;
 assert.deepEqual(M.newMenuStart(menu),{units:[{itemId:'s-kib',options:[]},{itemId:'s-pommes',options:[]}],step:'options:main:0:zutaten'});
 assert.deepEqual(M.leadMenuStart(menu,{itemId:'s-kib',options:['z-Petersilie','s-Samurai']}),
  {units:[{itemId:'s-kib',options:['z-Petersilie','s-Samurai']},{itemId:'s-pommes',options:[]}],step:'options:side:0:psosse'});
 assert.deepEqual(M.newMenuStart(CONFIG),{units:[],step:'slot:main'},'a slot with a real choice still asks');
});
