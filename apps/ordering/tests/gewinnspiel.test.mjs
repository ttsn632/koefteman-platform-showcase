// The raffle's page koefteman.de/gewinnspiel (docs/GEWINNSPIEL.md, 202611172001): the route on Köfteman's hosts, the
// first screen (prizes, countdown, button), the owner's notes (under 18, TikTok), the link preview with preloaded prize
// pictures, the advertising source read from the address and kept only in memory, the sign-up with "Ich bin mindestens
// 18 Jahre alt", and the 18+ confirmation of an older /schueler entry. Mocked Supabase; no network. The RPCs are tested
// in supabase/tests/student_registration/05_all_adults.sql.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {loadModule} from '../../admin/tests/load-module.mjs';
import {loadWorker} from './load-worker.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const {JSDOM}=require('jsdom');
const schueler=await loadModule('../../ordering/src/schueler.ts');
const raffle=await loadModule('../../ordering/src/raffle.ts');
const legal=await loadModule('../../ordering/src/legal.ts');
const {default:GewinnspielPage,GewinnspielHero}=await loadModule('../../ordering/src/GewinnspielPage.tsx');
const {default:RaffleRegistration}=await loadModule('../../ordering/src/RaffleRegistrationForm.tsx');
const worker=await loadWorker();
const plain=html=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;/g,"'").replace(/&amp;/g,'&').replace(/&quot;/g,'"').replace(/\s+/g,' ');
const TENANT={id:'22222222-2222-4222-8222-222222222222',name:'Köfteman'};

test('/gewinnspiel is the page on Köfteman\'s hosts only',()=>{
 assert.equal(schueler.RAFFLE_PATH,'/gewinnspiel');
 for(const host of ['koefteman.de','www.koefteman.de','test-bestellen.koefteman.example','localhost'])assert.equal(schueler.isRaffleRoute('/gewinnspiel',host),true,host);
 for(const path of ['/gewinnspiel/','/Gewinnspiel'])assert.equal(schueler.isRaffleRoute(path,'koefteman.de'),true,path);
 for(const path of ['/','/gewinnspiele','/gewinnspiel/x','/schueler'])assert.equal(schueler.isRaffleRoute(path,'koefteman.de'),false,path);
 assert.equal(schueler.isRaffleRoute('/gewinnspiel','pizza-beispiel.de'),false);
});

test('the first screen: logo, heading, the one prize without a price, the countdown, the button, "Ab 18 · ohne Kauf · für alle in Bad Nauheim"',()=>{
 const html=renderToStaticMarkup(h(GewinnspielPage));
 const hero=html.match(/<header class="gw-hero">[\s\S]*?<\/header>/)[0];
 const text=plain(hero);
 const order=['Gewinnspiel · Bad Nauheim','Gewinne einen E-Scooter','Segway-Ninebot E3 D','E-Scooter','Noch ','Gratis-Los sichern','Ab 18 · ohne Kauf · für alle in Bad Nauheim'];
 let at=-1;
 for(const part of order){const next=text.indexOf(part,at+1);assert.ok(next>at,`${part} in order`);at=next}
 assert.match(hero,/<h1 class="sch-anton gw-h1">Gewinne einen E-Scooter<\/h1>/);
 // The owner (20.11.2026): only the Segway-Ninebot E3 D E-Scooter, without a price; no smartphone.
 assert.doesNotMatch(text,/€|Wert|UVP|iPhone|Smartphone/i,'no price, no smartphone');
 assert.match(hero,/<img src="\/images\/schueler\/segway-ninebot-e3-d\.webp" alt="Segway-Ninebot E3 D E-Scooter" width="720" height="720"/);
 assert.match(hero,/<a class="gw-cta sch-anton" href="#mitmachen">Gratis-Los sichern<\/a>/);
 assert.match(hero,/role="timer"/);assert.match(text,/Noch \d+ Tage? \d\d:\d\d:\d\d/);
 // The prize picture loads at once (also preloaded by the Worker), with its size against layout shifts.
 const images=[...hero.matchAll(/<img [^>]*>/g)].map(m=>m[0]);
 assert.equal(images.length,2,'logo and the prize');
 assert.deepEqual(schueler.RAFFLE_PRIZE_IMAGES,['/images/schueler/segway-ninebot-e3-d.webp']);
 for(const img of images){
  assert.match(img,/ alt="[^"]+"/);assert.match(img,/ width="\d+" height="\d+"/);
  assert.ok(existsSync(new URL(`../public${img.match(/src="([^"]+)"/)[1]}`,import.meta.url)));
 }
 for(const src of schueler.RAFFLE_PRIZE_IMAGES)assert.match(hero,new RegExp(`<img src="${src}"[^>]*fetchPriority="high"`,'i'));
 assert.doesNotMatch(hero,/loading="lazy"/);
});

test('the static first screen in gewinnspiel.html is the React first screen (only the countdown differs: it names the deadline)',()=>{
 const page=readFileSync(new URL('../gewinnspiel.html',import.meta.url),'utf8');
 const countdown=/<p class="gw-countdown"[^>]*>[^<]*<\/p>/;
 const fromHtml=page.match(/<header class="gw-hero">[\s\S]*?<\/header>/)[0];
 assert.match(fromHtml,/<p class="gw-countdown">Teilnahmeschluss 05\.12\.2026, 17 Uhr<\/p>/);
 const fromReact=renderToStaticMarkup(h(GewinnspielHero,{closesAt:'2026-12-05T16:00:00Z',open:true}))
  .replace(/^(<link [^>]*\/>)+/,'').replace(/fetchPriority=/g,'fetchpriority=');
 assert.equal(fromHtml.replace(countdown,'<p class="gw-countdown"/>'),fromReact.replace(countdown,'<p class="gw-countdown"/>'));
 // Inside the same wrappers as the page, so the flyer's styles apply before React takes over.
 assert.ok(page.includes('<div id="root"><div class="schueler gewinnspiel"><main class="sch-main"><header class="gw-hero">'));
 assert.doesNotMatch(page,/<script(?! type="module" src="\/src\/gewinnspielMain\.tsx")/,'no other script, no tracking');
 assert.match(page,/<link rel="preload" as="font" type="font\/woff2" crossorigin href="\.\/node_modules\/@fontsource\/anton\/files\/anton-latin-400-normal\.woff2" \/>/);
});

test('the Worker serves /gewinnspiel (run_worker_first) and the build has gewinnspiel.html as its own entry',async()=>{
 const wrangler=JSON.parse(readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,''));
 assert.ok(wrangler.assets.run_worker_first.includes('/gewinnspiel'));
 const {default:vite}=await loadModule('../../ordering/vite.config.ts');
 assert.deepEqual(vite.build.rollupOptions.input,{main:'index.html',gewinnspiel:'gewinnspiel.html',beleg:'beleg.html'});
});

test('the rest: three steps, the owner\'s note for under 18, the sign-up section, the food truck, terms link and TikTok disclaimer; no tracking',()=>{
 const html=renderToStaticMarkup(h(GewinnspielPage));
 const text=plain(html);
 for(const part of ['So geht\'s','Anmelden = 1 Los gratis.','Jedes Köfte im Brot = 1 Los, automatisch.','In jeder bezahlten Online-Bestellung auf koefteman.de mit deinem Kundenkonto, auch im Menü. Ohne Obergrenze.','Ab 18 bist du damit automatisch dabei, auch ohne Anmeldung hier.',
  'Ziehung am 05.12.','Der E-Scooter wird am Wagen übergeben.',
  'Du bist unter 18? Dann kannst du nur teilnehmen, wenn du dich am Wagen verifizierst – mit einem Elternteil (Einverständniserklärung).',
  'Hier findest du uns','Am Eleonorenring 45',
  'Teilnahme ab 18 ohne Kauf durch Anmeldung auf koefteman.de/gewinnspiel (1 Los), für alle in Bad Nauheim, ohne Wohnort-Nachweis.',
  'Jedes Köfte im Brot (auch im Menü) in einer bezahlten Online-Bestellung mit dem Kundenkonto seit Kontoeröffnung = 1 weiteres Los, ohne Obergrenze; ab 18 nimmt das Konto damit automatisch teil (Widerspruch per E-Mail an info@koefteman.de). Altersnachweis per Ausweis bei der Gewinnübergabe.','Teilnahmeschluss 05.12.2026, 17 Uhr. Ziehung 05.12.2026.',
  'Teilnahmebedingungen & Datenschutz: koefteman.de/teilnahme',
  'Dieses Gewinnspiel steht in keiner Verbindung zu TikTok und wird von TikTok weder gesponsert noch unterstützt oder organisiert.','Zur Speisekarte']){
  assert.ok(text.includes(part),part);
 }
 assert.equal((html.match(/<section class="sch-steps"[\s\S]*?<\/section>/)[0].match(/<li>/g)??[]).length,3);
 assert.match(html,/id="mitmachen"/);assert.match(html,/<a href="\/teilnahme">/);
 assert.match(text,/Gratis-Los sichern Wird geladen …/,'the sign-up follows once the first screen is there');
 assert.doesNotMatch(html,/<script|<iframe|pixel|analytics\.tiktok|ttq\b/i,'nothing loaded for tracking');
 assert.doesNotMatch(text,/Schüler\/in|Stempel|ipad|iphone|ab 5 €|max\. 10|höchstens/i,'no student raffle, no iPad, no iPhone, no cap, no minimum order');
});

test('the Worker gives /gewinnspiel its own title, description, link preview and preloads the prize pictures; other hosts stay as they are',async()=>{
 const index='<!doctype html><html lang="de"><head><meta charset="UTF-8" /><title>Bestellen</title></head><body><div id="root"></div></body></html>';
 const env={SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
  ASSETS:{fetch:()=>new Response(index,{headers:{'content-type':'text/html; charset=utf-8','content-length':String(index.length),etag:'"x"'}})}};
 const response=await worker.fetch(new Request('https://koefteman.de/gewinnspiel?utm_source=tiktok&ttclid=abc'),env);
 assert.equal(response.status,200);assert.equal(response.headers.get('content-length'),null);
 const html=await response.text();
 assert.match(html,/<title>Gewinnspiel: Segway-Ninebot E3 D E-Scooter – Köfteman Bad Nauheim<\/title>/);
 assert.match(html,/<meta property="og:title" content="Gewinnspiel: Segway-Ninebot E3 D E-Scooter – Köfteman Bad Nauheim" \/>/);
 assert.match(html,/<meta name="description" content="Gratis-Los sichern: ohne Kauf, ab 18, für alle in Bad Nauheim\. Jedes Köfte im Brot in einer bezahlten Online-Bestellung bringt ein Extra-Los, auch im Menü, ohne Obergrenze\. Teilnahmeschluss 05\.12\.2026, 17 Uhr\." \/>/);
 assert.doesNotMatch(html,/iPhone|€ \(|max\. 10/,'no smartphone, no cap');
 assert.match(html,/<link rel="canonical" href="https:\/\/koefteman\.de\/gewinnspiel" \/>/,'canonical without the campaign');
 assert.match(html,/<meta property="og:image" content="https:\/\/koefteman\.de\/images\/gewinnspiel\/teilen\.jpg" \/>/);
 assert.match(html,/<meta name="twitter:card" content="summary_large_image" \/>/);
 for(const src of schueler.RAFFLE_PRIZE_IMAGES)assert.ok(html.includes(`<link rel="preload" as="image" href="${src}" fetchpriority="high" />`),src);
 assert.doesNotMatch(html,/ttclid|utm_/);
 assert.ok(existsSync(new URL(`../public${schueler.RAFFLE_IMAGE}`,import.meta.url)),'preview image 1200 x 630');
});

test('on other businesses\' domains /gewinnspiel is the shop\'s start page, not the built gewinnspiel.html',async()=>{
 const index='<!doctype html><html><head><title>Bestellen</title></head><body><div id="root"></div></body></html>';
 const raffle='<!doctype html><html><head><title>Gewinnspiel</title></head><body><header class="gw-hero"></header></body></html>';
 const asked=[];
 const env={SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
  ASSETS:{fetch:req=>{const {pathname}=new URL(req.url);asked.push([pathname,req.method]);
   return new Response(pathname==='/gewinnspiel'?raffle:index,{headers:{'content-type':'text/html; charset=utf-8'}})}}};
 const other=await worker.fetch(new Request('https://pizza-beispiel.de/gewinnspiel?utm_source=tiktok'),env);
 assert.equal(other.status,200);
 const html=await other.text();
 assert.match(html,/<title>Bestellen<\/title>/);assert.doesNotMatch(html,/gw-hero|Gewinnspiel/);
 assert.deepEqual(asked,[['/','GET']]);
 asked.length=0;
 const own=await worker.fetch(new Request('https://koefteman.de/gewinnspiel'),env);
 assert.match(await own.text(),/gw-hero/);assert.deepEqual(asked,[['/gewinnspiel','GET']]);
});

test('advertising source: utm_source, utm_medium, utm_campaign only, checked; into the confirmation link, never into storage',()=>{
 assert.deepEqual(raffle.readUtm('?utm_source=tiktok&utm_medium=cpc&utm_campaign=gewinnspiel-dez&ttclid=E.C.P.abc&fbclid=x'),{source:'tiktok',medium:'cpc',campaign:'gewinnspiel-dez'});
 assert.deepEqual(raffle.readUtm('?utm_source=%20tik%20tok&utm_medium='+'x'.repeat(101)+'&utm_campaign=%3Cscript%3E'),{source:null,medium:null,campaign:null});
 assert.deepEqual(raffle.readUtm(''),{source:null,medium:null,campaign:null});
 assert.equal(raffle.readUtm('?utm_source='+'a'.repeat(100)).source,'a'.repeat(100));
 assert.equal(raffle.raffleReturnUrl('https://koefteman.de',{source:'tiktok',medium:null,campaign:'dez_1'}),'https://koefteman.de/gewinnspiel?utm_source=tiktok&utm_campaign=dez_1');
 assert.equal(raffle.raffleReturnUrl('https://koefteman.de',{source:null,medium:null,campaign:null}),'https://koefteman.de/gewinnspiel');
 // Kept answers: the ticks and the terms version, for one address, a week; never the source.
 const store=new Map();const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 raffle.saveRafflePending(storage,{termsVersion:'teilnahme-2026-11-25',newsletter:true},' Ada@Example.invalid ');
 assert.deepEqual(raffle.readRafflePending(storage,'ada@example.INVALID'),{termsVersion:'teilnahme-2026-11-25',newsletter:true});
 assert.equal(raffle.readRafflePending(storage,'other@example.invalid'),null);
 assert.equal(raffle.readRafflePending(storage,'ada@example.invalid',Date.now()+8*24*3600*1000),null);
 assert.doesNotMatch([...store.values()].join(),/utm|tiktok/);
 assert.ok(legal.STORAGE_INVENTORY.some(e=>e.key==='koefteman.gewinnspiel.pending.v1'&&e.storage==='localStorage'),'listed on /cookies');
 raffle.clearRafflePending(storage);assert.equal(store.size,0);
});

test('countdown, public facts and the form check',()=>{
 const closes='2026-12-05T16:00:00Z';
 assert.equal(raffle.countdownText(Date.parse('2026-11-17T04:56:38Z'),closes),'Noch 18 Tage 11:03:22');
 assert.equal(raffle.countdownText(Date.parse('2026-12-04T15:59:59Z'),closes),'Noch 1 Tag 00:00:01');
 assert.equal(raffle.countdownText(Date.parse(closes),closes),null);
 assert.equal(raffle.countdownText(Date.parse('2026-12-20T00:00:00Z'),closes),null);
 assert.equal(schueler.RAFFLE_CLOSES_AT,closes);
 assert.deepEqual(raffle.toRafflePublic({closesAt:closes,open:true,termsVersion:'teilnahme-2026-11-25',studentOfferLive:'yes'}),{closesAt:closes,open:true,termsVersion:'teilnahme-2026-11-25',studentOfferLive:false});
 assert.equal(raffle.toRafflePublic({closesAt:'kaputt'}),null);assert.equal(raffle.toRafflePublic(null),null);
 assert.equal(raffle.raffleFormProblem({adult:true,terms:true}),null);
 assert.match(raffle.raffleFormProblem({adult:false,terms:true}),/mindestens 18 Jahre alt\. Du bist unter 18\?/);
 assert.match(raffle.raffleFormProblem({adult:true,terms:false}),/Teilnahmebedingungen/);
});

// The form in a browser-like DOM with a mocked Supabase; session null (signed out) or a signed-in user.
async function mountForm({session=null,self=null,facts={closesAt:'2026-12-05T16:00:00Z',open:true,termsVersion:'teilnahme-2026-11-25',studentOfferLive:false},url='https://koefteman.de/gewinnspiel?utm_source=tiktok&utm_medium=cpc&utm_campaign=gewinnspiel-dez&ttclid=abc',answers={},pending=null}={}){
 const dom=new JSDOM('<!doctype html><html><body><section id="mitmachen"><div id="root"></div></section></body></html>',{url,pretendToBeVisual:true});
 dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
 if(pending)raffle.saveRafflePending(dom.window.localStorage,pending,'ada@example.invalid');
 const saved={};
 for(const key of['window','document','navigator','location','HTMLElement','HTMLInputElement','Node','Event','MouseEvent','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','localStorage','sessionStorage','IS_REACT_ACT_ENVIRONMENT']){
  saved[key]=Object.getOwnPropertyDescriptor(globalThis,key);
  const value=key==='IS_REACT_ACT_ENVIRONMENT'?true:dom.window[key];
  if(value!==undefined)Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 const calls=[],signups=[];
 const supabase={
  rpc:async(name,args)=>{calls.push([name,args]);
   if(name==='get_newsletter_signup_v1')return{data:{enabled:false},error:null};
   if(name==='get_my_student_status_v1')return{data:self,error:null};
   return answers[name]?{data:answers[name],error:null}:{data:null,error:null}},
  auth:{getSession:async()=>({data:{session}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),
   signUp:async args=>{signups.push(args);return{data:{session:null},error:null}},signInWithPassword:async()=>({error:null})},
 };
 const utm=(await loadModule('../../ordering/src/raffle.ts')).readUtm(new URL(url).search);
 const {act}=require('react');const {createRoot}=require('react-dom/client');
 const root=createRoot(dom.window.document.getElementById('root'));
 await act(async()=>{root.render(h(RaffleRegistration,{supabase,tenant:TENANT,facts,utm}))});
 await act(()=>new Promise(r=>setTimeout(r,0)));
 const doc=dom.window.document;
 const click=async el=>act(async()=>{el.dispatchEvent(new dom.window.MouseEvent('click',{bubbles:true}))});
 const type=async(el,value)=>act(async()=>{const setter=Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value').set;setter.call(el,value);el.dispatchEvent(new dom.window.Event('input',{bubbles:true}))});
 const submit=async()=>act(async()=>{doc.querySelector('.sch-reg-form').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}))});
 const check=label=>[...doc.querySelectorAll('.sch-reg-check')].find(l=>l.textContent.includes(label)).querySelector('input');
 return{dom,doc,act,calls,signups,click,type,submit,check,text:()=>doc.getElementById('root').textContent,
  async unmount(){await act(async()=>root.unmount());for(const[key,desc]of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}dom.window.close()}};
}

test('sign-up signed out: the age in years (only 18 or older goes on) and the terms are required; the new account gets its age (group 18_plus) and the source in its confirmation link, the device only the ticks',async()=>{
 const v=await mountForm();
 try{
  assert.match(v.text(),/Wie alt bist du\?/);assert.match(v.text(),/Du bist unter 18\? Dann kannst du nur teilnehmen, wenn du dich am Wagen verifizierst/);
  const age=v.doc.getElementById('gw-age');
  assert.equal(v.doc.querySelector('.sch-reg-age-options'),null,'no ranges to choose any more');
  assert.deepEqual([age.type,age.min,age.max,age.step,age.required,age.value],['number','10','110','1',true,''],'a number field, empty');
  assert.equal(v.doc.querySelector('.sch-reg-guardian'),null,'no guardian fields');
  const inputs=v.doc.querySelectorAll('.sch-reg-field input');
  await v.type(inputs[0],'Ada Adult');await v.type(inputs[1],'ada@example.invalid');await v.type(inputs[2],'geheim123');
  await v.submit();
  assert.match(v.text(),/Bitte gib dein Alter an\./);assert.equal(v.signups.length,0,'nothing sent without the age');
  await v.type(age,'13');
  assert.match(v.text(),/Ein Kundenkonto gibt es erst ab 14 Jahren\./);assert.equal(v.doc.querySelector('.sch-reg-submit').disabled,true);
  await v.type(age,'111');
  assert.match(v.text(),/Bitte gib dein Alter in ganzen Jahren an \(10 bis 110\)\./);assert.equal(v.doc.querySelector('.sch-reg-submit').disabled,true);
  await v.type(age,'17');
  assert.match(v.text(),/Dein Kundenkonto \(ab 14\) legst du im Shop unter „Mein Konto“ an\./);assert.equal(v.doc.querySelector('.sch-reg-submit').disabled,true);
  await v.submit();assert.equal(v.signups.length,0,'no account here under 18');
  await v.type(age,'18');await v.submit();
  assert.match(v.text(),/Teilnahmebedingungen und die Datenschutzhinweise/);assert.equal(v.signups.length,0,'nothing sent without the terms');
  await v.click(v.check('Teilnahmebedingungen'));await v.submit();
  assert.equal(v.signups.length,1);
  const [signup]=v.signups;
  assert.equal(signup.email,'ada@example.invalid');
  assert.deepEqual(signup.options.data,{name:'Ada Adult',age_years:18,age_group:'18_plus'},'the age; the group only for a database from before 202612011001');
  assert.equal(signup.options.emailRedirectTo,'https://koefteman.de/gewinnspiel?utm_source=tiktok&utm_medium=cpc&utm_campaign=gewinnspiel-dez','source in the link, no click id');
  assert.match(v.text(),/Fast geschafft!/);
  const kept=JSON.parse(v.dom.window.localStorage.getItem('koefteman.gewinnspiel.pending.v1'));
  assert.deepEqual([kept.termsVersion,kept.newsletter,kept.email],['teilnahme-2026-11-25',false,'ada@example.invalid']);
  assert.doesNotMatch(v.dom.window.localStorage.getItem('koefteman.gewinnspiel.pending.v1'),/tiktok|utm/);
  assert.equal(v.dom.window.document.cookie,'','no cookie');
 }finally{await v.unmount()}
});

const SIGNED_IN={access_token:'t'.repeat(40),user:{email:'ada@example.invalid'}};
const SELF=(raffle,ageGroup='16_plus')=>({student:null,removed:false,raffleOpen:true,termsVersion:'teilnahme-2026-11-25',raffle,account:{ageCheck:'active',ageGroup,guardian:null}});
const ENTRY={participantNumber:123,underEighteen:false,status:'active',stamps:2,lots:3,adultConfirmed:true,source:'online',guardianOnsite:null};

test('sign-up signed in: register_for_raffle_v1 with "mind. 18", the terms version and the source; then the number and the lots',async()=>{
 const v=await mountForm({session:SIGNED_IN,self:SELF(null),answers:{register_for_raffle_v1:{status:'registered',...SELF(ENTRY)}}});
 try{
  assert.match(v.text(),/Angemeldet als ada@example\.invalid/);
  await v.click(v.check('mindestens 18'));await v.click(v.check('Teilnahmebedingungen'));await v.submit();
  assert.deepEqual(v.calls.find(c=>c[0]==='register_for_raffle_v1'),['register_for_raffle_v1',{p_tenant_id:TENANT.id,p_adult:true,p_terms_version:'teilnahme-2026-11-25',
   p_utm_source:'tiktok',p_utm_medium:'cpc',p_utm_campaign:'gewinnspiel-dez'}]);
  assert.match(v.text(),/Du bist dabei!/);assert.match(v.text(),/Teilnehmernummer 123/);assert.match(v.text(),/3 Lose/);
  assert.match(v.text(),/2 Extra-Lose/);assert.match(v.text(),/1 pro Köfte im Brot, auch im Menü/);
  assert.match(v.text(),/1 Los für die Teilnahme \+ 1 Los pro Köfte im Brot in bezahlten Online-Bestellungen seit Kontoeröffnung \(auch im Menü\), automatisch, ohne Obergrenze\./);
  assert.doesNotMatch(v.text(),/von 10|max\. 10|ab 5 €/,'no maximum, no minimum order');
 }finally{await v.unmount()}
});

test('back from the confirmation e-mail: the kept ticks sign up once, with the source of the link; nothing kept, nothing sent',async()=>{
 const none=await mountForm({session:SIGNED_IN,self:SELF(null),url:'https://koefteman.de/gewinnspiel?utm_source=tiktok'});
 try{assert.equal(none.calls.filter(c=>c[0]==='register_for_raffle_v1').length,0,'no ticks kept on this device: the form asks')}
 finally{await none.unmount()}
 const v=await mountForm({session:SIGNED_IN,self:SELF(null),url:'https://koefteman.de/gewinnspiel?utm_source=tiktok',
  pending:{termsVersion:'teilnahme-2026-11-25',newsletter:false},answers:{register_for_raffle_v1:{status:'registered',...SELF(ENTRY)}}});
 try{
  const sent=v.calls.filter(c=>c[0]==='register_for_raffle_v1');
  assert.equal(sent.length,1,'once');
  assert.deepEqual(sent[0][1],{p_tenant_id:TENANT.id,p_adult:true,p_terms_version:'teilnahme-2026-11-25',p_utm_source:'tiktok',p_utm_medium:null,p_utm_campaign:null});
  assert.equal(v.dom.window.localStorage.getItem('koefteman.gewinnspiel.pending.v1'),null,'cleared');
  assert.match(v.text(),/Du bist dabei!/);
 }finally{await v.unmount()}
});

test('older /schueler entry: "Ich bin mindestens 18" with the terms confirms it; under 18 and closed say so',async()=>{
 const waiting={...ENTRY,status:'awaiting_adult',adultConfirmed:false,source:'schueler'};
 const v=await mountForm({session:SIGNED_IN,self:SELF(waiting),answers:{confirm_raffle_adult_v1:{status:'confirmed',...SELF({...waiting,status:'active',adultConfirmed:true})}}});
 try{
  assert.match(v.text(),/Bitte bestätige: Ich bin mindestens 18 Jahre alt\./);assert.doesNotMatch(v.text(),/Du bist dabei!/);
  const button=[...v.doc.querySelectorAll('button')].find(b=>b.textContent==='Ich bin mindestens 18');
  await v.click(button);
  assert.match(v.text(),/Bitte akzeptiere die Teilnahmebedingungen\./);assert.equal(v.calls.filter(c=>c[0]==='confirm_raffle_adult_v1').length,0);
  await v.click(v.doc.querySelector('.raffle-box-check input'));await v.click(button);
  assert.deepEqual(v.calls.find(c=>c[0]==='confirm_raffle_adult_v1'),['confirm_raffle_adult_v1',{p_tenant_id:TENANT.id,p_terms_version:'teilnahme-2026-11-25'}]);
  assert.match(v.text(),/Du bist dabei!/);assert.match(v.text(),/Deine Lose zählen in der Ziehung am 05\.12\.2026\./);
 }finally{await v.unmount()}
 const minor=await mountForm({session:SIGNED_IN,self:SELF(null,'14_15')});
 try{
  assert.match(minor.text(),/^Du bist unter 18\? Dann kannst du nur teilnehmen, wenn du dich am Wagen verifizierst/);
  assert.equal(minor.doc.querySelector('.sch-reg-form'),null,'no online sign-up for a 14/15 account');
 }finally{await minor.unmount()}
 const teen=await mountForm({session:SIGNED_IN,self:SELF(null,'16_17')});
 try{
  assert.match(teen.text(),/^Du bist unter 18\?/);assert.equal(teen.doc.querySelector('.sch-reg-form'),null,'no online sign-up for a 16/17 account');
 }finally{await teen.unmount()}
 const login=await mountForm();
 try{
  await login.click([...login.doc.querySelectorAll('.sch-reg-switch button')].find(b=>b.textContent==='Ich habe ein Konto'));
  assert.equal(login.doc.querySelector('.sch-reg-age'),null,'logging in asks no age group');
  assert.equal(login.check('mindestens 18').checked,false,'"mind. 18" when logging in, never pre-ticked');
 }finally{await login.unmount()}
 const closed=await mountForm({facts:{closesAt:'2026-12-05T16:00:00Z',open:false,termsVersion:'teilnahme-2026-11-25',studentOfferLive:false}});
 try{
  assert.match(closed.text(),/Teilnahmeschluss vorbei – Ziehung am 05\.12\./);assert.equal(closed.doc.querySelector('.sch-reg-form'),null);
 }finally{await closed.unmount()}
});

test('after the deadline the first screen shows the draw date and no button',()=>{
 const html=renderToStaticMarkup(h(GewinnspielHero,{closesAt:'2026-01-01T00:00:00Z',open:false}));
 assert.doesNotMatch(html,/gw-cta|Gratis-Los sichern/);
 assert.match(html,/<p class="gw-countdown is-over">Teilnahmeschluss vorbei – Ziehung am 05\.12\.<\/p>/);
});
