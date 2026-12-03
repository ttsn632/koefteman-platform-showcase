// Köfteman's student offer page koefteman.de/schueler (docs/SCHUELERANGEBOT.md): the route and its umlaut spellings, the
// page's content (prices only while the student offer is live, the way to the raffle on /gewinnspiel), the title and
// link preview the Worker puts into the HTML, the raffle's terms at /teilnahme (everyone from 18, docs/GEWINNSPIEL.md)
// with their footer link.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {loadModule} from '../../admin/tests/load-module.mjs';
import {loadWorker} from './load-worker.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {createElement}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const schueler=await loadModule('../../ordering/src/schueler.ts');
const {default:SchuelerPage}=await loadModule('../../ordering/src/SchuelerPage.tsx');
const worker=await loadWorker();
const plain=html=>html.replace(/<[^>]+>/g,' ').replace(/&#x27;/g,"'").replace(/&amp;/g,'&').replace(/\s+/g,' ');

test('/schueler is the page on Köfteman\'s hosts; /schüler in every spelling leads there; other businesses keep their shop',()=>{
 const route=schueler.studentOfferRoute;
 for(const host of ['koefteman.de','www.koefteman.de','test-bestellen.koefteman.example','localhost','KOEFTEMAN.DE']){
  assert.equal(route('/schueler',host),'page',host);
 }
 assert.equal(route('/schueler/','koefteman.de'),'page');
 assert.equal(route('/Schueler','koefteman.de'),'page');
 assert.equal(route('/schüler','koefteman.de'),'redirect');
 assert.equal(route('/sch%C3%BCler','koefteman.de'),'redirect');
 assert.equal(route('/Sch%C3%9Cler/','koefteman.de'),'redirect');
 assert.equal(route('/schu%CC%88ler','koefteman.de'),'redirect','decomposed ü (macOS, some keyboards)');
 for(const path of ['/','/schuelerin','/schueler/abc','/schuler','/%E0%A4%A','/treueprogramm'])assert.equal(route(path,'koefteman.de'),null,path);
 assert.equal(route('/schueler','pizza-beispiel.de'),null);
 assert.equal(route('/sch%C3%BCler','pizza-beispiel.de'),null);
});

test('the page shows the offer, points to the raffle on /gewinnspiel and keeps the 10th Köftebrötchen; no raffle steps any more',()=>{
 const html=renderToStaticMarkup(createElement(SchuelerPage));
 const text=plain(html);
 for(const part of ['Schülerangebot','Köftebrötchen','Kein Schülerausweis nötig',
  // The raffle is /gewinnspiel now, for everyone from 18 (owner, 16.11.2026).
  // The one prize since 20.11.2026: the Segway-Ninebot E3 D E-Scooter, without a price; lots per Köfte im Brot.
  'Gewinnspiel','Gewinne einen E-Scooter – ab 18',
  'Für alle ab 18 in Bad Nauheim, ohne Kauf. Jedes Köfte im Brot in einer bezahlten Online-Bestellung bringt ein Extra-Los, auch im Menü, ohne Obergrenze. Teilnahmeschluss 05.12.2026, 17 Uhr.',
  'Segway-Ninebot E3 D','Gratis-Los sichern',
  'Schülerangebot freischalten','Ab 14. Mit deinem Kundenkonto, kein Schülerausweis nötig.',
  'Stempeln & gratis essen','1 Stempel pro Online-Bestellung · das 10. gratis','Deine Stempel kommen automatisch in dein Kundenkonto. Keine Papierkarte nötig.',
  'Das Schülerangebot gilt unabhängig vom Gewinnspiel. Gewinnspiel ab 18 ohne Kauf auf koefteman.de/gewinnspiel, Teilnahmeschluss 05.12.2026, 17 Uhr, Ziehung 05.12.2026. Veranstalter: Köfteman, Am Eleonorenring 45. Teilnahmebedingungen & Datenschutz: koefteman.de/teilnahme',
  'Di–So 11–20 Uhr · Mo Ruhetag','Am Eleonorenring 45 · beim Fahrradladen Mensinger','Instagram @koefteman_ · TikTok @koefteman2']){
  assert.ok(text.includes(part),part);
 }
 assert.match(html,/<a class="sch-win-cta sch-anton" href="\/gewinnspiel">Gratis-Los sichern<\/a>/);
 assert.doesNotMatch(html,/sch-steps/,'the raffle steps are replaced by the Gewinnspiel box');
 assert.doesNotMatch(text,/Registrier dich|1 Los fürs Registrieren|Online-Stempel|= 1 Extra-Los ·|Stempel = 1|Nur für Schülerinnen und Schüler: ab 18 frei/,'no student raffle any more');
 assert.doesNotMatch(html,/ipad|iphone|smartphone/i,'the iPad and the iPhone are no longer prizes');
 assert.doesNotMatch(html.match(/<section class="sch-win"[\s\S]*?<\/section>/)[0],/€|Wert|UVP/,'the prize without a price');
 assert.match(html,/<img src="\/images\/schueler\/segway-ninebot-e3-d\.webp" alt="Segway-Ninebot E3 D E-Scooter" width="720" height="720"\/>/);
 assert.match(html,/<h1[^>]*>Köftebrötchen<\/h1>/);
 assert.match(html,/id="registrieren"/);
 // The prices wait for the database (hidden, the space kept) until it says whether the offer is live.
 assert.match(html,/<div class="sch-prices" hidden="">/);
 // Every picture has a text alternative (decorative drinks: empty alt inside a labelled group), and exists in public/.
 const images=[...html.matchAll(/<img [^>]*>/g)].map(m=>m[0]);
 assert.equal(images.length,9,"logo, Köftebrötchen, 5 drinks, the prize, the food truck");
 for(const img of images){
  assert.match(img,/ alt="/,img);
  const src=img.match(/src="([^"]+)"/)[1];
  if(src===schueler.FOOD_TRUCK_PHOTO)continue;
  assert.ok(existsSync(new URL(`../public${src}`,import.meta.url)),src);
 }
 assert.ok(existsSync(new URL(`../public${schueler.STUDENT_OFFER_IMAGE}`,import.meta.url)));
 // The legal links are on every page of the shop.
 assert.match(html,/href="\/impressum"/);
 assert.match(html,/<a [^>]*href="\/"[^>]*>Zur Speisekarte<\/a>/);
 assert.match(html,/<a href="https:\/\/www\.instagram\.com\/koefteman_\/" target="_blank" rel="noopener noreferrer">Instagram @koefteman_<\/a>/);
 assert.match(html,/<a href="https:\/\/www\.tiktok\.com\/@koefteman2" target="_blank" rel="noopener noreferrer">TikTok @koefteman2<\/a>/);
});

// /schueler in a browser-like DOM with a mocked Supabase whose raffle_public_v1 answers studentOfferLive.
async function mountSchueler(live){
 const {JSDOM}=require('jsdom');
 const dom=new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>',{url:'https://koefteman.de/schueler',pretendToBeVisual:true});
 const saved={};
 for(const key of['window','document','navigator','location','HTMLElement','Node','Event','localStorage','IS_REACT_ACT_ENVIRONMENT']){
  saved[key]=Object.getOwnPropertyDescriptor(globalThis,key);
  const value=key==='IS_REACT_ACT_ENVIRONMENT'?true:dom.window[key];
  Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 const calls=[];
 const supabase={
  from:()=>({select:()=>({eq:()=>({eq:()=>({maybeSingle:async()=>({data:{id:'t1',name:'Köfteman'},error:null})})})})}),
  rpc:async(name,args)=>{calls.push([name,args]);return name==='raffle_public_v1'?{data:{closesAt:'2026-12-05T16:00:00Z',open:true,termsVersion:'teilnahme-2026-11-17',studentOfferLive:live},error:null}:{data:null,error:null}},
  auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})},
 };
 const {act}=require('react');const {createRoot}=require('react-dom/client');
 const root=createRoot(dom.window.document.getElementById('root'));
 await act(async()=>{root.render(createElement(SchuelerPage,{supabase}))});
 await act(()=>new Promise(r=>setTimeout(r,0)));
 return{doc:dom.window.document,calls,async unmount(){await act(async()=>root.unmount());for(const[key,desc]of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}dom.window.close()}};
}

test('the prices 5 €/7 € only while the student offer is live in the shop; otherwise "Startet bald"',async()=>{
 const on=await mountSchueler(true);
 try{
  const deal=on.doc.querySelector('.sch-deal');
  assert.equal(deal.querySelector('.sch-prices').hidden,false);
  assert.match(deal.textContent,/5 €/);assert.match(deal.textContent,/7 €/);assert.match(deal.textContent,/Mo–Fr · 12–14 Uhr/);
  assert.doesNotMatch(deal.textContent,/Startet bald/);
  assert.deepEqual(on.calls.filter(c=>c[0]==='raffle_public_v1'),[['raffle_public_v1',{p_tenant_id:'t1'}]]);
 }finally{await on.unmount()}
 const off=await mountSchueler(false);
 try{
  const deal=off.doc.querySelector('.sch-deal');
  assert.equal(deal.querySelector('.sch-prices'),null);
  assert.doesNotMatch(deal.textContent,/5 €|7 €/);
  assert.match(deal.textContent,/Startet bald/);assert.match(deal.textContent,/Kein Schülerausweis nötig/);
 }finally{await off.unmount()}
});

test('"Hier findest du uns": address and times; the food truck photo stays hidden until it has loaded, never a placeholder',()=>{
 const html=renderToStaticMarkup(createElement(SchuelerPage));
 const section=html.match(/<section class="sch-where"[\s\S]*?<\/section>/)[0];
 const text=plain(section);
 for(const part of ['Hier findest du uns','Am Eleonorenring 45','beim Fahrradladen Mensinger','Schülerangebot Mo–Fr 12–14 Uhr','Geöffnet Di–So 11–20 Uhr · Mo Ruhetag'])assert.ok(text.includes(part),part);
 assert.equal(schueler.FOOD_TRUCK_PHOTO,'/images/schueler/wagen.webp');
 const img=section.match(/<img [^>]*>/)[0];
 assert.match(img,/src="\/images\/schueler\/wagen\.webp"/);
 assert.match(img,/ hidden=""/,'hidden until the photo has loaded');
 assert.match(img,/alt="Der Köfteman-Wagen am Eleonorenring 45"/);
 assert.doesNotMatch(img,/loading="lazy"/,'a hidden lazy image would never load');
 assert.doesNotMatch(plain(html),/platzhalter|foto folgt/i);
});

test('the food truck photo appears once it has loaded and hides again when the file is missing',async()=>{
 const {JSDOM}=require('jsdom');
 const dom=new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>',{url:'https://koefteman.de/schueler',pretendToBeVisual:true});
 const saved={};
 for(const key of['window','document','navigator','location','HTMLElement','Node','Event','IS_REACT_ACT_ENVIRONMENT']){
  saved[key]=Object.getOwnPropertyDescriptor(globalThis,key);
  const value=key==='IS_REACT_ACT_ENVIRONMENT'?true:dom.window[key];
  Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
 }
 const {act}=require('react');
 const {createRoot}=require('react-dom/client');
 const root=createRoot(dom.window.document.getElementById('root'));
 try{
  await act(async()=>{root.render(createElement(SchuelerPage))});
  const img=()=>dom.window.document.querySelector('.sch-where img');
  assert.equal(img().hidden,true,'hidden before the photo has loaded');
  await act(async()=>{img().dispatchEvent(new dom.window.Event('load'))});
  assert.equal(img().hidden,false,'shown once loaded');
  await act(async()=>{img().dispatchEvent(new dom.window.Event('error'))});
  assert.equal(img().hidden,true,'hidden when the file is missing, never a broken image');
 }finally{
  await act(async()=>root.unmount());
  for(const[key,desc]of Object.entries(saved)){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}
  dom.window.close();
 }
});

test('the Worker gives /schueler its own title, description and link preview; other paths and hosts stay as they are',async()=>{
 const index='<!doctype html><html lang="de"><head><meta charset="UTF-8" /><title>Bestellen</title></head><body><div id="root"></div></body></html>';
 const seen=[];
 const env={SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
  ASSETS:{fetch:req=>{seen.push(new URL(req.url).pathname);return new Response(index,{headers:{'content-type':'text/html; charset=utf-8','content-length':String(index.length),etag:'"x"'}})}}};
 const response=await worker.fetch(new Request('https://koefteman.de/schueler'),env);
 assert.equal(response.status,200);
 assert.equal(response.headers.get('content-length'),null);assert.equal(response.headers.get('etag'),null);
 const html=await response.text();
 assert.doesNotMatch(html,/<title>Bestellen<\/title>/);
 assert.match(html,/<title>Schülerangebot – Köfteman<\/title>/);
 assert.match(html,/<meta name="description" content="Köftebrötchen mit Getränk für Schülerinnen und Schüler, Mo–Fr 12–14 Uhr/);
 assert.doesNotMatch(html,/5 €|7 €/,'no prices in the preview: they show only while the offer is live');
 assert.doesNotMatch(html,/rel="preload"/,'no preload on /schueler');
 assert.match(html,/<meta property="og:image" content="https:\/\/koefteman\.de\/images\/schueler\/teilen\.jpg" \/>/);
 assert.match(html,/<link rel="canonical" href="https:\/\/koefteman\.de\/schueler" \/>/);
 assert.match(html,/<div id="root"><\/div>/);
 assert.deepEqual(seen,['/schueler']);

 const head=await worker.fetch(new Request('https://koefteman.de/schueler',{method:'HEAD'}),env);
 assert.equal(head.status,200);assert.equal(await head.text(),'');

 const other=await worker.fetch(new Request('https://pizza-beispiel.de/schueler'),env);
 assert.match(await other.text(),/<title>Bestellen<\/title>/);
 const notHtml=await worker.fetch(new Request('https://koefteman.de/schueler'),{...env,ASSETS:{fetch:()=>new Response('missing',{status:404})}});
 assert.equal(notHtml.status,404);assert.equal(await notHtml.text(),'missing');
});

test('title and description are escaped, and an index.html without a title gets one',()=>{
 const html=schueler.withStudentOfferMeta('<html><head></head><body></body></html>','https://a.example/"x');
 assert.match(html,/<head><title>Schülerangebot – Köfteman<\/title>.*<\/head>/);
 assert.match(html,/href="https:\/\/a\.example\/&quot;x\/schueler"/);
});

const {Teilnahme}=await loadModule('../../ordering/src/TeilnahmePage.tsx');
const {SiteFooter}=await loadModule('../../ordering/src/LegalViews.tsx');

test('/teilnahme is the raffle\'s terms on Köfteman\'s hosts only',()=>{
 assert.equal(schueler.RAFFLE_TERMS_PATH,'/teilnahme');
 for(const path of ['/teilnahme','/teilnahme/','/Teilnahme'])assert.equal(schueler.isRaffleTermsRoute(path,'koefteman.de'),true,path);
 assert.equal(schueler.isRaffleTermsRoute('/teilnahme','pizza-beispiel.de'),false);
 assert.equal(schueler.isRaffleTermsRoute('/teilnahmebedingungen','koefteman.de'),false);
 assert.match(renderToStaticMarkup(createElement(SchuelerPage)),/<a href="\/teilnahme">Teilnahmebedingungen &amp; Datenschutz: koefteman\.de\/teilnahme<\/a>/);
 assert.equal(schueler.RAFFLE_TERMS_TITLE,'Teilnahmebedingungen Gewinnspiel – Köfteman');
});

test('the terms name the organiser from the Impressum the business keeps, and state every rule of the raffle for everyone from 18',()=>{
 const impressum={type:'impressum',title:'Impressum',html:'<h2>Angaben gemäß § 5 DDG</h2><p>Muster GmbH<br>Musterweg 1</p><script>alert(1)</script>',updatedAt:''};
 const html=renderToStaticMarkup(createElement(Teilnahme,{organizer:{status:'ready',impressum}}));
 const text=plain(html);
 assert.match(html,/<h1[^>]*>Teilnahmebedingungen<\/h1>/);
 assert.match(html,/<p>Muster GmbH<br\/?>Musterweg 1<\/p>/);
 assert.doesNotMatch(html,/<script/);
 for(const part of ['Veranstalter des Gewinnspiels ist Köfteman.','Für alle ab 18 in Bad Nauheim',
  // The owner's rules of 16.11.2026: everyone from 18, under 18 only at the food truck with a parent, under 14 not.
  'Teilnehmen dürfen alle ab 18 Jahren mit Wohnsitz in Deutschland. Das Gewinnspiel richtet sich an alle in Bad Nauheim; einen Wohnort-Nachweis brauchst du nicht.',
  'Für die Teilnahme fragen wir nicht nach deinem Geburtsdatum.',
  // The owner's rules of 25.11.2026: automatic participation with a purchase, age proof by ID at the handover, a new
  // draw without the parents' consent, objection by e-mail, 14/15 and 16/17 accounts never automatically.
  'Automatisch mit Kauf: Bestellst du mit deinem Kundenkonto online auf koefteman.de ein Köfte im Brot (auch im Menü) und ist die Bestellung bezahlt, nimmst du automatisch teil und bekommst eine Teilnehmernummer. Du musst dafür nichts anklicken.',
  'Das gilt für jedes aktive Kundenkonto, für das ein Alter ab 18 Jahren angegeben ist (bei älteren Konten: das bei der Altersangabe nicht „14–15“ oder „16–17“ gewählt hat).',
  'Ab 18 ohne Kauf meldest du dich online auf koefteman.de/gewinnspiel an und bestätigst dort, mindestens 18 Jahre alt zu sein.',
  'Altersnachweis: Bei der Übergabe des Gewinns zeigst du uns deinen Ausweis. Ist die Gewinnerin oder der Gewinner unter 18, übergeben wir den Gewinn nur mit der Zustimmung der Eltern bzw. Erziehungsberechtigten; ohne sie ziehen wir neu.',
  'Du kannst der automatischen Teilnahme jederzeit widersprechen oder dich vom Gewinnspiel abmelden: Schreib eine E-Mail an info@koefteman.de',
  'Mit 14 bis 17 gibt es keine Online-Anmeldung und keine automatische Teilnahme. Du bist unter 18? Dann kannst du nur teilnehmen, wenn du dich am Wagen verifizierst – mit einem Elternteil (Einverständniserklärung).',
  'füllt dort unsere Einverständniserklärung aus und unterschreibt sie. Wir tragen dich dann mit deinem Kundenkonto ein.',
  'Unter 14 kannst du nicht teilnehmen.','Mitarbeiterinnen und Mitarbeiter von Köfteman und ihre Angehörigen sind vom Gewinnspiel ausgeschlossen.',
  'Wer sich früher auf koefteman.de/schueler für die Verlosung registriert hat, nimmt teil, sobald er oder sie bestätigt hat, mindestens 18 Jahre alt zu sein',
  'Wenn du dich auf koefteman.de/gewinnspiel anmeldest, bekommst du 1 Los. Dafür musst du nichts kaufen.',
  '4. Extra-Lose mit Köfte im Brot',
  'Jedes Köfte im Brot in einer bezahlten Online-Bestellung auf koefteman.de mit deinem Kundenkonto ist 1 Extra-Los. Das gilt auch für das Köfte im Brot in einem Menü. Bestellst du 2 Köfte im Brot, sind das 2 Extra-Lose.',
  'Es gibt keine Obergrenze: Du kannst beliebig viele Extra-Lose sammeln.',
  'Es zählen Bestellungen ab der Eröffnung deines Kundenkontos bis zum Teilnahmeschluss, auch die von vor deiner Anmeldung.',
  'Zahlst du bar, zählt die Bestellung, sobald wir sie als bezahlt gebucht haben. Wird eine Bestellung storniert oder erstattet, entfallen ihre Extra-Lose.',
  'Bestellungen am Wagen, an der Kasse oder per Telefon bringen keine Extra-Lose.','Teilnahmeschluss ist der 05.12.2026, 17:00 Uhr.',
  '6. Gewinn','Zu gewinnen gibt es einen E-Scooter Segway-Ninebot E3 D.','Die Gewinnerin oder der Gewinner wird am 05.12.2026 nach dem Teilnahmeschluss unter allen gültigen Losen mit einem externen Zufallsgenerator gezogen.',
  'Wir benachrichtigen die Gewinnerin oder den Gewinner über die E-Mail-Adresse des Kundenkontos.',
  'Den Gewinn übergeben wir an unserem Wagen in Bad Nauheim (Am Eleonorenring 45)','Bei Minderjährigen übergeben wir den Gewinn nur mit Einverständnis der Eltern bzw. Erziehungsberechtigten; fehlt es, ziehen wir unter den übrigen Losen neu.',
  'Einen E-Scooter darf man erst ab 14 Jahren fahren (Elektrokleinstfahrzeuge-Verordnung, eKFV).',
  'Der Newsletter hat mit dem Gewinnspiel nichts zu tun. Er ist freiwillig. Wer sich abmeldet, verliert keine Lose.','Das Schülerangebot gilt unabhängig vom Gewinnspiel.',
  'Dieses Gewinnspiel steht in keiner Verbindung zu TikTok und wird von TikTok weder gesponsert noch unterstützt oder organisiert.',
  'Der Gewinn wird nicht in bar ausgezahlt.','Der Rechtsweg ist ausgeschlossen.',
  'Wer falsche Angaben macht (zum Beispiel zum Alter) oder das Gewinnspiel manipuliert, kann vom Gewinnspiel ausgeschlossen werden.',
  // Data protection: the 18+ confirmation (its time only) and the advertising source (campaign codes only) are new.
  'dein Alter in Jahren aus deinem Kundenkonto und die daraus abgeleitete Altersgruppe (14–15, 16–17 oder 18 oder älter; bei älteren Konten nur die Altersgruppe, auch „16 oder älter“) mit dem Zeitpunkt der Angabe, kein Geburtsdatum,',
  'deine Teilnehmernummer, ob du automatisch mit einem Kauf teilnimmst, und wann du bestätigt hast, mindestens 18 Jahre alt zu sein,',
  'Bei der automatischen Teilnahme mit einem Kauf ist es unser berechtigtes Interesse, unsere Kundinnen und Kunden ohne zusätzlichen Schritt am Gewinnspiel teilnehmen zu lassen (Art. 6 Abs. 1 lit. f DSGVO)',
  'Du kannst dem jederzeit widersprechen (Art. 21 DSGVO), am einfachsten per E-Mail an info@koefteman.de',
  'Den Ausweis bei der Gewinnübergabe sehen wir uns nur an; wir kopieren oder speichern ihn nicht.',
  'über welche Werbung du gekommen bist, wenn der Link sie nennt: nur die Kampagnen-Kürzel aus dem Link (zum Beispiel „tiktok“), keine Klick-Kennung, kein Cookie, kein Tracking-Pixel,',
  'wenn du unter 18 bist und am Wagen eingetragen wurdest: dass du unter 18 bist, den Namen des Elternteils, das Datum und wer von uns es eingetragen hat.',
  'Die unterschriebene Einverständniserklärung vom Wagen bewahren wir als Beleg auf und vernichten sie mit den übrigen Daten des Gewinnspiels.',
  'Deine Extra-Lose speichern wir nicht extra: Wir zählen sie aus deinen Online-Bestellungen, die ohnehin in deinem Kundenkonto stehen.',
  'Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO','Für die Werbequelle ist es unser berechtigtes Interesse, den Erfolg unserer Werbung zu messen (Art. 6 Abs. 1 lit. f DSGVO).',
  'Nach der Ziehung am 05.12.2026 und der Übergabe des Gewinns löschen wir die Daten des Gewinnspiels (Teilnehmernummer, 18+-Bestätigung, Werbequelle und Einverständnis der Eltern) und vernichten die Einverständniserklärungen, spätestens am 31.01.2027.',
  'Instagram @koefteman_ · TikTok @koefteman2','Zum Gewinnspiel']){
  assert.ok(text.includes(part),part);
 }
 assert.match(html,/href="\/impressum"/);assert.match(html,/href="\/datenschutz"/);assert.match(html,/href="\/gewinnspiel"/);
 assert.doesNotMatch(text,/entwurf|ipad|iphone|1\.449|899|UVP|Wert \d|höchstens 10|ab 5 € Warenwert/i,'no draft marker, no iPad, no iPhone, no price, no cap and no minimum order on the public page');
 assert.doesNotMatch(text,/Nur Schülerinnen|Stempel|Schüler-Kennzeichen|Schüler-Köftebrötchen|Papier/i,'nothing only for students, no stamps, no paper card');
 for(const img of html.match(/<img [^>]*>/g)??[])assert.match(img,/ alt="[^"]+"/);
 // Without an Impressum (not kept, or not loaded) the page still points to it and invents nothing.
 for(const organizer of [{status:'ready',impressum:null},{status:'error'},{status:'loading'}]){
  const without=renderToStaticMarkup(createElement(Teilnahme,{organizer}));
  assert.doesNotMatch(without,/sch-terms-impressum/);
  assert.match(without,/im <a href="\/impressum">Impressum<\/a>/);
 }
});

test('the shop footer links the terms next to the legal texts on Köfteman\'s hosts, not on other businesses\' shops',()=>{
 const footer=hostname=>{globalThis.location={hostname};try{return renderToStaticMarkup(createElement(SiteFooter))}finally{delete globalThis.location}};
 assert.match(footer('koefteman.de'),/<a href="\/teilnahme">Teilnahmebedingungen<\/a><\/nav>/);
 assert.doesNotMatch(footer('pizza-beispiel.de'),/teilnahme/);
 assert.doesNotMatch(renderToStaticMarkup(createElement(SiteFooter)),/teilnahme/,'no location (server render)');
});
