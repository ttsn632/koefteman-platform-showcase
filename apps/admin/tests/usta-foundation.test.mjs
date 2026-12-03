// Usta-Fundament (Schritt 0, docs/USTA_BEREICHE.md): the central role matrix (apps/admin/src/ustaAreas.ts is the
// owner's decision, the same rows supabase/tests/usta_foundation checks in usta_role_matrix), owner-only delete in the admin (an admin's "Annehmen" stays off), the card "Geführter
// Ablauf" (steps with links into the admin, ticked off per person, no action that connects or sets anything), the
// Worker's guide answer without a model call (only on a clear request; otherwise the model answers and the guide is
// offered as a chip), read-only roles in the orders without proposal cards, and no clear customer data reaching the
// model. Mocked PostgREST and Anthropic API; synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {JSDOM}=require('jsdom');
const {createElement:h}=await import(import.meta.resolve('react'));
const {renderToStaticMarkup}=await import(import.meta.resolve('react-dom/server'));
const areas=await loadModule('../src/ustaAreas.ts');
const guides=await loadModule('../src/ustaGuides.ts');
const messages=await loadModule('../src/ui/AgentMessages.tsx');
const store=await loadModule('../src/kitchenAgentModel.ts');
const worker=(await loadModule('../src/worker.ts')).default;

const render=(Component,props={})=>{const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(h(Component,props))}</body>`).window.document;return {doc,$:s=>doc.querySelector(s),$$:s=>[...doc.querySelectorAll(s)]}};
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
const gate=await loadModule('../../../packages/agents/src/privacyGate.ts');

test('role matrix: ustaAreas.ts is the owner\'s decision row for row (the same rows as usta_role_matrix in the SQL suite); areas in the owner\'s order',()=>{
 const expected=['sortiment/owner/propose','sortiment/admin/propose',
  'orders/owner/propose','orders/admin/propose','orders/kitchen/propose','orders/staff/read','orders/cashier/read',
  'hours/owner/propose','hours/admin/propose','hours/staff/read','hours/cashier/read',
  'delivery/owner/propose','delivery/admin/propose','promotions/owner/propose','promotions/admin/propose',
  'loyalty/owner/propose','loyalty/admin/propose','stats/owner/read','stats/admin/read','documents/owner/propose','documents/admin/propose',
  'staff/owner/propose','staff/admin/propose','haccp/owner/propose','haccp/admin/propose',
  'mail/owner/propose','mail/admin/propose'].sort();
 const roles=['owner','admin','staff','kitchen','driver','cashier'];
 const got=areas.USTA_AREAS.flatMap(area=>roles.flatMap(role=>{const a=areas.ustaAccess(area,role);return a?[`${area}/${role}/${a}`]:[]})).sort();
 assert.deepEqual(got,expected);
 assert.deepEqual(areas.USTA_AREAS.map(a=>areas.USTA_AREA_LABELS[a]),['Sortiment','Bestellungen','Öffnungszeiten','Liefergebiet','Angebote/Rabatte','Treueprogramm','Statistiken','Belege','Arbeitszeiten','HACCP','E-Mails']);
 // The owner's decisions, spelled out.
 for(const area of areas.USTA_AREAS){assert.ok(areas.ustaAccess(area,'owner'),`owner in ${area}`);assert.ok(areas.ustaAccess(area,'admin'),`admin in ${area}`);assert.equal(areas.ustaAccess(area,'driver'),null)}
 assert.equal(areas.ustaAccess('orders','kitchen'),'propose');
 for(const role of ['staff','cashier']){assert.equal(areas.ustaAccess('orders',role),'read');assert.equal(areas.ustaAccess('hours',role),'read');assert.equal(areas.ustaAccess('sortiment',role),null)}
 assert.equal(areas.ustaAccess('stats','owner'),'read','statistics only read');
 assert.equal(areas.ustaAccess('kasse','owner'),null);assert.equal(areas.ustaAccess('orders',null),null);assert.equal(areas.ustaAccess('orders','__proto__'),null);
});

test('deleting: only the owner accepts every *.delete kind (as usta_kind_owner_only); everything else as before',()=>{
 for(const kind of ['category.delete','product.delete','option_group.delete']){assert.equal(areas.ownerOnlyKind(kind),true);assert.equal(areas.canAcceptKind(kind,'owner'),true);assert.equal(areas.canAcceptKind(kind,'admin'),false)}
 for(const kind of ['category.archive','product.archive','category.create','category.deleted',null])assert.equal(areas.canAcceptKind(kind,'admin'),true,String(kind));
 assert.equal(areas.OWNER_ONLY_NOTE,'Löschen nimmt nur der Inhaber an.');
});

test('approval card of a delete for an admin: "Annehmen" off with the reason, "Ablehnen" and "Darüber chatten" stay',()=>{
 const approval={id:'p-1',title:'Kategorie „Leer“ löschen',area:'Sortiment',risk:'hoch',rows:[],consequences:'Wird gelöscht.',discuss:true,acceptBlocked:areas.OWNER_ONLY_NOTE};
 const card=render(messages.ApprovalCard,{approval,onApprove(){},onReject(){},onEdit(){}});
 const button=label=>card.$$('button').find(b=>text(b)===label);
 assert.equal(button('Annehmen').disabled,true);
 assert.equal(button('Ablehnen').disabled,false);
 assert.equal(button('Darüber chatten').disabled,false);
 assert.match(text(card.$('.approval-blocked')),/Löschen nimmt nur der Inhaber an\./);
 const owner=render(messages.ApprovalCard,{approval:{...approval,acceptBlocked:undefined},onApprove(){},onReject(){}});
 assert.equal(owner.$$('button').find(b=>text(b)==='Annehmen').disabled,false,'the owner accepts');
});

test('guides: the catalog passes its own rules: admin pages and providers\' help over https only, ids as the database stores them, text and links only',()=>{
 assert.deepEqual([...guides.GUIDE_IDS],['payment_providers','legal_texts']);
 for(const id of guides.GUIDE_IDS){
  const g=guides.GUIDES[id];
  assert.deepEqual(guides.guideProblems(g),[],id);
  assert.ok(g.steps.every(s=>/^[a-z][a-z0-9_]{1,40}$/.test(s.id)),'step ids fit set_usta_guide_step_v1');
  assert.match(g.note,/Usta sieht und setzt sie nie/);
  // Nothing in a guide is something to type into Usta or a button that sets something.
  const all=JSON.stringify(g);
  assert.doesNotMatch(all,/"(action|onClick|rpc|endpoint|apiKey|token|secret|password|value)"/i);
 }
 assert.equal(guides.GUIDES.payment_providers.title,'Zahlungsanbieter verbinden');
 assert.equal(guides.GUIDES.legal_texts.title,'Rechtstexte einrichten');
 assert.deepEqual(guides.GUIDES.payment_providers.steps.flatMap(s=>s.links.filter(l=>l.kind==='admin').map(l=>l.integration??l.view)),['stripe','paypal','sumup','orders']);
 assert.ok(guides.GUIDES.legal_texts.steps.flatMap(s=>s.links).some(l=>l.kind==='admin'&&l.view==='legal'));
 // The rules catch what must never be in a guide.
 const bad={...guides.GUIDES.legal_texts,steps:[{id:'x',title:'X',text:'Y',action:'connect',links:[{kind:'docs',label:'Böse',url:'javascript:alert(1)'},
  {kind:'docs',label:'Fremd',url:'https://example.com/'},{kind:'admin',label:'Kasse',view:'theke'},{kind:'docs',label:'Mit Key',url:'https://support.stripe.com/?key=1'}]}]};
 const problems=guides.guideProblems(bad).join('\n');
 for(const p of [/unexpected field action/,/docs javascript:/,/docs https:\/\/example\.com/,/view theke/,/key=1/])assert.match(problems,p);
});

test('guides: only a clear request to set up a payment provider or legal texts names the guide; anything else on the topic is offered as a chip',()=>{
 for(const q of ['Wie verbinde ich PayPal?','Kannst du Stripe einrichten?','Zahlungsanbieter anbinden','Wo hinterlege ich SumUp?','Anleitung: Zahlungsanbieter verbinden'])
  assert.equal(guides.guideForQuestion(q),'payment_providers',q);
 for(const q of ['Rechtstexte einrichten','Wie hinterlege ich mein Impressum?','Anleitung: Rechtstexte einrichten'])
  assert.equal(guides.guideForQuestion(q),'legal_texts',q);
 assert.equal(guides.guideChip('payment_providers'),'Anleitung: Zahlungsanbieter verbinden');
 assert.equal(guides.guideChip('legal_texts'),'Anleitung: Rechtstexte einrichten');
 // An order number, "warum" / "was ist mit", or no verb of setting up: the model answers, the topic is offered.
 const offered=[['Bestellung 412 mit PayPal bezahlt, warum ist sie nicht verbunden?','payment_providers'],['Gibt es Änderungen beim Widerruf von 34646?','legal_texts'],
  ['Wurde 34646 mit PayPal bezahlt?','payment_providers'],['Ist Stripe verbunden?','payment_providers'],['Warum muss ich PayPal verbinden?','payment_providers'],
  ['Was ist mit dem Impressum, einrichten?','legal_texts'],['Bestellung 512: Stripe einrichten?','payment_providers'],['Was steht im Impressum?','legal_texts'],
  ['Wie viele Bestellungen kamen über SumUp?','payment_providers'],['Datenschutzerklärung aktualisieren','legal_texts']];
 for(const [q,topic] of offered){assert.equal(guides.guideForQuestion(q),null,q);assert.equal(guides.guideTopic(q),topic,q)}
 const menu='Vorspeisen\nLinsensuppe 5,50\n'.repeat(20)+'Wir akzeptieren PayPal und Kartenzahlung. Bitte Zahlungsart einrichten.';
 for(const q of ['Lege eine Kategorie Desserts an','Verbinde die Kategorien',menu,null,42]){assert.equal(guides.guideForQuestion(q),null,String(q));assert.equal(guides.guideTopic(q),null,String(q))}
});

test('credential guard: a key, token or password (or a credential word with a payment provider or legal text) is caught; ordinary questions are not',()=>{
 for(const q of ['Trag mir den SumUp API-Key ein','Hier ist mein PayPal Passwort','Wo hinterlege ich die Zugangsdaten für die IT-Recht Kanzlei?'])
  assert.deepEqual(guides.credentialIn(q),{guide:/kanzlei/i.test(q)?'legal_texts':'payment_providers',pasted:false},q);
 for(const q of ['Hier ist mein Stripe API-Key: sk_live_51HxyzFAKEFAKEFAKE0000','Bearer abcDEF123456789xyz','Passwort: Geheim123!','Mein Kennwort ist sommer2026!',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2lnbmF0dXJl','Nimm das: 8f3a9c2b7d1e4f6a8b0c2d4e6f8a0b1c'])
  assert.equal(guides.credentialIn(q)?.pasted,true,q);
 for(const q of ['Bestellung 412 mit PayPal bezahlt, warum ist sie nicht verbunden?','Gibt es Änderungen beim Widerruf von 34646?','Was ist mit 512?',
  'Wie verbinde ich PayPal?','Mein Passwort fürs Admin vergessen?','Gib mir eine Aufschlüsselung der PayPal-Zahlungen von heute',
  'Bilder von https://example.com/images/menu/doener-teller-2026.jpg','Lege das Familien-Sparmenue-4-Personen an','Rindfleischspezialitaeten2026 im Angebot','Bestellung 0f000000-0000-4000-8000-000000000003 ansehen','Wie viele Bestellungen heute?',null])
  assert.equal(guides.credentialIn(q),null,String(q));
 // File names, product names, order questions and menu lines are no secrets; a long mixed key is one.
 for(const q of ['📎 Speisekarte_Doenerhaus_2026.pdf','📎 Screenshot_20261103_143522_WhatsApp.jpg','Speisekarte_Doenerhaus_2026','DoenerTellerSpezial2026Gross im Angebot',
  'IMG_20261103_143522_HDR_Portrait.jpg','Secret: Hausrezept','Secret Sauce Burger: 9,90','Menü Secret Sauce 12,90 €','Token: 2 Stück','Schlüssel: Hintertür',
  'Bestellung 34646, warum ist sie nicht da?','Familien-Sparmenue-4-Personen-2026-Sommer-Spezial','https://cdn.example.com/a/AbC1dE2fG3hI4jK5lM6nO7pQ8.jpg'])
  assert.equal(guides.credentialIn(q),null,q);
 for(const q of ['Hier: AbC1dE2fG3hI4jK5lM6nO7pQ8rS9','Hier ist mein Stripe API-Key: sk_live_51HxyzFAKEFAKEFAKE0000','Token: abc12345','Mein Kennwort ist sommer2026!'])
  assert.equal(guides.credentialIn(q)?.pasted,true,q);
 // After a clear credential word any value counts, letters only too; "Secret" and "Schlüssel" need a digit or a symbol;
 // sentence punctuation at the end is no value.
 for(const q of ['Passwort: Sommerwind','Admin-Passwort: sonnenblume','Admin-Passwort: sonnenblume.','Passwort: sonnenblume.','Passwort = sonnenblume.',
  'Das Passwort lautet sonnenblume','Die PIN lautet 4711','Das Kennwort heißt Sommerwind','PIN: 4711','Zugangsdaten = geheimwort','Passwort: Geheim123!','Mein Kennwort ist sommer2026!',
  'Secret: Haus#rezept','📎 sk_live_51HxyzFAKEFAKEFAKE0000.pdf'])
  assert.equal(guides.credentialIn(q)?.pasted,true,q);
 for(const q of ['Secret: Hausrezept','Schlüssel: Hintertür','Mein Passwort ist abgelaufen?','Das Passwort ist falsch!','Welches Passwort ist richtig?',
  'Passwort: vergessen?','Der Token ist ungültig!','Mein Passwort ist abgelaufen','Wie lautet das Passwort?','Passwort: wo ändere ich das?'])
  assert.equal(guides.credentialIn(q),null,q);
 // A long menu that mentions "Secret Sauce" and PayPal is a menu; a key pasted into a long text is still caught.
 const menu='Secret Sauce Burger 9,90\nPommes 3,50\n'+'Linsensuppe 5,50\n'.repeat(20)+'Kartenzahlung und PayPal möglich';
 assert.ok(menu.length>guides.GUIDE_QUESTION_MAX);
 assert.equal(guides.credentialIn(menu),null);
 assert.equal(guides.credentialIn(`${menu}\nsk_live_51HxyzFAKEFAKEFAKE0000`)?.pasted,true);
 assert.equal(guides.credentialIn(`${menu}\nPasswort: Geheim123!`)?.pasted,true);
 assert.equal(guides.CREDENTIAL_NOTE,'Bitte keine Zugangsdaten in den Chat schreiben. So trägst du sie selbst sicher ein:');
});

test('card "Geführter Ablauf": the steps in order with a checkbox each, links into the admin as buttons, help pages in a new tab, no other button',()=>{
 const g=guides.GUIDES.payment_providers;
 const card=render(messages.GuideCardView,{guideId:'payment_providers',done:['stripe'],onStep(){},onLink(){}});
 assert.equal(card.$('.guide').getAttribute('aria-label'),'Geführter Ablauf: Zahlungsanbieter verbinden');
 assert.match(text(card.$('.approval-risk')),/1 von 4 erledigt/);
 const steps=card.$$('.guide-step');
 assert.deepEqual(steps.map(s=>text(s.querySelector('b'))),g.steps.map(s=>s.title));
 assert.deepEqual(steps.map(s=>s.querySelector('input[type="checkbox"]').checked),[true,false,false,false]);
 assert.ok(steps[0].classList.contains('guide-step-done'));
 const buttons=card.$$('button').map(text);
 assert.deepEqual(buttons,['Stripe öffnen','PayPal öffnen','SumUp öffnen','Bestellungen öffnen'],'only "open the page" buttons');
 for(const a of card.$$('a')){assert.equal(a.getAttribute('target'),'_blank');assert.equal(a.getAttribute('rel'),'noopener noreferrer');assert.match(a.getAttribute('href'),/^https:\/\//)}
 assert.equal(card.$$('input:not([type="checkbox"]), textarea, select, form').length,0,'nowhere to type a key');
 assert.match(text(card.$('.guide')),/Usta sieht und setzt sie nie/);
 assert.equal(render(messages.GuideCardView,{guideId:'unknown',done:[]}).$('.guide'),null,'an unknown guide renders nothing');
 // In the chat: the message kind "guide".
 const msg=render(messages.AgentMessageView,{message:{kind:'guide',id:'guide-1',guide:'legal_texts',done:[]},onGuideStep(){},onGuideLink(){}});
 assert.equal(msg.$$('.guide-step').length,4);
 assert.equal(msg.$$('button').map(text).filter(t=>t==='Rechtstexte öffnen').length,3);
 // The chip under a model answer that offers a guide.
 const offer=render(messages.AgentMessageView,{message:{kind:'agent',id:'a-1',text:'Antwort.',replies:[guides.guideChip('payment_providers')]},onReply(){}});
 const chip=offer.$$('.agent-replies button');
 assert.deepEqual(chip.map(text),['Anleitung: Zahlungsanbieter verbinden']);assert.equal(chip[0].disabled,false);
});

test('a guide stays in the chat across reloads by its id; the done steps come from the database, not the browser',()=>{
 const mem=new Map();const storage={getItem:k=>mem.get(k)??null,setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k),key:i=>[...mem.keys()][i]??null,get length(){return mem.size}};
 store.saveKitchenChat(storage,'k',[{kind:'agent',id:'a-1',text:'Zahlungsanbieter verbinden: …'},{kind:'guide',id:'guide-1',guide:'payment_providers',done:['stripe']}],new Map());
 assert.deepEqual(JSON.parse(mem.get('k')).items[1],{kind:'guide',id:'guide-1',guide:'payment_providers'});
 const back=store.loadKitchenChat(storage,'k');
 assert.deepEqual(back.messages[1],{kind:'guide',id:'guide-1',guide:'payment_providers',done:[]});
 mem.set('k',JSON.stringify({v:1,items:[{kind:'guide',id:'guide-2',guide:'zugang_setzen'}]}));
 assert.deepEqual(store.loadKitchenChat(storage,'k').messages,[],'an unknown guide is dropped');
});

// ---------------------------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------------------------
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001',JWT='user-jwt-mock';
const NEW_ID='0f000000-0000-4000-8000-000000000003';
const on={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')},AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const order=(over={})=>({id:NEW_ID,orderNumber:512,channel:'online',orderType:'pickup',status:'new',paymentMethod:'cash',paymentStatus:'pending',
 subtotalCents:2400,deliveryFeeCents:0,discountCents:0,totalCents:2400,createdAt:'2026-11-01T17:02:11+00:00',updatedAt:'2026-11-01T17:02:11+00:00',
 estimatedReadyAt:null,paymentExpiredAt:null,items:[{name:'Köfte Teller',quantity:2}],receiptsVisible:true,receipts:[],printJobs:[],...over});
const message=content=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content,stop_reason:content.some(b=>b.type==='tool_use')?'tool_use':'end_turn',
 usage:{input_tokens:900,output_tokens:60,cache_read_input_tokens:0,cache_creation_input_tokens:0}});

async function call(path,body,{role='owner',form,anthropic=()=>message([{type:'text',text:'Antwort.'}]),orders=()=>ok({role,receiptsEnabled:false,orders:[order()]}),
 read=()=>ok({categories:[],products:[],proposals:[],productCount:0})}={}){
 const calls=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const bodyText=input instanceof Request?await input.text():init.body;
  calls.push({path:url.pathname,body:bodyText});
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role,tenantActive:true});
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_access_v1')return ok({enabled:true,released:true,role});
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_access_v1')return ok({enabled:true,released:true,role});
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_orders_v1')return orders();
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_day_overview_v1')return ok({role,day:'2026-11-03',total:1});
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_read_v1')return read();
  if(url.pathname==='/rest/v1/rpc/usta_price_basis_v1')return ok({formula:null,products:[]});
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_budget_allows_v1')return ok({allowed:true,reason:null});
  if(url.pathname==='/rest/v1/rpc/record_ai_usage_v1')return ok({recorded:true});
  if(url.host==='api.anthropic.com')return anthropic(JSON.parse(bodyText));
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=()=>{};
 try{
  const res=await worker.fetch(new Request(`https://admin.koefteman.example${path}`,form?{method:'POST',headers:{authorization:`Bearer ${JWT}`},body:form}:{method:'POST',
   headers:{'content-type':'application/json',authorization:`Bearer ${JWT}`},body:JSON.stringify({tenantId:TENANT,source:'ai',...body})}),on);
  return {status:res.status,body:await res.json(),calls};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const paths=r=>r.calls.map(c=>c.path);
const noModel=r=>!r.calls.some(c=>c.path==='/v1/messages'||/budget|record_ai_usage/.test(c.path));

test('Worker: "PayPal verbinden" is answered with the guide, without a model call and without cost (orders and Sortiment)',async()=>{
 const k=await call('/api/agent/kitchen/chat',{question:'Wie verbinde ich PayPal?'});
 assert.equal(k.status,200);
 assert.deepEqual(k.body,{answer:'Zahlungsanbieter verbinden: Das verbindest du selbst. Ich zeige dir die Schritte; hak sie ab, wenn sie erledigt sind.',guide:'payment_providers',proposals:[],actions:[]});
 assert.ok(noModel(k),'no model call, no budget, no usage');
 assert.deepEqual(paths(k),['/rest/v1/rpc/get_tenant_access_v1','/rest/v1/rpc/kitchen_agent_access_v1']);
 const s=await call('/api/agent/sortiment/chat',{question:'Rechtstexte einrichten'},{role:'admin'});
 assert.equal(s.status,200);
 assert.equal(s.body.guide,'legal_texts');assert.deepEqual([s.body.proposals,s.body.dropped,s.body.questions],[[],[],[]]);
 assert.ok(noModel(s));
 // The chip, sent as the question, brings the guide.
 const chip=await call('/api/agent/kitchen/chat',{question:guides.guideChip('payment_providers')});
 assert.equal(chip.body.guide,'payment_providers');assert.ok(noModel(chip));
 // The kitchen gets one line instead of the card (the settings pages are owners' and admins').
 const kitchen=await call('/api/agent/kitchen/chat',{question:'Kannst du Stripe einrichten?'},{role:'kitchen'});
 assert.deepEqual(kitchen.body,{answer:guides.GUIDE_OTHER_ROLE,proposals:[],actions:[]});
 assert.ok(noModel(kitchen));
});

test('Worker: an ordinary question that names a payment provider or a legal text gets the model\'s answer, the guide only offered as a chip',async()=>{
 for(const [question,offer] of [['Bestellung 412 mit PayPal bezahlt, warum ist sie nicht verbunden?','payment_providers'],['Gibt es Änderungen beim Widerruf von 34646?','legal_texts']]){
  const r=await call('/api/agent/kitchen/chat',{question});
  assert.equal(r.status,200,question);
  assert.ok(r.calls.some(c=>c.path==='/v1/messages'),`${question}: the model answers`);
  assert.equal(r.body.answer,'Antwort.');assert.equal(r.body.guide,undefined);assert.equal(r.body.guideOffer,offer);
  const kitchen=await call('/api/agent/kitchen/chat',{question},{role:'kitchen'});
  assert.equal(kitchen.body.answer,'Antwort.',`${question}: the kitchen gets the answer too`);assert.equal(kitchen.body.guideOffer,undefined);
 }
 const s=await call('/api/agent/sortiment/chat',{question:'Was steht im Impressum?'});
 assert.equal(s.body.answer,'Antwort.');assert.equal(s.body.guideOffer,'legal_texts');assert.equal(s.body.guide,undefined);
 const plain=await call('/api/agent/kitchen/chat',{question:'Wie viele Bestellungen heute?'});
 assert.equal(plain.body.guideOffer,undefined);
});

test('Worker: a credential never reaches the model (orders, Sortiment, a menu file\'s note): the fixed message with the guide, rotation when a value was pasted',async()=>{
 const key='sk_live_51HxyzFAKEFAKEFAKE0000';
 for(const [path,question,role] of [['/api/agent/kitchen/chat','Trag mir den SumUp API-Key ein','owner'],['/api/agent/kitchen/chat','Hier ist mein PayPal Passwort','admin'],
  ['/api/agent/kitchen/chat',`Hier ist mein Stripe API-Key: ${key}`,'owner'],['/api/agent/sortiment/chat',`Hier ist mein Stripe API-Key: ${key}`,'owner']]){
  const r=await call(path,{question},{role});
  assert.equal(r.status,200,question);
  assert.ok(noModel(r),`${question}: no model call, no budget, no usage`);
  assert.equal(r.body.guide,'payment_providers');
  assert.ok(r.body.answer.startsWith(guides.CREDENTIAL_NOTE));
  assert.equal(r.body.answer.includes(guides.CREDENTIAL_ROTATE),question.includes(key),question);
  assert.ok(!JSON.stringify(r.body).includes(key));
 }
 // The note of a menu file: refused before the file is read.
 const form=new FormData();form.set('tenantId',TENANT);form.set('source','ai');form.set('note',`Passwort: ${key}`);
 form.set('file',new Blob([new Uint8Array([0x25,0x50,0x44,0x46,0x2d])],{type:'application/pdf'}),'karte.pdf');
 const imp=await call('/api/agent/sortiment/import',null,{form});
 assert.equal(imp.status,200);assert.ok(noModel(imp));assert.equal(imp.body.guide,'payment_providers');assert.ok(imp.body.answer.includes(guides.CREDENTIAL_ROTATE));
 // In an earlier turn too (a chat kept from before).
 const h=await call('/api/agent/kitchen/chat',{question:'Und jetzt?',history:[{role:'user',content:`Key: ${key}`},{role:'assistant',content:'Ok.'}]});
 assert.ok(noModel(h));assert.equal(h.body.guide,'payment_providers');
 // The guard's own reply in the history does not lock the chat: the next ordinary question reaches the model.
 const first=await call('/api/agent/kitchen/chat',{question:'Token: abc12345'},{role:'kitchen'});
 assert.ok(noModel(first));
 const next=await call('/api/agent/kitchen/chat',{question:'Welche Bestellungen sind offen?',
  history:[{role:'user',content:'[Zugangsdaten entfernt]'},{role:'assistant',content:first.body.answer}]},{role:'kitchen'});
 assert.ok(next.calls.some(c=>c.path==='/v1/messages'),'the next question reaches the model');assert.equal(next.body.answer,'Antwort.');
 const owner=await call('/api/agent/kitchen/chat',{question:'Und die Bestellungen von heute?',
  history:[{role:'user',content:'Wie läuft PayPal?'},{role:'assistant',content:'Prüfe die PayPal-Zugangsdaten in den Integrationen.'}]});
 assert.ok(owner.calls.some(c=>c.path==='/v1/messages'),'a model answer naming credentials does not block');
 for(const question of ['Gib mir eine Aufschlüsselung der PayPal-Zahlungen von heute','Lege das Familien-Sparmenue-4-Personen an']){
  const r=await call('/api/agent/kitchen/chat',{question});
  assert.ok(r.calls.some(c=>c.path==='/v1/messages'),question);
 }
 const longMenu='Secret Sauce Burger 9,90\nPommes 3,50\n'+'Linsensuppe 5,50\n'.repeat(20)+'Kartenzahlung und PayPal möglich';
 const menuChat=await call('/api/agent/sortiment/chat',{question:longMenu});
 assert.ok(menuChat.calls.some(c=>c.path==='/v1/messages'),'a long menu reaches the model');
 // A menu file's name in the history (the "📎" line) is not checked; the next question reaches the model.
 for(const name of ['Speisekarte_Doenerhaus_2026.pdf','Screenshot_20261103_143522_WhatsApp.jpg']){
  const r=await call('/api/agent/sortiment/chat',{question:'Übernimm alles',history:[{role:'user',content:`📎 ${name}`},{role:'assistant',content:'Entwurf.'}]});
  assert.ok(r.calls.some(c=>c.path==='/v1/messages'),name);
 }
 const secretName=await call('/api/agent/sortiment/chat',{question:'Übernimm alles',history:[{role:'user',content:`📎 ${key}.pdf`},{role:'assistant',content:'Entwurf.'}]});
 assert.ok(noModel(secretName),'a file name that is a key is caught');
 for(const question of ['Passwort: Sommerwind','Admin-Passwort: sonnenblume','Admin-Passwort: sonnenblume.','Die PIN lautet 4711','Das Kennwort heißt Sommerwind']){
  const r=await call('/api/agent/kitchen/chat',{question});
  assert.ok(noModel(r),question);assert.ok(r.body.answer.includes(guides.CREDENTIAL_ROTATE),question);
 }
 for(const question of ['Mein Passwort ist abgelaufen?','Das Passwort ist falsch!','Welches Passwort ist richtig?','Passwort: vergessen?','Der Token ist ungültig!','Secret: Hausrezept','Schlüssel: Hintertür']){
  const r=await call('/api/agent/kitchen/chat',{question});
  assert.ok(r.calls.some(c=>c.path==='/v1/messages'),question);
 }
 const noted=await call('/api/agent/sortiment/chat',{question:'Übernimm alles',history:[{role:'user',content:`📎 karte.pdf\nKey: ${key}`},{role:'assistant',content:'Entwurf.'}]});
 assert.ok(noModel(noted),'a key in the note of a file message is still caught');
 // The kitchen gets the message without the card.
 const k=await call('/api/agent/kitchen/chat',{question:`Token: ${key}`},{role:'kitchen'});
 assert.ok(noModel(k));assert.equal(k.body.guide,undefined);assert.match(k.body.answer,/^Bitte keine Zugangsdaten in den Chat schreiben\. /);
 // An order number or "warum" alone still gets the model's answer.
 const plain=await call('/api/agent/kitchen/chat',{question:'Was ist mit 512, warum dauert das?'});
 assert.ok(plain.calls.some(c=>c.path==='/v1/messages'));assert.equal(plain.body.answer,'Antwort.');
});

test('Worker: a read-only role in the orders (cashier, service) gets the answer but no proposal card; the kitchen keeps them',async()=>{
 const anthropic=()=>message([{type:'text',text:'Nr. 512 kann angenommen werden.'},{type:'tool_use',id:'t1',name:'propose_accept_order',input:{orderNumber:512}}]);
 for(const role of ['cashier','staff']){
  const s=await call('/api/agent/kitchen/status',{},{role});
  assert.deepEqual(s.body,{active:true,access:'read'},role);
  const r=await call('/api/agent/kitchen/chat',{question:'Nimm 512 an'},{role,anthropic});
  assert.equal(r.status,200);assert.match(r.body.answer,/512/);
  assert.deepEqual(r.body.proposals,[],`${role}: no card to accept`);
 }
 const k=await call('/api/agent/kitchen/chat',{question:'Nimm 512 an'},{role:'kitchen',anthropic});
 assert.equal(k.body.proposals.length,1,'the kitchen proposes');
 assert.deepEqual((await call('/api/agent/kitchen/status',{},{role:'kitchen'})).body,{active:true,access:'propose'});
});

test('Worker: customer data in clear text in the question, the history or the orders read never reaches the model',async()=>{
 const clear=['+49 170 2223334','erika.mustermann@example.invalid','DE89 3704 0044 0532 0130 00','Musterstraße 12'];
 const orders=()=>ok({role:'owner',receiptsEnabled:false,orders:[order({orderType:'delivery',customerName:'Erika Mustermann',customerPhone:'+49 170 2223334',
  deliveryAddress:'Musterstraße 12, 50667 Köln',notes:'Bitte anrufen: +49 170 2223334, erika.mustermann@example.invalid'})]});
 const r=await call('/api/agent/kitchen/chat',{question:'Was ist mit 512? Kundin: +49 170 2223334, IBAN DE89 3704 0044 0532 0130 00',
  history:[{role:'user',text:'Mail an erika.mustermann@example.invalid'},{role:'agent',text:'Musterstraße 12, 50667 Köln'}]},{orders});
 assert.equal(r.status,200);
 const sent=r.calls.filter(c=>c.path==='/v1/messages').map(c=>c.body);
 assert.equal(sent.length,1);
 for(const v of clear)assert.ok(!sent[0].includes(v),v);
 const body=JSON.parse(sent[0]);
 assert.deepEqual(gate.clearValues(body.messages.flatMap(m=>typeof m.content==='string'?[m.content]:m.content.filter(b=>b.type==='text').map(b=>b.text))),[]);
});
