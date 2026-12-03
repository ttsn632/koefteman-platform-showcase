// Follow-ups to the live watch of the owner's menu import of 03.11.2026, in the admin (src/sortimentAgentModel.ts,
// src/useKitchenAgent.ts, src/kitchenAgentModel.ts): table -> complete draft -> one click -> complete products.
// * C2 (owner's word, option a): a claim word taken out of the person's description is named under the answer.
// * C3: a draft keeps the menu it came from; once that menu has left the chat's last 6 turns it goes along as pinned.
// * A description with allergen information is never cut by itself: the row or card offers "So übernehmen" (default)
//   or "Ohne den markierten Teil übernehmen" (owner's word of 03.11.2026); accept and "Alle annehmen" use that choice.
// * C5: after "Alle annehmen" Usta says what is next (allergens missing: not orderable until entered), and the draft's
//   title counts the descriptions of its new products.
// jsdom with a mocked Worker and database client; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,srcModule} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const sm=await srcModule('sortimentAgentModel.ts');
const km=await srcModule('kitchenAgentModel.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001',BATCH='b0000000-0000-4000-8000-000000000003';
const id=n=>`c0000000-0000-4000-8000-00000000000${n}`;
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const TABLE='Kategorie | Produkt | Erklärung für den Kunden | KV\nFalafel | Falafel Teller | Falafel mit Hummus, vegetarisch | 2,10 €\nFalafel | Falafel Dürüm | | 1,80 €';
const draft=[
 {id:id(1),kind:'category.create',batchId:BATCH,payload:{name:'Falafel'},before:null},
 {id:id(2),kind:'product.create',batchId:BATCH,payload:{name:'Falafel Teller',priceCents:790,taxRate:7,categoryName:'Falafel',description:'Falafel mit Hummus',costCents:210,isAvailable:true},before:null},
 {id:id(3),kind:'product.create',batchId:BATCH,payload:{name:'Falafel Dürüm',priceCents:690,taxRate:7,categoryName:'Falafel',costCents:180,isAvailable:true},before:null},
];
const reply={answer:'Hier ist der Entwurf.',draft:true,proposals:draft,questions:[],
 dropped:[{item:'Falafel Teller',reason:'claim_removed',field:'description',removed:['vegetarisch']}]};
const plain={answer:'Erledigt.',proposals:[],dropped:[],questions:[]};

test('model: the claim word taken out is named; the title counts descriptions; the next steps name the missing allergens',()=>{
 assert.equal(sm.droppedNotice(reply.dropped),`${sm.CLAIM_REMOVED_HEAD}\n– „Falafel Teller“: „vegetarisch“`);
 const proposals=draft.map(sm.parseAgentProposal);
 assert.equal(sm.draftTitle(3,proposals),'Entwurf der Speisekarte · 3 Einträge · Beschreibung 1/2');
 assert.equal(sm.draftTitle(1),'Entwurf der Speisekarte · 1 Eintrag','without new products: no count');
 assert.equal(sm.draftNextSteps(0,0),null);
 assert.equal(sm.draftNextSteps(37,37),'37 Produkte angelegt. Allergene fehlen noch bei 37: bis dahin nicht bestellbar → Allergene erfassen: Schick mir deine Allergenliste (z. B. „Köfte Classic: A, C, I, J“) oder trag sie unter Sortiment → Allergene & Zusatzstoffe ein.');
 assert.match(sm.draftNextSteps(2,1),/\nOhne Beschreibung: 1 – ergänze sie im Produkt/);
});

test('model: the menu of the latest draft is pinned once it has left the turns; a short follow-up is no menu',()=>{
 const msg=(kind,text)=>({kind,id:`${kind}-${text.length}`,text});
 const withDraft=source=>({kind:'draft',id:`draft-${source.length}`,draft:{batchId:BATCH,title:'x',questions:[],cardIds:[],items:{},proposals:{},source}});
 const early=[msg('user',TABLE),msg('agent','Entwurf.'),withDraft(TABLE)];
 assert.equal(sm.sortimentPinned(early,km.chatHistory(early)),undefined,'still among the turns: nothing extra');
 const later=[...early,...Array.from({length:4},(_,i)=>[msg('user',`Frage ${i}`),msg('agent',`Antwort ${i}`)]).flat()];
 assert.equal(km.chatHistory(later).length,6);
 assert.equal(sm.sortimentPinned(later,km.chatHistory(later)),TABLE,'gone from the turns: pinned');
 const followDraft=[...later,msg('user','du hast X vergessen'),msg('agent','ok'),withDraft('du hast X vergessen')];
 assert.equal(sm.sortimentPinned(followDraft,km.chatHistory(followDraft)),TABLE,'a one-line follow-up draft is no menu: the table stays pinned');
 const turns=n=>Array.from({length:n},(_,i)=>[msg('user',`Weiter ${i}`),msg('agent',`Ok ${i}`)]).flat();
 const BIG=['Kategorie | Produkt | Erklärung für den Kunden | KV',...Array.from({length:37},(_,i)=>`Im Brot | Gericht ${i} | Mit Salat | 1,${String(i).padStart(2,'0')} €`)].join('\n');
 const LIST='Du hast vergessen:\nAyran 2,50\nCola 3,00';
 const listDraft=[msg('user',BIG),msg('agent','Entwurf.'),withDraft(BIG),msg('user',LIST),msg('agent','ok'),withDraft(LIST),...turns(6)];
 assert.equal(sm.sortimentPinned(listDraft,km.chatHistory(listDraft)),BIG,'a newer short list: the 37-row table stays pinned');
 const DRINKS=['Produkt | Preis',...Array.from({length:8},(_,i)=>`Getränk ${i} | 2,${i}0 €`)].join('\n');
 const KARTE=Array.from({length:40},(_,i)=>`Speise ${i} 9,${String(i).padStart(2,'0')} €`).join('\n');
 const karteDraft=[withDraft(DRINKS),withDraft(KARTE),...turns(6)];
 assert.equal(sm.sortimentPinned(karteDraft,km.chatHistory(karteDraft)),KARTE,'a newer full menu without a table header: the newest menu is pinned');
 const lists=[withDraft('Ayran 2,50\nCola 3,00\nFanta 3,00\nWasser 2,00'),withDraft(LIST),...turns(4)];
 assert.equal(sm.sortimentPinned(lists,km.chatHistory(lists)),LIST,'without a table: the newest menu');
});

function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}
async function mount(answers={[TABLE]:reply}){
 const requests=[],rpcs=[];const original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  const body=init.body?JSON.parse(init.body):null;requests.push({url:String(url),body});
  if(String(url)==='/api/agent/kitchen/status')return json({active:true});
  if(String(url)==='/api/agent/sortiment/status')return json({active:true});
  if(String(url)==='/api/agent/sortiment/chat')return json(answers[body.question]??plain);
  throw new Error('unexpected '+url);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},
  rpc:(name,args)=>{rpcs.push([name,args]);return Promise.resolve({data:{proposalId:args.p_proposal_id,status:'accepted',changed:true},error:null})}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,'owner',undefined,'products');return null}
 const page=await mountFunction(Harness,{db});
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,requests,rpcs,
  async run(fn){await act(async()=>{fn(ref.session)});await settle();await settle()},
  async until(check){for(let i=0;i<80&&!check();i++)await settle()},
  draft(){return ref.session.messages.find(m=>m.kind==='draft')},
  chats(){return requests.filter(r=>r.url==='/api/agent/sortiment/chat').map(r=>r.body)},
  async done(){await page.done();globalThis.fetch=original}};
}

test('session: the table stays pinned after 4 follow-ups (and a reload); "Alle annehmen" ends with the next steps',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount();
  try{
   await t.run(s=>s.send(TABLE,true));
   await t.until(()=>t.draft());
   const d=t.draft();
   assert.equal(d.draft.source,TABLE,'the draft keeps the menu it came from');
   assert.equal(d.draft.title,'Entwurf der Speisekarte · 3 Einträge · Beschreibung 1/2');
   assert.match(t.ref.session.messages[1].text,/Aus der Beschreibung entfernt .*\n– „Falafel Teller“: „vegetarisch“/);
   for(const q of ['Passt das so?','Und die MwSt.?','Danke']){await t.run(s=>s.send(q,true));}
   assert.equal(t.chats().at(-1).pinned,undefined,'the table is still among the last 6 turns');
   await t.run(s=>s.send('Nimm auch die Beschreibungen',true));
   const last=t.chats().at(-1);
   assert.equal(last.history.length,6);
   assert.ok(!last.history.some(h=>h.content===TABLE));
   assert.equal(last.pinned,TABLE,'after 4 follow-ups the table goes along as pinned');

   await t.run(s=>s.draftDecide(d.id,null,true));
   assert.deepEqual(t.rpcs.map(r=>r[1].p_proposal_id),[id(1),id(2),id(3)]);
   const next=t.ref.session.messages.at(-1).text;
   assert.match(next,/^2 Produkte angelegt\. Allergene fehlen noch bei 2: bis dahin nicht bestellbar → Allergene erfassen/);
   assert.match(next,/Ohne Beschreibung: 1/);
  }finally{await t.done()}
  const again=await mount();
  try{
   assert.equal(again.draft().draft.source,TABLE,'the source survives a reload');
   await again.run(s=>s.send('Und die Soßen?',true));
   assert.equal(again.chats().at(-1).pinned,TABLE);
  }finally{await again.done()}
 }finally{tab.restore()}
});

const HINTED='Döner 7,50 – Döner mit Soße. Enthält Sesam.\nPide 8,50 – Enthält Sesam\nAyran 2,50 – Kalt';
const hinted=[
 {id:id(4),kind:'product.create',batchId:BATCH,payload:{name:'Döner',priceCents:750,taxRate:7,description:'Döner mit Soße. Enthält Sesam.',allergenHint:{short:'Döner mit Soße.'},isAvailable:true},before:null},
 {id:id(5),kind:'product.create',batchId:BATCH,payload:{name:'Pide',priceCents:850,taxRate:7,description:'Enthält Sesam',allergenHint:{},isAvailable:true},before:null},
 {id:id(6),kind:'product.create',batchId:BATCH,payload:{name:'Ayran',priceCents:250,taxRate:7,description:'Kalt',isAvailable:true},before:null},
];
const HINT='Beschreibung enthält evtl. Allergenangaben – Allergene gehören in die Allergen-Liste';

test('model: a description with allergen information keeps its full text and offers the shortened one only where it can be cut',()=>{
 const [doner,pide,ayran]=hinted.map(sm.parseAgentProposal);
 assert.deepEqual(sm.draftRow(doner).descriptionChoice,{short:'Döner mit Soße.',useShort:false});
 assert.equal(sm.draftRow(doner).note,'Döner mit Soße. Enthält Sesam.','"So übernehmen" is the default');
 assert.equal(sm.draftRow(doner,undefined,true).note,'Döner mit Soße.','the shortened preview before accepting');
 assert.deepEqual(sm.draftRow(pide).descriptionChoice,{useShort:false},'cannot be cut: only the hint');
 assert.equal(sm.draftRow(ayran).descriptionChoice,undefined);
 const card=sm.proposalApprovalCard(doner,'card-1',undefined,true);
 assert.deepEqual(card.descriptionChoice,{short:'Döner mit Soße.',useShort:true});
 assert.equal(card.rows.find(r=>r.label==='Beschreibung').after,'Döner mit Soße.');
 const update=sm.parseAgentProposal({id:id(7),kind:'product.update',batchId:BATCH,before:{name:'Lahmacun',description:null},
  payload:{productId:id(8),changes:{description:'Dünn. Enthält Sesam.'},allergenHint:{short:'Dünn.'}}});
 assert.equal(sm.proposalApprovalCard(update,'card-2').rows.find(r=>r.label==='Beschreibung').after,'Dünn. Enthält Sesam.');
 assert.equal(sm.proposalApprovalCard(update,'card-2',undefined,true).rows.find(r=>r.label==='Beschreibung').after,'Dünn.');
});

test('session: the row choice goes along with "Alle annehmen" and survives a reload; the card choice with "Alle annehmen" of the bar',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({[HINTED]:{answer:'Entwurf.',draft:true,proposals:hinted,questions:[],dropped:[]}});
  try{
   await t.run(s=>s.send(HINTED,true));
   await t.until(()=>t.draft());
   const d=t.draft();
   const [doner,pide]=d.draft.cardIds;
   await t.run(s=>s.draftDescription(d.id,pide,true));
   assert.equal(t.draft().draft.items[pide]?.shortDescription,undefined,'no shortened text: nothing to choose');
   await t.run(s=>s.draftDescription(d.id,doner,true));
   assert.equal(t.draft().draft.items[doner].shortDescription,true);
  }finally{await t.done()}
  const again=await mount();
  try{
   const d=again.draft();
   assert.equal(d.draft.items[d.draft.cardIds[0]].shortDescription,true,'the choice is kept with the saved chat');
   await again.run(s=>s.draftDecide(d.id,null,true));
   assert.deepEqual(again.rpcs.map(([name,a])=>[name,a.p_proposal_id,a.p_short_description]),
    [['accept_agent_proposal_v1',id(4),true],['accept_agent_proposal_v1',id(5),undefined],['accept_agent_proposal_v1',id(6),undefined]]);
  }finally{await again.done()}
 }finally{tab.restore()}

 const tab2=tabStorage();
 try{
  const t=await mount({'Neu: Döner und Pide':{answer:'Vorbereitet.',proposals:hinted.slice(0,2),questions:[],dropped:[]}});
  try{
   await t.run(s=>s.send('Neu: Döner und Pide',true));
   await t.until(()=>t.ref.session.messages.some(m=>m.kind==='batch'));
   const cards=t.ref.session.messages.filter(m=>m.kind==='approval');
   assert.deepEqual(cards.map(c=>c.approval.descriptionChoice),[{short:'Döner mit Soße.',useShort:false},{useShort:false}]);
   await t.run(s=>s.cardDescription(cards[0].id,true));
   const card=t.ref.session.messages.find(m=>m.id===cards[0].id).approval;
   assert.equal(card.rows.find(r=>r.label==='Beschreibung').after,'Döner mit Soße.');
   const bar=t.ref.session.messages.find(m=>m.kind==='batch');
   await t.run(s=>s.acceptAll(bar.id));
   assert.deepEqual(t.rpcs.map(([,a])=>[a.p_proposal_id,a.p_short_description]),[[id(4),true],[id(5),undefined]]);
  }finally{await t.done()}
 }finally{tab2.restore()}
});

test('view: the hint and the two options on a draft row; the shortened text shows once chosen',async()=>{
 const {DraftView,ApprovalCard}=await srcModule('ui/AgentMessages.tsx');
 const proposals=Object.fromEntries(hinted.map(p=>[p.id,sm.parseAgentProposal(p)]));
 const picks=[];
 const page=await mountFunction(DraftView,{draft:{batchId:BATCH,title:'Entwurf',questions:[],cardIds:hinted.map(p=>p.id),items:{},proposals},
  onDescription:(cardId,useShort)=>picks.push([cardId,useShort])});
 try{
  const doc=page.document??globalThis.document;
  const groups=[...doc.querySelectorAll('[aria-label^="Beschreibung für"]')];
  assert.deepEqual(groups.map(g=>g.getAttribute('aria-label')),['Beschreibung für Döner','Beschreibung für Pide']);
  assert.ok(groups.every(g=>g.textContent.includes(HINT)));
  assert.deepEqual([...groups[0].querySelectorAll('button')].map(b=>[b.textContent,b.getAttribute('aria-pressed')]),
   [['So übernehmen','true'],['Ohne den markierten Teil übernehmen','false']]);
  assert.equal(groups[1].querySelectorAll('button').length,0,'cannot be cut: no "ohne" option');
  await act(async()=>{groups[0].querySelectorAll('button')[1].click()});
  assert.deepEqual(picks,[[id(4),true]]);
 }finally{await page.done()}
 const card=sm.proposalApprovalCard(sm.parseAgentProposal(hinted[0]),'card-1',undefined,true);
 const shown=await mountFunction(ApprovalCard,{approval:card,onDescription:()=>{}});
 try{
  const doc=shown.document??globalThis.document;
  assert.match(doc.body.textContent,/Döner mit Soße\./);
  assert.ok(!doc.body.textContent.includes('Enthält Sesam.'),'the card shows the chosen, shortened description');
  assert.equal(doc.querySelector('[aria-label^="Beschreibung für"] button[aria-pressed="true"]').textContent,'Ohne den markierten Teil übernehmen');
 }finally{await shown.done()}
});
