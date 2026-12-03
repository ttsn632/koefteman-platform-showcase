// The shop's start data (src/storefront.ts, src/storefrontEdge.ts, docs/SHOP_LADEZEIT.md): GET /api/storefront builds
// catalog, brand, tracking configuration, order acceptance and header info with the anon key and keeps it at the edge
// (fresh 30 s, stale-while-revalidate up to 24 h, failures never kept, no key in the kept copy); the shop renders the
// catalog from it without the loading state and replaces an old one with fresh rows; a returning visitor's PageView
// waits for the consent bootstrap. Mocked Supabase (supabase-js against a fetch fake) and jsdom, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from '../../admin/tests/load-module.mjs';
import {loadWorker} from './load-worker.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement:h}=require('react');
const S=await loadModule('../../ordering/src/storefront.ts');
const E=await loadModule('../../ordering/src/storefrontEdge.ts');
const {default:OrderingApp}=await loadModule('../../ordering/src/OrderingApp.tsx');
const {createConsentController,shopConsent}=await loadModule('../../ordering/src/consent.ts');
const pixels=await loadModule('../../ordering/src/adPixels.ts');
const worker=await loadWorker();

const SB='https://db.example',ANON='anon-key-public',SERVICE='service-role-secret';
const TID='cafe0000-0000-4000-8000-00000000f00d';
const uuid=n=>`${String(n).padStart(8,'0')}-0000-4000-8000-000000000000`;
const TENANT={id:TID,name:'Teststube',currency:'EUR',domain:'shop.example',slug:'teststube',logo_url:'/images/logo.svg',logo_path:null,shop_theme:'mint',address_line1:'Hauptstr. 1',pickup_minutes:15,delivery_minutes:null,is_active:true};
const CATEGORIES=[{id:'menus',name:'Menüs',slug:'menues',sort_order:0},{id:'koefte',name:'Köfte',slug:'koefte',sort_order:1}];
const product=(id,name,cents,category_id,extra={})=>({id,category_id,name,description:null,price_cents:cents,selling_price_gross_cents:cents,tax_rate:7,image_url:null,sort_order:0,deposit_cents:null,image_wide_path:null,image_small_path:null,video_path:null,video_poster_path:null,coming_soon:false,available_from:null,...extra});
const PHOTO={image_wide_path:`${uuid(1)}/${uuid(2)}-wide.webp`,image_small_path:`${uuid(1)}/${uuid(2)}-small.webp`};
const PRODUCTS=[product('menu','Köfte-Menü',1400,'menus'),product('classic','Köfte im Brot',750,'koefte',PHOTO),product('chili','Köfte Chili',800,'koefte')];
const BANNER={carousel:`${uuid(1)}/${uuid(3)}-carousel.webp`,card:`${uuid(1)}/${uuid(3)}-card.webp`};
const MENUS=[{productId:'menu',config:{pricingMode:'fixed_plus_surcharges',priceCents:1400,taxRate:7,slots:{groups:[{id:'main',name:'Hauptgericht',description:null,minSelections:1,maxSelections:1,isRequired:true,freeSelectionCount:0,showImages:false,showDescriptions:false}],
 items:[{id:'s-classic',groupId:'main',name:'Köfte im Brot',description:null,imageUrl:null,linkedProductId:'classic',chargeCents:0,taxRate:7,maxQuantity:1,defaultSelected:false}]},
 products:{classic:{priceCents:750,taxRate:7,options:{groups:[],items:[]}}}},offer:{priceCents:1400,singleCents:1575,savingsCents:175},leads:[],banner:BANNER}];
const TRACKING={enabled:true,textVersion:'tc-2026-11-01',text:'Wir messen Werbung nur mit deinem OK.',vendors:[{provider:'meta',name:'Meta',company:'Meta Platforms',purpose:'Werbung'}],channels:[{provider:'meta',pixelId:'123456789012345'}],currency:'EUR'};
const ACCEPTANCE={state:'closed',timezone:'Europe/Berlin',paused_until:null,next_opening_at:'2026-11-21T10:00:00Z',accepting_orders:false};

// Supabase's REST API as supabase-js calls it; every call is recorded with the key it carried.
function supabaseFake({menus=async()=>MENUS,tracking=async()=>TRACKING,tenant=TENANT,fail=null}={}){
 const calls=[];
 const fetch=async(input,init={})=>{
  const url=new URL(typeof input==='string'?input:input.url);const headers=new Headers(init.headers??(typeof input==='string'?{}:input.headers));
  calls.push({path:url.pathname,query:url.search,key:headers.get('apikey'),auth:headers.get('authorization')});
  const ok=body=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
  const bad=(code,message)=>new Response(JSON.stringify({code,message}),{status:400,headers:{'content-type':'application/json'}});
  const table=url.pathname.replace('/rest/v1/','');
  if(fail===table)return bad('XX000','boom');
  if(table==='tenants'){const cols=url.searchParams.get('select').split(',');const row=tenant?Object.fromEntries(cols.map(c=>[c,tenant[c]])):null;return ok(row?[row]:[])}
  if(table==='categories')return ok(CATEGORIES);
  if(table==='products')return ok(PRODUCTS);
  if(table==='tenant_opening_hours')return ok([{weekday:1,is_closed:false,opens_at:'11:00:00',closes_at:'20:00:00'}]);
  if(table==='tenant_delivery_settings')return ok([{is_enabled:false}]);
  if(table==='rpc/get_storefront_menus_v1'){const r=await menus();return r instanceof Response?r:ok(r)}
  if(table==='rpc/get_shop_tracking_config_v1'){const r=await tracking();return r instanceof Response?r:ok(r)}
  if(table==='rpc/get_order_acceptance_status_v1')return ok(ACCEPTANCE);
  return new Response('not found',{status:404});
 };
 return {calls,fetch};
}
function edgeCache(){const kept=new Map();return {kept,async match(req){const hit=kept.get(req.url);return hit?new Response(hit.body,{headers:hit.headers}):undefined},async put(req,res){kept.set(req.url,{body:await res.text(),headers:[...res.headers]})}}}
async function withFetch(fake,fn){const previous=globalThis.fetch;globalThis.fetch=fake.fetch;try{return await fn()}finally{globalThis.fetch=previous}}
const CONFIG={supabaseUrl:SB,anonKey:ANON,authProviders:['google']};
const request=(path='/api/storefront?slug=teststube',init)=>new Request(`https://shop.example${path}`,init);

test('one answer: catalog, brand, tracking, acceptance, header info and the first screen\'s pictures, read with the anon key only',async()=>{
 const fake=supabaseFake(),cache=edgeCache();
 const {response,tenantId}=await withFetch(fake,()=>E.storefrontResponse(request(),{...CONFIG,cache,now:()=>1000}));
 assert.equal(response.status,200);
 assert.equal(tenantId,TID);
 assert.equal(response.headers.get('cache-control'),'no-store');
 assert.equal(response.headers.get('x-storefront-age'),'0');
 const body=await response.json();
 assert.deepEqual(body.config,{supabaseUrl:SB,supabaseAnonKey:ANON,authProviders:['google']});
 assert.deepEqual(body.tenant,{id:TID,name:'Teststube',currency:'EUR',domain:'shop.example'});
 assert.deepEqual(body.brand,{name:'Teststube',logo_url:'/images/logo.svg',logo_path:null,shop_theme:'mint'});
 assert.deepEqual(body.tracking,TRACKING);
 assert.deepEqual(body.acceptance,ACCEPTANCE);
 assert.equal(body.shopInfo.address,'Hauptstr. 1');assert.equal(body.shopInfo.pickupMinutes,15);assert.equal(body.shopInfo.hours.length,1);
 assert.deepEqual(body.catalog.categories,CATEGORIES);
 assert.deepEqual(body.catalog.products.map(p=>p.id),['menu','classic','chili']);
 assert.equal(body.catalog.menus[0].productId,'menu');
 assert.equal(body.catalog.menus[0].banner.carousel,`${SB}/storage/v1/object/public/menu-banners/${BANNER.carousel}`);
 assert.deepEqual(body.preload,[{href:`${SB}/storage/v1/object/public/menu-banners/${BANNER.card}`,media:'(max-width: 639px)'},{href:`${SB}/storage/v1/object/public/menu-banners/${BANNER.carousel}`,media:'(min-width: 640px)',lead:true}],'the menus come first: the banner\'s card crop for the phone\'s tiles, the carousel crop elsewhere, each first one with high priority');
 assert.ok(S.parseStorefront(body),'the shop accepts it');
 assert.ok(fake.calls.length>0);
 for(const call of fake.calls){assert.equal(call.key,ANON,call.path);assert.ok(!String(call.auth).includes(SERVICE))}
 assert.match(fake.calls.find(c=>c.path==='/rest/v1/tenants').query,/slug=eq\.teststube/);
 // Without a slug the business is the one whose shop domain the host is.
 const byHost=supabaseFake();
 await withFetch(byHost,()=>E.storefrontResponse(request('/api/storefront'),{...CONFIG,cache:edgeCache(),now:()=>1000}));
 assert.match(byHost.calls.find(c=>c.path==='/rest/v1/tenants').query,/domain=eq\.shop\.example/);
});

test('edge: a young answer comes from the edge without Supabase; the kept copy carries no key; the key is the Worker\'s current one',async()=>{
 const fake=supabaseFake(),cache=edgeCache();
 await withFetch(fake,()=>E.storefrontResponse(request(),{...CONFIG,cache,now:()=>1000}));
 const reads=fake.calls.length;
 assert.equal(cache.kept.size,1);
 const [kept]=[...cache.kept.values()];
 assert.ok(!kept.body.includes(ANON),'no anon key in the kept copy');
 assert.ok(!('config' in JSON.parse(kept.body)));
 const {response}=await withFetch(fake,()=>E.storefrontResponse(request(),{...CONFIG,anonKey:'rotated-key',cache,now:()=>21000}));
 assert.equal(fake.calls.length,reads,'served from the edge');
 assert.equal(response.headers.get('x-storefront-age'),'20000');
 assert.equal((await response.json()).config.supabaseAnonKey,'rotated-key');
 const other=await withFetch(fake,()=>E.storefrontResponse(request('/api/storefront?slug=andere'),{...CONFIG,cache,now:()=>21000}));
 assert.ok(fake.calls.length>reads,'another business has its own entry');
 assert.equal(other.response.status,200);
});

test('stale-while-revalidate: older than 30 s is served at once while one background build replaces it; older than 24 h waits',async()=>{
 let menusVersion=1;
 const fake=supabaseFake({menus:async()=>MENUS.map(m=>({...m,offer:{...m.offer,priceCents:1400+menusVersion}}))}),cache=edgeCache();
 await withFetch(fake,()=>E.storefrontResponse(request(),{...CONFIG,cache,now:()=>0}));
 menusVersion=2;
 const waits=[];const ctx={waitUntil:p=>waits.push(p)};
 const stale=await withFetch(fake,async()=>{
  const first=await E.storefrontResponse(request(),{...CONFIG,cache,ctx,now:()=>31000});
  const second=await E.storefrontResponse(request(),{...CONFIG,cache,ctx,now:()=>31500});
  await Promise.all(waits);
  return [first,second];
 });
 assert.equal(stale[0].response.headers.get('x-storefront-age'),'31000');
 assert.equal((await stale[0].response.json()).catalog.menus[0].offer.priceCents,1401,'the old answer at once');
 assert.equal(waits.length,1,'one background build for both visitors');
 const fresh=await withFetch(fake,()=>E.storefrontResponse(request(),{...CONFIG,cache,ctx,now:()=>32000}));
 assert.equal((await fresh.response.json()).catalog.menus[0].offer.priceCents,1402,'the rebuilt answer is kept');
 assert.equal(fresh.response.headers.get('x-storefront-age'),String(32000-31000));
 menusVersion=3;
 const old=await withFetch(fake,()=>E.storefrontResponse(request(),{...CONFIG,cache,now:()=>31000+E.STOREFRONT_EDGE_MS+1}));
 assert.equal(old.response.headers.get('x-storefront-age'),'0','past 24 h the request waits for a new build');
 assert.equal((await old.response.json()).catalog.menus[0].offer.priceCents,1403);
});

test('failures are never kept: unknown business 404, a failed catalog or tracking read 503; a bad slug 400, POST 405',async()=>{
 for(const [options,status] of [[{tenant:null},404],[{fail:'products'},503],[{fail:'categories'},503],[{tracking:async()=>new Response('{"message":"x"}',{status:500})},503]]){
  const cache=edgeCache();
  const {response}=await withFetch(supabaseFake(options),()=>E.storefrontResponse(request(),{...CONFIG,cache,now:()=>0}));
  assert.equal(response.status,status,JSON.stringify(Object.keys(options)));
  assert.equal(cache.kept.size,status===200?1:0);
 }
 assert.equal((await E.storefrontResponse(request('/api/storefront?slug=Bad%20Slug'),{...CONFIG,now:()=>0})).response.status,400);
 assert.equal((await E.storefrontResponse(request('/api/storefront',{method:'POST'}),{...CONFIG,now:()=>0})).response.status,405);
});

test('a failed menus read hides the menu products, as the shop always did (no plain dialog for a menu)',async()=>{
 const fake=supabaseFake({menus:async()=>new Response('{"message":"x"}',{status:500})});
 const previous=globalThis.fetch;globalThis.fetch=async(input,init)=>new URL(typeof input==='string'?input:input.url).pathname==='/rest/v1/product_bundles'?new Response('[{"product_id":"menu"}]',{headers:{'content-type':'application/json'}}):fake.fetch(input,init);
 try{
  const {response}=await E.storefrontResponse(request(),{...CONFIG,now:()=>0});
  const body=await response.json();
  assert.deepEqual(body.catalog.menus,[]);
  assert.deepEqual(body.catalog.products.map(p=>p.id),['classic','chili']);
  assert.equal(body.preload[0].srcset,`${SB}/storage/v1/object/public/product-images/${PHOTO.image_small_path} 480w, ${SB}/storage/v1/object/public/product-images/${PHOTO.image_wide_path} 1200w`,'a library photo with its srcset');
 }finally{globalThis.fetch=previous}
});

test('the Worker answers GET /api/storefront with the anon key and logs it as its own route',async()=>{
 const fake=supabaseFake(),lines=[];
 const previous={log:console.log,fetch:globalThis.fetch};console.log=line=>lines.push(String(line));globalThis.fetch=fake.fetch;
 try{
  const env={SUPABASE_URL:SB,SUPABASE_ANON_KEY:ANON,SUPABASE_SERVICE_ROLE_KEY:SERVICE,AUTH_OAUTH_PROVIDERS:'google',ASSETS:{fetch:()=>new Response('asset')}};
  const response=await worker.fetch(request(),env,{waitUntil(){}});
  assert.equal(response.status,200);
  assert.equal((await response.json()).tenant.id,TID);
 }finally{console.log=previous.log;globalThis.fetch=previous.fetch}
 const storefrontReads=fake.calls.filter(c=>c.path.startsWith('/rest/v1/'));
 assert.ok(storefrontReads.length>0);
 for(const call of storefrontReads)assert.equal(call.key,ANON);
 const logged=lines.map(l=>{try{return JSON.parse(l)}catch{return null}}).filter(l=>l?.event==='api_request');
 assert.equal(logged.length,1);
 assert.equal(logged[0].route,'/api/storefront');
 assert.equal(logged[0].tenantId,TID);
 assert.ok(!lines.join('\n').includes(ANON));
});

test('the shop\'s side: only a complete answer of this version counts; its age; current for 30 s from its arrival',()=>{
 const good={v:1,generatedAt:5,config:{supabaseUrl:SB,supabaseAnonKey:ANON,authProviders:[]},tenant:{id:TID,name:'T',currency:'EUR',domain:null},brand:{name:'T'},tracking:null,acceptance:null,
  shopInfo:{hours:[],address:null,pickupMinutes:null,deliveryMinutes:null,deliveryEnabled:null},catalog:{categories:[],products:[],menus:[]},preload:[{href:'a'},{nope:1}]};
 assert.deepEqual(S.parseStorefront(good).preload,[{href:'a'}]);
 for(const broken of [{...good,v:2},{...good,config:{}},{...good,tenant:{}},{...good,catalog:{categories:[]}},{...good,shopInfo:null},null,'x'])assert.equal(S.parseStorefront(broken),null);
 assert.equal(S.storefrontAnswer(good,'1200',100).ageMs,1200);
 assert.equal(S.storefrontAnswer(good,null,100).ageMs,Infinity,'no age: never current');
 assert.equal(S.storefrontAnswer({...good,v:0},'0'),null);
 const answer=S.storefrontAnswer(good,'10000',1000);
 assert.equal(S.isCurrent(answer,1000+20000),true);
 assert.equal(S.isCurrent(answer,1000+20001),false);
 assert.equal(S.storefrontUrl('teststube'),'/api/storefront?slug=teststube');
 assert.equal(S.storefrontUrl(undefined),'/api/storefront');
 // The acceptance before the live check: a current answer's; from a copy only a closure whose end is still ahead.
 const closed=(next,state='closed',paused_until=null)=>({...good,acceptance:{state,timezone:'Europe/Berlin',paused_until,next_opening_at:next,accepting_orders:false}});
 const now=Date.parse('2026-11-20T20:00:00Z');
 assert.equal(S.initialAcceptance(closed('2026-11-21T10:00:00Z'),false,now).state,'closed');
 assert.equal(S.initialAcceptance(closed('2026-11-20T10:00:00Z'),false,now),null,'reopened since');
 assert.equal(S.initialAcceptance(closed('2026-11-20T10:00:00Z'),true,now).state,'closed','a current answer as it is');
 assert.equal(S.initialAcceptance(closed(null,'paused','2026-11-20T20:30:00Z'),false,now).state,'paused');
 assert.equal(S.initialAcceptance(closed(null,'paused',null),false,now),null,'a pause without end: unknown');
 assert.equal(S.initialAcceptance({...good,acceptance:{...ACCEPTANCE,state:'open',accepting_orders:true,next_opening_at:null}},false,now),null,'never "open" from a copy');
 assert.equal(S.initialAcceptance(null,true,now),null);
 assert.deepEqual(S.aboveTheFoldImages({categories:[{id:'dips',name:'Saucen'}],products:[product('k','Ketchup',50,'dips',PHOTO)],menus:[]},{photo:p=>p}),[],'a mini section shows no pictures');
});

// ---------------------------------------------------------------------------------------------
// The shop rendering from a storefront (OrderingApp in jsdom).
// ---------------------------------------------------------------------------------------------
// Every read waits for release(), so the test sees the first paint before any answer.
function shopClient({products=PRODUCTS,failTenant=false}={}){
 const reads=[];let release;const gate=new Promise(r=>{release=r});
 const rows={tenants:[TENANT],categories:CATEGORIES,products};
 return {reads,release:()=>release(),
  from(table){reads.push(table);const q={select:()=>q,eq:()=>q,order:()=>q,in:()=>q,maybeSingle:()=>gate.then(()=>failTenant&&table==='tenants'?{data:null,error:{message:'offline'}}:{data:(rows[table]??[])[0]??null,error:null}),then:(resolve,reject)=>gate.then(()=>({data:rows[table]??[],error:null})).then(resolve,reject)};return q},
  async rpc(name){reads.push(`rpc:${name}`);await gate;if(name==='get_storefront_menus_v1')return {data:[],error:null};return {data:null,error:null}},
  auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
  channel:()=>({on(){return this},subscribe(){return this}}),removeChannel(){}};
}
function storefront(products=PRODUCTS.filter(p=>p.id!=='menu')){
 return {v:1,generatedAt:1,config:{supabaseUrl:SB,supabaseAnonKey:ANON,authProviders:[]},tenant:{id:TID,name:'Teststube',currency:'EUR',domain:'shop.example'},brand:{name:'Teststube'},tracking:null,
  acceptance:ACCEPTANCE,shopInfo:{hours:[],address:'Hauptstr. 1',pickupMinutes:null,deliveryMinutes:null,deliveryEnabled:false},catalog:{categories:CATEGORIES,products,menus:[]},preload:[]};
}
async function mount(element){
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://shop.example/',pretendToBeVisual:true}).window;
 const keys=['window','document','localStorage','sessionStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 const {act}=require('react');const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 // Every text the catalog area ever showed, from the first commit on.
 const seen=[];new win.MutationObserver(()=>seen.push(container.textContent)).observe(container,{childList:true,subtree:true,characterData:true});
 const root=createRoot(container);
 await act(async()=>{root.render(element)});
 const firstPaint=container.textContent;
 const settle=()=>act(()=>new Promise(resolve=>setTimeout(resolve,0)));
 await settle();
 return {win,firstPaint,seen,settle,names:()=>[...container.querySelectorAll('.pc .product-name')].map(n=>n.textContent),text:()=>container.textContent,
  async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

test('a current storefront: the products are in the first paint, no loading text, no catalog read; the closed notice is there at once',async()=>{
 const supabase=shopClient();
 const answer={data:storefront(),ageMs:0,receivedAt:Date.now()};
 const s=await mount(h(OrderingApp,{supabase,storefront:{storefront:answer.data,answer,next:null}}));
 try{
  assert.match(s.firstPaint,/Köfte im Brot/);
  assert.match(s.firstPaint,/Wir haben gerade geschlossen/,'the acceptance of a current answer avoids a late jump');
  assert.ok(!s.seen.concat(s.firstPaint).some(t=>/Katalog wird geladen/.test(t)));
  assert.deepEqual(s.names(),['Köfte im Brot','Köfte Chili']);
  assert.ok(!supabase.reads.includes('products')&&!supabase.reads.includes('categories')&&!supabase.reads.includes('rpc:get_storefront_menus_v1'),'no catalog read');
  assert.ok(supabase.reads.includes('rpc:get_storefront_food_info_v1'),'the rest loads as before');
  supabase.release();await s.settle();
  assert.deepEqual(s.names(),['Köfte im Brot','Köfte Chili']);
  assert.ok(!supabase.reads.includes('products'));
 }finally{await s.done()}
});

test('the browser\'s copy: rendered at once, then this visit\'s current answer replaces it; an old answer is replaced from the database',async()=>{
 const copy={...storefront([product('old','Alte Köfte',700,'koefte')]),acceptance:{...ACCEPTANCE,next_opening_at:new Date(Date.now()+3600000).toISOString()}};
 let deliver;const next=new Promise(r=>{deliver=r});
 const supabase=shopClient();
 const s=await mount(h(OrderingApp,{supabase,storefront:{storefront:copy,answer:null,next}}));
 try{
  assert.match(s.firstPaint,/Alte Köfte/);
  assert.match(s.firstPaint,/Wir haben gerade geschlossen/,'a closure from the copy that still holds: no jump when the live check confirms it');
  await s.settle();
  supabase.release();
  await (async()=>{deliver({data:storefront(),ageMs:100,receivedAt:Date.now()});await s.settle();await s.settle()})();
  assert.deepEqual(s.names(),['Köfte im Brot','Köfte Chili']);
  assert.ok(!supabase.reads.includes('products'),'a current answer needs no database read');
  assert.ok(!s.seen.some(t=>/Katalog wird geladen/.test(t)));
 }finally{await s.done()}
 // This visit's answer is old (the edge served it while rebuilding): the catalog comes from the database afterwards.
 const fromDb=shopClient({products:[product('fresh','Frische Köfte',790,'koefte')]});
 const old={data:copy,ageMs:120000,receivedAt:Date.now()};
 const o=await mount(h(OrderingApp,{supabase:fromDb,storefront:{storefront:copy,answer:old,next:null}}));
 try{
  assert.match(o.firstPaint,/Alte Köfte/);
  fromDb.release();await o.settle();await o.settle();
  assert.deepEqual(o.names(),['Frische Köfte']);
  assert.ok(!o.seen.some(t=>/Katalog wird geladen/.test(t)),'replaced without the loading state');
 }finally{await o.done()}
 // A refresh that fails keeps what is shown.
 const offline=shopClient({failTenant:true});
 const f=await mount(h(OrderingApp,{supabase:offline,storefront:{storefront:copy,answer:null,next:Promise.resolve(null)}}));
 try{offline.release();await f.settle();await f.settle();assert.deepEqual(f.names(),['Alte Köfte']);assert.ok(!f.text().includes('Für diese Domain'))}finally{await f.done()}
});

test('without a storefront the shop loads as before, with its loading state',async()=>{
 const supabase=shopClient();
 const s=await mount(h(OrderingApp,{supabase}));
 try{
  assert.match(s.firstPaint,/Katalog wird geladen/);
  supabase.release();await s.settle();await s.settle();
  assert.ok(supabase.reads.includes('products'));
  assert.deepEqual(s.names(),['Köfte-Menü','Köfte im Brot','Köfte Chili'],'no menu config in this stub: the menu is a plain product');
 }finally{await s.done()}
});

test('consent: a preloaded configuration needs no read; a deferred PageView goes out once, after the bootstrap',async()=>{
 const {JSDOM}=require('jsdom');
 const win=new JSDOM('<!doctype html><body></body>',{url:'https://shop.example/',pretendToBeVisual:true}).window;
 const storage=new Map();
 const env={storage:()=>({getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}),fetch:async()=>new Response('{}'),now:()=>Date.now(),randomId:()=>uuid(9),reload(){},win:()=>win};
 storage.set('koefteman.ordering.consent.v1',JSON.stringify({consentId:uuid(9),version:TRACKING.textVersion,channels:{meta:true},decidedAt:Date.now()}));
 const consent=createConsentController(env);
 const rpcs=[];
 await consent.start({rpc:async name=>{rpcs.push(name);return {data:null,error:null}}},TID,{data:TRACKING});
 assert.deepEqual(rpcs,[],'no read for a configuration that came with the storefront');
 assert.equal(consent.getState().config.enabled,true);
 assert.deepEqual(pixels.loadedPixels(win),['meta']);
 // The shop's own controller: a view's PageView before the bootstrap waits and goes out once.
 const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{value:win,configurable:true,writable:true});
 try{
  const pageViews=()=>win.fbq.queue.filter(args=>args[1]==='PageView').length;
  shopConsent.defer();
  shopConsent.track('PageView');
  assert.equal(pageViews(),0,'waits for the bootstrap');
  await shopConsent.start({rpc:async()=>({data:null,error:null})},TID,{data:TRACKING});
  assert.equal(pageViews(),1,'sent once the pixels the visitor allowed are in');
  shopConsent.track('PageView');
  assert.equal(pageViews(),2,'later views as before');
 }finally{if(previous)Object.defineProperty(globalThis,'window',previous);else delete globalThis.window;win.close()}
});
