// Menus on the order boards (src/Operations.tsx, docs/MENUES.md): a menu line shows its components indented under the
// menu, each with its own options, in the order detail and on the kitchen ticket (jsdom). The stored shape of a menu
// line comes from supabase/tests/product_bundles (M-04). No network.
import { withListOrders } from './list-orders.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import ts from 'typescript';

const dataUrl=js=>'data:text/javascript;base64,'+Buffer.from(js).toString('base64');
const compile=(url,imports={})=>{let js=ts.transpileModule(readFileSync(url,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 for(const[from,to]of Object.entries(imports))js=js.replaceAll(`from '${from}'`,`from '${to}'`);
 return dataUrl(js)};
const vatUrl=compile(new URL('../../../packages/orders/src/vat.ts',import.meta.url));
const optionsUrl=compile(new URL('../../../packages/orders/src/options.ts',import.meta.url));
const menusUrl=compile(new URL('../../../packages/orders/src/menus.ts',import.meta.url),{'./options':optionsUrl});

// Operations and the modules it imports, transpiled into a temp dir; './main' hands out the test's Supabase stub.
const require=createRequire(new URL('../package.json',import.meta.url));
const srcRoot=new URL('../src/',import.meta.url);
const dir=mkdtempSync(join(tmpdir(),'menu-orders-'));
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}));
const written=new Set();
function emit(file){
 const rel=relative(fileURLToPath(srcRoot),fileURLToPath(file)).replace(/\.tsx?$/,'.mjs');
 if(written.has(rel))return;written.add(rel);
 const js=ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
  .replace(/^import ["'][^"']+\.css["'];?$/gm,'')
  .replace(/from ["']([^"']+)["']/g,(match,specifier)=>{
   if(specifier==='./main')return `from '${pathToFileURL(join(dir,'testMain.mjs')).href}'`;
   if(specifier==='@koefteman/orders/vat')return `from '${vatUrl}'`;
   if(specifier==='@koefteman/orders/menus')return `from '${menusUrl}'`;
   if(specifier==='react'||specifier==='react-dom'||specifier==='react/jsx-runtime'||specifier==='lucide-react')return `from '${pathToFileURL(require.resolve(specifier)).href}'`;
   if(!specifier.startsWith('.'))throw new Error(`unexpected import ${specifier} in ${rel}`);
   const target=['.ts','.tsx'].map(ext=>new URL(specifier+ext,file)).find(url=>existsSync(url));
   emit(target);
   return `from '${pathToFileURL(join(dir,relative(fileURLToPath(srcRoot),fileURLToPath(target)).replace(/\.tsx?$/,'.mjs'))).href}'`;
  });
 mkdirSync(dirname(join(dir,rel)),{recursive:true});
 writeFileSync(join(dir,rel),js);
}
writeFileSync(join(dir,'testMain.mjs'),'export const supabase=new Proxy({},{get:(_,key)=>globalThis.__menuOrdersSupabase[key]});\n');
emit(new URL('Operations.tsx',srcRoot));
const {default:Operations}=await import(pathToFileURL(join(dir,'Operations.mjs')).href);
const {createElement:h}=await import('react');

// Köfte Menü twice: Köfte Classic (Knoblauch, Ketchup +0.50, Käse +1.00, without Petersilie), Salat +1.00, Cola, Extra
// Fleisch +3.00 twice; next to a plain Köfte im Brot with a sauce and Tomate deselected.
const MENU_OPTIONS=[
 {id:'s1',name:'Köfte Classic',group_id:'g-main',product_id:'p1',price_delta_cents:0,included_cents:664,tax_rate:7},
 {id:'o1',name:'Knoblauch',group_id:'g-sauce',parent_id:'s1',price_delta_cents:0,tax_rate:7},
 {id:'o2',name:'Ketchup',group_id:'g-sauce',parent_id:'s1',price_delta_cents:50,tax_rate:7},
 {id:'o3',name:'Käse',group_id:'g-extra',parent_id:'s1',price_delta_cents:100,tax_rate:19},
 {id:'s2',name:'Salat',group_id:'g-side',product_id:'p2',price_delta_cents:100,included_cents:265,tax_rate:7},
 {id:'s3',name:'Cola',group_id:'g-drink',product_id:'p3',price_delta_cents:0,included_cents:221,tax_rate:19},
 {id:'s4',name:'Extra Fleisch',group_id:'g-extras',product_id:'p4',price_delta_cents:300,included_cents:0,tax_rate:7},
 {id:'s4',name:'Extra Fleisch',group_id:'g-extras',product_id:'p4',price_delta_cents:300,included_cents:0,tax_rate:7}];
const ORDER={id:'order-1',tenant_id:'tenant-a',order_number:'48213',created_at:'2026-10-22T12:00:00Z',order_type:'pickup',
 payment_method:'cash',payment_status:'pending',total_cents:4800,delivery_fee_cents:0,customer_name:'Ayşe Yılmaz',customer_phone:'0301234567',
 customer_email:'ayse@example.de',delivery_address:null,notes:null};
const ITEMS=[
 {id:'item-1',order_id:'order-1',product_name:'Köfte Menü',quantity:2,options:MENU_OPTIONS,removed_options:[{name:'Petersilie',component:0}],line_total_cents:4000,preparation_note:'ohne Zwiebeln'},
 {id:'item-2',order_id:'order-1',product_name:'Köfte im Brot',quantity:1,options:[{id:'o1',name:'Knoblauch',group_id:'g-sauce',price_delta_cents:0,tax_rate:7}],removed_options:[{name:'Tomate'}],line_total_cents:800,preparation_note:null}];
function adminSupabase(status){
 const rows={orders:[{...ORDER,status}],order_items:ITEMS};
 return {from(table){const q={select:()=>q,eq:()=>q,order:()=>q,limit:()=>q,in:()=>q,then:(resolve,reject)=>Promise.resolve({data:rows[table]??[],error:null}).then(resolve,reject)};return q},
  async rpc(){return {data:null,error:null}},
  channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){}};
}
async function render(mode,role,status){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://admin.koefteman.example/',pretendToBeVisual:true}).window;
 win.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
 const keys=['window','document','localStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT','__menuOrdersSupabase'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:key==='__menuOrdersSupabase'?withListOrders(adminSupabase(status)):win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 await act(async()=>{root.render(h(Operations,{tenantId:'tenant-a',mode,role,focusOrder:{id:'order-1'}}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 const text=el=>el?.textContent.replace(/\s+/g,' ').trim()??null;
 // A row's parts (name, price) as words.
 const parts=el=>el?[...el.children].map(text).join(' '):null;
 const view=mode==='kitchen'
  ?(()=>{const ticket=container.querySelector('.ticket');const menu=ticket?.querySelector('.ticket-items > li');
   // The ingredients as bullets: one <li> each, "ohne X" marked as removed.
   const bullets=el=>[...(el?.querySelectorAll(':scope > .ticket-options > li')??[])].map(li=>li.classList.contains('ticket-removed')?`[${text(li)}]`:text(li));
   return {menu:text(menu?.querySelector('strong')),components:[...(menu?.querySelectorAll('.ticket-components > li')??[])].map(c=>({name:text(c.querySelector(':scope > strong')),bullets:bullets(c)})),
    plain:bullets(ticket?.querySelectorAll('.ticket-items > li')[1]?.querySelector(':scope > div')),note:text(menu?.querySelector('.ticket-mod')),
    joined:[...(ticket?.querySelectorAll('.ticket-options')??[])].some(el=>/ · /.test(el.textContent))}})()
  :(()=>{const detail=container.querySelector('.order-detail');const menu=detail?.querySelector('.order-item');
   return {menu:text(menu?.querySelector('strong')),
    components:[...(menu?.querySelectorAll('.order-component')??[])].map(c=>({row:parts(c.querySelector(':scope > .order-option')),options:[...c.querySelectorAll('.order-component-options .order-option')].map(parts)})),
    flat:menu?.querySelectorAll(':scope > div > .order-options:not(.order-components)').length??null,price:text(menu?.querySelector(':scope > strong'))}})();
 await act(async()=>root.unmount());
 for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}
 win.close();
 return view;
}

test('order detail: the menu with its price, its components indented with surcharges, each component\'s options under it',async()=>{
 const view=await render('orders','owner','new');
 assert.equal(view.menu,'2× Köfte Menü');
 assert.equal(view.price,'23,00 €','the menu price twice, surcharges listed apart');
 assert.deepEqual(view.components,[
  {row:'Köfte Classic inklusive',options:['Knoblauch inklusive','Ketchup +0,50 €','Käse +1,00 €']},
  {row:'Salat +1,00 €',options:[]},{row:'Cola inklusive',options:[]},{row:'2× Extra Fleisch +6,00 €',options:[]}]);
 assert.equal(view.flat,0,'no flat option list under a menu');
});

test('kitchen ticket: no prices, the components under the menu with their ingredients as bullets, the note stays',async()=>{
 const view=await render('kitchen','kitchen','confirmed');
 assert.equal(view.menu,'Köfte Menü');
 assert.deepEqual(view.components,[
  {name:'Köfte Classic',bullets:['Knoblauch','Ketchup','Käse','[ohne Petersilie]']},
  {name:'Salat',bullets:[]},{name:'Cola',bullets:[]},{name:'2× Extra Fleisch',bullets:[]}]);
 assert.equal(view.note,'ohne Zwiebeln');
 assert.deepEqual(view.plain,['Knoblauch','[ohne Tomate]'],'a plain line: one bullet per option, then one per "ohne X"');
 assert.equal(view.joined,false,'no ingredients run together with " · "');
});
