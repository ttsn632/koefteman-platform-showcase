// Usta in Arbeitszeiten (src/staffTime.ts) with a fake model: the team and the open shifts as context with placeholders
// for the employees (never a name or an id to the model), the read tools (hours per person, shifts with entry numbers),
// the cards it drafts (a shift, an entry added, changed or voided: checked here, real values back), read-only roles
// without the propose tools, the Vorführ-Modus, the gate errors. Synthetic data; a fixed clock; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const st=await load('staffTime.ts');
const gate=await load('privacyGate.ts');

// Wednesday, 02.12.2026, 10:00 in Berlin.
const NOW=new Date('2026-12-02T09:00:00Z');
const AYSE='5a000000-0000-4000-8000-000000000001',BEN='5a000000-0000-4000-8000-000000000002',ALI='5a000000-0000-4000-8000-000000000003';
const E=n=>`5e000000-0000-4000-8000-00000000000${n}`;
const view={timeZone:'Europe/Berlin',
 staff:[{id:AYSE,firstName:'Ayse',lastName:'Kaya',hasPin:true,state:'in',since:'2026-12-02T06:00:00Z'},{id:BEN,firstName:'Ben',lastName:'Lutz',hasPin:false,state:'out',since:null}],
 // Every employee of the restaurant, names only: Ali left on 01.11.2026 (no row in the last weeks).
 names:[{id:AYSE,firstName:'Ayse',lastName:'Kaya'},{id:BEN,firstName:'Ben',lastName:'Lutz'},{id:ALI,firstName:'Ali',lastName:'Demir'}],
 shifts:[
  {staffId:AYSE,date:'2026-11-17',start:'2026-11-17T09:00:00Z',end:null,breakMinutes:0,workMinutes:null,status:'missing_out',hints:['Gehen fehlt'],corrected:false,
   entries:[{id:E(7),kind:'clock_in',at:'2026-11-17T09:00:00Z'}]},
  {staffId:BEN,date:'2026-11-30',start:'2026-11-30T09:00:00Z',end:null,breakMinutes:0,workMinutes:null,status:'missing_out',hints:['Gehen fehlt'],corrected:false,
   entries:[{id:E(1),kind:'clock_in',at:'2026-11-30T09:00:00Z'}]},
  {staffId:BEN,date:'2026-12-01',start:'2026-12-01T08:00:00Z',end:'2026-12-01T16:15:00Z',breakMinutes:30,workMinutes:465,status:'complete',hints:[],corrected:true,
   entries:[{id:E(2),kind:'clock_in',at:'2026-12-01T08:00:00Z'},{id:E(3),kind:'break_start',at:'2026-12-01T11:00:00Z'},{id:E(4),kind:'break_end',at:'2026-12-01T11:30:00Z'},
    {id:E(5),kind:'clock_out',at:'2026-12-01T16:15:00Z'}]},
  {staffId:AYSE,date:'2026-12-02',start:'2026-12-02T06:00:00Z',end:null,breakMinutes:0,workMinutes:180,status:'running',hints:[],corrected:false,
   entries:[{id:E(6),kind:'clock_in',at:'2026-12-02T06:00:00Z'}]},
 ]};
function fakeModel(steps){
 const calls=[];let i=0;
 return {calls,model:{model:'fake:staff',async complete(input){calls.push(structuredClone(input));const s=typeof steps[i]==='function'?steps[i](input,calls):steps[i];i++;
  return {model:'fake:staff',inputTokens:100,outputTokens:20,text:'',toolCalls:[],...s}}}};
}
const usage=()=>{const records=[];return {records,usage:{async allow(){return true},async record(r){records.push(r)}}}};
// The placeholder the model got for a person (from the first call's <team>).
const placeholderOf=(calls,nr)=>{const team=JSON.parse(calls[0].messages.at(-1).content.match(/<team>\n(.*)\n<\/team>/s)[1]);return team.find(t=>t.nr===nr).wer};
async function ask(question,steps,{canPropose=true,maskNames=false,readTime}={}){
 const reads=[];const model=fakeModel(steps);const meter=usage();
 const result=await st.answerStaffQuestion({question,model:model.model,usage:meter.usage,canPropose,maskNames,now:()=>NOW,
  readTime:readTime??(async p=>{reads.push(p);return view})});
 return {result,reads,model,meter};
}
const seen=calls=>JSON.stringify(calls);

test('"Wer ist heute da?": the team now and today as context, names only as placeholders, no id; the answer gets the names back',async()=>{
 const {result,reads,model,meter}=await ask('Wer ist heute da? Ist Ben Lutz schon gekommen?',[(input,calls)=>({text:`${placeholderOf(calls,'M1')} ist da seit 07:00. ${placeholderOf(calls,'M2')} ist nicht da.`})]);
 assert.equal(result.ok,true,JSON.stringify(result));
 assert.equal(result.answer,'Ayse Kaya ist da seit 07:00. Ben Lutz ist nicht da.');
 assert.deepEqual(result.proposals,[]);
 assert.deepEqual(reads,[{from:'2026-11-18',to:'2026-12-03'}],'the last 14 days and a day more on each side (the restaurant\'s time zone comes with it)');
 const first=model.calls[0];
 assert.equal(first.system,st.STAFF_SYSTEM_PROMPT);
 assert.deepEqual(first.tools.map(t=>t.name),['staff_hours','staff_shifts','propose_shift','propose_time_fix']);
 const msg=first.messages.at(-1).content;
 assert.match(msg,/"nr":"M1","wer":"MITARBEITER_[A-Z]+","stand":"da seit 07:00","heute":"07:00–jetzt \(3:00 Std\.\)"/);
 assert.match(msg,/"nr":"M2","wer":"MITARBEITER_[A-Z]+","stand":"nicht da","heute":"keine Schicht","stempeluhr":"keine PIN gesetzt"/);
 assert.match(msg,/<offen>\n\[\{"nr":"M2","tag":"Mo 30\.11\.2026","fehlt":"Gehen fehlt","kommen":"10:00"\}\]/);
 assert.match(msg,/Frage: Wer ist heute da\? Ist MITARBEITER_[A-Z]+ schon gekommen\?/);
 for(const clear of ['Ayse','Kaya','Ben','Lutz',AYSE,BEN,E(1),'5a000000','5e000000'])assert.ok(!seen(model.calls).includes(clear),clear);
 assert.equal(meter.records.length,1);
});

test('staff_hours: minutes per person for the period from the read, incomplete shifts named; no name or id in the tool result',async()=>{
 const {result,reads,model}=await ask('Wie viele Stunden diese Woche?',[{toolCalls:[{id:'t1',name:'staff_hours',input:{from:'2026-11-30',to:'2026-12-02'}}]},{text:'Zusammen 10:45 Std.'}]);
 assert.equal(result.ok,true);
 assert.deepEqual(reads.at(-1),{from:'2026-11-30',to:'2026-12-02'});
 const r=JSON.parse(model.calls[1].messages.at(-1).toolResults[0].content);
 assert.equal(r.zeitraum,'Mo 30.11.2026 bis Mi 02.12.2026');
 assert.deepEqual(r.jePerson.map(p=>[p.nr,p.arbeitszeit,p.schichten,p.unvollständig??0,p.läuftNoch??false]),[['M1','3:00 Std.',1,0,true],['M2','7:45 Std.',2,1,false]]);
 assert.equal(r.summe,'10:45 Std.');
 assert.match(r.hinweis,/zählen nicht mit/);
 assert.ok(!seen(model.calls[1].messages.at(-1)).match(/Ayse|Lutz|5a000000|5e000000/));
 const bad=await ask('x',[{toolCalls:[{id:'t1',name:'staff_hours',input:{from:'2026-09-01',to:'2026-12-02'}}]},{text:'ok'}]);
 assert.equal(bad.model.calls[1].messages.at(-1).toolResults[0].isError,true,'at most 62 days');
});

test('propose_time_fix add: Ben\'s missing Gehen as a card with real values (UTC from the restaurant\'s time), the reason as said',async()=>{
 const {result,model}=await ask('Ben ist am Montag um 18 Uhr gegangen, trag das nach',[
  (input,calls)=>({toolCalls:[{id:'p1',name:'propose_time_fix',input:{action:'add',staff:'M2',kind:'clock_out',day:'2026-11-30',time:'18:00',reason:`${placeholderOf(calls,'M2')} hat Gehen vergessen`}}]}),
  {text:'Ich habe die Karte vorbereitet.'}]);
 assert.equal(result.ok,true);
 assert.deepEqual(result.proposals,[{kind:'time.add',staffId:BEN,staffName:'Ben Lutz',entry:{kind:'clock_out',at:'2026-11-30T17:00:00.000Z'},reason:'Ben Lutz hat Gehen vergessen'}]);
 const said=model.calls[1].messages.at(-1).toolResults[0];
 assert.equal(said.isError,undefined);
 assert.match(said.content,/Karte 1 gezeigt \(M2: ergänzen Gehen Mo 30\.11\.2026, 18:00\)/);
});

test('a card for a day 01–09 passes the gate of privacyGate.ts: no "date time" that reads like a phone number goes back to the model',async()=>{
 // Regression: "Di 01.12.2026 18:00" matched the phone detector, so the second call was refused (model_input_not_pseudonymised).
 const {result,model}=await ask('Ben ist am Dienstag um 18 Uhr gegangen und hat am Samstag 01.11. von 17 bis 1 Uhr gearbeitet',[
  ()=>({toolCalls:[{id:'p1',name:'propose_time_fix',input:{action:'add',staff:'M2',kind:'clock_out',day:'2026-12-01',time:'08:00',reason:'Gehen vergessen'}},
   {id:'p2',name:'propose_shift',input:{staff:'M2',day:'2026-11-01',start:'07:00',end:'09:30',breakStart:null,breakEnd:null,reason:'Stempeluhr war aus'}}]}),
  {text:'Zwei Karten liegen bereit.'}]);
 assert.equal(result.ok,true,JSON.stringify(result));
 const results=model.calls[1].messages.at(-1).toolResults.map(r=>r.content);
 assert.match(results[0],/ergänzen Gehen Di 01\.12\.2026, 08:00/);
 assert.match(results[1],/Schicht So 01\.11\.2026: Kommen 07:00/);
 assert.deepEqual(gate.clearValues(gate.requestTexts(model.calls[1].messages)),[]);
});

test('propose_time_fix change and void need the entry\'s number from staff_shifts; the proposal carries the entry\'s id and before/after',async()=>{
 const {result,model}=await ask('Ben kam gestern schon um 8:45',[
  {toolCalls:[{id:'s1',name:'staff_shifts',input:{staff:'M2',from:'2026-12-01',to:'2026-12-01'}}]},
  {toolCalls:[{id:'p1',name:'propose_time_fix',input:{action:'change',staff:'M2',entry:'E1',day:'2026-12-01',time:'08:45',reason:'Früher angefangen'}},
   {id:'p2',name:'propose_time_fix',input:{action:'void',staff:'M2',entry:'E2',reason:'Versehentlich gestempelt'}},
   {id:'p3',name:'propose_time_fix',input:{action:'void',staff:'M1',entry:'E2',reason:'falsche Person'}}]},
  {text:'Zwei Karten.'}]);
 const shifts=JSON.parse(model.calls[1].messages.at(-1).toolResults[0].content);
 assert.deepEqual(shifts.schichten[0].einträge,['E1 Kommen 09:00','E2 Pause Beginn 12:00','E3 Pause Ende 12:30','E4 Gehen 17:15']);
 assert.equal(shifts.schichten[0].korrigiert,true);
 assert.deepEqual(result.proposals,[
  {kind:'time.change',staffId:BEN,staffName:'Ben Lutz',entryId:E(2),before:{kind:'clock_in',at:'2026-12-01T08:00:00Z'},after:{kind:'clock_in',at:'2026-12-01T07:45:00.000Z'},reason:'Früher angefangen'},
  {kind:'time.void',staffId:BEN,staffName:'Ben Lutz',entryId:E(3),before:{kind:'break_start',at:'2026-12-01T11:00:00Z'},reason:'Versehentlich gestempelt'}]);
 assert.equal(model.calls[2].messages.at(-1).toolResults[2].isError,true,'an entry of another person');
 const unknown=await ask('x',[{toolCalls:[{id:'p1',name:'propose_time_fix',input:{action:'void',staff:'M2',entry:'E9',reason:'weg damit'}}]},{text:'ok'}]);
 assert.deepEqual(unknown.result.proposals,[]);
 assert.match(unknown.model.calls[1].messages.at(-1).toolResults[0].content,/staff_shifts/);
});

test('propose_shift: Kommen, Pause, Gehen as one card (past midnight on the next day); refused in the future, without a reason, over 16 hours',async()=>{
 const {result}=await ask('Trag für Ayse Samstag 17 bis 1 Uhr nach, Pause 21 bis 21:30',[
  {toolCalls:[{id:'p1',name:'propose_shift',input:{staff:'M1',day:'2026-11-28',start:'17:00',end:'01:00',breakStart:'21:00',breakEnd:'21:30',reason:'Stempeluhr war aus'}}]},{text:'Karte.'}]);
 assert.deepEqual(result.proposals,[{kind:'time.shift',staffId:AYSE,staffName:'Ayse Kaya',day:'2026-11-28',reason:'Stempeluhr war aus',entries:[
  {kind:'clock_in',at:'2026-11-28T16:00:00.000Z'},{kind:'break_start',at:'2026-11-28T20:00:00.000Z'},{kind:'break_end',at:'2026-11-28T20:30:00.000Z'},{kind:'clock_out',at:'2026-11-29T00:00:00.000Z'}]}]);
 for(const [input,why] of [[{staff:'M1',day:'2026-12-02',start:'09:00',end:'17:00',reason:'heute'},/Zukunft/],[{staff:'M1',day:'2026-11-28',start:'09:00',end:'17:00',reason:'x'},/Begründung/],
   [{staff:'M1',day:'2026-11-28',start:'06:00',end:'05:00',reason:'lang'},/16 Stunden/],[{staff:'M9',day:'2026-11-28',start:'06:00',end:'14:00',reason:'wer'},/Nummer/],
   [{staff:'M1',day:'2026-11-28',start:'09:00',end:'17:00',breakStart:'18:00',breakEnd:'18:30',reason:'Pause'},/zwischen Kommen und Gehen/]]){
  const r=await ask('x',[{toolCalls:[{id:'p',name:'propose_shift',input}]},{text:'ok'}]);
  assert.deepEqual(r.result.proposals,[]);
  const said=r.model.calls[1].messages.at(-1).toolResults[0];
  assert.equal(said.isError,true);assert.match(said.content,why);
 }
 // An overlapping shift of the person is said on the card.
 const clash=await ask('x',[{toolCalls:[{id:'p',name:'propose_shift',input:{staff:'M2',day:'2026-12-01',start:'15:00',end:'20:00',reason:'Spätschicht'}}]},{text:'ok'}]);
 assert.match(clash.result.proposals[0].note,/schon eine Schicht 09:00–17:15/);
});

test('a role without propose gets the read tools only; the Vorführ-Modus masks names in the answer and on the cards; the gate closes the question',async()=>{
 const read=await ask('Trag Gehen nach',[{toolCalls:[{id:'p',name:'propose_time_fix',input:{action:'add',staff:'M2',kind:'clock_out',day:'2026-11-30',time:'18:00',reason:'vergessen'}}]},{text:'Darf ich nicht.'}],{canPropose:false});
 assert.deepEqual(read.model.calls[0].tools.map(t=>t.name),['staff_hours','staff_shifts']);
 assert.deepEqual(read.result.proposals,[]);
 assert.equal(read.model.calls[1].messages.at(-1).toolResults[0].isError,true);
 const masked=await ask('Wer fehlt?',[(input,calls)=>({toolCalls:[{id:'p',name:'propose_time_fix',input:{action:'add',staff:'M2',kind:'clock_out',day:'2026-11-30',time:'18:00',reason:'Gehen vergessen'}}]}),
  (input,calls)=>({text:`Bei ${placeholderOf(calls,'M2')} fehlt Gehen.`})],{maskNames:true});
 assert.equal(masked.result.answer,'Bei B*** fehlt Gehen.');
 assert.equal(masked.result.proposals[0].staffName,'B***');
 for(const code of ['agent_off','role_not_released']){
  const r=await ask('Wer ist da?',[{text:'nie'}],{readTime:async()=>{throw new st.StaffReadError(code)}});
  assert.deepEqual(r.result,{ok:false,code});assert.equal(r.model.calls.length,0);
 }
 const later=await ask('Stunden?',[{toolCalls:[{id:'t',name:'staff_hours',input:{from:'2026-11-01',to:'2026-11-30'}}]},{text:'nie'}],
  {readTime:async p=>{if(p.from==='2026-11-01')throw new st.StaffReadError('agent_off');return view}});
 assert.deepEqual(later.result,{ok:false,code:'agent_off'},'switched off in the middle: no answer');
 assert.deepEqual((await ask('',[{text:'x'}])).result,{ok:false,code:'invalid_question'});
});

test('periods: today, this and last week and month of the restaurant (Berlin) for the tools',()=>{
 const p=st.staffPeriods(NOW);
 assert.equal(p.heute,'Mi 02.12.2026');assert.equal(p.jetzt,'10:00');
 assert.deepEqual(p.dieseWoche,{von:'2026-11-30',bis:'2026-12-02',name:'seit Montag 30.11.2026'});
 assert.deepEqual(p.letzteWoche,{von:'2026-11-23',bis:'2026-11-29',name:'23.11.2026 bis 29.11.2026'});
 assert.deepEqual(p.letzterMonat,{von:'2026-11-01',bis:'2026-11-30',name:'November 2026'});
});

test('a former employee named in the question or the history reaches the model only as a placeholder; the answer gets the name back',async()=>{
 const {result,model}=await ask('Wie viele Stunden hatte Ali Demir im Oktober?',[(input)=>{
  const who=input.messages.at(-1).content.match(/Frage: Wie viele Stunden hatte (MITARBEITER_[A-Z]+) im Oktober\?/);
  return {text:who?`${who[1]} hatte im Oktober keine Schicht.`:'Name im Klartext.'};
 }]);
 assert.equal(result.answer,'Ali Demir hatte im Oktober keine Schicht.');
 for(const clear of ['Ali','Demir',ALI])assert.ok(!seen(model.calls).includes(clear),clear);
});

test('the restaurant\'s today decides the context: in another time zone the read covers its last 14 days and the open shifts are those',async()=>{
 // 09:00 UTC is 22:00 on Tuesday 01.12. in Pago Pago (UTC−11), already Wednesday in Berlin.
 const reads=[];
 const {model}=await ask('Wo fehlt Gehen?',[{text:'ok'}],{readTime:async p=>{reads.push(p);return {...view,timeZone:'Pacific/Pago_Pago'}}});
 assert.ok(reads[0].from<='2026-11-18'&&reads[0].to>='2026-12-01',JSON.stringify(reads[0]));
 const msg=model.calls[0].messages.at(-1).content;
 assert.match(msg,/"heute":"Di 01\.12\.2026"/);
 const open=JSON.parse(msg.match(/<offen>\n(.*)\n<\/offen>/s)[1]);
 assert.deepEqual(open.map(o=>o.tag),['Mo 30.11.2026'],'17.11. is older than its 14 days');
});

test('Vorführ-Modus: the card carries the real reason to save and the masked one to show',async()=>{
 const {result}=await ask('Trag für Ben gestern Gehen nach',[(input,calls)=>({toolCalls:[{id:'p',name:'propose_time_fix',
  input:{action:'add',staff:'M2',kind:'clock_out',day:'2026-11-30',time:'18:00',reason:`${placeholderOf(calls,'M2')} hat vergessen zu stempeln`}}]}),{text:'Karte.'}],{maskNames:true});
 const p=result.proposals[0];
 assert.equal(p.staffName,'B***');
 assert.equal(p.reason,'Ben Lutz hat vergessen zu stempeln','saved as it is');
 assert.equal(p.shownReason,'B*** hat vergessen zu stempeln','shown masked');
 const plain=await ask('x',[(input,calls)=>({toolCalls:[{id:'p',name:'propose_time_fix',
  input:{action:'add',staff:'M2',kind:'clock_out',day:'2026-11-30',time:'18:00',reason:'Gehen vergessen'}}]}),{text:'Karte.'}]);
 assert.ok(!('shownReason' in plain.result.proposals[0]),'only in the Vorführ-Modus');
});

test('a first name shared with a former employee means the one current employee; shared by two current ones it stays open',async()=>{
 const KAYA='5a000000-0000-4000-8000-000000000011',YILDIZ='5a000000-0000-4000-8000-000000000012',DEMIR='5a000000-0000-4000-8000-000000000013';
 const member=(id,firstName,lastName)=>({id,firstName,lastName,hasPin:true,state:'out',since:null});
 const team=(staff)=>({timeZone:'Europe/Berlin',shifts:[],staff,names:[...staff.map(({id,firstName,lastName})=>({id,firstName,lastName,former:false})),{id:DEMIR,firstName:'Ali',lastName:'Demir',former:true}]});
 const one=await ask('Trag für Ali gestern 17–23 Uhr nach',[{text:'ok'}],{readTime:async()=>team([member(KAYA,'Ali','Kaya')])});
 const msg=one.model.calls[0].messages.at(-1).content;
 assert.match(msg,new RegExp(`Frage: Trag für ${placeholderOf(one.model.calls,'M1')} gestern`),msg);
 for(const clear of ['Ali','Demir','Kaya'])assert.ok(!seen(one.model.calls).includes(clear),clear);
 const two=await ask('Trag für Ali gestern 17–23 Uhr nach',[{text:'Welche Ali?'}],{readTime:async()=>team([member(KAYA,'Ali','Kaya'),member(YILDIZ,'Ali','Yildiz')])});
 const asked=two.model.calls[0].messages.at(-1).content.match(/Frage: Trag für (\S+) gestern/)[1];
 assert.ok(![placeholderOf(two.model.calls,'M1'),placeholderOf(two.model.calls,'M2')].includes(asked),'not pinned on either');
 assert.ok(!seen(two.model.calls).includes('Ali'));
});
