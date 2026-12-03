// VAT in the admin order detail (src/OrderVat.tsx, docs/MWST_AUSWEIS.md): the database's breakdown per rate, read
// with get_order_vat_breakdown_v1, rendered with react-dom/server and in the order detail (jsdom). Roles and numbers of the RPC itself:
// supabase/tests/vat_display/run.sh. No network.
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
const compile=(url,imports={})=>{let js=ts.transpileModule(readFileSync(url,'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 for(const[from,to]of Object.entries({react:import.meta.resolve('react'),'react/jsx-runtime':import.meta.resolve('react/jsx-runtime'),...imports}))js=js.replaceAll(`from '${from}'`,`from '${to}'`).replaceAll(`from "${from}"`,`from "${to}"`);
 return dataUrl(js)};
const vatUrl=compile(new URL('../../../packages/orders/src/vat.ts',import.meta.url));
const optionsUrl=compile(new URL('../../../packages/orders/src/options.ts',import.meta.url));
const menusUrl=compile(new URL('../../../packages/orders/src/menus.ts',import.meta.url),{'./options':optionsUrl});
const modelUrl=compile(new URL('../src/orderModel.ts',import.meta.url),{'@koefteman/orders/menus':menusUrl});
const m=await import(compile(new URL('../src/OrderVat.tsx',import.meta.url),{'@koefteman/orders/vat':vatUrl,'./orderModel':modelUrl}));
const {createElement:h}=await import('react');
const {renderToStaticMarkup}=await import('react-dom/server');

const B={rates:[{rate:7,grossCents:1795,netCents:1678,vatCents:117},{rate:19,grossCents:505,netCents:424,vatCents:81}],grossCents:2300,netCents:2102,vatCents:198};
const rpcClient=answer=>{const calls=[];return {calls,rpc(name,args){calls.push([name,args]);return Promise.resolve(answer)}}};

test('load: the tenant-bound RPC; an error, an unknown breakdown or a malformed answer is unknown',async()=>{
 const db=rpcClient({data:B,error:null});
 assert.deepEqual(await m.loadOrderVat(db,'tenant-a','order-1'),B);
 assert.deepEqual(db.calls,[['get_order_vat_breakdown_v1',{p_tenant_id:'tenant-a',p_order_id:'order-1'}]]);
 assert.equal(await m.loadOrderVat(rpcClient({data:null,error:{message:'not allowed for this tenant'}}),'tenant-a','order-1'),null);
 assert.equal(await m.loadOrderVat(rpcClient({data:null,error:null}),'tenant-a','order-1'),null);
 assert.equal(await m.loadOrderVat(rpcClient({data:{rates:[{rate:'7'}]},error:null}),'tenant-a','order-1'),null);
});

test('rows: the VAT per rate in the admin money format; without a breakdown only "inkl. MwSt."',()=>{
 assert.equal(renderToStaticMarkup(h(m.OrderVatRows,{breakdown:B})),
  '<dl class="order-vat" aria-label="Enthaltene Mehrwertsteuer"><div><dt>enthaltene MwSt. 7 %</dt><dd>1,17 €</dd></div><div><dt>enthaltene MwSt. 19 %</dt><dd>0,81 €</dd></div></dl>');
 assert.equal(renderToStaticMarkup(h(m.OrderVatRows,{breakdown:null})),'<p class="order-vat order-vat-plain">inkl. MwSt.</p>');
 // Nothing until the first answer, so the detail does not flash "inkl. MwSt." before the numbers.
 assert.equal(renderToStaticMarkup(h(m.default,{db:rpcClient({data:B,error:null}),tenantId:'tenant-a',orderId:'order-1',totalCents:2300})),'');
});

// ---------- The order detail in a browser (jsdom) ----------
// Operations and the modules it imports, transpiled into a temp dir; './main' becomes a module that hands out the
// test's Supabase stub.
const require=createRequire(new URL('../package.json',import.meta.url));
const srcRoot=new URL('../src/',import.meta.url);
const dir=mkdtempSync(join(tmpdir(),'order-vat-'));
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
writeFileSync(join(dir,'testMain.mjs'),'export const supabase=new Proxy({},{get:(_,key)=>globalThis.__orderVatSupabase[key]});\n');
emit(new URL('Operations.tsx',srcRoot));
const {default:Operations}=await import(pathToFileURL(join(dir,'Operations.mjs')).href);

const ORDER={id:'order-1',tenant_id:'tenant-a',order_number:'48213',created_at:'2026-10-20T12:00:00Z',status:'new',order_type:'delivery',
 payment_method:'cash',payment_status:'pending',total_cents:2300,delivery_fee_cents:250,customer_name:'Ayşe Yılmaz',customer_phone:'0301234567',
 customer_email:'ayse@example.de',delivery_address:{address_line1:'Torstraße 1',postal_code:'10119',city:'Berlin'},notes:null};
const ITEMS=[{id:'item-1',order_id:'order-1',product_name:'Köfte im Brot',quantity:2,options:[],line_total_cents:1800,preparation_note:null}];
const DISCOUNTS=[{order_id:'order-1',source:'coupon',label:'3 € Gutschein',code:'DREI',discount_cents:300,delivery_discount_cents:0},
 {order_id:'order-1',source:'automatic',label:'Gratis-Lieferung',code:null,discount_cents:0,delivery_discount_cents:250}];
function adminSupabase(discounts=[],order=ORDER,credit=[]){
 const calls=[];
 const rows={orders:[order],order_items:ITEMS,promotion_redemptions:discounts,customer_credit_entries:credit};
 return {calls,
  from(table){const q={select:()=>q,eq:()=>q,order:()=>q,limit:()=>q,in:()=>q,then:(resolve,reject)=>Promise.resolve({data:rows[table]??[],error:null}).then(resolve,reject)};return q},
  async rpc(name,args){calls.push([name,args]);return name==='get_order_vat_breakdown_v1'?{data:B,error:null}:{data:null,error:null}},
  channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){}};
}
async function openOrder(role,discounts=[],order=ORDER,credit=[]){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://admin.koefteman.example/',pretendToBeVisual:true}).window;
 // The split view (desktop, iPad) shows the chosen order beside the list.
 win.matchMedia=()=>({matches:true,addEventListener(){},removeEventListener(){}});
 const keys=['window','document','localStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT','__orderVatSupabase'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 const db=adminSupabase(discounts,order,credit);
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:key==='__orderVatSupabase'?withListOrders(db):win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 await act(async()=>{root.render(h(Operations,{tenantId:'tenant-a',mode:'orders',role,focusOrder:{id:'order-1'}}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 const detail=container.querySelector('.order-detail');
 const view={calls:db.calls,detail:detail?.textContent.replace(/\s/g,' ')??null,vat:detail?.querySelector('.order-vat')?[...detail.querySelectorAll('.order-vat dt')].map(dt=>`${dt.textContent} ${dt.nextSibling.textContent}`.replace(/\s/g,' ')):null,
  hasFee:Boolean(detail?.querySelector('.order-fee')),hasTotal:Boolean(detail?.querySelector('.order-total'))};
 await act(async()=>root.unmount());
 for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}
 win.close();
 return view;
}

test('the order detail shows delivery fee, total and the VAT per rate to those who see prices',async()=>{
 const view=await openOrder('owner');
 assert.ok(view.detail?.includes('Köfte im Brot'),'the detail is open');
 assert.ok(view.hasFee&&view.detail.includes('Liefergebühr2,50 €'));
 assert.ok(view.hasTotal&&view.detail.includes('Gesamt23,00 €'));
 assert.deepEqual(view.vat,['enthaltene MwSt. 7 % 1,17 €','enthaltene MwSt. 19 % 0,81 €']);
 assert.deepEqual(view.calls.filter(([name])=>name==='get_order_vat_breakdown_v1'),[['get_order_vat_breakdown_v1',{p_tenant_id:'tenant-a',p_order_id:'order-1'}]]);
});

test('the kitchen role sees the order without delivery fee, total or VAT, and the VAT is not even read',async()=>{
 const view=await openOrder('kitchen');
 assert.ok(view.detail?.includes('Köfte im Brot'),'the detail is open');
 assert.equal(view.hasFee,false);
 assert.equal(view.hasTotal,false);
 assert.equal(view.vat,null);
 assert.ok(!view.detail.includes('MwSt'));
 assert.deepEqual(view.calls.filter(([name])=>name==='get_order_vat_breakdown_v1'),[]);
});

test('a discounted order shows one row per applied promotion or coupon above the total, automatic ones first',async()=>{
 const discounted={...ORDER,total_cents:1500};
 const view=await openOrder('owner',DISCOUNTS,discounted);
 assert.ok(view.detail?.includes('Liefergebühr2,50 €Gratis-Lieferung−2,50 €Gutschein DREI · 3 € Gutschein−3,00 €Gesamt15,00 €'),view.detail);
 const kitchen=await openOrder('kitchen',DISCOUNTS,discounted);
 assert.ok(!kitchen.detail.includes('Gutschein')&&!kitchen.detail.includes('−'),'no prices for the kitchen');
});

test('an order paid partly with credit shows "Guthaben" after the promotions and the coupon (customer_credit_entries)',async()=>{
 const view=await openOrder('owner',DISCOUNTS,{...ORDER,total_cents:1000},[{order_id:'order-1',amount_cents:-500}]);
 assert.ok(view.detail?.includes('Gratis-Lieferung−2,50 €Gutschein DREI · 3 € Gutschein−3,00 €Guthaben−5,00 €Gesamt10,00 €'),view.detail);
});
