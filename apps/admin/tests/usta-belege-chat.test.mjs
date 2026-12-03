// Usta in Belege in the admin (docs/USTA_BELEGE.md; src/belegeAgentModel.ts, src/useKitchenAgent.ts, src/ui/AgentMessages.tsx):
// a receipt attached in the chat goes to /api/agent/belege/upload and comes back as a card; while the receipt AI reads,
// the card reads the document again; "Bestätigen" is approve_accounting_document_v1 without sending (source ai),
// "Korrigieren" update_accounting_document_v1 (source ai), both under the person's own client; a duplicate needs the
// tick. With the AI off the card says "Auslesen ist aus". A question about receipts goes to /api/agent/belege/chat even
// where Usta answers about the orders; nothing of the card's fields is kept in the tab. Synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,srcModule} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act,createElement:h}=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
const {JSDOM}=require('jsdom');
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const bm=await srcModule('belegeAgentModel.ts');
const {ReceiptCardView}=await srcModule('ui/AgentMessages.tsx');
const model=await srcModule('kitchenAgentModel.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001',DOC='0b000000-0000-4000-8000-000000000001';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
// What the receipt AI read (synthetic).
const read={id:DOC,fileName:'beleg-synthetisch.pdf',status:'review',documentType:'invoice',extractionStatus:'done',supplierName:'Le Patron GmbH',documentDate:'2026-11-20',
 totalCents:5950,vatCents:950,currency:'EUR',category:'Lebensmittel',sensitive:false,hints:[],extraction:{netCents:5000,vatRates:[19]},path:`${TENANT}/${DOC}.pdf`};

test('card model: the fields read, the line of each state, confirm blocked until read, a duplicate ticked, an amount there',()=>{
 const c=bm.receiptCardFrom(read,true);
 assert.equal(c.phase,'review');
 assert.deepEqual(bm.receiptRows(c).map(r=>`${r.label}=${r.value.replace(/\s/g,' ')}`),['Lieferant=Le Patron GmbH','Datum=20.11.2026','Brutto=59,50 €','Netto=50,00 €','Umsatzsteuer=9,50 € (19 %)',
  'Kategorie=Lebensmittel','Art=Rechnung']);
 assert.ok(!('path' in c),'no storage path on the card');
 assert.equal(bm.confirmBlocked(c),null);
 assert.equal(bm.receiptCardFrom({...read,extractionStatus:'pending'},true).phase,'reading');
 assert.match(bm.confirmBlocked(bm.receiptCardFrom({...read,extractionStatus:'pending'},true)),/liest/);
 const off=bm.receiptCardFrom({...read,extractionStatus:'none',supplierName:null,totalCents:null,vatCents:null},false);
 assert.match(bm.receiptNote(off),/Auslesen ist aus/);
 assert.match(bm.confirmBlocked(off),/Ohne Betrag/);
 const dup=bm.receiptCardFrom({...read,hints:[{code:'duplicate_file',severity:'danger',message:'Diese Datei gibt es schon.'}]},true);
 assert.match(bm.confirmBlocked(dup),/Duplikat/);
 assert.equal(bm.confirmBlocked({...dup,ignoreDuplicate:true}),null);
 assert.equal(bm.receiptCardFrom({...read,status:'approved'},true).phase,'closed','approved elsewhere');
 assert.equal(bm.receiptCardFrom(read,true,{...c,phase:'confirmed'}).phase,'confirmed');
});

test('card model: corrections as the fields of update_accounting_document_v1; refusals in plain words',()=>{
 const c=bm.receiptCardFrom(read,true);
 const form={...bm.receiptFormFrom(c),supplierName:'Le Patron',total:'60,00',vat:'9,58'};
 assert.deepEqual(bm.receiptChanges(c,form),{fields:{supplierName:'Le Patron',totalCents:6000,vatCents:958}});
 assert.deepEqual(bm.receiptChanges(c,bm.receiptFormFrom(c)),{fields:{}});
 assert.match(bm.receiptChanges(c,{...form,total:'zwölf'}).error,/Betrag/);
 assert.match(bm.receiptChanges(c,{...form,vat:'99,00'}).error,/größer/);
 assert.match(bm.receiptChanges(c,{...form,documentType:'letter'}).error,/Art/);
});

test('card model: kept in the tab by id and file name only; read again on return; routing of questions',()=>{
 const c=bm.receiptCardFrom(read,true);
 assert.deepEqual(bm.storedReceipt('receipt-1',c),{kind:'receipt',id:'receipt-1',documentId:DOC,fileName:'beleg-synthetisch.pdf'});
 assert.equal(bm.restoredReceipt({documentId:'nope',fileName:'x'}),null);
 assert.equal(bm.restoredReceipt({documentId:DOC,fileName:'x.pdf',confirmed:true}).phase,'confirmed');
 for(const q of ['Was hat Le Patron diesen Monat gekostet?','Welche Belege kamen zuletzt?','Wie viel haben wir im Oktober ausgegeben?','Rechnungen von Metro'])
  assert.equal(bm.isReceiptQuestion(q),true,q);
 for(const q of ['Wie läuft der Tag?','Was ist mit Nr. 34646?','Was kostet der Köfte Teller?'])assert.equal(bm.isReceiptQuestion(q),false,q);
 for(const q of ['Und wurde der Beleg gedruckt?','Was hat die gekostet?'])assert.equal(bm.isReceiptQuestion(q,true),false,q);
 for(const q of ['Was hat Le Patron diesen Monat gekostet?','Welche Lieferantenrechnungen sind offen?'])assert.equal(bm.isReceiptQuestion(q,true),true,q);
 for(const q of ['Was hat Bestellung 1234 gekostet?','Wurde der Beleg für Bestellung 1234 gedruckt?','Beleg für #1234 nochmal drucken','Rechnung zu Nr. 1234?'])
  assert.equal(bm.isReceiptQuestion(q),false,q);
 assert.deepEqual(bm.parseBelegeStatus({active:true,questions:true,reading:false}),{active:true,questions:true,reading:false,sending:false});
 assert.deepEqual(bm.parseBelegeStatus({active:true,questions:true,reading:true,sending:true}),{active:true,questions:true,reading:true,sending:true});
 assert.deepEqual(bm.parseBelegeStatus({active:'yes',sending:true}),{active:false,questions:false,reading:false,sending:false});
});

const render=el=>{const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(el)}</body>`).window.document;return {doc,text:doc.body.textContent.replace(/\s+/g,' ')}};
test('card view: the read fields, Bestätigen / Korrigieren / In Belege; the fields when correcting; the outcome once confirmed',()=>{
 const c=bm.receiptCardFrom(read,true);
 let r=render(h(ReceiptCardView,{card:c,onAction:()=>{},onOpen:()=>{}}));
 assert.match(r.text,/Le Patron GmbH.*59,50 €.*50,00 €.*9,50 € \(19 %\).*Lebensmittel.*Rechnung/);
 assert.deepEqual([...r.doc.querySelectorAll('button')].map(b=>b.textContent.trim()),['Bestätigen','Korrigieren','In Belege']);
 assert.equal(r.doc.querySelector('button').disabled,false);
 r=render(h(ReceiptCardView,{card:{...c,phase:'editing',form:bm.receiptFormFrom(c)},onAction:()=>{}}));
 assert.deepEqual([...r.doc.querySelectorAll('input')].map(i=>i.value),['Le Patron GmbH','2026-11-20','59,50','9,50','Lebensmittel']);
 assert.equal(r.doc.querySelector('select').value,'invoice');
 r=render(h(ReceiptCardView,{card:bm.receiptCardFrom({...read,extractionStatus:'pending',supplierName:null},true)}));
 assert.match(r.text,/Usta liest den Beleg/);
 assert.equal(r.doc.querySelector('button').disabled,true,'nothing to confirm while reading');
 r=render(h(ReceiptCardView,{card:{...c,phase:'confirmed',decidedAt:'10:05'}}));
 assert.match(r.text,/Beleg bestätigt.*Le Patron GmbH.*59,50 €.*Senden an Lexware machst du unter Belege/);
});

function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {data,restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}
async function mount({view='overview',belege={active:true,questions:true,reading:true},kitchen={active:true},upload=()=>json({receipt:{...read,extractionStatus:'pending',supplierName:null,totalCents:null,vatCents:null},reading:true},201),
 doc=()=>({data:read,error:null}),rpc=async()=>({data:{...read,status:'approved'},error:null})}={}){
 const requests=[],rpcs=[];const original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  const isForm=init.body instanceof FormData;
  const body=isForm?Object.fromEntries([...init.body.entries()].map(([k,v])=>[k,typeof v==='string'?v:`file:${v.name}`])):init.body?JSON.parse(init.body):null;
  requests.push({url:String(url),body});
  if(String(url)==='/api/agent/kitchen/status')return json(kitchen);
  if(String(url)==='/api/agent/sortiment/status')return json({active:false});
  if(String(url)==='/api/agent/belege/status')return json(belege);
  if(String(url)==='/api/agent/belege/upload')return upload(body);
  if(String(url)==='/api/agent/belege/chat')return json({answer:'Le Patron im November: **178,50 €** brutto.'});
  if(String(url)==='/api/agent/kitchen/chat')return json({answer:'Alles ruhig.',proposals:[]});
  throw new Error('unexpected '+url);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},
  rpc:(name,args)=>{rpcs.push([name,args]);return Promise.resolve(name==='get_accounting_document_v1'?doc(args):rpc(name,args))}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,'owner',undefined,props.view);return null}
 const page=await mountFunction(Harness,{db,view});
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,requests,rpcs,
  async run(fn){await act(async()=>{fn(ref.session)});await settle();await settle()},
  async until(check){for(let i=0;i<80&&!check();i++)await settle()},
  async done(){await page.done();globalThis.fetch=original}};
}
const pdf=()=>new File([new TextEncoder().encode('%PDF-1.7\nsynthetisch\n')],'beleg-synthetisch.pdf',{type:'application/pdf'});
const card=s=>s.messages.find(m=>m.kind==='receipt');

test('Usta app and admin: the paperclip files a receipt, the card reads it, Bestätigen approves without sending (source ai)',async()=>{
 const tab=tabStorage();
 const realTimeout=globalThis.setTimeout;
 // The card's wait for the receipt AI: no real seconds in the test.
 globalThis.setTimeout=(fn,ms,...a)=>realTimeout(fn,ms===bm.RECEIPT_POLL_MS?0:ms,...a);
 try{
  const t=await mount();
  try{
   assert.equal(t.ref.session.agent,'orders','the orders answer on Übersicht');
   assert.equal(t.ref.session.attachKind,'receipt');
   await t.run(s=>s.attach(pdf(),''));
   const up=t.requests.find(r=>r.url==='/api/agent/belege/upload');
   assert.deepEqual(up.body,{tenantId:TENANT,source:'ai',file:'file:beleg-synthetisch.pdf'});
   assert.equal(t.ref.session.messages[0].text,'Beleg angehängt: beleg-synthetisch.pdf');
   await t.until(()=>card(t.ref.session)?.receipt.phase==='review');
   const c=card(t.ref.session).receipt;
   assert.equal(c.supplierName,'Le Patron GmbH');assert.equal(c.totalCents,5950);
   assert.ok(t.rpcs.some(([n,a])=>n==='get_accounting_document_v1'&&a.p_document_id===DOC),'read again while the AI read it');
   await t.run(s=>s.receipt(card(s).id,{type:'confirm'}));
   const approve=t.rpcs.find(([n])=>n==='approve_accounting_document_v1');
   assert.deepEqual(approve[1],{p_tenant_id:TENANT,p_document_id:DOC,p_send:false,p_ignore_duplicate:false,p_source:'ai'});
   assert.equal(card(t.ref.session).receipt.phase,'confirmed');
   assert.ok(!t.rpcs.some(([n])=>n==='send_accounting_document_v1'),'nothing sent to Lexware');
  }finally{await t.done()}
  const saved=[...tab.data.values()].join('\n');
  assert.ok(saved.includes(DOC));
  assert.ok(!saved.includes('Le Patron')&&!saved.includes('5950'),'the fields are not kept in the tab');
 }finally{globalThis.setTimeout=realTimeout;tab.restore()}
});

test('Korrigieren: the fields, then update_accounting_document_v1 with source ai; a duplicate waits for the tick',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({view:'documents',upload:()=>json({receipt:{...read,hints:[{code:'duplicate_invoice',severity:'danger',message:'Diese Rechnung gibt es schon.'}]},reading:true},201),
   rpc:async(name,args)=>name==='update_accounting_document_v1'?{data:{...read,supplierName:args.p_fields.supplierName??read.supplierName,totalCents:args.p_fields.totalCents??read.totalCents},error:null}
    :{data:{...read,status:'approved'},error:null}});
  try{
   assert.equal(t.ref.session.agent,'belege','Usta in Belege answers on the page Belege');
   await t.run(s=>s.attach(pdf(),''));
   const id=card(t.ref.session).id;
   await t.run(s=>s.receipt(id,{type:'confirm'}));
   assert.match(card(t.ref.session).receipt.error,/Duplikat/);
   assert.ok(!t.rpcs.some(([n])=>n==='approve_accounting_document_v1'));
   await t.run(s=>s.receipt(id,{type:'edit'}));
   await t.run(s=>s.receipt(id,{type:'field',field:'supplierName',value:'Le Patron'}));
   await t.run(s=>s.receipt(id,{type:'field',field:'total',value:'60,00'}));
   await t.run(s=>s.receipt(id,{type:'save'}));
   const upd=t.rpcs.find(([n])=>n==='update_accounting_document_v1');
   assert.deepEqual(upd[1],{p_tenant_id:TENANT,p_document_id:DOC,p_fields:{supplierName:'Le Patron',totalCents:6000},p_source:'ai'});
   assert.equal(card(t.ref.session).receipt.supplierName,'Le Patron');
   await t.run(s=>s.receipt(id,{type:'duplicate',on:true}));
   await t.run(s=>s.receipt(id,{type:'confirm'}));
   assert.equal(t.rpcs.find(([n])=>n==='approve_accounting_document_v1')[1].p_ignore_duplicate,true);
  }finally{await t.done()}
 }finally{tab.restore()}
});

test('receipt AI off: filed all the same, the card says so; refusals of the upload are said',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({belege:{active:true,questions:false,reading:false},upload:()=>json({receipt:{...read,extractionStatus:'none',supplierName:null,totalCents:null,vatCents:null},reading:false},201)});
  try{
   await t.run(s=>s.attach(pdf(),''));
   assert.match(bm.receiptNote(card(t.ref.session).receipt),/Auslesen ist aus/);
   await t.run(s=>s.send('Was hat Le Patron diesen Monat gekostet?',true));
   assert.equal(t.ref.session.messages.at(-1).text,bm.BELEGE_QUESTIONS_OFF,'questions wait for the model');
   assert.ok(!t.requests.some(r=>r.url==='/api/agent/belege/chat'));
  }finally{await t.done()}
  const refused=await mount({upload:()=>json({error:'Die Datei ist kein Beleg.',code:'unsupported_type'},415)});
  try{
   await refused.run(s=>s.attach(pdf(),''));
   assert.equal(refused.ref.session.messages.at(-1).text,'Die Datei ist kein Beleg.');
   assert.equal(refused.ref.session.messages.filter(m=>m.kind==='receipt').length,1,'no card for the refused file');
   // The card of the first chat came back with the tab and was read again (its fields are not kept).
   assert.equal(card(refused.ref.session).receipt.supplierName,'Le Patron GmbH');
  }finally{await refused.done()}
 }finally{tab.restore()}
});

test('a question about receipts goes to Usta in Belege, others stay with the orders; inactive: the orders as before, no paperclip',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount();
  try{
   await t.run(s=>s.send('Was hat Le Patron diesen Monat gekostet?',true));
   const q=t.requests.find(r=>r.url==='/api/agent/belege/chat');
   assert.equal(q.body.question,'Was hat Le Patron diesen Monat gekostet?');assert.equal(q.body.source,'ai');
   assert.equal(t.ref.session.messages.at(-1).text,'Le Patron im November: **178,50 €** brutto.');
   await t.run(s=>s.send('Wie läuft der Tag?',true));
   assert.ok(t.requests.some(r=>r.url==='/api/agent/kitchen/chat'));
  }finally{await t.done()}
  const off=await mount({belege:{active:false,reason:'agent_off'}});
  try{
   assert.equal(off.ref.session.attachKind,null);
   await off.run(s=>s.send('Was hat Le Patron diesen Monat gekostet?',true));
   assert.ok(!off.requests.some(r=>r.url==='/api/agent/belege/chat'));
   assert.ok(off.requests.some(r=>r.url==='/api/agent/kitchen/chat'));
  }finally{await off.done()}
  const alone=await mount({kitchen:{active:false}});
  try{
   assert.equal(alone.ref.session.agent,'belege','Usta in Belege alone still gives the chat');
   assert.equal(alone.ref.session.active,true);
  }finally{await alone.done()}
 }finally{tab.restore()}
 assert.ok(model.KITCHEN_CHAT_PREFIX);
});

test('a question naming an order stays with the orders even with receipt words; the attached file name never goes to a model',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount();
  try{
   for(const q of ['Was hat Bestellung 1234 gekostet?','Wurde der Beleg für Bestellung 1234 gedruckt?','Beleg für #1234?']){
    const before=t.requests.length;
    await t.run(s=>s.send(q,true));
    const sent=t.requests.slice(before).filter(r=>r.url.endsWith('/chat'));
    assert.deepEqual(sent.map(r=>r.url),['/api/agent/kitchen/chat'],q);
   }
   await t.run(s=>s.attach(new File([new TextEncoder().encode('%PDF-1.7\n')],'Arztbrief_Erika_Muster.pdf',{type:'application/pdf'}),''));
   assert.ok(t.ref.session.messages.some(m=>m.kind==='user'&&m.text==='Beleg angehängt: Arztbrief_Erika_Muster.pdf'),'the name stays in the chat');
   await t.run(s=>s.send('Was hat Le Patron diesen Monat gekostet?',true));
   await t.run(s=>s.send('Wie läuft der Tag?',true));
   const belegeQ=t.requests.find(r=>r.url==='/api/agent/belege/chat');
   assert.ok(belegeQ,'a supplier question goes to Usta in Belege');
   for(const r of t.requests.filter(r=>r.url.endsWith('/chat')))assert.ok(!JSON.stringify(r.body.history).includes('Arztbrief'),r.url);
  }finally{await t.done()}
  const back=await mount();
  try{
   assert.ok(back.ref.session.messages.some(m=>m.kind==='user'&&m.text.includes('Arztbrief')),'the bubble comes back with the tab');
   await back.run(s=>s.send('Welche Belege kamen zuletzt?',true));
   assert.ok(!JSON.stringify(back.requests.find(r=>r.url==='/api/agent/belege/chat').body.history).includes('Arztbrief'),'nor after the tab came back');
  }finally{await back.done()}
 }finally{tab.restore()}
});

test('a save that starts a reading keeps the card reading the document until the AI is done',async()=>{
 const tab=tabStorage();
 const realTimeout=globalThis.setTimeout;
 globalThis.setTimeout=(fn,ms,...a)=>realTimeout(fn,ms===bm.RECEIPT_POLL_MS?0:ms,...a);
 const off={...read,extractionStatus:'none',supplierName:null,totalCents:null,vatCents:null,documentType:'receipt_unspecified'};
 let reads=0;
 try{
  const t=await mount({view:'documents',upload:()=>json({receipt:off,reading:true},201),
   doc:()=>{reads++;return {data:read,error:null}},
   rpc:async name=>name==='update_accounting_document_v1'?{data:{...off,documentType:'invoice',extractionStatus:'pending'},error:null}:{data:null,error:null}});
  try{
   await t.run(s=>s.attach(pdf(),''));
   const id=card(t.ref.session).id;
   assert.equal(card(t.ref.session).receipt.phase,'review');
   assert.equal(reads,0);
   await t.run(s=>s.receipt(id,{type:'edit'}));
   await t.run(s=>s.receipt(id,{type:'field',field:'documentType',value:'invoice'}));
   await t.run(s=>s.receipt(id,{type:'save'}));
   await t.until(()=>card(t.ref.session)?.receipt.phase==='review'&&reads>0);
   assert.ok(reads>0,'read again after the save');
   const c=card(t.ref.session).receipt;
   assert.equal(c.phase,'review');assert.equal(c.supplierName,'Le Patron GmbH');
   assert.equal(bm.confirmBlocked(c),null);
  }finally{await t.done()}
 }finally{globalThis.setTimeout=realTimeout;tab.restore()}
});

test('in an order\'s context a follow-up stays with the orders; purchase wording still goes to Usta in Belege',async()=>{
 const routed=async(t,q)=>{const before=t.requests.length;await t.run(s=>s.send(q,true));return t.requests.slice(before).filter(r=>r.url.endsWith('/chat')).map(r=>r.url)};
 for(const [opts,steps] of [
  [{},[['Was ist mit Bestellung 1234?','kitchen'],['Und wurde der Beleg gedruckt?','kitchen'],['Was hat die gekostet?','kitchen'],['Welche Lieferantenrechnungen sind offen?','belege'],
   ['Wie läuft der Tag?','kitchen'],['Was hat Le Patron diesen Monat gekostet?','belege']]],
  [{},[['Was hat Le Patron diesen Monat gekostet?','belege'],['Welche Belege kamen zuletzt?','belege']]],
 ]){
  const tab=tabStorage();
  try{
   const t=await mount(opts);
   try{for(const [q,to] of steps)assert.deepEqual(await routed(t,q),[`/api/agent/${to}/chat`],`${JSON.stringify(opts)} ${q}`)}finally{await t.done()}
  }finally{tab.restore()}
 }
});
