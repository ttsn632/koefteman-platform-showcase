// Usta in Belege (src/belege.ts) with a fake model: the periods it is given, the read tools the Worker runs (sums and
// newest lines through an allow-list: no file, text, path or id reaches the model), filters restored from placeholders,
// the gate errors, the budget before every call, the answer check. Synthetic data; a fixed clock; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const b=await load('belege.ts');
const {AgentModelError}=await load('model.ts');
const gate=await load('privacyGate.ts');

// Wednesday, 02.12.2026, 10:00 in Berlin.
const NOW=new Date('2026-12-02T09:00:00Z');
function fakeModel(steps){
 const calls=[];let i=0;
 return {calls,model:{model:'fake:belege',async complete(input){calls.push(structuredClone(input));const s=typeof steps[i]==='function'?steps[i](input):steps[i];i++;
  return {model:'fake:belege',inputTokens:100,outputTokens:20,text:'',toolCalls:[],...s}}}};
}
function meter(allowed=true){const records=[];let asked=0;return {records,get asked(){return asked},usage:{async allow(){asked++;return typeof allowed==='function'?allowed(asked):allowed},async record(r){records.push(r)}}}}
// What usta_receipt_totals_v1 / usta_receipt_latest_v1 answer, plus fields the allow-list must drop even if the database ever returned them.
const leak={id:'0b000000-0000-4000-8000-000000000001',path:'t/0b000000.pdf',filePath:'t/0b000000.pdf',fileName:'rechnung-mustermann.pdf',text:'Rechnung an Erika Mustermann',
 createdBy:'erika@example.invalid',url:'https://storage.example.invalid/object/sign/x?token=abc'};
const totals={from:'2026-11-01',to:'2026-11-30',count:2,totalCents:17850,vatCents:2850,netCents:15000,withoutAmount:0,withoutVat:0,withoutDate:0,otherCurrency:0,
 toCheck:1,approved:1,sent:0,suppliers:2,...leak};
const latest={receipts:[{day:'2026-11-20',dated:true,supplier:'Le Patron GmbH',totalCents:5950,vatCents:950,currency:'EUR',category:'Lebensmittel',documentType:'invoice',status:'review',...leak}]};
async function ask(question,{steps,usage=meter(),readTotals,readLatest,history}={}){
 const reads=[];
 const model=fakeModel(steps??[{toolCalls:[{id:'t1',name:'receipt_totals',input:{from:'2026-11-01',to:'2026-11-30',groupBy:'none',supplier:'Le Patron'}}]},
  {text:'## Le Patron im November 2026\nSumme: **178,50 €** brutto'}]);
 const result=await b.answerBelegeQuestion({question,history,model:model.model,usage:usage.usage,now:()=>NOW,
  readTotals:readTotals??(async q=>{reads.push(['totals',q]);return totals}),readLatest:readLatest??(async q=>{reads.push(['latest',q]);return latest})});
 return {result,reads,model,usage};
}

test('periods: today and this/last month and year of the restaurant (Berlin), as von/bis for the tools and as names',()=>{
 const p=b.periods(NOW);
 assert.equal(p.heute,'02.12.2026');
 assert.deepEqual(p.dieserMonat,{von:'2026-12-01',bis:'2026-12-31',name:'Dezember 2026'});
 assert.deepEqual(p.letzterMonat,{von:'2026-11-01',bis:'2026-11-30',name:'November 2026'});
 assert.deepEqual(b.periods(new Date('2027-01-01T00:30:00+01:00')).letzterMonat,{von:'2026-12-01',bis:'2026-12-31',name:'Dezember 2026'},'January: December of last year');
 assert.deepEqual(b.periods(new Date('2026-11-30T23:30:00Z')).dieserMonat.name,'Dezember 2026','already 1 December in Berlin');
 assert.equal(b.parseDay('2026-02-30'),null);assert.equal(b.parseDay('2026-2-3'),null);assert.deepEqual(b.parseDay('2028-02-29'),{year:2028,month:2,day:29});
});

test('"Was hat Le Patron diesen Monat gekostet?": the tool reads the sums for the supplier; amounts as euros, no file, text, path or id to the model',async()=>{
 const {result,reads,model,usage}=await ask('Was hat Le Patron im November gekostet?');
 assert.equal(result.ok,true);
 assert.match(result.answer,/178,50 €/);
 assert.deepEqual(reads,[['totals',{from:'2026-11-01',to:'2026-11-30',groupBy:'none',supplier:'Le Patron',category:null}]]);
 assert.equal(model.calls.length,2);
 const first=model.calls[0];
 assert.equal(first.system,b.BELEGE_SYSTEM_PROMPT);
 assert.deepEqual(first.tools.map(t=>t.name),['receipt_totals','latest_receipts']);
 assert.match(first.messages.at(-1).content,/<zeit>.*"letzterMonat":\{"von":"2026-11-01","bis":"2026-11-30","name":"November 2026"\}/s);
 const toolResult=model.calls[1].messages.at(-1).toolResults[0];
 assert.equal(toolResult.id,'t1');
 const seen=JSON.parse(toolResult.content);
 assert.deepEqual(seen,{zeitraum:'01.11.2026 bis 30.11.2026',lieferantEnthält:'Le Patron',belege:2,summeBrutto:'178,50 €',umsatzsteuer:'28,50 €',summeNetto:'150,00 €',
  zuPrüfen:1,freigegeben:1,anLexwareGesendet:0});
 const all=JSON.stringify(model.calls);
 for(const secret of ['rechnung-mustermann','Erika','erika@example','storage.example','0b000000','token=abc'])assert.ok(!all.includes(secret),secret);
 // Each tool result passes the provider's gate (no clear value).
 assert.doesNotThrow(()=>gate.assertPseudonymised(model.calls[1].messages));
 assert.equal(usage.asked,2,'budget before every call');assert.equal(usage.records.length,2,'both calls metered');
});

test('newest receipts: lines with day (TT.MM.JJJJ), supplier, amounts, category, kind and status; nothing else',async()=>{
 const {result,model}=await ask('Welche Belege kamen zuletzt?',{steps:[{toolCalls:[{id:'l1',name:'latest_receipts',input:{limit:5}}]},{text:'Zuletzt: Le Patron GmbH.'}]});
 assert.equal(result.ok,true);
 const seen=JSON.parse(model.calls[1].messages.at(-1).toolResults[0].content);
 assert.deepEqual(seen,{belege:[{tag:'20.11.2026',lieferant:'Le Patron GmbH',brutto:'59,50 €',umsatzsteuer:'9,50 €',kategorie:'Lebensmittel',art:'Rechnung',status:'zu prüfen'}]});
});

test('groups by month and supplier as names, hints for receipts without amount or date',()=>{
 const q={from:'2026-10-01',to:'2026-11-30',groupBy:'month',supplier:null,category:null};
 const out=b.totalsForModel({count:3,totalCents:27850,vatCents:3850,netCents:24000,withoutAmount:1,withoutDate:2,groups:[{key:'2026-10',count:1,totalCents:10000,vatCents:1000},{key:'2026-11',count:2,totalCents:17850,vatCents:2850}]},q);
 assert.deepEqual(out.gruppen,[{monat:'Oktober 2026',belege:1,brutto:'100,00 €',umsatzsteuer:'10,00 €'},{monat:'November 2026',belege:2,brutto:'178,50 €',umsatzsteuer:'28,50 €'}]);
 assert.deepEqual(out.hinweise,['1 ohne Betrag (nicht in den Summen)','2 ohne Belegdatum (Tag des Hochladens gezählt)']);
 const s=b.totalsForModel({count:20,totalCents:1,vatCents:0,netCents:1,groups:[{key:'Metro',count:1,totalCents:100,vatCents:7},{key:'rest',groups:5,count:9,totalCents:500,vatCents:35}]},{...q,groupBy:'supplier'});
 assert.deepEqual(s.gruppen.map(g=>g.lieferant),['Metro','weitere 5']);
});

test('a supplier that looks like a person reaches the model as a placeholder and the read gets the real name back',async()=>{
 const asked=[];
 const {result,reads,model}=await ask('Was haben wir bei Tolga Yilmaz im November ausgegeben?',{steps:[
  input=>{const q=input.messages.at(-1).content;const ph=q.match(/[A-Z]+_[A-Z0-9]+/)?.[0];asked.push(ph);return {toolCalls:[{id:'t1',name:'receipt_totals',input:{from:'2026-11-01',to:'2026-11-30',groupBy:'none',supplier:ph??'Tolga Yilmaz'}}]}},
  {text:'Summe: **178,50 €**'}]});
 assert.equal(result.ok,true);
 assert.ok(asked[0],'the name was a placeholder');
 assert.ok(!JSON.stringify(model.calls[0].messages).includes('Tolga'),'no clear name to the model');
 assert.match(reads[0][1].supplier,/Tolga/,'the read uses the real name: '+reads[0][1].supplier);
});

test('refusals: bad periods and unknown tools go back to the model; a closed gate ends the question; budget and model errors',async()=>{
 let r=await ask('x',{steps:[{toolCalls:[{id:'a',name:'receipt_totals',input:{from:'2026-11-30',to:'2026-11-01',groupBy:'none'}},{id:'b',name:'delete_receipt',input:{}}]},{text:'Bitte enger fragen.'}]});
 assert.equal(r.result.ok,true);assert.equal(r.reads.length,0);
 const res=r.model.calls[1].messages.at(-1).toolResults;
 assert.equal(res[0].isError,true);assert.match(res[0].content,/JJJJ-MM-TT/);assert.equal(res[1].content,'Dieses Werkzeug gibt es nicht.');
 r=await ask('x',{readTotals:async()=>{throw new b.BelegeReadError('role_not_released')}});
 assert.deepEqual(r.result,{ok:false,code:'role_not_released'});
 r=await ask('x',{readTotals:async()=>{throw new b.BelegeReadError('invalid_input')}});
 assert.equal(r.result.ok,true);assert.match(r.model.calls[1].messages.at(-1).toolResults[0].content,/abgelehnt/);
 r=await ask('x',{readTotals:async()=>{throw new Error('net')}});
 assert.match(r.model.calls[1].messages.at(-1).toolResults[0].content,/nicht gelesen/);
 r=await ask('x',{usage:meter('daily_budget_exhausted')});
 assert.deepEqual(r.result,{ok:false,code:'daily_budget_exhausted'});assert.equal(r.model.calls.length,0);
 r=await ask('x',{usage:meter(n=>n===1)});
 assert.deepEqual(r.result,{ok:false,code:'budget_exhausted'},'budget asked before the second call too');
 r=await ask('x',{steps:[()=>{throw new AgentModelError('model_rate_limited',{retryAfterSeconds:7,inputTokens:5,model:'fake:belege'})}]});
 assert.deepEqual(r.result,{ok:false,code:'model_rate_limited',retryAfterSeconds:7});
 assert.deepEqual((await b.answerBelegeQuestion({question:'',readTotals:async()=>({}),readLatest:async()=>({}),model:fakeModel([]).model,usage:meter().usage})),{ok:false,code:'invalid_question'});
 // A placeholder the session never issued: no answer.
 r=await ask('x',{steps:[{text:'Das war PERSON_Q.'}]});
 assert.equal(r.result.ok,false);assert.equal(r.result.code,'answer_check_failed');
});

test('at most three model calls; a last call that still wants to read gets a short line',async()=>{
 const read={toolCalls:[{id:'t',name:'latest_receipts',input:{limit:3}}]};
 const {result,model}=await ask('x',{steps:[read,read,read,read]});
 assert.equal(model.calls.length,3);
 assert.equal(result.ok,true);assert.match(result.answer,/mehr nachlesen/);
});
