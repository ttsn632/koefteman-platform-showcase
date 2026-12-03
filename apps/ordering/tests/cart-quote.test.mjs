// The server's quote in the shop (src/cartQuote.ts, src/useCartQuote.ts, migration 202610231002, docs/PREISBERECHNUNG.md):
// what is sent (the order's items, order type, postal code and coupon code), how the answer is read, the texts of its
// refusals, and the checkout in jsdom showing the quoted delivery fee, discounts, total and refusals. Coupons:
// migration 202610231501, buy X get Y and free products with a choice: 202610241301, docs/AKTIONEN_COUPONS.md. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

const require=createRequire(new URL('../package.json',import.meta.url));
const srcDir=new URL('../src/',import.meta.url);
const dir=mkdtempSync(join(tmpdir(),'cart-quote-'));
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
const quotes=await load('cartQuote.mjs');
const {orderItem,LOYALTY_ACCOUNT_REQUIRED,ZERO_TOTAL_ONLINE,ZERO_TOTAL_ONLINE_GUEST}=await load('loyalty.mjs');
const {CASH_REQUIRES_ACCOUNT,NO_PAYMENT_METHOD}=await load('paymentMethods.mjs');
const {default:CheckoutFlow}=await load('CheckoutFlow.mjs');
const {createElement:h}=await import('react');

const VAT={rates:[{rate:7,grossCents:1750,netCents:1636,vatCents:114}],grossCents:1750,netCents:1636,vatCents:114};
// price_cart's answers (202610231002) for two Köfte at 7.50 €.
const placed=(over={})=>({ok:true,orderType:'pickup',lines:[{productId:'koefte',lineTotalCents:1500,unitPriceCents:750}],subtotalCents:1500,discounts:[],discountCents:0,
 delivery:null,deliveryFeeCents:0,deliveryDiscountCents:0,totalCents:1500,vatBreakdown:{rates:[{rate:7,grossCents:1500,netCents:1402,vatCents:98}],grossCents:1500,netCents:1402,vatCents:98},...over});
const ZONE={zoneId:'z1',zoneName:'Innenstadt',feeCents:250,minimumOrderCents:1500};
const refused=(code,over={})=>({ok:false,error:{code,message:'x',errcode:'P0001',...over.error},lines:over.lines??[{lineTotalCents:1500}],subtotalCents:1500,...(over.delivery?{delivery:over.delivery}:{})});

test('the quote prices exactly what the order sends; the context carries the postal code only for a delivery',()=>{
 const cart=[{product:{id:'koefte'},quantity:2,options:[{id:'o1'}],preparation_note:' scharf '},{product:{id:'cola'},quantity:3,options:[],reward:{cardId:'k1',cardName:'Karte'}}];
 assert.deepEqual(quotes.quoteItems(cart),cart.map(orderItem));
 assert.deepEqual(quotes.quoteItems(cart)[1],{product_id:'cola',quantity:1,option_ids:[],preparation_note:null,stamp_card_id:'k1'});
 assert.deepEqual(quotes.quoteContext('pickup','10115'),{orderType:'pickup'});
 assert.deepEqual(quotes.quoteContext('delivery','10115'),{orderType:'delivery',postalCode:'10115'});
 assert.deepEqual(quotes.quoteContext('delivery','  '),{orderType:'delivery'});
 assert.deepEqual(quotes.quoteContext('pickup','',' sommer10 '),{orderType:'pickup',couponCode:'sommer10'},'the server normalises the code');
 assert.deepEqual(quotes.quoteContext('delivery','10115','  '),{orderType:'delivery',postalCode:'10115'});
 assert.deepEqual(quotes.quoteContext('pickup','','',{p1:'cola'}),{orderType:'pickup',rewardChoices:{p1:'cola'}},'the reward choices go along');
 assert.deepEqual(quotes.quoteContext('pickup','','',{}),{orderType:'pickup'},'no choice, no key');
});

test('reading the answer: a placed price, a refusal with the lines priced so far, anything else is no quote',()=>{
 assert.deepEqual(quotes.parseCartQuote(placed({orderType:'delivery',delivery:ZONE,deliveryFeeCents:250,totalCents:1750,vatBreakdown:VAT})),
  {ok:true,lineTotals:[1500],subtotalCents:1500,discountCents:0,discounts:[],delivery:{zoneName:'Innenstadt',feeCents:250,minimumOrderCents:1500},deliveryFeeCents:250,
   deliveryDiscountCents:0,depositCents:0,totalCents:1750,vatBreakdown:VAT,coupon:null,notApplied:[],rewards:[],error:null});
 const minimum=quotes.parseCartQuote(refused('delivery_minimum_not_reached',{error:{missingCents:750},delivery:ZONE}));
 assert.deepEqual(minimum,{ok:false,lineTotals:[1500],subtotalCents:1500,discountCents:0,discounts:[],delivery:{zoneName:'Innenstadt',feeCents:250,minimumOrderCents:1500},deliveryFeeCents:250,
  deliveryDiscountCents:0,depositCents:0,totalCents:null,vatBreakdown:null,coupon:null,notApplied:[],rewards:[],error:{code:'delivery_minimum_not_reached',message:'x',lineIndex:null,missingCents:750}});
 assert.equal(quotes.parseCartQuote(refused('product_unavailable',{error:{lineIndex:1}})).error.lineIndex,1);
 assert.equal(quotes.parseCartQuote(placed({vatBreakdown:null})).vatBreakdown,null,'no breakdown: "inkl. MwSt." only');
 // Pfand (docs/PFAND.md): the quote's deposit, part of its total; anything but whole cents above 0 is none.
 assert.equal(quotes.parseCartQuote(placed({depositCents:50,totalCents:1550})).depositCents,50);
 assert.equal(quotes.parseCartQuote(placed({depositCents:'50'})).depositCents,0);
 assert.equal(quotes.parseCartQuote(refused('product_unavailable',{depositCents:50})).depositCents,0,'a refusal has no deposit');
 for(const raw of [null,'x',{code:'rate_limited',hint:'rate_limited',retryAfterSeconds:30},{ok:true},placed({totalCents:'1500'}),placed({lines:[{lineTotalCents:1.5}]})])
  assert.equal(quotes.parseCartQuote(raw),null,JSON.stringify(raw));
});

test('loading: one RPC call with the tenant, the context and the items; an API error or a throw is no quote',async()=>{
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push([name,args]);return {data:placed(),error:null}}};
 const cart=[{product:{id:'koefte'},quantity:2,options:[]}];
 assert.equal((await quotes.loadCartQuote(db,'tenant-a',cart,{orderType:'pickup'})).totalCents,1500);
 assert.deepEqual(calls,[['quote_cart_v1',{p_tenant_id:'tenant-a',p_context:{orderType:'pickup'},p_items:cart.map(orderItem)}]]);
 assert.equal(await quotes.loadCartQuote({rpc:async()=>({data:null,error:{message:'boom'}})},'tenant-a',cart),null);
 assert.equal(await quotes.loadCartQuote({rpc:async()=>{throw new Error('offline')}},'tenant-a',cart),null);
});

test('line amounts come from the quote only when it priced every line',()=>{
 const quote=quotes.parseCartQuote(placed({lines:[{lineTotalCents:1500},{lineTotalCents:250}]}));
 assert.equal(quotes.lineAmount(quote,2,1,999),250);
 assert.equal(quotes.lineAmount(quote,3,1,999),999,'another cart');
 assert.equal(quotes.lineAmount(quotes.parseCartQuote(refused('product_unavailable',{lines:[]})),1,0,999),999,'refused before this line');
 assert.equal(quotes.lineAmount(null,1,0,999),999);
});

test('refusals the customer can act on are said in German; no address yet and an empty cart need no text',()=>{
 const text=(code,over)=>quotes.quoteProblem(quotes.parseCartQuote(refused(code,over)),'EUR')?.replace(/\s/g,' ');
 assert.equal(text('product_unavailable'),'Ein Produkt im Warenkorb ist nicht mehr verfügbar. Bitte entferne es.');
 assert.equal(text('option_too_few'),'Die Auswahl einer Position passt nicht mehr. Bitte bearbeite sie im Warenkorb.');
 assert.equal(text('loyalty_account_required'),LOYALTY_ACCOUNT_REQUIRED.replace(/\s/g,' '));
 assert.equal(text('delivery_outside_area'),'An diese Postleitzahl liefern wir aktuell nicht.');
 assert.equal(text('delivery_unavailable'),'Lieferung ist aktuell nicht verfügbar.');
 assert.equal(text('delivery_minimum_not_reached',{error:{missingCents:750},delivery:ZONE}),'Der Mindestbestellwert für dieses Liefergebiet beträgt 15,00 €. Es fehlen noch 7,50 €.');
 assert.equal(text('tenant_unavailable'),'Dieses Restaurant nimmt gerade keine Bestellungen an.');
 assert.equal(text('delivery_address_required'),undefined);
 assert.equal(text('cart_empty'),undefined);
 assert.equal(quotes.quoteProblem(quotes.parseCartQuote(placed()),'EUR'),null);
 assert.equal(quotes.quoteProblem(null,'EUR'),null);
});

// ---------- The checkout in a browser (jsdom) ----------
const TENANT={id:'tenant-a',name:'Köfteman',currency:'EUR',domain:'koefteman.de'};
const CART=[{id:'l1',product:{id:'koefte',name:'Köfte im Brot',image_url:null},options:[],unit_total_cents:750,quantity:2}];
const none={allergens:[],additives:[]};
const DECLARED={allergens:[],additives:[],products:{koefte:none},optionItems:{}};
const PLACED={data:{orderId:'o1',orderNumber:'7',checkoutToken:null,totalCents:1750,deliveryFeeCents:250,vatBreakdown:VAT},error:null};
function shopSupabase(quote,{signedIn=false,order=async()=>PLACED}={}){
 const calls=[];
 const session=signedIn?{user:{id:'u1',email:'kunde@example.de',user_metadata:{name:'Kunde',phone:'0301234567'}}}:null;
 return {calls,
  from(){const q={select:()=>q,eq:()=>q,order:()=>q,in:()=>q,maybeSingle:async()=>({data:null,error:null}),then:(resolve,reject)=>Promise.resolve({data:[],error:null}).then(resolve,reject)};return q},
  async rpc(name,args){calls.push([name,args]);if(name==='quote_cart_v1')return {data:await quote(args),error:null};if(name==='ensure_customer_account')return {data:{id:'c1',name:'Kunde',phone:'0301234567'},error:null};
   if(name==='create_public_order_secure_v2')return order(args);return {data:null,error:null}},
  auth:{getSession:async()=>({data:{session}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),updateUser:async()=>({data:{user:session?.user},error:null})},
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
 const wait=ms=>act(()=>new Promise(resolve=>setTimeout(resolve,ms)));
 await act(async()=>{root.render(element)});await wait(0);
 const $=selector=>container.querySelector(selector);
 const flat=el=>el?.textContent.replace(/\s/g,' ')??null;
 return {$,wait,
  text:selector=>flat($(selector)),
  texts:selector=>[...container.querySelectorAll(selector)].map(flat),
  vatRows:()=>[...container.querySelectorAll('.vat-summary dt')].map(dt=>`${dt.textContent} ${dt.nextSibling.textContent}`.replace(/\s/g,' ')),
  async click(el){await act(async()=>{el.dispatchEvent(new win.MouseEvent('click',{bubbles:true}))});await wait(0)},
  async type(el,value){await act(async()=>{Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new win.Event('input',{bubbles:true}))})},
  async submit(form){await act(async()=>{form.dispatchEvent(new win.Event('submit',{bubbles:true,cancelable:true}))});await wait(0)},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}
const postalInput=checkout=>checkout.$('input[autocomplete="postal-code"]');
const deliveryButton=checkout=>[...checkout.$('.choice-grid').querySelectorAll('button')].find(b=>b.textContent.includes('LIEFERUNG'));

test('checkout: delivery asks the quote with the postal code and shows the zone fee, the total and the VAT it returns',async()=>{
 const quote=async({p_context})=>p_context.orderType!=='delivery'?placed():!p_context.postalCode?refused('delivery_address_required')
  :p_context.postalCode==='10115'?placed({orderType:'delivery',delivery:ZONE,deliveryFeeCents:250,totalCents:1750,vatBreakdown:VAT}):refused('delivery_outside_area');
 const supabase=shopSupabase(quote,{signedIn:true});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.wait(200);
  assert.equal(checkout.text('.summary-total'),'GESAMT15,00 €');
  await checkout.click(deliveryButton(checkout));
  await checkout.type(postalInput(checkout),'10115');
  await checkout.wait(200);
  assert.deepEqual(supabase.calls.filter(([n])=>n==='quote_cart_v1').map(([,a])=>a.p_context),[{orderType:'pickup'},{orderType:'delivery',postalCode:'10115'}],'one quote per settled change');
  assert.ok(checkout.texts('.summary-line').includes('Liefergebühr · Innenstadt2,50 €'),checkout.texts('.summary-line').join(' | '));
  assert.equal(checkout.text('.summary-total'),'GESAMT17,50 €');
  assert.deepEqual(checkout.vatRows(),['enthaltene MwSt. 7 % 1,14 €']);
  await checkout.type(postalInput(checkout),'99999');
  await checkout.wait(200);
  assert.match(checkout.text('.checkout-error[role="alert"]'),/Außerhalb unseres Liefergebiets/);
  assert.ok(checkout.$('button[type="submit"]').disabled,'cannot order outside the area');
  assert.equal(checkout.text('.summary-total'),'GESAMT15,00 €','no fee without a zone');
 }finally{await checkout.done()}
});

test('checkout: the minimum order of the zone is shown under the total and blocks the order before the RPC',async()=>{
 const quote=async({p_context})=>p_context.postalCode?refused('delivery_minimum_not_reached',{error:{missingCents:250},delivery:{...ZONE,minimumOrderCents:1750}}):placed();
 const supabase=shopSupabase(quote,{signedIn:true});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.click(deliveryButton(checkout));
  await checkout.type(postalInput(checkout),'10115');
  await checkout.type(checkout.$('input[autocomplete="street-address"]'),'Weg 1');
  await checkout.type(checkout.$('input[autocomplete="address-level2"]'),'Berlin');
  await checkout.wait(200);
  const note='Der Mindestbestellwert für dieses Liefergebiet beträgt 17,50 €. Es fehlen noch 2,50 €.';
  assert.equal(checkout.text('.checkout-error[role="status"]'),note);
  await checkout.submit(checkout.$('form.checkout-grid'));
  assert.ok(!supabase.calls.some(([n])=>n==='create_public_order_secure_v2'),'refused before the order RPC');
  assert.equal(checkout.text('.checkout-error:not([role])'),note);
 }finally{await checkout.done()}
});

test('checkout: an answer for an earlier postal code is never shown for the current one',async()=>{
 const pending=[];
 const quote=args=>new Promise(resolve=>pending.push({args,resolve}));
 const supabase=shopSupabase(quote,{signedIn:true});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.click(deliveryButton(checkout));
  await checkout.type(postalInput(checkout),'10115');
  await checkout.wait(200);
  await checkout.type(postalInput(checkout),'99999');
  await checkout.wait(200);
  const early=pending.find(p=>p.args.p_context.postalCode==='10115');
  await checkout.wait(0);early.resolve(placed({orderType:'delivery',delivery:ZONE,deliveryFeeCents:250,totalCents:1750,vatBreakdown:VAT}));await checkout.wait(0);
  assert.equal(checkout.text('.summary-total'),'GESAMT15,00 €','the 10115 fee is not shown for 99999');
  assert.ok(!checkout.texts('.summary-line').some(t=>t.startsWith('Liefergebühr')));
  pending.find(p=>p.args.p_context.postalCode==='99999').resolve(refused('delivery_outside_area'));await checkout.wait(0);
  assert.match(checkout.text('.checkout-error[role="alert"]'),/Außerhalb unseres Liefergebiets/);
 }finally{await checkout.done()}
});

// No quote at the moment of ordering (still on its way, rate limited, offline): the server prices and checks the order.
async function orderDeliveryWithoutQuote(order){
 const supabase=shopSupabase(async()=>({code:'rate_limited',hint:'rate_limited',retryAfterSeconds:30}),{signedIn:true,order});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 await checkout.click(deliveryButton(checkout));
 await checkout.type(postalInput(checkout),'10115');
 await checkout.type(checkout.$('input[autocomplete="street-address"]'),'Weg 1');
 await checkout.type(checkout.$('input[autocomplete="address-level2"]'),'Berlin');
 await checkout.wait(200);
 await checkout.submit(checkout.$('form.checkout-grid'));
 await checkout.wait(0);
 return {checkout,placed:supabase.calls.some(([n])=>n==='create_public_order_secure_v2')};
}

test('checkout: without a quote the confirmation shows the delivery fee the order RPC returns, so the lines add up to the total',async()=>{
 const {checkout,placed}=await orderDeliveryWithoutQuote(async()=>PLACED);
 try{
  assert.ok(placed,'ordered without a quote');
  const lines=checkout.texts('.success-line');
  assert.ok(lines.some(t=>t.startsWith('Liefergebühr')&&t.endsWith('2,50 €')),lines.join(' | '));
 }finally{await checkout.done()}
});

test('checkout: without a quote the server\'s delivery refusals are said in German',async()=>{
 const cases=[['Minimum order value for delivery is not reached','Der Mindestbestellwert für dieses Liefergebiet ist noch nicht erreicht.'],
  ['Delivery address is outside the delivery area','An diese Postleitzahl liefern wir aktuell nicht.'],['Delivery is currently unavailable','Lieferung ist aktuell nicht verfügbar.']];
 for(const [message,text] of cases){
  const {checkout,placed}=await orderDeliveryWithoutQuote(async()=>({data:null,error:{message,code:'P0001',hint:null}}));
  try{
   assert.ok(placed,'the order RPC decided');
   assert.equal(checkout.text('.checkout-error:not([role])'),text);
  }finally{await checkout.done()}
 }
});

test('checkout: a reward-only delivery paid online without a quote is not refused as zero total; the order RPC prices the fee',async()=>{
 const REWARD_CART=[{...CART[0],quantity:1,unit_total_cents:0,reward:{cardId:'k1',cardName:'Karte'}}];
 const original=globalThis.fetch;
 globalThis.fetch=async input=>String(input).startsWith('/api/payment-methods')?new Response(JSON.stringify({stripe:true}),{status:200}):new Response('{}',{status:500});
 const supabase=shopSupabase(async()=>({code:'rate_limited',hint:'rate_limited',retryAfterSeconds:30}),{signedIn:true,order:async()=>({data:{...PLACED.data,checkoutToken:'t1',totalCents:250},error:null})});
 const rpc=supabase.rpc;supabase.rpc=async(name,args)=>name==='get_checkout_payment_methods_v1'?(supabase.calls.push([name,args]),{data:{stripe:true,paypal:false,cash:true},error:null}):rpc(name,args);
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:REWARD_CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.click(deliveryButton(checkout));
  await checkout.type(postalInput(checkout),'10115');
  await checkout.type(checkout.$('input[autocomplete="street-address"]'),'Weg 1');
  await checkout.type(checkout.$('input[autocomplete="address-level2"]'),'Berlin');
  await checkout.wait(200);
  await checkout.submit(checkout.$('form.checkout-grid'));
  await checkout.wait(0);
  const [,args]=supabase.calls.find(([n])=>n==='create_public_order_secure_v2')??[];
  assert.equal(args?.p_payment_method,'stripe','the order RPC decided');
  assert.notEqual(checkout.text('.checkout-error:not([role])'),ZERO_TOTAL_ONLINE);
 }finally{globalThis.fetch=original;await checkout.done()}
});

// ---------- Coupons and promotions (202610231501) ----------
const DISCOUNTED=placed({lines:[{productId:'koefte',lineTotalCents:1500,discountCents:300}],discountCents:300,totalCents:1200,
 discounts:[{promotionId:'p1',source:'coupon',label:'3 € Gutschein',code:'DREI',type:'amount_off',discountCents:300,deliveryDiscountCents:0,lines:[{index:0,discountCents:300}]}],
 coupon:{code:'DREI',applied:true,reason:null,missingCents:null,label:'3 € Gutschein'},notApplied:[],
 vatBreakdown:{rates:[{rate:7,grossCents:1200,netCents:1121,vatCents:79}],grossCents:1200,netCents:1121,vatCents:79}});
const couponRefused=(reason,missingCents=null)=>placed({coupon:{code:'DREI',applied:false,reason,missingCents,label:'3 € Gutschein'},
 notApplied:[{promotionId:'p1',source:'coupon',label:'3 € Gutschein',code:'DREI',reason,missingCents}]});

test('reading the discounts and the coupon of a quote',()=>{
 const q=quotes.parseCartQuote(DISCOUNTED);
 assert.deepEqual(q.discounts,[{label:'3 € Gutschein',code:'DREI',discountCents:300,deliveryDiscountCents:0}]);
 assert.deepEqual(q.coupon,{code:'DREI',applied:true,reason:null,missingCents:null,label:'3 € Gutschein'});
 assert.equal(q.discountCents,300);assert.equal(q.totalCents,1200);
 assert.equal(quotes.lineAmount(q,1,0,999),1500,'a line shows its price before the discount; the discount has its own row');
 const free=quotes.parseCartQuote(placed({deliveryFeeCents:250,deliveryDiscountCents:250,discounts:[{label:'Gratis-Lieferung',code:null,discountCents:0,deliveryDiscountCents:250}]}));
 assert.equal(free.deliveryDiscountCents,250);assert.deepEqual(free.discounts,[{label:'Gratis-Lieferung',code:null,discountCents:0,deliveryDiscountCents:250}]);
 const minimum=quotes.parseCartQuote(couponRefused('min_order',250)).coupon;
 assert.deepEqual(minimum,{code:'DREI',applied:false,reason:'min_order',missingCents:250,label:'3 € Gutschein'});
 assert.equal(quotes.parseCartQuote(placed({discounts:[{label:'x',discountCents:'3'}]})).discounts.length,0,'a malformed discount is dropped');
});

test('coupon reasons are said in German; only a lost combination lets the order through',()=>{
 const text=(reason,missing=null)=>quotes.couponReasonText(reason,missing,'EUR')?.replace(/\s/g,' ');
 assert.equal(text('unknown'),'Diesen Gutscheincode kennen wir nicht.');
 assert.equal(text('expired'),'Dieser Gutschein ist abgelaufen.');
 assert.equal(text('usage_limit'),'Dieser Gutschein ist bereits aufgebraucht.');
 assert.equal(text('usage_limit_customer'),'Du hast diesen Gutschein bereits eingelöst.');
 assert.equal(text('not_new_customer'),'Dieser Gutschein gilt nur für die erste Bestellung.');
 assert.equal(text('not_available'),'Dieser Gutschein kann für diese Bestellung nicht eingelöst werden.');
 assert.equal(text('reward_review'),'Dein Kundenkonto wird vom Restaurant noch geprüft; bis dahin gilt dieser Gutschein nicht.');
 assert.equal(text('min_order',250),'Für diesen Gutschein fehlen noch 2,50 € Bestellwert.');
 assert.equal(text('something_new'),'Dieser Gutschein kann nicht eingelöst werden.');
 assert.equal(text(null),undefined);
 for(const reason of ['unknown','not_started','expired','order_type','needs_account','needs_verified_phone','not_new_customer','usage_limit','usage_limit_customer','not_available','reward_review','no_eligible_items','min_order','no_delivery_fee','not_combinable','no_discount','needs_more_items','reward_missing'])
  assert.ok(text(reason)&&text(reason)!=='Dieser Gutschein kann nicht eingelöst werden.',reason);
 assert.equal(quotes.couponBlocksOrder(quotes.parseCartQuote(couponRefused('expired')).coupon),true);
 assert.equal(quotes.couponBlocksOrder(quotes.parseCartQuote(couponRefused('not_combinable')).coupon),false);
 assert.equal(quotes.couponBlocksOrder(quotes.parseCartQuote(DISCOUNTED).coupon),false);
 assert.equal(quotes.couponBlocksOrder(null),false);
 assert.equal(quotes.couponOrderError({code:'22023',message:'Coupon code does not apply',hint:'coupon_usage_limit'},'EUR'),'Dieser Gutschein ist bereits aufgebraucht.');
 assert.equal(quotes.couponOrderError({code:'22023',message:'Coupon code does not apply',hint:'coupon_not_available'},'EUR'),'Dieser Gutschein kann für diese Bestellung nicht eingelöst werden.');
 assert.equal(quotes.couponOrderError({code:'22023',message:'Coupon code does not apply',hint:'coupon_reward_review'},'EUR'),'Dein Kundenkonto wird vom Restaurant noch geprüft; bis dahin gilt dieser Gutschein nicht.');
 assert.equal(quotes.couponOrderError({hint:'rate_limited'},'EUR'),null);
 assert.equal(quotes.couponOrderError(null,'EUR'),null);
});

test('the discounts of a placed order: one labelled row each, malformed rows left out',()=>{
 const rows=quotes.orderDiscounts([{label:'5 % auf alles',code:null,discountCents:88},{label:'3 € Gutschein',code:'DREI',discountCents:300},{label:'x',discountCents:'3'},null]);
 assert.deepEqual(rows,[{label:'5 % auf alles',code:null,discountCents:88},{label:'3 € Gutschein',code:'DREI',discountCents:300}]);
 assert.deepEqual(rows.map(quotes.discountLabel),['5 % auf alles','Gutschein DREI · 3 € Gutschein']);
 assert.deepEqual(quotes.orderDiscounts(undefined),[]);
});

test('price_changed: no answer for other errors; the order total from the details when it came with it',()=>{
 assert.equal(quotes.priceChangedTotal({hint:'coupon_expired'}),null);
 assert.equal(quotes.priceChangedTotal(null),null);
 assert.deepEqual(quotes.priceChangedTotal({code:'22023',hint:'price_changed',details:'1750'}),{totalCents:1750});
 assert.deepEqual(quotes.priceChangedTotal({hint:'price_changed',details:null}),{totalCents:null});
 assert.equal(quotes.priceChangedText(1750,'EUR').replace(/\s/g,' '),'Der Preis deiner Bestellung hat sich geändert: Gesamt jetzt 17,50 €. Bitte prüfe ihn und bestelle erneut.');
});

test('checkout: an order that would cost more than shown is refused; the new total is shown without the quote\'s discount rows and VAT, quoted again and confirmed with the next order',async()=>{
 const contexts=[];
 const order=async({p_context})=>{contexts.push(p_context);return contexts.length===1
  ?{data:null,error:{code:'22023',message:'The order total is higher than shown',hint:'price_changed',details:'1500'}}
  :{data:{...PLACED.data,totalCents:1500,deliveryFeeCents:0},error:null}};
 const supabase=shopSupabase(async()=>DISCOUNTED,{signedIn:true,order});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.wait(200);
  assert.equal(checkout.text('.summary-total'),'GESAMT12,00 €');
  assert.equal(checkout.texts('.summary-discount').length,1,'the quote\'s discount row');
  assert.ok(checkout.$('.vat-summary'),'the quote\'s VAT');
  const quotesBefore=supabase.calls.filter(([n])=>n==='quote_cart_v1').length;
  await checkout.submit(checkout.$('form.checkout-grid'));
  await checkout.wait(200);
  assert.deepEqual(contexts[0],{expectedTotalCents:1200});
  assert.equal(checkout.text('.checkout-error:not([role])'),'Der Preis deiner Bestellung hat sich geändert: Gesamt jetzt 15,00 €. Bitte prüfe ihn und bestelle erneut.');
  assert.equal(checkout.text('.summary-total'),'GESAMT15,00 €');
  assert.equal(checkout.texts('.summary-discount').length,0,'no discount row the order does not get');
  assert.equal(checkout.$('.vat-summary'),null,'no VAT of the quote\'s total');
  assert.ok(checkout.texts('.summary-line').some(t=>t.includes('Köfte im Brot')),'the item lines stay');
  assert.ok(supabase.calls.filter(([n])=>n==='quote_cart_v1').length>quotesBefore,'a fresh quote was asked');
  await checkout.submit(checkout.$('form.checkout-grid'));
  assert.deepEqual(contexts[1],{expectedTotalCents:1500},'confirmed at the new total');
 }finally{await checkout.done()}
});

const couponInput=checkout=>checkout.$('input[aria-label="Gutscheincode"]');
const redeemButton=checkout=>[...checkout.$('.coupon-field').querySelectorAll('button')].find(b=>b.textContent==='EINLÖSEN');

test('checkout: a redeemed code is quoted, shown as a discount row and sent with the order',async()=>{
 const quote=async({p_context})=>p_context.couponCode==='drei'?DISCOUNTED:placed();
 const supabase=shopSupabase(quote,{signedIn:true,order:async()=>({data:{...PLACED.data,totalCents:1200,deliveryFeeCents:0,discountCents:300,vatBreakdown:DISCOUNTED.vatBreakdown},error:null})});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.wait(200);
  assert.ok(redeemButton(checkout).disabled,'nothing to redeem yet');
  await checkout.type(couponInput(checkout),'drei');
  await checkout.click(redeemButton(checkout));
  await checkout.wait(200);
  assert.deepEqual(supabase.calls.filter(([n])=>n==='quote_cart_v1').map(([,a])=>a.p_context),[{orderType:'pickup'},{orderType:'pickup',couponCode:'drei'}]);
  assert.ok(checkout.texts('.summary-line').includes('Gutschein DREI · 3 € Gutschein−3,00 €'),checkout.texts('.summary-line').join(' | '));
  assert.equal(checkout.text('.summary-total'),'GESAMT12,00 €');
  assert.equal(checkout.text('.coupon-note'),'Gutschein DREI eingelöst: 3 € Gutschein.');
  await checkout.submit(checkout.$('form.checkout-grid'));
  const [,args]=supabase.calls.find(([n])=>n==='create_public_order_secure_v2')??[];
  assert.deepEqual(args?.p_context,{couponCode:'drei',expectedTotalCents:1200},'the code and the total the checkout showed');
  assert.ok(checkout.texts('.success-line').some(t=>t==='Rabatt−3,00 €'),checkout.texts('.success-line').join(' | '));
 }finally{await checkout.done()}
});

test('checkout: a code that does not apply is explained and blocks the order before the RPC; removing it orders without',async()=>{
 const quote=async({p_context})=>p_context.couponCode?couponRefused('min_order',250):placed();
 const supabase=shopSupabase(quote,{signedIn:true});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.type(couponInput(checkout),'DREI');
  await checkout.click(redeemButton(checkout));
  await checkout.wait(200);
  const note='Für diesen Gutschein fehlen noch 2,50 € Bestellwert.';
  assert.equal(checkout.text('.coupon-note'),note);
  assert.equal(checkout.text('.summary-total'),'GESAMT15,00 €');
  await checkout.submit(checkout.$('form.checkout-grid'));
  assert.ok(!supabase.calls.some(([n])=>n==='create_public_order_secure_v2'),'refused before the order RPC');
  assert.equal(checkout.text('.checkout-error:not([role])'),note);
  await checkout.click([...checkout.$('.coupon-field').querySelectorAll('button')].find(b=>b.textContent==='ENTFERNEN'));
  await checkout.wait(200);
  await checkout.submit(checkout.$('form.checkout-grid'));
  const [,args]=supabase.calls.find(([n])=>n==='create_public_order_secure_v2')??[];
  assert.deepEqual(args?.p_context,{expectedTotalCents:1500},'ordered without the code, at the total shown');
 }finally{await checkout.done()}
});

test('checkout: a code beaten by a better promotion does not block; the order RPC\'s coupon refusal is said in German',async()=>{
 let answer={data:null,error:{code:'22023',message:'Coupon code does not apply',hint:'coupon_usage_limit',details:null}};
 const supabase=shopSupabase(async({p_context})=>p_context.couponCode?couponRefused('not_combinable'):placed(),{signedIn:true,order:async()=>answer});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.type(couponInput(checkout),'DREI');
  await checkout.click(redeemButton(checkout));
  await checkout.wait(200);
  assert.match(checkout.text('.coupon-note'),/bessere Aktion/);
  await checkout.submit(checkout.$('form.checkout-grid'));
  assert.ok(supabase.calls.some(([n])=>n==='create_public_order_secure_v2'),'not blocked by the shop');
  assert.equal(checkout.text('.checkout-error:not([role])'),'Dieser Gutschein ist bereits aufgebraucht.');
 }finally{await checkout.done()}
});

test('credit of the customer account (step 9, docs/GUTHABEN_PUNKTE.md): its "Guthaben" row comes like any discount and is labelled as such',()=>{
 const q=quotes.parseCartQuote(placed({discounts:[
  {promotionId:'p1',source:'automatic',label:'10 % Herbst',code:null,type:'percent_off',discountCents:150,deliveryDiscountCents:0,lines:[{index:0,discountCents:150}]},
  {promotionId:null,source:'credit',label:'Guthaben',code:null,type:'credit',discountCents:500,deliveryDiscountCents:0,lines:[{index:0,discountCents:500}]}],
  discountCents:650,totalCents:850,credit:{balanceCents:800,appliedCents:500}}));
 assert.deepEqual(q.discounts.map(d=>[quotes.discountLabel(d),d.discountCents]),[['10 % Herbst',150],['Guthaben',500]],'after the promotions');
 assert.equal(q.totalCents,850);
 assert.deepEqual(quotes.orderDiscounts([{label:'Guthaben',code:null,discountCents:500}]),[{label:'Guthaben',code:null,discountCents:500}],'a placed order lists it too');
});

// price_cart's rewards (202610241301): a free drink to choose and a missing buy-X-get-Y reward.
const DRINKS=[{productId:'wasser',productName:'Wasser',priceCents:180,needsOptions:false},{productId:'cola',productName:'Cola',priceCents:250,needsOptions:false},
 {productId:'saft',productName:'Saft',priceCents:300,needsOptions:true}];
const freeDrink=(over={})=>({promotionId:'p1',source:'automatic',label:'ab 25 € Getränk nach Wahl',code:null,type:'free_product',percent:100,quantity:1,
 missingQuantity:1,chosenProductId:null,applied:false,products:DRINKS,...over});

test('reading the rewards of a quote; the question above their products',()=>{
 const q=quotes.parseCartQuote(placed({rewards:[freeDrink(),{...freeDrink({promotionId:'p2',type:'buy_x_get_y',label:'2 Köfte → Pommes gratis',percent:'50.00',
  products:[{productId:'pommes',productName:'Pommes',priceCents:300}]})},{promotionId:'p3',type:'percent_off',products:[]},{type:'free_product'}]}));
 assert.equal(q.rewards.length,2,'unknown types and malformed rows are dropped');
 assert.deepEqual(q.rewards[0],{promotionId:'p1',type:'free_product',label:'ab 25 € Getränk nach Wahl',code:null,percent:100,missingQuantity:1,chosenProductId:null,applied:false,products:DRINKS});
 assert.equal(q.rewards[1].percent,50,'numeric percent as the database sends it');
 assert.equal(quotes.rewardPrompt(q.rewards[0]),'Gratis dazu – wähle aus:');
 assert.equal(quotes.rewardPrompt(q.rewards[1]),'Pommes 50 % günstiger dazunehmen?');
 assert.equal(quotes.rewardPrompt({...q.rewards[1],percent:100}),'Pommes gratis dazunehmen?');
 assert.equal(quotes.rewardPrompt({...q.rewards[0],missingQuantity:0,applied:true,chosenProductId:'cola'}),'Gratis dabei – du kannst noch wechseln:');
 assert.equal(quotes.rewardSetAside({...q.rewards[0],missingQuantity:0,applied:false}),true,'in the cart, but another promotion won');
 assert.equal(quotes.rewardSetAside({...q.rewards[0],missingQuantity:1,applied:false}),false,'a piece is missing');
 assert.equal(quotes.rewardSetAside({...q.rewards[0],missingQuantity:0,applied:true}),false,'applied');
 assert.deepEqual(quotes.parseCartQuote(refused('product_unavailable',{})).rewards,[]);
});

test('checkout: a free drink to choose; a pick not in the cart is added by the shop, sent as rewardChoices with the quote and the order',async()=>{
 const quote=async({p_context})=>p_context.rewardChoices?.p1==='cola'?placed({rewards:[freeDrink({chosenProductId:'cola'})]}):placed({rewards:[freeDrink()]});
 const supabase=shopSupabase(quote,{signedIn:true});
 const added=[];
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onAddReward:(id,needsOptions)=>added.push([id,needsOptions]),onBack(){},onFinished(){}}));
 try{
  await checkout.wait(200);
  assert.equal(checkout.text('.reward-offer-label'),'ab 25 € Getränk nach Wahl');
  assert.equal(checkout.text('.reward-offer-prompt'),'Gratis dazu – wähle aus:');
  assert.deepEqual(checkout.texts('.reward-offer-product'),['Wasser1,80 €','Cola2,50 €','Saftab 3,00 €']);
  await checkout.click([...checkout.$('.reward-offer').querySelectorAll('button')].find(b=>b.textContent.startsWith('Cola')));
  await checkout.wait(200);
  assert.deepEqual(added,[['cola',false]],'the shop adds the Cola');
  assert.deepEqual(supabase.calls.filter(([n])=>n==='quote_cart_v1').map(([,a])=>a.p_context).at(-1),{orderType:'pickup',rewardChoices:{p1:'cola'}});
  assert.equal(checkout.$('.reward-offer-product.active')?.textContent.startsWith('Cola'),true,'the server\'s choice is marked');
  await checkout.click([...checkout.$('.reward-offer').querySelectorAll('button')].find(b=>b.textContent.startsWith('Saft')));
  assert.deepEqual(added.at(-1),['saft',true],'a drink with options opens the product window');
  await checkout.wait(200);
  await checkout.click([...checkout.$('.reward-offer').querySelectorAll('button')].find(b=>b.textContent.startsWith('Cola')));
  await checkout.wait(200);
  await checkout.submit(checkout.$('form.checkout-grid'));
  const [,args]=supabase.calls.find(([n])=>n==='create_public_order_secure_v2')??[];
  assert.deepEqual(args?.p_context,{rewardChoices:{p1:'cola'},expectedTotalCents:1500},'the choice goes with the order');
 }finally{await checkout.done()}
});

test('checkout: without onAddReward (the account page) only products in the cart can be picked',async()=>{
 const supabase=shopSupabase(async()=>placed({rewards:[freeDrink({products:[...DRINKS,{productId:'koefte',productName:'Köfte im Brot',priceCents:750,needsOptions:false}]})]}),{signedIn:true});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.wait(200);
  assert.deepEqual([...checkout.$('.reward-offer').querySelectorAll('button')].map(b=>b.disabled),[true,true,true,false]);
  assert.equal(checkout.texts('.reward-offer-product').at(-1),'Köfte im Brot7,50 € · im Warenkorb');
 }finally{await checkout.done()}
});

const moreKoefte=(over={})=>({promotionId:'p4',source:'automatic',label:'1 kaufen, 1 gratis',code:null,type:'buy_x_get_y',percent:100,quantity:1,
 missingQuantity:1,chosenProductId:null,applied:false,products:[{productId:'koefte',productName:'Köfte im Brot',priceCents:750,needsOptions:false}],...over});

test('checkout: a buy-X-get-Y reward already in the cart adds one more piece; it is no reward choice',async()=>{
 const supabase=shopSupabase(async()=>placed({rewards:[moreKoefte()]}),{signedIn:true});
 const added=[];
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onAddReward:(id,needsOptions)=>added.push([id,needsOptions]),onBack(){},onFinished(){}}));
 try{
  await checkout.wait(200);
  assert.equal(checkout.text('.reward-offer-product'),'Köfte im Brot7,50 € · im Warenkorb');
  await checkout.click(checkout.$('.reward-offer-product'));
  await checkout.wait(200);
  assert.deepEqual(added,[['koefte',false]],'the shop adds another Köfte');
  assert.deepEqual(supabase.calls.filter(([n])=>n==='quote_cart_v1').map(([,a])=>a.p_context).at(-1),{orderType:'pickup'});
 }finally{await checkout.done()}
});

test('checkout: without onAddReward (the account page) a buy-X-get-Y reward cannot be taken, even when it is in the cart',async()=>{
 const supabase=shopSupabase(async()=>placed({rewards:[moreKoefte()]}),{signedIn:true});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.wait(200);
  assert.equal(checkout.$('.reward-offer-product').disabled,true);
 }finally{await checkout.done()}
});

test('checkout: the shop keeps the reward choice while a drink with options is configured in the product window',async()=>{
 const {useState}=await import('react');
 const supabase=shopSupabase(async()=>placed({rewards:[freeDrink()]}),{signedIn:true});
 function Shop(){
  const [choices,setChoices]=useState({});const [checkoutOpen,setCheckoutOpen]=useState(true);
  return checkoutOpen?h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,rewardChoices:choices,onRewardChoicesChange:setChoices,
   onAddReward:(_id,needsOptions)=>{if(needsOptions)setCheckoutOpen(false)},onBack(){},onFinished(){}}):h('button',{className:'back-to-checkout',type:'button',onClick:()=>setCheckoutOpen(true)},'ZUR KASSE');
 }
 const checkout=await mount(h(Shop));
 try{
  await checkout.wait(200);
  await checkout.click([...checkout.$('.reward-offer').querySelectorAll('button')].find(b=>b.textContent.startsWith('Saft')));
  assert.ok(checkout.$('.back-to-checkout'),'the product window is open');
  await checkout.click(checkout.$('.back-to-checkout'));
  await checkout.wait(200);
  assert.deepEqual(supabase.calls.filter(([n])=>n==='quote_cart_v1').map(([,a])=>a.p_context).at(-1),{orderType:'pickup',rewardChoices:{p1:'saft'}});
 }finally{await checkout.done()}
});

test('checkout: a free drink in the cart that another promotion beat shows no hint at all; a missing reward still asks',async()=>{
 const supabase=shopSupabase(async()=>placed({rewards:[freeDrink({missingQuantity:0,applied:false,chosenProductId:'cola'}),
  freeDrink({promotionId:'p2',label:'Pide → Cola gratis',type:'buy_x_get_y',products:[DRINKS[1]]})]}),{signedIn:true});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onAddReward(){},onBack(){},onFinished(){}}));
 try{
  await checkout.wait(200);
  assert.deepEqual(checkout.texts('.reward-offer-label'),['Pide → Cola gratis']);
  assert.deepEqual(checkout.texts('.reward-offer-prompt'),['Cola gratis dazunehmen?']);
  assert.equal(checkout.$('.reward-offer-product.active'),null);
 }finally{await checkout.done()}
});

test('Pfand: the own deposit of a cart and the row shown (the quote one when it is there)',()=>{
 const cart=[{product:{id:'cola',deposit_cents:25},quantity:2},{product:{id:'koefte',deposit_cents:0},quantity:1},{product:{id:'alt'},quantity:3}];
 assert.equal(quotes.ownDeposit(cart),50);
 assert.equal(quotes.cartDeposit(null,50),50,'no quote: the own deposit');
 assert.equal(quotes.cartDeposit(quotes.parseCartQuote(placed({depositCents:75,totalCents:1575})),50),75,'the quote also counts the options\' products');
 assert.equal(quotes.cartDeposit(quotes.parseCartQuote(refused('product_unavailable')),50),50);
});

test('checkout: with a delivery note the delivery choice stays visible, greyed out and not selectable, pickup is used',async()=>{
 const quote=async()=>placed();
 const supabase=shopSupabase(quote,{signedIn:true});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,initialOrderType:'delivery',deliveryNote:'Lieferung ab 01.12.',onBack(){},onFinished(){}}));
 try{
  const button=deliveryButton(checkout);
  assert.ok(button,'the delivery choice is still shown');
  assert.equal(button.disabled,true);
  assert.match(button.textContent,/Lieferung ab 01\.12\./);
  assert.equal(postalInput(checkout),null,'no delivery address asked');
  await checkout.click(button);
  assert.equal(postalInput(checkout),null,'a click does not select delivery');
  assert.ok(supabase.calls.filter(([n])=>n==='quote_cart_v1').every(([,a])=>a.p_context.orderType==='pickup'),'only pickup is quoted');
 }finally{await checkout.done()}
});

test('checkout: without a note delivery is selectable as before',async()=>{
 const supabase=shopSupabase(async()=>placed(),{signedIn:true});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  const button=deliveryButton(checkout);
  assert.equal(button.disabled,false);
  assert.match(button.textContent,/Zu dir nach Hause/);
  await checkout.click(button);
  assert.ok(postalInput(checkout),'delivery asks for the address');
 }finally{await checkout.done()}
});

// ---------- Cash only for registered customers (202611091001) ----------
// availability: what get_checkout_payment_methods_v1 and the Worker report; null leaves the tenant unknown (cash only).
async function paymentCheckout({signedIn=false,availability=null,quote=async()=>placed(),order}={}){
 const original=globalThis.fetch;
 globalThis.fetch=async input=>String(input).startsWith('/api/payment-methods')?new Response(JSON.stringify({stripe:Boolean(availability?.stripe),paypal:false}),{status:200}):new Response('{}',{status:500});
 const supabase=shopSupabase(quote,{signedIn,...(order?{order}:{})});
 const rpc=supabase.rpc;supabase.rpc=async(name,args)=>name==='get_checkout_payment_methods_v1'?(supabase.calls.push([name,args]),{data:availability,error:null}):rpc(name,args);
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 const cashRadio=()=>checkout.$('.cash-payment-title').closest('label').querySelector('input');
 async function fillAndSubmit(orderType,{pickCash=true}={}){
  if(orderType==='delivery'){
   await checkout.click(deliveryButton(checkout));
   await checkout.type(postalInput(checkout),'10115');
   await checkout.type(checkout.$('input[autocomplete="street-address"]'),'Weg 1');
   await checkout.type(checkout.$('input[autocomplete="address-level2"]'),'Berlin');
  }
  if(!signedIn){
   await checkout.type(checkout.$('input[autocomplete="name"]'),'Gast');
   await checkout.type(checkout.$('input[autocomplete="tel"]'),'0301234567');
   await checkout.type(checkout.$('input[autocomplete="email"]'),'gast@example.de');
  }
  await checkout.wait(200);
  if(pickCash)await checkout.click(cashRadio());
  await checkout.submit(checkout.$('form.checkout-grid'));
  await checkout.wait(0);
 }
 const orders=()=>supabase.calls.filter(([n])=>n==='create_public_order_secure_v2').map(([,args])=>args);
 return {checkout,cashRadio,fillAndSubmit,orders,async done(){globalThis.fetch=original;await checkout.done()}};
}
const deliveryQuote=async({p_context})=>p_context.orderType==='delivery'?placed({orderType:'delivery',delivery:ZONE,deliveryFeeCents:250,totalCents:1750,vatBreakdown:VAT}):placed();

for(const orderType of ['pickup','delivery'])
 test(`checkout: a guest ${orderType} cannot pick cash and pays online instead`,async()=>{
  const shop=await paymentCheckout({availability:{stripe:true,paypal:false,cash:true},quote:deliveryQuote});
  try{
   await shop.fillAndSubmit(orderType);
   assert.equal(shop.cashRadio().disabled,true);
   assert.equal(shop.cashRadio().checked,false);
   assert.match(shop.checkout.text('.payment-row.locked'),/Nur für registrierte Kunden/);
   assert.deepEqual(shop.orders().map(args=>args.p_payment_method),['stripe']);
   assert.equal(shop.orders()[0].p_order_type,orderType);
  }finally{await shop.done()}
 });

for(const orderType of ['pickup','delivery'])
 test(`checkout: a guest ${orderType} with cash as the only method has no payment method and orders nothing`,async()=>{
  const shop=await paymentCheckout({quote:deliveryQuote});
  try{
   await shop.fillAndSubmit(orderType);
   assert.equal(shop.cashRadio().disabled,true);
   assert.equal(shop.checkout.text('.checkout-error[role="status"]'),NO_PAYMENT_METHOD);
   assert.deepEqual(shop.orders(),[],'the order RPC is never called');
  }finally{await shop.done()}
 });

test('checkout: a registered customer places a pickup order paid in cash',async()=>{
 const shop=await paymentCheckout({signedIn:true});
 try{
  assert.equal(shop.cashRadio().disabled,false);
  await shop.fillAndSubmit('pickup');
  assert.deepEqual(shop.orders().map(args=>args.p_payment_method),['cash']);
  assert.ok(shop.checkout.$('.success-shell'),'the order is confirmed');
 }finally{await shop.done()}
});

test('checkout: the server refusing cash without an account shows the account message',async()=>{
 const shop=await paymentCheckout({signedIn:true,order:async()=>({data:null,error:{code:'22023',message:'Cash payment requires a customer account',hint:'cash_requires_account'}})});
 try{
  await shop.fillAndSubmit('pickup');
  assert.equal(shop.orders().length,1);
  assert.equal(shop.checkout.text('.checkout-error:not([role])'),CASH_REQUIRES_ACCOUNT);
 }finally{await shop.done()}
});

test('checkout: a zero total paid online points a guest to an account, a registered customer to cash',async()=>{
 const free=async()=>placed({totalCents:0});
 for(const [signedIn,text] of [[false,ZERO_TOTAL_ONLINE_GUEST],[true,ZERO_TOTAL_ONLINE]]){
  const shop=await paymentCheckout({signedIn,availability:{stripe:true,paypal:false,cash:false},quote:free});
  try{
   await shop.fillAndSubmit('pickup',{pickCash:false});
   assert.deepEqual(shop.orders(),[],'refused before the order RPC');
   assert.equal(shop.checkout.text('.checkout-error:not([role])'),text);
  }finally{await shop.done()}
 }
 const shop=await paymentCheckout({availability:{stripe:true,paypal:false,cash:false},quote:async()=>({code:'rate_limited',hint:'rate_limited',retryAfterSeconds:30}),
  order:async()=>({data:null,error:{code:'22023',message:'zero total',hint:'zero_total_online_payment'}})});
 try{
  await shop.fillAndSubmit('pickup',{pickCash:false});
  assert.equal(shop.orders().length,1,'without a quote the order RPC decides');
  assert.equal(shop.checkout.text('.checkout-error:not([role])'),ZERO_TOTAL_ONLINE_GUEST);
 }finally{await shop.done()}
});

// Coupons only with a customer account (migration 202611261001, docs/AKTIONEN_COUPONS.md): a guest is asked to sign in,
// the checkout's login (or registration) keeps the code, and once the account is there the code is quoted again.
test('needs_account: "Bitte melde dich an" in the quote and at the order; only a refused needs_account asks to sign in',()=>{
 const text='Bitte melde dich an, um diesen Code zu nutzen.';
 assert.equal(quotes.couponReasonText('needs_account',null,'EUR'),text);
 assert.equal(quotes.couponNote(quotes.parseCartQuote(couponRefused('needs_account')).coupon,'EUR'),text);
 assert.equal(quotes.couponOrderError({code:'22023',message:'Coupon code does not apply',hint:'coupon_needs_account'},'EUR'),text);
 assert.equal(quotes.couponNeedsSignIn(quotes.parseCartQuote(couponRefused('needs_account')).coupon),true);
 assert.equal(quotes.couponNeedsSignIn(quotes.parseCartQuote(couponRefused('usage_limit_customer')).coupon),false);
 assert.equal(quotes.couponNeedsSignIn(quotes.parseCartQuote(DISCOUNTED).coupon),false);
 assert.equal(quotes.couponNeedsSignIn(null),false);
});

test('checkout: a guest with a code only for customer accounts is asked to sign in; after the login the code is quoted again and applies',async()=>{
 let session=null;const listeners=[];
 const quote=async({p_context})=>!p_context.couponCode?placed():session?DISCOUNTED:couponRefused('needs_account');
 const supabase=shopSupabase(quote);
 supabase.auth={...supabase.auth,getSession:async()=>({data:{session}}),onAuthStateChange:listener=>{listeners.push(listener);return {data:{subscription:{unsubscribe(){}}}}}};
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:CART,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 try{
  await checkout.wait(200);
  await checkout.type(couponInput(checkout),'DREI');
  await checkout.click(redeemButton(checkout));
  await checkout.wait(200);
  assert.equal(checkout.text('.coupon-note'),'Bitte melde dich an, um diesen Code zu nutzen.');
  assert.equal(checkout.text('.coupon-sign-in'),'EINLOGGEN ODER REGISTRIEREN');
  assert.equal(checkout.$('.account-box'),null,'guest mode until the link is used');
  await checkout.click(checkout.$('.coupon-sign-in'));
  assert.ok(checkout.$('.account-box'),'the account login opens');
  assert.deepEqual(checkout.texts('.account-tabs button'),['EINLOGGEN','KONTO ERSTELLEN'],'login and registration');
  await checkout.submit(checkout.$('form.checkout-grid'));
  assert.ok(!supabase.calls.some(([n])=>n==='create_public_order_secure_v2'),'a guest order with the code is refused before the RPC');
  const before=supabase.calls.filter(([n])=>n==='quote_cart_v1').length;
  session={user:{id:'u1',email:'kunde@example.de',user_metadata:{name:'Kunde',phone:'0301234567'}}};
  const {act}=require('react');
  await act(async()=>{for(const listener of listeners)listener('SIGNED_IN',session)});
  await checkout.wait(200);
  assert.ok(supabase.calls.filter(([n])=>n==='quote_cart_v1').length>before,'quoted again after the login');
  assert.ok(supabase.calls.some(([n])=>n==='ensure_customer_account'));
  assert.equal(checkout.text('.coupon-note'),'Gutschein DREI eingelöst: 3 € Gutschein.');
  assert.equal(checkout.$('.coupon-sign-in'),null,'no sign-in link once the code applies');
 }finally{await checkout.done()}
});

test('checkout: startWithSignIn (the cart\'s sign-in link) opens the checkout with the account login',async()=>{
 const checkout=await mount(h(CheckoutFlow,{supabase:shopSupabase(async()=>placed()),tenant:TENANT,cart:CART,foodInfo:DECLARED,startWithSignIn:true,onBack(){},onFinished(){}}));
 try{assert.ok(checkout.$('.account-box'),'login open')}finally{await checkout.done()}
});
