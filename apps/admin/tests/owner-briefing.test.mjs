// Chef-Briefing (src/ownerBriefingModel.ts, docs/CHEF_BRIEFING.md): the lines of the briefing, the e-mail and the links
// into the admin from the figures owner_briefing_v1 answers. Synthetic fixtures only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {JSDOM}=require('jsdom');
const {createElement:h}=await import(import.meta.resolve('react'));
const {renderToStaticMarkup}=await import(import.meta.resolve('react-dom/server'));
const M=await loadModule('../src/ownerBriefingModel.ts');
const worker=(await loadModule('../src/worker.ts')).default;
const R=await loadModule('../src/roleModel.ts');
const UI=await loadModule('../src/OwnerBriefing.tsx');
const {default:ChefChat}=await loadModule('../src/ChefChat.tsx');
const render=(Component,props={})=>{const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(h(Component,props))}</body>`).window.document;return {doc,$:s=>doc.querySelector(s),$$:s=>[...doc.querySelectorAll(s)]}};
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();

// The figures of supabase/tests/owner_briefing (restaurant A, Tuesday 24.11.2026).
const FACTS={version:1,tenantName:'CB Restaurant A',timezone:'Europe/Berlin',day:'2026-11-24',
 sales:{revenueCents:6500,orders:5,cancelled:1,channels:[{channel:'counter',orders:3,revenueCents:2500},{channel:'online',orders:1,revenueCents:2500},{channel:'kiosk',orders:1,revenueCents:1500}],lastWeek:{revenueCents:5000,orders:1}},
 open:{orders:2,unpaid:1,paymentAlerts:0},
 haccp:{devices:2,openDay:true,missing:[{round:'closing',devices:1}],outOfLimit:1,outOfLimitPlaces:['Hackfleisch']},
 documents:{received:2,letters:1,toReview:2,sendFailed:1},staff:{formsOpen:1,formsToCheck:1,hours:null},zReport:null};

test('items: sales with channels and the week before, then what needs a person, each with its admin page',()=>{
 const f=M.parseBriefing(FACTS);
 const items=M.briefingItems(f);
 assert.equal(items[0].title,'Umsatz: 65,00 € aus 5 Bestellungen');
 assert.equal(items[0].detail,'Theke 25,00 € (3) · Online 25,00 € (1) · Kiosk 15,00 € (1) · Vorwoche 50,00 € (+30 %) · 1 storniert');
 assert.deepEqual(items.map(i=>[i.id,i.tone,i.view]),[
  ['sales','info','statistics'],['open-orders','warn','orders'],['haccp-closing','danger','haccp'],['haccp-limit','warn','haccp'],
  ['documents-failed','danger','documents'],['documents-new','info','documents'],['documents-review','warn','documents'],
  ['staff-check','warn','staff'],['staff-open','info','staff']]);
 assert.equal(M.attentionCount(items),6);
 assert.equal(M.briefingHeadline(f),'Guten Morgen! So lief Dienstag, 24.11. – 6 Punkte brauchen dich.');
});

test('a quiet day says so; malformed answers become zero, never a crash',()=>{
 const quiet=M.parseBriefing({day:'2026-11-23',tenantName:'X',sales:{revenueCents:0,orders:0},haccp:{openDay:false}});
 assert.deepEqual(M.briefingItems(quiet).map(i=>i.title),['Kein Umsatz, keine Bestellung','Sonst nichts Auffälliges']);
 assert.equal(M.parseBriefing({day:'gestern'}),null);
 assert.equal(M.parseBriefing(null),null);
 const odd=M.parseBriefing({day:'2026-11-24',sales:{orders:-3,channels:[{channel:1}]},haccp:{missing:[{round:'x',devices:2}]}});
 assert.equal(odd.sales.orders,0);assert.deepEqual(odd.sales.channels,[]);assert.deepEqual(odd.haccp.missing,[]);
});

test('e-mail: subject, links into the admin only over https, HTML escaped, no personal data beyond the figures',()=>{
 const mail=M.briefingEmail(M.parseBriefing({...FACTS,tenantName:'A <b>&</b>'}),'https://admin.example.invalid/irgendwo?x=1');
 assert.equal(mail.subject,'Chef-Briefing A <b>&</b>: Dienstag, 24.11. · 65,00 € · 6 Punkte offen');
 assert.match(mail.text,/https:\/\/admin\.example\.invalid\/\?ansicht=haccp/);
 assert.match(mail.text,/ansicht=chef/);
 assert.ok(mail.html.includes('A &lt;b&gt;&amp;&lt;/b&gt;'));
 assert.ok(!mail.html.includes('<b>&</b>'));
 assert.equal(M.briefingLink('http://admin.example.invalid','haccp'),null);
 assert.equal(M.briefingLink(undefined,'haccp'),null);
 const plain=M.briefingEmail(M.parseBriefing(FACTS),null);
 assert.ok(!plain.text.includes('http'));
});

test('deep link and settings: only views of the admin; the classic admin unless an owner or admin chose the Chef-Chat',()=>{
 assert.equal(M.viewFromSearch('?ansicht=haccp',R.isView),'haccp');
 assert.equal(M.viewFromSearch('?ansicht=plattform',R.isView),null);
 assert.equal(M.viewFromSearch('',R.isView),null);
 assert.deepEqual(M.parseBriefingSettings({available:false,startPage:'chef',briefingEmail:true}),{available:false,startPage:'admin',briefingEmail:false,sendHour:7,lastRun:null});
 assert.equal(M.parseBriefingSettings({available:true,startPage:'chef',sendHour:4}).sendHour,7);
 assert.ok(R.viewsForRole('owner').includes('chef')&&R.viewsForRole('admin').includes('chef'));
 for(const role of ['staff','cashier','kitchen','driver'])assert.ok(!R.viewsForRole(role).includes('chef'),role);
 assert.equal(R.startViewForRole('owner'),'overview');
 assert.equal(M.lastRunText({runDate:'2026-11-25',checkedAt:'x',sent:2,errorCode:null,retrying:false}),'Mittwoch, 25.11.: an 2 Personen gesendet.');
 assert.equal(M.parseBriefingSettings({available:true,lastRun:{runDate:null,checkedAt:'x',sent:1,errorCode:'resend_503',retrying:true}}).lastRun.retrying,true);
 assert.equal(M.parseBriefingSettings({available:true,lastRun:{runDate:null,checkedAt:'x',sent:1,errorCode:'resend_503'}}).lastRun.retrying,false);
});

test('last run: a retry is promised only while the database says one still comes before noon; otherwise what to check',()=>{
 const run=(errorCode,more={})=>M.lastRunText({runDate:'2026-11-25',checkedAt:'x',sent:0,errorCode,retrying:false,...more});
 assert.equal(run('resend_503',{runDate:null,sent:1,retrying:true}),'Zuletzt: nur an 1 Person gesendet (resend_503). Es wird bis 12 Uhr erneut versucht.');
 assert.equal(run('resend_unreachable',{runDate:null}),'Zuletzt: nicht gesendet (resend_unreachable). Der E-Mail-Dienst war bis 12 Uhr nicht erreichbar. Das nächste Briefing kommt morgen früh.');
 assert.equal(run('resend_403'),'Mittwoch, 25.11.: nicht gesendet (resend_403). Bitte die Absender-Domain beim E-Mail-Dienst (Resend) prüfen. Das nächste Briefing kommt morgen früh.');
 assert.equal(run('recipient_invalid',{sent:1}),'Mittwoch, 25.11.: nur an 1 Person gesendet (recipient_invalid). Bitte die E-Mail-Adresse der Anmeldung prüfen. Das nächste Briefing kommt morgen früh.');
 assert.match(run('facts_invalid'),/Support/);
 assert.equal(run('exception',{runDate:null}),'Zuletzt: nicht gesendet (exception). Beim Erstellen ist ein Fehler aufgetreten. Bitte den Support informieren. Das nächste Briefing kommt morgen früh.');
 for(const code of ['resend_429','resend_502'])assert.match(run(code,{runDate:null}),/Der E-Mail-Dienst war bis 12 Uhr nicht erreichbar\./,code);
 assert.match(run('resend_400'),/Absender-Domain/);
 for(const code of ['resend_400','resend_403','resend_422','recipient_invalid','facts_invalid','resend_409'])assert.ok(!M.briefingRetryable(code),code);
 for(const code of ['resend_unreachable','resend_429','resend_500','resend_503','exception'])assert.ok(M.briefingRetryable(code),code);
 for(const code of ['resend_403','recipient_invalid','facts_invalid','resend_503'])assert.doesNotMatch(run(code),/erneut versucht/,code);
});

// The admin Worker's morning run (worker.scheduled), with Supabase and Resend mocked; no network.
const TENANT='f3000000-0000-4000-8000-00000000000a';
const CLAIM={tenantId:TENANT,tenantName:'CB Restaurant A',runDate:'2026-11-25',facts:FACTS,recipients:[
 {userId:'u-1',email:'owner-a@example.invalid'},{userId:'u-2',email:'admin-a@example.invalid'},{userId:'u-3',email:'second-a@example.invalid'}]};
async function morningRun(resendStatuses){
 const calls=[],logs=[],waits=[],prev=globalThis.fetch,keep={log:console.log,warn:console.warn,error:console.error};
 const json=(v,status=200)=>new Response(v===undefined?null:JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
 globalThis.fetch=async(url,init={})=>{
  const u=String(url),body=init.body?JSON.parse(init.body):null;calls.push({url:u,headers:init.headers??{},body});
  if(u==='https://api.resend.com/emails'){const status=resendStatuses.shift();return status===null?Promise.reject(new TypeError('network')):json({id:'m'},status)}
  if(u.endsWith('/rpc/claim_owner_briefings_v1'))return json([CLAIM]);
  if(u.endsWith('/rpc/record_owner_briefing_run_v1'))return new Response(null,{status:204});
  return json([]);
 };
 for(const level of ['log','warn','error'])console[level]=(...a)=>logs.push(a.map(String).join(' '));
 try{
  await worker.scheduled(undefined,{VITE_SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service',RESEND_API_KEY:'re_key',BRIEFING_FROM:'Usta <usta@example.invalid>'},{waitUntil:p=>waits.push(p)});
  await Promise.all(waits);
 }finally{globalThis.fetch=prev;Object.assign(console,keep)}
 return {mails:calls.filter(c=>c.url==='https://api.resend.com/emails'),record:calls.find(c=>c.url.endsWith('/rpc/record_owner_briefing_run_v1'))?.body,logs};
}

test('morning run: one mail per person with a key per restaurant, day and person; all delivered is recorded as sent',async()=>{
 const {mails,record,logs}=await morningRun([200,200,200]);
 assert.deepEqual(mails.map(m=>m.headers['idempotency-key']),[`owner-briefing/${TENANT}/2026-11-25/u-1`,`owner-briefing/${TENANT}/2026-11-25/u-2`,`owner-briefing/${TENANT}/2026-11-25/u-3`]);
 assert.deepEqual(mails.map(m=>m.body.to),[['owner-a@example.invalid'],['admin-a@example.invalid'],['second-a@example.invalid']]);
 assert.deepEqual(record,{p_tenant_id:TENANT,p_sent:3,p_error_code:null,p_retry:false});
 assert.doesNotMatch(logs.join('\n'),/@example\.invalid/);
});

test('morning run retried after the figures moved on: Resend\'s 409 for a used key counts as sent, only the rest is retried',async()=>{
 // The retry of a day given back: the first two people got the mail an hour ago (their key is used, the figures changed).
 let run=await morningRun([409,409,200]);
 assert.deepEqual(run.record,{p_tenant_id:TENANT,p_sent:3,p_error_code:null,p_retry:false});
 run=await morningRun([200,409,503]);
 assert.deepEqual(run.record,{p_tenant_id:TENANT,p_sent:2,p_error_code:'resend_503',p_retry:true});
 run=await morningRun([200,null,200]);
 assert.deepEqual(run.record,{p_tenant_id:TENANT,p_sent:2,p_error_code:'resend_unreachable',p_retry:true});
 run=await morningRun([403,403,403]);
 assert.deepEqual(run.record,{p_tenant_id:TENANT,p_sent:0,p_error_code:'resend_403',p_retry:false},'a refused sender is not retried');
 assert.doesNotMatch(run.logs.join('\n'),/@example\.invalid/);
});

// The components (OwnerBriefing.tsx, ChefChat.tsx), rendered with react-dom/server; no browser, no network.
const STATE={facts:M.parseBriefing(FACTS)};
const OWNER=R.viewsForRole('owner');
const SETTINGS={available:true,startPage:'chef',briefingEmail:true,sendHour:6,lastRun:{runDate:'2026-11-25',checkedAt:'2026-11-25T05:05:00Z',sent:2,errorCode:null,retrying:false}};

test('card: headline, every line with "Öffnen" only into pages the role may open, the rule line; loading and error',()=>{
 const {$,$$}=render(UI.BriefingCard,{state:STATE,allowed:OWNER,onOpen(){}});
 assert.equal(text($('.briefing-headline')),'Guten Morgen! So lief Dienstag, 24.11. – 6 Punkte brauchen dich.');
 assert.equal($$('.briefing-row').length,9);
 assert.equal($$('.briefing-row button').length,9);
 assert.match(text($('.briefing-foot')),/Usta meldet nur und schlägt vor/);
 assert.match(text($('.panel-head')),/6 offen/);
 const staff=render(UI.BriefingCard,{state:STATE,allowed:R.viewsForRole('staff'),onOpen(){}});
 assert.deepEqual(staff.$$('.briefing-row button').map(b=>b.getAttribute('aria-label').replace('Öffnen: ','')),
  ['2 Bestellungen nicht abgeschlossen','Temperaturen: Schluss-Runde fehlt bei 1 Kühlgerät','1 Wert außerhalb des Grenzwerts']);
 const compact=render(UI.BriefingCard,{state:STATE,allowed:OWNER,onOpen(){},compact:true,onOpenChat(){}});
 assert.equal(compact.$$('.briefing-row').length,5);
 assert.equal(text(compact.$('.briefing-more')),'4 weitere Punkte im Chef-Chat');
 assert.ok(compact.$$('button').some(b=>text(b)==='Chef-Chat öffnen'));
 assert.match(text(render(UI.BriefingCard,{state:null,allowed:OWNER,onOpen(){}}).$('.panel-body')),/Wird geladen/);
 assert.match(text(render(UI.BriefingCard,{state:{error:'Das Briefing konnte nicht geladen werden.'},allowed:OWNER,onOpen(){}}).$('.panel-body')),/nicht geladen/);
});

test('chat: Usta\'s first message of the day; nothing while loading or failed',()=>{
 const {$,$$}=render(UI.BriefingMessage,{state:STATE,allowed:OWNER,onOpen(){}});
 assert.equal($('.briefing-message').getAttribute('aria-label'),'Chef-Briefing Dienstag, 24.11.');
 assert.ok($('.agent-av'),'Usta\'s avatar');
 assert.equal($$('.briefing-row').length,9);
 assert.equal(renderToStaticMarkup(h(UI.BriefingMessage,{state:null,allowed:OWNER,onOpen(){}})),'');
 assert.equal(renderToStaticMarkup(h(UI.BriefingMessage,{state:{error:'x'},allowed:OWNER,onOpen(){}})),'');
});

test('Chef-Chat page and settings: start page, e-mail to the login address, the hour 5–11, the last run; nothing for other roles',()=>{
 const briefing={settings:SETTINGS,briefing:STATE,save:async()=>null};
 const {$,$$}=render(ChefChat,{briefing,allowed:OWNER,onNavigate(){},userEmail:'chef@example.invalid'});
 assert.equal(text($('h1')),'Chef-Chat');
 assert.deepEqual($$('.chef-quick-grid button').map(text),['Übersicht','Bestellungen','Temperaturen','Belege','Statistiken','Personal']);
 assert.equal(text($('[role="radiogroup"] [aria-checked="true"]')),'Chef-Chat');
 assert.ok($('input[role="switch"]').hasAttribute('checked'));
 assert.match(text($('.switch')),/an chef@example\.invalid/);
 assert.deepEqual($$('select option').map(o=>o.value),['5','6','7','8','9','10','11']);
 assert.equal($('select option[selected]')?.value,'6');
 assert.match(text($('.briefing-settings')),/Mittwoch, 25\.11\.: an 2 Personen gesendet\./);
 assert.equal(renderToStaticMarkup(h(UI.BriefingSettingsPanel,{briefing:{settings:{...SETTINGS,available:false},briefing:null,save:async()=>null}})),'');
});
