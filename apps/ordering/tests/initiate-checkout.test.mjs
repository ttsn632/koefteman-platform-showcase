// InitiateCheckout (OrderingApp.tsx): fires once per checkout opening, only after the tenant (currency) is known.
// A social-return / sessionStorage checkout before the catalog tenant lands must not send a currency-less event.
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
const dir=mkdtempSync(join(tmpdir(),'initiate-checkout-'));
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
const {CART_STORAGE_KEY,VIEW_STORAGE_KEY}=await load('shopStorage.mjs');
const pixels=await load('adPixels.mjs');
const {createElement:h}=await import('react');

const TENANT={id:'tenant-a',name:'Köfteman',currency:'EUR',domain:'koefteman.de'};
const CART=[{id:'line-1',product:{id:'koefte',name:'Köfte',image_url:null},options:[],unit_total_cents:900,quantity:1}];

function initiateEvents(win){
 return (win.fbq?.queue??[]).filter(args=>args[0]==='track'&&args[1]==='InitiateCheckout');
}

const FOOD={allergens:[],additives:[],products:{koefte:{allergens:[],additives:[]}},optionItems:{}};
function deferredShop(){
 let resolveTenant;
 const tenantPending=new Promise(r=>{resolveTenant=r});
 const rows={tenants:[TENANT],categories:[{id:'cat',name:'Köfte',slug:'koefte',sort_order:0}],
  products:[{id:'koefte',category_id:'cat',name:'Köfte',description:null,price_cents:900,selling_price_gross_cents:900,tax_rate:7,image_url:null,sort_order:0}]};
 const from=table=>{
  const list=()=>({data:rows[table]??[],error:null});
  const q={select:()=>q,eq:()=>q,order:()=>q,in:()=>q,
   maybeSingle:()=>table==='tenants'?tenantPending.then(v=>({data:v,error:null})):Promise.resolve({data:(rows[table]??[])[0]??null,error:null}),
   then:(resolve,reject)=>Promise.resolve(list()).then(resolve,reject)};
  return q;
 };
 const rpc=async(name)=>{
  if(name==='get_storefront_food_info_v1')return{data:FOOD,error:null};
  if(name==='get_storefront_menus_v1')return{data:[],error:null};
  if(name==='get_storefront_promotions_v1')return{data:{now:new Date().toISOString(),promotions:[]},error:null};
  if(name==='quote_cart_v1')return{data:{ok:true,orderType:'pickup',lines:[{lineTotalCents:900}],subtotalCents:900,discounts:[],discountCents:0,delivery:null,deliveryFeeCents:0,deliveryDiscountCents:0,totalCents:900,vatBreakdown:null,coupon:null,notApplied:[]},error:null};
  return{data:null,error:null};
 };
 return{
  supabase:{from,rpc,auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
   channel:()=>({on(){return this},subscribe(){return this}}),removeChannel(){}},
  settleTenant:data=>resolveTenant(data??TENANT),
 };
}

async function mount(client,{view='catalog'}={}){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://koefteman.de/',pretendToBeVisual:true}).window;
 win.localStorage.setItem(CART_STORAGE_KEY,JSON.stringify(CART));
 if(view==='checkout')win.sessionStorage.setItem(VIEW_STORAGE_KEY,'checkout');
 const keys=['window','document','localStorage','sessionStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const settle=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 await act(async()=>{root.render(h(OrderingApp,{supabase:client.supabase}))});await settle();
 pixels.loadPixels([{provider:'meta',pixelId:'123456789012345'}],win);
 await settle();
 return{
  win,$:sel=>container.querySelector(sel),settle,
  async releaseTenant(data){await act(async()=>{client.settleTenant(data);await Promise.resolve();await new Promise(r=>setTimeout(r,0))});await settle();await settle()},
  async click(el){await act(async()=>{el.dispatchEvent(new win.MouseEvent('click',{bubbles:true}))});await settle()},
  async wait(ms){await act(()=>new Promise(resolve=>setTimeout(resolve,ms)))},
  async done(){await act(async()=>root.unmount());for(const[key,desc]of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()},
 };
}

test('checkout restored before tenant: InitiateCheckout waits for currency and fires once',async()=>{
 const client=deferredShop();
 const shop=await mount(client,{view:'checkout'});
 try{
  assert.equal(initiateEvents(shop.win).length,0,'no InitiateCheckout without tenant');
  await shop.releaseTenant(TENANT);
  assert.equal(shop.$('.checkout-header-label')?.textContent,'SICHERER CHECKOUT');
  const events=initiateEvents(shop.win);
  assert.equal(events.length,1,'one InitiateCheckout after tenant');
  assert.equal(events[0][2].currency,'EUR');
  assert.deepEqual(events[0][2].content_ids,['koefte']);
 }finally{await shop.done()}
});

test('opening checkout with tenant known: one InitiateCheckout with currency; reopen sends again',async()=>{
 const client=deferredShop();
 const shop=await mount(client,{view:'catalog'});
 try{
  await shop.releaseTenant(TENANT);
  await shop.wait(50);
  assert.equal(initiateEvents(shop.win).length,0,'catalog does not InitiateCheckout');
  await shop.click(shop.$('.cart-trigger'));
  assert.ok(shop.$('.checkout-button'),'checkout button in open cart');
  assert.equal(shop.$('.checkout-button')?.disabled,false,'food info lets checkout open');
  await shop.click(shop.$('.checkout-button'));
  let events=initiateEvents(shop.win);
  assert.equal(events.length,1);
  assert.equal(events[0][2].currency,'EUR');
  await shop.click(shop.$('.checkout-site-header .logo-button'));
  await shop.click(shop.$('.cart-trigger'));
  await shop.click(shop.$('.checkout-button'));
  events=initiateEvents(shop.win);
  assert.equal(events.length,2,'a new checkout opening sends InitiateCheckout again');
  assert.equal(events[1][2].currency,'EUR');
 }finally{await shop.done()}
});
