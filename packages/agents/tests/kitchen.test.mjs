// The kitchen agent of Usta (src/kitchen.ts) with a fake model: what reaches the model (operational fields and hints
// only; no name, phone, e-mail, address, note or order id; question pseudonymised), the Art. 9 block, the budget, the
// gate errors of the read model, the answer check and the allow-list of proposals; the restaurant's clock ("jetzt"),
// the orders of a day ("gestern") and times as local time; the always-on day status, the short lines of the current
// orders and of a day, the read tools (read_orders, read_day) the Worker runs itself, the month's and the day's budget
// before every model call, the short history. Synthetic data; a fixed clock; no network, no key.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const k=await load('kitchen.ts');
const {AgentModelError}=await load('model.ts');

const ID_NEW='0f000000-0000-4000-8000-000000000001',ID_PICKED='0f000000-0000-4000-8000-000000000002';
// A read model row as kitchen_agent_orders_v1 answers it, plus fields the allow-list must drop even if the database
// ever returned them.
const leak={customerName:'Erika Mustermann',customer_name:'Erika Mustermann',customerPhone:'+49 170 2223334',customerEmail:'erika@example.invalid',
 deliveryAddress:{address_line1:'Teststraße 7',postal_code:'10115',city:'Berlin'},notes:'Allergie: Nüsse, bitte bei Mustermann klingeln',
 receiptUrl:'https://receipt.example.invalid/r/1'};
const picked={id:ID_PICKED,orderNumber:34646,channel:'online',orderType:'pickup',status:'picked_up',paymentMethod:'cash',paymentStatus:'pending',
 subtotalCents:2400,deliveryFeeCents:0,discountCents:0,totalCents:2400,createdAt:'2026-11-01T17:02:11.123+00:00',updatedAt:'2026-11-01T17:40:04.577782+00:00',
 estimatedReadyAt:'2026-11-01T17:20:00.5+00:00',paymentExpiredAt:null,items:[{name:'Köfte Teller',quantity:2}],receiptsVisible:true,receipts:[],
 printJobs:[{type:'kitchen',status:'printed',attempts:1,errorCode:null,createdAt:'2026-11-01T17:02:12+00:00',printedAt:'2026-11-01T17:02:13+00:00'}],...leak};
const fresh={...picked,id:ID_NEW,orderNumber:512,status:'new',updatedAt:'2026-11-01T17:50:00+00:00',items:[{name:'Ayran',quantity:1}],printJobs:[]};
const read=(orders=[picked,fresh],receiptsEnabled=true)=>({role:'kitchen',receiptsEnabled,orders});

function fakeModel(answer=()=>({text:'Nr. 34646 ist abgeholt, aber die Barzahlung wurde nicht bestätigt.',toolCalls:[]})){
 const calls=[];
 return {calls,model:{model:'fake:kitchen',async complete(input){calls.push(input);const a=await answer(input);return {model:'fake:kitchen',inputTokens:120,outputTokens:30,toolCalls:[],...a}}}};
}
function meter(allowed=true){
 const records=[];let asked=0;
 return {records,get asked(){return asked},usage:{async allow(){asked++;return allowed},async record(r){records.push(r)}}};
}
// Monday, 02.11.2026, 14:05 in Berlin (UTC+1 since the end of summer time on 25.10.).
const NOW=new Date('2026-11-02T13:05:00Z');
// overview: what kitchen_agent_day_overview_v1 answers (an Error: it fails); without it no overview is read.
async function ask(question,{orders=read(),model=fakeModel(),usage=meter(),history,pageContext,dayOrders,now=NOW,overview,maskCustomerData,onPreview}={}){
 const reads=[],dayReads=[],overviewReads=[];
 const result=await k.answerKitchenQuestion({question,history,pageContext,model:model.model,usage:usage.usage,now:()=>now,maskCustomerData,onPreview,
  readOrders:async numbers=>{reads.push(numbers);if(orders instanceof Error)throw orders;return orders},
  readOrdersOfDay:async day=>{dayReads.push(day);const r=dayOrders??{...read(),day,total:2};if(r instanceof Error)throw r;return r},
  ...(overview===undefined?{}:{readDayOverview:async day=>{overviewReads.push(day);if(overview instanceof Error)throw overview;return {...overview,day}}})});
 return {result,reads,dayReads,overviewReads,model,usage,payload:JSON.stringify(model.calls)};
}
const contextOf=r=>JSON.parse(/<bestellungen>\n(.*)\n<\/bestellungen>/s.exec(r.model.calls[0].messages.at(-1).content)[1]);

test('"was ist mit der bestellung 34646 los": reads that order, the model gets status, payment, receipt and print with the hint',async()=>{
 const r=await ask('was ist mit der bestellung 34646 los',{orders:read([picked])});
 assert.deepEqual(r.reads,[[34646]]);
 assert.equal(r.result.ok,true);
 assert.equal(r.result.answer,'Nr. 34646 ist abgeholt, aber die Barzahlung wurde nicht bestätigt.');
 assert.deepEqual(r.result.proposals,[]);
 const [call]=r.model.calls;
 assert.equal(call.system,k.KITCHEN_SYSTEM_PROMPT);
 assert.deepEqual(call.tools.map(t=>t.name),['read_orders','read_day','propose_accept_order','propose_actions']);
 const content=call.messages.at(-1).content;
 const ctx=JSON.parse(/<bestellungen>\n(.*)\n<\/bestellungen>/s.exec(content)[1]);
 assert.equal(ctx.belegeAnKasse,true);
 assert.equal(ctx.jetzt,'Montag, 02.11.2026, 14:05 Uhr');
 assert.equal(ctx.auswahl,'Bestellungen mit den genannten Nummern (jedes Alter)');
 const [o]=ctx.bestellungen;
 assert.deepEqual(Object.keys(o).sort(),['art','belege','druck','erstellt','fertigGeplant','geaendert','hinweise','kanal','nummer','positionen','status','summe','zahlung','zahlungsart']);
 assert.deepEqual([o.nummer,o.status,o.zahlungsart,o.zahlung,o.summe],[34646,'Abgeholt','Barzahlung','offen','24,00 €']);
 assert.deepEqual(o.positionen,[{name:'Köfte Teller',menge:2}]);
 // the restaurant's local time without seconds (database times carry microseconds; UTC 17:02 is 18:02 in Berlin)
 assert.deepEqual([o.erstellt,o.geaendert,o.fertigGeplant],['01.11. 18:02','01.11. 18:40','01.11. 18:20']);
 assert.deepEqual(o.belege,[]);
 assert.deepEqual(o.druck,[{art:'Küchenbon',status:'gedruckt',versuche:1}]);
 assert.ok(o.hinweise.some(h=>h.includes('„Barzahlung bestätigen“ wurde nicht gedrückt')),o.hinweise.join(' | '));
 assert.ok(o.hinweise.some(h=>h.includes('noch keinen Kassenbeleg')),o.hinweise.join(' | '));
 assert.match(content,/Frage: was ist mit der bestellung 34646 los$/);
 assert.deepEqual(r.usage.records,[{model:'fake:kitchen',inputTokens:120,outputTokens:30,cacheWriteTokens:0,cacheReadTokens:0}]);
});

test('never in the model request: name, phone, e-mail, address, notes, receipt link or order id, even if the read returned them',async()=>{
 const r=await ask('Welche Bestellungen sind offen?');
 assert.deepEqual(r.reads,[null],'without a number: the current orders');
 for(const value of ['Erika','Mustermann','+49 170','2223334','erika@example.invalid','Teststraße','10115','Berlin','Nüsse','klingeln','receipt.example',ID_NEW,ID_PICKED,
  'customer','notes','address','phone','email'])
  assert.ok(!r.payload.includes(value),`${value} reached the model`);
});

test('the question is pseudonymised: phone, e-mail and a named person never reach the model, the answer gets them back',async()=>{
 const model=fakeModel(input=>{
  const q=input.messages.at(-1).content.split('Frage: ')[1];
  const placeholder=/TELEFON_\d+/.exec(q)[0];
  return {text:`Ich habe keine Nummer zu ${placeholder}.`};
 });
 const r=await ask('Frau Mustermann hat angerufen, Telefon 0170 2223334, Mail erika@example.invalid: ist Nr. 512 schon angenommen?',{model});
 for(const value of ['Mustermann','0170 2223334','2223334','erika@example.invalid'])assert.ok(!r.payload.includes(value),`${value} reached the model`);
 assert.match(r.payload,/TELEFON_\d+/);assert.match(r.payload,/EMAIL_\d+/);
 assert.deepEqual(r.reads,[[512]],'only order numbers are read, never the phone number');
 assert.equal(r.result.ok,true);
 assert.equal(r.result.answer,'Ich habe keine Nummer zu 0170 2223334.');
});

test('Vorführ-Modus: the answer shows masked shapes only, never the value typed in the question (docs/VORFUEHRMODUS.md)',async()=>{
 const model=fakeModel(input=>{
  const q=input.messages.at(-1).content.split('Frage: ')[1];
  const [phone]=/TELEFON_\d+/.exec(q),[mail]=/EMAIL_\d+/.exec(q),[person]=/PERSON_[A-Z]{1,2}/.exec(q);
  return {text:`${person} (${phone}, ${mail}): Nr. 512 ist noch nicht angenommen.`};
 });
 const r=await ask('Frau Mustermann hat angerufen, Telefon 0170 2223334, Mail erika@example.invalid: ist Nr. 512 schon angenommen?',{model,maskCustomerData:true});
 for(const value of ['Mustermann','0170 2223334','2223334','erika@example.invalid'])assert.ok(!r.payload.includes(value),`${value} reached the model`);
 assert.equal(r.result.ok,true);
 assert.equal(r.result.answer,'M*** (+49 *** ** 34, ***@***): Nr. 512 ist noch nicht angenommen.');
 const off=await ask('Frau Mustermann hat angerufen, Telefon 0170 2223334, Mail erika@example.invalid: ist Nr. 512 schon angenommen?',{model});
 assert.equal(off.result.answer,'Mustermann (0170 2223334, erika@example.invalid): Nr. 512 ist noch nicht angenommen.','off: the real values come back as before');
});

test('Vorführ-Modus: the streamed preview shows masked shapes only, never the value typed in the question',async()=>{
 const QUESTION='Frau Mustermann hat angerufen, Telefon 0170 2223334: ist Nr. 512 schon angenommen?';
 const model=()=>fakeModel(input=>{
  const q=input.messages.at(-1).content.split('Frage: ')[1];
  const [phone]=/TELEFON_\d+/.exec(q),[person]=/PERSON_[A-Z]{1,2}/.exec(q);
  const text=`Anruf von ${person}, Telefon ${phone}.\nNr. 512 ist noch nicht angenommen.\n`;
  for(const piece of text.match(/.{1,7}/gs))input.onText?.(piece);
  return {text:text.trim()};
 });
 const masked=[];
 const r=await ask(QUESTION,{model:model(),maskCustomerData:true,onPreview:e=>masked.push(e)});
 const shown=masked.filter(e=>e.type==='delta').map(e=>e.text).join('');
 assert.ok(shown.length>0,'the preview streamed');
 for(const value of ['Mustermann','0170 2223334','2223334'])assert.ok(!shown.includes(value),`${value} in the preview`);
 assert.equal(shown,'Anruf von M***, Telefon +49 *** ** 34.\nNr. 512 ist noch nicht angenommen.\n');
 assert.equal(r.result.answer,'Anruf von M***, Telefon +49 *** ** 34.\nNr. 512 ist noch nicht angenommen.');
 const real=[];
 const off=await ask(QUESTION,{model:model(),onPreview:e=>real.push(e)});
 assert.equal(real.filter(e=>e.type==='delta').map(e=>e.text).join(''),'Anruf von Mustermann, Telefon 0170 2223334.\nNr. 512 ist noch nicht angenommen.\n','off: real values as before');
 assert.equal(off.result.answer,'Anruf von Mustermann, Telefon 0170 2223334.\nNr. 512 ist noch nicht angenommen.');
});

test('history is pseudonymised again in a new session and numbers of the last question carry over',async()=>{
 const r=await ask('und wer darf das kassieren?',{history:[{role:'assistant',content:'Hallo'},{role:'user',content:'Was ist mit 34646? Kunde Erika Mustermann, erika@example.invalid'},
  {role:'assistant',content:'Nr. 34646 ist abgeholt.'},{role:'tool',content:'x'}],orders:read([picked])});
 assert.deepEqual(r.reads,[[34646]]);
 const turns=r.model.calls[0].messages;
 assert.deepEqual(turns.map(t=>t.role),['user','assistant','user'],'starts with the person, unknown roles dropped');
 assert.ok(!r.payload.includes('erika@example.invalid'));
});

test('Art. 9 block: a tagged part of the read stops the question before the budget and the model',async()=>{
 const usage=meter();
 const r=await ask('Was ist mit 34646?',{orders:read([{...picked,specialCategories:['health']}]),usage});
 assert.deepEqual(r.result,{ok:false,code:'special_category'});
 assert.equal(r.model.calls.length,0);assert.equal(usage.asked,0);
 const r2=await ask('Was ist mit 34646?',{orders:{...read([picked]),sensitive:true}});
 assert.deepEqual(r2.result,{ok:false,code:'special_category'});assert.equal(r2.model.calls.length,0);
});

test('budget used up: no model call',async()=>{
 const r=await ask('Was ist mit 34646?',{usage:meter(false)});
 assert.deepEqual(r.result,{ok:false,code:'budget_exhausted'});assert.equal(r.model.calls.length,0);
});

test('gate of the database: switch off or role not released is passed on, nothing reaches a model',async()=>{
 for(const code of ['agent_off','role_not_released','read_unavailable']){
  const r=await ask('Was ist mit 34646?',{orders:new k.KitchenReadError(code)});
  assert.deepEqual(r.result,{ok:false,code});assert.equal(r.model.calls.length,0);
 }
 const r=await ask('Was ist mit 34646?',{orders:new Error('boom')});
 assert.deepEqual(r.result,{ok:false,code:'read_unavailable'});
});

test('page context off and no number: nothing is read, the model is told why',async()=>{
 const r=await ask('Was ist los?',{pageContext:false});
 assert.deepEqual(r.reads,[]);assert.deepEqual(r.dayReads,[]);
 assert.match(r.payload,/Teilen der Seite ausgeschaltet/);
 assert.equal(r.result.ok,true);
});

test('proposals: only propose_accept_order for a new order of this context, each once, others dropped',async()=>{
 const model=fakeModel(()=>({text:'',toolCalls:[{name:'propose_accept_order',input:{orderNumber:512}},{name:'propose_accept_order',input:{orderNumber:512}},
  {name:'propose_accept_order',input:{orderNumber:34646}},{name:'propose_accept_order',input:{orderNumber:999}},{name:'cancel_order',input:{orderNumber:512}},
  {name:'propose_accept_order',input:{orderNumber:'512'}}]}));
 const r=await ask('Nimm 512 an',{model});
 assert.equal(r.result.ok,true);
 assert.equal(r.result.answer,'Ich kann Nr. 512 annehmen. Bitte bestätige unten.');
 assert.deepEqual(r.result.proposals,[{action:'accept_order',orderId:ID_NEW,orderNumber:512,channel:'online',orderType:'pickup',paymentMethod:'cash',
  paymentStatus:'pending',totalCents:2400,items:[{name:'Ayran',quantity:1}]}]);
 assert.equal(r.result.dropped,5);
});

test('answer check: a placeholder the session never issued or a clear value means no answer (codes only)',async()=>{
 const r=await ask('Was ist mit 34646?',{model:fakeModel(()=>({text:'Das war KUNDE_ZZ.'}))});
 assert.deepEqual(r.result,{ok:false,code:'answer_check_failed',issues:['unknown_placeholder']});
 const r2=await ask('Wer ist Frau Mustermann (erika@example.invalid)?',{model:fakeModel(()=>({text:'Das ist erika@example.invalid.'}))});
 assert.equal(r2.result.ok,false);assert.equal(r2.result.code,'answer_check_failed');
});

test('model errors keep their code and the billed tokens are recorded; an empty answer is invalid',async()=>{
 const usage=meter();
 const r=await ask('Was ist mit 34646?',{usage,model:fakeModel(()=>{throw new AgentModelError('model_rate_limited',{retryAfterSeconds:30,inputTokens:5,outputTokens:1,model:'fake:kitchen'})})});
 assert.deepEqual(r.result,{ok:false,code:'model_rate_limited',retryAfterSeconds:30});
 assert.deepEqual(usage.records,[{model:'fake:kitchen',inputTokens:5,outputTokens:1,cacheWriteTokens:0,cacheReadTokens:0}]);
 const r2=await ask('Was ist mit 34646?',{model:fakeModel(()=>({text:''}))});
 assert.deepEqual(r2.result,{ok:false,code:'model_invalid_response'});
});

test('a last turn with only propose_actions and no text answers with a short text and keeps the buttons',async()=>{
 const model=fakeModel(()=>({text:'',toolCalls:[{id:'t1',name:'propose_actions',input:{actions:[{action:'open_order',orderNumber:34646},{action:'show_orders',filter:'work'}]}}]}));
 const r=await ask('Was ist mit 34646?',{model});
 assert.equal(r.result.ok,true);
 assert.equal(r.result.answer,'Bitte wähle unten, wie es weitergeht.');
 assert.deepEqual(r.result.actions,[{kind:'open_order',orderId:ID_PICKED,orderNumber:34646},{kind:'show_orders',filter:'work'}]);
 const r2=await ask('Was ist mit 34646?',{model:fakeModel(()=>({text:'',toolCalls:[{id:'t1',name:'propose_actions',input:{actions:[{action:'refund',orderNumber:34646}]}}]}))});
 assert.deepEqual(r2.result,{ok:false,code:'model_invalid_response'});
});

test('invalid questions are refused before anything is read',async()=>{
 for(const q of ['','   ','x'.repeat(1001),null]){const r=await ask(q);assert.deepEqual(r.result,{ok:false,code:'invalid_question'});assert.deepEqual(r.reads,[])}
});

test('order numbers in a question: not times, amounts, dates or phone numbers',()=>{
 assert.deepEqual(k.orderNumbersIn('was ist mit der bestellung 34646 los'),[34646]);
 assert.deepEqual(k.orderNumbersIn('Nr. 512 und #48213, nochmal 512'),[512,48213]);
 assert.deepEqual(k.orderNumbersIn('um 18:30 für 12,50 € am 01.11.2026, in 15 min'),[]);
 assert.deepEqual(k.orderNumbersIn('ruf 0170 2223334 an'),[]);
 assert.deepEqual(k.orderNumbersIn('vor 20 Tagen, seit 14 Tage'),[]);
 assert.equal(k.orderNumbersIn(Array.from({length:12},(_,i)=>`Nr. ${100+i}`).join(' ')).length,10);
});

test('hints: failed and skipped receipts, failed prints, hidden receipt state, open online payment',()=>{
 const o=k.pickOrder({...picked,status:'ready',paymentMethod:'stripe',paymentStatus:'paid',receipts:[{kind:'sale',status:'failed',errorCode:'hellocash_422'},{kind:'cancellation',status:'skipped',errorCode:'receipts_off'}],
  printJobs:[{type:'kitchen',status:'failed',attempts:5,errorCode:'EPTR_COVER_OPEN'}]});
 const hints=k.orderHints(o,true);
 assert.ok(hints.some(h=>h.startsWith('Beleg fehlgeschlagen (Code hellocash_422)')),hints.join(' | '));
 assert.ok(hints.some(h=>h.startsWith('Beleg übersprungen (Code receipts_off)')));
 assert.ok(hints.some(h=>h==='Küchenbon fehlgeschlagen nach 5 Versuchen (Code EPTR_COVER_OPEN).'));
 assert.deepEqual(k.orderHints(k.pickOrder({...picked,receiptsVisible:false,receipts:null,printJobs:null}),true),[
  'Die Bestellung ist abgeholt, aber die Zahlung ist noch offen: „Barzahlung bestätigen“ wurde nicht gedrückt. Kassieren dürfen Service, Kasse, Admin und Inhaber (Bestellungen → Bestellung öffnen).',
  'Ein Kassenbeleg entsteht bei Barzahlung erst beim Kassieren.',
  'Beleg- und Druckstatus dieser Bestellung sind für deine Rolle nicht sichtbar.']);
 assert.deepEqual(k.orderHints(k.pickOrder({...fresh,paymentMethod:'paypal'}),false),['Die Bestellung wartet auf Annahme.','Die Online-Zahlung ist noch nicht abgeschlossen.']);
 assert.ok(!k.orderHints(k.pickOrder({...picked,orderType:'delivery'}),true).some(h=>h.includes('Zahlung ist noch offen')),'a delivery on its way is paid at the door');
 assert.ok(k.orderHints(k.pickOrder({...picked,orderType:'delivery',status:'delivered'}),true).some(h=>h.startsWith('Die Bestellung ist geliefert, aber die Zahlung ist noch offen')));
 assert.equal(k.pickOrder({...picked,id:'not-a-uuid'}),null);
 assert.equal(k.pickOrder({...picked,status:'lost'}),null);
});

// ---------------------------------------------------------------------------------------------
// The restaurant's clock and the orders of a day (report of 02.11.2026: "er wusste nicht, dass ich gestern eine
// Bestellung hatte, 34646, und er weiß nicht, was für ein Datum wir haben und wie spät es ist")
// ---------------------------------------------------------------------------------------------

test('the model knows date, weekday and time of the restaurant ("jetzt", Berlin local time), from the injected clock',async()=>{
 const r=await ask('Wie spät ist es?');
 assert.equal(contextOf(r).jetzt,'Montag, 02.11.2026, 14:05 Uhr');
 assert.match(r.model.calls[0].system,/„jetzt“ in <bestellungen> ist das heutige Datum mit Wochentag und die aktuelle Uhrzeit des Betriebs/);
 const summer=await ask('Wie spät ist es?',{now:new Date('2026-07-04T21:59:00Z')});
 assert.equal(contextOf(summer).jetzt,'Samstag, 04.07.2026, 23:59 Uhr','summer time: UTC+2');
 const midnight=await ask('Wie spät ist es?',{now:new Date('2026-11-01T23:30:00Z')});
 assert.equal(contextOf(midnight).jetzt,'Montag, 02.11.2026, 00:30 Uhr','after midnight in Berlin it is already the next day');
 assert.equal(k.formatNow(new Date('2026-11-02T13:05:00Z')),'Montag, 02.11.2026, 14:05 Uhr');
});

test('"hatte ich gestern eine Bestellung?": the orders of yesterday are read (not the current ones), with the day and its count',async()=>{
 const r=await ask('hatte ich gestern eine Bestellung?',{dayOrders:{role:'kitchen',receiptsEnabled:true,day:'2026-11-01',total:1,orders:[picked]}});
 assert.deepEqual(r.dayReads,['2026-11-01']);assert.deepEqual(r.reads,[]);
 const ctx=contextOf(r);
 assert.equal(ctx.auswahl,'Alle Bestellungen vom Sonntag, 01.11.2026 (gestern)');
 assert.equal(ctx.anzahlAmTag,1);
 assert.deepEqual(ctx.bestellungenKurz,['Nr. 34646 · Abgeholt · Abholung, Online-Shop · Barzahlung offen · 24,00 € · 01.11. 18:02 · übergeben, nicht kassiert'],
  'one short line per order of the day; details only through read_orders');
 assert.equal('bestellungen' in ctx,false);
 assert.equal(r.result.ok,true);
 for(const value of ['Erika','Mustermann','2223334','erika@example.invalid','Teststraße','Nüsse',ID_PICKED])assert.ok(!r.payload.includes(value),`${value} reached the model`);
 const none=await ask('und vorgestern?',{dayOrders:{role:'kitchen',receiptsEnabled:false,day:'2026-10-31',total:0,orders:[]}});
 assert.deepEqual(none.dayReads,['2026-10-31']);
 assert.equal(contextOf(none).hinweis,'An diesem Tag gibt es keine Bestellungen.');
 const many=await ask('Was war am Samstag?',{dayOrders:{...read(),day:'2026-10-31',total:47}});
 assert.equal(contextOf(many).hinweis,'Gezeigt sind die neuesten 2 von 47 Bestellungen dieses Tages.');
});

test('a number wins over a day; a day carries over from the last question; the page switch does not stop a named day',async()=>{
 const r=await ask('was war mit 34646 gestern?',{orders:read([picked])});
 assert.deepEqual(r.reads,[[34646]]);assert.deepEqual(r.dayReads,[]);
 const h=await ask('und welche davon bar?',{history:[{role:'user',content:'Was war gestern los?'},{role:'assistant',content:'Gestern gab es 2 Bestellungen.'}]});
 assert.deepEqual(h.dayReads,['2026-11-01']);
 const off=await ask('Was war am 01.11.?',{pageContext:false});
 assert.deepEqual(off.dayReads,['2026-11-01'],'a day named in the question is read like a number');
 const today=await ask('Was ist heute noch offen?');
 assert.deepEqual([today.reads,today.dayReads],[[null],[]],'"heute" is the current orders');
 assert.equal(contextOf(today).auswahl,'Aktuelle Bestellungen: offene und die in den letzten 12 Stunden geänderten');
 for(const q of ['Und was ist heute noch offen?','Was ist aktuell offen?','Was ist gerade offen?','und im Moment?','Gibt es neue Bestellungen?']){
  const now=await ask(q,{history:[{role:'user',content:'Was war gestern los?'},{role:'assistant',content:'Gestern gab es 2 Bestellungen.'}]});
  assert.deepEqual([now.reads,now.dayReads],[[null],[]],`"${q}" after a question about yesterday: the current orders`);
 }
 const after=await ask('und welche davon sind bezahlt?',{history:[{role:'user',content:'Was war gestern los?'},{role:'assistant',content:'Gestern gab es 2 Bestellungen.'},
  {role:'user',content:'Und was ist heute noch offen?'},{role:'assistant',content:'Offen ist eine.'}]});
 assert.deepEqual([after.reads,after.dayReads],[[null],[]],'the newest turn about today decides, not the older "gestern"');
 const filler=await ask('Und was ist jetzt mit der Zahlung?',{orders:read([picked]),history:[{role:'user',content:'Was ist mit 34646?'},{role:'assistant',content:'Nr. 34646 ist abgeholt.'}]});
 assert.deepEqual([filler.reads,filler.dayReads],[[[34646]],[]],'"jetzt" as a filler keeps the order of the last question');
 for(const q of ['Und wie ist der aktuelle Stand?','Ist bei der neuen Bestellung die Zahlung durch?']){
  const kept=await ask(q,{orders:read([picked]),history:[{role:'user',content:'Was ist mit 34646?'},{role:'assistant',content:'Nr. 34646 ist abgeholt.'}]});
  assert.deepEqual([kept.reads,kept.dayReads],[[[34646]],[]],`"${q}": a present marker never ends a carried order number`);
 }
 const monday=await ask('Wie viele neue Bestellungen hatten wir am Montag?');
 assert.deepEqual([monday.reads,monday.dayReads],[[],['2026-10-26']],'a named weekday wins over a present marker');
});

test('a day more than 13 days back or in the future is not read: the model is told to ask by number',async()=>{
 for(const q of ['Was war am 01.10.?','Was ist am 15.11.?','vor 20 Tagen?']){
  const r=await ask(q);
  assert.deepEqual([r.reads,r.dayReads],[[],[]],q);
  assert.match(contextOf(r).hinweis,/nur heute und die 13 Tage davor/);
 }
});

test('days in a question: gestern, vorgestern, vor N Tagen, weekdays (the last one before today), dates; first one wins',()=>{
 const day=(q,now=NOW)=>{const d=k.dayIn(q,now);return d===null?null:'outOfRange' in d?'out':k.isoDay(d.day)};
 assert.equal(day('hatte ich gestern eine Bestellung'),'2026-11-01');
 assert.equal(day('Vorgestern abend'),'2026-10-31');
 assert.equal(day('vor 3 Tagen'),'2026-10-30');
 assert.equal(day('am Samstag'),'2026-10-31');
 assert.equal(day('am Montag'),'2026-10-26','today is Monday: the Monday before');
 assert.equal(day('freitags'),'2026-10-30');
 assert.equal(day('am 01.11.'),'2026-11-01');
 assert.equal(day('am 1.11.2026'),'2026-11-01');
 assert.equal(day('am 27.10.26'),'2026-10-27');
 assert.equal(day('am 20.10. oder gestern'),'2026-10-20','the first one named');
 assert.equal(day('am 19.10.'),'out');
 assert.equal(day('am 31.02.'),null,'no such date');
 assert.equal(day('heute'),null);
 assert.equal(day('Was war jetzt am Montag?'),'2026-10-26','"jetzt" is a filler: the Monday before');
 assert.equal(day('Bestellung 34646 für 12,50 € um 18:30'),null);
 assert.equal(day('gestern',new Date('2026-11-01T23:30:00Z')),'2026-11-01','00:30 in Berlin: yesterday is the 1st');
 assert.equal(day('am 02.01.',new Date('2027-01-05T10:00:00Z')),'2027-01-02');
 assert.equal(day('am 30.12.',new Date('2027-01-05T10:00:00Z')),'2026-12-30','a date after today is of last year');
});

test('times reach the model as readable local time, never as ISO digits the pseudonymisation would take for a phone number',async()=>{
 const old={...picked,orderNumber:20001,createdAt:'2025-11-01T15:00:00.123456+00:00',updatedAt:'2025-11-01T15:30:59.999999+00:00',estimatedReadyAt:'2025-11-01T15:20:00Z'};
 const summer={...picked,orderNumber:20002,createdAt:'2026-07-01T12:00:00.5+00:00',updatedAt:'2026-07-01T12:30:00+02:00',estimatedReadyAt:null};
 const r=await ask('Was ist mit 20001 und 20002?',{orders:read([old,summer])});
 const [a,b]=contextOf(r).bestellungen;
 assert.deepEqual([a.erstellt,a.geaendert,a.fertigGeplant],['01.11.2025, 16:00','01.11.2025, 16:30','01.11.2025, 16:20'],'another year: with the year, comma before the time');
 assert.deepEqual([b.erstellt,b.geaendert,'fertigGeplant' in b],['01.07. 14:00','01.07. 12:30',false],'summer time');
 const messages=JSON.stringify(r.model.calls[0].messages);
 assert.ok(!/TELEFON_\d+/.test(messages),'no time became a phone placeholder: '+messages);
 assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(r.payload),'no ISO time reaches the model');
 for(const value of ['Erika','Mustermann','+49 170','2223334','erika@example.invalid','Teststraße','10115','Nüsse','klingeln','receipt.example',ID_PICKED])
  assert.ok(!r.payload.includes(value),`${value} reached the model`);
 assert.equal(k.formatLocalTime('2025-11-01T15:00:00.123456+00:00',NOW),'01.11.2025, 16:00');
 assert.equal(k.formatLocalTime('not a time',NOW),null);
 assert.equal(k.formatLocalTime('2026-11-01 17:02',NOW),null);
});

test('without the local format a date running into a time would reach the model as TELEFON_n (why times are formatted)',async()=>{
 // The question goes through the same pseudonymisation as the context: "01.11.2025 16:00" is taken for a phone number,
 // "01.11.2025, 16:00" and "01.11. 16:00" are not. The patterns of @koefteman/privacy stay as they are.
 const seen=async q=>{const r=await ask(q,{pageContext:false});return r.model.calls[0].messages.at(-1).content.split('Frage: ')[1]};
 assert.match(await seen('01.11.2025 16:00'),/TELEFON_\d+/);
 assert.equal(await seen('01.11.2025, 16:00'),'01.11.2025, 16:00');
 assert.equal(await seen('01.11. 16:00'),'01.11. 16:00');
});

// The day overview (kitchen_agent_day_overview_v1, migration 202611021801), as the database answers it, plus fields the
// allow-list must drop even if it ever returned them.
const overview={role:'kitchen',total:14,byStatus:{new:2,confirmed:1,in_preparation:3,ready:1,picked_up:4,on_the_way:1,delivered:1,cancelled:1},
 byType:{pickup:10,delivery:4},byChannel:{online:9,counter:5,phone:0},totalCents:31250,paid:{count:8,cents:19800},openPayments:{count:5,cents:9950},
 handedOverUnpaid:{count:1,cents:2400},failedPayments:0,refunded:1,receiptsVisibleOrders:10,receiptProblems:1,printFailed:2,
 firstAt:'2026-11-02T10:02:11.123456+00:00',lastAt:'2026-11-02T12:58:40+00:00',...leak,customers:['Erika Mustermann']};

test('"Wie läuft der Tag?": the current orders and today\'s overview (counts and sums of every order) reach the model, nothing personal',async()=>{
 const r=await ask('Wie läuft der Tag bisher?',{overview});
 assert.deepEqual(r.reads,[null],'the current orders');assert.deepEqual(r.overviewReads,['2026-11-02'],'and the overview of today (Berlin)');
 assert.equal(r.result.ok,true);
 const ctx=contextOf(r);
 assert.deepEqual(ctx.tagesueberblick,{
  tag:'Montag, 02.11.2026 (heute)',bestellungen:14,
  nachStatus:{'Neu (wartet auf Annahme)':2,'Bestätigt':1,'In Zubereitung':3,'Fertig':1,'Abgeholt':4,'Unterwegs':1,'Geliefert':1,'Storniert':1},
  nachArt:{Abholung:10,Lieferung:4},nachKanal:{'Online-Shop':9,Theke:5},summeOhneStornierte:'312,50 €',
  bezahlt:{anzahl:8,summe:'198,00 €'},offeneZahlungen:{anzahl:5,summe:'99,50 €'},uebergebenNichtKassiert:{anzahl:1,summe:'24,00 €'},erstattet:1,
  belegProbleme:1,druckFehler:2,belegUndDruckGezaehltFuer:'10 von 14 Bestellungen (die übrigen sieht deine Rolle nicht)',
  ersteBestellung:'02.11. 11:02',letzteBestellung:'02.11. 13:58'});
 for(const value of ['Erika','Mustermann','2223334','erika@example.invalid','Teststraße','10115','Nüsse','receipt.example','customers'])
  assert.ok(!r.payload.includes(value),`${value} reached the model`);
});

test('open orders say how long ago they came in (whole minutes); finished ones do not',async()=>{
 const arrived={...fresh,createdAt:'2026-11-02T12:47:30.5+00:00'};
 const r=await ask('Welche Bestellungen sind offen?',{orders:read([picked,arrived])});
 const lines=contextOf(r).bestellungenKurz;
 assert.equal(lines.find(l=>l.startsWith('Nr. 512 ')),'Nr. 512 · Neu (wartet auf Annahme) · Abholung, Online-Shop · Barzahlung offen · 24,00 € · 13:47, seit 17 min',
  'today: the clock only, with the minutes since it came in');
 assert.ok(!lines.find(l=>l.startsWith('Nr. 34646 ')).includes('seit'));
 const details=await ask('Was ist mit 512?',{orders:read([arrived])});
 assert.equal(contextOf(details).bestellungen[0].minutenSeitEingang,17,'by number: every detail');
});

test('the overview follows the day asked for; none for orders by number; a failed overview costs only the overview',async()=>{
 const day=await ask('Wie viele Bestellungen hatten wir gestern?',{overview:{...overview,total:1,byStatus:{picked_up:1},byType:{pickup:1},byChannel:{online:1},
  totalCents:1200,paid:{count:1,cents:1200},openPayments:{count:0,cents:0},handedOverUnpaid:{count:0,cents:0},refunded:0,receiptsVisibleOrders:1,receiptProblems:0,printFailed:0,
  firstAt:'2026-11-01T06:30:00+00:00',lastAt:'2026-11-01T06:30:00+00:00'},dayOrders:{role:'kitchen',receiptsEnabled:true,day:'2026-11-01',total:1,orders:[picked]}});
 assert.deepEqual(day.overviewReads,['2026-11-01']);
 assert.deepEqual(contextOf(day).tagesueberblick,{tag:'Sonntag, 01.11.2026 (gestern)',bestellungen:1,nachStatus:{Abgeholt:1},nachArt:{Abholung:1},
  nachKanal:{'Online-Shop':1},summeOhneStornierte:'12,00 €',bezahlt:{anzahl:1,summe:'12,00 €'},offeneZahlungen:{anzahl:0,summe:'0,00 €'},
  belegProbleme:0,druckFehler:0,ersteBestellung:'01.11. 07:30',letzteBestellung:'01.11. 07:30'});
 const byNumber=await ask('Was ist mit 34646?',{overview,orders:read([picked])});
 assert.deepEqual(byNumber.overviewReads,['2026-11-02'],'orders by number: the day status of today goes along (always on)');
 assert.equal(contextOf(byNumber).tagesueberblick.tag,'Montag, 02.11.2026 (heute)');
 const offByNumber=await ask('Was ist mit 34646?',{overview,orders:read([picked]),pageContext:false});
 assert.deepEqual(offByNumber.overviewReads,[],'"Sieht: …" off: only what the question names');
 const off=await ask('Was ist los?',{overview,pageContext:false});
 assert.deepEqual(off.overviewReads,[],'"Sieht: …" off and no day: no overview either');
 const failed=await ask('Wie läuft der Tag?',{overview:new k.KitchenReadError('read_unavailable')});
 assert.equal(failed.result.ok,true);assert.equal('tagesueberblick' in contextOf(failed),false);
 const broken=await ask('Wie läuft der Tag?',{overview:{total:'viele'}});
 assert.equal('tagesueberblick' in contextOf(broken),false,'an unusable overview is dropped');
 const tagged=await ask('Wie läuft der Tag?',{overview:{...overview,specialCategories:['health']}});
 assert.deepEqual(tagged.result,{ok:false,code:'special_category'},'a tagged overview stops the question');assert.equal(tagged.model.calls.length,0);
});

// ---------------------------------------------------------------------------------------------
// Cheaper context without losing knowledge (owner, 02.11.2026: "viel zu viel" for a few questions; "ja aber wenn wir
// weniger mitschicken, dann hat er kein kontext, er wusste ja nicht wieviele sachen in zubereitung waren"): the day
// status always goes along, the orders as short lines, details through read tools the Worker runs itself.
// ---------------------------------------------------------------------------------------------

// A model that answers call n with steps[n-1](input); the last step repeats. Each request is kept as it was sent.
function stepModel(...steps){
 const calls=[];
 return {calls,model:{model:'fake:kitchen',async complete(input){calls.push(structuredClone(input));const a=await steps[Math.min(calls.length,steps.length)-1](input,calls.length);
  return {model:'fake:kitchen',inputTokens:100,outputTokens:20,toolCalls:[],replay:[{type:'echo',n:calls.length}],...a}}}};
}
const readCall=(input,id='tu_1')=>({text:'',toolCalls:[{id,name:'read_orders',input}]});
const resultOf=(call,id='tu_1')=>call.messages.at(-1).toolResults.find(r=>r.id===id);

test('"Was ist in Zubereitung?": the day status and the short lines answer it in one call, without every detail of every order',async()=>{
 const cooking={...picked,id:'0f000000-0000-4000-8000-000000000009',orderNumber:777,status:'in_preparation',createdAt:'2026-11-02T12:35:00+00:00',updatedAt:'2026-11-02T12:40:00+00:00'};
 const r=await ask('Was ist in Zubereitung?',{orders:read([picked,fresh,cooking]),overview});
 assert.equal(r.model.calls.length,1);
 const ctx=contextOf(r);
 assert.equal(ctx.tagesueberblick.nachStatus['In Zubereitung'],3,'how many are cooking: always known');
 assert.equal('bestellungen' in ctx,false,'no full details of every order');
 assert.ok(ctx.bestellungenKurz.includes('Nr. 777 · In Zubereitung · Abholung, Online-Shop · Barzahlung offen · 24,00 € · 13:35, seit 30 min'),ctx.bestellungenKurz.join('\n'));
 assert.ok(!/positionen|Köfte Teller|Küchenbon/.test(r.payload),'items and print states only through read_orders');
 const messages=JSON.stringify(r.model.calls[0].messages);
 assert.ok(!/TELEFON_\d|KUNDE_|PERSON_|EMAIL_/.test(messages),'no line was taken for personal data: '+messages);
 for(const value of ['Erika','Mustermann','2223334','erika@example.invalid','Teststraße','Nüsse',ID_NEW,ID_PICKED,'0f000000-0000-4000-8000-000000000009'])
  assert.ok(!r.payload.includes(value),`${value} reached the model`);
});

test('read_orders: the model reads the details of an order from the short lines; known rows are not read again; budget and usage per call',async()=>{
 const usage=meter();
 const model=stepModel(()=>readCall({orderNumbers:[34646,48213]}),()=>({text:'Nr. 34646 ist abgeholt, aber nicht kassiert. Nr. 48213 gibt es nicht.'}));
 const reads=[];
 const result=await k.answerKitchenQuestion({question:'Was ist mit der abgeholten Bestellung?',model:model.model,usage:usage.usage,now:()=>NOW,
  readOrders:async numbers=>{reads.push(numbers);return numbers?read([]):read([picked,fresh])},readOrdersOfDay:async()=>{throw new Error('not asked')}});
 assert.equal(result.ok,true);
 assert.deepEqual(reads,[null,[48213]],'34646 was read with the current orders; only the unknown number is read again (under the JWT, by the Worker)');
 assert.equal(model.calls.length,2);assert.equal(usage.asked,2,'budget before every model call');
 assert.deepEqual(usage.records,[{model:'fake:kitchen',inputTokens:100,outputTokens:20,cacheWriteTokens:0,cacheReadTokens:0},{model:'fake:kitchen',inputTokens:100,outputTokens:20,cacheWriteTokens:0,cacheReadTokens:0}]);
 const second=model.calls[1];
 assert.deepEqual(second.messages.at(-2),{role:'assistant',content:'',replay:[{type:'echo',n:1}]},'the first answer goes back unchanged');
 const tool=JSON.parse(resultOf(second).content);
 assert.deepEqual(tool.nichtGefunden,[48213]);
 const [o]=tool.bestellungen;
 assert.deepEqual([o.nummer,o.status,o.zahlung],[34646,'Abgeholt','offen']);
 assert.deepEqual(o.positionen,[{name:'Köfte Teller',menge:2}]);
 assert.ok(o.hinweise.some(h=>h.includes('„Barzahlung bestätigen“ wurde nicht gedrückt')));
 const payload=JSON.stringify(model.calls);
 for(const value of ['Erika','Mustermann','+49 170','2223334','erika@example.invalid','Teststraße','10115','Nüsse','klingeln','receipt.example',ID_NEW,ID_PICKED])
  assert.ok(!payload.includes(value),`${value} reached the model`);
});

test('read tools of one turn: the reads start together; the results are taken in the order of the calls, whichever read answers first',async()=>{
 // Two read_orders in one model turn, the database slow; once the first read answers first, once the second.
 async function turn(secondFirst){
  const started=[],waiting=new Map();
  const model=stepModel(()=>({text:'',toolCalls:[{id:'a',name:'read_orders',input:{orderNumbers:[34646]}},{id:'b',name:'read_orders',input:{orderNumbers:[512]}}]}),
   ()=>({text:'Nr. 34646 ist abgeholt, Nr. 512 ist neu.'}));
  const pending=k.answerKitchenQuestion({question:'Was ist mit den beiden?',model:model.model,usage:meter().usage,now:()=>NOW,readOrdersOfDay:async()=>read(),
   readOrders:numbers=>{if(!numbers)return Promise.resolve(read([]));started.push(numbers[0]);
    return new Promise(resolve=>waiting.set(numbers[0],()=>resolve(read(numbers[0]===512?[fresh]:[picked]))))}});
  for(let tick=0;tick<20&&waiting.size<2;tick++)await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(started,[34646,512],'both reads are on their way before either answers');
  const startedBeforeAnyAnswer=[...started];
  for(const n of secondFirst?[512,34646]:[34646,512]){waiting.get(n)();await new Promise(r=>setTimeout(r,0))}
  const result=await pending;
  return {result,startedBeforeAnyAnswer,second:model.calls[1]};
 }
 const inOrder=await turn(false),reversed=await turn(true);
 assert.deepEqual(inOrder.startedBeforeAnyAnswer,[34646,512],'both reads are on their way before either answers');
 assert.deepEqual(reversed.startedBeforeAnyAnswer,[34646,512]);
 assert.equal(reversed.result.ok,true);
 assert.deepEqual(reversed.second.messages.at(-1).toolResults.map(r=>r.id),['a','b'],'results in the order of the calls');
 assert.deepEqual(JSON.parse(resultOf(reversed.second,'a').content).bestellungen.map(o=>o.nummer),[34646]);
 assert.deepEqual(JSON.parse(resultOf(reversed.second,'b').content).bestellungen.map(o=>o.nummer),[512]);
 assert.deepEqual(reversed.second.messages,inOrder.second.messages,'the same request to the model (same placeholders) whichever read answered first');
});

test('read_orders, then a proposal: an order read through the tool can be proposed for acceptance; the click stays with the person',async()=>{
 const model=stepModel(()=>readCall({orderNumbers:[512]}),()=>({text:'',toolCalls:[{id:'tu_2',name:'propose_accept_order',input:{orderNumber:512}}]}));
 const reads=[];
 const result=await k.answerKitchenQuestion({question:'Nimm die neue Bestellung an',model:model.model,usage:meter().usage,now:()=>NOW,readOrdersOfDay:async()=>read(),
  readOrders:async numbers=>{reads.push(numbers);return numbers?read([fresh]):read([])}});
 assert.equal(result.ok,true);
 assert.deepEqual(result.proposals.map(p=>[p.orderNumber,p.orderId]),[[512,ID_NEW]]);
 assert.equal(result.answer,'Ich kann Nr. 512 annehmen. Bitte bestätige unten.');
 assert.deepEqual(reads,[null,[512]]);
});

test('read_day: another day as short lines and its overview; out of range, a bad day and the switch "Sieht: …" off are refused to the model',async()=>{
 const model=stepModel(()=>({text:'',toolCalls:[{id:'d1',name:'read_day',input:{day:'2026-10-31'}},{id:'d2',name:'read_day',input:{day:'2026-10-01'}},
  {id:'d3',name:'read_day',input:{day:'31.10.'}},{id:'p1',name:'propose_accept_order',input:{orderNumber:999}},{id:'x1',name:'cancel_order',input:{}}]}),
  ()=>({text:'Am Samstag gab es 2 Bestellungen.'}));
 const r=await ask('Und am Wochenende davor?',{model,overview});
 assert.equal(r.result.ok,true);
 assert.deepEqual(r.dayReads,['2026-10-31']);assert.deepEqual(r.overviewReads,['2026-11-02','2026-10-31'],'today (always on), then the day the tool asked for');
 const second=model.calls[1];
 const day=JSON.parse(resultOf(second,'d1').content);
 assert.equal(day.auswahl,'Alle Bestellungen vom Samstag, 31.10.2026 (vorgestern)');
 assert.equal(day.bestellungenKurz.length,2);assert.equal(day.tagesueberblick.tag,'Samstag, 31.10.2026 (vorgestern)');
 assert.equal('jetzt' in day,false);
 assert.deepEqual([resultOf(second,'d2').isError,resultOf(second,'d3').isError],[true,true]);
 assert.match(resultOf(second,'d2').content,/nur heute und die 13 Tage davor|Nur heute und die 13 Tage davor/);
 assert.equal(resultOf(second,'p1').isError,undefined,'every tool call gets its result');
 assert.equal(resultOf(second,'x1').isError,true);
 assert.equal(r.result.dropped,2,'the proposal of an unknown order and the unknown tool are dropped');
 const off=stepModel(()=>({text:'',toolCalls:[{id:'d1',name:'read_day',input:{day:'2026-11-02'}},{id:'o1',name:'read_orders',input:{orderNumbers:[48213]}},
  {id:'o2',name:'read_orders',input:{orderNumbers:[34646]}}]}),()=>({text:'Dazu sehe ich nichts.'}));
 const o=await ask('Was ist mit 34646?',{model:off,pageContext:false,orders:read([picked])});
 assert.deepEqual(o.dayReads,[]);assert.deepEqual(o.reads,[[34646]],'"Sieht: …" off: nothing the person did not name is read');
 assert.equal(resultOf(off.calls[1],'d1').isError,true);assert.equal(resultOf(off.calls[1],'o1').isError,true);
 assert.equal(JSON.parse(resultOf(off.calls[1],'o2').content).bestellungen[0].nummer,34646,'a named order is still answered (from the rows already read)');
});

test('read tools: at most three model calls per question; a closed gate or Art. 9 data in a tool read end the question; a failed read is told',async()=>{
 const loop=stepModel(()=>readCall({orderNumbers:[34646]}));
 const r=await ask('Was ist los?',{model:loop});
 assert.equal(loop.calls.length,3,'MAX_MODEL_CALLS');
 assert.equal(r.result.ok,true);assert.match(r.result.answer,/Bitte frag enger/);
 const preamble=stepModel(()=>({...readCall({orderNumbers:[34646]}),text:'Ich schaue mir Nr. 34646 an …'}));
 const p=await ask('Was ist los?',{model:preamble});
 assert.equal(preamble.calls.length,3);assert.match(p.result.answer,/Bitte frag enger/);assert.doesNotMatch(p.result.answer,/Ich schaue/);
 assert.equal(k.KITCHEN_MAX_TOKENS,2048);
 const closed=stepModel(()=>readCall({orderNumbers:[48213]}),()=>({text:'x'}));
 const reads=[];
 const c=await k.answerKitchenQuestion({question:'Was ist los?',model:closed.model,usage:meter().usage,now:()=>NOW,readOrdersOfDay:async()=>read(),
  readOrders:async numbers=>{reads.push(numbers);if(numbers)throw new k.KitchenReadError('agent_off');return read()}});
 assert.deepEqual(c,{ok:false,code:'agent_off'});assert.equal(closed.calls.length,1);
 const failing=stepModel(()=>readCall({orderNumbers:[48213]}),()=>({text:'Gerade nicht lesbar.'}));
 const f=await k.answerKitchenQuestion({question:'Was ist los?',model:failing.model,usage:meter().usage,now:()=>NOW,readOrdersOfDay:async()=>read(),
  readOrders:async numbers=>{if(numbers)throw new Error('db down');return read()}});
 assert.equal(f.ok,true);assert.deepEqual(resultOf(failing.calls[1]),{id:'tu_1',content:'Die Bestellungen konnten gerade nicht gelesen werden.',isError:true});
 const tagged=stepModel(()=>readCall({orderNumbers:[48213]}),()=>({text:'x'}));
 const t=await k.answerKitchenQuestion({question:'Was ist los?',model:tagged.model,usage:meter().usage,now:()=>NOW,readOrdersOfDay:async()=>read(),
  readOrders:async numbers=>numbers?read([{...picked,orderNumber:48213,specialCategories:['health']}]):read()});
 assert.deepEqual(t,{ok:false,code:'special_category'});assert.equal(tagged.calls.length,1,'never sent to the model');
});

test('budget per call: the day\'s budget used up says so; refused at the second call, the first call is recorded and nothing more runs',async()=>{
 const day=await ask('Was ist mit 34646?',{usage:{usage:{async allow(){return 'daily_budget_exhausted'},async record(){}}}});
 assert.deepEqual(day.result,{ok:false,code:'daily_budget_exhausted'});assert.equal(day.model.calls.length,0);
 let n=0;const records=[];
 const model=stepModel(()=>readCall({orderNumbers:[512]}),()=>({text:'x'}));
 const r=await ask('Was ist los?',{model,usage:{usage:{async allow(){return ++n===1},async record(x){records.push(x)}}}});
 assert.deepEqual(r.result,{ok:false,code:'budget_exhausted'});
 assert.equal(model.calls.length,1);assert.equal(records.length,1);
 let m=0;const billed=[];
 const failing=stepModel(()=>readCall({orderNumbers:[512]}),()=>({text:'x'}));
 const f=await ask('Was ist los?',{model:failing,usage:{usage:{async allow(){if(++m>1)throw new Error('rpc 503');return true},async record(x){billed.push(x)}}}});
 assert.deepEqual(f.result,{ok:false,code:'budget_check_failed'},'a failed budget check after a billed call ends the question cleanly');
 assert.equal(failing.calls.length,1);assert.equal(billed.length,1);
 const first=stepModel(()=>({text:'x'}));
 const g=await ask('Was ist los?',{model:first,usage:{usage:{async allow(){throw new Error('rpc 503')},async record(){throw new Error('nothing to record')}}}});
 assert.deepEqual(g.result,{ok:false,code:'budget_check_failed'});assert.equal(first.calls.length,0);
});

test('history: the last two questions and answers, each cut to 600 characters',async()=>{
 const long='x'.repeat(2000);
 const history=[{role:'user',content:'Frage 1'},{role:'assistant',content:'Antwort 1'},{role:'user',content:'Frage 2'},{role:'assistant',content:long},
  {role:'user',content:'Frage 3'},{role:'assistant',content:'Antwort 3'}];
 const turns=k.sanitizeHistory(history);
 assert.deepEqual(turns.map(t=>t.content.slice(0,7)),['Frage 2','xxxxxxx','Frage 3','Antwort']);
 assert.equal(turns[1].content.length,600);assert.ok(turns[1].content.endsWith('…'));
 assert.equal(k.MAX_HISTORY_TURNS,4);
});

test('the system prompt and the tools are fixed text (one cached prefix): no date, no number, the same for every question',async()=>{
 const a=await ask('Was ist mit 34646?'),b=await ask('Wie läuft der Tag?',{now:new Date('2026-12-24T18:00:00Z')});
 assert.equal(a.model.calls[0].system,b.model.calls[0].system);
 assert.deepEqual(a.model.calls[0].tools,b.model.calls[0].tools);
 assert.ok(!/\d{2}\.\d{2}\.\d{4}|\d{2}:\d{2}/.test(k.KITCHEN_SYSTEM_PROMPT));
});
