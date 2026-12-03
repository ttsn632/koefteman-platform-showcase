// "Erneut hinzufügen" in the customer account (src/CustomerAccount.tsx) for a menu line (docs/MENUES.md): a menu line
// is rebuilt from its components and their options with the menu's current config (get_storefront_menus_v1) and priced
// by the shared rule; options no longer offered are left out, a choice that no longer fits is skipped. Mounted in
// jsdom with a stubbed Supabase. No network.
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
const dir=mkdtempSync(join(tmpdir(),'reorder-menu-'));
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
writeFileSync(join(dir,'productLabelsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/productLabels.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'authErrorsShared.mjs'),transpile(readFileSync(new URL('../../../packages/database/src/authErrors.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersVatShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/vat.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersOptionsShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/options.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersMenusShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/menus.ts',import.meta.url),'utf8')).replace(/from ["']\.\/options(\.mjs)?["']/g,"from './ordersOptionsShared.mjs'"));
writeFileSync(join(dir,'shopUiDialog.mjs'),transpile(readFileSync(new URL('../../../packages/shop-ui/src/dialog.tsx',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersFoodShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/food.ts',import.meta.url),'utf8')));
writeFileSync(join(dir,'ordersComingSoonShared.mjs'),transpile(readFileSync(new URL('../../../packages/orders/src/coming-soon.ts',import.meta.url),'utf8')));
const load=name=>import(pathToFileURL(join(dir,name)).href);
const {default:CustomerAccount}=await load('CustomerAccount.mjs');
const {CART_STORAGE_KEY}=await load('shopStorage.mjs');
const {createElement:h}=require('react');

const TENANT={id:'tenant-a',name:'Köfteman',currency:'EUR',domain:'koefteman.de'};
const MENU={id:'menu',category_id:'cat',name:'Köfte Menü',description:null,price_cents:1150,selling_price_gross_cents:1150,image_url:null,sort_order:0};
// get_product_options_v1 for the menu: its slots only (the Köfte's own options are not offered on the menu).
const group=(id,name)=>({id,name,minSelections:1,maxSelections:1,isRequired:true,freeSelectionCount:0});
const slot=(id,groupId,name,chargeCents,linkedProductId)=>({id,groupId,name,chargeCents,linkedProductId,taxRate:null,maxQuantity:1});
const MENU_OPTIONS={groups:[group('main','Hauptgericht'),group('side','Beilage'),group('drink','Getränk')],
 items:[slot('s1','main','Köfte Classic',0,'koefte'),slot('s2','side','Salat',100,'salat'),slot('s3','drink','Cola',0,'cola')]};
// get_storefront_menus_v1: the menu's config; the Köfte has its sauces (1 inklusive) and extras.
const option=(id,groupId,name,chargeCents)=>({id,groupId,name,chargeCents,linkedProductId:null,taxRate:7,maxQuantity:1});
const KOEFTE_OPTIONS={groups:[{id:'sauce',name:'Sauce',minSelections:0,maxSelections:2,isRequired:true,freeSelectionCount:1},{id:'extras',name:'Extras',minSelections:0,maxSelections:3,isRequired:false,freeSelectionCount:0}],
 items:[option('o1','sauce','Knoblauch',50),option('o2','sauce','Ketchup',50),option('o3','extras','Käse',100)]};
const NONE={groups:[],items:[]};
const MENUS=[{productId:'menu',config:{priceCents:1150,slots:MENU_OPTIONS,products:{koefte:{priceCents:750,taxRate:7,options:KOEFTE_OPTIONS},salat:{priceCents:400,taxRate:7,options:NONE},cola:{priceCents:250,taxRate:19,options:NONE}}},
 offer:{priceCents:1150,singleCents:1400,savingsCents:250},leads:[]}];
const component=(id,name,price_delta_cents,included_cents,product_id)=>({id,name,price_delta_cents,included_cents,product_id});
const extra=(id,name,price_delta_cents)=>({id,name,price_delta_cents,parent_id:'s1'});
const WITH_EXTRAS={id:'i1',product_id:'menu',product_name:'Köfte Menü',quantity:1,line_total_cents:1400,options:[
 component('s1','Köfte Classic',0,664,'koefte'),extra('o1','Knoblauch',0),extra('o2','Ketchup',50),extra('o3','Käse',100),
 component('s2','Salat',100,265,'salat'),component('s3','Cola',0,221,'cola')]};
const PLAIN={id:'i2',product_id:'menu',product_name:'Köfte Menü',quantity:2,line_total_cents:2500,options:[
 component('s1','Köfte Classic',0,664,'koefte'),component('s2','Salat',100,265,'salat'),component('s3','Cola',0,221,'cola')]};

function accountSupabase(items){
 const rows={products:[MENU],customer_addresses:[]};
 const rpc={ensure_customer_account:{id:'c1',name:'Ayşe Yılmaz',phone:'030'},
  list_customer_orders_v1:[{id:'order-1',order_number:'48213',created_at:'2026-10-20T12:00:00Z',order_type:'pickup',status:'picked_up',total_cents:3900,order_items:items}],
  get_product_options_v1:MENU_OPTIONS,get_storefront_menus_v1:MENUS};
 const q=table=>{const query={select:()=>query,eq:()=>query,order:()=>query,in:()=>query,then:(resolve,reject)=>Promise.resolve({data:rows[table]??[],error:null}).then(resolve,reject)};return query};
 return {from:q,async rpc(name){return {data:rpc[name]??null,error:null}},
  auth:{getSession:async()=>({data:{session:{user:{email:'ayse@example.de'}}}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};
}
async function mountAccount(items){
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
 await act(async()=>{root.render(h(CustomerAccount,{supabase:accountSupabase(items),tenant:TENANT,onBack(){}}))});await settle();await settle();
 return {
  message:()=>container.querySelector('.account-message')?.textContent??null,
  cart:()=>JSON.parse(win.localStorage.getItem(CART_STORAGE_KEY)??'[]'),
  async reorderAll(){await act(async()=>{container.querySelector('.reorder-all').dispatchEvent(new win.MouseEvent('click',{bubbles:true}))});await settle();await settle()},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

const STALE={id:'i3',product_id:'menu',product_name:'Köfte Menü',quantity:1,line_total_cents:1250,options:[
 component('s1','Köfte Classic',0,664,'koefte'),extra('o9','Trüffel-Mayo',0),component('s2','Salat',100,265,'salat'),component('s3','Cola',0,221,'cola')]};

test('a menu line is put back with its components and their options, priced again by the menu rule',async()=>{
 const account=await mountAccount([WITH_EXTRAS,PLAIN]);
 try{
  await account.reorderAll();
  assert.equal(account.message(),'1 Position(en) hinzugefügt. 1 Position(en) sind nicht mehr unverändert verfügbar.','the line without a sauce no longer fits: the Köfte needs one now');
  const [extras,...rest]=account.cart();
  assert.equal(rest.length,0);
  assert.equal(extras.product.id,'menu');
  assert.deepEqual(extras.options.map(o=>[o.id,o.price_delta_cents,o.included_cents,o.linked_product_id]),[['s1',0,664,'koefte'],['s2',100,265,'salat'],['s3',0,221,'cola']]);
  assert.deepEqual(extras.component_options.map(list=>list.map(o=>[o.id,o.price_delta_cents])),[[['o1',0],['o2',50],['o3',100]],[],[]],'the first sauce is the included one');
  assert.equal(extras.unit_total_cents,1400,'menu 11.50 + Salat 1.00 + second sauce 0.50 + Käse 1.00, as the order was');
 }finally{await account.done()}
});

test('an option the menu no longer offers: left out, and the line is skipped when the choice no longer fits',async()=>{
 const account=await mountAccount([STALE]);
 try{
  await account.reorderAll();
  assert.equal(account.message(),'Diese Auswahl ist im aktuellen Sortiment nicht mehr verfügbar. Bitte wähle sie neu aus der Speisekarte.','without a sauce the Köfte misses its required one');
  assert.deepEqual(account.cart(),[]);
 }finally{await account.done()}
});
