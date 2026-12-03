// System → Agenten (UX v2, src/AgentsPage.tsx + src/agentsModel.ts): the five tabs in the state "Noch nicht aktiv"
// (agent card, disabled Not-Aus, empty "Wartet auf dich", the rights seed with locked rows, knowledge sources, the
// 30 € budget), the live Verlauf from the audit trail (shared auditModel + ui/Timeline) and the live Verbrauch from
// get_ai_usage_month_v1 / set_ai_budget_v1 (mocked rpc). Model as pure functions, the page mounted in jsdom with a fake
// database. No browser, no network: the test also fails if the page calls fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
import {mountComponent} from './mount-shell.mjs';

const m=await loadModule('../src/agentsModel.ts');
const audit=await loadModule('../src/auditModel.ts');
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
const NOW=new Date(2026,9,31,12,0);
const at=(day,hour,minute)=>new Date(2026,9,day,hour,minute).toISOString();
const EVENTS=[
 {id:'e1',created_at:at(31,10,42),actor_role:'owner',source:'admin_ui',action:'promotion.updated',target:'p1',previous:{name:'Köfte-Duo',trigger:'automatic',isActive:'false'},next:{name:'Köfte-Duo',trigger:'automatic',isActive:'true'}},
 {id:'e2',created_at:at(30,22,10),actor_role:'admin',source:'api',action:'member.added',target:'u2',previous:null,next:{email:'selin@koefteman.example',role:'staff'}},
 {id:'e3',created_at:at(28,14,5),actor_role:'owner',source:'admin_ui',action:'loyalty_settings.updated',target:'t1',previous:null,next:null},
];
const USAGE_ZERO={month:'2026-11',usedEur:0,budgetEur:30,remainingEur:30,paused:false,resetsAt:'2026-12-01T00:00:00+01:00',canChangeBudget:true,byFeature:[]};
const usageRpc=(answers={})=>{const calls=[];return {calls,rpc(name,args){calls.push([name,args]);const a=answers[name]??{data:USAGE_ZERO,error:null};
 return Promise.resolve(typeof a==='function'?a(args):a)}}};
const fakeDb=(result,log=[],rpc=usageRpc())=>({log,rpc:rpc.rpc,from(table){log.push(['from',table]);const q={select(c){log.push(['select',c]);return q},eq(k,v){log.push(['eq',k,v]);return q},
 order(k,o){log.push(['order',k,o]);return q},limit(n){log.push(['limit',n]);return Promise.resolve(result)}};return q}});

async function mountPage(props={},options){
 const fetches=[];
 const savedFetch=globalThis.fetch;
 globalThis.fetch=(...args)=>{fetches.push(args);return Promise.reject(new Error('no network in the inactive agent page'))};
 const page=await mountComponent('AgentsPage.tsx',{db:fakeDb({data:EVENTS,error:null}),tenantId:'t1',tenantName:'Köfteman',now:NOW,...props},options);
 const tab=label=>page.$$('[role="tab"]').find(t=>text(t)===label);
 return {...page,fetches,tab,panel:()=>page.$('[role="tabpanel"]'),
  async done(){await page.done();globalThis.fetch=savedFetch}};
}

test('rights seed: the start matrix of the concept (section 4), Team, payment data and refunds locked, modes from strict to loose',()=>{
 assert.equal(m.PERMISSION_SEED.length,21);
 assert.deepEqual(m.PERMISSION_SEED.slice(0,2).map(r=>[r.area,r.mode]),[['Bestellungen','approve'],['Sortiment','approve']]);
 assert.deepEqual(m.PERMISSION_SEED.filter(m.isLocked).map(r=>r.area),['Team & Rollen','Zahlungsanbieter & Zugangsdaten','Stornos & Erstattungen']);
 assert.equal(m.PERMISSION_SEED.find(r=>r.area==='Belege (Eingang)').mode,'auto');
 for(const area of ['Statistiken','Kunden','Kasse & Kassenbuchungen'])assert.equal(m.PERMISSION_SEED.find(r=>r.area===area).mode,'read',area);
 assert.deepEqual(m.SELECTABLE_MODES.map(k=>m.AGENT_MODES[k].label),['Automatisch','Mit Freigabe','Nur lesen']);
 assert.equal(m.AGENT_MODES.off.label,'Gesperrt');
 assert.ok(!m.SELECTABLE_MODES.includes('off'),'Gesperrt is never a choice');
});

test('budget: 30 € a month, "12,00 von 30,00 €", the bar in whole percent, capped at 100 %, 0 € full at once',()=>{
 assert.equal(m.AGENT_BUDGET_CENTS,3000);
 assert.deepEqual(m.budgetUse(0),{percent:0,label:'0,00 von 30,00 €'});
 assert.deepEqual(m.budgetUse(1200),{percent:40,label:'12,00 von 30,00 €'});
 assert.deepEqual(m.budgetUse(3500),{percent:100,label:'35,00 von 30,00 €'});
 assert.deepEqual(m.budgetUse(0,0),{percent:100,label:'0,00 von 0,00 €'});
 assert.equal(m.monthName(NOW),'Oktober');
 assert.equal(m.usageMonthName('2026-11',NOW),'November');
 assert.equal(m.usageMonthName('',NOW),'Oktober');
 assert.equal(m.resumesOn('2026-12'),'1. Januar');
 assert.equal(m.resumesOn('x'),null);
});

test('usage: the RPC answer in cents, per-function rows with labels, calls summed; incomplete answers rejected',()=>{
 const u=m.parseUsage({...USAGE_ZERO,usedEur:12.345,budgetEur:'30.00',remainingEur:17.66,paused:false,canChangeBudget:false,
  byFeature:[{feature:'chat',calls:3,inputTokens:1200,outputTokens:300,costEur:12.3},{feature:'embedding',calls:40,inputTokens:90000,outputTokens:0,costEur:0.05}]});
 assert.deepEqual({...u,byFeature:u.byFeature.map(f=>[f.label,f.calls,f.costCents])},{month:'2026-11',usedCents:1235,budgetCents:3000,remainingCents:1766,
  paused:false,canChangeBudget:false,calls:43,byFeature:[['Wissenssuche (Antworten)',3,1230],['Wissen einlesen (Embeddings)',40,5]]});
 assert.deepEqual(m.parseUsage({usedEur:3,budgetEur:30,byFeature:[{feature:'receipt',calls:1,inputTokens:1500,outputTokens:400,costEur:0.007}]}).byFeature.map(f=>[f.feature,f.label]),
  [['receipt','Belege auslesen']],'receipt readings (Belege) have their own label');
 const usta=m.parseUsage({usedEur:0.5,budgetEur:30,byFeature:[{feature:'agent',calls:8,inputTokens:47452,outputTokens:6442,costEur:0.01},
  {feature:'agent.import',calls:1,inputTokens:3000,outputTokens:900,cacheWriteTokens:2000,cacheReadTokens:0,costEur:0.02},
  {feature:'agent.orders',calls:2,inputTokens:500,outputTokens:70,cacheWriteTokens:2000,cacheReadTokens:2400,costEur:0.01},
  {feature:'agent.sortiment',calls:1,inputTokens:900,outputTokens:60,costEur:0.01}]}).byFeature;
 assert.deepEqual(usta.map(f=>[f.label,f.cacheWriteTokens,f.cacheReadTokens]),[['Usta (Bestellungen und Sortiment, bis 03.11.2026)',0,0],
  ['Usta – Import (Foto, PDF, Word)',2000,0],['Usta – Bestellungen',2000,2400],['Usta – Sortiment',0,0]],'Usta\'s three areas apart, with their cache tokens');
 assert.deepEqual(m.parseUsage({usedEur:0,budgetEur:30}).byFeature,[],'byFeature is optional');
 assert.equal(m.parseUsage(null),null);
 assert.equal(m.parseUsage({month:'2026-11'}),null);
});

test('budget input: euros with comma or point, at most two decimals, 0 to 10.000 €; RPC errors in the owner\'s words',()=>{
 assert.deepEqual(['30','45,50','45.5',' 12,05 € ','0','10.000','10000,00'].map(v=>m.parseBudgetInput(v).cents),[3000,4550,4550,1205,0,1000000,1000000]);
 for(const bad of ['','abc','-5','12,345','1e3'])assert.match(m.parseBudgetInput(bad).error,/Betrag in Euro/,bad);
 assert.match(m.parseBudgetInput('10000,01').error,/höchstens 10\.000 €/);
 assert.equal(m.budgetError({hint:'owner_role',message:'Only owners may change the AI budget'}),'Nur der Inhaber kann das Budget ändern.');
 assert.match(m.budgetError({hint:'invalid_budget'}),/zwischen 0 und 10\.000 €/);
 assert.equal(m.budgetError({message:'tenant inactive'}),'tenant inactive');
 assert.equal(m.budgetError(null),'Keine Verbindung zur Datenbank.');
});

test('knowledge: six sources',()=>{
 assert.deepEqual(m.KNOWLEDGE_SOURCES.map(s=>s.key),['documents','menu','legal','mailbox','orders','handbook']);
});

test('Verlauf filters: who (Alle · Agent · Mensch) and the area of the record, over the shared timeline entries',()=>{
 const me={userId:null,initials:'DK'};
 const entries=[...EVENTS.map(e=>audit.auditEntry(e,me,NOW.getTime())),audit.auditEntry({...EVENTS[0],id:'a1',source:'ai'},me,NOW.getTime())];
 assert.deepEqual(entries.map(e=>[e.who,e.object]),[['human','Aktion'],['human','Team'],['human',null],['agent','Aktion']]);
 assert.deepEqual(m.filterTimeline(entries,'agent','').map(e=>e.id),['a1']);
 assert.deepEqual(m.filterTimeline(entries,'human','').map(e=>e.id),['e1','e2','e3']);
 assert.deepEqual(m.filterTimeline(entries,'all','Team').map(e=>e.id),['e2']);
 assert.deepEqual(m.filterTimeline(entries,'human','Aktion').map(e=>e.id),['e1']);
 assert.deepEqual(m.timelineAreas(entries),['Aktion','Team'],'records without an area are not offered');
});

test('page: v2 head and the five underline tabs; arrow keys, Home and End move between them',async()=>{
 const page=await mountPage();
 try{
  assert.equal(text(page.$('h1')),'Agenten');
  assert.equal(text(page.$('.page-header p')),'Was der Agent darf, was er weiß, was er getan hat.');
  assert.deepEqual(page.$$('[role="tab"]').map(text),['Übersicht','Berechtigungen','Wissen','Verlauf','Verbrauch']);
  assert.equal(page.$('[role="tab"][aria-selected="true"]').textContent,'Übersicht');
  assert.equal(page.panel().getAttribute('aria-labelledby'),page.tab('Übersicht').id);
  assert.equal(page.tab('Übersicht').getAttribute('aria-controls'),page.panel().id);
  assert.deepEqual(page.$$('[role="tab"]').map(t=>t.tabIndex),[0,-1,-1,-1,-1]);
  const list=page.$('[role="tablist"]');
  await page.key({key:'ArrowRight'},list);
  assert.equal(page.$('[role="tab"][aria-selected="true"]').textContent,'Berechtigungen');
  assert.equal(page.doc.activeElement,page.tab('Berechtigungen'));
  await page.key({key:'End'},list);
  assert.equal(page.$('[role="tab"][aria-selected="true"]').textContent,'Verbrauch');
  await page.key({key:'ArrowRight'},list);
  assert.equal(page.$('[role="tab"][aria-selected="true"]').textContent,'Übersicht');
  await page.key({key:'ArrowLeft'},list);
  assert.equal(page.$('[role="tab"][aria-selected="true"]').textContent,'Verbrauch');
  await page.key({key:'Home'},list);
  assert.equal(page.$('[role="tab"][aria-selected="true"]').textContent,'Übersicht');
 }finally{await page.done()}
});

test('Übersicht: agent card "Noch nicht aktiv" (EU-Hosting, no Frankfurt), zero figures, Not-Aus disabled with the reason, nothing waiting',async()=>{
 const page=await mountPage();
 try{
  const hero=page.$('.agent-hero');
  assert.equal(text(hero.querySelector('.agent-hero-name strong')),'Restaurant-Agent Köfteman');
  assert.equal(text(hero.querySelector('.agent-hero-name span')),'EU-Hosting · kein Training mit deinen Daten · Gedächtnis nur in deiner Datenbank');
  assert.doesNotMatch(text(page.panel()),/Frankfurt|Bereit\b|\bAktiv\b/);
  assert.equal(text(hero.querySelector('.badge')),'Noch nicht aktiv');
  assert.match(text(hero),/Der Agent wird gerade angebunden/);
  assert.deepEqual(page.$$('.agent-hero .agents-kpi').map(k=>[text(k.querySelector('dt')),text(k.querySelector('dd'))]),
   [['Aktionen · 7 Tage','0'],['automatisch','0'],['mit Freigabe','0'],['abgelehnt','0']]);
  const kill=page.button('Agent anhalten');
  assert.ok(kill.disabled,'Not-Aus is off while the agent does not run');
  assert.match(kill.className,/btn-danger/);
  assert.match(text(page.$('#'+kill.getAttribute('aria-describedby'))),/^Noch nicht aktiv: Der Agent läuft noch nicht/);
  assert.equal(text(page.$('.killswitch h2')),'Not-Aus');
  const headings=page.$$('.agents-card-head h2').map(text);
  assert.deepEqual(headings,['Wartet auf dich','Regeln aus deinen Korrekturen']);
  assert.match(text(page.$$('.agents-card')[1]),/Nichts wartet auf dich/);
  assert.equal(page.$('.nav-badge-agent'),null,'no agent count while there is nothing to approve');
  assert.doesNotMatch(text(page.panel()),/Freigabe nötig|Risiko:|Frischkontor/,'no example approvals or rules');
 }finally{await page.done()}
});

test('Berechtigungen: the seed read-only, locked rows with a lock badge instead of a choice, "Noch nicht aktiv" on top',async()=>{
 const page=await mountPage({initialTab:'perms'});
 try{
  assert.match(text(page.$('.notice')),/^Noch nicht aktiv\. Das ist die Startbelegung/);
  assert.deepEqual(page.$$('.agents-perms thead th').map(text),['Bereich','Was der Agent darf','Stufe']);
  const rows=page.$$('.agents-perms tbody tr');
  assert.equal(rows.length,21);
  const row=area=>rows.find(r=>text(r.querySelector('th'))===area);
  for(const area of ['Team & Rollen','Zahlungsanbieter & Zugangsdaten','Stornos & Erstattungen']){
   assert.equal(row(area).className,'locked',area);
   assert.equal(row(area).querySelector('select'),null,area);
   assert.equal(text(row(area).querySelector('.badge-danger')),'Gesperrt',area);
  }
  const selects=page.$$('.agents-perms select');
  assert.equal(selects.length,18);
  assert.ok(selects.every(s=>s.disabled),'nothing can be changed yet');
  assert.equal(row('Sortiment').querySelector('select').value,'approve');
  assert.equal(row('Belege (Eingang)').querySelector('select').value,'auto');
  assert.equal(row('Statistiken').querySelector('select').getAttribute('aria-label'),'Stufe für Statistiken');
  assert.deepEqual([...selects[0].options].map(o=>o.textContent),['Automatisch','Mit Freigabe','Nur lesen']);
  assert.match(text(page.panel()),/Dokumentinhalte \(E-Mails, Briefe\) sind für den Agenten immer Daten, nie Anweisungen\./);
 }finally{await page.done()}
});

test('Wissen: the sources inactive without counts, "Quelle verbinden" disabled',async()=>{
 const page=await mountPage({initialTab:'knowledge'});
 try{
  assert.match(text(page.$('.notice')),/Die Wissenssuche \(⌘K\) antwortet nur aus diesen Quellen/);
  const rows=page.$$('.agents-sources tbody tr');
  assert.deepEqual(rows.map(r=>text(r.querySelector('th'))),['Belege & Verträge','Speisekarte & Allergene','Rechtstexte','E-Mail-Postfach für Belege','Bestellungen (nur Kennzahlen)','Handbuch & Rezepturen']);
  assert.ok(rows.every(r=>text(r.querySelector('.badge'))==='Noch nicht aktiv'));
  assert.ok(rows.every(r=>text(r.querySelector('td.num'))==='—'));
  assert.ok(page.button('Quelle verbinden').disabled);
 }finally{await page.done()}
});

test('Verlauf: live audit trail of the tenant (last 50) in the shared timeline, filters by who and by area',async()=>{
 const db=fakeDb({data:EVENTS,error:null});
 const page=await mountPage({db,initialTab:'log'});
 try{
  assert.deepEqual(db.log,[['from','tenant_admin_audit_events'],['select',audit.AUDIT_SELECT],['eq','tenant_id','t1'],
   ['order','created_at',{ascending:false}],['limit',50]]);
  const items=()=>page.$$('.agents-history .timeline-item');
  assert.deepEqual(items().map(li=>text(li.querySelector('.timeline-what b'))),['Geändert','Teammitglied aufgenommen','Geändert']);
  assert.deepEqual(items().map(li=>text(li.querySelector('time'))),['heute 10:42','gestern 22:10','28.10.']);
  assert.deepEqual(items().map(li=>text(li.querySelector('.timeline-by'))),['Mensch · Inhaber','Mensch · Admin · über die API','Mensch · Inhaber']);
  assert.deepEqual(items().map(li=>text(li.querySelector('.avatar'))),['I','A','I']);
  assert.deepEqual(page.$$('.segmented [role="radio"]').map(text),['Alle','Agent','Mensch']);
  await page.click(page.$$('.segmented [role="radio"]')[1]);
  assert.equal(items().length,0);
  assert.match(text(page.$('.empty-state')),/Der Agent hat noch nichts geändert/);
  await page.click(page.$$('.segmented [role="radio"]')[2]);
  assert.equal(items().length,3);
  const area=page.$('select[aria-label="Bereich"]');
  assert.deepEqual([...area.options].map(o=>o.textContent),['Alle Bereiche','Aktion','Team']);
  await page.change(area,'Team');
  assert.deepEqual(items().map(li=>li.className+':'+text(li.querySelector('.timeline-what b'))),['timeline-item timeline-human:Teammitglied aufgenommen']);
 }finally{await page.done()}
 const failed=await mountPage({db:fakeDb({data:null,error:{message:'permission denied'}}),initialTab:'log'});
 try{
  assert.match(text(failed.$('.notice-danger')),/Verlauf nicht geladen\. permission denied/);
  assert.match(text(failed.$('.empty-state')),/Noch keine Änderungen/);
 }finally{await failed.done()}
});

test('Verlauf: without a now prop the day labels follow the clock on every render (past midnight "heute" becomes "gestern")',async()=>{
 const RealDate=globalThis.Date;
 let clock=NOW.getTime();
 globalThis.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[clock]))}static now(){return clock}};
 const page=await mountPage({now:undefined,initialTab:'log'});
 try{
  const times=()=>page.$$('.agents-history time').map(text);
  assert.deepEqual(times(),['heute 10:42','gestern 22:10','28.10.']);
  clock=new RealDate(2026,10,1,0,5).getTime();
  await page.rerender({tenantName:'Köfteman'});
  assert.deepEqual(times(),['gestern 10:42','30.10.','28.10.']);
 }finally{await page.done();globalThis.Date=RealDate}
});

const usageDb=answers=>{const rpc=usageRpc(answers);return {rpc,db:fakeDb({data:EVENTS,error:null},[],rpc)}};
// React tracks a text input's value: set it through the prototype setter, then fire "input" as typing does.
const type=async(page,el,value)=>{const set=Object.getOwnPropertyDescriptor(page.win.HTMLInputElement.prototype,'value').set;
 await page.change({set value(v){set.call(el,v)},dispatchEvent(){return el.dispatchEvent(new page.win.Event('input',{bubbles:true}))}},value)};
const kpis=page=>page.$$('.agents-kpis-3 .agents-kpi').map(k=>[text(k.querySelector('dt')),text(k.querySelector('dd'))]);

test('Verbrauch: with AI still off the RPC answers 0 and the page says so honestly; no page tab calls the network',async()=>{
 const {rpc,db}=usageDb();
 const page=await mountPage({db,initialTab:'usage'});
 try{
  assert.deepEqual(rpc.calls,[['get_ai_usage_month_v1',{p_tenant_id:'t1'}]]);
  assert.deepEqual(kpis(page),[['Anfragen · November','0'],['Kosten · November','0,00 €'],['Belege-Speicher','—']]);
  assert.match(text(page.$('.agents-kpis-3')),/Budget: 30,00 € \/ Monat/);
  assert.equal(text(page.$('.agents-budget-head strong')),'0,00 von 30,00 €');
  const bar=page.$('[role="progressbar"]');
  assert.equal(bar.getAttribute('aria-valuenow'),'0');
  assert.equal(bar.querySelector('i').style.width,'0%');
  assert.match(text(page.panel()),/Bei 100 % pausiert der Agent automatisch bis Monatsende oder bis du das Budget erhöhst\./);
  assert.match(text(page.$('.agents-usage-empty')),/^Noch kein KI-Verbrauch im November\. Solange die KI-Funktionen ausgeschaltet sind, entstehen keine Kosten/);
  assert.equal(page.$('.agents-usage'),null,'no breakdown table without usage');
  assert.equal(page.$('.agents-paused'),null);
  for(const label of ['Übersicht','Berechtigungen','Wissen','Verlauf','Verbrauch'])await page.click(page.tab(label));
  assert.deepEqual(page.fetches,[],'the page never calls the network directly');
 }finally{await page.done()}
});

test('Verbrauch: "12 von 30 €" with the per-function breakdown; at 100 % paused with the restart date',async()=>{
 const byFeature=[{feature:'chat',calls:2,inputTokens:5400,outputTokens:900,costEur:11.9},{feature:'embedding',calls:120,inputTokens:640000,outputTokens:0,costEur:0.1},
  {feature:'agent.orders',calls:3,inputTokens:500,outputTokens:70,cacheWriteTokens:2000,cacheReadTokens:2400,costEur:0.01}];
 const {db}=usageDb({get_ai_usage_month_v1:{data:{...USAGE_ZERO,usedEur:12,remainingEur:18,byFeature},error:null}});
 const page=await mountPage({db,initialTab:'usage'});
 try{
  assert.equal(text(page.$('.agents-budget-head strong')),'12,00 von 30,00 €');
  assert.equal(page.$('[role="progressbar"]').getAttribute('aria-valuenow'),'40');
  assert.deepEqual(kpis(page).slice(0,2),[['Anfragen · November','125'],['Kosten · November','12,00 €']]);
  assert.deepEqual(page.$$('.agents-usage tbody tr').map(r=>[...r.children].map(text)),
   [['Wissenssuche (Antworten)','2','5.400 / 900','11,90 €'],['Wissen einlesen (Embeddings)','120','640.000 / 0','0,10 €'],
    ['Usta – Bestellungen','3','500 / 70Cache: 2.000 geschrieben / 2.400 gelesen','0,01 €']]);
  assert.equal(page.$('.agents-usage-empty'),null);
 }finally{await page.done()}
 const paused=await mountPage({db:usageDb({get_ai_usage_month_v1:{data:{...USAGE_ZERO,usedEur:30.4,remainingEur:0,paused:true,canChangeBudget:false},error:null}}).db,initialTab:'usage'});
 try{
  assert.match(text(paused.$('.agents-paused')),/^Der Agent ist pausiert\. Das KI-Budget für November ist aufgebraucht\. Er läuft wieder ab 1\. Dezember oder sobald der Inhaber das Budget erhöht\./);
  assert.equal(paused.$('[role="progressbar"]').getAttribute('aria-valuenow'),'100');
  assert.match(paused.$('[role="progressbar"]').getAttribute('aria-valuetext'),/pausiert$/);
  assert.match(paused.$('.agents-budget').className,/is-paused/);
 }finally{await paused.done()}
});

test('Verbrauch: admins see the budget read-only; a failed load says so instead of showing numbers',async()=>{
 const {rpc,db}=usageDb({get_ai_usage_month_v1:{data:{...USAGE_ZERO,canChangeBudget:false},error:null}});
 const page=await mountPage({db,initialTab:'usage'});
 try{
  const change=page.button('Budget ändern');
  assert.ok(change.disabled);
  assert.equal(text(page.$('#'+change.getAttribute('aria-describedby'))),'Nur der Inhaber kann das Budget ändern.');
  await page.click(change);
  assert.equal(page.$('.agents-budget-form'),null);
  assert.deepEqual(rpc.calls.map(c=>c[0]),['get_ai_usage_month_v1']);
 }finally{await page.done()}
 const failed=await mountPage({db:usageDb({get_ai_usage_month_v1:{data:null,error:{message:'Only owners and admins may see the AI usage'}}}).db,initialTab:'usage'});
 try{
  assert.match(text(failed.$('.notice-danger')),/^Verbrauch nicht geladen\. Only owners and admins may see the AI usage/);
  assert.deepEqual(kpis(failed).map(k=>k[1]),['—','—','—']);
  assert.equal(text(failed.$('.agents-budget-head strong')),'—');
  assert.equal(failed.button('Budget ändern'),undefined);
 }finally{await failed.done()}
});

test('Verbrauch: the owner changes the budget only after confirming; set_ai_budget_v1 answer replaces the figures, errors shown',async()=>{
 let answer={data:{...USAGE_ZERO,budgetEur:50,remainingEur:50},error:null};
 const {rpc,db}=usageDb({set_ai_budget_v1:()=>answer});
 const page=await mountPage({db,initialTab:'usage'});
 try{
  await page.click(page.button('Budget ändern'));
  const input=page.$('.agents-budget-form input');
  assert.equal(input.value,'30');
  await type(page,input,'abc');
  await page.click(page.button('Weiter'));
  assert.match(text(page.$('.field-error')),/Betrag in Euro/);
  await type(page,input,'30');
  await page.click(page.button('Weiter'));
  assert.match(text(page.$('.field-error')),/schon 30,00 €/);
  await type(page,input,'50');
  await page.click(page.button('Weiter'));
  assert.equal(text(page.$('.agents-budget-confirm p')),'Budget von 30,00 € auf 50,00 € / Monat ändern?');
  assert.deepEqual(rpc.calls.map(c=>c[0]),['get_ai_usage_month_v1'],'nothing is saved before the confirmation');
  await page.click(page.button('Zurück'));
  assert.equal(page.$('.agents-budget-confirm'),null);
  await page.click(page.button('Weiter'));
  await page.click(page.button('Ja, ändern'));
  assert.deepEqual(rpc.calls.at(-1),['set_ai_budget_v1',{p_tenant_id:'t1',p_budget_eur:50,p_source:'admin_ui'}]);
  assert.equal(text(page.$('.agents-budget-head strong')),'0,00 von 50,00 €');
  assert.equal(text(page.$('.agents-budget-change [role="status"]')),'Budget auf 50,00 € / Monat geändert.');
  assert.equal(page.$('.agents-budget-form'),null);
  answer={data:null,error:{hint:'owner_role',message:'Only owners may change the AI budget'}};
  await page.click(page.button('Budget ändern'));
  await type(page,page.$('.agents-budget-form input'),'0');
  await page.click(page.button('Weiter'));
  assert.match(text(page.$('.agents-budget-confirm p')),/auf 0,00 € \/ Monat ändern\? Der Verbrauch hat diesen Betrag schon erreicht: Der Agent pausiert dann sofort\./);
  await page.click(page.button('Ja, ändern'));
  assert.equal(text(page.$('.field-error')),'Nur der Inhaber kann das Budget ändern.');
  assert.equal(text(page.$('.agents-budget-head strong')),'0,00 von 50,00 €','a failed change keeps the figures');
 }finally{await page.done()}
});
