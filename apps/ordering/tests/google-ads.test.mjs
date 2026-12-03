// Werbe-Tracking step 4 (docs/WERBE_TRACKING.md): Google Ads conversion tracking with consent mode v2. The Google tag
// loads only after consent to Google Ads; consent mode starts with everything denied and is updated to what the visitor
// allowed; the purchase goes to Google once per order as a conversion with the final amount and the order ID as
// transaction ID; enhanced conversions only with consent and the channel's switch. Mocked Supabase, a jsdom page without
// network (jsdom loads no external script); the RPC is tested in supabase/tests/google_ads.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {loadModule} from '../../admin/tests/load-module.mjs';

const consent=await loadModule('../../ordering/src/consent.ts');
const pixels=await loadModule('../../ordering/src/adPixels.ts');
const shopStorage=await loadModule('../../ordering/src/shopStorage.ts');
const checkoutReturn=await loadModule('../../ordering/src/checkoutReturn.ts');
const {default:PaymentReturn}=await loadModule('../../ordering/src/PaymentReturn.tsx');
const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement:h}=require('react');
const {JSDOM}=require('jsdom');

const TENANT='22222222-2222-4222-8222-222222222222';
const CONSENT_ID='55555555-5555-4555-8555-555555555555';
const ORDER='66666666-6666-4666-8666-666666666666';
const SHOP='https://koefteman.example';
const NOW=Date.parse('2026-10-30T12:00:00Z');
const AD_USER='koefteman.ordering.ad-user.v1';
const sha=value=>createHash('sha256').update(value).digest('hex');
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const GOOGLE={provider:'google_ads',pixelId:'AW-123456789',conversionLabel:'AbC-dEf_12',enhancedConversions:true};
const CONFIG={enabled:true,textVersion:'tc-2026-10-30',currency:'EUR',text:'Köfteman möchte mit deiner Einwilligung Werbe-Pixel einsetzen.',
 vendors:[{provider:'meta',name:'Meta (Facebook, Instagram)',company:'Meta Platforms Ireland Ltd.',purpose:'Meta.'},
  {provider:'google_ads',name:'Google Ads',company:'Google Ireland Limited',purpose:'Google-Tag mit Consent Mode.'}],
 channels:[{provider:'meta',pixelId:'123456789012345'},GOOGLE]};
const stored=(channels,over={})=>({consentId:CONSENT_ID,version:'tc-2026-10-30',channels,decidedAt:NOW,...over});
// gtag pushes its arguments object; as plain arrays for the assertions.
const layer=win=>(win.dataLayer??[]).map(entry=>Array.from(entry));
const conversions=win=>layer(win).filter(e=>e[0]==='event'&&e[1]==='conversion');

function page({url=`${SHOP}/?gclid=Cj0KCQjw_abc`,config=CONFIG,storedConsent=null,post=()=>ok({status:'recorded',action:'grant'})}={}){
 const dom=new JSDOM('<!doctype html><head></head><body></body>',{url});
 const win=dom.window,store=new Map(),session=new Map(),posts=[];let reloads=0;
 if(storedConsent)store.set('koefteman.ordering.consent.v1',JSON.stringify(storedConsent));
 const storage=map=>({getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)});
 const controller=consent.createConsentController({storage:()=>storage(store),session:()=>storage(session),now:()=>NOW,randomId:()=>CONSENT_ID,win:()=>win,
  reload:()=>{reloads++},fetch:async(input,init)=>{posts.push({url:String(input),body:JSON.parse(init.body)});return post()}});
 const supabase={from:()=>({select:()=>({eq:()=>({eq:()=>({maybeSingle:async()=>({data:{id:TENANT}})})})})}),rpc:async()=>({data:config,error:null})};
 const scripts=()=>[...win.document.querySelectorAll('script')].map(s=>s.src);
 return {win,store,session,storage,posts,controller,supabase,scripts,reloads:()=>reloads};
}

test('configuration: Google Ads with conversion ID, label and enhanced conversions; an unusable one is dropped',async()=>{
 const rpc=data=>({rpc:async()=>({data,error:null})});
 const raw={...CONFIG,channels:[{provider:'meta',pixelId:'123456789012345'},{...GOOGLE,enhancedConversions:'yes'}]};
 const c=await consent.loadTrackingConfig(rpc(raw),TENANT);
 assert.deepEqual(c.channels,[{provider:'meta',pixelId:'123456789012345'},{...GOOGLE,enhancedConversions:false}],'only true switches enhanced conversions on');
 assert.deepEqual(c.vendors.map(v=>v.provider),['meta','google_ads']);
 for(const bad of [{...GOOGLE,pixelId:'123456789'},{...GOOGLE,pixelId:'AW-1'},{...GOOGLE,conversionLabel:undefined},{...GOOGLE,conversionLabel:'a/b"c'}]){
  const only=await consent.loadTrackingConfig(rpc({...CONFIG,channels:[bad]}),TENANT);
  assert.deepEqual(only,{enabled:false},JSON.stringify(bad));
 }
});

test('before consent: no Google tag, no gtag, no dataLayer, no _gcl cookie, no gclid stored; a purchase goes nowhere',async()=>{
 const p=page();
 await p.controller.start(p.supabase);
 assert.ok(consent.needsDecision(p.controller.getState().config,p.controller.getState().stored),'the banner is due');
 assert.deepEqual(p.scripts(),[]);assert.equal(p.win.gtag,undefined);assert.equal(p.win.dataLayer,undefined);
 assert.equal(p.win.document.cookie,'');assert.deepEqual([...p.store.keys()],[]);assert.deepEqual([...p.session.keys()],[]);
 assert.equal(pixels.trackAd('Purchase',{orderId:ORDER,valueCents:1550,currency:'EUR'},undefined,p.win),null);
 // Google refused, Meta allowed: Meta loads, Google does not.
 await p.controller.decide({meta:true,google_ads:false},'shop_banner',p.supabase);
 assert.deepEqual(p.posts.map(x=>x.body.marketing),[{meta:true,google_ads:false}]);
 assert.deepEqual(p.scripts(),['https://connect.facebook.net/en_US/fbevents.js']);
 assert.equal(p.win.gtag,undefined);assert.equal(p.win.dataLayer,undefined);
 pixels.trackAd('Purchase',{orderId:ORDER,valueCents:1550,currency:'EUR'},undefined,p.win);
 assert.equal(p.win.dataLayer,undefined,'no conversion without consent to Google');
 assert.ok(!JSON.stringify([...p.store.values(),...p.session.values()]).includes('Cj0KCQjw_abc'),'gclid not stored');
});

test('consent to Google Ads: the tag loads with consent mode v2 denied by default, then granted for ads measurement only; no page view',async()=>{
 const p=page();
 await p.controller.start(p.supabase);
 await p.controller.decide({meta:false,google_ads:true},'shop_banner',p.supabase);
 assert.deepEqual(p.posts.map(x=>x.body.marketing),[{meta:false,google_ads:true}]);
 assert.deepEqual(p.scripts(),['https://www.googletagmanager.com/gtag/js?id=AW-123456789']);
 assert.equal(p.win.fbq,undefined);
 const entries=layer(p.win);
 assert.deepEqual(entries[0],['consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied'}],'default first');
 assert.equal(entries[1][0],'js');
 assert.deepEqual(entries[2],['consent','update',{ad_storage:'granted',ad_user_data:'granted'}],'personalization and analytics stay denied');
 assert.deepEqual(entries[3],['config','AW-123456789',{send_page_view:false,allow_ad_personalization_signals:false,allow_enhanced_conversions:true}]);
 assert.equal(entries.length,4);
 // The other shop events never reach Google.
 for(const name of ['PageView','ViewContent','AddToCart','InitiateCheckout'])pixels.trackAd(name,{contents:[{id:'p1',quantity:1,priceCents:750}],valueCents:750,currency:'EUR'},undefined,p.win);
 assert.equal(layer(p.win).length,4,'only the purchase goes to Google');
 // A stored decision on the next page loads the tag again, without any event.
 const next=page({storedConsent:stored({meta:false,google_ads:true})});
 await next.controller.start(next.supabase);
 assert.deepEqual(next.scripts(),['https://www.googletagmanager.com/gtag/js?id=AW-123456789']);
 assert.equal(layer(next.win).filter(e=>e[0]==='event').length,0);
});

test('purchase: one conversion with the final amount, currency and the order ID as transaction ID; enhanced conversions only with the switch',async()=>{
 const p=page({storedConsent:stored({meta:true,google_ads:true})});
 await p.controller.start(p.supabase);
 const user={emailHash:sha('kunde@example.de'),phoneHash:sha('+49301234567')};
 assert.equal(pixels.trackAd('Purchase',{orderId:ORDER,contents:[{id:'p1',quantity:2}],valueCents:1550,currency:'EUR',user},undefined,p.win),ORDER);
 const entries=layer(p.win).slice(4);
 assert.deepEqual(entries,[
  ['event','conversion',{send_to:'AW-123456789/AbC-dEf_12',value:15.5,currency:'EUR',transaction_id:ORDER,
   user_data:{sha256_email_address:user.emailHash,sha256_phone_number:user.phoneHash}}]]);
 assert.deepEqual(p.win.fbq.queue.find(a=>a[1]==='Purchase')[3],{eventID:ORDER},'Meta gets its Purchase as before');
 // Only well-formed hashes; none at all without the channel's switch.
 const odd=page({config:{...CONFIG,channels:[{...GOOGLE,enhancedConversions:true}]},storedConsent:stored({google_ads:true})});
 await odd.controller.start(odd.supabase);
 pixels.trackAd('Purchase',{orderId:ORDER,valueCents:900,currency:'EUR',user:{emailHash:'kunde@example.de',phoneHash:user.phoneHash}},undefined,odd.win);
 assert.deepEqual(conversions(odd.win)[0][2].user_data,{sha256_phone_number:user.phoneHash},'a plain value is never sent');
 const off=page({config:{...CONFIG,channels:[{...GOOGLE,enhancedConversions:false}]},storedConsent:stored({google_ads:true})});
 await off.controller.start(off.supabase);
 assert.deepEqual(layer(off.win)[3],['config','AW-123456789',{send_page_view:false,allow_ad_personalization_signals:false}]);
 pixels.trackAd('Purchase',{orderId:ORDER,valueCents:900,currency:'EUR',user},undefined,off.win);
 assert.equal(layer(off.win).filter(e=>e[0]==='set').length,0,'no user data with enhanced conversions off');
 assert.deepEqual(conversions(off.win),[['event','conversion',{send_to:'AW-123456789/AbC-dEf_12',value:9,currency:'EUR',transaction_id:ORDER}]]);
});

test('enhanced conversions: hashes normalized as Google asks, kept for an online order only with consent and the switch',async()=>{
 assert.equal(pixels.normalizeAdEmail('  Max.Muster@GMail.com '),'maxmuster@gmail.com');
 assert.equal(pixels.normalizeAdEmail('max.muster@example.de'),'max.muster@example.de');
 assert.equal(pixels.normalizeAdEmail('kein-at'),null);
 assert.equal(pixels.normalizeAdPhone('030 1234567'),'+49301234567');
 assert.equal(pixels.normalizeAdPhone('+49 (30) 123-4567'),'+49301234567');
 assert.equal(pixels.normalizeAdPhone('0049 30 1234567'),'+49301234567');
 assert.equal(pixels.normalizeAdPhone('123'),null);
 assert.deepEqual(await pixels.adUserHashes('Kunde@Example.de','030 1234567'),{emailHash:sha('kunde@example.de'),phoneHash:sha('+49301234567')});
 assert.deepEqual(await pixels.adUserHashes('','12'),{});

 const granted=page({storedConsent:stored({meta:false,google_ads:true})});
 await granted.controller.start(granted.supabase);
 assert.equal(granted.controller.enhancedConversions(),true);
 await granted.controller.keepAdUser(ORDER,'Kunde@Example.de','030 1234567');
 const kept=JSON.parse(granted.session.get(AD_USER));
 assert.deepEqual({...kept,savedAt:0},{orderId:ORDER,emailHash:sha('kunde@example.de'),phoneHash:sha('+49301234567'),savedAt:0});
 assert.ok(!granted.session.get(AD_USER).includes('Kunde')&&!granted.session.get(AD_USER).includes('1234567"'),'never the values');
 assert.deepEqual(shopStorage.readAdUser(granted.storage(granted.session),ORDER,NOW),{emailHash:sha('kunde@example.de'),phoneHash:sha('+49301234567')});
 assert.equal(shopStorage.readAdUser(granted.storage(granted.session),'77777777-7777-4777-8777-777777777777',NOW),null,'another order');
 assert.equal(shopStorage.readAdUser(granted.storage(granted.session),ORDER,NOW+24*3600000),null,'at most 24 hours');
 for(const [label,p] of [['Google refused',page({storedConsent:stored({meta:true,google_ads:false})})],
  ['switch off',page({config:{...CONFIG,channels:[{...GOOGLE,enhancedConversions:false}]},storedConsent:stored({google_ads:true})})],
  ['no decision',page()]]){
  await p.controller.start(p.supabase);
  assert.equal(p.controller.enhancedConversions(),false,label);
  await p.controller.keepAdUser(ORDER,'kunde@example.de','030 1234567');
  assert.deepEqual([...p.session.keys()],[],label);
 }
});

test('withdrawal of Google Ads: consent mode denied at once, _gcl cookies and kept hashes deleted, page reloaded without the tag',async()=>{
 const p=page({storedConsent:stored({meta:true,google_ads:true})});
 await p.controller.start(p.supabase);
 p.win.document.cookie='_gcl_au=1.1.123; path=/';p.win.document.cookie='_gcl_aw=GCL.1.abc; path=/';p.win.document.cookie='_fbp=fb; path=/';
 await p.controller.keepAdUser(ORDER,'kunde@example.de','030 1234567');
 assert.ok(p.session.has(AD_USER));
 await p.controller.decide({meta:true,google_ads:false},'shop_settings',p.supabase);
 assert.deepEqual(layer(p.win).at(-1),['consent','update',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied'}]);
 assert.equal(p.win.document.cookie,'_fbp=fb');assert.equal(p.reloads(),1);assert.ok(!p.session.has(AD_USER));
 const after=page({storedConsent:JSON.parse(p.store.get('koefteman.ordering.consent.v1'))});
 after.session.set(AD_USER,'left over');
 await after.controller.start(after.supabase);
 assert.deepEqual(after.scripts(),['https://connect.facebook.net/en_US/fbevents.js']);assert.equal(after.win.gtag,undefined);
 assert.ok(!after.session.has(AD_USER),'a page without consent to Google deletes kept hashes');
});

// The confirmation page after an online payment (PaymentReturn) with the shop's consent singleton, rendered in jsdom.
async function mount(element,win){
 const keys=['window','document','localStorage','sessionStorage','navigator','HTMLElement','Node','IS_REACT_ACT_ENVIRONMENT'];
 const saved=Object.fromEntries(keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
 for(const key of keys)Object.defineProperty(globalThis,key,{value:key==='IS_REACT_ACT_ENVIRONMENT'?true:win[key],configurable:true,writable:true});
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const container=win.document.createElement('div');win.document.body.appendChild(container);
 const root=createRoot(container);
 const wait=ms=>act(()=>new Promise(resolve=>setTimeout(resolve,ms)));
 await act(async()=>{root.render(element)});await wait(0);
 return {wait,async done(){await act(async()=>root.unmount());for(const [key,desc] of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}win.close()}};
}

test('confirmation page: the conversion goes to Google once per order, with the final amount and the kept hashes, which are then deleted',async()=>{
 const win=new JSDOM('<!doctype html><head></head><body></body>',{url:`${SHOP}/?payment=success&order=${ORDER}`,pretendToBeVisual:true}).window;
 win.localStorage.setItem('koefteman.ordering.consent.v1',JSON.stringify(stored({meta:true,google_ads:true},{decidedAt:Date.now()})));
 checkoutReturn.saveCheckoutReturn(win.sessionStorage,ORDER,TENANT,'a'.repeat(64));
 shopStorage.saveAdUser(win.sessionStorage,ORDER,{emailHash:sha('kunde@example.de'),phoneHash:sha('+49301234567')});
 const supabase={rpc:async name=>name==='get_shop_tracking_config_v1'?{data:CONFIG,error:null}
  :{data:{orderNumber:'48213',status:'new',paymentStatus:'paid',paymentMethod:'stripe',orderType:'pickup',totalCents:1550,currency:'EUR',
   estimatedReadyAt:null,items:[{name:'Köfte',quantity:2,lineTotalCents:1200}],deliveryFeeCents:350},error:null}};
 const keys=['window','document','localStorage','sessionStorage'];const saved=Object.fromEntries(keys.map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 for(const k of keys)Object.defineProperty(globalThis,k,{value:win[k],configurable:true,writable:true});
 try{await consent.shopConsent.start(supabase,TENANT)}finally{for(const [k,d] of Object.entries(saved)){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k]}}
 const view=await mount(h(PaymentReturn,{supabase,tenant:{id:TENANT,name:'Köfteman',currency:'EUR'},orderId:ORDER,kind:'success',
  adContents:[{id:'p1',quantity:2}],onClearCart(){},onBackToCart(){},onDone(){}}),win);
 try{
  await view.wait(0);
  assert.deepEqual(conversions(win),[['event','conversion',{send_to:'AW-123456789/AbC-dEf_12',value:15.5,currency:'EUR',transaction_id:ORDER,
   user_data:{sha256_email_address:sha('kunde@example.de'),sha256_phone_number:sha('+49301234567')}}]]);
  assert.equal(win.sessionStorage.getItem(AD_USER),null,'hashes deleted once sent');
  assert.equal(win.fbq.queue.filter(a=>a[1]==='Purchase').length,1);
  // Later consent changes notify the page again: Google still counts the order once.
  const {act}=require('react');
  await act(async()=>{consent.shopConsent.openSettings();consent.shopConsent.closeSettings()});await view.wait(0);
  assert.equal(conversions(win).length,1,'once per order');
 }finally{
  await view.done();
  await consent.shopConsent.start({rpc:async()=>({data:{enabled:false},error:null})},TENANT);
 }
});
