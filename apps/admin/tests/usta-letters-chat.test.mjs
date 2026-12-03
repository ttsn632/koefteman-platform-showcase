// Usta in Belege, Stufe 2 "Briefe und Dokumente" in the admin (docs/USTA_BELEGE.md; src/belegeAgentModel.ts,
// src/useKitchenAgent.ts, src/ui/AgentMessages.tsx LetterCardView): a photo the receipt AI reads as a letter becomes a
// letter card; Usta briefs it (/api/agent/belege/letter) and a reply by mail appears as a draft card (sent only with
// "Senden"); "Ablegen" files it (its kind, then approve without sending, source ai); the deadline and "Erledigt" go to
// set_usta_letter_v1. A receipt with Lexware set up can be "Freigeben und an Lexware senden" (approve with p_send, the
// person's click). Synthetic data; no network.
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

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001',DOC='0b000000-0000-4000-8000-0000000000b1';
const DRAFT='d0000000-0000-4000-8000-0000000000d1';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
// A letter the receipt AI read (synthetic): still an open Beleg, the reading says letter.
const readLetter={id:DOC,fileName:'brief-synthetisch.pdf',status:'review',documentType:'receipt_unspecified',extractionStatus:'done',supplierName:null,documentDate:null,
 totalCents:null,vatCents:null,currency:'EUR',category:null,sensitive:false,hints:[],extraction:{documentType:'letter'},letter:null};
const briefed={kind:'reply',summary:'Das Gewerbeamt will bis 15.12. den Lageplan.',proposal:'Lageplan bis 15.12. per Mail schicken.',deadline:'2026-12-15',status:'open',
 replyChannel:'mail',replyTo:'lageplan@gewerbeamt.example',replySubject:'Aktenzeichen 32-1/2026',replyBody:'Sehr geehrte Damen und Herren, …',mailDraftId:DRAFT,
 mailDraftStatus:'draft',masked:false};
const filedDoc={...readLetter,documentType:'letter',supplierName:'Gewerbeamt Beispielstadt',documentDate:'2026-11-28',category:'Behörde',letter:briefed};
const draft={id:DRAFT,status:'draft',from:'info@koefteman.example',to:['lageplan@gewerbeamt.example'],cc:[],subject:'Aktenzeichen 32-1/2026',body:'Sehr geehrte Damen und Herren, …',
 attachments:[],source:'ai'};
const render=el=>{const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(el)}</body>`).window.document;return {doc,text:doc.body.textContent.replace(/\s+/g,' ')}};
const buttons=r=>[...r.doc.querySelectorAll('button')].map(b=>b.textContent.trim());

test('letter card model: a letter by the reading, Usta briefs it once; rows, reply line, filing, fields; send only for a Beleg with Lexware',()=>{
 const c=bm.receiptCardFrom(readLetter,true);
 assert.equal(c.readKind,'letter');
 assert.equal(bm.isLetterCard(c),true);
 assert.equal(bm.letterDue(c),true);
 assert.equal(bm.letterDue({...c,letterState:'reading'}),false);
 assert.equal(bm.letterDue({...c,sensitive:true}),false);
 assert.equal(bm.letterTypeOf(c),'letter');
 assert.equal(bm.letterTypeOf({...c,readKind:'document'}),'document');
 assert.equal(bm.isLetterCard(bm.receiptCardFrom({...readLetter,extraction:{documentType:'invoice'}},true)),false,'a receipt stays a receipt card');
 assert.equal(bm.isLetterCard(bm.receiptCardFrom({...readLetter,documentType:'invoice'},true)),false);
 const b=bm.receiptCardFrom(filedDoc,true);
 assert.equal(bm.letterDue(b),false,'briefed already');
 assert.deepEqual(bm.letterRows(b,'2026-12-03'),[{label:'Absender',value:'Gewerbeamt Beispielstadt'},{label:'Datum',value:'28.11.2026'},
  {label:'Kategorie',value:'Behörde'},{label:'Frist',value:'15.12.2026 (noch 12 Tage)'},{label:'Art',value:bm.letterRows(b,'2026-12-03')[4].value}]);
 assert.equal(bm.deadlineText('2026-12-02','2026-12-03'),'02.12.2026 (vorbei)');
 assert.equal(bm.deadlineText('2026-12-04','2026-12-03'),'04.12.2026 (morgen)');
 assert.match(bm.replyNote(b),/E-Mail-Entwurf an lageplan@gewerbeamt.example.*erst mit „Senden“/);
 assert.match(bm.replyNote({...b,letter:{...briefed,replyChannel:'letter',mailDraftId:null}}),/per Post.*PDF/);
 assert.equal(bm.replyNote({...b,letter:{...briefed,status:'answered'}}),'Die Antwort ist gesendet.');
 assert.equal(bm.replyNote({...b,letter:{...briefed,masked:true}}),null);
 assert.deepEqual(bm.letterBadge(b),['Antwort nötig','warn']);
 assert.equal(bm.fileBlocked(b),null);
 assert.match(bm.fileBlocked({...b,duplicate:'Gleiche Datei schon da.'}),/Duplikat/);
 const form={...bm.letterFormFrom(b),deadline:'2026-12-20',category:'Gewerbeamt'};
 assert.deepEqual(bm.letterChanges(b,form),{document:{category:'Gewerbeamt'},deadline:'2026-12-20'});
 assert.deepEqual(bm.letterChanges(b,bm.letterFormFrom(b)),{document:{}});
 assert.match(bm.letterChanges(b,{...form,deadline:'15.12.'}).error,/Frist/);
 const invoice=bm.receiptCardFrom({...readLetter,documentType:'invoice',extraction:{}},true,undefined,true);
 assert.equal(bm.canSendReceipt(invoice),true);
 assert.equal(bm.canSendReceipt({...invoice,sending:false}),false,'no Lexware address');
 assert.equal(bm.canSendReceipt({...invoice,documentType:'receipt_unspecified'}),false,'the kind first');
});

test('letter card view: the briefing, Ablegen / Korrigieren / Erledigt; a reply by post with PDF and copy; a receipt can be sent or called a letter',()=>{
 const b=bm.receiptCardFrom(filedDoc,true);
 let r=render(h(ReceiptCardView,{card:b,onAction:()=>{},onOpen:()=>{}}));
 assert.match(r.text,/Brief.*Antwort nötig.*Gewerbeamt Beispielstadt.*Worum es geht.*Lageplan.*Mein Vorschlag.*Frist.*15\.12\.2026/);
 assert.deepEqual(buttons(r),['Ablegen','Korrigieren','Erledigt','In Belege']);
 const post={...b,letter:{...briefed,replyChannel:'letter',mailDraftId:null,replyTo:null}};
 r=render(h(ReceiptCardView,{card:post,onAction:()=>{}}));
 assert.deepEqual(buttons(r),['Ablegen','Antwort als PDF','Text kopieren','Antwort ändern','Korrigieren','Erledigt']);
 assert.match(r.text,/Aktenzeichen 32-1\/2026.*Sehr geehrte Damen und Herren/);
 r=render(h(ReceiptCardView,{card:{...post,replyDraft:'Neuer Text'},onAction:()=>{}}));
 assert.equal(r.doc.querySelector('textarea').value,'Neuer Text');
 assert.deepEqual(buttons(r),['Antwort speichern','Abbrechen']);
 r=render(h(ReceiptCardView,{card:{...b,phase:'editing',letterForm:bm.letterFormFrom(b)},onAction:()=>{}}));
 assert.deepEqual([...r.doc.querySelectorAll('input')].map(i=>i.value),['Gewerbeamt Beispielstadt','2026-11-28','Behörde','2026-12-15']);
 r=render(h(ReceiptCardView,{card:{...bm.receiptCardFrom(readLetter,true),letterState:'skipped',letterNote:'Das sieht nach einem sensiblen Brief aus.'},onAction:()=>{}}));
 assert.match(r.text,/sensiblen Brief/);
 assert.deepEqual(buttons(r),['Ablegen','Korrigieren']);
 const masked=render(h(ReceiptCardView,{card:{...b,letter:{...briefed,summary:null,proposal:null,replyBody:null,replyTo:null,masked:true}},onAction:()=>{}}));
 assert.ok(!masked.text.includes('Lageplan')&&!masked.text.includes('lageplan@'),'the Vorführ-Modus hides the briefing');
 const receipt=bm.receiptCardFrom({...readLetter,extraction:{},supplierName:'Le Patron GmbH'},true,undefined,true);
 r=render(h(ReceiptCardView,{card:receipt,onAction:()=>{}}));
 assert.deepEqual(buttons(r),['Bestätigen','Korrigieren','Ist ein Brief']);
 r=render(h(ReceiptCardView,{card:{...receipt,documentType:'invoice'},onAction:()=>{}}));
 assert.deepEqual(buttons(r),['Bestätigen','Freigeben und an Lexware senden','Korrigieren']);
});

// The document as the database has it: read, then briefed once Usta was asked.
const stored={briefed:false};
async function mount({belege={active:true,questions:true,reading:true,sending:false},upload=()=>json({receipt:{...readLetter,extractionStatus:'pending'},reading:true},201),
 doc=()=>({data:stored.briefed?filedDoc:readLetter,error:null}),letter=()=>{stored.briefed=true;return json({document:filedDoc,letter:briefed,mailDraft:draft})},rpc=async(name)=>({data:name==='approve_accounting_document_v1'?{...filedDoc,status:'approved'}:filedDoc,error:null})}={}){
 const requests=[],rpcs=[];const original=globalThis.fetch;
 stored.briefed=false;
 globalThis.fetch=async(url,init={})=>{
  const isForm=init.body instanceof FormData;
  const body=isForm?Object.fromEntries([...init.body.entries()].map(([k,v])=>[k,typeof v==='string'?v:`file:${v.name}`])):init.body?JSON.parse(init.body):null;
  requests.push({url:String(url),body});
  if(String(url)==='/api/agent/kitchen/status')return json({active:true});
  if(String(url)==='/api/agent/sortiment/status')return json({active:false});
  if(String(url)==='/api/agent/belege/status')return json(belege);
  if(String(url)==='/api/agent/belege/upload')return upload(body);
  if(String(url)==='/api/agent/belege/letter')return letter(body);
  if(String(url)==='/api/documents/run')return json({processed:1});
  if(String(url).startsWith('/api/agent/'))return json({active:false});
  throw new Error('unexpected '+url);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},
  rpc:(name,args)=>{rpcs.push([name,args]);return Promise.resolve(name==='get_accounting_document_v1'?doc(args):rpc(name,args))}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,'owner',undefined,'overview');return null}
 const page=await mountFunction(Harness,{db});
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,requests,rpcs,
  async run(fn){await act(async()=>{fn(ref.session)});await settle();await settle()},
  async until(check){for(let i=0;i<80&&!check();i++)await settle()},
  async done(){await page.done();globalThis.fetch=original}};
}
const pdf=()=>new File([new TextEncoder().encode('%PDF-1.7\nsynthetisch\n')],'brief-synthetisch.pdf',{type:'application/pdf'});
const card=s=>s.messages.find(m=>m.kind==='receipt');
async function quick(fn){
 const realTimeout=globalThis.setTimeout;
 globalThis.setTimeout=(f,ms,...a)=>realTimeout(f,ms===bm.RECEIPT_POLL_MS?0:ms,...a);
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 const data=new Map();
 Object.defineProperty(globalThis,'sessionStorage',{value:{get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()},configurable:true,writable:true});
 try{await fn(data)}finally{globalThis.setTimeout=realTimeout;if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}
}

test('a letter photographed: read, briefed by Usta, the reply as a mail draft card; Ablegen files it without sending (source ai)',async()=>{
 await quick(async data=>{
  const t=await mount();
  try{
   await t.run(s=>s.attach(pdf(),''));
   await t.until(()=>card(t.ref.session)?.receipt.letter);
   const c=card(t.ref.session).receipt;
   assert.equal(c.letter.kind,'reply');
   const asked=t.requests.filter(r=>r.url==='/api/agent/belege/letter');
   assert.equal(asked.length,1,'briefed once');
   assert.deepEqual(asked[0].body,{tenantId:TENANT,documentId:DOC,source:'ai'});
   const mail=t.ref.session.messages.find(m=>m.kind==='mailDraft');
   assert.equal(mail.draft.id,DRAFT);
   assert.equal(mail.draft.status,'draft','a draft, nothing sent');
   await t.run(s=>s.receipt(card(s).id,{type:'file'}));
   const approve=t.rpcs.find(([n])=>n==='approve_accounting_document_v1');
   assert.deepEqual(approve[1],{p_tenant_id:TENANT,p_document_id:DOC,p_send:false,p_ignore_duplicate:false,p_source:'ai'});
   assert.equal(card(t.ref.session).receipt.phase,'confirmed');
   await t.run(s=>s.receipt(card(s).id,{type:'done',done:true}));
   assert.deepEqual(t.rpcs.find(([n])=>n==='set_usta_letter_v1')[1],{p_tenant_id:TENANT,p_document_id:DOC,p_fields:{status:'done'},p_source:'ai'});
   assert.ok(!t.requests.some(r=>/mail\/send/.test(r.url)),'nothing sent');
  }finally{await t.done()}
  const saved=[...data.values()].join('\n');
  assert.ok(!saved.includes('Lageplan')&&!saved.includes('Gewerbeamt'),'the briefing is not kept in the tab');
 });
});

test('an open Beleg the reading did not call a letter: "Ablegen" sets its kind first; Korrigieren saves fields and the deadline',async()=>{
 await quick(async()=>{
  const t=await mount({letter:()=>json({document:{...readLetter,letter:null},letter:null,skipped:'model_off',message:'Usta liest Briefe, sobald …'}),
   upload:()=>json({receipt:{...readLetter,extraction:{}},reading:false},201),doc:()=>({data:{...readLetter,extraction:{}},error:null})});
  try{
   await t.run(s=>s.attach(pdf(),''));
   assert.equal(t.requests.filter(r=>r.url==='/api/agent/belege/letter').length,0,'no letter by the reading: Usta is not asked');
   await t.run(s=>s.receipt(card(s).id,{type:'asLetter'}));
   await t.until(()=>card(t.ref.session)?.receipt.letterState==='skipped');
   assert.match(card(t.ref.session).receipt.letterNote,/Usta liest Briefe/);
   assert.equal(bm.isLetterCard(card(t.ref.session).receipt),true);
   await t.run(s=>s.receipt(card(s).id,{type:'file'}));
   const names=t.rpcs.map(([n])=>n).filter(n=>n!=='get_accounting_document_v1');
   assert.deepEqual(names.slice(0,2),['update_accounting_document_v1','approve_accounting_document_v1']);
   assert.deepEqual(t.rpcs.find(([n])=>n==='update_accounting_document_v1')[1].p_fields,{documentType:'letter'});
  }finally{await t.done()}
 });
 await quick(async()=>{
  const t=await mount({upload:()=>json({receipt:filedDoc,reading:true},201),doc:()=>({data:filedDoc,error:null})});
  try{
   await t.run(s=>s.attach(pdf(),''));
   await t.run(s=>s.receipt(card(s).id,{type:'edit'}));
   await t.run(s=>s.receipt(card(s).id,{type:'letterField',field:'deadline',value:'2026-12-22'}));
   await t.run(s=>s.receipt(card(s).id,{type:'letterField',field:'category',value:'Gewerbeamt'}));
   await t.run(s=>s.receipt(card(s).id,{type:'save'}));
   assert.deepEqual(t.rpcs.find(([n])=>n==='update_accounting_document_v1')[1].p_fields,{category:'Gewerbeamt'});
   assert.deepEqual(t.rpcs.find(([n])=>n==='set_usta_letter_v1')[1].p_fields,{deadline:'2026-12-22'});
  }finally{await t.done()}
 });
});

test('a receipt with Lexware set up: "Freigeben und an Lexware senden" approves with p_send and runs the send job; never without the click',async()=>{
 await quick(async()=>{
  const invoice={...readLetter,documentType:'invoice',extraction:{documentType:'invoice'},supplierName:'Le Patron GmbH',totalCents:5950,vatCents:950};
  const t=await mount({belege:{active:true,questions:true,reading:true,sending:true},upload:()=>json({receipt:invoice,reading:true},201),doc:()=>({data:invoice,error:null})});
  try{
   await t.run(s=>s.attach(pdf(),''));
   assert.equal(card(t.ref.session).receipt.sending,true);
   assert.equal(t.requests.filter(r=>r.url==='/api/agent/belege/letter').length,0,'a receipt is not briefed as a letter');
   assert.ok(!t.rpcs.some(([n])=>n==='approve_accounting_document_v1'),'nothing before the click');
   await t.run(s=>s.receipt(card(s).id,{type:'confirm',send:true}));
   assert.deepEqual(t.rpcs.find(([n])=>n==='approve_accounting_document_v1')[1],{p_tenant_id:TENANT,p_document_id:DOC,p_send:true,p_ignore_duplicate:false,p_source:'ai'});
   assert.ok(t.requests.some(r=>r.url==='/api/documents/run'),'the send job runs now');
   assert.match(bm.receiptNote(card(t.ref.session).receipt),/an Lexware übergeben/);
  }finally{await t.done()}
 });
});
