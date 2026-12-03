// Usta in Öffnungszeiten (src/hours.ts) with a fake model: the time it is given, the read tools (week, closed days,
// status through an allow-list), the proposals (checked against what they replace, only with 'propose', never written
// here), the gate errors and the budget. Synthetic data; a fixed clock; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const h=await load('hours.ts');
const d=await load('ustaDates.ts');
const gate=await load('privacyGate.ts');

// Wednesday, 02.12.2026, 10:00 in Berlin.
const NOW=new Date('2026-12-02T09:00:00Z');
function fakeModel(steps){
 const calls=[];let i=0;
 return {calls,model:{model:'fake:hours',async complete(input){calls.push(structuredClone(input));const s=typeof steps[i]==='function'?steps[i](input):steps[i];i++;
  return {model:'fake:hours',inputTokens:100,outputTokens:20,text:'',toolCalls:[],...s}}}};
}
function meter(allowed=true){const records=[];let asked=0;return {records,get asked(){return asked},usage:{async allow(){asked++;return allowed},async record(r){records.push(r)}}}}
const day=(weekday,opens,closes)=>({weekday,closed:!opens,opens:opens??null,closes:closes??null});
// What usta_hours_read_v1 answers, plus fields the allow-list must drop even if the database ever returned them.
const hoursRaw={timezone:'Europe/Berlin',now:'2026-12-02T10:00',
 week:[day(1,'11:00','22:00'),day(2,'11:00','22:00'),day(3,'11:00','22:00'),day(4,'11:00','22:00'),day(5,'11:00','02:00'),day(6,'12:00','23:00'),day(7)],
 closedDays:[{day:'2026-12-24',note:'Heiligabend',createdBy:'erika@example.invalid'}],
 status:{accepting_orders:false,state:'closed',paused_until:null,next_opening_at:'2026-12-02T10:00:00+00:00',timezone:'Europe/Berlin',note:'Erika krank',updated_by:'0c000000-0000-4000-8000-000000000001'},
 updatedBy:'erika@example.invalid'};
async function ask(question,{steps,usage=meter(),access='propose',readHours,readStatus,history}={}){
 const reads=[];
 const model=fakeModel(steps);
 const result=await h.answerHoursQuestion({question,history,access,model:model.model,usage:usage.usage,now:()=>NOW,
  readHours:readHours??(async()=>{reads.push(['hours']);return hoursRaw}),readStatus:readStatus??(async at=>{reads.push(['status',at]);return {accepting_orders:false,state:'closed',next_opening_at:'2026-12-25T10:00:00Z',closedDay:{day:'2026-12-24',note:'Heiligabend'},at:'2026-12-24T12:00'}})});
 return {result,reads,model,usage};
}
const seen=(model,call=1,i=0)=>JSON.parse(model.calls[call].messages.at(-1).toolResults[i].content);

test('dates: the restaurant\'s wall clock, local times to instants across summer and winter time, German forms',()=>{
 const t=h.hoursTime(NOW);
 assert.equal(t.heute,'Mittwoch, 02.12.2026');assert.equal(t.uhrzeit,'10:00');
 assert.deepEqual(t.tage[0],{datum:'2026-12-02',tag:'Mi 02.12.2026'});assert.equal(t.tage.length,8);
 assert.equal(d.localToUtc({year:2026,month:12,day:2},'18:00').toISOString(),'2026-12-02T17:00:00.000Z');
 assert.equal(d.localToUtc({year:2026,month:7,day:1},'18:00').toISOString(),'2026-07-01T16:00:00.000Z');
 assert.equal(d.localToUtc({year:2026,month:10,day:25},'12:00').toISOString(),'2026-10-25T11:00:00.000Z','after the change to winter time');
 assert.equal(d.germanMoment(new Date('2026-12-02T10:00:00Z'),'Europe/Berlin',{year:2026,month:12,day:2}),'heute, 11:00');
 assert.equal(d.germanMoment(new Date('2026-12-03T10:00:00Z'),'Europe/Berlin',{year:2026,month:12,day:2}),'morgen (Do 03.12.2026), 11:00');
 assert.equal(d.weekdayOf({year:2026,month:12,day:6}),7);
});

test('"Haben wir Heiligabend offen?": week, closed days and status through the allow-list; no note of a pause, no person',async()=>{
 const {result,reads,model,usage}=await ask('Haben wir Heiligabend offen? Und jetzt?',{steps:[
  {toolCalls:[{id:'a',name:'opening_hours',input:{}},{id:'b',name:'closed_days',input:{}},{id:'c',name:'open_status',input:{day:'',time:''}}]},
  {text:'## Heiligabend\nGeschlossen (eingetragen).'}]});
 assert.equal(result.ok,true);assert.deepEqual(result.proposals,[]);
 assert.deepEqual(reads,[['hours']],'one read for all three tools');
 assert.deepEqual(model.calls[0].tools.map(t=>t.name),['opening_hours','closed_days','open_status','propose_opening_hours','propose_closing_day','propose_pause']);
 assert.equal(model.calls[0].system,h.HOURS_SYSTEM_PROMPT);
 assert.match(model.calls[0].messages.at(-1).content,/<zeit>.*"heute":"Mittwoch, 02.12.2026","uhrzeit":"10:00"/s);
 assert.deepEqual(seen(model,1,0).woche.slice(3,7),[{tag:'Donnerstag',zeiten:'11:00–22:00 Uhr'},{tag:'Freitag',zeiten:'11:00–02:00 Uhr (bis nach Mitternacht)'},
  {tag:'Samstag',zeiten:'12:00–23:00 Uhr'},{tag:'Sonntag',zeiten:'geschlossen'}]);
 assert.deepEqual(seen(model,1,1),{geschlosseneTage:[{tag:'Do 24.12.2026',anlass:'Heiligabend'}]});
 assert.deepEqual(seen(model,1,2),{jetzt:{zustand:'geschlossen (außerhalb der Öffnungszeiten oder geschlossener Tag)',nimmtBestellungen:false,nächsteÖffnung:'heute, 11:00'}});
 const all=JSON.stringify(model.calls);
 for(const secret of ['Erika','erika@example','0c000000'])assert.ok(!all.includes(secret),secret);
 assert.doesNotThrow(()=>gate.assertPseudonymised(model.calls[1].messages));
 assert.equal(usage.asked,2);assert.equal(usage.records.length,2);
});

test('status at a moment: the local time becomes an instant for usta_hours_status_v1; the closed day and its note come along',async()=>{
 const {result,reads,model}=await ask('Sind wir am 24.12. mittags offen?',{steps:[{toolCalls:[{id:'s',name:'open_status',input:{day:'2026-12-24',time:'12:00'}}]},{text:'Nein.'}]});
 assert.equal(result.ok,true);
 assert.deepEqual(reads,[['status','2026-12-24T11:00:00.000Z']]);
 assert.deepEqual(seen(model),{zeitpunkt:'Do 24.12.2026, 12:00',zustand:'geschlossen (außerhalb der Öffnungszeiten oder geschlossener Tag)',nimmtBestellungen:false,
  nächsteÖffnung:'Fr 25.12.2026, 11:00',geschlossenerTag:'Heiligabend'});
 const bad=await ask('?',{steps:[{toolCalls:[{id:'s',name:'open_status',input:{day:'2028-01-01',time:'12:00'}}]},{text:'Zu weit.'}]});
 assert.equal(bad.model.calls[1].messages.at(-1).toolResults[0].isError,true);assert.deepEqual(bad.reads,[]);
});

test('weekly hours: only the changed weekdays, checked (HH:MM, not equal), with what they replace; nothing written here',async()=>{
 const {result,model}=await ask('Montags ab 10 Uhr öffnen.',{steps:[{toolCalls:[{id:'p',name:'propose_opening_hours',input:{days:[
  {weekday:2,closed:false,opens:'11:00',closes:'22:00'},{weekday:1,closed:false,opens:'10:00',closes:'22:00'}]}}]},{text:'Vorschlag steht als Karte bereit.'}]});
 assert.equal(result.ok,true);
 assert.deepEqual(result.proposals,[{kind:'hours.regular',days:[day(1,'10:00','22:00')],before:[day(1,'11:00','22:00')]}]);
 assert.deepEqual(seen(model).änderungen,[{tag:'Montag',vorher:'11:00–22:00 Uhr',nachher:'10:00–22:00 Uhr'}]);
 assert.match(seen(model).karte,/Bestätigen/);
 for(const days of [[{weekday:1,closed:false,opens:'25:00',closes:'22:00'}],[{weekday:1,closed:false,opens:'10:00',closes:'10:00'}],[{weekday:8,closed:true,opens:'',closes:''}],
  [{weekday:1,closed:true,opens:'',closes:''},{weekday:1,closed:true,opens:'',closes:''}],[],[{weekday:3,closed:false,opens:'11:00',closes:'22:00'}]]){
  const r=await ask('?',{steps:[{toolCalls:[{id:'p',name:'propose_opening_hours',input:{days}}]},{text:'Nein.'}]});
  assert.equal(r.model.calls[1].messages.at(-1).toolResults[0].isError,true,JSON.stringify(days));assert.deepEqual(r.result.proposals,[]);
 }
 const closed=await ask('Sonntag bleibt zu, Samstag auch.',{steps:[{toolCalls:[{id:'p',name:'propose_opening_hours',input:{days:[{weekday:6,closed:true,opens:'12:00',closes:'23:00'}]}}]},{text:'Karte.'}]});
 assert.deepEqual(closed.result.proposals[0].days,[day(6)],'closed carries no times');
});

test('closed day: today up to a year ahead, not one already closed, a short note; pause: until a local time, at most 7 days, with the state before',async()=>{
 const {result}=await ask('Silvester zu.',{steps:[{toolCalls:[{id:'c',name:'propose_closing_day',input:{day:'2026-12-31',note:'Silvester'}},
  {id:'p',name:'propose_pause',input:{mode:'paused',untilDay:'2026-12-02',untilTime:'11:30'}}]},{text:'Zwei Karten.'}]});
 assert.deepEqual(result.proposals,[{kind:'hours.closing_day',day:'2026-12-31',note:'Silvester'},
  {kind:'hours.pause',mode:'paused',until:'2026-12-02T10:30:00.000Z',before:{state:'closed',pausedUntil:null}}]);
 for(const input of [{day:'2026-12-24',note:''},{day:'2026-12-01',note:''},{day:'2028-01-01',note:''},{day:'2026-12-31',note:'x'.repeat(121)}]){
  const r=await ask('?',{steps:[{toolCalls:[{id:'c',name:'propose_closing_day',input}]},{text:'Nein.'}]});
  assert.equal(r.model.calls[1].messages.at(-1).toolResults[0].isError,true,JSON.stringify(input));assert.deepEqual(r.result.proposals,[]);
 }
 for(const input of [{mode:'paused',untilDay:'2026-12-10',untilTime:'12:00'},{mode:'paused',untilDay:'2026-12-02',untilTime:'09:00'},{mode:'paused',untilDay:'',untilTime:''},{mode:'open',untilDay:'',untilTime:''},{mode:'later',untilDay:'',untilTime:''}]){
  const r=await ask('?',{steps:[{toolCalls:[{id:'p',name:'propose_pause',input}]},{text:'Nein.'}]});
  assert.equal(r.model.calls[1].messages.at(-1).toolResults[0].isError,true,JSON.stringify(input));assert.deepEqual(r.result.proposals,[]);
 }
 const today=await ask('Heute zu.',{steps:[{toolCalls:[{id:'p',name:'propose_pause',input:{mode:'closed_today',untilDay:'',untilTime:''}}]},{text:'Karte.'}]});
 assert.deepEqual(today.result.proposals,[{kind:'hours.pause',mode:'closed_today',until:null,before:{state:'closed',pausedUntil:null}}]);
 const paused={...hoursRaw,status:{accepting_orders:false,state:'paused',paused_until:'2026-12-02T11:00:00Z',next_opening_at:'2026-12-02T11:00:00Z'}};
 const reopen=await ask('Wieder auf.',{readHours:async()=>paused,steps:[{toolCalls:[{id:'p',name:'propose_pause',input:{mode:'open',untilDay:'',untilTime:''}}]},{text:'Karte.'}]});
 assert.deepEqual(reopen.result.proposals,[{kind:'hours.pause',mode:'open',until:null,before:{state:'paused',pausedUntil:'2026-12-02T11:00:00.000Z'}}]);
});

test('read access (service, cashier): no propose tools offered, a proposal call refused; at most three cards per question',async()=>{
 const {result,model}=await ask('Mach montags um 10 auf.',{access:'read',steps:[{toolCalls:[{id:'p',name:'propose_opening_hours',input:{days:[{weekday:1,closed:false,opens:'10:00',closes:'22:00'}]}}]},{text:'Das ändern Inhaber oder Admin.'}]});
 assert.deepEqual(model.calls[0].tools.map(t=>t.name),['opening_hours','closed_days','open_status']);
 assert.equal(model.calls[1].messages.at(-1).toolResults[0].isError,true);assert.deepEqual(result.proposals,[]);
 const many=await ask('Vier Tage zu.',{steps:[{toolCalls:['2026-12-26','2026-12-27','2026-12-28','2026-12-29'].map((x,i)=>({id:'c'+i,name:'propose_closing_day',input:{day:x,note:''}}))},{text:'Karten.'}]});
 assert.equal(many.result.proposals.length,3);assert.equal(many.model.calls[1].messages.at(-1).toolResults[3].isError,true);
});

test('gate errors end the question; budget before every call; a failed read is told to the model',async()=>{
 const off=await ask('?',{readHours:async()=>{throw new h.HoursReadError('agent_off')},steps:[{toolCalls:[{id:'a',name:'opening_hours',input:{}}]},{text:'x'}]});
 assert.deepEqual(off.result,{ok:false,code:'agent_off'});
 const role=await ask('?',{readHours:async()=>{throw new h.HoursReadError('role_not_released')},steps:[{toolCalls:[{id:'a',name:'opening_hours',input:{}}]},{text:'x'}]});
 assert.deepEqual(role.result,{ok:false,code:'role_not_released'});
 const down=await ask('?',{readHours:async()=>{throw new Error('boom')},steps:[{toolCalls:[{id:'a',name:'opening_hours',input:{}}]},{text:'Gerade nicht lesbar.'}]});
 assert.equal(down.result.ok,true);assert.equal(down.model.calls[1].messages.at(-1).toolResults[0].isError,true);
 const broke=await ask('?',{usage:meter(false),steps:[{text:'x'}]});
 assert.deepEqual(broke.result,{ok:false,code:'budget_exhausted'});assert.equal(broke.model.calls.length,0);
 assert.deepEqual((await ask('',{steps:[]})).result,{ok:false,code:'invalid_question'});
});
