// The owner's "Bald erhältlich" line under the menu (src/soonNotice.ts, src/OrderingApp.tsx, src/shop-v2.css):
// the exact text, shown only in Köfteman's shop, nothing when empty. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from '../../admin/tests/load-module.mjs';

const s=await loadModule('../../ordering/src/soonNotice.ts');
const KOEFTEMAN='cafe0000-0000-4000-8000-00000000f00d';

test('the owner\'s exact text',()=>{
 assert.equal(s.SOON_NOTICE,'Bald erhältlich: Falafel ab 20.11. · Nuggets & Spießbraten ab 27.11. · Lieferung ab 01.12. · Hähnchenbrust ab 08.12.');
 for(const old of ['Chicken','Boxen','10.12.'])assert.ok(!s.SOON_NOTICE.includes(old));
 assert.equal(s.SOON_NOTICE_TENANT_ID,KOEFTEMAN);
});

test('empty text shows nothing',()=>{
 assert.equal(s.soonNoticeText(null),null);
 assert.equal(s.soonNoticeText(undefined),null);
 assert.equal(s.soonNoticeText('   '),null);
 assert.equal(s.soonNoticeText(' X '),'X');
});

test('only Köfteman\'s shop shows it',()=>{
 assert.equal(s.soonNoticeFor(KOEFTEMAN),s.SOON_NOTICE);
 assert.equal(s.soonNoticeFor('f00d0000-0000-4000-8000-0000000001c0'),null);
 assert.equal(s.soonNoticeFor(null),null);
 assert.equal(s.soonNoticeFor(undefined),null);
 assert.equal(s.soonNoticeFor(KOEFTEMAN,''),null);
});


test('delivery switched off: the Köfteman checkout notes "Lieferung ab 01.12.", other shops and delivery on see nothing',()=>{
 assert.equal(s.DELIVERY_SOON_NOTE,'Lieferung ab 01.12.');
 assert.equal(s.deliverySoonNote(KOEFTEMAN,false),'Lieferung ab 01.12.');
 assert.equal(s.deliverySoonNote(KOEFTEMAN,true),null);
 assert.equal(s.deliverySoonNote('f00d0000-0000-4000-8000-0000000001c0',false),null);
 assert.equal(s.deliverySoonNote(null,false),null);
 assert.equal(s.deliverySoonNote(KOEFTEMAN,null),null,'no note while delivery is unknown (not loaded or failed read)');
});

const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement:h}=require('react');
const {OrderTypeSwitch}=await loadModule('../../ordering/src/OrderingApp.tsx');

async function mountSwitch(props){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://koefteman.de/',pretendToBeVisual:true}).window;
 const keys=['window','document','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 await act(async()=>{root.render(h(OrderTypeSwitch,props))});
 const buttons=()=>[...container.querySelectorAll('button[role="radio"]')];
 return {buttons,
  async click(el){await act(async()=>{el.dispatchEvent(new win.MouseEvent('click',{bubbles:true}))})},
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

test('header switch with the delivery note: delivery visible, greyed out, not selectable, labelled "Lieferung ab 01.12."',async()=>{
 const chosen=[];
 const sw=await mountSwitch({value:'pickup',deliveryNote:s.DELIVERY_SOON_NOTE,onChange:v=>chosen.push(v)});
 try{
  const [pickup,delivery]=sw.buttons();
  assert.equal(pickup.getAttribute('aria-checked'),'true');
  assert.equal(delivery.getAttribute('aria-checked'),'false');
  assert.equal(delivery.disabled,true);
  assert.match(delivery.textContent,/Lieferung ab 01\.12\./);
  await sw.click(delivery);
  assert.deepEqual(chosen,[],'a click does not select delivery');
 }finally{await sw.done()}
});

test('header switch without a note: delivery selectable as before',async()=>{
 const chosen=[];
 const sw=await mountSwitch({value:'pickup',onChange:v=>chosen.push(v)});
 try{
  const [,delivery]=sw.buttons();
  assert.equal(delivery.disabled,false);
  assert.equal(delivery.textContent,'Lieferung');
  await sw.click(delivery);
  assert.deepEqual(chosen,['delivery']);
 }finally{await sw.done()}
});

const {default:CustomerAccount}=await loadModule('../../ordering/src/CustomerAccount.tsx');
function accountSupabase(isEnabled){
 const calls=[];
 return {calls,
  from(table){const q={select:()=>q,eq:()=>q,order:()=>q,in:()=>q,maybeSingle:async()=>({data:table==='tenant_delivery_settings'?{is_enabled:isEnabled}:null,error:null}),then:(resolve,reject)=>Promise.resolve({data:[],error:null}).then(resolve,reject)};return q},
  async rpc(name,args){calls.push([name,args]);if(name==='quote_cart_v1')return {data:{ok:true,orderType:'pickup',subtotalCents:1500,totalCents:1500,deliveryFeeCents:0,discounts:[],vatBreakdown:[]},error:null};return {data:null,error:null}},
  auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
  channel:()=>({on(){return this},subscribe(){return this}}),removeChannel(){}};
}
async function mountAccountCheckout(tenantId,isEnabled){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://koefteman.de/',pretendToBeVisual:true}).window;
 const keys=['window','document','localStorage','sessionStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const supabase=accountSupabase(isEnabled);
 await act(async()=>{root.render(h(CustomerAccount,{supabase,tenant:{id:tenantId,name:'Köfteman',currency:'EUR',domain:'koefteman.de'},openCheckout:true,onBack(){}}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,50)));
 const delivery=()=>[...container.querySelectorAll('.choice-grid button')].find(b=>b.textContent.includes('LIEFERUNG'));
 return {delivery,
  async click(el){await act(async()=>{el.dispatchEvent(new win.MouseEvent('click',{bubbles:true}))});await act(()=>new Promise(resolve=>setTimeout(resolve,0)))},
  postal:()=>container.querySelector('input[autocomplete="postal-code"]'),
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

test('account checkout (Mein Konto): Köfteman with delivery off greys out delivery with "Lieferung ab 01.12."',async()=>{
 const page=await mountAccountCheckout(KOEFTEMAN,false);
 try{
  const delivery=page.delivery();
  assert.ok(delivery,'the delivery choice is still shown');
  assert.equal(delivery.disabled,true);
  assert.match(delivery.textContent,/Lieferung ab 01\.12\./);
  await page.click(delivery);
  assert.equal(page.postal(),null,'a click does not select delivery');
 }finally{await page.done()}
});

test('account checkout: delivery on, or another shop, keeps delivery selectable',async()=>{
 for(const [tenantId,isEnabled] of [[KOEFTEMAN,true],['f00d0000-0000-4000-8000-0000000001c0',false]]){
  const page=await mountAccountCheckout(tenantId,isEnabled);
  try{
   const delivery=page.delivery();
   assert.equal(delivery.disabled,false);
   assert.doesNotMatch(delivery.textContent,/Lieferung ab/);
   await page.click(delivery);
   assert.ok(page.postal(),'delivery asks for the address');
  }finally{await page.done()}
 }
});

test('the red banner at the top: the owner\'s exact text, only in Köfteman\'s shop',()=>{
 assert.equal(s.SOON_NOTICE,'Bald erhältlich: Falafel ab 20.11. · Nuggets & Spießbraten ab 27.11. · Lieferung ab 01.12. · Hähnchenbrust ab 08.12.');
 assert.ok(!s.SOON_NOTICE.includes('  '));
 assert.equal(s.soonNoticeFor(KOEFTEMAN),s.SOON_NOTICE);
 assert.equal(s.soonNoticeFor('f00d0000-0000-4000-8000-0000000001c0'),null);
 assert.equal(s.soonNoticeFor(null),null);
 assert.equal(s.soonNoticeFor(KOEFTEMAN,' '),null);
});
