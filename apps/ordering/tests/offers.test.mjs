// Offers in the shop (src/offers.ts, src/OfferViews.tsx, migration 202610231901, docs/AKTIONEN_COUPONS.md "Im Shop"):
// how the offers are read and worded, the countdown, the gap to the next minimum from the quote, and the shop in jsdom
// with the carousel, the page "Angebote", the hint "Noch … bis …" and the coupon field in the cart. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

// The shop modules transpiled into a temp dir like tests/vat-display.test.mjs; a stubbed Supabase answers per table.
const require=createRequire(new URL('../package.json',import.meta.url));
const srcDir=new URL('../src/',import.meta.url);
const dir=mkdtempSync(join(tmpdir(),'offers-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const transpile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
 .replace(/from ["']\.\/([A-Za-z]+)["']/g,"from './$1.mjs'")
 .replace(/from ["']@koefteman\/database\/password-recovery["']/g,"from './passwordRecoveryShared.mjs'")
 .replace(/from ["']@koefteman\/database\/auth-errors["']/g,"from './authErrorsShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/vat["']/g,"from './ordersVatShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/options["']/g,"from './ordersOptionsShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/menus["']/g,"from './ordersMenusShared.mjs'")
 .replace(/from ["']@koefteman\/shop-ui\/dialog["']/g,"from './shopUiDialog.mjs'")
 .replace(/from ["']@koefteman\/orders\/food["']/g,"from './ordersFoodShared.mjs'")
 .replace(/from ["']@koefteman\/orders\/coming-soon["']/g,"from './ordersComingSoonShared.mjs'")
 .replace(/from ["']@koefteman\/database\/product-labels["']/g,"from './productLabelsShared.mjs'")
 .replace(/from ["']lucide-react["']/g,`from '${pathToFileURL(require.resolve('lucide-react')).href}'`)
 .replace(/from ["']react\/jsx-runtime["']/g,`from '${pathToFileURL(require.resolve('react/jsx-runtime')).href}'`)
 .replace(/from ["']react["']/g,`from '${pathToFileURL(require.resolve('react')).href}'`);
for(const file of readdirSync(srcDir).filter(f=>/\.tsx?$/.test(f)&&!['main.tsx','worker.ts'].includes(f)))
 writeFileSync(join(dir,file.replace(/\.tsx?$/,'.mjs')),transpile(readFileSync(new URL(file,srcDir),'utf8')));
writeFileSync(join(dir,'passwordRecoveryShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/passwordRecovery.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'authErrorsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/authErrors.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersVatShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/vat.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersOptionsShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/options.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersMenusShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/menus.ts',import.meta.url),'utf8')).replace(/from ["']\.\/options(\.mjs)?["']/g,"from './ordersOptionsShared.mjs'"));
writeFileSync(join(dir,'shopUiDialog.mjs'),transpile(readFileSync(new URL('../../../packages/shop-ui/src/dialog.tsx',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersFoodShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/food.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersComingSoonShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/coming-soon.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'productLabelsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/productLabels.ts',import.meta.url),'utf8')));
const load=name=>import(pathToFileURL(join(dir,name)).href);
const offers=await load('offers.mjs');
const quotes=await load('cartQuote.mjs');
const {default:OrderingApp}=await load('OrderingApp.mjs');
const {default:CheckoutFlow}=await load('CheckoutFlow.mjs');
const {CART_STORAGE_KEY}=await load('shopStorage.mjs');
const {createElement:h}=await import('react');

const HOUR=3600e3;
const NOW=Date.parse('2026-10-24T10:00:00Z');
const offer=(over={})=>({id:'p1',label:'10 % auf alles',type:'percent_off',percent:10,amountCents:null,minOrderCents:0,startsAt:null,endsAt:null,
 orderTypes:['pickup','delivery'],newCustomersOnly:false,bundleRule:'exclude',includes:[],excludes:[],buyQuantity:null,getQuantity:null,rewardPercent:null,
 repeatable:false,rewards:[],...over});
const text=s=>s?.replace(/\s/g,' ');

test('reading the offers: well-formed ones kept with times as numbers, malformed ones dropped, the server clock remembered',()=>{
 const raw={now:'2026-10-24T10:00:30Z',promotions:[
  offer({endsAt:'2026-10-24T12:00:00+00:00',includes:[{kind:'category',name:'Getränke'},{kind:'x',name:'?'}],excludes:[{kind:'product',name:'Ayran'}]}),
  offer({id:'p2',label:'3 € Rabatt',type:'amount_off',percent:null,amountCents:300,minOrderCents:2000,orderTypes:['delivery','x'],newCustomersOnly:true,bundleRule:'only'}),
  offer({id:'p3',label:'Gratis liefern',type:'free_delivery',percent:null}),
  offer({id:'bad1',label:' '}),offer({id:'bad2',type:'bogo'}),offer({id:'bad3',percent:null}),offer({id:'bad4',type:'amount_off',amountCents:'3'}),offer({id:'bad5',minOrderCents:1.5}),null]};
 const parsed=offers.parseStorefrontOffers(raw,NOW);
 assert.equal(parsed.clockOffsetMs,30e3);
 assert.deepEqual(parsed.offers.map(o=>o.id),['p1','p2','p3']);
 assert.deepEqual(parsed.offers[0],{...offer(),endsAt:NOW+2*HOUR,includes:[{kind:'category',name:'Getränke'}],excludes:[{kind:'product',name:'Ayran'}]});
 assert.deepEqual(parsed.offers[1],{...offer({id:'p2',label:'3 € Rabatt',type:'amount_off',percent:null,amountCents:300,minOrderCents:2000,orderTypes:['delivery'],newCustomersOnly:true,bundleRule:'only'})});
 assert.equal(parsed.offers[2].percent,null);
 assert.deepEqual(offers.parseStorefrontOffers(null,NOW),{offers:[],clockOffsetMs:0});
 assert.deepEqual(offers.parseStorefrontOffers({promotions:'x'},NOW),{offers:[],clockOffsetMs:0});
});

test('loading: the public RPC with the tenant; an error or exception shows no offers',async()=>{
 const calls=[];
 const ok=await offers.loadStorefrontOffers({rpc:async(name,args)=>{calls.push([name,args]);return {data:{now:new Date().toISOString(),promotions:[offer()]},error:null}}},'tenant-a');
 assert.deepEqual(calls,[['get_storefront_promotions_v1',{p_tenant_id:'tenant-a'}]]);
 assert.equal(ok.offers.length,1);
 assert.deepEqual(await offers.loadStorefrontOffers({rpc:async()=>({data:null,error:{message:'x'}})},'t'),{offers:[],clockOffsetMs:0});
 assert.deepEqual(await offers.loadStorefrontOffers({rpc:async()=>{throw new Error('offline')}},'t'),{offers:[],clockOffsetMs:0});
});

test('wording: the value in big letters and the conditions as the restaurant set them',()=>{
 assert.equal(text(offers.offerValueText(offer(),'EUR')),'−10 %');
 assert.equal(text(offers.offerValueText(offer({percent:12.5}),'EUR')),'−12,5 %');
 assert.equal(text(offers.offerValueText(offer({type:'amount_off',percent:null,amountCents:350}),'EUR')),'−3,50 €');
 assert.equal(offers.offerValueText(offer({type:'free_delivery',percent:null}),'EUR'),'Gratis-Lieferung');
 assert.deepEqual(offers.offerConditions(offer(),'EUR'),['Menüs ausgenommen']);
 assert.deepEqual(offers.offerConditions(offer({includes:[{kind:'category',name:'Getränke'},{kind:'product',name:'Käse'}],excludes:[{kind:'product',name:'Ayran'}],
  bundleRule:'include',minOrderCents:2000,orderTypes:['delivery'],newCustomersOnly:true}),'EUR').map(text),
  ['Auf Getränke, Käse','Außer Ayran','Ab 20,00 € Bestellwert','Nur bei Lieferung','Für Neukunden mit Kundenkonto']);
 assert.deepEqual(offers.offerConditions(offer({bundleRule:'only',orderTypes:['pickup']}),'EUR'),['Nur auf Menüs','Nur bei Abholung']);
 assert.deepEqual(offers.offerConditions(offer({type:'free_delivery',percent:null,minOrderCents:2500,includes:[{kind:'category',name:'X'}]}),'EUR').map(text),['Ab 25,00 € Bestellwert'],'free delivery has no product filter');
});

test('reward offers (202610241301): buy X get Y and the free product are read and worded with what is bought and what comes free',()=>{
 const pide=offer({id:'b1',label:'Pide kaufen, Cola gratis',type:'buy_x_get_y',percent:null,buyQuantity:1,getQuantity:1,rewardPercent:'100.00',
  includes:[{kind:'product',name:'Pide'}],rewards:[{kind:'product',name:'Cola'}]});
 const half=offer({id:'b2',label:'2 + 1 Köfte',type:'buy_x_get_y',percent:null,buyQuantity:2,getQuantity:1,rewardPercent:50,repeatable:true,includes:[{kind:'category',name:'Köfte'}]});
 const drink=offer({id:'f1',label:'ab 25 € Getränk nach Wahl',type:'free_product',percent:null,minOrderCents:2500,getQuantity:1,rewardPercent:100,rewards:[{kind:'category',name:'Getränke'}]});
 const parsed=offers.parseStorefrontOffers({promotions:[pide,half,drink,offer({id:'bad6',type:'buy_x_get_y',percent:null,getQuantity:1,rewardPercent:100}),
  offer({id:'bad7',type:'free_product',percent:null,getQuantity:1,rewardPercent:0})]},NOW).offers;
 assert.deepEqual(parsed.map(o=>o.id),['b1','b2','f1'],'without buy quantity or with 0 % they are dropped');
 assert.deepEqual([parsed[0].rewardPercent,parsed[0].rewards,parsed[2].buyQuantity,parsed[1].repeatable],[100,[{kind:'product',name:'Cola'}],null,true]);
 assert.equal(offers.offerValueText(parsed[0],'EUR'),'1 + 1 gratis');
 assert.equal(text(offers.offerValueText(parsed[1],'EUR')),'2 + 1 50 % günstiger');
 assert.equal(offers.offerValueText(parsed[2],'EUR'),'Gratis dazu');
 assert.deepEqual(offers.offerConditions(parsed[0],'EUR'),['Beim Kauf von 1× Pide','1× Cola gratis, das günstigste Stück','Menüs ausgenommen']);
 assert.deepEqual(offers.offerConditions(parsed[1],'EUR').map(text),['Beim Kauf von 2× Köfte','1× davon 50 % günstiger, das günstigste Stück','Gilt mehrfach je vollem Satz','Menüs ausgenommen']);
 assert.deepEqual(offers.offerConditions(parsed[2],'EUR').map(text),['1× Getränke nach Wahl gratis','Menüs ausgenommen','Ab 25,00 € Bestellwert']);
});

test('countdown: days while far, then hours, minutes and seconds; nothing without an end or once over; ended offers leave',()=>{
 assert.equal(offers.countdownText(null,NOW),null);
 assert.equal(offers.countdownText(NOW,NOW),null);
 assert.equal(offers.countdownText(NOW+5*24*HOUR,NOW),'Endet in 5 Tagen');
 assert.equal(offers.countdownText(NOW+47*HOUR,NOW),'Endet in 1 Tag');
 assert.equal(offers.countdownText(NOW+5*HOUR+12*60e3+9e3,NOW),'Noch 05:12:09');
 assert.equal(offers.countdownText(NOW+999,NOW),'Noch 00:00:00');
 const list=[offer({id:'a'}),offer({id:'b',endsAt:NOW}),offer({id:'c',startsAt:NOW+1}),offer({id:'d',endsAt:NOW+1})];
 assert.deepEqual(offers.runningOffers(list,NOW).map(o=>o.id),['a','d']);
});

// quote_cart_v1's answer (pickup) for a cart of 17.50 €.
const quoteOf=(over={})=>({ok:true,orderType:'pickup',lines:[{lineTotalCents:1500},{lineTotalCents:250}],subtotalCents:1750,discounts:[],discountCents:0,
 delivery:null,deliveryFeeCents:0,deliveryDiscountCents:0,totalCents:1750,vatBreakdown:null,coupon:null,notApplied:[],...over});
const gap=(label,missingCents,over={})=>({promotionId:label,source:'automatic',label,code:null,reason:'min_order',missingCents,...over});

test('the next minimum: the smallest gap of an automatic promotion the quote names; coupons and other reasons do not count',()=>{
 const next=raw=>offers.nextThreshold(quotes.parseCartQuote(raw),[]);
 assert.deepEqual(next(quoteOf({notApplied:[gap('Gratis-Lieferung',750),gap('Gratis-Getränk',350),gap('Gutschein',100,{source:'coupon',code:'X'}),gap('Neu',50,{reason:'needs_account'})]})),
  {label:'Gratis-Getränk',missingCents:350});
 assert.equal(next(quoteOf({notApplied:[gap('Kaputt',null)]})),null);
 assert.equal(next(quoteOf()),null);
 assert.equal(offers.nextThreshold(null,[]),null);
 assert.equal(next({...quoteOf({notApplied:[gap('Gratis-Getränk',350)]}),ok:false,error:{code:'product_unavailable'}}),null,'not for a refused cart');
 assert.equal(text(offers.thresholdText({label:'Gratis-Getränk',missingCents:350},'EUR')),'Noch 3,50 € bis Gratis-Getränk');
 assert.deepEqual(quotes.parseCartQuote(quoteOf({notApplied:[gap('A',350),{source:'x',label:'B',reason:'min_order'},{source:'coupon',label:'C',reason:'unknown',code:'C',missingCents:null}]})).notApplied,
  [{promotionId:'A',source:'automatic',label:'A',reason:'min_order',missingCents:350},{promotionId:null,source:'coupon',label:'C',reason:'unknown',missingCents:null}]);
});

test('the next minimum: a free-delivery promotion is not named while the quote has no delivery fee (pickup, a free zone)',()=>{
 const list=offers.parseStorefrontOffers({promotions:[offer({id:'Gratis-Lieferung',label:'Gratis-Lieferung',type:'free_delivery',percent:null,minOrderCents:2500}),
  offer({id:'Gratis-Getränk',label:'Gratis-Getränk',type:'amount_off',percent:null,amountCents:250,minOrderCents:2450})]}).offers;
 const next=raw=>offers.nextThreshold(quotes.parseCartQuote(raw),list);
 const gaps={notApplied:[gap('Gratis-Lieferung',500),gap('Gratis-Getränk',700)]};
 assert.deepEqual(next(quoteOf(gaps)),{label:'Gratis-Getränk',missingCents:700},'pickup: the drink, not free delivery');
 assert.equal(next(quoteOf({notApplied:[gap('Gratis-Lieferung',500)]})),null);
 const zone=(feeCents)=>quoteOf({...gaps,orderType:'delivery',delivery:{zoneName:'Innenstadt',feeCents,minimumOrderCents:0},deliveryFeeCents:feeCents,totalCents:1750+feeCents});
 assert.deepEqual(next(zone(0)),{label:'Gratis-Getränk',missingCents:700},'a zone without a fee');
 assert.deepEqual(next(zone(300)),{label:'Gratis-Lieferung',missingCents:500},'with a delivery fee it counts');
});

test('coupon note: applied with its label, the reason in German, and in the pickup cart a delivery-only code says so',()=>{
 const c=(over)=>({code:'DREI',applied:false,reason:null,missingCents:null,label:'3 € Gutschein',...over});
 assert.equal(quotes.couponNote(null,'EUR'),null);
 assert.equal(quotes.couponNote(c({applied:true}),'EUR'),'Gutschein DREI eingelöst: 3 € Gutschein.');
 assert.equal(quotes.couponNote(c({reason:'order_type'}),'EUR'),'Dieser Gutschein gilt nicht für diese Bestellart.');
 assert.equal(quotes.couponNote(c({reason:'order_type'}),'EUR',true),'Dieser Gutschein gilt nur bei Lieferung; die Bestellart wählst du an der Kasse.');
 assert.equal(text(quotes.couponNote(c({reason:'min_order',missingCents:250}),'EUR',true)),'Für diesen Gutschein fehlen noch 2,50 € Bestellwert.');
});

// ---------- The shop in a browser (jsdom) ----------
const TENANT={id:'tenant-a',name:'Köfteman',currency:'EUR',domain:'koefteman.de'};
const product=(id,name,cents)=>({id,category_id:'cat',name,description:null,price_cents:cents,selling_price_gross_cents:cents,tax_rate:7,image_url:null,sort_order:0});
const CATALOG=[product('koefte','Köfte im Brot',750),product('cola','Cola',250)];
const CART=[{id:'l1',product:{id:'koefte',name:'Köfte im Brot',image_url:null},options:[],quantity:2,unit_total_cents:750},{id:'l2',product:{id:'cola',name:'Cola',image_url:null},options:[],quantity:1,unit_total_cents:250}];
function shopSupabase({rpc={}}={}){
 const calls=[];const rows={tenants:[TENANT],categories:[{id:'cat',name:'Köfte',slug:'koefte',sort_order:0}],products:CATALOG};
 return {calls,
  from(table){const q={select:()=>q,eq:()=>q,order:()=>q,in:()=>q,maybeSingle:async()=>({data:(rows[table]??[])[0]??null,error:null}),then:(resolve,reject)=>Promise.resolve({data:rows[table]??[],error:null}).then(resolve,reject)};return q},
  async rpc(name,args){calls.push([name,args]);return rpc[name]?rpc[name](args):{data:null,error:null}},
  auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
  channel:()=>({on(){return this},subscribe(){return this}}),removeChannel(){}};
}
async function mount(element,{storedCart=null,url='https://koefteman.de/'}={}){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url,pretendToBeVisual:true}).window;
 if(storedCart)win.localStorage.setItem(CART_STORAGE_KEY,JSON.stringify(storedCart));
 win.HTMLElement.prototype.scrollTo=function(){};win.scrollTo=()=>{};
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
 return {$,win,
  all:selector=>[...container.querySelectorAll(selector)].map(el=>text(el.textContent)),
  text:selector=>text($(selector)?.textContent??null),
  button:label=>[...container.querySelectorAll('button')].find(b=>b.textContent.includes(label)),
  async wait(ms){await act(()=>new Promise(resolve=>setTimeout(resolve,ms)))},
  async click(el){await act(async()=>{el.dispatchEvent(new win.MouseEvent('click',{bubbles:true}))});await settle()},
  async type(el,value){await act(async()=>{Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new win.Event('input',{bubbles:true}))})},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}
const iso=ms=>new Date(ms).toISOString();

test('the shop: the offers as pills in the start block (value and label, the first red); a pill opens the page with conditions and countdown, back to the menu',async()=>{
 const now=Date.now();
 const supabase=shopSupabase({rpc:{get_storefront_promotions_v1:async()=>({data:{now:iso(now),promotions:[
  offer({id:'p1',label:'Happy Hour',endsAt:iso(now+2*HOUR),minOrderCents:1500}),offer({id:'p2',label:'Gratis liefern',type:'free_delivery',percent:null,orderTypes:['delivery']})]},error:null})}});
 const shop=await mount(h(OrderingApp,{supabase}));
 try{
  assert.deepEqual(supabase.calls.find(([name])=>name==='get_storefront_promotions_v1'),['get_storefront_promotions_v1',{p_tenant_id:'tenant-a'}]);
  const hero=shop.$('main .hero');
  assert.ok(hero.querySelector('.ostrip'),'the pills sit in the start block, under the start line');
  assert.ok(shop.$('.category-nav').compareDocumentPosition(hero)&shop.win.Node.DOCUMENT_POSITION_FOLLOWING,'the sticky category bar comes before the start block');
  assert.deepEqual(shop.all('.ostrip .opill'),['−10 %Happy Hour','Gratis-LieferungGratis liefern']);
  assert.deepEqual(shop.all('.ostrip .opill b'),['−10 %','Gratis-Lieferung']);
  assert.ok(shop.$('.ostrip .opill').classList.contains('red'),'the first pill is red');
  assert.equal(shop.$('.offer-countdown'),null,'no countdown on the menu');
  await shop.click(shop.$('.ostrip .opill'));
  assert.equal(shop.win.location.hash,'#angebote');
  assert.equal(shop.text('.offers-page h1'),'Angebote');
  assert.deepEqual(shop.all('.offers-grid .offer-label'),['Happy Hour','Gratis liefern']);
  assert.deepEqual(shop.all('.offers-grid li'),['Menüs ausgenommen','Ab 15,00 € Bestellwert','Nur bei Lieferung']);
  assert.match(shop.text('.offers-grid .offer-ends'),/^Gültig bis .* Uhr$/);
  assert.match(shop.text('.offers-grid .offer-countdown'),/^Noch 0[12]:\d\d:\d\d$/);
  const first=shop.text('.offers-grid .offer-countdown');await shop.wait(1100);
  assert.notEqual(shop.text('.offers-grid .offer-countdown'),first,'the countdown ticks');
  assert.ok(!shop.$('.ostrip'),'the page, not the pills');
  await shop.click(shop.button('ZUR SPEISEKARTE'));
  assert.equal(shop.win.location.hash,'');
  assert.ok(shop.$('.ostrip')&&shop.$('.category-nav'));
 }finally{await shop.done()}
});

test('the shop: #angebote opens the page directly; no offers, no pills and an empty page; an offer that ends leaves',async()=>{
 const empty=shopSupabase({rpc:{get_storefront_promotions_v1:async()=>({data:{now:iso(Date.now()),promotions:[]},error:null})}});
 let shop=await mount(h(OrderingApp,{supabase:empty}),{url:'https://koefteman.de/#angebote'});
 try{
  assert.equal(shop.text('.offers-page .ordering-empty'),'Gerade gibt es keine Angebote. Schau bald wieder vorbei.');
  await shop.click(shop.button('JETZT BESTELLEN'));
  assert.ok(!shop.$('.ostrip')&&shop.$('.category-nav'),'no pills without offers');
 }finally{await shop.done()}
 const now=Date.now();
 const ending=shopSupabase({rpc:{get_storefront_promotions_v1:async()=>({data:{now:iso(now),promotions:[offer({label:'Gleich vorbei',endsAt:iso(now+1200)})]},error:null})}});
 shop=await mount(h(OrderingApp,{supabase:ending}));
 try{
  assert.deepEqual(shop.all('.ostrip .opill'),['−10 %Gleich vorbei']);
  await shop.wait(2100);
  assert.ok(!shop.$('.ostrip'),'the ended offer left');
 }finally{await shop.done()}
});

test('the cart: the server\'s discount rows, "Noch 3,50 € bis Gratis-Getränk" from the quote, and the coupon field sending its code',async()=>{
 const contexts=[];
 const supabase=shopSupabase({rpc:{quote_cart_v1:async({p_context})=>{contexts.push(p_context);return {data:p_context.couponCode==='LIEFER'
   ?quoteOf({coupon:{code:'LIEFER',applied:false,reason:'order_type',missingCents:null,label:'Liefergutschein'},notApplied:[gap('Gratis-Getränk',350)]})
   :p_context.couponCode?quoteOf({discounts:[{label:'10 % Herbst',code:null,discountCents:175,deliveryDiscountCents:0},{label:'1 € Gutschein',code:'EINS',discountCents:100,deliveryDiscountCents:0}],
     discountCents:275,totalCents:1475,coupon:{code:'EINS',applied:true,reason:null,missingCents:null,label:'1 € Gutschein'},notApplied:[gap('Gratis-Getränk',350)]})
   :quoteOf({discounts:[{label:'10 % Herbst',code:null,discountCents:175,deliveryDiscountCents:0}],discountCents:175,totalCents:1575,notApplied:[gap('Gratis-Lieferung',100),gap('Gratis-Getränk',350)]}),error:null}},
  get_storefront_promotions_v1:async()=>({data:{now:iso(Date.now()),promotions:[offer({id:'Gratis-Lieferung',label:'Gratis-Lieferung',type:'free_delivery',percent:null,minOrderCents:1850})]},error:null})}});
 const shop=await mount(h(OrderingApp,{supabase}),{storedCart:CART});
 try{
  await shop.click(shop.$('.cart-trigger'));await shop.wait(200);
  assert.deepEqual(contexts,[{}],'without a code the cart asks as before');
  assert.deepEqual(shop.all('.cart-discount'),['10 % Herbst−1,75 €']);
  assert.equal(shop.text('.cart-drawer .offer-threshold'),'Noch 3,50 € bis Gratis-Getränk','the pickup cart does not name free delivery');
  assert.equal(shop.text('.cart-total'),'Gesamt15,75 €');
  await shop.type(shop.$('.cart-drawer .coupon-entry input'),' eins ');
  await shop.click(shop.button('EINLÖSEN'));await shop.wait(200);
  assert.deepEqual(contexts.at(-1),{couponCode:'eins'},'the server normalises the code');
  assert.deepEqual(shop.all('.cart-discount'),['10 % Herbst−1,75 €','Gutschein EINS · 1 € Gutschein−1,00 €']);
  assert.equal(shop.text('.cart-drawer .coupon-note'),'Gutschein EINS eingelöst: 1 € Gutschein.');
  assert.equal(shop.text('.cart-total'),'Gesamt14,75 €');
  await shop.click(shop.$('.coupon-applied button'));
  await shop.type(shop.$('.cart-drawer .coupon-entry input'),'LIEFER');
  await shop.click(shop.button('EINLÖSEN'));await shop.wait(200);
  assert.equal(shop.text('.cart-drawer .coupon-note'),'Dieser Gutschein gilt nur bei Lieferung; die Bestellart wählst du an der Kasse.');
 }finally{await shop.done()}
});

test('the account page\'s checkout (no offers passed) loads the offers itself and does not name free delivery for pickup',async()=>{
 const supabase=shopSupabase({rpc:{quote_cart_v1:async()=>({data:quoteOf({notApplied:[gap('Gratis-Lieferung',500),gap('Gratis-Getränk',700)]}),error:null}),
  get_storefront_promotions_v1:async()=>({data:{now:iso(Date.now()),promotions:[offer({id:'Gratis-Lieferung',label:'Gratis-Lieferung',type:'free_delivery',percent:null,minOrderCents:2500})]},error:null})}});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:null,onBack(){},onFinished(){}}));
 try{
  await checkout.wait(300);
  assert.deepEqual(supabase.calls.find(([name])=>name==='get_storefront_promotions_v1'),['get_storefront_promotions_v1',{p_tenant_id:'tenant-a'}]);
  assert.equal(checkout.text('.offer-threshold'),'Noch 7,00 € bis Gratis-Getränk');
 }finally{await checkout.done()}
});
