// Usta in Sortiment S2 in the admin: a whole menu as text becomes ONE draft table in the chat (src/useKitchenAgent.ts,
// src/sortimentAgentModel.ts, src/ui/AgentMessages.tsx DraftView). Sections per category with "Annehmen", rows with
// price, VAT and "Allergene offen", a 7 % / 19 % choice where the VAT is open (accept waits for it), "Alle annehmen" in
// the order categories → products → changes → option groups → archive, each accept under the person's own client
// (accept_agent_proposal_v1, p_tax_rate for the chosen VAT), refusals said once, the draft kept across a reload.
// jsdom with a mocked Worker and database client; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,srcModule} from './mount-shell.mjs';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const {JSDOM}=require('jsdom');
const {createElement:h}=await import(import.meta.resolve('react'));
const {renderToStaticMarkup}=await import(import.meta.resolve('react-dom/server'));
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const sm=await srcModule('sortimentAgentModel.ts');
const ui=await loadModule('../src/ui/AgentMessages.tsx');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001',BATCH='b0000000-0000-4000-8000-000000000002';
const KOEFTE='d0000000-0000-4000-8000-000000000001',PIZZA='d0000000-0000-4000-8000-000000000002';
const id=n=>`c0000000-0000-4000-8000-00000000000${n}`;
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const draft=[
 {id:id(1),kind:'category.create',batchId:BATCH,payload:{name:'Grill'},before:null},
 {id:id(2),kind:'product.create',batchId:BATCH,payload:{name:'Adana Teller',priceCents:1450,taxRate:7,categoryName:'Grill',description:'scharf, mit Bulgur',isAvailable:true},before:null},
 {id:id(3),kind:'product.create',batchId:BATCH,payload:{name:'Ayran',priceCents:250,taxUnclear:true,taxNote:'Milchgetränk: 7 % oder 19 %?',categoryName:'Getränke',isAvailable:true},before:null},
 {id:id(4),kind:'product.update',batchId:BATCH,payload:{productId:KOEFTE,changes:{priceCents:1390,categoryName:'Grill',isAvailable:true}},before:{name:'Köfte Teller',priceCents:1200}},
 {id:id(5),kind:'option_group.create',batchId:BATCH,payload:{name:'Extras',isRequired:false,items:[{name:'Extra Käse',priceCents:100}],productNames:['Adana Teller'],productIds:[KOEFTE]},
  before:null,offeredAt:['Köfte Teller','Adana Teller']},
 {id:id(6),kind:'product.archive',batchId:BATCH,payload:{productIds:[PIZZA],categoryName:'Alt'},before:{products:[{id:PIZZA,name:'Alte Pizza'}]}},
 {id:id(7),kind:'category.create',batchId:BATCH,payload:{name:'Getränke'},before:null},
];
const reply={answer:'Hier ist der Entwurf deiner neuen Karte.',draft:true,proposals:draft,dropped:[{item:'Lahmacun',reason:'price_not_in_text'}],
 questions:['MwSt. offen bei 1 Produkt: bitte je Produkt 7 % oder 19 % wählen, dann annehmen.']};

function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {data,restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}

async function mount({rpc=async(name,args)=>({data:{proposalId:args.p_proposal_id,status:name==='reject_agent_proposal_v1'?'rejected':'accepted',changed:true},error:null}),answer=reply}={}){
 const requests=[],rpcs=[];const original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  const body=init.body?JSON.parse(init.body):null;requests.push({url:String(url),body});
  if(String(url)==='/api/agent/kitchen/status')return json({active:true});
  if(String(url)==='/api/agent/sortiment/status')return json({active:true});
  if(String(url)==='/api/agent/sortiment/chat')return json(answer);
  throw new Error('unexpected '+url);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},rpc:(name,args)=>{rpcs.push([name,args]);return rpc(name,args)}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,'owner',undefined,'products');return null}
 const page=await mountFunction(Harness,{db});
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,requests,rpcs,
  async run(fn){await act(async()=>{fn(ref.session)});await settle();await settle()},
  async until(check){for(let i=0;i<80&&!check();i++)await settle()},
  draft(){return ref.session.messages.find(m=>m.kind==='draft')},
  async done(){await page.done();globalThis.fetch=original}};
}
const accepted=t=>t.rpcs.filter(r=>r[0]==='accept_agent_proposal_v1').map(r=>r[1].p_proposal_id);

test('model: sections per category in the order of the draft, then existing products, sizes & extras, the archive; rows with open points',()=>{
 const items=draft.map(p=>({cardId:`p-${p.id}`,proposal:sm.parseAgentProposal(p)}));
 const sections=sm.draftSections(items);
 assert.deepEqual(sections.map(s=>[s.key,s.title,s.cardIds.length]),[['cat:grill','Grill',3],['cat:getränke','Getränke',2],['options','Größen & Extras',1],['archive','Alte Speisekarte archivieren',1]]);
 assert.equal(sections[1].hint,'Neue Kategorie');
 const ayran=sm.draftRow(items[2].proposal);
 assert.deepEqual([ayran.title,ayran.detail,ayran.taxOpen,ayran.badges],['Ayran','2,50 € · MwSt. offen',true,['Neu','Allergene offen']]);
 assert.equal(sm.draftRow(items[2].proposal,19).detail,'2,50 € · MwSt. 19 %');
 assert.equal(sm.draftRow(items[3].proposal).detail,'Preis 12,00 € → 13,90 € · Kategorie wechselt · wieder im Shop');
 assert.equal(sm.draftRow(items[4].proposal).note,'bei Köfte Teller, Adana Teller');
 assert.equal(sm.draftRow(items[5].proposal).title,'Alt: 1 Produkt');
 const proposals=new Map(items.map(i=>[i.cardId,i.proposal]));
 const plan=sm.draftAcceptPlan(items.map(i=>i.cardId),proposals,{});
 assert.deepEqual(plan.waiting,[`p-${id(3)}`],'open VAT waits');
 assert.deepEqual(plan.run,[id(1),id(7),id(2),id(4),id(5),id(6)].map(x=>`p-${x}`),'categories, products, changes, option groups, archive');
 assert.deepEqual(sm.draftAcceptPlan([`p-${id(3)}`],proposals,{[`p-${id(3)}`]:{state:'pending',taxRate:7}}).run,[`p-${id(3)}`]);
});

test('view: one table with the questions, a section per category with Annehmen, the VAT choice and Allergene offen, Alle annehmen',()=>{
 const proposals=Object.fromEntries(draft.map(p=>[`p-${p.id}`,sm.parseAgentProposal(p)]));
 const value={batchId:BATCH,title:sm.draftTitle(7),questions:reply.questions,cardIds:Object.keys(proposals),proposals,
  items:{[`p-${id(1)}`]:{state:'approved'},[`p-${id(4)}`]:{state:'rejected',label:'Nicht mehr aktuell',note:'Inzwischen von Hand geändert.'}}};
 const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(h(ui.DraftView,{draft:value,onDecide(){},onItem(){},onTax(){}}))}</body>`).window.document;
 const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
 assert.match(text(doc.querySelector('.approval-head')),/^Entwurf der Speisekarte · 7 Einträge\s?5 offen$/);
 assert.match(text(doc.querySelector('.draft-questions')),/MwSt\. offen bei 1 Produkt/);
 const sections=[...doc.querySelectorAll('.draft-sec')];
 assert.deepEqual(sections.map(s=>s.getAttribute('aria-label')),['Grill','Getränke','Größen & Extras','Alte Speisekarte archivieren']);
 assert.ok(sections.every(s=>[...s.querySelectorAll('button')].some(b=>text(b)==='Annehmen')),'Annehmen per section');
 const ayran=[...doc.querySelectorAll('.draft-row')].find(r=>/Ayran/.test(text(r)));
 assert.match(text(ayran),/Allergene offen/);
 assert.deepEqual([...ayran.querySelectorAll('.draft-tax-btn')].map(text),['7 %','19 %']);
 assert.match(text(ayran),/Milchgetränk: 7 % oder 19 %\?/);
 assert.match(text(doc.querySelector('.draft-approved')),/Angenommen/);
 assert.match(text(doc.querySelector('.draft-rejected')),/Nicht mehr aktuell · Inzwischen von Hand geändert\./);
 assert.ok([...doc.querySelectorAll('.draft-row')].some(r=>[...r.querySelectorAll('button')].some(b=>text(b)==='Archivieren')),'an archive row can be accepted on its own');
 assert.deepEqual([...doc.querySelectorAll('.approval-buttons button')].map(text),['Alle annehmen','Alle ablehnen']);
 assert.match(text(doc.querySelector('.approval-why')),/Nichts wird gelöscht/);
});

test('session: a draft answer is one table; Annehmen per category runs its rows (category first); open VAT waits for the choice; Alle annehmen the rest; kept across a reload',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({rpc:async(name,args)=>name==='accept_agent_proposal_v1'&&args.p_proposal_id===id(5)?{data:null,error:{code:'22023',hint:'products_pending',message:'x'}}
   :{data:{proposalId:args.p_proposal_id,status:name==='reject_agent_proposal_v1'?'rejected':'accepted',changed:true},error:null}});
  try{
   await t.run(s=>s.send('Unsere neue Karte, komplett: …',true));
   await t.until(()=>t.draft());
   const chat=t.requests.find(r=>r.url==='/api/agent/sortiment/chat');
   assert.equal(chat.body.question,'Unsere neue Karte, komplett: …');
   assert.deepEqual(t.ref.session.messages.map(m=>m.kind),['user','agent','draft'],'one table, no card per proposal');
   assert.match(t.ref.session.messages[1].text,/„Lahmacun“: Preis steht nicht in deinem Text/,'what was left out is named');
   const d=t.draft();
   assert.deepEqual(d.draft.questions,reply.questions);
   assert.deepEqual(t.rpcs,[],'nothing runs without a click');

   await t.run(s=>s.draftDecide(d.id,'cat:grill',true));
   assert.deepEqual(accepted(t),[id(1),id(2),id(4)],'Grill: category first, then its products');
   assert.equal(t.draft().draft.items[`p-${id(2)}`].state,'approved');

   await t.run(s=>s.draftItem(d.id,`p-${id(3)}`,true));
   assert.equal(accepted(t).length,3,'open VAT: no accept without the choice');
   assert.match(t.ref.session.messages.at(-1).text,/wähle zuerst die MwSt/);
   await t.run(s=>s.draftDecide(d.id,'cat:getränke',true));
   assert.deepEqual(accepted(t).slice(3),[id(7)],'the open VAT row waits');
   assert.match(t.ref.session.messages.at(-1).text,/1 Produkt wartet auf deine MwSt\.-Wahl/);
   await t.run(s=>s.draftTax(d.id,`p-${id(3)}`,19));
   assert.equal(t.draft().draft.items[`p-${id(3)}`].taxRate,19);

   await t.run(s=>s.draftDecide(d.id,null,true));
   assert.deepEqual(t.rpcs.slice(4).map(r=>[r[1].p_proposal_id,r[1].p_tax_rate]),[[id(3),19],[id(5),undefined],[id(6),undefined]],
    'Alle annehmen: the rest in order, with the chosen VAT');
   assert.equal(t.draft().draft.items[`p-${id(5)}`]?.state??'pending','pending','a refused row stays open');
   assert.match(t.ref.session.messages.at(-1).text,/zuerst die Produkte an/);
   assert.equal(t.draft().draft.items[`p-${id(6)}`].state,'approved');
   await t.run(s=>s.draftItem(d.id,`p-${id(5)}`,false));
   assert.deepEqual(t.rpcs.at(-1),['reject_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:id(5)}]);
   assert.equal(t.draft().draft.items[`p-${id(5)}`].state,'rejected');
  }finally{await t.done()}
  const again=await mount();
  try{
   const d=again.draft();
   assert.ok(d,'the draft comes back after a reload');
   assert.equal(Object.values(d.draft.items).filter(i=>i.state==='approved').length,6);
   assert.equal(d.draft.items[`p-${id(3)}`].taxRate,19);
   assert.equal(Object.keys(d.draft.proposals).length,7);
  }finally{await again.done()}
 }finally{tab.restore()}
});

test('a single proposal with an open VAT: the card shows "offen" and the 7 % / 19 % choice; Annehmen waits for it and sends it',async()=>{
 const kakao={id:id(8),kind:'product.create',batchId:BATCH,payload:{name:'Kakao',priceCents:350,taxUnclear:true,taxNote:'Wie viel Milch ist im Kakao?',isAvailable:true},before:null};
 const card=sm.proposalApprovalCard(sm.parseAgentProposal(kakao),'p-'+id(8));
 assert.equal(card.rows.find(r=>r.label==='MwSt.').after,'offen · Wie viel Milch ist im Kakao?');
 assert.deepEqual(card.taxChoice,{});
 assert.match(card.consequences,/Bitte MwSt\. wählen/);
 const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(h(ui.ApprovalCard,{approval:card,onApprove(){},onReject(){},onTax(){}}))}</body>`).window.document;
 assert.deepEqual([...doc.querySelectorAll('.draft-tax-btn')].map(b=>b.textContent.trim()),['7 %','19 %']);
 const chosen=sm.proposalApprovalCard(sm.parseAgentProposal(kakao),'p-'+id(8),7);
 assert.equal(chosen.rows.find(r=>r.label==='MwSt.').after,'7 % · Wie viel Milch ist im Kakao?');
 assert.deepEqual(chosen.taxChoice,{rate:7});
 const fixed=sm.proposalApprovalCard(sm.parseAgentProposal({...kakao,payload:{name:'Cola',priceCents:250,taxRate:19,isAvailable:true}}),'x');
 assert.equal(fixed.rows.find(r=>r.label==='MwSt.').after,'19 %');
 assert.equal(fixed.taxChoice,undefined);

 const tab=tabStorage();
 try{
  const t=await mount({answer:{answer:'Kakao vorbereitet.',proposals:[kakao],dropped:[],questions:[]}});
  try{
   await t.run(s=>s.send('Leg Kakao für 3,50 an',true));
   await t.until(()=>t.ref.session.messages.some(m=>m.kind==='approval'));
   const cardId='p-'+id(8);
   await t.run(s=>s.approve(cardId));
   assert.deepEqual(accepted(t),[],'no accept without the choice');
   assert.match(t.ref.session.messages.at(-1).text,/wähle zuerst die MwSt/);
   await t.run(s=>s.cardTax(cardId,7));
   const shown=t.ref.session.messages.find(m=>m.id===cardId).approval;
   assert.deepEqual([shown.taxChoice,shown.state],[{rate:7},'pending']);
   await t.run(s=>s.approve(cardId));
   assert.deepEqual(t.rpcs.at(-1),['accept_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:id(8),p_tax_rate:7}]);
   assert.equal(t.ref.session.messages.find(m=>m.id===cardId).approval.state,'approved');
  }finally{await t.done()}
 }finally{tab.restore()}
});

test('Alle annehmen on single proposals: a card with an open VAT waits for the choice, the others run',async()=>{
 const kakao={id:id(8),kind:'product.create',batchId:BATCH,payload:{name:'Kakao',priceCents:350,taxUnclear:true,isAvailable:true},before:null};
 const cola={id:id(9),kind:'product.create',batchId:BATCH,payload:{name:'Cola',priceCents:250,taxRate:19,isAvailable:true},before:null};
 const tab=tabStorage();
 try{
  const t=await mount({answer:{answer:'Vorbereitet.',proposals:[kakao,cola],dropped:[],questions:[]}});
  try{
   await t.run(s=>s.send('Leg Kakao für 3,50 und Cola für 2,50 an',true));
   await t.until(()=>t.ref.session.messages.some(m=>m.kind==='batch'));
   const bar=t.ref.session.messages.find(m=>m.kind==='batch');
   await t.run(s=>s.acceptAll(bar.id));
   assert.deepEqual(accepted(t),[id(9)],'only the card with a rate runs');
   assert.match(t.ref.session.messages.at(-1).text,/^1 Produkt wartet auf deine MwSt\.-Wahl/);
   assert.equal(t.ref.session.messages.find(m=>m.id==='p-'+id(8)).approval.state,'pending');
   await t.run(s=>s.cardTax('p-'+id(8),7));
   await t.run(s=>s.acceptAll(bar.id));
   assert.deepEqual(t.rpcs.at(-1),['accept_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:id(8),p_tax_rate:7}]);
  }finally{await t.done()}
 }finally{tab.restore()}
});

// A menu with purchase prices (EK): the Worker computed the price (calculation per row) and kept products without price
// and EK as "Preis offen" (open: not stored, nothing to accept, asked for above the table).
const ekDraft=[
 {id:id(1),kind:'category.create',batchId:BATCH,payload:{name:'Köfte im Brot'},before:null},
 {id:id(2),kind:'product.create',batchId:BATCH,payload:{name:'Köfte im Brot',priceCents:690,taxRate:7,categoryName:'Köfte im Brot',isAvailable:true},before:null,
  calculation:'EK 2,00 € + 7 % MwSt. = 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €'},
 {id:id(3),kind:'product.update',batchId:BATCH,payload:{productId:KOEFTE,changes:{priceCents:1100}},before:{name:'Köfte Teller',priceCents:1200},
  calculation:'EK 3,20 € + 7 % MwSt. = 3,42 € × 3 = 10,26 € + 7 % = 10,98 € → 11,00 €'},
];
const ekOpen=[{name:'Sucuk im Brot',category:'Köfte im Brot',reason:'price_missing'},{name:'Kakao',category:'Getränke',reason:'tax_needed',taxNote:'Wie viel Milch?'},
 {name:'Alte Pide',category:'',reason:'price_not_in_text',currentCents:900}];
const ekReply={answer:'Hier ist der Entwurf.',draft:true,proposals:ekDraft,dropped:[{item:'Alte Pide',reason:'price_not_in_text'}],open:ekOpen,
 questions:['Preis offen: „Sucuk im Brot“, „Alte Pide“ – bitte nenne je Produkt den Verkaufspreis oder den Netto-Einkaufspreis (EK); aus dem EK rechne ich den Preis.']};

test('EK: each priced row shows its calculation; "Preis offen" rows stand in their category without buttons and are not counted',()=>{
 const parsed=sm.parseSortimentChat(ekReply);
 assert.deepEqual(parsed.open,ekOpen);
 assert.deepEqual(sm.parseSortimentChat({...ekReply,open:[{name:'x',reason:'made_up'},{reason:'price_missing'},null]}).open,[],'unknown reasons and shapes are dropped');
 const row=sm.draftRow(parsed.proposals[1]);
 assert.deepEqual([row.detail,row.calculation,row.badges],['6,90 € · MwSt. 7 %','EK 2,00 € + 7 % MwSt. = 2,14 € × 3 = 6,42 € + 7 % = 6,87 € → 6,90 €',['Neu','Aus EK','Allergene offen']]);
 assert.equal(sm.draftRow(parsed.proposals[2]).calculation,ekDraft[2].calculation);
 const sizes='klein: EK 1,00 € + 7 % MwSt. = 1,07 € × 3 = 3,21 € + 7 % = 3,43 € → 3,50 € · groß: EK 1,50 € + 7 % MwSt. = 1,61 € × 3 = 4,83 € + 7 % = 5,17 € → 5,50 €';
 assert.equal(sm.parseAgentProposal({...ekDraft[1],calculation:sizes}).calculation,sizes,'a line per size is kept whole');
 const group=sm.draftRow(sm.parseAgentProposal({...draft[4],calculation:sizes}));
 assert.deepEqual([group.calculation,group.badges],[sizes,['Optionen','Aus EK']],'a size group priced from EK shows its line');
 assert.deepEqual(sm.draftOpenRow(ekOpen[2]),{title:'Alte Pide',detail:'Preis offen · Preis steht nicht in deinem Text – bitte Preis oder EK nennen · bisher 9,00 €',badges:['Preis offen'],taxOpen:false});
 const proposals=Object.fromEntries(ekDraft.map(p=>[`p-${p.id}`,sm.parseAgentProposal(p)]));
 const value={batchId:BATCH,title:sm.draftTitle(3),questions:ekReply.questions,cardIds:Object.keys(proposals),proposals,items:{},open:ekOpen};
 const doc=new JSDOM(`<!doctype html><body>${renderToStaticMarkup(h(ui.DraftView,{draft:value,onDecide(){},onItem(){},onTax(){}}))}</body>`).window.document;
 const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
 assert.match(text(doc.querySelector('.approval-head')),/3 offen$/,'open prices are not counted as rows to accept');
 assert.deepEqual([...doc.querySelectorAll('.draft-sec')].map(s=>s.getAttribute('aria-label')),['Köfte im Brot','Getränke','Ohne Kategorie','Bestehende Produkte']);
 assert.match(text(doc.querySelector('.draft-calc')),/^Kalkulation: EK 2,00 € \+ 7 % MwSt\. = 2,14 € × 3 = 6,42 € \+ 7 % = 6,87 € → 6,90 €$/);
 const open=[...doc.querySelectorAll('.draft-open')];
 assert.deepEqual(open.map(r=>text(r.querySelector('.draft-row-title'))),['Sucuk im BrotPreis offen','KakaoPreis offen','Alte PidePreis offen']);
 assert.ok(open.every(r=>!r.querySelector('button')),'nothing to accept or reject');
 assert.match(text(open[1]),/MwSt\. offen – bitte 7 % oder 19 % nennen.*Wie viel Milch\?/);
 const getraenke=[...doc.querySelectorAll('.draft-sec')].find(s=>s.getAttribute('aria-label')==='Getränke');
 assert.ok(![...getraenke.querySelectorAll('button')].some(b=>text(b)==='Annehmen'),'a section of open prices only has no Annehmen');
});

test('EK session: the draft keeps its open prices and calculations across a reload',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({answer:ekReply});
  try{
   await t.run(s=>s.send('Köfte im Brot EK 2,00 …',true));
   await t.until(()=>t.draft());
   assert.deepEqual(t.draft().draft.open,ekOpen);
  }finally{await t.done()}
  const again=await mount({answer:ekReply});
  try{
   const d=again.draft();
   assert.deepEqual(d.draft.open,ekOpen);
   assert.equal(d.draft.proposals[`p-${id(2)}`].calculation,ekDraft[1].calculation);
  }finally{await again.done()}
 }finally{tab.restore()}
});

test('an existing product completed from the table: its card shows description and EK before → after; a new one its EK',()=>{
 const update=sm.parseAgentProposal({id:id(8),kind:'product.update',batchId:BATCH,targetId:KOEFTE,status:'proposed',
  payload:{productId:KOEFTE,changes:{description:'Saftig, mit Salat',costCents:210}},before:{name:'Köfte Classic',description:null,costCents:null}});
 const card=sm.proposalApprovalCard(update,'c8');
 assert.deepEqual(card.rows.map(r=>[r.label,r.before,r.after]),[['Beschreibung','—','Saftig, mit Salat'],['EK netto','—','2,10 €']]);
 assert.equal(card.risk,'niedrig','no price change');
 assert.equal(sm.draftRow(update).detail,'neue Beschreibung · EK — → 2,10 €');
 const create=sm.parseAgentProposal({id:id(9),kind:'product.create',batchId:BATCH,status:'proposed',
  payload:{name:'Joghurtsoße',priceCents:50,taxRate:7,categoryName:'Soßen',costCents:10,isAvailable:true}});
 assert.deepEqual(sm.proposalApprovalCard(create,'c9').rows.find(r=>r.label==='EK netto'),{label:'EK netto',before:'—',after:'0,10 €'});
});

test('an optional price from the EK of an existing product: shown with the formula line, left out of Alle annehmen, accepted only on its own',async()=>{
 const OPT='b0000000-0000-4000-8000-000000000003';
 const fill={id:id(8),kind:'product.update',batchId:BATCH,targetId:KOEFTE,status:'proposed',
  payload:{productId:KOEFTE,changes:{description:'Mit Salat und Soße',costCents:210}},before:{name:'Köfte im Brot',description:null,costCents:null}};
 const price={id:id(9),kind:'product.update',batchId:OPT,targetId:KOEFTE,status:'proposed',optional:true,
  payload:{productId:KOEFTE,changes:{priceCents:790}},before:{name:'Köfte im Brot',priceCents:590},calculation:'EK 2,10 € × 3 = 6,30 € → 7,90 €'};
 const p=sm.parseAgentProposal(price);
 assert.equal(p.optional,true);
 assert.equal(sm.parseAgentProposal(fill).optional,undefined);
 const row=sm.draftRow(p);
 assert.equal(row.detail,'Formelpreis aus EK wäre 7,90 €, aktuell 5,90 € – Preis bleibt');
 assert.ok(row.badges.includes('Optional'));
 assert.equal(row.calculation,price.calculation);
 const card=sm.proposalApprovalCard(p,'c9');
 assert.equal(card.title,'„Köfte im Brot“: Preise nach Formel übernehmen (optional)');
 assert.match(card.consequences,/^Formelpreis aus EK wäre 7,90 €, aktuell 5,90 € – Preis bleibt, außer du nimmst diesen Vorschlag an/);
 // Sizes from the formula: ONE card with the base price and every size as it will cost.
 const sized=sm.parseAgentProposal({id:id(7),kind:'option_group.create',batchId:OPT,status:'proposed',optional:true,
  payload:{name:'Größe Cola',isRequired:true,maxSelections:1,sizes:true,items:[{name:'klein',priceCents:0},{name:'groß',priceCents:50}],productIds:[KOEFTE],
   basePriceCents:250,baseFromFormula:true},before:{name:'Cola',priceCents:200}});
 const sizedCard=sm.proposalApprovalCard(sized,'c7');
 assert.equal(sizedCard.title,'„Cola“: Preise nach Formel übernehmen (optional)');
 assert.deepEqual(sizedCard.rows.map(r=>[r.label,r.before,r.after]),[['Preis','2,00 €','2,50 €'],['Größen','bisher','klein 2,50 €, groß 3,00 €']]);
 assert.equal(sm.draftRow(sized).detail,'Formelpreis aus EK wäre 2,50 €, aktuell 2,00 € – Preis bleibt · Größen: klein 2,50 €, groß 3,00 €');
 assert.deepEqual(sm.draftAcceptPlan(['s'],new Map([['s',sized]]),{}).run,[],'never part of Alle annehmen');
 assert.match(sm.proposalError({hint:'sizes_pending'}),/zuerst die Größen/);
 // A base price the table states (changed by the product's own change): no formula line, no price row for the base.
 const stated=sm.parseAgentProposal({id:id(6),kind:'option_group.create',batchId:OPT,status:'proposed',optional:true,
  payload:{name:'Größe Cola',isRequired:true,maxSelections:1,sizes:true,items:[{name:'klein',priceCents:0},{name:'groß',priceCents:50}],productIds:[KOEFTE],
   basePriceCents:250},before:{name:'Cola',priceCents:200}});
 const statedCard=sm.proposalApprovalCard(stated,'c6');
 assert.deepEqual(statedCard.rows.map(r=>[r.label,r.after]),[['Größen','klein 2,50 €, groß 3,00 €']]);
 assert.doesNotMatch(statedCard.consequences,/Formelpreis|Preis bleibt|Der neue Preis/);
 assert.match(statedCard.consequences,/^Größen nach Formel, Grundpreis 2,50 € laut Tabelle/);
 assert.equal(sm.draftRow(stated).detail,'Größen nach Formel, Grundpreis 2,50 € laut Tabelle · Größen: klein 2,50 €, groß 3,00 €');
 const tab=tabStorage();
 const t=await mount({answer:{answer:'Ergänzt.',draft:true,proposals:[fill,price],dropped:[],questions:[]}});
 try{
  await t.run(s=>s.send('Tabelle noch einmal',true));
  await t.until(()=>t.draft());
  const d=t.draft();
  assert.deepEqual(d.draft.cardIds,[`p-${id(8)}`,`p-${id(9)}`]);
  await t.run(s=>s.draftDecide(d.id,null,true));
  assert.deepEqual(accepted(t),[id(8)],'Alle annehmen leaves the optional price out');
  assert.equal(t.draft().draft.items[`p-${id(9)}`]?.state??'pending','pending');
  await t.run(s=>s.draftItem(d.id,`p-${id(9)}`,true));
  assert.deepEqual(accepted(t),[id(8),id(9)],'accepted on its own');
 }finally{await t.done();tab.restore()}
 // As cards (no draft): the bar's Alle annehmen leaves it out too.
 const cards=tabStorage();
 const c=await mount({answer:{answer:'Ergänzt.',proposals:[fill,price],dropped:[],questions:[]}});
 try{
  await c.run(s=>s.send('Tabelle noch einmal',true));
  await c.until(()=>c.ref.session.messages.some(m=>m.kind==='batch'));
  const bar=c.ref.session.messages.find(m=>m.kind==='batch');
  await c.run(s=>s.acceptAll(bar.id));
  assert.deepEqual(accepted(c),[id(8)]);
 }finally{await c.done();cards.restore()}
});
