// Kundendisplay (docs/KUNDENDISPLAY.md, migration 202611281301_customer_display.sql): what the Theke publishes for the
// customer's iPad (line items with ingredients/sauce, prices, total, payment phase, "Danke! Deine Nr. …"; never the
// customer's name, phone or notes, phone orders not at all), the display page's screens (idle with hints, cart, card,
// thanks, pairing) and the kitchen host serving the page and its manifest. jsdom with Supabase stubs; synthetic data only,
// no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {loadModule} from './load-module.mjs';
import {mountKitchen} from './mount-kitchen.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const M=await loadModule('../src/customerDisplayModel.ts');
const host=await loadModule('../src/kitchenHost.ts');
const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const CUSTOMER=['Max Mustermann','0170 1234567','Klingel defekt','Musterweg 1','für Max'];
const line=(over={})=>({key:'c-1',productId:'p-1',name:'Köfte im Brot',quantity:2,optionIds:['o-1'],componentOptions:[],preparationNote:'für Max',
 unitCents:850,isMenu:false,isFree:false,taxRate:7,detail:[{text:'Knoblauch'},{text:'ohne Zwiebeln',alert:true}],...over});

test('state: the cart with ingredients/sauce, unit and line prices and the total; the line note never',()=>{
 const s=M.displayStateFromCounter({cart:[line(),line({key:'c-2',name:'Ayran',quantity:1,unitCents:200,detail:undefined,depositCents:25,preparationNote:''})],
  when:'now',payOpen:null,thanksOrderNumber:null});
 assert.deepEqual(s,{phase:'cart',totalCents:1925,depositCents:25,items:[
  {name:'Köfte im Brot',details:['Knoblauch','ohne Zwiebeln'],quantity:2,unitCents:850,lineCents:1700},
  {name:'Ayran',details:[],quantity:1,unitCents:200,lineCents:200}]});
 for(const text of CUSTOMER)assert.ok(!JSON.stringify(s).includes(text),text);
 assert.equal(M.displayStateFromCounter({cart:[line()],when:'now',payOpen:'card',thanksOrderNumber:null}).phase,'card');
 assert.equal(M.displayStateFromCounter({cart:[line()],when:'now',payOpen:'cash',thanksOrderNumber:null}).phase,'cash');
});

test('state: a phone order (Telefon · später) is never shown; after a sale "Danke" with the number, then idle',()=>{
 assert.deepEqual(M.displayStateFromCounter({cart:[line()],when:'later',payOpen:'card',thanksOrderNumber:null}),{phase:'idle'});
 assert.deepEqual(M.displayStateFromCounter({cart:[],when:'later',payOpen:null,thanksOrderNumber:12}),{phase:'idle'});
 assert.deepEqual(M.displayStateFromCounter({cart:[],when:'now',payOpen:null,thanksOrderNumber:12}),{phase:'thanks',items:[],orderNumber:12});
 assert.deepEqual(M.displayStateFromCounter({cart:[],when:'now',payOpen:null,thanksOrderNumber:null}),{phase:'idle'});
 assert.equal(M.displayScreen({phase:'thanks',orderNumber:12},5),'thanks');
 assert.equal(M.displayScreen({phase:'thanks',orderNumber:12},M.THANKS_SECONDS+1),'idle');
 assert.equal(M.displayScreen({phase:'cart',items:[]},0),'idle');
 assert.equal(M.displayScreen({phase:'card',items:[{name:'x'}]},600),'card');
 assert.equal(M.displayScreen(null,0),'idle');
});

test('pairing helpers: code input, messages, the Theke key per device and restaurant, token format',()=>{
 assert.equal(M.normalizePairCode(' 12 34-567 '),'123456');
 assert.match(M.pairMessage({ok:false,reason:'invalid'}),/stimmt nicht/);
 assert.equal(M.pairMessage({ok:false,reason:'rate_limited',retryAfterSeconds:125}),'Zu viele Versuche. Bitte in 3 Min. erneut versuchen.');
 assert.match(M.pairMessage(null),/keine Verbindung/);
 const store=new Map();const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)};
 const a=M.counterKey(storage,TENANT,()=>'1111-2222-3333');
 assert.match(a,/^theke-[A-Za-z0-9]{8,}$/);
 assert.equal(M.counterKey(storage,TENANT,()=>'other'),a,'the key is kept');
 assert.notEqual(M.counterKey(storage,'bbbbbbbb-0000-4000-8000-00000000000b',()=>'4444-5555-6666'),a,'another restaurant has its own key');
 assert.match(M.counterKey({getItem(){throw new Error('private')},setItem(){throw new Error('private')}},TENANT,()=>'7777-8888-9999'),/^theke-/);
 assert.ok(M.isDisplayToken('a'.repeat(64)));
 assert.ok(!M.isDisplayToken('A'.repeat(64))&&!M.isDisplayToken('abc')&&!M.isDisplayToken(null));
 assert.equal(M.parseDisplayView(null),null);
 assert.equal(M.parseDisplayView({state:{}}),null);
 const v=M.parseDisplayView({tenantId:TENANT,tenantName:'Köfteman',hints:[{title:'A',text:'B'},{title:1}],state:{phase:'cart'},ageSeconds:3});
 assert.deepEqual(v.hints,[{title:'A',text:'B'}]);
 assert.deepEqual(v.state.items,[]);
});

// ---------------------------------------------------------------------------------------------
// The Theke publishes (kitchen host, jsdom)
// ---------------------------------------------------------------------------------------------
const CATEGORIES=[{id:'cat-1',name:'Köfte',slug:'koefte',sort_order:1}];
const PRODUCTS=[{id:'prod-1',category_id:'cat-1',name:'Köfte im Brot',description:null,price_cents:850,selling_price_gross_cents:850,image_url:null,
 image_square_path:null,is_available:true,is_sold_out:false,coming_soon:false,available_from:null,archived_at:null,sort_order:1,tax_rate:7,deposit_cents:0}];
const RESULTS={tenant_users:[{tenant_id:TENANT}],tenants:{name:'Köfteman'},orders:[],categories:CATEGORIES,products:PRODUCTS};
const OPTIONS={groups:[{id:'g-1',name:'Soße',minSelections:1,maxSelections:1,isRequired:true,freeSelectionCount:0}],
 items:[{id:'o-1',groupId:'g-1',name:'Knoblauch',chargeCents:0,defaultSelected:true,maxQuantity:1,sortOrder:1}]};
const rpcCalls=[];
const db={
 auth:{async getUser(){return {data:{user:{id:'u-kitchen',email:'kueche@example.test'}}}},
  onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},async signOut(){return {error:null}},
  async getSession(){return {data:{session:{access_token:'jwt-u-kitchen'}}}}},
 from(table){const q={};for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
  q.maybeSingle=async()=>({data:RESULTS[table]??null,error:null});q.single=q.maybeSingle;
  q.then=(resolve,reject)=>Promise.resolve({data:Array.isArray(RESULTS[table])?RESULTS[table]:[],error:null}).then(resolve,reject);return q},
 async rpc(name,args){rpcCalls.push({name,args:structuredClone(args)});
  if(name==='get_tenant_access_v1')return {data:{role:'kitchen',tenantActive:true},error:null};
  if(name==='get_product_options_v1')return {data:OPTIONS,error:null};
  if(name==='publish_customer_display_v1')return {data:1,error:null};
  if(name==='create_customer_display_pairing_v1')return {data:{code:'482913',expiresAt:new Date(Date.now()+600000).toISOString(),displays:1},error:null};
  if(name==='create_counter_order_v1')return {data:{orderId:'order-77',orderNumber:48240,totalCents:args.p_context.expectedTotalCents},error:null};
  return {data:null,error:null}},
 channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){},
 storage:{from(){return {createSignedUrl:async()=>({data:null,error:null}),getPublicUrl:()=>({data:{publicUrl:''}})}}},
};
const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
const published=()=>rpcCalls.filter(c=>c.name==='publish_customer_display_v1');
const lastState=()=>published().at(-1)?.args.p_state;

// The option sheet: nothing is preselected (#264), so choose the required sauce, then add it.
async function chooseSauceAndAdd(p){
 const sauce=p.$$('.theke-sheet .theke-opt').find(b=>b.textContent.includes('Knoblauch'));
 assert.ok(sauce,'the sauce tile is missing');
 assert.equal(sauce.getAttribute('aria-pressed'),'false','a sauce was preselected');
 await p.click(sauce);
 const add=p.$$('.theke-sheet button').find(b=>/^Hinzufügen/.test(b.textContent.trim()));
 assert.ok(add&&!add.disabled,'no enabled "Hinzufügen" after choosing the sauce');
 await p.click(add);
 await p.wait(200);
}

async function type(p,input,value){
 const {act}=require('react');
 await act(async()=>{
  const setter=Object.getOwnPropertyDescriptor(p.win.HTMLInputElement.prototype,'value').set;
  setter.call(input,value);input.dispatchEvent(new p.win.Event('input',{bubbles:true}));
 });
 await p.wait(200);
}

test('Theke: the cart goes to the display as it is typed, with sauce and prices, never the name, phone or notes; card, then "Danke" with the number',async()=>{
 rpcCalls.length=0;
 const p=await mountKitchen({db,hash:'#theke',api:path=>path==='/api/sumup/theke-status'?json({readerReady:false,enabled:false,connected:true,readerName:null}):undefined});
 try{
  await p.wait(200);
  assert.deepEqual(lastState(),{phase:'idle'},'an open Theke shows idle');
  const call=published().at(-1);
  assert.equal(call.args.p_tenant_id,TENANT);
  assert.match(call.args.p_counter_key,/^theke-/);
  // The name of the order (Theke field "Name") and a note.
  const field=label=>p.$$('.theke-field').find(f=>f.textContent.startsWith(label))?.querySelector('input');
  await type(p,field('Name'),'Max Mustermann');
  await p.click(p.button('+ Hinweis'));
  await type(p,field('Hinweis'),'Klingel defekt');
  await p.click(p.$$('.theke-tile').find(b=>b.textContent.includes('Köfte im Brot')));
  await chooseSauceAndAdd(p);
  const cart=lastState();
  assert.equal(cart.phase,'cart',JSON.stringify(cart));
  assert.equal(cart.items.length,1);
  assert.equal(cart.items[0].name,'Köfte im Brot');
  assert.deepEqual(cart.items[0].details,['Knoblauch']);
  assert.equal(cart.items[0].unitCents,850);
  assert.equal(cart.totalCents,850);
  // Telefon · später: the phone order is not shown, even with a phone number typed.
  await p.click(p.$$('button').find(b=>b.textContent.trim()==='Telefon · später'));
  await type(p,field('Telefon'),'0170 1234567');
  assert.deepEqual(lastState(),{phase:'idle'},'a phone order reached the display');
  await p.click(p.$$('button').find(b=>b.textContent.trim()==='Jetzt'));
  await p.wait(200);
  assert.equal(lastState().phase,'cart');
  // Karte: "Bitte am Kartenterminal zahlen", then the booked sale: "Danke! Deine Nr. 48240".
  await p.click(p.$$('.theke-pay-btn').find(b=>b.textContent.includes('Karte')));
  await p.wait(200);
  assert.equal(lastState().phase,'card');
  const realSetTimeout=globalThis.setTimeout;
  globalThis.setTimeout=(fn,ms,...rest)=>realSetTimeout(fn,ms===M.THANKS_SECONDS*1000?600:ms,...rest);
  try{
   await p.click(p.$$('button').find(b=>b.textContent.trim()==='Karte bezahlt'));
   await p.wait(200);
   // The sale's id goes along for the database (it adds the receipt link and drops the id); never a name or phone.
   assert.deepEqual(lastState(),{phase:'thanks',items:[],orderNumber:48240,orderId:'order-77'});
   // THANKS_SECONDS later the Theke itself publishes idle, so no heartbeat or refresh can bring "Danke" back.
   await p.wait(800);await p.wait(200);
   assert.deepEqual(lastState(),{phase:'idle'},'"Danke" still published after THANKS_SECONDS');
  }finally{globalThis.setTimeout=realSetTimeout}
  for(const c of published())for(const text of CUSTOMER)assert.ok(!JSON.stringify(c.args).includes(text),`${text} was sent to the display`);
  // The sale itself still carries the name and the note, as before.
  const sale=rpcCalls.find(c=>c.name==='create_counter_order_v1');
  assert.equal(sale.args.p_customer_name,'Max Mustermann');
 }finally{await p.done()}
});

test('Theke: "Kundendisplay" shows a pairing code and the address of the display page',async()=>{
 rpcCalls.length=0;
 const p=await mountKitchen({db,hash:'#theke'});
 try{
  await p.click(p.$$('button').find(b=>b.textContent.trim().startsWith('Kundendisplay')));
  await p.wait(50);
  const text=p.win.document.body.textContent;
  assert.ok(text.includes('482913'),'code not shown');
  assert.ok(text.includes('kueche.koefteman.example/kundendisplay'),'address not shown');
  const pairing=rpcCalls.find(c=>c.name==='create_customer_display_pairing_v1');
  assert.equal(pairing.args.p_tenant_id,TENANT);
  assert.match(pairing.args.p_counter_key,/^theke-/);
 }finally{await p.done()}
});

// ---------------------------------------------------------------------------------------------
// The display page (jsdom): pairing, idle, cart, card, thanks; nothing but the two anon RPCs
// ---------------------------------------------------------------------------------------------
const Display=await loadModule('../src/CustomerDisplay.tsx');
const TOKEN='ab'.repeat(32);

async function mountDisplay({answer,token=null,supabaseUrl='https://supabase.mock',timing}){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body><div id="root"></div></body>',{url:'https://kueche.koefteman.example/kundendisplay',pretendToBeVisual:true}).window;
 win.HTMLElement.prototype.scrollIntoView=()=>{};
 if(token)win.localStorage.setItem(M.DISPLAY_TOKEN_STORAGE,token);
 const keys=['window','document','localStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 const calls=[];const prevFetch=globalThis.fetch;
 // As the Supabase gateway: only /rest/v1/rpc/<name> on the project URL is an RPC; any other path is 404.
 globalThis.fetch=async(input,init={})=>{const body=init.body?JSON.parse(init.body):null;calls.push({url:String(input),headers:init.headers,body});
  if(!/^https:\/\/supabase\.mock\/rest\/v1\/rpc\/[a-z0-9_]+$/.test(String(input)))return json({message:'no Route matched with those values'},404);
  return json(await answer(String(input).split('/').pop(),body))};
 const React=require('react');const {createRoot}=require('react-dom/client');
 const root=createRoot(win.document.getElementById('root'));
 const settle=()=>React.act(()=>new Promise(resolve=>setTimeout(resolve,20)));
 await React.act(async()=>{root.render(React.createElement(Display.default,{config:{supabaseUrl,anonKey:'anon-mock',...(timing?{timing}:{})}}))});
 await settle();await settle();
 return {win,calls,settle,text:()=>win.document.body.textContent,
  async done(){await React.act(async()=>root.unmount());globalThis.fetch=prevFetch;for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}
const VIEW=(state,over={})=>({tenantId:TENANT,tenantName:'Köfteman',hints:[{title:'20 % mit KOEFTE20',text:'Code bei deiner Online-Bestellung eingeben.'},
 {title:'Gewinnspiel',text:'Lose sammeln.'}],state,ageSeconds:1,...over});

test('display: without a pairing it asks for the code once and keeps the token; only the anon key is sent',async()=>{
 const d=await mountDisplay({answer:name=>name==='claim_customer_display_v1'?{ok:true,token:TOKEN}:VIEW({phase:'idle'})});
 try{
  assert.ok(d.text().includes('Kundendisplay koppeln'));
  const input=d.win.document.querySelector('.cd-code');
  const React=require('react');
  await React.act(async()=>{const setter=Object.getOwnPropertyDescriptor(d.win.HTMLInputElement.prototype,'value').set;setter.call(input,'48 29 13');input.dispatchEvent(new d.win.Event('input',{bubbles:true}))});
  await React.act(async()=>{d.win.document.querySelector('form').dispatchEvent(new d.win.Event('submit',{bubbles:true,cancelable:true}))});
  await d.settle();await d.settle();
  assert.equal(d.calls[0].url,'https://supabase.mock/rest/v1/rpc/claim_customer_display_v1');
  assert.deepEqual(d.calls[0].body,{p_code:'482913'});
  assert.deepEqual(Object.keys(d.calls[0].headers).sort(),['apikey','content-type'],'no session, no authorization header');
  assert.equal(d.win.localStorage.getItem(M.DISPLAY_TOKEN_STORAGE),TOKEN);
  assert.ok(d.calls.some(c=>c.url.endsWith('/get_customer_display_v1')&&c.body.p_token===TOKEN));
  assert.equal(d.win.document.querySelector('.cd-idle .cd-brand')?.textContent,'Köfteman','the idle logo slide is not shown');
  assert.ok(d.calls.some(c=>c.url.endsWith('/get_customer_display_slides_v1')&&c.body.p_token===TOKEN),'the slides are not read');
  assert.ok(d.calls.every(c=>/\/rpc\/(claim_customer_display_v1|get_customer_display_v1|get_customer_display_slides_v1)$/.test(c.url)),'other calls');
 }finally{await d.done()}
});

test('display: a wrong code shows the reason and keeps asking',async()=>{
 const d=await mountDisplay({answer:()=>({ok:false,reason:'invalid'})});
 try{
  const input=d.win.document.querySelector('.cd-code');const React=require('react');
  await React.act(async()=>{const setter=Object.getOwnPropertyDescriptor(d.win.HTMLInputElement.prototype,'value').set;setter.call(input,'111111');input.dispatchEvent(new d.win.Event('input',{bubbles:true}))});
  await React.act(async()=>{d.win.document.querySelector('form').dispatchEvent(new d.win.Event('submit',{bubbles:true,cancelable:true}))});
  await d.settle();
  assert.match(d.text(),/stimmt nicht/);
  assert.equal(d.win.localStorage.getItem(M.DISPLAY_TOKEN_STORAGE),null);
 }finally{await d.done()}
});

// Live 29.11.2026: the build's VITE_SUPABASE_URL is the REST URL (…supabase.co/rest/v1/); the display then asked
// …/rest/v1/rest/v1/rpc/claim_customer_display_v1, got 404 for every code and showed "Gerade keine Verbindung".
test('display: a project URL that already ends in /rest/v1/ still pairs and reads (no /rest/v1/rest/v1)',async()=>{
 for(const supabaseUrl of ['https://supabase.mock/rest/v1/','https://supabase.mock/rest/v1','https://supabase.mock/']){
  const d=await mountDisplay({supabaseUrl,answer:name=>name==='claim_customer_display_v1'?{ok:true,token:TOKEN}:VIEW({phase:'idle'})});
  try{
   const input=d.win.document.querySelector('.cd-code');const React=require('react');
   await React.act(async()=>{const setter=Object.getOwnPropertyDescriptor(d.win.HTMLInputElement.prototype,'value').set;setter.call(input,'482913');input.dispatchEvent(new d.win.Event('input',{bubbles:true}))});
   await React.act(async()=>{d.win.document.querySelector('form').dispatchEvent(new d.win.Event('submit',{bubbles:true,cancelable:true}))});
   await d.settle();await d.settle();
   assert.equal(d.calls[0].url,'https://supabase.mock/rest/v1/rpc/claim_customer_display_v1',supabaseUrl);
   assert.ok(!d.text().includes('Gerade keine Verbindung'),supabaseUrl);
   assert.equal(d.win.localStorage.getItem(M.DISPLAY_TOKEN_STORAGE),TOKEN,supabaseUrl);
   assert.ok(d.calls.some(c=>c.url==='https://supabase.mock/rest/v1/rpc/get_customer_display_v1'),supabaseUrl);
   assert.ok(d.calls.some(c=>c.url==='https://supabase.mock/rest/v1/rpc/get_customer_display_slides_v1'),supabaseUrl);
   assert.ok(d.win.document.querySelector('.cd-idle .cd-brand'),supabaseUrl);
  }finally{await d.done()}
 }
});

test('display: cart with sauce, unit price and the total large; card → "Bitte am Kartenterminal zahlen"; thanks → "Danke! Deine Nr."',async()=>{
 let state={phase:'cart',totalCents:1910,depositCents:0,items:[{name:'Köfte im Brot',details:['Knoblauch','Scharf'],quantity:2,unitCents:850,lineCents:1700},
  {name:'Ayran',details:[],quantity:1,unitCents:210,lineCents:210}]};
 const d=await mountDisplay({token:TOKEN,answer:()=>VIEW(state)});
 try{
  const t=d.text();
  for(const text of ['Köfte im Brot','Knoblauch · Scharf','je 8,50 €','17,00 €','2,10 €','Summe','19,10 €'])assert.ok(t.includes(text),text);
  assert.equal(d.win.document.querySelector('.cd-total').textContent,'19,10 €');
  assert.ok(!t.includes('Kartenterminal'));
  state={...state,phase:'card'};
  await d.settle();await new Promise(r=>setTimeout(r,M.DISPLAY_POLL_MS+50));await d.settle();
  assert.ok(d.text().includes('Bitte am Kartenterminal zahlen'),'card prompt');
  state={phase:'thanks',items:[],orderNumber:48240};
  await new Promise(r=>setTimeout(r,M.DISPLAY_POLL_MS+50));await d.settle();
  assert.ok(d.text().includes('Danke!')&&d.text().includes('Deine Nr. 48240'),'thanks');
 }finally{await d.done()}
});

test('display: a disconnected token (null) forgets the pairing and asks for a new code',async()=>{
 const d=await mountDisplay({token:TOKEN,answer:()=>null});
 try{
  assert.ok(d.text().includes('Kundendisplay koppeln'));
  assert.equal(d.win.localStorage.getItem(M.DISPLAY_TOKEN_STORAGE),null);
 }finally{await d.done()}
});

// ---------------------------------------------------------------------------------------------
// Kitchen host: the page and its manifest
// ---------------------------------------------------------------------------------------------
function env(){
 const assets=[];
 return {assets,env:{KITCHEN_HOSTS:'kueche.koefteman.example',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
  PAYMENT_MODE:'test',ASSETS:{fetch:async input=>{const url=new URL(input instanceof Request?input.url:String(input));assets.push(url.pathname);
   return new Response('<!doctype html>'+url.pathname,{headers:{'content-type':'text/html'}})}}}};
}

test('kitchen host: GET /kundendisplay serves the display page with frame and index protection; its manifest is full screen',async()=>{
 assert.equal(host.kitchenRouteOf('GET','/kundendisplay'),'displayPage');
 assert.equal(host.kitchenRouteOf('GET','/kundendisplay/'),'displayPage');
 assert.equal(host.kitchenRouteOf('POST','/kundendisplay'),null);
 assert.equal(host.kitchenRouteOf('GET','/kundendisplay.html'),null);
 assert.equal(host.kitchenRouteOf('GET','/kundendisplay.webmanifest'),'displayManifest');
 let h=env();
 let res=await worker.fetch(new Request('https://kueche.koefteman.example/kundendisplay'),h.env);
 assert.equal(res.status,200);
 assert.deepEqual(h.assets,['/kundendisplay']);
 assert.equal(res.headers.get('x-frame-options'),'DENY');
 assert.match(res.headers.get('x-robots-tag'),/noindex/);
 h=env();
 res=await worker.fetch(new Request('https://kueche.koefteman.example/kundendisplay.webmanifest'),h.env);
 const manifest=await res.json();
 assert.equal(manifest.display,'fullscreen');
 assert.equal(manifest.start_url,'/kundendisplay');
 assert.equal(manifest.orientation,'any');
 assert.deepEqual(h.assets,[]);
 h=env();
 res=await worker.fetch(new Request('https://admin.koefteman.example/kundendisplay.webmanifest'),h.env);
 assert.equal((await res.json()).display,'fullscreen');
 h=env();
 res=await worker.fetch(new Request('https://kueche.koefteman.example/kundendisplay',{method:'POST'}),h.env);
 assert.equal(res.status,404);
 assert.deepEqual(h.assets,[]);
});

test('display page (vite build output): kundendisplay.html loads only the display, never the admin, the kitchen app, the Theke or supabase-js',{timeout:600000},async()=>{
 const {build}=await import('vite');
 const root=fileURLToPath(new URL('..',import.meta.url));
 const result=await build({root,logLevel:'silent',build:{write:false}});
 const output=(Array.isArray(result)?result:[result]).flatMap(r=>r.output);
 const file=name=>output.find(o=>o.fileName===name);
 const page=file('kundendisplay.html');
 assert.ok(page,'dist/kundendisplay.html missing');
 const html=String(page.source);
 for(const meta of ['apple-mobile-web-app-capable','viewport-fit=cover','/kundendisplay.webmanifest'])assert.ok(html.includes(meta),meta);
 const src=html.match(/<script type="module"[^>]*src="\/([^"]+)"/)[1];
 const seen=new Set();const walk=name=>{if(seen.has(name))return;seen.add(name);const f=file(name);for(const next of [...f.imports,...f.dynamicImports])walk(next)};
 walk(src);
 const modules=[...seen].flatMap(name=>file(name).moduleIds.map(id=>id.split('?')[0].replace(/\\/g,'/')));
 assert.ok(modules.some(id=>id.endsWith('/src/CustomerDisplay.tsx')),'the display is not bundled');
 for(const forbidden of ['/src/App.tsx','/src/KitchenApp.tsx','/src/Counter.tsx','/src/main.tsx','@supabase/supabase-js'])
  assert.ok(!modules.some(id=>id.includes(forbidden)),`the display bundles ${forbidden}`);
});

// ---------------------------------------------------------------------------------------------
// Digitaler Bon (202611291431_customer_display_receipt_qr.sql): receipt QR code and optional sign-up QR code on "Danke",
// "Fertig", 60 seconds, the next sale at once
// ---------------------------------------------------------------------------------------------
const QR=await loadModule('../src/qrCode.ts');
const RECEIPT_URL='https://koefteman.de/beleg#Ab3_xY9-Kq2LmN4pQr5StU6vWx7Yz8A0';
const SIGNUP={url:'https://koefteman.de/gewinnspiel',label:'Konto anlegen & Gewinnspiel-Lose sichern'};

// Reads a QR code drawn by qrSvgPath back as text (rasterised with its quiet zone, decoded by jsQR).
function decodeQr({size,path}){
 const jsQR=require('jsqr');
 const scale=6,quiet=QR.QR_QUIET_ZONE,side=(size+2*quiet)*scale;
 const dark=new Set();
 for(const [,x,y,w] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g))for(let i=0;i<Number(w);i++)dark.add(`${Number(x)+i},${y}`);
 const data=new Uint8ClampedArray(side*side*4);
 for(let py=0;py<side;py++)for(let px=0;px<side;px++){
  const mx=Math.floor(px/scale)-quiet,my=Math.floor(py/scale)-quiet;
  const v=dark.has(`${mx},${my}`)?0:255;const o=(py*side+px)*4;data[o]=data[o+1]=data[o+2]=v;data[o+3]=255;
 }
 return jsQR(data,side,side)?.data??null;
}

test('receipt QR: the code the display draws scans back to exactly the receipt link and the sign-up link',()=>{
 assert.equal(decodeQr(QR.qrSvgPath(RECEIPT_URL)),RECEIPT_URL);
 assert.equal(decodeQr(QR.qrSvgPath(SIGNUP.url)),SIGNUP.url);
 const a=QR.qrSvgPath(RECEIPT_URL);
 assert.ok(a.size>=21&&a.size<=41,'a small code (version ≤ 6) for an easy scan');
});

test('state: "Danke" carries the sale id only for the database; the display takes only a receipt link of the expected shape',()=>{
 assert.deepEqual(M.displayStateFromCounter({cart:[],when:'now',payOpen:null,thanksOrderNumber:12,thanksOrderId:'11111111-2222-4333-8444-555555555555'}),
  {phase:'thanks',items:[],orderNumber:12,orderId:'11111111-2222-4333-8444-555555555555'});
 assert.deepEqual(M.displayStateFromCounter({cart:[],when:'later',payOpen:null,thanksOrderNumber:12,thanksOrderId:'x'}),{phase:'idle'});
 assert.ok(M.isReceiptUrl(RECEIPT_URL));
 for(const bad of ['javascript:alert(1)','http://koefteman.de/beleg#Ab3_xY9-Kq2LmN4pQr5StU6vWx7Yz8A0','https://koefteman.de/beleg?t=Ab3_xY9-Kq2LmN4pQr5StU6vWx7Yz8A0',
  'https://koefteman.de/beleg#short','https://evil.example/x#Ab3_xY9-Kq2LmN4pQr5StU6vWx7Yz8A0',null])assert.ok(!M.isReceiptUrl(bad),String(bad));
 const v=M.parseDisplayView({tenantId:TENANT,tenantName:'Köfteman',hints:[],state:{phase:'thanks',orderNumber:5,receiptUrl:'javascript:alert(1)'},ageSeconds:1,
  signup:{url:'javascript:alert(1)',label:'x'}});
 assert.equal(v.state.receiptUrl,undefined);
 assert.equal(v.signup,null);
 const ok=M.parseDisplayView({tenantId:TENANT,tenantName:'Köfteman',hints:[],state:{phase:'thanks',orderNumber:5,receiptUrl:RECEIPT_URL},ageSeconds:1,signup:SIGNUP});
 assert.equal(ok.state.receiptUrl,RECEIPT_URL);
 assert.deepEqual(ok.signup,SIGNUP);
});

test('display: "Danke" stays 60 seconds (owner: "etwa 1 minute"), then the idle screen',()=>{
 assert.equal(M.THANKS_SECONDS,60);
 const thanks={phase:'thanks',items:[],orderNumber:12,receiptUrl:RECEIPT_URL};
 assert.equal(M.displayScreen(thanks,0),'thanks');
 assert.equal(M.displayScreen(thanks,59),'thanks');
 assert.equal(M.displayScreen(thanks,60),'thanks');
 assert.equal(M.displayScreen(thanks,61),'idle');
});

test('display: "Danke" shows the receipt QR code and the sign-up QR code; "Fertig" brings the idle screen at once, the next sale\'s "Danke" shows again',async()=>{
 let state={phase:'thanks',items:[],orderNumber:48240,receiptUrl:RECEIPT_URL};
 const d=await mountDisplay({token:TOKEN,answer:()=>VIEW(state,{signup:SIGNUP})});
 try{
  const t=d.text();
  for(const text of ['Danke!','Deine Nr. 48240','Dein Bon','Konto anlegen & Gewinnspiel-Lose sichern','Mit der Handy-Kamera scannen'])assert.ok(t.includes(text),text);
  const codes=[...d.win.document.querySelectorAll('.cd-qr svg')];
  assert.equal(codes.length,2);
  const read=svg=>{const vb=svg.getAttribute('viewBox').split(' ').map(Number);return decodeQr({size:vb[2]-2*QR.QR_QUIET_ZONE,path:svg.querySelector('path').getAttribute('d')})};
  assert.equal(read(codes[0]),RECEIPT_URL,'the receipt QR code scans to the receipt link');
  assert.equal(read(codes[1]),SIGNUP.url,'the second QR code scans to the sign-up page');
  for(const text of CUSTOMER)assert.ok(!t.includes(text),text);
  const React=require('react');
  await React.act(async()=>{d.win.document.querySelector('.cd-done').dispatchEvent(new d.win.MouseEvent('click',{bubbles:true}))});
  assert.ok(d.win.document.querySelector('.cd-idle'),'"Fertig" did not bring the idle screen');
  assert.ok(d.win.document.querySelector('.cd-idle .cd-brand'),'the slideshow is not shown');
  // The same "Danke" polled again stays ended; the next sale's "Danke" shows.
  await new Promise(r=>setTimeout(r,M.DISPLAY_POLL_MS+50));await d.settle();
  assert.ok(d.win.document.querySelector('.cd-idle'),'the ended "Danke" came back');
  state={phase:'thanks',items:[],orderNumber:48241,receiptUrl:RECEIPT_URL.replace('A0','B1')};
  await new Promise(r=>setTimeout(r,M.DISPLAY_POLL_MS+50));await d.settle();
  assert.ok(d.text().includes('Deine Nr. 48241'),'the next "Danke" is not shown');
 }finally{await d.done()}
});

test('display: "Danke" without a receipt link (switched off, no shop domain) shows the number only, without a sign-up code when the business has none',async()=>{
 const d=await mountDisplay({token:TOKEN,answer:()=>VIEW({phase:'thanks',items:[],orderNumber:7},{signup:null})});
 try{
  assert.ok(d.text().includes('Deine Nr. 7'));
  assert.equal(d.win.document.querySelectorAll('.cd-qr').length,0);
  assert.ok(d.win.document.querySelector('.cd-done'));
 }finally{await d.done()}
});

test('Theke: the next sale ends "Danke" at once (the first item replaces it on the display), long before 60 seconds',async()=>{
 rpcCalls.length=0;
 // No HelloCash receipts here, so the paper receipt's print run ends at once instead of polling.
 const quick={...db,async rpc(name,args){return name==='order_receipt_v1'?{data:{enabled:false,receipts:[]},error:null}:db.rpc(name,args)}};
 const p=await mountKitchen({db:quick,hash:'#theke',api:path=>path==='/api/sumup/theke-status'?json({readerReady:false,enabled:false,connected:true,readerName:null}):undefined});
 try{
  await p.wait(200);
  const addKoefte=async()=>{
   await p.click(p.$$('.theke-tile').find(b=>b.textContent.includes('Köfte im Brot')));
   await chooseSauceAndAdd(p);
  };
  await addKoefte();
  await p.click(p.$$('.theke-pay-btn').find(b=>b.textContent.includes('Karte')));
  await p.wait(200);
  await p.click(p.$$('button').find(b=>b.textContent.trim()==='Karte bezahlt'));
  await p.wait(200);
  assert.equal(lastState().phase,'thanks');
  const started=Date.now();
  await addKoefte();
  assert.equal(lastState().phase,'cart','the next sale did not replace "Danke"');
  assert.ok(Date.now()-started<M.THANKS_SECONDS*1000);
  assert.equal(lastState().orderId,undefined,'a cart carries no order id');
  // Let the sale's print run end before the page goes.
  await p.wait(1000);
 }finally{await p.done()}
});

// ---------------------------------------------------------------------------------------------
// Flyer (202611301201, owner 30.11.2026: "blende unsere flyer ein … und der kunde soll auch selbst wischen können"):
// the idle slideshow
// ---------------------------------------------------------------------------------------------
const BASE='https://supabase.mock';
const flyer=(n,over={})=>({id:`f-${n}`,path:`${TENANT}/1111111${n}-2222-4333-8444-555555555555.webp`,width:2048,height:1536,title:`Flyer ${n}`,...over});
const THREE={flyers:[flyer(1),flyer(2),flyer(3)],menus:[],raffle:null};
// get_customer_display_v1 → the state, get_customer_display_slides_v1 → the slides.
const answerWith=(state,slides)=>name=>name==='get_customer_display_slides_v1'?slides():VIEW(state());
const shownFlyer=d=>d.win.document.querySelector('.cd-flyer')?.getAttribute('alt')??null;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
// A finger moved dx pixels across the screen (touchstart, touchmove, touchend as Safari sends them).
async function swipe(d,dx,dy=0){
 const React=require('react');const el=d.win.document.querySelector('.cd-idle');
 const touch=(type,x,y)=>{const e=new d.win.Event(type,{bubbles:true});Object.defineProperty(e,'changedTouches',{value:[{clientX:x,clientY:y}]});
  Object.defineProperty(e,'touches',{value:type==='touchend'?[]:[{clientX:x,clientY:y}]});el.dispatchEvent(e)};
 await React.act(async()=>{touch('touchstart',500,300);touch('touchmove',500+dx/2,300+dy/2);touch('touchend',500+dx,300+dy)});
}

test('slides: the flyers when there are any; else the logo, the shop menus and the raffle notice; nothing else (no referral slide)',()=>{
 const s=M.parseDisplaySlides({flyers:[flyer(1),flyer(2)],menus:[{id:'m',name:'X',priceCents:990,image:null}],raffle:{closesAt:'2026-12-05T16:00:00Z'}},BASE);
 assert.deepEqual(s.map(x=>x.kind),['flyer','flyer'],'flyers replace the fallback');
 assert.equal(s[0].src,`${BASE}/storage/v1/object/public/customer-display-flyers/${flyer(1).path}`);
 const f=M.parseDisplaySlides({flyers:[],menus:[
   {id:'m-1',name:'Köfte Menü',priceCents:1190,image:{bucket:'product-images',path:`${TENANT}/abc-wide.webp`}},
   {id:'m-2',name:'Familien-Box',priceCents:3990,image:{bucket:'customer-avatars',path:`${TENANT}/x.webp`}}],
  raffle:{closesAt:'2026-12-05T16:00:00Z',url:SIGNUP.url,label:SIGNUP.label},referral:{title:'Freunde werben',url:'https://koefteman.de/r/abc'}},BASE);
 assert.deepEqual(f.map(x=>x.kind),['brand','menu','menu','raffle']);
 assert.equal(f[1].image,`${BASE}/storage/v1/object/public/product-images/${TENANT}/abc-wide.webp`);
 assert.equal(f[2].image,null,'an image of another bucket is dropped');
 assert.deepEqual(f[3],{kind:'raffle',closesAt:'2026-12-05T16:00:00Z',url:SIGNUP.url,label:SIGNUP.label});
 assert.doesNotMatch(JSON.stringify(f),/Freunde|referral|\/r\//i,'a referral slide');
 assert.deepEqual(M.parseDisplaySlides(null,BASE),[{kind:'brand'}],'nothing read: the logo slide');
 assert.deepEqual(M.parseDisplaySlides({flyers:[flyer(1,{path:'../../etc/passwd'}),flyer(2,{path:'https://evil.example/x.png'}),flyer(3,{width:0})]},BASE),[{kind:'brand'}]);
 assert.deepEqual(M.parseDisplaySlides({raffle:{closesAt:'2026-12-05T16:00:00Z',url:'javascript:alert(1)',label:'x'}},BASE).at(-1),
  {kind:'raffle',closesAt:'2026-12-05T16:00:00Z',url:null,label:null});
 assert.equal(M.raffleDeadline('2026-12-05T16:00:00Z'),'Teilnahmeschluss 05.12., 17:00 Uhr');
});

test('slideshow rules: one slide every 8 seconds; swipe left = next, right = previous; short or vertical moves are none; 15 s after a swipe',()=>{
 assert.equal(M.SLIDE_MS,8000);
 assert.equal(M.SWIPE_PAUSE_MS,15000);
 assert.equal(M.slideDelay(false),8000);
 assert.equal(M.slideDelay(true),15000);
 assert.equal(M.slideDelay(true,{swipePauseMs:50}),50);
 assert.equal(M.swipeStep(-120,10),1);
 assert.equal(M.swipeStep(120,-10),-1);
 assert.equal(M.swipeStep(-20,0),0,'too short');
 assert.equal(M.swipeStep(-80,120),0,'mostly vertical');
 assert.deepEqual([0,1,2].map(i=>M.slideAfter(i,3,1)),[1,2,0]);
 assert.deepEqual([0,1,2].map(i=>M.slideAfter(i,3,-1)),[2,0,1]);
 assert.equal(M.slideAfter(0,0,1),0);
});

test('display: idle shows the flyers in their order, from the public bucket, and moves on by itself (going round); a dot per flyer',async()=>{
 const d=await mountDisplay({token:TOKEN,timing:{slideMs:300,swipePauseMs:5000},answer:answerWith(()=>({phase:'idle'}),()=>THREE)});
 try{
  assert.equal(shownFlyer(d),'Flyer 1');
  assert.ok(d.win.document.querySelector('.cd-flyer').src.startsWith('https://supabase.mock/storage/v1/object/public/customer-display-flyers/'));
  assert.equal(d.win.document.querySelectorAll('.cd-dots button').length,3);
  assert.equal(d.win.document.querySelector('.cd-dots [aria-current="true"]').getAttribute('aria-label'),'Folie 1 von 3');
  await wait(350);await d.settle();
  assert.equal(shownFlyer(d),'Flyer 2');
  await wait(350);await d.settle();
  assert.equal(shownFlyer(d),'Flyer 3');
  await wait(350);await d.settle();
  assert.equal(shownFlyer(d),'Flyer 1','goes round');
 }finally{await d.done()}
});

test('display: the customer swipes left and right (and taps dots); the slideshow waits after a swipe, then moves on by itself',async()=>{
 const d=await mountDisplay({token:TOKEN,timing:{slideMs:500,swipePauseMs:1500},answer:answerWith(()=>({phase:'idle'}),()=>THREE)});
 try{
  assert.equal(shownFlyer(d),'Flyer 1');
  await swipe(d,-150);
  assert.equal(shownFlyer(d),'Flyer 2','swipe left shows the next flyer');
  await swipe(d,150);
  assert.equal(shownFlyer(d),'Flyer 1','swipe right shows the previous one');
  await swipe(d,150);
  assert.equal(shownFlyer(d),'Flyer 3','from the first, right goes round to the last');
  await swipe(d,-20);
  await swipe(d,-60,200);
  assert.equal(shownFlyer(d),'Flyer 3','a short or vertical move is no swipe');
  await wait(700);await d.settle();
  assert.equal(shownFlyer(d),'Flyer 3','paused after the swipe (longer than one slide time)');
  await wait(1000);await d.settle();
  assert.equal(shownFlyer(d),'Flyer 1','moves on by itself after the pause');
  await wait(450);await d.settle();
  assert.equal(shownFlyer(d),'Flyer 2','then at the usual pace');
  const React=require('react');
  await React.act(async()=>{d.win.document.querySelectorAll('.cd-dots button')[0].dispatchEvent(new d.win.MouseEvent('click',{bubbles:true}))});
  assert.equal(shownFlyer(d),'Flyer 1','a tap on a dot');
  await wait(700);await d.settle();
  assert.equal(shownFlyer(d),'Flyer 1','paused after a tap on a dot');
 }finally{await d.done()}
});

test('display: a sale at the Theke shows the cart at once, also mid-pause; afterwards the slideshow continues where it was',async()=>{
 let state={phase:'idle'};
 const d=await mountDisplay({token:TOKEN,timing:{slideMs:60000,swipePauseMs:60000},answer:answerWith(()=>state,()=>THREE)});
 try{
  await swipe(d,-150);
  assert.equal(shownFlyer(d),'Flyer 2');
  state={phase:'cart',totalCents:850,depositCents:0,items:[{name:'Köfte im Brot',details:['Knoblauch'],quantity:1,unitCents:850,lineCents:850}]};
  await wait(M.DISPLAY_POLL_MS+50);await d.settle();
  assert.ok(d.win.document.querySelector('.cd-cart'),'the cart is not shown');
  assert.equal(d.win.document.querySelector('.cd-flyer'),null,'the slideshow stays on top of the cart');
  state={phase:'thanks',items:[],orderNumber:48250};
  await wait(M.DISPLAY_POLL_MS+50);await d.settle();
  assert.ok(d.text().includes('Deine Nr. 48250'));
  state={phase:'idle'};
  await wait(M.DISPLAY_POLL_MS+50);await d.settle();
  assert.equal(shownFlyer(d),'Flyer 2','the slideshow continues where it was');
 }finally{await d.done()}
});

test('display: without flyers the logo, the shop menus with photo and price and, while it runs, the raffle with its QR code; never a referral slide',async()=>{
 const photo=`${TENANT}/22222222-2222-4333-8444-555555555555-wide.webp`;
 const slides={flyers:[],menus:[{id:'m-1',name:'Köfte Menü',priceCents:1190,image:{bucket:'product-images',path:photo}}],
  raffle:{closesAt:'2026-12-05T16:00:00Z',url:SIGNUP.url,label:SIGNUP.label}};
 const d=await mountDisplay({token:TOKEN,timing:{slideMs:60000,swipePauseMs:60000},answer:answerWith(()=>({phase:'idle'}),()=>slides)});
 try{
  assert.equal(d.win.document.querySelectorAll('.cd-dots button').length,3);
  assert.equal(d.win.document.querySelector('.cd-brand')?.textContent,'Köfteman');
  await swipe(d,-150);
  assert.ok(d.text().includes('Köfte Menü')&&d.text().includes('11,90 €'),d.text());
  assert.equal(d.win.document.querySelector('.cd-menu-photo').src,`https://supabase.mock/storage/v1/object/public/product-images/${photo}`);
  await swipe(d,-150);
  for(const text of ['Gewinnspiel',SIGNUP.label,'Teilnahmeschluss 05.12., 17:00 Uhr'])assert.ok(d.text().includes(text),text);
  const svg=d.win.document.querySelector('.cd-raffle-card .cd-qr svg');
  const vb=svg.getAttribute('viewBox').split(' ').map(Number);
  assert.equal(decodeQr({size:vb[2]-2*QR.QR_QUIET_ZONE,path:svg.querySelector('path').getAttribute('d')}),SIGNUP.url);
  assert.doesNotMatch(d.text(),/Freunde|werben|Empfehl/i);
  for(const text of CUSTOMER)assert.ok(!d.text().includes(text),text);
 }finally{await d.done()}
});

test('display: a database without the flyer migration (slides 404) shows the logo slide; cart and pairing work as before',async()=>{
 let state={phase:'idle'};
 const d=await mountDisplay({token:TOKEN,answer:name=>{if(name==='get_customer_display_slides_v1')throw new Error('404');return VIEW(state)}});
 try{
  assert.equal(d.win.document.querySelector('.cd-brand')?.textContent,'Köfteman');
  state={phase:'cart',totalCents:210,depositCents:0,items:[{name:'Ayran',details:[],quantity:1,unitCents:210,lineCents:210}]};
  await wait(M.DISPLAY_POLL_MS+50);await d.settle();
  assert.equal(d.win.document.querySelector('.cd-total').textContent,'2,10 €');
 }finally{await d.done()}
});

// The menu slide shows the menu's photo or banner whole (owner 30.11.2026: no picture cut by the code): its box is not
// 4:3, so cover cut a banner's title and price. The letterbox takes the card's beige. The flyer and the logo keep their
// look. The winning value is resolved over the real customer-display.css for an iPad held either way: only rules whose
// @media holds (min/max-width, min/max-height, orientation; any other at-rule, e.g. @keyframes or reduced motion, never
// holds), then specificity, then source order.
test('menu slide: the photo or banner whole (contain) on the card\'s beige, landscape and portrait; flyer and logo unchanged',()=>{
 const {readFileSync}=require('node:fs');
 const css=readFileSync(new URL('../src/customer-display.css',import.meta.url),'utf8').replace(/\/\*[\s\S]*?\*\//g,'');
 const rules=[];
 for(let i=0,head=0,media=null;i<css.length;i++){
  if(css[i]==='{'){const prelude=css.slice(head,i).trim();
   if(prelude.startsWith('@')){assert.equal(media,null,`no nested at-rule: ${prelude}`);media=prelude;head=i+1;continue}
   const close=css.indexOf('}',i);rules.push({sels:prelude.split(',').map(x=>x.trim()),body:css.slice(i+1,close),media});i=close;head=i+1}
  else if(css[i]==='}'){media=null;head=i+1}
 }
 const holds=(media,{width,height})=>{if(media===null)return true;if(!media.startsWith('@media'))return false;
  const conds=[...media.slice(6).matchAll(/\(([^)]*)\)/g)].map(m=>m[1].replace(/\s/g,''));
  return conds.length>0&&conds.every(c=>{
   if(c==='orientation:landscape')return width>=height;if(c==='orientation:portrait')return height>width;
   const m=c.match(/^(max|min)-(width|height):(\d+)px$/);if(!m)return false;const v=m[2]==='width'?width:height;return m[1]==='max'?v<=Number(m[3]):v>=Number(m[3])})};
 const spec=sel=>{const s=sel.replace(/:(?:not|has)\(([^)]*)\)/g,' $1');return [(s.match(/#[\w-]+/g)||[]).length,(s.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g)||[]).length,(s.replace(/[.#:\[][\w-]+(\([^)]*\))?|\[[^\]]*\]/g,' ').match(/[a-z][\w-]*/gi)||[]).length]};
 const cmp=(a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2];
 const value=(el,prop,screen)=>{let best=null;
  for(const r of rules){if(!holds(r.media,screen))continue;
   const m=r.body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`));if(!m)continue;
   for(const sel of r.sels){let ok=false;try{ok=el.matches(sel)}catch{}
    if(ok){const sp=spec(sel);if(!best||cmp(sp,best.sp)>=0)best={sp,value:m[1].trim()}}}}
  return best?.value};
 const {JSDOM}=require('jsdom');
 const doc=new JSDOM('<!doctype html><body><div class="cd"><div class="cd-stage"><div class="cd-slide"><article class="cd-card cd-menu-card"><div class="cd-menu-body">'
  +'<img class="cd-menu-photo"><div class="cd-menu-text"><h2 class="cd-menu-name">Köfte-Menü</h2></div></div></article></div>'
  +'<div class="cd-slide"><img class="cd-flyer"></div><div class="cd-slide"><div class="cd-brand-slide"><img class="cd-logo"></div></div></div></div></body>').window.document;
 const photo=doc.querySelector('.cd-menu-photo'),card=doc.querySelector('.cd-menu-card'),flyer=doc.querySelector('.cd-flyer'),logo=doc.querySelector('.cd-logo');
 for(const screen of [{width:1024,height:768},{width:768,height:1024},{width:1366,height:1024},{width:1024,height:1366}]){
  const at=`${screen.width} x ${screen.height}`;
  assert.equal(value(photo,'object-fit',screen),'contain',`${at}: the menu's photo or banner whole, no cut title or price`);
  assert.equal(value(photo,'background',screen),value(card,'background',screen),`${at}: the letterbox in the card's beige`);
  assert.equal(value(card,'background',screen),'var(--color-paper)');
  assert.equal(value(flyer,'object-fit',screen),'contain',`${at}: the flyer unchanged`);
  assert.equal(value(logo,'object-fit',screen),'contain',`${at}: the logo unchanged`);
  assert.equal(value(logo,'background',screen),'var(--color-surface)',`${at}: the logo's plate unchanged`);
 }
});
