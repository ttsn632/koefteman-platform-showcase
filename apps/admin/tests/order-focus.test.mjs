// A focus request on the orders board (src/Operations.tsx): App hands Operations a new request each time an order is
// opened from elsewhere (⌘K palette, dashboard, promotions, referrals, fraud review). The board selects that order
// even when it is already mounted, also when the same order is asked for again. jsdom, no network.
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
const dir=mkdtempSync(join(tmpdir(),'order-focus-'));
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
writeFileSync(join(dir,'testMain.mjs'),'export const supabase=new Proxy({},{get:(_,key)=>globalThis.__orderFocusSupabase[key]});\n');
emit(new URL('Operations.tsx',srcRoot));
const {default:Operations}=await import(pathToFileURL(join(dir,'Operations.mjs')).href);
const {createElement:h}=await import('react');

const base={tenant_id:'tenant-a',created_at:'2026-10-31T12:00:00Z',status:'new',order_type:'pickup',payment_method:'cash',payment_status:'pending',
 total_cents:900,delivery_fee_cents:0,customer_phone:null,customer_email:null,delivery_address:null,notes:null};
const ORDERS=[{...base,id:'order-1',order_number:'48236',customer_name:'Deniz Kaya'},{...base,id:'order-2',order_number:'48235',customer_name:'Jörg Müller'},
 {...base,id:'order-3',order_number:'48234',customer_name:'Ayşe Yılmaz',status:'delivered'}];
const db={from(table){const q={select:()=>q,eq:()=>q,order:()=>q,limit:()=>q,in:()=>q,then:(resolve,reject)=>Promise.resolve({data:table==='orders'?ORDERS:[],error:null}).then(resolve,reject)};return q},
 async rpc(){return {data:null,error:null}},channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){}};

async function board(split){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://admin.koefteman.example/',pretendToBeVisual:true}).window;
 win.matchMedia=()=>({matches:split,addEventListener(){},removeEventListener(){}});
 const keys=['window','document','localStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT','__orderFocusSupabase'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:key==='__orderFocusSupabase'?withListOrders(db):win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const settle=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 const render=async focusOrder=>{await act(async()=>{root.render(h(Operations,{tenantId:'tenant-a',mode:'orders',role:'owner',focusOrder}))});await settle()};
 return {render,
  shown:()=>win.document.querySelector(split?'.order-detail':'.order-sheet')?.textContent.match(/Deniz Kaya|Jörg Müller|Ayşe Yılmaz/)?.[0]??null,
  async pick(name){const row=[...container.querySelectorAll('.order-row')].find(b=>b.textContent.includes(name));assert.ok(row,name);await act(async()=>{row.click()});await settle()},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

for(const split of [true,false])test(`an open board selects each newly requested order, also the same one again (${split?'list and detail':'phone sheet'})`,async()=>{
 const b=await board(split);
 try{
  await b.render(null);
  assert.equal(b.shown(),split?'Deniz Kaya':null,'nothing requested yet');
  await b.render({id:'order-2'});
  assert.equal(b.shown(),'Jörg Müller','a request on the mounted board opens that order');
  await b.render({id:'order-3'});
  assert.equal(b.shown(),'Ayşe Yılmaz','an order outside the open filter is shown too');
  if(split){await b.pick('Deniz Kaya');assert.equal(b.shown(),'Deniz Kaya')}
  const again={id:'order-3'};
  await b.render(again);
  assert.equal(b.shown(),'Ayşe Yılmaz','asking for the same order again opens it again');
  await b.render(again);
  assert.equal(b.shown(),'Ayşe Yılmaz','a re-render without a new request keeps the selection');
 }finally{await b.done()}
});
