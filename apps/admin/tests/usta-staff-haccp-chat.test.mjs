// Usta in Arbeitszeiten and HACCP in the admin and the Usta app (docs/USTA_ARBEITSZEITEN_HACCP.md;
// src/staffHaccpAgentModel.ts, src/useKitchenAgent.ts, src/ui/AgentMessages.tsx): a question about the team's hours or
// the temperatures goes to /api/agent/staff/chat or /api/agent/haccp/chat from any page with a panel (their boards have
// none), a follow-up stays there; the answer's cards: "Bestätigen" runs correct_staff_time_v1 (each entry of a shift in
// turn) or close_haccp_sensor_alarm_v1 under the person's own client with source ai; "Verwerfen" nothing; a refusal is
// said; an entry corrected or an alarm closed meanwhile marks the card stale; the cards come back with the tab (the
// initials typed again). Synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,srcModule} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act,createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const {JSDOM}=require('jsdom');
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const sm=await srcModule('staffHaccpAgentModel.ts');
const {TimeCardView,AlarmCardView}=await srcModule('ui/AgentMessages.tsx');
const model=await srcModule('kitchenAgentModel.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001';
const BEN='5a000000-0000-4000-8000-000000000002',ENTRY='5e000000-0000-4000-8000-000000000002',ALARM='7a000000-0000-4000-8000-000000000001';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const shift={kind:'time.shift',staffId:BEN,staffName:'Ben Lutz',day:'2026-11-28',reason:'Stempeluhr war aus',entries:[
 {kind:'clock_in',at:'2026-11-28T16:00:00.000Z'},{kind:'break_start',at:'2026-11-28T20:00:00.000Z'},{kind:'break_end',at:'2026-11-28T20:30:00.000Z'},{kind:'clock_out',at:'2026-11-29T00:00:00.000Z'}]};
const change={kind:'time.change',staffId:BEN,staffName:'Ben Lutz',entryId:ENTRY,before:{kind:'clock_in',at:'2026-12-01T08:00:00Z'},after:{kind:'clock_in',at:'2026-12-01T07:45:00.000Z'},reason:'Früher angefangen'};
const alarm={kind:'haccp.alarm_action',alarmId:ALARM,deviceName:'Kühlung 1',alarmKind:'out_of_range',startedAt:'2026-12-02T08:10:00Z',limitCelsius:7,peakCelsius:9.4,lastCelsius:9.1,
 action:'Tür war offen, geschlossen, nach 30 Min. 5,2 °C',actionRequired:true};

test('model: status, routing words, proposals checked field by field, the cards\' rows and notes, the RPC calls, refusals',()=>{
 assert.deepEqual(sm.parseAreaStatus({active:true,access:'propose',questions:true}),{active:true,propose:true,questions:true});
 assert.deepEqual(sm.parseAreaStatus({active:'yes'}),{active:false,propose:false,questions:false});
 for(const q of ['Wer ist heute da?','Wie viele Stunden hat Ben diese Woche gearbeitet?','Wo fehlt das Gehen?','Trag eine Schicht für Ayse nach','Überstunden im November?',
  'Wie viele Stunden hat die Belegschaft diese Woche gearbeitet?'])
  assert.equal(sm.isStaffQuestion(q),true,q);
 for(const q of ['Ist die Kühlung im Bereich?','Welche Alarme sind offen?','Wie warm war der Tiefkühler gestern?','HACCP diese Woche?','Kerntemperatur Hähnchen?'])
  assert.equal(sm.isHaccpQuestion(q),true,q);
 for(const q of ['Wie läuft der Tag?','Was ist mit Nr. 34646?','Was hat Le Patron gekostet?','Wie lange dauert Lieferung heute im Schnitt?',
  'Wie viele Bestellungen hatten wir in den letzten 2 Stunden?','Was hat der neue Kühlschrank gekostet?'])assert.ok(!sm.isStaffQuestion(q)&&!sm.isHaccpQuestion(q),q);
 assert.equal(sm.isHaccpQuestion('Alarm bei Bestellung #1234?'),false,'an order number stays in the orders');
 const chat=sm.parseStaffHaccpChat({answer:'ok',proposals:[shift,change,alarm,{kind:'time.add',staffId:'nope',staffName:'x',entry:{kind:'clock_out',at:'2026-11-30T17:00:00Z'},reason:'abc'},
  {...alarm,alarmId:'x'}]});
 assert.deepEqual(chat.time.map(p=>p.kind),['time.shift','time.change']);assert.deepEqual(chat.alarms.map(p=>p.alarmId),[ALARM]);
 assert.equal(sm.parseStaffHaccpChat({error:'x'}),null);
 const t=sm.timeCardOf(shift);
 assert.equal(sm.timeCardTitle(shift),'Schicht nachtragen · Ben Lutz');
 assert.deepEqual(sm.timeCardRows(shift).map(r=>`${r.label}|${r.before}|${r.after}`),['Kommen|—|Sa., 28.11.2026 · 17:00','Pause Beginn|—|Sa., 28.11.2026 · 21:00',
  'Pause Ende|—|Sa., 28.11.2026 · 21:30','Gehen|—|So., 29.11.2026 · 01:00']);
 assert.deepEqual(sm.timeCardRows(change).map(r=>`${r.label}|${r.before}|${r.after}`),['Kommen|Di., 01.12.2026 · 09:00|Di., 01.12.2026 · 08:45']);
 assert.deepEqual(sm.timeConfirmCalls(TENANT,t).map(c=>[c.p_action,c.p_kind,c.p_occurred_at,c.p_source,c.p_reason]),shift.entries.map(e=>['add',e.kind,e.at,'ai','Stempeluhr war aus']));
 assert.deepEqual(sm.timeConfirmCalls(TENANT,{...t,saved:2}).map(c=>c.p_kind),['break_end','clock_out'],'after a failure: the rest');
 assert.deepEqual(sm.timeConfirmCalls(TENANT,sm.timeCardOf(change)),[{p_tenant_id:TENANT,p_staff_record_id:BEN,p_reason:'Früher angefangen',p_source:'ai',p_action:'change',p_entry_id:ENTRY,
  p_kind:'clock_in',p_occurred_at:'2026-12-01T07:45:00.000Z'}]);
 assert.match(sm.timeProblem({...t,reason:'x'}),/Begründung/);assert.equal(sm.timeProblem({...t,reason:'Gehen vergessen'}),null);
 const a=sm.alarmCardOf(alarm);
 assert.match(sm.alarmProblem(a),/Kürzel/);
 assert.match(sm.alarmProblem({...a,initials:'TT',action:''}),/Pflicht/);
 assert.equal(sm.alarmProblem({...a,initials:'TT'}),null);
 assert.deepEqual(sm.alarmConfirmArgs(TENANT,{...a,initials:' TT '}),{p_tenant_id:TENANT,p_alarm_id:ALARM,p_action:alarm.action,p_initials:'TT',p_source:'ai'});
 assert.deepEqual(sm.timeError({hint:'not_current'}),{stale:true,message:''});
 assert.match(sm.timeError({hint:'agent_off',code:'42501'}).message,/ausgeschaltet/);
 assert.match(sm.timeError({hint:'invalid_time'}).message,/Vergangenheit/);
 assert.deepEqual(sm.alarmError({hint:'unknown_alarm'}),{stale:true,message:''});
 assert.match(sm.alarmError({hint:'action_required',code:'23514'}).message,/Pflicht/);
 assert.match(sm.alarmError({hint:'role_not_released',code:'42501'}).message,/Rolle/);
});

const render=el=>{const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(el)}</body>`).window.document;return {doc,text:doc.body.textContent.replace(/\s+/g,' ')}};
test('card views: Vorher/Nachher and the reason; the alarm with action and initials; Bestätigen/Verwerfen; the outcome once decided',()=>{
 let r=render(h(TimeCardView,{card:sm.timeCardOf(change),onAction:()=>{}}));
 assert.match(r.text,/Arbeitszeiten.*Zu bestätigen.*Kommen korrigieren · Ben Lutz.*Kommen.*Di\., 01\.12\.2026 · 09:00.*Di\., 01\.12\.2026 · 08:45/);
 assert.equal(r.doc.querySelector('input').value,'Früher angefangen');
 assert.deepEqual([...r.doc.querySelectorAll('button')].map(b=>b.textContent.trim()),['Bestätigen','Verwerfen']);
 r=render(h(TimeCardView,{card:{...sm.timeCardOf(shift),proposal:{...shift,note:'Achtung: Zu dieser Zeit ist schon eine Schicht 09:00–17:15 eingetragen.'}}}));
 assert.match(r.text,/Achtung: Zu dieser Zeit/);
 assert.equal(r.doc.querySelector('button').disabled,true,'no handler: nothing to press');
 r=render(h(TimeCardView,{card:{...sm.timeCardOf(change),state:'confirmed',decidedAt:'10:05'}}));
 assert.match(r.text,/Von dir · 10:05 · Als Korrektur mit Begründung gespeichert/);
 assert.equal(r.doc.querySelector('button'),null);
 r=render(h(AlarmCardView,{card:sm.alarmCardOf(alarm),onAction:()=>{}}));
 assert.match(r.text,/HACCP.*Außerhalb des Grenzwerts · Kühlung 1.*höchstens 7,0 °C.*Höchster Wert.*9,4 °C.*Maßnahme \(Pflicht\).*Dein Kürzel/);
 assert.equal(r.doc.querySelector('textarea').value,alarm.action);assert.equal(r.doc.querySelector('input').value,'');
 r=render(h(AlarmCardView,{card:{...sm.alarmCardOf(alarm),state:'stale'}}));
 assert.match(r.text,/schon geschlossen/);
});

function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {data,restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}
async function mount({view='overview',role='owner',kitchen={active:true},staff={active:true,access:'propose',questions:true},haccp={active:true,access:'propose',questions:true},
 staffChat=()=>json({answer:'Bei Ben fehlt ein Eintrag.',proposals:[shift]}),haccpChat=()=>json({answer:'Kühlung 1 ist zu warm.',proposals:[alarm]}),rpc=async()=>({data:{id:'x'},error:null})}={}){
 const requests=[],rpcs=[];const original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  const body=init.body?JSON.parse(init.body):null;
  requests.push({url:String(url),body});
  if(String(url)==='/api/agent/kitchen/status')return json(kitchen);
  if(String(url)==='/api/agent/sortiment/status')return json({active:false});
  if(String(url)==='/api/agent/belege/status')return json({active:false});
  if(String(url)==='/api/agent/staff/status')return json(staff);
  if(String(url)==='/api/agent/haccp/status')return json(haccp);
  if(String(url)==='/api/agent/staff/chat')return staffChat(body);
  if(String(url)==='/api/agent/haccp/chat')return haccpChat(body);
  if(String(url)==='/api/agent/kitchen/chat')return json({answer:'Alles ruhig.',proposals:[]});
  throw new Error('unexpected '+url);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},rpc:(name,args)=>{rpcs.push([name,args]);return Promise.resolve(rpc(name,args))}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,props.role??'owner',undefined,props.view);return null}
 const page=await mountFunction(Harness,{db,view,role});
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,requests,rpcs,urls:()=>requests.map(r=>r.url),
  async run(fn){await act(async()=>{fn(ref.session)});await settle();await settle()},
  async done(){await page.done();globalThis.fetch=original}};
}
const msg=(s,kind)=>s.messages.filter(m=>m.kind===kind).at(-1);

test('routing: on Übersicht the orders answer, a question about the team or the temperatures goes to Usta there, a follow-up stays',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount();
  try{
   assert.equal(t.ref.session.agent,'orders');
   await t.run(s=>s.send('Wer ist heute da?',true));
   const ask=t.requests.find(r=>r.url==='/api/agent/staff/chat');
   assert.deepEqual(Object.keys(ask.body).sort(),['history','question','source','stream','tenantId']);
   assert.equal(ask.body.source,'ai');assert.ok(!('pageContext' in ask.body),'no page shared');
   assert.equal(msg(t.ref.session,'timeFix').time.state,'pending');
   await t.run(s=>s.send('Und gestern?',true));
   assert.equal(t.requests.filter(r=>r.url==='/api/agent/staff/chat').length,2,'a follow-up stays with Arbeitszeiten');
   await t.run(s=>s.send('Welche Bestellung ist kritisch?',true));
   assert.equal(t.urls().at(-1),'/api/agent/kitchen/chat','an order question leaves it');
   await t.run(s=>s.send('Ist die Kühlung im Bereich?',true));
   assert.equal(t.urls().at(-1),'/api/agent/haccp/chat');
   assert.equal(msg(t.ref.session,'alarmAction').alarm.state,'pending');
   await t.run(s=>s.send('Wie viele Bestellungen hatten wir in den letzten 2 Stunden?',true));
   assert.equal(t.urls().at(-1),'/api/agent/kitchen/chat','orders in hours stay with the orders');
   await t.run(s=>s.send('Was hat der neue Kühlschrank gekostet?',true));
   assert.equal(t.urls().at(-1),'/api/agent/kitchen/chat','a purchase is no HACCP question');
  }finally{await t.done()}
  // Where no other Usta is live, Usta in Arbeitszeiten answers on its own; questions wait for the platform's model.
  const alone=await mount({kitchen:{active:false},haccp:{active:false},staff:{active:true,access:'propose',questions:false}});
  try{
   assert.equal(alone.ref.session.agent,'staff');
   await alone.run(s=>s.send('Wer ist da?',true));
   assert.equal(alone.ref.session.messages.at(-1).text,sm.STAFF_QUESTIONS_OFF);
   assert.ok(!alone.urls().includes('/api/agent/staff/chat'));
  }finally{await alone.done()}
  // A kitchen login never asks for these areas.
  const kitchen=await mount({role:'kitchen'});
  try{
   assert.ok(!kitchen.urls().some(u=>/\/api\/agent\/(staff|haccp)\//.test(u)),'no status asked for the kitchen');
   await kitchen.run(s=>s.send('Wer ist heute da?',true));
   assert.equal(kitchen.urls().at(-1),'/api/agent/kitchen/chat');
  }finally{await kitchen.done()}
 }finally{tab.restore()}
});

test('Bestätigen on a shift: correct_staff_time_v1 for each entry in turn (source ai, the reason as typed); a failure keeps what was saved',async()=>{
 const tab=tabStorage();
 try{
  let fail=2;
  const t=await mount({rpc:async(name)=>name==='correct_staff_time_v1'&&--fail===0?{data:null,error:{code:'22023',hint:'invalid_time',message:'x'}}:{data:{id:'x'},error:null}});
  try{
   await t.run(s=>s.send('Trag Bens Schicht vom Samstag nach',true));
   const id=msg(t.ref.session,'timeFix').id;
   await t.run(s=>s.staffHaccp(id,{type:'edit',field:'reason',value:'x'}));
   await t.run(s=>s.staffHaccp(id,{type:'confirm'}));
   assert.match(msg(t.ref.session,'timeFix').time.error,/Begründung/);assert.equal(t.rpcs.length,0,'nothing sent with a short reason');
   await t.run(s=>s.staffHaccp(id,{type:'edit',field:'reason',value:'Stempeluhr war aus (Strom)'}));
   await t.run(s=>s.staffHaccp(id,{type:'confirm'}));
   assert.equal(t.rpcs.length,2);
   assert.deepEqual(t.rpcs[0],['correct_staff_time_v1',{p_tenant_id:TENANT,p_staff_record_id:BEN,p_reason:'Stempeluhr war aus (Strom)',p_source:'ai',p_action:'add',p_entry_id:null,
    p_kind:'clock_in',p_occurred_at:'2026-11-28T16:00:00.000Z'}]);
   let card=msg(t.ref.session,'timeFix').time;
   assert.equal(card.saved,1);assert.match(card.error,/Vergangenheit/);assert.equal(card.state,'pending');
   assert.match(sm.timeCardNote(card),/1 von 4 Einträgen gespeichert/);
   await t.run(s=>s.staffHaccp(id,{type:'confirm'}));
   assert.deepEqual(t.rpcs.slice(2).map(([,a])=>a.p_kind),['break_start','break_end','clock_out'],'the rest, not the first again');
   card=msg(t.ref.session,'timeFix').time;
   assert.equal(card.state,'confirmed');assert.equal(card.saved,undefined);
  }finally{await t.done()}
 }finally{tab.restore()}
});

test('a change corrected meanwhile is stale; Verwerfen sends nothing; an alarm: the initials needed, close_haccp_sensor_alarm_v1 with source ai, closed meanwhile stale',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({staffChat:()=>json({answer:'Karte.',proposals:[change]}),
   rpc:async(name,args)=>name==='correct_staff_time_v1'?{data:null,error:{code:'22023',hint:'not_current'}}
    :name==='close_haccp_sensor_alarm_v1'&&args.p_initials==='ZZ'?{data:null,error:{code:'22023',hint:'unknown_alarm'}}:{data:{closed:true},error:null}});
  try{
   await t.run(s=>s.send('Ben kam um 8:45, Stunden korrigieren',true));
   await t.run(s=>s.staffHaccp(msg(s,'timeFix').id,{type:'confirm'}));
   assert.equal(msg(t.ref.session,'timeFix').time.state,'stale');
   await t.run(s=>s.send('Ben kam um 8:45, Stunden korrigieren',true));
   await t.run(s=>s.staffHaccp(msg(s,'timeFix').id,{type:'reject'}));
   assert.equal(msg(t.ref.session,'timeFix').time.state,'rejected');
   assert.equal(t.rpcs.filter(([n])=>n==='correct_staff_time_v1').length,1,'Verwerfen sends nothing');
   await t.run(s=>s.send('Welche Alarme sind offen?',true));
   const id=msg(t.ref.session,'alarmAction').id;
   await t.run(s=>s.staffHaccp(id,{type:'confirm'}));
   assert.match(msg(t.ref.session,'alarmAction').alarm.error,/Kürzel/);
   await t.run(s=>s.staffHaccp(id,{type:'edit',field:'initials',value:'TT'}));
   await t.run(s=>s.staffHaccp(id,{type:'confirm'}));
   assert.deepEqual(t.rpcs.find(([n])=>n==='close_haccp_sensor_alarm_v1')[1],{p_tenant_id:TENANT,p_alarm_id:ALARM,p_action:alarm.action,p_initials:'TT',p_source:'ai'});
   assert.equal(msg(t.ref.session,'alarmAction').alarm.state,'confirmed');
   await t.run(s=>s.send('Welche Alarme sind offen?',true));
   const again=msg(t.ref.session,'alarmAction').id;
   await t.run(s=>s.staffHaccp(again,{type:'edit',field:'initials',value:'ZZ'}));
   await t.run(s=>s.staffHaccp(again,{type:'confirm'}));
   assert.equal(msg(t.ref.session,'alarmAction').alarm.state,'stale');
  }finally{await t.done()}
  // The cards come back with the tab: proposal and state; the initials are typed again.
  const saved=[...tab.data.values()].join('\n');
  assert.ok(saved.includes('"kind":"alarmAction"')&&saved.includes('"kind":"timeFix"'));
  assert.ok(!saved.includes('"initials"'),'the initials are not kept');
  const key=[...tab.data.keys()].find(k=>tab.data.get(k).includes('alarmAction'));
  const back=model.loadKitchenChat(globalThis.sessionStorage,key).messages.filter(m=>m.kind==='alarmAction');
  assert.deepEqual(back.map(m=>[m.alarm.state,m.alarm.initials]),[['confirmed',''],['stale','']]);
 }finally{tab.restore()}
});

test('Vorführ-Modus: the card shows the masked reason and action, Bestätigen saves the real text, an edit there blocks Bestätigen',async()=>{
 const shownShift={...shift,staffName:'B***',reason:'Ben Lutz hat vergessen zu stempeln',shownReason:'B*** hat vergessen zu stempeln'};
 const shownAlarm={...alarm,action:'Ben Lutz hat die Tür geschlossen',shownAction:'B*** hat die Tür geschlossen'};
 const tc=sm.timeCardOf(sm.parseTimeProposal(shownShift)),ac=sm.alarmCardOf(sm.parseAlarmProposal(shownAlarm));
 let r=render(h(TimeCardView,{card:tc,onAction:()=>{}}));
 assert.equal(r.doc.querySelector('input').value,'B*** hat vergessen zu stempeln');assert.ok(!r.text.includes('Lutz'));
 r=render(h(AlarmCardView,{card:ac,onAction:()=>{}}));
 assert.equal(r.doc.querySelector('textarea').value,'B*** hat die Tür geschlossen');assert.ok(!r.doc.body.innerHTML.includes('Lutz'));
 r=render(h(AlarmCardView,{card:{...ac,state:'confirmed',decidedAt:'10:05'}}));
 assert.match(r.text,/B\*\*\* hat die Tür geschlossen/);assert.ok(!r.text.includes('Lutz'));
 const tab=tabStorage();
 try{
  const t=await mount({staffChat:()=>json({answer:'Karte.',proposals:[shownShift]}),haccpChat:()=>json({answer:'Karte.',proposals:[shownAlarm]})});
  try{
   await t.run(s=>s.send('Trag Bens Schicht vom Samstag nach',true));
   const id=msg(t.ref.session,'timeFix').id;
   await t.run(s=>s.staffHaccp(id,{type:'edit',field:'reason',value:'B*** hat vergessen zu stempeln!'}));
   await t.run(s=>s.staffHaccp(id,{type:'confirm'}));
   assert.equal(msg(t.ref.session,'timeFix').time.error,'Im Vorführ-Modus nicht bearbeitbar.');assert.equal(t.rpcs.length,0,'nothing saved after an edit');
   assert.equal(msg(t.ref.session,'timeFix').time.reason,'Ben Lutz hat vergessen zu stempeln','the real text is kept');
   await t.run(s=>s.staffHaccp(id,{type:'edit',field:'reason',value:'B*** hat vergessen zu stempeln'}));
   await t.run(s=>s.staffHaccp(id,{type:'confirm'}));
   assert.deepEqual(t.rpcs.map(([n,a])=>[n,a.p_reason]),shift.entries.map(()=>['correct_staff_time_v1','Ben Lutz hat vergessen zu stempeln']),'the real reason is saved');
   await t.run(s=>s.send('Welche Alarme sind offen?',true));
   const aid=msg(t.ref.session,'alarmAction').id;
   await t.run(s=>s.staffHaccp(aid,{type:'edit',field:'initials',value:'TT'}));
   await t.run(s=>s.staffHaccp(aid,{type:'edit',field:'action',value:'B*** hat die Tür zu gemacht'}));
   await t.run(s=>s.staffHaccp(aid,{type:'confirm'}));
   assert.equal(msg(t.ref.session,'alarmAction').alarm.error,'Im Vorführ-Modus nicht bearbeitbar.');
   assert.ok(!t.rpcs.some(([n])=>n==='close_haccp_sensor_alarm_v1'));
   await t.run(s=>s.staffHaccp(aid,{type:'edit',field:'action',value:'B*** hat die Tür geschlossen'}));
   await t.run(s=>s.staffHaccp(aid,{type:'confirm'}));
   assert.equal(t.rpcs.find(([n])=>n==='close_haccp_sensor_alarm_v1')[1].p_action,'Ben Lutz hat die Tür geschlossen','the real action is saved');
  }finally{await t.done()}
  const key=[...tab.data.keys()].find(k=>tab.data.get(k).includes('alarmAction'));
  const back=model.loadKitchenChat(globalThis.sessionStorage,key).messages;
  assert.equal(sm.alarmActionShown(back.find(m=>m.kind==='alarmAction').alarm),'B*** hat die Tür geschlossen','still masked after a reload');
  assert.equal(sm.timeReasonShown(back.find(m=>m.kind==='timeFix').time),'B*** hat vergessen zu stempeln');
 }finally{tab.restore()}
});
