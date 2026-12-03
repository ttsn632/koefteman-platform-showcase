// Usta in Statistiken (src/stats.ts) with a fake model: the periods it is given, the read tools (revenue, top products,
// peak hours through an allow-list: counts and sums only, never an order or a customer), the period checks, the gate
// errors and the budget. Synthetic data; a fixed clock; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const s=await load('stats.ts');
const gate=await load('privacyGate.ts');

// Wednesday, 02.12.2026, 10:00 in Berlin.
const NOW=new Date('2026-12-02T09:00:00Z');
function fakeModel(steps){
 const calls=[];let i=0;
 return {calls,model:{model:'fake:stats',async complete(input){calls.push(structuredClone(input));const x=steps[i++];
  return {model:'fake:stats',inputTokens:100,outputTokens:20,text:'',toolCalls:[],...x}}}};
}
function meter(allowed=true){const records=[];let asked=0;return {records,get asked(){return asked},usage:{async allow(){asked++;return allowed},async record(r){records.push(r)}}}}
// Fields the allow-list must drop even if the database ever returned them.
const leak={orderId:'0d000000-0000-4000-8000-000000000001',orderNumber:4711,customerName:'Erika Mustermann',customerEmail:'erika@example.invalid',address:'Musterweg 1'};
const revenue={from:'2026-11-01',to:'2026-11-30',groupBy:'channel',orders:8,revenueCents:13850,averageCents:1731,notCounted:3,openOnline:{orders:1,revenueCents:1500,...leak},...leak,
 groups:[{key:'Abholung',orders:3,revenueCents:4500,averageCents:1500,...leak},{key:'Theke',orders:1,revenueCents:1250,averageCents:1250}]};
const top={products:[{name:'Köfte im Brot',quantity:6,revenueCents:3000,...leak},{name:'Köfte Teller',quantity:4,revenueCents:6000}],others:{products:2,quantity:7,revenueCents:2600},quantity:17};
const peak={days:30,orders:7,hours:[{hour:12,orders:3,revenueCents:3850},{hour:23,orders:2,revenueCents:3400}],weekdays:[{weekday:1,orders:5,revenueCents:8250}],...leak};
async function ask(question,{steps,usage=meter(),reads=[],readRevenue,readTopProducts,readPeakHours}={}){
 const model=fakeModel(steps);
 const result=await s.answerStatsQuestion({question,model:model.model,usage:usage.usage,now:()=>NOW,
  readRevenue:readRevenue??(async q=>{reads.push(['revenue',q]);return revenue}),
  readTopProducts:readTopProducts??(async q=>{reads.push(['top',q]);return top}),
  readPeakHours:readPeakHours??(async q=>{reads.push(['peak',q]);return peak})});
 return {result,reads,model,usage};
}
const seen=(model,i=0)=>JSON.parse(model.calls[1].messages.at(-1).toolResults[i].content);

test('periods: today, yesterday, this and last week (Monday to Sunday), last 30 days, months and years of the restaurant',()=>{
 const p=s.statsPeriods(NOW);
 assert.deepEqual(p.heute,{von:'2026-12-02',bis:'2026-12-02',name:'Mi 02.12.2026'});
 assert.deepEqual(p.gestern,{von:'2026-12-01',bis:'2026-12-01',name:'Di 01.12.2026'});
 assert.deepEqual(p.dieseWoche,{von:'2026-11-30',bis:'2026-12-06',name:'30.11.2026 bis 06.12.2026'});
 assert.deepEqual(p.letzteWoche,{von:'2026-11-23',bis:'2026-11-29',name:'23.11.2026 bis 29.11.2026'});
 assert.equal(p.letzte30Tage.von,'2026-11-03');
 assert.deepEqual(p.letzterMonat,{von:'2026-11-01',bis:'2026-11-30',name:'November 2026'});
 assert.equal(s.statsPeriods(new Date('2026-11-30T23:30:00Z')).heute.von,'2026-12-01','already 1 December in Berlin');
});

test('"Wie lief der November?": revenue per channel as euros, counted as on Statistiken with open online payments named apart; counts and sums only, no order, number or customer',async()=>{
 const {result,reads,model,usage}=await ask('Wie lief der November nach Kanal?',{steps:[{toolCalls:[{id:'r',name:'revenue',input:{from:'2026-11-01',to:'2026-11-30',groupBy:'channel'}}]},
  {text:'## November 2026\nUmsatz: **138,50 €**'}]});
 assert.equal(result.ok,true);assert.match(result.answer,/138,50 €/);
 assert.deepEqual(reads,[['revenue',{from:'2026-11-01',to:'2026-11-30',groupBy:'channel'}]]);
 assert.deepEqual(model.calls[0].tools.map(t=>t.name),['revenue','top_products','peak_hours']);
 assert.equal(model.calls[0].system,s.STATS_SYSTEM_PROMPT);
 assert.match(model.calls[0].messages.at(-1).content,/<zeit>.*"letzteWoche":\{"von":"2026-11-23","bis":"2026-11-29"/s);
 assert.deepEqual(seen(model),{zeitraum:'01.11.2026 bis 30.11.2026',bestellungen:8,umsatz:'138,50 €',durchschnittBestellwert:'17,31 €',
  nichtGezählt:'3 Bestellungen (storniert, Zahlung fehlgeschlagen oder erstattet)',
  davonOnlineNochOffen:'1 Bestellung, 15,00 € (im Umsatz wie unter Statistiken; die Übersicht zählt sie erst, wenn bezahlt)',
  gruppen:[{kanal:'Abholung',bestellungen:3,umsatz:'45,00 €',durchschnitt:'15,00 €'},{kanal:'Theke',bestellungen:1,umsatz:'12,50 €',durchschnitt:'12,50 €'}]});
 const all=JSON.stringify(model.calls);
 for(const secret of ['Erika','erika@example','Musterweg','0d000000','4711'])assert.ok(!all.includes(secret),secret);
 assert.doesNotThrow(()=>gate.assertPseudonymised(model.calls[1].messages));
 assert.equal(usage.asked,2);assert.equal(usage.records.length,2);
});

test('groups as German labels: days with weekday, ISO weeks, months, weekdays; unknown keys never passed on',()=>{
 assert.equal(s.groupLabel('day','2026-11-23'),'Mo 23.11.2026');
 assert.equal(s.groupLabel('week','2026-W48'),'KW 48/2026');
 assert.equal(s.groupLabel('month','2026-11'),'November 2026');
 assert.equal(s.groupLabel('weekday','7'),'Sonntag');
 assert.equal(s.groupLabel('channel','Erika Mustermann'),null);
 const empty=s.revenueForModel({orders:0,revenueCents:0,averageCents:null,notCounted:0,groups:[]},{from:'2026-10-01',to:'2026-10-31',groupBy:'day'});
 assert.deepEqual(empty,{zeitraum:'01.10.2026 bis 31.10.2026',bestellungen:0,umsatz:'0,00 €',durchschnittBestellwert:'–',gruppen:[],hinweis:'Keine gezählten Bestellungen in diesem Zeitraum.'});
});

test('top products and peak hours: names, quantities and euros; hours as ranges, weekdays by name',async()=>{
 const {model,reads}=await ask('Was verkaufen wir am meisten und wann ist am meisten los?',{steps:[{toolCalls:[
  {id:'t',name:'top_products',input:{from:'2026-11-01',to:'2026-11-30',limit:2}},{id:'p',name:'peak_hours',input:{from:'2026-11-01',to:'2026-11-30'}}]},{text:'Köfte im Brot.'}]});
 assert.deepEqual(reads,[['top',{from:'2026-11-01',to:'2026-11-30',limit:2}],['peak',{from:'2026-11-01',to:'2026-11-30'}]]);
 assert.deepEqual(seen(model,0),{zeitraum:'01.11.2026 bis 30.11.2026',produkte:[{platz:1,name:'Köfte im Brot',menge:6,umsatz:'30,00 €'},{platz:2,name:'Köfte Teller',menge:4,umsatz:'60,00 €'}],
  übrige:{produkte:2,menge:7,umsatz:'26,00 €'},stückGesamt:17});
 assert.deepEqual(seen(model,1),{zeitraum:'01.11.2026 bis 30.11.2026',tage:30,bestellungen:7,
  jeStunde:[{stunde:'12–13 Uhr',bestellungen:3,umsatz:'38,50 €'},{stunde:'23–00 Uhr',bestellungen:2,umsatz:'34,00 €'}],jeWochentag:[{wochentag:'Montag',bestellungen:5,umsatz:'82,50 €'}]});
});

test('periods and groupings checked before any read: to before from, over two years, per day over 93 days, unknown grouping, limit',async()=>{
 for(const [name,input] of [['revenue',{from:'2026-11-30',to:'2026-11-01',groupBy:'none'}],['revenue',{from:'2023-01-01',to:'2026-11-30',groupBy:'none'}],
  ['revenue',{from:'2026-01-01',to:'2026-12-31',groupBy:'day'}],['revenue',{from:'2026-11-01',to:'2026-11-30',groupBy:'customer'}],
  ['top_products',{from:'2026-11-01',to:'2026-11-30',limit:21}],['peak_hours',{from:'2026-11-01',to:'Ende'}],['orders',{from:'2026-11-01',to:'2026-11-30'}]]){
  const r=await ask('?',{steps:[{toolCalls:[{id:'x',name,input}]},{text:'Nein.'}]});
  assert.equal(r.model.calls[1].messages.at(-1).toolResults[0].isError,true,JSON.stringify(input));assert.deepEqual(r.reads,[]);
 }
});

test('gate errors end the question; a refused read is told to the model; budget before every call',async()=>{
 const off=await ask('?',{readRevenue:async()=>{throw new s.StatsReadError('role_not_released')},steps:[{toolCalls:[{id:'r',name:'revenue',input:{from:'2026-11-01',to:'2026-11-30',groupBy:'none'}}]},{text:'x'}]});
 assert.deepEqual(off.result,{ok:false,code:'role_not_released'});
 const bad=await ask('?',{readRevenue:async()=>{throw new s.StatsReadError('invalid_input')},steps:[{toolCalls:[{id:'r',name:'revenue',input:{from:'2026-11-01',to:'2026-11-30',groupBy:'none'}}]},{text:'Abgelehnt.'}]});
 assert.equal(bad.result.ok,true);assert.equal(bad.model.calls[1].messages.at(-1).toolResults[0].isError,true);
 const broke=await ask('?',{usage:meter('daily_budget_exhausted'),steps:[{text:'x'}]});
 assert.deepEqual(broke.result,{ok:false,code:'daily_budget_exhausted'});assert.equal(broke.model.calls.length,0);
});
