// VAT in the shop (src/VatSummary.tsx, src/cartQuote.ts, docs/MWST_AUSWEIS.md): the rows rendered under a total; the
// cart and the checkout show the breakdown of the server's quote (quote_cart_v1, the order RPC's own price run), the
// confirmation the breakdown the order RPC returns; the shop and the checkout mounted in jsdom. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';

const dataUrl=js=>'data:text/javascript;base64,'+Buffer.from(js).toString('base64');
function compile(url,replace={}){
 let js=ts.transpileModule(readFileSync(url,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const[from,to]of Object.entries(replace))js=js.replaceAll(`from '${from}'`,`from '${to}'`).replaceAll(`from "${from}"`,`from "${to}"`);
 return dataUrl(js);
}
const vatUrl=compile(new URL('../../../packages/orders/src/vat.ts',import.meta.url));
const vat=await import(vatUrl);
const {VatSummary,PRICES_INCLUDE_VAT}=await import(compile(new URL('../src/VatSummary.tsx',import.meta.url),{'@koefteman/orders/vat':vatUrl,'react/jsx-runtime':import.meta.resolve('react/jsx-runtime')}));
const {createElement:h}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');

const cheddar={id:'opt-cheddar',name:'Cheddar',price_delta_cents:100,linked_product_id:'cheddar'};
const scharf={id:'opt-scharf',name:'Extra scharf',price_delta_cents:50,linked_product_id:null};
const line=(product,quantity,unit,options=[])=>({id:`${product}-${quantity}`,product:{id:product},quantity,unit_total_cents:unit,options});
// supabase/tests/vat_display V-05: two Köfte with Cheddar (19 %) and Extra scharf, one Cola, cash pickup.
const QUOTE_VAT={rates:[{rate:7,grossCents:1600,netCents:1495,vatCents:105},{rate:19,grossCents:450,netCents:378,vatCents:72}],grossCents:2050,netCents:1873,vatCents:177};

test('summary: one row per rate under the total; unknown rates say only that prices include VAT',()=>{
 const html=renderToStaticMarkup(h(VatSummary,{breakdown:vat.vatBreakdown([{rate:7,grossCents:1600},{rate:19,grossCents:450}]),currency:'EUR'}));
 assert.match(html,/^<dl class="vat-summary" aria-label="Enthaltene Mehrwertsteuer"><div><dt>enthaltene MwSt\. 7\u00a0%<\/dt><dd>1,05\s€<\/dd><\/div><div><dt>enthaltene MwSt\. 19\u00a0%<\/dt><dd>0,72\s€<\/dd><\/div><\/dl>$/);
 assert.equal(renderToStaticMarkup(h(VatSummary,{breakdown:null,currency:'EUR'})),'<p class="vat-summary vat-summary-plain">inkl. MwSt.</p>');
 assert.equal(PRICES_INCLUDE_VAT,'Alle Preise inkl. MwSt.');
});

// ---------- The shop and the checkout in a browser (jsdom) ----------
// The shop modules transpiled into a temp dir like tests/social-login.test.mjs; a stubbed Supabase answers per table.
const require=createRequire(new URL('../package.json',import.meta.url));
const srcDir=new URL('../src/',import.meta.url);
const dir=mkdtempSync(join(tmpdir(),'vat-display-'));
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
const {default:OrderingApp}=await load('OrderingApp.mjs');
const {default:CheckoutFlow}=await load('CheckoutFlow.mjs');
const {CART_STORAGE_KEY}=await load('shopStorage.mjs');

const TENANT={id:'tenant-a',name:'Köfteman',currency:'EUR',domain:'koefteman.de'};
const product=(id,name,cents,tax_rate)=>({id,category_id:'cat',name,description:null,price_cents:cents,selling_price_gross_cents:cents,tax_rate,image_url:null,sort_order:0});
const CATALOG=[product('koefte','Köfte im Brot',900,7),product('cola','Cola',250,'19.00'),product('cheddar','Cheddar',100,19)];
const SHOP_ORDER=[{...line('koefte',2,900,[cheddar,scharf]),product:{id:'koefte',name:'Köfte im Brot',image_url:null}},{...line('cola',1,250),product:{id:'cola',name:'Cola',image_url:null}}];
// A Supabase client for the shop: rows per table (filters are ignored, the tests use one tenant), rpc answers per name.
// Cash is only for registered customers, so the cash checkouts run signed in (contact data as the tests type it).
const REGISTERED={user:{id:'user-1',email:'ayse@example.de',user_metadata:{name:'Ayşe Yılmaz',phone:'0301234567'}}};
function shopSupabase({rows={},rpc={},session=null}={}){
 const calls=[];
 const result=table=>({data:rows[table]??[],error:null});
 return {calls,
  from(table){const q={select:()=>q,eq:()=>q,order:()=>q,in:()=>q,maybeSingle:async()=>({data:(rows[table]??[])[0]??null,error:null}),then:(resolve,reject)=>Promise.resolve(result(table)).then(resolve,reject)};return q},
  async rpc(name,args){calls.push([name,args]);return rpc[name]?rpc[name](args):{data:null,error:null}},
  auth:{getSession:async()=>({data:{session}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
  channel:()=>({on(){return this},subscribe(){return this}}),removeChannel(){}};
}
async function mount(element,{storedCart=null}={}){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://koefteman.de/',pretendToBeVisual:true}).window;
 if(storedCart)win.localStorage.setItem(CART_STORAGE_KEY,JSON.stringify(storedCart));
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
 return {$,settle,
  text:selector=>$(selector)?.textContent??null,
  vatRows:()=>[...container.querySelectorAll('.vat-summary dt')].map(dt=>`${dt.textContent} ${dt.nextSibling.textContent}`.replace(/\s/g,' ')),
  async wait(ms){await act(()=>new Promise(resolve=>setTimeout(resolve,ms)))},
  async click(el){await act(async()=>{el.dispatchEvent(new win.MouseEvent('click',{bubbles:true}))});await settle()},
  async type(el,value){await act(async()=>{Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new win.Event('input',{bubbles:true}))})},
  async submit(form){await act(async()=>{form.dispatchEvent(new win.Event('submit',{bubbles:true,cancelable:true}))});await settle()},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

// quote_cart_v1's answer for SHOP_ORDER (pickup).
const quoteOf=(over={})=>({ok:true,orderType:'pickup',lines:[{lineTotalCents:1800},{lineTotalCents:250}],subtotalCents:2050,discounts:[],discountCents:0,
 delivery:null,deliveryFeeCents:0,deliveryDiscountCents:0,totalCents:2050,vatBreakdown:QUOTE_VAT,...over});

test('the shop: menu note, the price and total of a product with "inkl. MwSt.", the open cart with the VAT per rate of the server\'s quote',async()=>{
 const supabase=shopSupabase({rows:{tenants:[TENANT],categories:[{id:'cat',name:'Köfte',slug:'koefte',sort_order:0}],products:CATALOG},
  rpc:{quote_cart_v1:async()=>({data:quoteOf(),error:null})}});
 const shop=await mount(h(OrderingApp,{supabase}),{storedCart:SHOP_ORDER});
 try{
  assert.equal(shop.text('.price-note'),PRICES_INCLUDE_VAT);
  await shop.click(shop.$('.product-button'));
  assert.equal(shop.text('.drawer-base-price').replace(/\s/g,' '),'9,00 €inkl. MwSt.');
  assert.equal(shop.text('.drawer-total').replace(/\s/g,' '),'GESAMT · 9,00 €inkl. MwSt.');
  assert.ok(!supabase.calls.some(([name])=>name==='quote_cart_v1'),'no quote while the cart is closed');
  await shop.click(shop.$('.cart-trigger'));
  assert.deepEqual(shop.vatRows(),[],'no VAT rows before the quote is there');
  await shop.wait(200);
  assert.deepEqual(shop.vatRows(),['enthaltene MwSt. 7 % 1,05 €','enthaltene MwSt. 19 % 0,72 €']);
  const [,args]=supabase.calls.find(([name])=>name==='quote_cart_v1');
  assert.deepEqual(args,{p_tenant_id:'tenant-a',p_context:{},p_items:[
   {product_id:'koefte',quantity:2,option_ids:['opt-cheddar','opt-scharf'],preparation_note:null},{product_id:'cola',quantity:1,option_ids:[],preparation_note:null}]});
 }finally{await shop.done()}
});

// The database's numbers differ from the quote here, so the confirmation shows which one it took.
const SERVER_VAT={rates:[{rate:7,grossCents:1600,netCents:1496,vatCents:104},{rate:19,grossCents:450,netCents:378,vatCents:72}],grossCents:2050,netCents:1874,vatCents:176};
const none={allergens:[],additives:[]};
const DECLARED={allergens:[],additives:[],products:{koefte:none,cola:none},optionItems:{'opt-cheddar':none,'opt-scharf':none}};
async function placeCashPickup(answer,quote=quoteOf()){
 const supabase=shopSupabase({session:REGISTERED,rows:{products:CATALOG},rpc:{create_public_order_secure_v2:async()=>({data:answer,error:null}),quote_cart_v1:async()=>({data:quote,error:null})}});
 const checkout=await mount(h(CheckoutFlow,{supabase,tenant:TENANT,cart:SHOP_ORDER,foodInfo:DECLARED,onBack(){},onFinished(){}}));
 await checkout.wait(200);
 const preview=checkout.vatRows();
 await checkout.type(checkout.$('input[autocomplete="name"]'),'Ayşe Yılmaz');
 await checkout.type(checkout.$('input[autocomplete="email"]'),'ayse@example.de');
 await checkout.type(checkout.$('input[autocomplete="tel"]'),'0301234567');
 await checkout.submit(checkout.$('form.checkout-grid'));
 return {checkout,preview,placed:supabase.calls.some(([name])=>name==='create_public_order_secure_v2')};
}

test('checkout: the summary shows the VAT of the server\'s quote; the confirmation shows the breakdown the order RPC returns',async()=>{
 const {checkout,preview,placed}=await placeCashPickup({orderId:'order-1',orderNumber:'48213',checkoutToken:null,totalCents:2050,deliveryFeeCents:0,vatBreakdown:SERVER_VAT});
 try{
  assert.deepEqual(preview,['enthaltene MwSt. 7 % 1,05 €','enthaltene MwSt. 19 % 0,72 €']);
  assert.ok(placed);
  assert.ok(checkout.$('.success-order-card'),'the confirmation');
  assert.deepEqual(checkout.vatRows(),['enthaltene MwSt. 7 % 1,04 €','enthaltene MwSt. 19 % 0,72 €']);
 }finally{await checkout.done()}
});

test('checkout: without a quote (offline, rate limited) the summary sums its lines and says only "inkl. MwSt."',async()=>{
 const {checkout,preview,placed}=await placeCashPickup({orderId:'order-1',orderNumber:'48213',checkoutToken:null,totalCents:2050,deliveryFeeCents:0,vatBreakdown:SERVER_VAT},
  {code:'rate_limited',hint:'rate_limited',retryAfterSeconds:60});
 try{
  assert.deepEqual(preview,[]);
  assert.ok(placed,'the order RPC decides');
 }finally{await checkout.done()}
});

test('checkout: an answer without a usable breakdown confirms with "inkl. MwSt." only, not the cart preview',async()=>{
 for(const vatBreakdown of [undefined,null,{rates:[{rate:'7'}]}]){
  const {checkout,placed}=await placeCashPickup({orderId:'order-1',orderNumber:'48213',checkoutToken:null,totalCents:2050,deliveryFeeCents:0,...(vatBreakdown===undefined?{}:{vatBreakdown})});
  try{
   assert.ok(placed);
   assert.ok(checkout.$('.success-order-card'),'the confirmation');
   assert.deepEqual(checkout.vatRows(),[]);
   assert.equal(checkout.text('.vat-summary-plain'),'inkl. MwSt.');
  }finally{await checkout.done()}
 }
});
