// Usta in Öffnungszeiten und Statistiken in the admin (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md; src/hoursAgentModel.ts,
// src/statsAgentModel.ts, src/useKitchenAgent.ts, src/ui/AgentMessages.tsx): on Einstellungen Usta answers about the
// opening hours, on Statistiken about the statistics, elsewhere their questions are routed there. A drafted change is a
// card with Vorher and Nachher; only "Bestätigen" runs its one RPC (set_opening_hours_v1 with the shown hours as expected
// state, add_closed_day_v1 or set_order_acceptance_v1), under the person's own client with source ai; "Verwerfen" runs
// nothing; a change made meanwhile turns the card stale instead of overwriting it. Synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,srcModule} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act,createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const {JSDOM}=require('jsdom');
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const hm=await srcModule('hoursAgentModel.ts');
const sm=await srcModule('statsAgentModel.ts');
const cd=await srcModule('closedDaysModel.ts');
const audit=await srcModule('auditModel.ts');
const {HoursCardView}=await srcModule('ui/AgentMessages.tsx');
const model=await srcModule('kitchenAgentModel.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const day=(weekday,opens,closes)=>({weekday,closed:!opens,opens:opens??null,closes:closes??null});
const regular={kind:'hours.regular',days:[day(1,'12:00','22:00')],before:[day(1,'11:00','22:00')]};
const closing={kind:'hours.closing_day',day:'2026-12-24',note:'Heiligabend'};
const pause={kind:'hours.pause',mode:'paused',until:'2026-12-02T10:30:00.000Z',before:{state:'open',pausedUntil:null}};

test('model: proposals checked again, rows Vorher → Nachher, the one RPC of Bestätigen with source ai and the expected state',()=>{
 assert.deepEqual(hm.parseHoursChat({answer:'Karte.',proposals:[regular,closing,pause,{kind:'hours.delete_all'}]}).proposals,[regular,closing,pause]);
 assert.equal(hm.hoursProposalFrom({...regular,days:[day(1,'25:00','22:00')]}),null);
 assert.equal(hm.hoursProposalFrom({...regular,before:[day(2,'11:00','22:00')]}),null,'before must match the weekdays');
 assert.equal(hm.hoursProposalFrom({...pause,until:null}),null);
 assert.equal(hm.parseHoursChat({answer:''}),null);
 assert.deepEqual(hm.hoursCardRows(regular),[{label:'Montag',before:'11:00–22:00 Uhr',after:'12:00–22:00 Uhr'}]);
 assert.deepEqual(hm.hoursCardRows({...regular,days:[day(5,'18:00','02:00')],before:[day(5)]}),[{label:'Freitag',before:'geschlossen',after:'18:00–02:00 Uhr (bis nach Mitternacht)'}]);
 assert.match(hm.hoursCardRows(closing)[0].label,/24\.12\.2026/);assert.equal(hm.hoursCardRows(closing)[0].after,'geschlossen · Heiligabend');
 assert.match(hm.hoursCardRows(pause)[0].after,/^pausiert bis .*11:30/);
 assert.deepEqual(hm.hoursConfirmCall(TENANT,regular),{fn:'set_opening_hours_v1',args:{p_tenant_id:TENANT,p_days:regular.days,p_expected:regular.before,p_source:'ai'}});
 assert.deepEqual(hm.hoursConfirmCall(TENANT,closing),{fn:'add_closed_day_v1',args:{p_tenant_id:TENANT,p_day:'2026-12-24',p_note:'Heiligabend',p_source:'ai'}});
 assert.deepEqual(hm.hoursConfirmCall(TENANT,pause),{fn:'set_order_acceptance_v1',args:{p_tenant_id:TENANT,p_mode:'paused',p_paused_until:pause.until,p_note:null,p_source:'ai'}});
 assert.equal(hm.pauseChanged(pause,{state:'open'}),false,'still open: no pause meanwhile');
 assert.equal(hm.pauseChanged(pause,{state:'closed'}),false,'closed by the hours is no pause');
 assert.equal(hm.pauseChanged(pause,{state:'paused',paused_until:'2026-12-02T11:00:00Z'}),true,'someone paused meanwhile');
 assert.deepEqual(hm.hoursError({hint:'stale'}),{stale:true,message:''});
 assert.match(hm.hoursError({code:'42501',hint:'read_only'}).message,/Inhaber und Admin/);
 assert.match(hm.hoursError({hint:'agent_off'}).message,/nicht mehr eingeschaltet/);
 assert.match(hm.hoursConfirmed(closing,{added:false}),/schon/);
});

test('routing words: opening hours and statistics, never a question naming an order',()=>{
 for(const q of ['Haben wir Heiligabend offen?','Sind wir gerade geöffnet?','Mach montags erst um 12 auf, bitte die Öffnungszeiten ändern','Pausier die Bestellannahme für 30 Minuten','Silvester bleibt zu'])
  assert.equal(hm.isHoursQuestion(q),true,q);
 for(const q of ['Welche Bestellungen sind offen?','Haben wir noch Bestellungen offen?','Ist Nr. 1234 schon geöffnet worden?','Wie läuft der Tag?'])assert.equal(hm.isHoursQuestion(q),false,q);
 for(const q of ['Wie lief der November?','Was ist unser Umsatz diese Woche?','Was sind unsere meistverkauften Produkte?','Wann ist am meisten los?','Wie hoch ist der durchschnittliche Bestellwert?','Wie war die Entwicklung des Umsatzes letzte Woche?','Zeig mir die Umsatzzahlen vom November','Wie ist die Umsatzentwicklung?','Welche Umsätze hatten wir?'])
  assert.equal(sm.isStatsQuestion(q),true,q);
 for(const q of ['Welche Bestellung ist kritisch?','Umsatz von Nr. 1234?','Was hat Le Patron gekostet?','Wie viel Umsatzsteuer steht auf den Belegen im November?','Wie viel Vorsteuer hatten wir im November?','Wie viele Bestellungen sind gerade offen?','Umsatz von Bestellung #1234?'])
  assert.equal(sm.isStatsQuestion(q),false,q);
 assert.deepEqual(hm.parseHoursStatus({active:true,access:'propose',questions:true}),{active:true,access:'propose',questions:true});
 assert.deepEqual(hm.parseHoursStatus({active:true,access:'admin'}),{active:true,access:'read',questions:false});
 assert.deepEqual(sm.parseStatsStatus(null),{active:false,questions:false});
});

const render=el=>{const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(el)}</body>`).window.document;return {doc,text:doc.body.textContent.replace(/\s+/g,' ')}};
test('card view: Vorher and Nachher with Bestätigen / Verwerfen; the outcome once decided; stale says nothing was overwritten',()=>{
 let r=render(h(HoursCardView,{card:{proposal:regular,state:'pending'},onAction:()=>{}}));
 assert.match(r.text,/Öffnungszeiten ändern.*Vorher.*Nachher.*Montag.*11:00–22:00 Uhr.*12:00–22:00 Uhr.*Erst „Bestätigen“ ändert etwas/);
 assert.deepEqual([...r.doc.querySelectorAll('button')].map(b=>b.textContent.trim()),['Bestätigen','Verwerfen']);
 r=render(h(HoursCardView,{card:{proposal:pause,state:'pending'}}));
 assert.equal(r.doc.querySelector('button').disabled,true,'no handler: nothing to press');
 assert.match(r.text,/Online-Bestellungen werden in dieser Zeit nicht angenommen/);
 r=render(h(HoursCardView,{card:{proposal:closing,state:'confirmed',decidedAt:'10:05',note:'Eingetragen.'}}));
 assert.match(r.text,/Tag schließen.*geschlossen · Heiligabend.*Von dir · 10:05 · Eingetragen\./);assert.equal(r.doc.querySelectorAll('button').length,0);
 r=render(h(HoursCardView,{card:{proposal:regular,state:'stale'}}));assert.match(r.text,/Nichts wurde überschrieben/);
});

test('storage of the tab: a card with its proposal and state comes back; a broken one is dropped',()=>{
 const chat=[{kind:'hours',id:'hours-1',hours:{proposal:regular,state:'confirmed',decidedAt:'10:05',note:'Gespeichert.'}},{kind:'hours',id:'hours-2',hours:{proposal:closing,state:'pending'}}];
 const store=new Map();const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k),key:()=>null,length:0};
 model.saveKitchenChat(storage,'k',chat,new Map());
 assert.deepEqual(model.loadKitchenChat(storage,'k').messages,chat);
 assert.equal(hm.restoredHours({proposal:{kind:'hours.regular',days:[]},state:'pending'}),null);
 assert.equal(hm.restoredHours({proposal:closing,state:'done'}),null);
});

test('audit timeline and closed days: labels of the new actions, weekdays as text; refusals in plain words',()=>{
 const e=audit.auditEntry({id:'1',action:'opening_hours.updated',target:'opening_hours',source:'ai',actor_user_id:PERSON,actor_role:'owner',
  previous:{days:[day(1,'11:00','22:00')]},next:{days:[day(1,'12:00','22:00')]},created_at:'2026-12-02T09:00:00Z'},{userId:PERSON,initials:'T'},Date.parse('2026-12-02T10:00:00Z'));
 assert.equal(e.what,'Öffnungszeiten geändert');assert.equal(e.object,'Öffnungszeiten');assert.equal(e.who,'agent');
  assert.deepEqual(e.diffs,[{label:'Zeiten',from:'Mo 11:00–22:00',to:'Mo 12:00–22:00'}]);
 assert.equal(cd.todayInBerlin(new Date('2026-12-01T23:30:00Z')),'2026-12-02');
 assert.match(cd.closedDayLabel('2026-12-24'),/24\.12\.2026/);
 assert.match(cd.closedDayError({hint:'invalid_day'}),/bis ein Jahr/);assert.match(cd.closedDayError({code:'42501'}),/Inhaber und Admin/);
});

function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {data,restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}
async function mount({view='settings',role='owner',mail={active:false},hours={active:true,access:'propose',questions:true},stats={active:true,questions:true},kitchen={active:true},belege={active:false},
 kitchenChat=()=>json({answer:'Alles ruhig.',proposals:[]}),hoursChat=()=>json({answer:'Vorschlag steht als Karte bereit.',proposals:[regular]}),rpc=async()=>({data:{changed:true,week:[]},error:null})}={}){
 const requests=[],rpcs=[];const original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  const body=init.body?JSON.parse(init.body):null;
  requests.push({url:String(url),body});
  if(String(url)==='/api/agent/kitchen/status')return json(kitchen);
  if(String(url)==='/api/agent/sortiment/status')return json({active:false});
  if(String(url)==='/api/agent/belege/status')return json(belege);
  if(String(url)==='/api/agent/belege/chat')return json({answer:'Im November 12,30 € Vorsteuer.'});
  if(String(url)==='/api/agent/hours/status')return json(hours);
  if(String(url)==='/api/agent/stats/status')return json(stats);
  if(String(url)==='/api/usta/mail/status')return json(mail);
  if(String(url)==='/api/agent/hours/chat')return hoursChat(body);
  if(String(url)==='/api/agent/stats/chat')return json({answer:'November: **123,50 €** aus **7** Bestellungen.'});
  if(String(url)==='/api/agent/kitchen/chat')return kitchenChat(body);
  throw new Error('unexpected '+url);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},
  rpc:(name,args)=>{rpcs.push([name,args]);return Promise.resolve(rpc(name,args))}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,role,undefined,props.view);return null}
 const page=await mountFunction(Harness,{db,view});
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,requests,rpcs,
  async run(fn){await act(async()=>{fn(ref.session)});await settle();await settle()},
  async done(){await page.done();globalThis.fetch=original}};
}
// The newest card (a restored chat of this tab may hold older ones).
const cardOf=s=>s.messages.filter(m=>m.kind==='hours').at(-1);

test('Einstellungen: Usta in Öffnungszeiten answers; Bestätigen writes once under the person (source ai, expected state); nothing before; the page reads again',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount();
  const changed=[];const heard=()=>changed.push(1);window.addEventListener(hm.HOURS_CHANGED,heard);
  try{
   assert.equal(t.ref.session.agent,'hours');
   await t.run(s=>s.send('Montags erst um 12 aufmachen.',false));
   const ask=t.requests.find(r=>r.url==='/api/agent/hours/chat');
   assert.deepEqual({...ask.body,history:undefined},{tenantId:TENANT,source:'ai',question:'Montags erst um 12 aufmachen.',history:undefined,stream:true});
   const card=cardOf(t.ref.session);
   assert.equal(card.hours.state,'pending');assert.deepEqual(t.rpcs,[],'nothing written before Bestätigen');
   await t.run(s=>s.hours(card.id,'confirm'));
   assert.deepEqual(t.rpcs,[['set_opening_hours_v1',{p_tenant_id:TENANT,p_days:regular.days,p_expected:regular.before,p_source:'ai'}]]);
   assert.equal(cardOf(t.ref.session).hours.state,'confirmed');
   assert.equal(changed.length,1,'Einstellungen and the header chip are told to read again (HOURS_CHANGED)');
   await t.run(s=>s.hours(card.id,'confirm'));
   assert.equal(t.rpcs.length,1,'a decided card does not write again');assert.equal(changed.length,1);
   const saved=[...tab.data.values()].join('');
   assert.match(saved,/"kind":"hours".*"state":"confirmed"/);
  }finally{window.removeEventListener(hm.HOURS_CHANGED,heard);await t.done()}
 }finally{tab.restore()}
});

test('Verwerfen writes nothing; a change made meanwhile turns the card stale; a pause checks the shop first',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({rpc:async name=>name==='set_opening_hours_v1'?{data:null,error:{code:'P0001',hint:'stale',message:'changed'}}:{data:{state:'paused',paused_until:'2026-12-02T11:00:00Z'},error:null},
   hoursChat:()=>json({answer:'Zwei Karten.',proposals:[regular,pause]})});
  try{
   await t.run(s=>s.send('Montag ab 12 und jetzt kurz pausieren.',false));
   const [a,b]=t.ref.session.messages.filter(m=>m.kind==='hours');
   await t.run(s=>s.hours(a.id,'reject'));
   assert.equal(t.ref.session.messages.find(m=>m.id===a.id).hours.state,'rejected');assert.deepEqual(t.rpcs,[]);
   await t.run(s=>s.hours(b.id,'confirm'));
   assert.deepEqual(t.rpcs.map(r=>r[0]),['get_order_acceptance_status_v1'],'paused meanwhile: not overwritten');
   assert.equal(t.ref.session.messages.find(m=>m.id===b.id).hours.state,'stale');
  }finally{await t.done()}
  const s=await mount({rpc:async()=>({data:null,error:{code:'P0001',hint:'stale',message:'changed'}})});
  const changed=[];const heard=()=>changed.push(1);window.addEventListener(hm.HOURS_CHANGED,heard);
  try{
   await s.run(x=>x.send('Montag ab 12.',false));
   await s.run(x=>x.hours(cardOf(x).id,'confirm'));
   assert.equal(cardOf(s.ref.session).hours.state,'stale');assert.equal(changed.length,0,'nothing changed, nothing to read again');
  }finally{window.removeEventListener(hm.HOURS_CHANGED,heard);await s.done()}
 }finally{tab.restore()}
});

test('routing with E-Mails: area off, a stats question starting with Antworte goes to stats; area on, a mail request naming Ruhetag or Umsatz stays in the kitchen chat',async()=>{
 const tab=tabStorage();
 try{
  const off=await mount({view:'overview',mail:{active:false}});
  try{
   await off.run(s=>s.send('Antworte kurz: wie viel Umsatz hatten wir gestern?',false));
   await off.run(s=>s.send('Schreib den Lieferanten eine Mail, dass Montag Ruhetag ist',false));
   assert.deepEqual(off.requests.filter(r=>r.url.endsWith('/chat')).map(r=>r.url),['/api/agent/stats/chat','/api/agent/hours/chat'],'with the area off routed as before');
  }finally{await off.done()}
  const on=await mount({view:'overview',mail:{active:true}});
  try{
   await on.run(s=>s.send('Schreib den Lieferanten eine Mail, dass Montag Ruhetag ist',false));
   await on.run(s=>s.send('Schick dem Steuerberater eine Mail mit dem Umsatz vom November',false));
   await on.run(s=>s.send('Wie lief der November?',false));
   assert.deepEqual(on.requests.filter(r=>r.url.endsWith('/chat')).map(r=>r.url),['/api/agent/kitchen/chat','/api/agent/kitchen/chat','/api/agent/stats/chat']);
  }finally{await on.done()}
  const asked=await mount({view:'overview',mail:{active:true},kitchenChat:()=>json({answer:'Bitte nenne die E-Mail-Adresse: An wen soll die E-Mail gehen?',proposals:[]})});
  try{
   await asked.run(s=>s.send('Schreib Le Patron eine Mail wegen Freitag',false));
   await asked.run(s=>s.send('Wie viel Umsatz hatten wir gestern?',false));
   await asked.run(s=>s.send('Schreib Le Patron eine Mail wegen Freitag',false));
   await asked.run(s=>s.send('bestellung@lepatron.example',false));
   assert.deepEqual(asked.requests.filter(r=>r.url.endsWith('/chat')).map(r=>r.url),['/api/agent/kitchen/chat','/api/agent/stats/chat','/api/agent/kitchen/chat',
    '/api/agent/kitchen/chat'],'after Usta\'s recipient question an unrelated question goes to its own Usta, an address stays in the mail chat');
  }finally{await asked.done()}
 }finally{tab.restore()}
});

test('routing: on Statistiken the stats answer; on Übersicht a revenue question goes to stats and an hours question to hours; service has no stats',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({view:'statistics'});
  try{
   assert.equal(t.ref.session.agent,'stats');
   await t.run(s=>s.send('Wie lief der November?',false));
   assert.ok(t.requests.some(r=>r.url==='/api/agent/stats/chat'));
   assert.match(t.ref.session.messages.at(-1).text,/123,50 €/);
  }finally{await t.done()}
  const o=await mount({view:'overview'});
  try{
   assert.equal(o.ref.session.agent,'orders');
   await o.run(s=>s.send('Was ist unser Umsatz diese Woche?',false));
   await o.run(s=>s.send('Haben wir Heiligabend offen?',false));
   await o.run(s=>s.send('Welche Bestellungen sind offen?',false));
   await o.run(s=>s.send('Haben wir noch Bestellungen offen?',false));
   await o.run(s=>s.send('Wie viele Bestellungen sind gerade offen?',false));
   await o.run(s=>s.send('Wie viel Umsatz hatte Bestellung #1234?',false));
   assert.deepEqual(o.requests.filter(r=>r.url.endsWith('/chat')).map(r=>r.url),['/api/agent/stats/chat','/api/agent/hours/chat','/api/agent/kitchen/chat',
    '/api/agent/kitchen/chat','/api/agent/kitchen/chat','/api/agent/kitchen/chat'],'a question naming orders stays with Usta for the orders');
  }finally{await o.done()}
  const ob=await mount({view:'orders',belege:{active:true,questions:true,reading:true}});
  try{
   assert.equal(ob.ref.session.agent,'orders');
   await ob.run(s=>s.send('Wie viel Umsatzsteuer steht auf den Belegen im November?',false));
   assert.deepEqual(ob.requests.filter(r=>r.url.endsWith('/chat')).map(r=>r.url),['/api/agent/belege/chat'],'a receipt question is no stats question');
  }finally{await ob.done()}
  const d=await mount({view:'documents',belege:{active:true,questions:true,reading:true}});
  try{
   assert.equal(d.ref.session.agent,'belege');
   await d.run(s=>s.send('Wie viel Umsatzsteuer steht auf den Belegen im November?',false));
   await d.run(s=>s.send('Was haben wir im November für Getränke ausgegeben, und wie lief der November?',false));
   await d.run(s=>s.send('Haben wir Heiligabend offen?',false));
   assert.deepEqual(d.requests.filter(r=>r.url.endsWith('/chat')).map(r=>r.url),['/api/agent/belege/chat','/api/agent/belege/chat','/api/agent/belege/chat'],'on Belege Usta in Belege answers');
  }finally{await d.done()}
  const fb=await mount({view:'overview',kitchen:{active:false},belege:{active:true,questions:true,reading:true}});
  try{
   assert.equal(fb.ref.session.agent,'belege');
   await fb.run(s=>s.send('Haben wir Heiligabend offen?',false));
   await fb.run(s=>s.send('Was ist unser Umsatz diese Woche?',false));
   await fb.run(s=>s.send('Wie viel Umsatzsteuer steht auf den Belegen im November?',false));
   assert.deepEqual(fb.requests.filter(r=>r.url.endsWith('/chat')).map(r=>r.url),['/api/agent/hours/chat','/api/agent/stats/chat','/api/agent/belege/chat'],'off the page Belege its fallback lets hours and stats through');
  }finally{await fb.done()}
  const st=await mount({view:'overview',role:'staff',hours:{active:true,access:'read',questions:true}});
  try{
   assert.ok(!st.requests.some(r=>r.url==='/api/agent/stats/status'),'service is not asked for stats');
   await st.run(s=>s.send('Was ist unser Umsatz diese Woche?',false));
   assert.ok(!st.requests.some(r=>r.url==='/api/agent/stats/chat'));
  }finally{await st.done()}
  const off=await mount({hours:{active:true,access:'propose',questions:false}});
  try{
   await off.run(s=>s.send('Sind wir offen?',false));
   assert.match(off.ref.session.messages.at(-1).text,/erst, wenn die KI/);assert.ok(!off.requests.some(r=>r.url==='/api/agent/hours/chat'));
  }finally{await off.done()}
 }finally{tab.restore()}
});
