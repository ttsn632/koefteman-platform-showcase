// Usta in HACCP (src/haccp.ts) with a fake model: the overview as context (cold stores with limits, newest and today's
// values, open alarms with numbers instead of ids, today's core temperatures), the period read with the values out of
// limit and their action, the card for an alarm's corrective action (required for "außerhalb", never for a closed
// alarm), read-only roles without it, the gate errors, personal data in a corrective action pseudonymised. Synthetic data; a fixed
// clock; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const hc=await load('haccp.ts');

const NOW=new Date('2026-12-02T09:00:00Z');
const D1='6d000000-0000-4000-8000-000000000001',D2='6d000000-0000-4000-8000-000000000002';
const A1='7a000000-0000-4000-8000-000000000001',A2='7a000000-0000-4000-8000-000000000002',A3='7a000000-0000-4000-8000-000000000003';
const overview={timeZone:'Europe/Berlin',today:'2026-12-02',
 devices:[
  {id:D1,name:'Kühlung 1',kind:'cooling',maxCelsius:7,sensor:true,last:{celsius:9.1,at:'2026-12-02T08:40:00Z',source:'sensor',round:'spot',outOfLimit:true,backfill:false,unchanged:false,day:'2026-12-02'},
   today:{count:2,min:4.5,max:9.1,outOfLimit:1,manual:1}},
  {id:D2,name:'Tiefkühler',kind:'freezer',maxCelsius:-18,sensor:false,last:null,today:{count:0,min:null,max:null,outOfLimit:0,manual:0}}],
 alarms:[
  {id:A1,deviceName:'Kühlung 1',kind:'out_of_range',limitCelsius:7,startedAt:'2026-12-02T08:10:00Z',raisedAt:'2026-12-02T08:40:00Z',endedAt:null,lastCelsius:9.1,peakCelsius:9.4,
   lastReadingAt:'2026-12-02T08:40:00Z',valuesUnchanged:false,closedAt:null,hasAction:false,closedAutomatically:false},
  {id:A2,deviceName:'Tiefkühler',kind:'missing',limitCelsius:-18,startedAt:'2026-12-02T06:00:00Z',raisedAt:'2026-12-02T07:00:00Z',endedAt:null,lastCelsius:null,peakCelsius:null,
   lastReadingAt:'2026-12-01T20:00:00Z',valuesUnchanged:null,closedAt:null,hasAction:false,closedAutomatically:false},
  {id:A3,deviceName:'Kühlung 1',kind:'out_of_range',limitCelsius:7,startedAt:'2026-11-30T07:00:00Z',raisedAt:'2026-11-30T07:30:00Z',endedAt:'2026-11-30T08:00:00Z',lastCelsius:8.4,
   peakCelsius:8.6,lastReadingAt:'2026-11-30T08:00:00Z',closedAt:'2026-11-30T08:30:00Z',hasAction:true,closedAutomatically:false}],
 core:[{coreType:'Hähnchen',product:'Hähnchenspieß',celsius:68,minCelsius:72,outOfLimit:true,at:'2026-12-02T08:00:00Z',hasAction:false}]};
const readings={from:'2026-11-26',to:'2026-12-02',
 days:[{day:'2026-11-30',device:'Kühlung 1',kind:'device',count:2,min:4.1,max:8.4,outOfLimit:1,backfill:0}],
 outOfLimit:[{day:'2026-11-30',device:'Kühlung 1',product:null,kind:'device',celsius:8.4,limitCelsius:7,limitType:'max',round:'closing',source:'manual',at:'2026-11-30T19:00:00Z',
  action:'Tür war offen, nach 30 Min. 5,9 °C'}]};
function fakeModel(steps){
 const calls=[];let i=0;
 return {calls,model:{model:'fake:haccp',async complete(input){calls.push(structuredClone(input));const s=typeof steps[i]==='function'?steps[i](input):steps[i];i++;return {model:'fake:haccp',inputTokens:90,outputTokens:15,text:'',toolCalls:[],...s}}}};
}
async function ask(question,steps,{canPropose=true,maskNames=false,readOverview,readReadings}={}){
 const reads=[];const model=fakeModel(steps);const records=[];
 const result=await hc.answerHaccpQuestion({question,model:model.model,usage:{async allow(){return true},async record(r){records.push(r)}},canPropose,maskNames,now:()=>NOW,
  readOverview:readOverview??(async()=>overview),readReadings:readReadings??(async q=>{reads.push(q);return readings})});
 return {result,reads,model,records};
}

test('"Ist alles im Bereich?": cold stores, alarms and core temperatures as context, numbered, without ids; tools by role',async()=>{
 const {result,model,records}=await ask('Ist alles im Bereich?',[{text:'Nein: Kühlung 1 liegt bei 9,1 °C.'}]);
 assert.deepEqual(result,{ok:true,answer:'Nein: Kühlung 1 liegt bei 9,1 °C.',proposals:[],reads:0});
 const first=model.calls[0];
 assert.equal(first.system,hc.HACCP_SYSTEM_PROMPT);
 assert.deepEqual(first.tools.map(t=>t.name),['haccp_readings','propose_alarm_action']);
 const ctx=JSON.parse(first.messages.at(-1).content.match(/<haccp>\n(.*)\n<\/haccp>/s)[1]);
 assert.deepEqual(ctx.kühlstellen[0],{nr:'G1',kühlstelle:'Kühlung 1',art:'Kühlung',grenzwert:'höchstens 7,0 °C',messung:'Funkthermometer',
  neuester:'9,1 °C (heute, 09:40, Funkthermometer, Zwischenmessung, außerhalb)',heute:{werte:2,kleinster:'4,5 °C',größter:'9,1 °C',außerhalb:1,vonHand:1}});
 assert.equal(ctx.kühlstellen[1].neuester,'noch kein Wert');assert.equal(ctx.kühlstellen[1].heute,'heute noch kein Wert');
 assert.deepEqual(ctx.alarme.map(a=>[a.nr,a.art,a.status]),[['A1','außerhalb','offen'],['A2','kein Wert','offen'],['A3','außerhalb','geschlossen Mo 30.11.2026, 09:30, mit Maßnahme']]);
 assert.equal(ctx.alarme[0].höchster,'9,4 °C');
 assert.deepEqual(ctx.kerntemperaturenHeute,[{art:'Hähnchen',produkt:'Hähnchenspieß',wert:'68,0 °C',mindestens:'72,0 °C',zeit:'heute, 09:00',außerhalb:true,maßnahme:'fehlt'}]);
 for(const id of [D1,D2,A1,A2,A3,'6d000000','7a000000'])assert.ok(!JSON.stringify(model.calls).includes(id),id);
 assert.equal(records.length,1);
 const read=await ask('Alarme?',[{text:'Zwei offen.'}],{canPropose:false});
 assert.deepEqual(read.model.calls[0].tools.map(t=>t.name),['haccp_readings']);
});

test('haccp_readings: a period (optionally one cold store by number) with values out of limit and their action',async()=>{
 const {result,reads,model}=await ask('Was war diese Woche mit Kühlung 1?',[{toolCalls:[{id:'r1',name:'haccp_readings',input:{from:'2026-11-26',to:'2026-12-02',device:'G1'}}]},{text:'Einmal 8,4 °C.'}]);
 assert.equal(result.ok,true);
 assert.deepEqual(reads,[{from:'2026-11-26',to:'2026-12-02',deviceId:D1}]);
 const r=JSON.parse(model.calls[1].messages.at(-1).toolResults[0].content);
 assert.deepEqual(r.außerhalb,[{zeit:'Mo 30.11.2026, 20:00',kühlstelle:'Kühlung 1',wert:'8,4 °C',grenzwert:'höchstens 7,0 °C',quelle:'von Hand',maßnahme:'Tür war offen, nach 30 Min. 5,9 °C'}]);
 assert.deepEqual(r.jeTag[0],{tag:'Mo 30.11.2026',kühlstelle:'Kühlung 1',werte:2,kleinster:'4,1 °C',größter:'8,4 °C',außerhalb:1});
 for(const input of [{from:'2026-09-01',to:'2026-12-02'},{from:'2026-11-26',to:'2026-12-02',device:'G7'}]){
  const bad=await ask('x',[{toolCalls:[{id:'r',name:'haccp_readings',input}]},{text:'ok'}]);
  assert.equal(bad.model.calls[1].messages.at(-1).toolResults[0].isError,true);assert.equal(bad.reads.length,0);
 }
});

test('propose_alarm_action: an open alarm by number with the action as said; required for "außerhalb", optional for "kein Wert"; never a closed one',async()=>{
 const {result,model}=await ask('Kühlung 1: Tür war offen, ist zu, nach 30 Minuten 5,2 Grad. Schließ den Alarm.',[
  {toolCalls:[{id:'p1',name:'propose_alarm_action',input:{alarm:'A1',action:'Tür war offen, geschlossen, nach 30 Min. 5,2 °C'}},
   {id:'p2',name:'propose_alarm_action',input:{alarm:'A2'}},{id:'p3',name:'propose_alarm_action',input:{alarm:'A3',action:'nochmal'}}]},{text:'Zwei Karten.'}]);
 assert.deepEqual(result.proposals,[
  {kind:'haccp.alarm_action',alarmId:A1,deviceName:'Kühlung 1',alarmKind:'out_of_range',startedAt:'2026-12-02T08:10:00Z',limitCelsius:7,peakCelsius:9.4,lastCelsius:9.1,
   action:'Tür war offen, geschlossen, nach 30 Min. 5,2 °C',actionRequired:true},
  {kind:'haccp.alarm_action',alarmId:A2,deviceName:'Tiefkühler',alarmKind:'missing',startedAt:'2026-12-02T06:00:00Z',limitCelsius:-18,peakCelsius:null,lastCelsius:null,action:null,actionRequired:false}]);
 const said=model.calls[1].messages.at(-1).toolResults;
 assert.match(said[0].content,/Kürzel/);assert.equal(said[2].isError,true);assert.match(said[2].content,/schon geschlossen/);
 const missing=await ask('Schließ A1',[{toolCalls:[{id:'p',name:'propose_alarm_action',input:{alarm:'A1'}}]},{text:'Welche Maßnahme?'}]);
 assert.deepEqual(missing.result.proposals,[]);assert.match(missing.model.calls[1].messages.at(-1).toolResults[0].content,/Pflicht/);
 const twice=await ask('x',[{toolCalls:[{id:'a',name:'propose_alarm_action',input:{alarm:'A2'}},{id:'b',name:'propose_alarm_action',input:{alarm:'A2'}}]},{text:'ok'}]);
 assert.equal(twice.result.proposals.length,1);
 const read=await ask('Schließ A2',[{toolCalls:[{id:'p',name:'propose_alarm_action',input:{alarm:'A2'}}]},{text:'Darf ich nicht.'}],{canPropose:false});
 assert.deepEqual(read.result.proposals,[]);
});

test('the gate closes the question; a name or number in a corrective action goes to the model only as a placeholder',async()=>{
 for(const code of ['agent_off','role_not_released']){
  const r=await ask('x',[{text:'nie'}],{readOverview:async()=>{throw new hc.HaccpReadError(code)}});
  assert.deepEqual(r.result,{ok:false,code});assert.equal(r.model.calls.length,0);
 }
 const off=await ask('x',[{toolCalls:[{id:'r',name:'haccp_readings',input:{from:'2026-11-26',to:'2026-12-02'}}]},{text:'nie'}],{readReadings:async()=>{throw new hc.HaccpReadError('agent_off')}});
 assert.deepEqual(off.result,{ok:false,code:'agent_off'});
 // A corrective action is free text: a person's name or number in it reaches the model only as a placeholder, and the
 // answer gets it back.
 const named={...readings,outOfLimit:[{...readings.outOfLimit[0],action:'Herr Müller vom Kundendienst informiert, Rückruf 0176 1234567'}]};
 const r=await ask('x',[{toolCalls:[{id:'r',name:'haccp_readings',input:{from:'2026-11-26',to:'2026-12-02'}}]},{text:'Siehe Maßnahme.'}],{readReadings:async()=>named});
 assert.equal(r.result.ok,true);
 const sent=JSON.stringify(r.model.calls[1].messages.at(-1));
 assert.ok(!sent.includes('Müller')&&!sent.includes('1234567'),sent);
 assert.match(sent,/PERSON_[A-Z]+/);
});

test('Vorführ-Modus: the alarm card carries the real action to save and the masked one to show',async()=>{
 const {result,model}=await ask('Herr Müller hat die Tür geschlossen, schließ den Alarm von Kühlung 1.',[input=>{
  const who=input.messages.at(-1).content.match(/Frage: Herr (PERSON_[A-Z]+)/)?.[1]??'PERSON_X';
  return {toolCalls:[{id:'p',name:'propose_alarm_action',input:{alarm:'A1',action:`${who} hat die Tür geschlossen`}},{id:'q',name:'propose_alarm_action',input:{alarm:'A2'}}]};
 },{text:'Karten.'}],{maskNames:true});
 assert.ok(!JSON.stringify(model.calls).includes('Müller'));
 assert.equal(result.proposals[0].action,'Müller hat die Tür geschlossen','saved as it is');
 assert.equal(result.proposals[0].shownAction,'M*** hat die Tür geschlossen','shown masked');
 assert.equal(result.proposals[1].shownAction,'','no action: nothing to show');
 const plain=await ask('x',[{toolCalls:[{id:'p',name:'propose_alarm_action',input:{alarm:'A1',action:'Tür geschlossen'}}]},{text:'ok'}]);
 assert.ok(!('shownAction' in plain.result.proposals[0]),'only in the Vorführ-Modus');
});
