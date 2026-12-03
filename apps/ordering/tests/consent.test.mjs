// Werbe-Tracking step 2 (docs/WERBE_TRACKING.md): the consent banner and the browser pixels of Meta and TikTok. The
// ordering Worker logs each decision through record_tracking_consent_v1 (POST /api/consent) and purges old logs in its
// cron; the shop loads a pixel only after consent, sends the five events with an event ID, and a withdrawal deletes the
// pixels' cookies and reloads. The banner offers "Alle akzeptieren" and "Nur notwendige" as equal buttons. Mocked
// Supabase, a jsdom page without network (jsdom loads no external script); the RPCs themselves are tested in
// supabase/tests/tracking_consent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadWorker} from './load-worker.mjs';
import {loadModule} from '../../admin/tests/load-module.mjs';

const worker=await loadWorker();
const consent=await loadModule('../../ordering/src/consent.ts');
const pixels=await loadModule('../../ordering/src/adPixels.ts');
const views=await loadModule('../../ordering/src/ConsentViews.tsx');
const legalViews=await loadModule('../../ordering/src/LegalViews.tsx');
const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const {JSDOM}=require('jsdom');

const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',ASSETS:{fetch:()=>new Response('asset')}};
const TENANT='22222222-2222-4222-8222-222222222222';
const CONSENT_ID='55555555-5555-4555-8555-555555555555';
const ORDER='66666666-6666-4666-8666-666666666666';
const IP='198.51.100.77';
const SHOP='https://koefteman.example';
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const DECISION={tenantId:TENANT,consentId:CONSENT_ID,marketing:{meta:true,tiktok:false},textVersion:'tc-2026-10-28',source:'shop_banner'};

async function call(body=DECISION,{headers={},reply=()=>ok({status:'recorded',action:'grant',recordedAt:'2026-10-28T12:00:00Z'}),method='POST'}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input));
  if(url.href!=='https://supabase.mock/rest/v1/rpc/record_tracking_consent_v1')throw new Error('unexpected request '+url.href);
  calls.push({headers:Object.fromEntries(new Headers(init.headers).entries()),body:JSON.parse(init.body)});
  return reply();
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const init={method,headers:{'cf-ray':'8b1c2d3e4f5a6b7c-FRA','cf-connecting-ip':IP,origin:SHOP,'content-type':'application/json',...headers}};
  if(method!=='GET')init.body=typeof body==='string'?body:JSON.stringify(body);
  const res=await worker.fetch(new Request(`${SHOP}/api/consent`,init),env);
  return {status:res.status,headers:res.headers,body:await res.json(),calls,logs};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}

// ---------- Worker: POST /api/consent ----------
test('a decision is logged through record_tracking_consent_v1 with the client address; the log line carries no address',async()=>{
 const r=await call();
 assert.equal(r.status,200);assert.deepEqual(r.body,{status:'recorded',action:'grant',recordedAt:'2026-10-28T12:00:00Z'});
 assert.equal(r.headers.get('cache-control'),'no-store');
 assert.deepEqual(r.calls[0].body,{p_tenant_id:TENANT,p_consent_id:CONSENT_ID,p_marketing:{meta:true,tiktok:false},p_text_version:'tc-2026-10-28',p_source:'shop_banner',p_client_ip:IP});
 assert.equal(r.calls[0].headers.authorization,'Bearer service-mock');
 const line=JSON.parse(r.logs.at(-1));
 assert.equal(line.route,'/api/consent');assert.equal(line.tenantId,TENANT);assert.equal(line.status,200);
 assert.ok(!r.logs.join('\n').includes(IP)&&!r.logs.join('\n').includes(CONSENT_ID),'log leaks the address or the consent ID');
});

test('refusals of the database map to 400, 404, 409 and 429; an outage is a 503',async()=>{
 const cases=[[{status:'invalid'},400,'invalid'],[{status:'disabled'},404,'disabled'],[{status:'outdated_consent'},409,'outdated_consent'],
  [{status:'rate_limited',retryAfterSeconds:90},429,'rate_limited']];
 for(const [answer,status,code] of cases){
  const r=await call(DECISION,{reply:()=>ok(answer)});
  assert.equal(r.status,status,code);assert.equal(r.body.code,code);
  if(status===429)assert.equal(r.headers.get('retry-after'),'90');
 }
 assert.equal((await call(DECISION,{reply:()=>ok({message:'down'},500)})).status,503);
 assert.equal((await call(DECISION,{reply:()=>{throw new TypeError('network')}})).status,503);
 assert.equal((await call(DECISION,{reply:()=>ok({status:'surprise'})})).status,503);
});

test('malformed decisions, other websites and other methods are refused before the database',async()=>{
 for(const body of [{...DECISION,tenantId:'x'},{...DECISION,consentId:'not-a-uuid'},{...DECISION,source:'admin_ui'},{...DECISION,textVersion:'x'.repeat(41)},
  {...DECISION,marketing:{}},{...DECISION,marketing:[true]},{...DECISION,marketing:{meta:'yes'}},{...DECISION,marketing:{pinterest:true}},'not json']){
  const r=await call(body);
  assert.equal(r.status,400,JSON.stringify(body));assert.equal(r.calls.length,0);
 }
 assert.equal((await call(DECISION,{headers:{origin:'https://evil.example'}})).status,403);
 assert.equal((await call(DECISION,{headers:{'sec-fetch-site':'cross-site'}})).status,403);
 assert.equal((await call(DECISION,{method:'GET'})).status,405);
});

test('cron: every run purges consent logs past their 3 years and order match data past 7 days, and logs the counts only',async()=>{
 const logs=[],calls=[];const original=globalThis.fetch,log=console.log,error=console.error;
 globalThis.fetch=async input=>{calls.push(String(input));
  return String(input).endsWith('/purge_tracking_consent_v1')?ok({events:7,matches:3}):ok({deleted:0,subscribers:0,accessEvents:0})};
 console.log=console.error=line=>logs.push(JSON.parse(String(line)));
 try{const pending=[];await worker.scheduled({},env,{waitUntil:p=>pending.push(p)});await Promise.all(pending)}
 finally{globalThis.fetch=original;console.log=log;console.error=error}
 assert.ok(calls.includes('https://supabase.mock/rest/v1/rpc/purge_tracking_consent_v1'));
 assert.deepEqual(logs.filter(l=>l.job==='tracking_consent_purge').map(l=>[l.outcome,l.counts]),[['ok',{events:7,matches:3}]]);
});

// ---------- consent rules ----------
const CONFIG={enabled:true,textVersion:'tc-2026-10-28',currency:'EUR',
 text:'Köfteman möchte mit deiner Einwilligung Werbe-Pixel einsetzen. Details in der Datenschutzerklärung.',
 vendors:[{provider:'meta',name:'Meta (Facebook, Instagram)',company:'Meta Platforms Ireland Ltd., Dublin, Irland',purpose:'Meta-Pixel: Erfolgsmessung.'},
  {provider:'tiktok',name:'TikTok',company:'TikTok Technology Limited, Dublin, Irland',purpose:'TikTok-Pixel: Erfolgsmessung.'}],
 channels:[{provider:'meta',pixelId:'123456789012345'},{provider:'tiktok',pixelId:'CABCDEF1234567890'}]};
const DAY=86400000;
const NOW=Date.parse('2026-10-28T12:00:00Z');
const stored=(channels,over={})=>({consentId:CONSENT_ID,version:'tc-2026-10-28',channels,decidedAt:NOW,...over});

test('the banner asks without a decision, after 12 months, for a new text version and for a vendor never decided on',()=>{
 assert.equal(consent.needsDecision({enabled:false},null,NOW),false,'no channel, no banner');
 assert.equal(consent.needsDecision(CONFIG,null,NOW),true);
 assert.equal(consent.needsDecision(CONFIG,stored({meta:true,tiktok:false}),NOW),false);
 assert.equal(consent.needsDecision(CONFIG,stored({meta:true,tiktok:false}),NOW+364*DAY),false);
 assert.equal(consent.needsDecision(CONFIG,stored({meta:true,tiktok:false}),NOW+365*DAY),true,'12 months');
 assert.equal(consent.needsDecision(CONFIG,stored({meta:true,tiktok:false},{version:'tc-2025-01-01'}),NOW),true,'new version');
 assert.equal(consent.needsDecision(CONFIG,stored({meta:true}),NOW),true,'TikTok was never decided on');
 assert.deepEqual(consent.grantedChannels(CONFIG,stored({meta:true,tiktok:false}),NOW).map(c=>c.provider),['meta']);
 assert.deepEqual(consent.grantedChannels(CONFIG,stored({meta:true}),NOW),[],'nothing loads while the decision is not current');
 assert.deepEqual(consent.grantedChannels(CONFIG,stored({meta:true,tiktok:true}),NOW+366*DAY),[],'nothing after 12 months');
 assert.deepEqual(consent.choiceForAll(CONFIG,true),{meta:true,tiktok:true});
 assert.deepEqual(consent.choiceForAll(CONFIG,false),{meta:false,tiktok:false});
});

test('the configuration is checked: only Meta and TikTok with a plausible pixel ID; anything odd means no banner',async()=>{
 const rpc=data=>({rpc:async(name,args)=>{assert.equal(name,'get_shop_tracking_config_v1');assert.deepEqual(args,{p_tenant_id:TENANT});return {data,error:null}}});
 const raw={enabled:true,textVersion:'tc-2026-10-28',text:'T',currency:'EUR',vendors:[{provider:'meta',name:'Meta',company:'C',purpose:'P'},{provider:'google_ads',name:'G'}],
  channels:[{provider:'meta',pixelId:'123456789012345'},{provider:'google_ads',pixelId:'AW-1'},{provider:'tiktok',pixelId:'<script>'}]};
 const c=await consent.loadTrackingConfig(rpc(raw),TENANT);
 assert.deepEqual(c.channels,[{provider:'meta',pixelId:'123456789012345'}]);assert.deepEqual(c.vendors.map(v=>v.provider),['meta']);
 assert.deepEqual(await consent.loadTrackingConfig(rpc({enabled:false}),TENANT),{enabled:false});
 assert.deepEqual(await consent.loadTrackingConfig(rpc({...raw,channels:[]}),TENANT),{enabled:false});
 assert.deepEqual(await consent.loadTrackingConfig(rpc({...raw,textVersion:'Bad Version'}),TENANT),{enabled:false});
 assert.deepEqual(await consent.loadTrackingConfig({rpc:async()=>({data:null,error:{message:'down'}})},TENANT),{enabled:false});
 assert.deepEqual(await consent.loadTrackingConfig({rpc:async()=>{throw new Error('down')}},TENANT),{enabled:false});
});

// ---------- the page (jsdom) ----------
function page({url=`${SHOP}/?fbclid=IwAR0abc`,config=CONFIG,storedConsent=null,post=()=>ok({status:'recorded',action:'grant'})}={}){
 const dom=new JSDOM('<!doctype html><head></head><body></body>',{url});
 const win=dom.window,store=new Map(),posts=[];let reloads=0;
 if(storedConsent)store.set('koefteman.ordering.consent.v1',JSON.stringify(storedConsent));
 const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)};
 const controller=consent.createConsentController({storage:()=>storage,now:()=>NOW,randomId:()=>CONSENT_ID,win:()=>win,reload:()=>{reloads++},
  fetch:async(input,init)=>{posts.push({url:String(input),body:JSON.parse(init.body)});return post()}});
 const supabase={from:()=>({select:()=>({eq:()=>({eq:()=>({maybeSingle:async()=>({data:{id:TENANT}})})})})}),
  rpc:async()=>({data:config,error:null})};
 const scripts=()=>[...win.document.querySelectorAll('script')].map(s=>s.src);
 return {win,store,posts,controller,supabase,scripts,reloads:()=>reloads};
}

test('before consent: no pixel script, no pixel function, no cookie, no click ID stored; events go nowhere',async()=>{
 const p=page();
 await p.controller.start(p.supabase);
 assert.equal(p.controller.getState().tenantId,TENANT);
 assert.ok(consent.needsDecision(p.controller.getState().config,p.controller.getState().stored),'the banner is due');
 assert.deepEqual(p.scripts(),[]);assert.equal(p.win.fbq,undefined);assert.equal(p.win.ttq,undefined);
 assert.equal(p.win.document.cookie,'');
 assert.deepEqual([...p.store.keys()],[],'nothing stored before a decision');
 assert.equal(pixels.trackAd('PageView',{},undefined,p.win),null);assert.equal(pixels.trackAd('Purchase',{orderId:ORDER},undefined,p.win),null);
 assert.ok(!JSON.stringify([...p.store.values()]).includes('IwAR0abc'),'fbclid not stored');
});

test('"Nur notwendige": logged as refusal, stored, no pixel and no cookie',async()=>{
 const p=page({post:()=>ok({status:'recorded',action:'deny'})});
 await p.controller.start(p.supabase);
 await p.controller.decide(consent.choiceForAll(CONFIG,false),'shop_banner',p.supabase);
 assert.deepEqual(p.posts.map(x=>[x.url,x.body]),[['/api/consent',{tenantId:TENANT,consentId:CONSENT_ID,marketing:{meta:false,tiktok:false},textVersion:'tc-2026-10-28',source:'shop_banner'}]]);
 assert.deepEqual(JSON.parse(p.store.get('koefteman.ordering.consent.v1')),{consentId:CONSENT_ID,version:'tc-2026-10-28',channels:{meta:false,tiktok:false},decidedAt:NOW});
 assert.equal(consent.needsDecision(CONFIG,p.controller.getState().stored,NOW),false);
 assert.deepEqual(p.scripts(),[]);assert.equal(p.win.fbq,undefined);assert.equal(p.win.document.cookie,'');
});

test('"Alle akzeptieren": once logged, both pixels load with a PageView; the five events carry an event ID, a purchase the order ID',async()=>{
 const p=page();
 await p.controller.start(p.supabase);
 await p.controller.decide(consent.choiceForAll(CONFIG,true),'shop_banner',p.supabase);
 assert.deepEqual(p.posts.map(x=>x.body.marketing),[{meta:true,tiktok:true}]);
 assert.deepEqual(p.scripts(),['https://connect.facebook.net/en_US/fbevents.js','https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=CABCDEF1234567890&lib=ttq']);
 const meta=()=>p.win.fbq.queue.map(args=>[...args]);
 assert.deepEqual(meta().slice(0,2),[['set','autoConfig',false,'123456789012345'],['init','123456789012345']]);
 assert.equal(p.win.fbq.disablePushState,true,'the shop reports its own views');
 const [,name,params,options]=meta()[2];
 assert.equal(name,'PageView');assert.deepEqual(params,{});assert.match(options.eventID,/^[0-9a-f-]{36}$/);
 assert.deepEqual(p.win.ttq.filter(e=>Array.isArray(e)).map(e=>e[0]),['page']);
 // ViewContent, AddToCart, InitiateCheckout and Purchase.
 const contents=[{id:'p1',quantity:2,priceCents:1250}];
 for(const event of ['ViewContent','AddToCart','InitiateCheckout'])assert.match(pixels.trackAd(event,{contents,valueCents:2500,currency:'EUR'},undefined,p.win),/^[0-9a-f-]{36}$/);
 assert.equal(pixels.trackAd('Purchase',{orderId:ORDER,contents,valueCents:2790,currency:'EUR'},undefined,p.win),ORDER);
 const purchase=meta().find(args=>args[1]==='Purchase');
 assert.deepEqual(purchase,['track','Purchase',{value:27.9,currency:'EUR',content_type:'product',content_ids:['p1'],contents:[{id:'p1',quantity:2,item_price:12.5}],num_items:2,order_id:ORDER},{eventID:ORDER}]);
 const tiktok=p.win.ttq.filter(e=>Array.isArray(e)&&e[0]==='track');
 assert.deepEqual(tiktok.map(e=>e[1]),['ViewContent','AddToCart','InitiateCheckout','CompletePayment']);
 assert.deepEqual(tiktok.at(-1),['track','CompletePayment',{value:27.9,currency:'EUR',content_type:'product',contents:[{content_id:'p1',content_type:'product',quantity:2,price:12.5}],order_id:ORDER},{event_id:ORDER}]);
 assert.ok(!JSON.stringify(meta()).includes('@'),'no customer data');
 // A second start (another component, a reload of the config) loads nothing twice.
 p.controller.apply();
 assert.equal(p.scripts().length,2);
});

// Step 3: the consent snapshot an order carries for the server purchase event (p_context.consent).
test('order consent: only while a vendor is allowed; the match data of the running pixels only, never of another vendor',async()=>{
 let p=page();
 await p.controller.start(p.supabase);
 assert.equal(p.controller.orderConsent(),null,'before a decision');
 await p.controller.decide(consent.choiceForAll(CONFIG,false),'shop_banner',p.supabase);
 assert.equal(p.controller.orderConsent(),null,'after "Nur notwendige"');
 p=page({post:()=>ok({error:'down'},503)});
 await p.controller.start(p.supabase);
 await p.controller.decide(consent.choiceForAll(CONFIG,true),'shop_banner',p.supabase);
 assert.equal(p.controller.orderConsent(),null,'a grant the log did not take');
 p=page({storedConsent:stored({meta:true,tiktok:false})});
 p.win.document.cookie='_fbp=fb.1.1700000000000.42; path=/';p.win.document.cookie='_fbc=fb.1.1700000000000.IwAR0abc; path=/';
 p.win.document.cookie='_ttp=01HTTP; path=/';p.win.document.cookie='other=1; path=/';
 await p.controller.start(p.supabase);
 assert.deepEqual(p.controller.orderConsent(),{consentId:CONSENT_ID,textVersion:'tc-2026-10-28',match:{fbp:'fb.1.1700000000000.42',fbc:'fb.1.1700000000000.IwAR0abc'}},
  'TikTok is not allowed: its cookie stays out (and was deleted)');
 p=page({url:`${SHOP}/?ttclid=E.C.P.click-1`});
 await p.controller.start(p.supabase);
 await p.controller.decide(consent.choiceForAll(CONFIG,true),'shop_banner',p.supabase);
 p.win.document.cookie='_ttp=01HTTP; path=/';p.win.document.cookie='_fbp=bad%20value<x>; path=/';
 p.win.history.replaceState(null,'','/checkout');
 assert.deepEqual(p.controller.orderConsent(),{consentId:CONSENT_ID,textVersion:'tc-2026-10-28',match:{ttp:'01HTTP',ttclid:'E.C.P.click-1'}},
  'the click ID of the arrival, kept in memory; an odd cookie value is dropped');
 assert.ok(![...p.store.values()].join('').includes('E.C.P.click-1'),'the click ID is never stored');
});

test('stored consent: start loads pixels without PageView; the view owns the first PageView once',async()=>{
 const p=page({storedConsent:stored({meta:true,tiktok:false})});
 await p.controller.start(p.supabase);
 assert.deepEqual(p.scripts(),['https://connect.facebook.net/en_US/fbevents.js']);
 assert.equal(p.win.fbq.queue.filter(args=>args[1]==='PageView').length,0,'bootstrap does not PageView');
 assert.match(pixels.trackAd('PageView',{},undefined,p.win),/^[0-9a-f-]{36}$/);
 assert.equal(p.win.fbq.queue.filter(args=>args[1]==='PageView').length,1);
 p.controller.apply();
 assert.equal(p.win.fbq.queue.filter(args=>args[1]==='PageView').length,1,'apply does not double the first view');
});

test('events fired before start wait and reach only the allowed pixel, once each, in order, with their data and event ID',async()=>{
 const p=page({storedConsent:stored({meta:true,tiktok:false})});
 p.controller.defer();
 const item={contents:[{id:'p1',quantity:1,priceCents:690}],valueCents:690,currency:'EUR'};
 p.controller.track('PageView');p.controller.track('ViewContent',item);p.controller.track('AddToCart',item);p.controller.track('InitiateCheckout',item);
 assert.equal(p.win.fbq,undefined,'nothing before the bootstrap');
 await p.controller.start(p.supabase);
 const events=()=>p.win.fbq.queue.filter(args=>args[0]==='track');
 assert.deepEqual(events().map(args=>args[1]),['PageView','ViewContent','AddToCart','InitiateCheckout']);
 assert.deepEqual(events()[2][2].content_ids,['p1']);assert.equal(events()[2][2].value,6.9);
 assert.ok(events().every(args=>args[3].eventID===CONSENT_ID));
 assert.equal(p.win.ttq,undefined,'TikTok was refused: no pixel, no event');
 p.controller.apply();
 assert.equal(events().length,4,'not replayed again');
 p.controller.track('AddToCart',item);
 assert.equal(events().length,5,'after start events go out at once');
});

test('deferred events reach no pixel when the visitor allowed none',async()=>{
 const p=page({storedConsent:stored({meta:false,tiktok:false})});
 p.controller.defer();
 p.controller.track('PageView');p.controller.track('AddToCart',{valueCents:690});
 await p.controller.start(p.supabase);
 assert.deepEqual(p.scripts(),[]);assert.equal(p.win.fbq,undefined);assert.equal(p.win.ttq,undefined);
});

test('adding a vendor mid-session: PageView only for the newly loaded pixel',async()=>{
 const p=page({storedConsent:stored({meta:true,tiktok:false})});
 await p.controller.start(p.supabase);
 assert.match(pixels.trackAd('PageView',{},undefined,p.win),/^[0-9a-f-]{36}$/);
 assert.equal(p.win.fbq.queue.filter(args=>args[1]==='PageView').length,1);
 await p.controller.decide({meta:true,tiktok:true},'shop_settings',p.supabase);
 assert.deepEqual(p.scripts(),['https://connect.facebook.net/en_US/fbevents.js','https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=CABCDEF1234567890&lib=ttq']);
 assert.equal(p.win.fbq.queue.filter(args=>args[1]==='PageView').length,1,'already-running Meta is not blasted again');
 assert.deepEqual(p.win.ttq.filter(e=>Array.isArray(e)).map(e=>e[0]),['page']);
});

test('Purchase waits for pixels: latch per provider, retry for newly loaded ones, once each per order',async()=>{
 const p=page();
 await p.controller.start(p.supabase);
 const sent=new Set();
 const send=()=>{
  const pending=pixels.loadedPixels(p.win).filter(x=>!sent.has(x));
  if(!pending.length)return;
  if(pixels.trackAd('Purchase',{orderId:ORDER,contents:[{id:'p1',quantity:1}],valueCents:1000,currency:'EUR'},undefined,p.win,pending))
   for(const x of pending)sent.add(x);
 };
 const stop=p.controller.subscribe(send);
 send();
 assert.equal(sent.size,0,'no pixel yet');
 assert.equal(p.win.fbq,undefined);
 await p.controller.decide({meta:true,tiktok:false},'shop_banner',p.supabase);
 assert.deepEqual([...sent],['meta'],'retry after grant');
 assert.equal(p.win.fbq.queue.filter(args=>args[1]==='Purchase').length,1);
 send();
 assert.equal(p.win.fbq.queue.filter(args=>args[1]==='Purchase').length,1,'Meta once');
 await p.controller.decide({meta:true,tiktok:true},'shop_settings',p.supabase);
 assert.deepEqual([...sent].sort(),['meta','tiktok'],'TikTok gets Purchase once when added later');
 assert.equal(p.win.fbq.queue.filter(args=>args[1]==='Purchase').length,1,'already-sent Meta is not blasted again');
 assert.equal(p.win.ttq.filter(e=>Array.isArray(e)&&e[0]==='track'&&e[1]==='CompletePayment').length,1);
 const purchase=p.win.fbq.queue.find(args=>args[1]==='Purchase');
 assert.equal(purchase[3].eventID,ORDER);
 stop();
});

test('only the vendor allowed loads; a grant the log did not take loads nothing and says so; an outdated text asks again',async()=>{
 const p=page();
 await p.controller.start(p.supabase);
 await p.controller.decide({meta:false,tiktok:true},'shop_settings',p.supabase);
 assert.deepEqual(p.scripts(),['https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=CABCDEF1234567890&lib=ttq']);assert.equal(p.win.fbq,undefined);
 for(const post of [()=>ok({error:'down'},503),()=>{throw new TypeError('offline')}]){
  const q=page({post});
  await q.controller.start(q.supabase);
  await q.controller.decide(consent.choiceForAll(CONFIG,true),'shop_banner',q.supabase);
  assert.deepEqual(q.scripts(),[]);assert.equal(q.store.size,0,'nothing kept');
  assert.equal(q.controller.getState().notice,consent.CONSENT_SAVE_FAILED);
  assert.ok(consent.needsDecision(CONFIG,q.controller.getState().stored,NOW),'the banner stays');
 }
 const o=page({post:()=>ok({code:'outdated_consent'},409)});
 await o.controller.start(o.supabase);
 await o.controller.decide(consent.choiceForAll(CONFIG,true),'shop_banner',o.supabase);
 assert.deepEqual(o.scripts(),[]);assert.ok(consent.needsDecision(o.controller.getState().config,o.controller.getState().stored,NOW));
});

test('withdrawal: logged, the pixels\' cookies deleted (others kept) and the page reloaded without pixel',async()=>{
 const p=page({storedConsent:stored({meta:true,tiktok:true}),post:()=>ok({status:'recorded',action:'withdraw'})});
 await p.controller.start(p.supabase);
 assert.equal(p.scripts().length,2,'consent given earlier: both pixels load');
 for(const cookie of ['_fbp=fb.1.1.1','_fbc=fb.1.1.IwAR0abc','_ttp=abc','ttcsid=1','ttcsid_CABCDEF1234567890=2','_tt_enable_cookie=1','keep=1'])p.win.document.cookie=`${cookie}; path=/`;
 p.win.document.cookie='_fbp=fb.1.2.2; path=/; domain=.koefteman.example';
 await p.controller.decide({meta:false,tiktok:false},'shop_settings',p.supabase);
 assert.deepEqual(p.posts.map(x=>[x.body.marketing,x.body.source]),[[{meta:false,tiktok:false},'shop_settings']]);
 assert.equal(p.win.document.cookie,'keep=1');
 assert.equal(p.reloads(),1);
 assert.deepEqual(JSON.parse(p.store.get('koefteman.ordering.consent.v1')).channels,{meta:false,tiktok:false});
 // The reloaded page: no pixel.
 const after=page({storedConsent:JSON.parse(p.store.get('koefteman.ordering.consent.v1'))});
 await after.controller.start(after.supabase);
 assert.deepEqual(after.scripts(),[]);assert.equal(consent.needsDecision(CONFIG,after.controller.getState().stored,NOW),false);
});

test('a withdrawal holds even when the log is unreachable; taking back one vendor keeps the other',async()=>{
 const p=page({storedConsent:stored({meta:true,tiktok:true}),post:()=>{throw new TypeError('offline')}});
 await p.controller.start(p.supabase);
 p.win.document.cookie='_ttp=abc; path=/';p.win.document.cookie='_fbp=fb; path=/';
 await p.controller.decide({meta:true,tiktok:false},'shop_settings',p.supabase);
 assert.equal(p.win.document.cookie,'_fbp=fb');assert.equal(p.reloads(),1);
 assert.deepEqual(JSON.parse(p.store.get('koefteman.ordering.consent.v1')).channels,{meta:true,tiktok:false});
});

test('a page load deletes the cookies of a vendor that is not allowed (refused, or channel off since)',async()=>{
 const p=page({storedConsent:stored({meta:false,tiktok:false})});
 p.win.document.cookie='_fbp=old; path=/';p.win.document.cookie='_gcl_au=old; path=/';p.win.document.cookie='cart=1; path=/';
 await p.controller.start(p.supabase);
 assert.equal(p.win.document.cookie,'cart=1','Meta and Google Ads cookies gone (neither allowed); own cookies untouched');
 const off=page({config:{enabled:false},storedConsent:stored({meta:true,tiktok:true})});
 off.win.document.cookie='_fbp=old; path=/';
 await off.controller.start(off.supabase);
 assert.equal(off.win.document.cookie,'');assert.deepEqual(off.scripts(),[]);
});

// ---------- banner, footer link, /cookies ----------
const render=element=>renderToStaticMarkup(element);
const noop=()=>{};
test('banner (owner design): "🍪 Cookies" with the short text, "Einstellungen" as a link, "Ablehnen" and "Akzeptieren" as equal buttons side by side',()=>{
 const html=render(h(views.ConsentBanner,{config:CONFIG,stored:null,settings:false,onDecide:noop,onSettings:noop,onClose:noop}));
 const buttons=[...html.matchAll(/<button class="([^"]+)" type="button" data-consent="([a-z]+)">([^<]+)<\/button>/g)].map(m=>[m[1],m[2],m[3]]);
 assert.deepEqual(buttons,[['consent-link','settings','Einstellungen'],['consent-button','necessary','ABLEHNEN'],['consent-button','all','AKZEPTIEREN']]);
 assert.match(html,/<div class="consent-actions"><button class="consent-button"[^>]*data-consent="necessary"[^>]*>ABLEHNEN<\/button><button class="consent-button"[^>]*data-consent="all"[^>]*>AKZEPTIEREN<\/button><\/div>/);
 assert.ok(!html.includes('<input'),'no preselection on the first layer');
 assert.match(html,/<strong id="consent-title"><span aria-hidden="true">🍪 <\/span>Cookies<\/strong> · Warenkorb und Login brauchen sie\. Werbung messen wir nur mit deinem OK\. <button class="consent-link"/);
 assert.match(html,/role="dialog" aria-modal="false"/);
 assert.ok(!html.includes('data-consent="close"'),'no way around the first decision');
});

test('settings: Notwendig always on, Marketing with a switch per vendor, nothing chosen until chosen, the current choice when reopened',()=>{
 const html=render(h(views.ConsentBanner,{config:CONFIG,stored:null,settings:true,onDecide:noop,onSettings:noop,onClose:noop}));
 assert.match(html,/data-consent-category="necessary"><div class="consent-category-head"><strong>Notwendig<\/strong><span class="consent-always">IMMER AN<\/span>/);
 assert.ok(!html.includes('data-consent-category="statistics"'),'no Statistik without Google Analytics');
 assert.match(html,/<label for="consent-category-marketing">Marketing<\/label><input id="consent-category-marketing" type="checkbox" name="consent-category-marketing"\/>/);
 const boxes=[...html.matchAll(/<input id="consent-([a-z_]+)" type="checkbox" name="consent-\1"( checked="")?\/>/g)].map(m=>[m[1],Boolean(m[2])]);
 assert.deepEqual(boxes,[['meta',false],['tiktok',false]]);
 assert.match(html,/data-consent="necessary"[^>]*>ALLE ABLEHNEN<\/button><button class="consent-button"[^>]*data-consent="all"[^>]*>ALLE AKZEPTIEREN</);
 assert.match(html,/<button class="consent-button consent-save" type="button" data-consent="save">AUSWAHL SPEICHERN<\/button>/);
 assert.match(html,/Meta Platforms Ireland Ltd\., Dublin, Irland/);
 assert.match(html,/<a href="\/datenschutz" target="_blank" rel="noopener noreferrer">Datenschutzerklärung<\/a>/);
 const reopened=render(h(views.ConsentBanner,{config:CONFIG,stored:stored({meta:true,tiktok:false}),settings:true,now:NOW,onDecide:noop,onSettings:noop,onClose:noop}));
 assert.deepEqual([...reopened.matchAll(/<input id="consent-([a-z_]+)" type="checkbox" name="consent-\1"( checked="")?\/>/g)].map(m=>[m[1],Boolean(m[2])]),[['meta',true],['tiktok',false]]);
 assert.ok(reopened.includes('data-consent="close"'),'closing keeps a current decision');
});

test('without a channel: no banner, no "Cookie-Einstellungen", the footer as before; with one: the footer link',()=>{
 const controller=consent.createConsentController({storage:()=>null,now:()=>NOW,randomId:()=>CONSENT_ID,win:()=>null,reload:noop,fetch:async()=>ok({})});
 assert.equal(render(h(views.ShopConsent,{supabase:null,controller})),'');
 assert.equal(render(h(views.CookieSettingsLink,{controller})),'');
 assert.ok(!render(h(legalViews.SiteFooter)).includes('Cookie-Einstellungen'));
 const p=page();
 return p.controller.start(p.supabase).then(()=>{
  assert.match(render(h(views.CookieSettingsLink,{controller:p.controller})),/<button class="footer-link-button" type="button">Cookie-Einstellungen<\/button>/);
  assert.match(render(h(views.ShopConsent,{supabase:p.supabase,controller:p.controller})),/data-consent-layer="banner"/);
  p.controller.openSettings();
  assert.match(render(h(views.ShopConsent,{supabase:p.supabase,controller:p.controller})),/data-consent-layer="settings"/);
 });
});

// CheckoutFlow reads shopConsent.orderConsent() at submit and puts it on p_context.consent only when non-null.
const {default:CheckoutFlow}=await loadModule('../../ordering/src/CheckoutFlow.tsx');
const CHECKOUT_TENANT={id:TENANT,name:'Köfteman',currency:'EUR',domain:'koefteman.de'};
const CHECKOUT_CART=[{id:'l1',product:{id:'koefte',name:'Köfte im Brot',image_url:null},options:[],unit_total_cents:750,quantity:2}];
const CHECKOUT_FOOD={allergens:[],additives:[],products:{koefte:{allergens:[],additives:[]}},optionItems:{}};
const CHECKOUT_PLACED={data:{orderId:ORDER,orderNumber:'7',checkoutToken:null,totalCents:1500,deliveryFeeCents:0,vatBreakdown:null},error:null};
const checkoutQuote=()=>({ok:true,orderType:'pickup',lines:[{productId:'koefte',lineTotalCents:1500,unitPriceCents:750}],subtotalCents:1500,discounts:[],discountCents:0,
 delivery:null,deliveryFeeCents:0,deliveryDiscountCents:0,totalCents:1500,vatBreakdown:null});
function checkoutSupabase(){
 const calls=[];
 const session={user:{id:'u1',email:'kunde@example.de',user_metadata:{name:'Kunde',phone:'0301234567'}}};
 return {calls,
  from(){const q={select:()=>q,eq:()=>q,order:()=>q,in:()=>q,maybeSingle:async()=>({data:null,error:null}),then:(resolve,reject)=>Promise.resolve({data:[],error:null}).then(resolve,reject)};return q},
  async rpc(name,args){calls.push([name,args]);
   if(name==='quote_cart_v1')return {data:checkoutQuote(),error:null};
   if(name==='ensure_customer_account')return {data:{id:'c1',name:'Kunde',phone:'0301234567'},error:null};
   if(name==='get_checkout_payment_methods_v1')return {data:{cash:true,stripe:false,paypal:false},error:null};
   if(name==='get_shop_tracking_config_v1')return {data:CONFIG,error:null};
   if(name==='create_public_order_secure_v2')return CHECKOUT_PLACED;
   return {data:null,error:null}},
  auth:{getSession:async()=>({data:{session}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),updateUser:async()=>({data:{user:session.user},error:null})},
  channel:()=>({on(){return this},subscribe(){return this}}),removeChannel(){}};
}
async function mountCheckout(element){
 const win=new JSDOM('<!doctype html><body></body>',{url:`${SHOP}/`,pretendToBeVisual:true}).window;
 const keys=['window','document','localStorage','sessionStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async input=>String(input).includes('/api/payment-methods')?new Response(JSON.stringify({stripe:false,paypal:false}),{status:200}):new Response('{}',{status:404});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const wait=ms=>act(()=>new Promise(resolve=>setTimeout(resolve,ms)));
 await act(async()=>{root.render(element)});await wait(0);
 const $=selector=>container.querySelector(selector);
 return {win,$,wait,
  async submit(form){await act(async()=>{form.dispatchEvent(new win.Event('submit',{bubbles:true,cancelable:true}))});await wait(0)},
  async done(){await act(async()=>root.unmount());globalThis.fetch=originalFetch;for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}
async function placeCheckoutOrder({withVendorConsent=false}={}){
 const supabase=checkoutSupabase();
 const checkout=await mountCheckout(h(CheckoutFlow,{supabase,tenant:CHECKOUT_TENANT,cart:CHECKOUT_CART,foodInfo:CHECKOUT_FOOD,onBack(){},onFinished(){}}));
 try{
  if(withVendorConsent){
   checkout.win.localStorage.setItem('koefteman.ordering.consent.v1',JSON.stringify(stored({meta:true,tiktok:false},{decidedAt:Date.now()})));
   checkout.win.document.cookie='_fbp=fb.1.1700000000000.42; path=/';
   checkout.win.document.cookie='_fbc=fb.1.1700000000000.IwAR0abc; path=/';
   await consent.shopConsent.start(supabase,TENANT);
  }
  await checkout.wait(200);
  await checkout.submit(checkout.$('form.checkout-grid'));
  await checkout.wait(0);
  const [,args]=supabase.calls.find(([n])=>n==='create_public_order_secure_v2')??[];
  return args?.p_context;
 }finally{
  await checkout.done();
  await consent.shopConsent.start({rpc:async()=>({data:{enabled:false},error:null})},TENANT);
 }
}

test('checkout: the order RPC carries the consent snapshot as p_context.consent, and only when there is one',async()=>{
 const without=await placeCheckoutOrder();
 assert.ok(without,'order placed');
 assert.deepEqual(without,{expectedTotalCents:1500});
 assert.ok(!('consent' in without),'no consent key without a current vendor grant');
 const withConsent=await placeCheckoutOrder({withVendorConsent:true});
 assert.deepEqual(withConsent,{expectedTotalCents:1500,consent:{consentId:CONSENT_ID,textVersion:'tc-2026-10-28',match:{fbp:'fb.1.1700000000000.42',fbc:'fb.1.1700000000000.IwAR0abc'}}});
});
