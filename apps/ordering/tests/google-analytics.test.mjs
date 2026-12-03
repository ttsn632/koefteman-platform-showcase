// Werbe-Tracking step 5 (docs/WERBE_TRACKING.md): Google Analytics 4 in the banner category "Statistik", and the owner's
// banner design (small card, "Ablehnen" and "Akzeptieren" equal, the menu stays usable). Nothing of a tracker before
// consent, in both shop designs; GA4 loads only after a grant for it, with consent mode v2 denied by default and only
// analytics_storage granted; a denial loads nothing; a withdrawal logs, deletes _ga cookies and reloads. Mocked
// Supabase, a jsdom page without network (jsdom loads no external script); the RPCs are tested in
// supabase/tests/google_analytics.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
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
const {renderToStaticMarkup:render}=require('react-dom/server');
const {JSDOM}=require('jsdom');

const TENANT='22222222-2222-4222-8222-222222222222';
const CONSENT_ID='55555555-5555-4555-8555-555555555555';
const ORDER='66666666-6666-4666-8666-666666666666';
const SHOP='https://koefteman.example';
const NOW=Date.parse('2026-11-04T12:00:00Z');
const VERSION='tc-2026-11-04';
const SUMMARY='Warenkorb und Login brauchen sie. Werbung messen wir nur mit deinem OK.';
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const GA={provider:'google_analytics',pixelId:'G-ABC123DEF4'};
const ADS={provider:'google_ads',pixelId:'AW-123456789',conversionLabel:'AbC-dEf_12',enhancedConversions:false};
const RAW={enabled:true,textVersion:VERSION,summary:SUMMARY,currency:'EUR',text:'Köfteman möchte mit deiner Einwilligung die Pixel und Tags der unten genannten Anbieter einsetzen. Details in der Datenschutzerklärung.',
 vendors:[{provider:'meta',name:'Meta (Facebook, Instagram)',company:'Meta Platforms Ireland Ltd., Dublin, Irland',purpose:'Meta-Pixel.',category:'marketing'},
  {provider:'google_ads',name:'Google Ads',company:'Google Ireland Limited, Dublin, Irland',purpose:'Kauf-Conversion.',category:'marketing'},
  {provider:'google_analytics',name:'Google Analytics',company:'Google Ireland Limited, Dublin, Irland',purpose:'Statistik.',category:'statistics'}],
 channels:[{provider:'meta',pixelId:'123456789012345'},ADS,GA]};
const TRACKER_HOSTS=/facebook\.net|facebook\.com|tiktok\.com|googletagmanager\.com|google-analytics\.com|doubleclick\.net|googleadservices\.com/;
const stored=(channels,over={})=>({consentId:CONSENT_ID,version:VERSION,channels,decidedAt:NOW,...over});
const layer=win=>(win.dataLayer??[]).map(entry=>Array.from(entry));

function page({theme=null,config=RAW,storedConsent=null,post=()=>ok({status:'recorded',action:'grant'})}={}){
 const dom=new JSDOM('<!doctype html><head></head><body><main class="menu"><button class="add">+</button></main></body>',{url:`${SHOP}/?gclid=Cj0KCQjw_abc&fbclid=IwAR0abc`});
 const win=dom.window,store=new Map(),session=new Map(),posts=[],requests=[];let reloads=0;
 if(theme)win.document.documentElement.dataset.shopTheme=theme;
 if(storedConsent)store.set('koefteman.ordering.consent.v1',JSON.stringify(storedConsent));
 const storage=map=>({getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)});
 const controller=consent.createConsentController({storage:()=>storage(store),session:()=>storage(session),now:()=>NOW,randomId:()=>CONSENT_ID,win:()=>win,
  reload:()=>{reloads++},fetch:async(input,init)=>{requests.push(String(input));posts.push({url:String(input),body:JSON.parse(init.body)});return post()}});
 const supabase={from:()=>({select:()=>({eq:()=>({eq:()=>({maybeSingle:async()=>({data:{id:TENANT}})})})})}),rpc:async()=>({data:config,error:null})};
 const scripts=()=>[...win.document.querySelectorAll('script')].map(s=>s.src);
 return {win,store,session,posts,requests,controller,supabase,scripts,reloads:()=>reloads};
}

test('configuration: Google Analytics with its measurement ID in the category Statistik, the short text; an unusable ID is dropped',async()=>{
 const rpc=data=>({rpc:async()=>({data,error:null})});
 const c=await consent.loadTrackingConfig(rpc(RAW),TENANT);
 assert.deepEqual(c.channels.at(-1),GA);
 assert.deepEqual(c.vendors.map(v=>[v.provider,v.category]),[['meta','marketing'],['google_ads','marketing'],['google_analytics','statistics']]);
 assert.equal(c.summary,SUMMARY);
 for(const pixelId of ['g-abc123def4','UA-12345-1','G-','AW-123456789','G-ABC"<x>']){
  assert.deepEqual(await consent.loadTrackingConfig(rpc({...RAW,channels:[{...GA,pixelId}]}),TENANT),{enabled:false},pixelId);
 }
 assert.equal((await consent.loadTrackingConfig(rpc({...RAW,summary:undefined}),TENANT)).summary,SUMMARY,'the owner wording as fallback');
});

test('before consent, in both shop designs: no tracker script, no gtag/fbq, no cookie, no request to a tracker host, nothing stored',async()=>{
 for(const theme of [null,'mint']){
  const p=page({theme});
  await p.controller.start(p.supabase);
  for(const name of ['PageView','ViewContent','AddToCart','InitiateCheckout','Purchase'])
   assert.equal(pixels.trackAd(name,{orderId:ORDER,contents:[{id:'p1',quantity:1,priceCents:750}],valueCents:750,currency:'EUR'},undefined,p.win),null);
  assert.deepEqual(p.scripts(),[],theme);
  assert.equal(p.win.gtag,undefined);assert.equal(p.win.dataLayer,undefined);assert.equal(p.win.fbq,undefined);assert.equal(p.win.ttq,undefined);
  assert.equal(p.win.document.cookie,'',theme);
  assert.deepEqual(p.requests,[],'no request at all before a decision');
  assert.ok(!JSON.stringify([...p.store.entries(),...p.session.entries()]).match(/gclid|fbclid|Cj0KCQjw|IwAR0abc/),'click IDs stored');
  assert.equal(consent.needsDecision(p.controller.getState().config,p.controller.getState().stored,NOW),true,'the banner asks');
 }
});

test('"Ablehnen" loads nothing: logged as a refusal, no script, no gtag, no cookie',async()=>{
 const p=page({post:()=>ok({status:'recorded',action:'deny'})});
 await p.controller.start(p.supabase);
 await p.controller.decide(consent.choiceForAll(p.controller.getState().config,false),'shop_banner',p.supabase);
 assert.deepEqual(p.posts.map(x=>x.body),[{tenantId:TENANT,consentId:CONSENT_ID,marketing:{meta:false,google_ads:false,google_analytics:false},textVersion:VERSION,source:'shop_banner'}]);
 assert.deepEqual(p.scripts(),[]);assert.equal(p.win.gtag,undefined);assert.equal(p.win.document.cookie,'');
 assert.ok(p.requests.every(url=>!TRACKER_HOSTS.test(url)));
 assert.equal(consent.needsDecision(p.controller.getState().config,p.controller.getState().stored,NOW),false,'decided');
});

test('Statistik only: gtag.js with the measurement ID, consent mode denied first, then only analytics_storage; GA4 events to the G- ID only',async()=>{
 const p=page();
 await p.controller.start(p.supabase);
 await p.controller.decide({meta:false,google_ads:false,google_analytics:true},'shop_settings',p.supabase);
 assert.deepEqual(p.scripts(),['https://www.googletagmanager.com/gtag/js?id=G-ABC123DEF4']);
 assert.equal(p.win.fbq,undefined,'no Meta');
 const entries=layer(p.win);
 assert.deepEqual(entries[0],['consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied'}],'denied before anything');
 assert.equal(entries[1][0],'js');
 assert.deepEqual(entries[2],['consent','update',{analytics_storage:'granted'}],'ads stay denied');
 assert.deepEqual(entries[3],['config','G-ABC123DEF4',{send_page_view:false,allow_google_signals:false,allow_ad_personalization_signals:false}]);
 // decide sends one PageView to the newly loaded tag.
 assert.deepEqual(entries[4].slice(0,2),['event','page_view']);assert.equal(entries[4][2].send_to,'G-ABC123DEF4');
 pixels.trackAd('ViewContent',{contents:[{id:'p1',quantity:1,priceCents:750}],valueCents:750,currency:'EUR'},'e-1',p.win);
 pixels.trackAd('AddToCart',{contents:[{id:'p1',quantity:1,priceCents:750}],valueCents:750,currency:'EUR'},'e-2',p.win);
 pixels.trackAd('InitiateCheckout',{contents:[{id:'p1',quantity:2}],valueCents:1500,currency:'EUR'},'e-3',p.win);
 assert.equal(pixels.trackAd('Purchase',{orderId:ORDER,contents:[{id:'p1',quantity:2,priceCents:750}],valueCents:1550,currency:'EUR'},undefined,p.win),ORDER);
 assert.deepEqual(layer(p.win).slice(5),[
  ['event','view_item',{send_to:'G-ABC123DEF4',event_id:'e-1',value:7.5,currency:'EUR',items:[{item_id:'p1',quantity:1,price:7.5}]}],
  ['event','add_to_cart',{send_to:'G-ABC123DEF4',event_id:'e-2',value:7.5,currency:'EUR',items:[{item_id:'p1',quantity:1,price:7.5}]}],
  ['event','begin_checkout',{send_to:'G-ABC123DEF4',event_id:'e-3',value:15,currency:'EUR',items:[{item_id:'p1',quantity:2}]}],
  ['event','purchase',{send_to:'G-ABC123DEF4',event_id:ORDER,value:15.5,currency:'EUR',items:[{item_id:'p1',quantity:2,price:7.5}],transaction_id:ORDER}]]);
 assert.equal(layer(p.win).filter(e=>e[1]==='conversion').length,0,'no Google Ads conversion without consent to it');
});

test('Statistik and Google Ads together: one tag, both purposes granted; GA events never reach the Ads tag, the conversion only the Ads tag',async()=>{
 const p=page({storedConsent:stored({meta:false,google_ads:true,google_analytics:true})});
 await p.controller.start(p.supabase);
 assert.deepEqual(p.scripts(),['https://www.googletagmanager.com/gtag/js?id=AW-123456789'],'gtag.js once');
 const updates=layer(p.win).filter(e=>e[0]==='consent').map(e=>e.slice(1));
 assert.deepEqual(updates,[['default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied'}],
  ['update',{ad_storage:'granted',ad_user_data:'granted'}],['update',{analytics_storage:'granted'}]]);
 const before=layer(p.win).length;
 pixels.trackAd('PageView',{},'pv-1',p.win);
 pixels.trackAd('Purchase',{orderId:ORDER,valueCents:900,currency:'EUR'},undefined,p.win);
 const sent=layer(p.win).slice(before).map(e=>[e[1],e[2].send_to]);
 assert.deepEqual(sent,[['page_view','G-ABC123DEF4'],['conversion','AW-123456789/AbC-dEf_12'],['purchase','G-ABC123DEF4']]);
});

test('enhanced conversions with Google Analytics on the same tag: the hashes go only with the Ads conversion, never page-wide or to GA4',async()=>{
 const config={...RAW,channels:[{provider:'meta',pixelId:'123456789012345'},{...ADS,enhancedConversions:true},GA]};
 const p=page({config,storedConsent:stored({meta:false,google_ads:true,google_analytics:true})});
 await p.controller.start(p.supabase);
 const user={emailHash:'a'.repeat(64),phoneHash:'b'.repeat(64)};
 const before=layer(p.win).length;
 pixels.trackAd('Purchase',{orderId:ORDER,valueCents:900,currency:'EUR',user},undefined,p.win);
 pixels.trackAd('PageView',{},'pv-2',p.win);
 const sent=layer(p.win).slice(before);
 assert.equal(sent.filter(e=>e[0]==='set').length,0,'nothing set for every tag on the page');
 assert.deepEqual(sent.find(e=>e[1]==='conversion')[2],{send_to:'AW-123456789/AbC-dEf_12',value:9,currency:'EUR',transaction_id:ORDER,
  user_data:{sha256_email_address:user.emailHash,sha256_phone_number:user.phoneHash}});
 for(const e of sent.filter(e=>e[2]?.send_to==='G-ABC123DEF4'))assert.ok(!JSON.stringify(e).includes(user.emailHash)&&!('user_data' in e[2]),JSON.stringify(e));
 assert.deepEqual(sent.map(e=>[e[1],e[2].send_to]),[['conversion','AW-123456789/AbC-dEf_12'],['purchase','G-ABC123DEF4'],['page_view','G-ABC123DEF4']]);
});

test('withdrawal: logged as withdraw, consent mode denied, _ga cookies deleted on host and parent domain (others kept), reload without tag',async()=>{
 const p=page({storedConsent:stored({meta:false,google_ads:false,google_analytics:true}),post:()=>ok({status:'recorded',action:'withdraw'})});
 await p.controller.start(p.supabase);
 assert.equal(p.scripts().length,1);
 for(const cookie of ['_ga=GA1.1.1.1','_ga_ABC123DEF4=GS1.1.1','keep=1'])p.win.document.cookie=`${cookie}; path=/`;
 p.win.document.cookie='_ga=GA1.1.2.2; path=/; domain=.koefteman.example';
 await p.controller.decide({meta:false,google_ads:false,google_analytics:false},'shop_settings',p.supabase);
 assert.deepEqual(p.posts.map(x=>[x.body.marketing,x.body.source]),[[{meta:false,google_ads:false,google_analytics:false},'shop_settings']]);
 assert.deepEqual(layer(p.win).filter(e=>e[0]==='consent').at(-1),['consent','update',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied'}]);
 assert.equal(p.win.document.cookie,'keep=1');
 assert.equal(p.reloads(),1);
 const after=page({storedConsent:JSON.parse(p.store.get('koefteman.ordering.consent.v1'))});
 await after.controller.start(after.supabase);
 assert.deepEqual(after.scripts(),[]);assert.equal(after.win.gtag,undefined);
 // A page whose decision does not allow Google Analytics deletes leftover _ga cookies too.
 after.win.document.cookie='_ga=GA1.1.3.3; path=/';after.controller.apply();
 assert.equal(after.win.document.cookie,'');
});

test('banner (owner design): small first layer with the short text, "Ablehnen" and "Akzeptieren" one equal button; settings Notwendig, Statistik, Marketing',()=>{
 const config={...RAW,channels:RAW.channels};
 const banner=render(h(views.ConsentBanner,{config,stored:null,settings:false,onDecide:()=>{},onSettings:()=>{},onClose:()=>{}}));
 assert.match(banner,new RegExp(`🍪 </span>Cookies</strong> · ${SUMMARY.replace(/\./g,'\\.')} <button class="consent-link" type="button" data-consent="settings">Einstellungen</button>`));
 const pair=[...banner.matchAll(/<button class="([^"]+)" type="button" data-consent="(necessary|all)">([^<]+)<\/button>/g)].map(m=>[m[1],m[2],m[3]]);
 assert.deepEqual(pair,[['consent-button','necessary','ABLEHNEN'],['consent-button','all','AKZEPTIEREN']],'same element, same class, nothing inline');
 assert.ok(!/style=/.test(banner),'no inline style can make one button stronger');
 const settings=render(h(views.ConsentBanner,{config,stored:null,settings:true,onDecide:()=>{},onSettings:()=>{},onClose:()=>{}}));
 assert.deepEqual([...settings.matchAll(/data-consent-category="([a-z]+)"/g)].map(m=>m[1]),['necessary','statistics','marketing']);
 assert.match(settings,/<label for="consent-category-statistics">Statistik<\/label><input id="consent-category-statistics" type="checkbox" name="consent-category-statistics"\/>/);
 assert.match(settings,/<label for="consent-category-marketing">Marketing<\/label><input id="consent-category-marketing" type="checkbox" name="consent-category-marketing"\/>/);
 assert.ok(!settings.includes('checked=""'),'nothing preselected');
 // Marketing per vendor, each switch named by its vendor and toggled by a click on the name; Statistik with one vendor
 // is its category switch.
 const dom=new JSDOM(`<!doctype html><body>${settings}</body>`);
 const doc=dom.window.document;
 const vendorBoxes=[...doc.querySelectorAll('.consent-vendor input[type=checkbox]')];
 assert.deepEqual(vendorBoxes.map(input=>[input.id,[...input.labels].map(l=>l.textContent.split(' Anbieter')[0]).join()]),
  [['consent-meta','Meta (Facebook, Instagram) Meta-Pixel.'],['consent-google_ads','Google Ads Kauf-Conversion.']]);
 assert.equal(doc.querySelector('[data-consent-category=statistics] .consent-vendor input'),null);
 doc.querySelector('label[for=consent-meta]').click();
 assert.deepEqual(vendorBoxes.map(input=>input.checked),[true,false],'a click on the vendor name toggles its switch');
 const pair2=[...settings.matchAll(/<button class="([^"]+)" type="button" data-consent="(necessary|all)">([^<]+)<\/button>/g)].map(m=>[m[1],m[3]]);
 assert.deepEqual(pair2,[['consent-button','ALLE ABLEHNEN'],['consent-button','ALLE AKZEPTIEREN']]);
});

// The shop's stylesheets in the order main.tsx loads them (consent.css and the Mint theme among them).
const SHOP_CSS=['legal.css','styles.css','preparation-note.css','customer-account.css','food-info.css','loyalty.css','address-autocomplete.css','vat.css',
 'receipt.css','../../../packages/shop-ui/src/options.css','../../../packages/shop-ui/src/menu-dialog.css','menu.css','coupon.css','offers.css','newsletter.css','consent.css','product-video.css','shop-v2.css','../../../packages/shop-ui/src/menu-card.css','themes/mint.css']
 .map(file=>readFileSync(new URL(`../src/${file}`,import.meta.url),'utf8')).join('\n');
const BUTTON_STYLE=['font-family','font-size','font-weight','letter-spacing','text-transform','width','min-height','height','padding-top','padding-right',
 'padding-bottom','padding-left','border-top-width','border-top-style','border-top-color','border-radius','background-color','background','color','display'];

test('the card does not block the menu and both buttons have equal size and weight, in the Köfteman and the Mint design',()=>{
 for(const settings of [false,true]){
  const html=render(h(views.ConsentBanner,{config:RAW,stored:null,settings,onDecide:()=>{},onSettings:()=>{},onClose:()=>{}}));
  for(const theme of [null,'mint']){
   const label=`${theme??'koefteman'} ${settings?'settings':'banner'}`;
   const dom=new JSDOM(`<!doctype html><html><head><style>${SHOP_CSS}</style></head><body><main class="menu"><button id="add">+</button></main>${html}</body></html>`,{pretendToBeVisual:true});
   const win=dom.window,doc=win.document;
   if(theme)doc.documentElement.dataset.shopTheme=theme;
   const style=el=>win.getComputedStyle(el);
   const [reject,accept]=['necessary','all'].map(k=>doc.querySelector(`[data-consent=${k}]`));
   assert.ok(reject.classList.contains('consent-button')&&accept.classList.contains('consent-button'),label);
   for(const prop of BUTTON_STYLE)assert.equal(style(reject).getPropertyValue(prop),style(accept).getPropertyValue(prop),`${label}: ${prop}`);
   assert.equal(style(accept).fontWeight,'800',label);
   assert.equal(style(reject.parentElement).display,'grid',label);
   // A small card fixed at the bottom with 10 px around it: nothing above the menu, no overlay, no scroll lock.
   const card=doc.querySelector('.consent-banner');
   assert.deepEqual(['position','left','right','bottom','top','height'].map(p=>style(card).getPropertyValue(p)),['fixed','10px','10px','10px','',''],label);
   assert.equal(style(card).pointerEvents,'auto',label);
   const fixed=[...doc.querySelectorAll('body *')].filter(el=>style(el).position==='fixed');
   assert.deepEqual(fixed,[card],`${label}: the card is the only fixed layer`);
   for(const el of [doc.documentElement,doc.body,doc.querySelector('main')]){
    assert.notEqual(style(el).overflow,'hidden',label);assert.notEqual(style(el).pointerEvents,'none',label);
    assert.ok(!el.hasAttribute('inert')&&el.getAttribute('aria-hidden')!=='true',label);
   }
   assert.equal(card.getAttribute('aria-modal'),'false');
   let clicks=0;doc.getElementById('add').addEventListener('click',()=>clicks++);
   doc.getElementById('add').click();
   assert.equal(clicks,1,`${label}: the menu keeps working`);
  }
 }
});

test('footer "Cookie-Einstellungen" and /cookies name the Google Analytics cookies with the channel on; without a channel the shop is unchanged',async()=>{
 const p=page({storedConsent:stored({meta:false,google_ads:false,google_analytics:false})});
 await p.controller.start(p.supabase);
 assert.match(render(h(views.CookieSettingsLink,{controller:p.controller})),/>Cookie-Einstellungen<\/button>/);
 const cookies=render(h(legalViews.StorageInfo,{tracking:p.controller.getState().config}));
 assert.match(cookies,/<code>_ga<\/code>/);assert.match(cookies,/<code>_ga_…<\/code>/);
 assert.match(cookies,/Statistik und Werbung \(nur mit deiner Einwilligung\)/);
 const none=render(h(legalViews.StorageInfo,{}));
 assert.match(none,/setzt keine Cookies und keine Analyse-, Werbe- oder Tracking-Dienste ein/);
 assert.ok(!none.includes('_ga'));
});

test('ordering Worker: POST /api/consent takes a choice for google_analytics and refuses an unknown vendor',async()=>{
 const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',ASSETS:{fetch:()=>new Response('asset')}};
 const send=async marketing=>{
  const calls=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
  globalThis.fetch=async(input,init={})=>{calls.push(JSON.parse(init.body));return ok({status:'recorded',action:'grant',recordedAt:'2026-11-04T12:00:00Z'})};
  console.log=console.warn=console.error=()=>{};
  try{
   const res=await worker.fetch(new Request(`${SHOP}/api/consent`,{method:'POST',headers:{origin:SHOP,'content-type':'application/json','cf-connecting-ip':'198.51.100.7'},
    body:JSON.stringify({tenantId:TENANT,consentId:CONSENT_ID,marketing,textVersion:VERSION,source:'shop_banner'})}),env);
   return {status:res.status,calls};
  }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
 };
 const good=await send({google_analytics:true,meta:false});
 assert.equal(good.status,200);assert.deepEqual(good.calls[0].p_marketing,{google_analytics:true,meta:false});
 const bad=await send({matomo:true});
 assert.equal(bad.status,400);assert.equal(bad.calls.length,0);
});
