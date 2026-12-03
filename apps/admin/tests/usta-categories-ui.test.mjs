// Usta in Sortiment: category proposals in the admin (src/sortimentAgentModel.ts, src/useKitchenAgent.ts,
// src/ui/AgentMessages.tsx; migration 202611030901). Cards with before → after for rename, order, archive and delete;
// a delete of a category with products asks on the card what happens to them (move to another category or archive),
// "Annehmen" waits for that choice and sends it as p_category_choice under the person's own client; "Alle annehmen"
// runs the rest and names the card that waits. jsdom with a mocked Worker and database client; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,srcModule} from './mount-shell.mjs';
import {loadModule} from './load-module.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const {createElement:h}=await import(import.meta.resolve('react'));
const {renderToStaticMarkup}=await import(import.meta.resolve('react-dom/server'));
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const sm=await srcModule('sortimentAgentModel.ts');
const audit=await srcModule('auditModel.ts');
const ui=await loadModule('../src/ui/AgentMessages.tsx');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001',BATCH='b0000000-0000-4000-8000-000000000003';
const K1='e0000000-0000-4000-8000-000000000001',K2='e0000000-0000-4000-8000-000000000002',K3='e0000000-0000-4000-8000-000000000003',K4='e0000000-0000-4000-8000-000000000004';
const id=n=>`c1000000-0000-4000-8000-00000000000${n}`;
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const targets=[{id:K1,name:'Haupt'},{id:K2,name:'Getränke'},{id:K3,name:'Leer'}];
const proposals=[
 {id:id(1),kind:'category.rename',batchId:BATCH,payload:{categoryId:K2,name:'Getränke'},before:{name:'K2'},categoryName:'K2'},
 {id:id(2),kind:'category.reorder',batchId:BATCH,payload:{categoryIds:[K2,K1,K3,K4]},before:{categories:[{id:K1,name:'Haupt'},{id:K2,name:'K2'},{id:K3,name:'Leer'},{id:K4,name:'Alt'}]}},
 {id:id(3),kind:'category.archive',batchId:BATCH,payload:{categoryId:K3},before:{name:'Leer',isActive:true},categoryName:'Leer'},
 {id:id(4),kind:'category.delete',batchId:BATCH,payload:{categoryId:K4,moveToCategoryId:K1},categoryName:'Alt',moveTargets:targets,
  before:{name:'Alt',slug:'alt',sortOrder:3,isActive:false,parentId:null,products:[{id:'d1',name:'Alte Pizza',archived:true},{id:'d2',name:'Börek',archived:false}]}},
 {id:id(5),kind:'category.delete',batchId:BATCH,payload:{categoryId:K3},categoryName:'Leer',moveTargets:[targets[0],targets[1]],
  before:{name:'Leer',slug:'leer',sortOrder:2,isActive:true,parentId:null,products:[]}},
];

test('"Bald verfügbar" (migration 202611032001): the card of product.coming_soon, its audit rows; the reason of a refused day',()=>{
 const on=sm.parseAgentProposal({id:id(6),kind:'product.coming_soon',batchId:BATCH,payload:{productId:K1,comingSoon:true,availableFrom:'2026-12-01'},before:{name:'Spießbraten',comingSoon:false,availableFrom:null}});
 const off=sm.parseAgentProposal({id:id(7),kind:'product.coming_soon',batchId:BATCH,payload:{productId:K1,comingSoon:false,availableFrom:null},before:{name:'Lahmacun',comingSoon:true,availableFrom:null}});
 assert.ok(on&&off,'the kind parses');
 let c=sm.proposalApprovalCard(on,'s');
 assert.deepEqual([c.title,c.rows],['„Spießbraten“ bald verfügbar ab 01.12.2026',[{label:'Bald verfügbar',before:'Nein',after:'Ja, ab 01.12.2026'}]]);
 assert.match(c.consequences,/ausgegraut sichtbar, nirgends bestellbar, auch nicht an der Kasse; ab 01\.12\.2026 automatisch normal bestellbar/);
 c=sm.proposalApprovalCard(off,'o');
 assert.deepEqual([c.title,c.rows],['„Lahmacun“ wieder normal bestellbar',[{label:'Bald verfügbar',before:'Ja, ohne Datum',after:'Nein'}]]);
 assert.deepEqual(sm.acceptOrder([on,{...on,kind:'product.create'}]).map(p=>p.kind),['product.create','product.coming_soon']);
 const row={id:'a',created_at:new Date().toISOString(),actor_user_id:PERSON,actor_role:'owner',source:'admin_ui',action:'product.coming_soon_changed',target:K1,
  previous:{name:'Spießbraten',coming_soon:false,available_from:null},next:{coming_soon:true,available_from:'2026-12-01'}};
 const e=audit.auditEntry(row,{userId:PERSON,initials:'TT'},Date.now());
 assert.equal(e.what,'„Bald verfügbar“ geändert');
 assert.deepEqual(e.diffs,[{label:'Bald verfügbar',from:'Nein',to:'Ja'},{label:'Verfügbar ab',from:'—',to:'01.12.2026'}]);
});

test('model: cards with before → after for rename, order, archive and delete; the delete asks what happens to its products',()=>{
 const [rename,order,archive,del,empty]=proposals.map(p=>sm.parseAgentProposal(p));
 assert.ok(rename&&order&&archive&&del&&empty,'every category kind parses');
 let c=sm.proposalApprovalCard(rename,'r');
 assert.deepEqual([c.title,c.rows],['Kategorie „K2“ umbenennen',[{label:'Name',before:'K2',after:'Getränke'}]]);
 c=sm.proposalApprovalCard(order,'o');
 assert.deepEqual(c.rows,[{label:'Reihenfolge',before:'1. Haupt · 2. K2 · 3. Leer · 4. Alt',after:'1. K2 · 2. Haupt · 3. Leer · 4. Alt'}]);
 c=sm.proposalApprovalCard(archive,'a');
 assert.deepEqual([c.title,c.risk,c.rows[0].after],['Kategorie „Leer“ archivieren','mittel','Inaktiv (archiviert)']);
 assert.match(c.consequences,/wiederherstellbar/);
 c=sm.proposalApprovalCard(del,'d');
 assert.equal(c.title,'Kategorie „Alt“ löschen');assert.equal(c.risk,'hoch');
 assert.deepEqual(c.rows,[{label:'Kategorie',before:'Alt',after:'Gelöscht'},{label:'2 Produkte',before:'Alte Pizza (archiviert), Börek',after:'In „Haupt“'}]);
 assert.deepEqual(c.categoryChoice.options.map(o=>o.value),[`move:${K1}`,`move:${K2}`,`move:${K3}`,'archive'],'Usta\'s target first, never the category itself');
 assert.equal(c.categoryChoice.value,`move:${K1}`,'Usta\'s suggestion preselected');
 c=sm.proposalApprovalCard(del,'d','archive');
 assert.deepEqual([c.categoryChoice.value,c.rows[1].after],['archive','Archiviert, ohne Kategorie']);
 c=sm.proposalApprovalCard({...del,payload:{categoryId:K4}},'d');
 assert.equal(c.categoryChoice.value,undefined);assert.equal(c.rows[1].after,'bitte wählen');
 c=sm.proposalApprovalCard(empty,'e');
 assert.equal(c.categoryChoice,undefined,'an empty category needs no choice');assert.match(c.consequences,/leer/);
 assert.deepEqual(sm.categoryChoiceArg(`move:${K2}`),{products:'move',categoryId:K2});
 assert.deepEqual(sm.categoryChoiceArg('archive'),{products:'archive'});
 assert.equal(sm.categoryChoiceArg('move:kein'),null);assert.equal(sm.categoryChoiceArg(undefined),null);
 assert.deepEqual(sm.acceptOrder([del,archive,order,rename,{kind:'product.create'}]).map(p=>p.kind),
  ['category.rename','product.create','category.reorder','category.archive','category.delete']);
});

test('model: refusals and outcomes in German; the products that keep a category from being archived are named; audit labels',()=>{
 assert.match(sm.droppedNotice([{item:'Haupt',reason:'category_not_empty',products:['Köfte Teller','Ayran']}]),
  /„Haupt“: noch Produkte darin – erst verschieben oder archivieren \(„Köfte Teller“, „Ayran“\)/);
 assert.match(sm.droppedNotice([{item:'Eltern',reason:'category_has_children'}]),/Unterkategorien/);
 assert.match(sm.proposalError({hint:'category_choice_open'}),/verschieben oder archivieren/);
 assert.match(sm.proposalError({hint:'category_not_empty',message:'Noch Produkte in der Kategorie: Linsensuppe'}),/Linsensuppe/);
 assert.match(sm.proposalError({hint:'category_in_use'}),/Aktion oder Stempelkarte/);
 const stale=sm.proposalOutcome({status:'stale',changed:false,result:{reason:'changed_since'}},'category.delete');
 assert.equal(stale.label,'Nicht mehr aktuell');assert.match(stale.note,/Kategorie/);
 assert.match(sm.proposalOutcome({status:'stale',result:{reason:'category_missing'}},'category.rename').note,/gibt es nicht mehr/);
 const what=action=>audit.auditEntry({id:'1',created_at:'2026-11-03T08:00:00Z',actor_user_id:PERSON,actor_role:'owner',source:'ai',action,target:K1,previous:null,next:null},
  {userId:PERSON,initials:'TT'},Date.parse('2026-11-03T09:00:00Z')).what;
 assert.deepEqual(['category.renamed','category.reordered','category.archived','category.deleted'].map(what),
  ['Kategorie umbenannt','Reihenfolge der Kategorien geändert','Kategorie archiviert (inaktiv)','Kategorie gelöscht']);
});

test('the card renders the choice as a select; without a handler it is read-only',()=>{
 const card=sm.proposalApprovalCard(sm.parseAgentProposal(proposals[3]),'d');
 const html=renderToStaticMarkup(h(ui.ApprovalCard,{approval:card,onApprove(){},onReject(){},onChoice(){}}));
 assert.match(html,/Was passiert mit den Produkten\?/);
 assert.match(html,/<option value="move:e0000000-0000-4000-8000-000000000001" selected="">Verschieben nach „Haupt“<\/option>/);
 assert.match(html,/<option value="archive">Archivieren \(ohne Kategorie, wiederherstellbar\)<\/option>/);
 assert.match(renderToStaticMarkup(h(ui.ApprovalCard,{approval:card})),/<select disabled=""/);
});

function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}
const accepted=(name,args)=>({data:{proposalId:args.p_proposal_id,status:name==='reject_agent_proposal_v1'?'rejected':'accepted',changed:true},error:null});
async function mount(answer,rpc=accepted){
 const rpcs=[];const original=globalThis.fetch;
 globalThis.fetch=async url=>{
  if(String(url)==='/api/agent/kitchen/status')return json({active:true});
  if(String(url)==='/api/agent/sortiment/status')return json({active:true});
  if(String(url)==='/api/agent/sortiment/chat')return json(answer);
  throw new Error('unexpected '+url);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},
  rpc:(name,args)=>{rpcs.push([name,args]);return Promise.resolve(rpc(name,args,rpcs))}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,'owner',undefined,'products');return null}
 const page=await mountFunction(Harness,{db});
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,rpcs,
  async run(fn){await act(async()=>{fn(ref.session)});await settle();await settle()},
  async until(check){for(let i=0;i<80&&!check();i++)await settle()},
  card(n){return ref.session.messages.find(m=>m.kind==='approval'&&m.approval.title===n)},
  async done(){await page.done();globalThis.fetch=original}};
}

test('delete with products: "Annehmen" waits for the choice, then sends it; "Ablehnen" sends nothing else; "Alle annehmen" names the waiting card',async()=>{
 const tab=tabStorage();
 try{
  const noTarget={...proposals[3],payload:{categoryId:K4}};
  const t=await mount({answer:'Vorbereitet.',proposals:[proposals[0],noTarget,proposals[4]],dropped:[]});
  try{
   await t.run(s=>s.send('K2 heißt Getränke, lösch Alt und Leer',true));
   const del=t.card('Kategorie „Alt“ löschen');
   assert.ok(del,'delete card shown');
   assert.equal(del.approval.categoryChoice.value,undefined);
   await t.run(s=>s.approve(del.id));
   assert.deepEqual(t.rpcs,[],'nothing runs without the choice');
   assert.match(t.ref.session.messages.at(-1).text,/Bitte wähle zuerst in der Karte/);
   const bar=t.ref.session.messages.find(m=>m.kind==='batch');
   await t.run(s=>s.acceptAll(bar.id));
   await t.until(()=>t.rpcs.length>=2&&!t.ref.session.busy);
   assert.deepEqual(t.rpcs.map(r=>r[1].p_proposal_id),[id(1),id(5)],'the others run, the empty delete without a choice');
   assert.ok(!('p_category_choice' in t.rpcs[1][1]));
   assert.match(t.ref.session.messages.at(-1).text,/1 Kategorie wartet auf deine Wahl/);
   await t.run(s=>s.cardChoice(del.id,'nicht-in-der-liste'));
   assert.equal(t.card('Kategorie „Alt“ löschen').approval.categoryChoice.value,undefined,'only offered values');
   await t.run(s=>s.cardChoice(del.id,`move:${K2}`));
   assert.equal(t.card('Kategorie „Alt“ löschen').approval.rows[1].after,'In „Getränke“');
   await t.run(s=>s.approve(del.id));
   assert.deepEqual(t.rpcs.at(-1),['accept_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:id(4),p_category_choice:{products:'move',categoryId:K2}}]);
   assert.equal(t.card('Kategorie „Alt“ löschen').approval.state,'approved');
  }finally{await t.done()}
 }finally{tab.restore()}
 // A fresh tab (the chat of the first one is kept per tab).
 const tab2=tabStorage();
 try{
  const r=await mount({answer:'Vorbereitet.',proposals:[proposals[3]],dropped:[]});
  try{
   await r.run(s=>s.send('Lösch Alt',true));
   const del=r.card('Kategorie „Alt“ löschen');
   await r.run(s=>s.cardChoice(del.id,'archive'));
   await r.run(s=>s.reject(del.id));
   assert.deepEqual(r.rpcs,[['reject_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:id(4)}]],'reject sends no choice');
   assert.equal(r.card('Kategorie „Alt“ löschen').approval.state,'rejected');
  }finally{await r.done()}
 }finally{tab2.restore()}
});

test('a draft answer: menu items as table rows, the category changes as their own cards below it; the delete with products is decided on its card',async()=>{
 const tab=tabStorage();
 try{
  const ayran={id:id(6),kind:'product.create',batchId:BATCH,payload:{name:'Ayran',priceCents:250,taxRate:7,categoryName:'Haupt',isAvailable:true},before:null};
  const t=await mount({answer:'Hier ist der Entwurf.',draft:true,proposals:[ayran,proposals[3],proposals[0]],dropped:[],questions:[]});
  try{
   await t.run(s=>s.send('Neue Karte, und lösch Alt',true));
   const d=t.ref.session.messages.find(m=>m.kind==='draft');
   assert.deepEqual(d.draft.cardIds,[`p-${id(6)}`],'only the menu item is a row');
   const del=t.card('Kategorie „Alt“ löschen');
   assert.ok(del&&t.card('Kategorie „K2“ umbenennen'),'category changes as cards');
   const kinds=t.ref.session.messages.map(m=>m.kind);
   assert.ok(kinds.indexOf('draft')<kinds.indexOf('approval'),'cards below the draft');
   await t.run(s=>s.draftDecide(d.id,null,true));
   await t.until(()=>t.rpcs.length>=1&&!t.ref.session.busy);
   assert.deepEqual(t.rpcs.map(r=>r[1].p_proposal_id),[id(6)],'the draft runs its row only');
   assert.doesNotMatch(t.ref.session.messages.at(-1).text??'',/MwSt/);
   await t.run(s=>s.cardChoice(del.id,'archive'));
   await t.run(s=>s.approve(del.id));
   assert.deepEqual(t.rpcs.at(-1),['accept_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:id(4),p_category_choice:{products:'archive'}}]);
   assert.equal(t.card('Kategorie „Alt“ löschen').approval.state,'approved');
  }finally{await t.done()}
 }finally{tab.restore()}
});

test('a full-menu draft that archives category Alt: the archive stays in the draft after its products; one "Alle annehmen" runs both, the category first is told to wait',async()=>{
 const pizza='d0000000-0000-4000-8000-000000000001';
 const neu={id:id(6),kind:'product.create',batchId:BATCH,payload:{name:'Ayran',priceCents:250,taxRate:7,categoryName:'Haupt',isAvailable:true},before:null};
 const weg={id:id(7),kind:'product.archive',batchId:BATCH,payload:{productIds:[pizza],categoryName:'Alt'},before:{products:[{id:pizza,name:'Alte Pizza'}]}};
 const alt={id:id(8),kind:'category.archive',batchId:BATCH,payload:{categoryId:K4},before:{name:'Alt',isActive:true},categoryName:'Alt',emptiedByBatch:true};
 const answer={answer:'Hier ist der Entwurf.',draft:true,proposals:[neu,weg,proposals[0],alt],dropped:[],questions:[]};
 const rpc=(name,args,rpcs)=>args.p_proposal_id===id(8)&&!rpcs.some(r=>r[1].p_proposal_id===id(7))
  ?{data:null,error:{code:'22023',hint:'category_not_empty',message:'Noch Produkte in der Kategorie: Alte Pizza'}}:accepted(name,args);
 for(const first of [false,true]){
  const tab=tabStorage();
  try{
   const t=await mount(answer,rpc);
   try{
    await t.run(s=>s.send('Neue Karte, archivier die Kategorie Alt',true));
    const d=t.ref.session.messages.find(m=>m.kind==='draft');
    assert.deepEqual(d.draft.cardIds,[`p-${id(6)}`,`p-${id(7)}`,`p-${id(8)}`],'the archive of Alt is a row of the draft');
    assert.ok(t.card('Kategorie „K2“ umbenennen'),'an independent change stays a card');
    assert.equal(t.card('Kategorie „Alt“ archivieren'),undefined);
    if(first){
     await t.run(s=>s.draftItem(d.id,`p-${id(8)}`,true));
     assert.equal(t.ref.session.messages.at(-1).text,'Erst die Produkte im Entwurf annehmen, dann die Kategorie archivieren.');
    }
    await t.run(s=>s.draftDecide(d.id,null,true));
    await t.until(()=>t.rpcs.filter(r=>r[1].p_proposal_id===id(8)).length===(first?2:1)&&!t.ref.session.busy);
    const order=t.rpcs.map(r=>r[1].p_proposal_id).slice(first?1:0);
    assert.deepEqual(order,[id(6),id(7),id(8)],'products first, then the category');
    const items=t.ref.session.messages.find(m=>m.kind==='draft').draft.items;
    assert.equal(items[`p-${id(8)}`].state,'approved');
   }finally{await t.done()}
  }finally{tab.restore()}
 }
});

test('separate cards (no draft): the category archive clicked before its products says to accept the products first',async()=>{
 const pizza='d0000000-0000-4000-8000-000000000001';
 const weg={id:id(7),kind:'product.archive',batchId:BATCH,payload:{productIds:[pizza],categoryName:'Alt'},before:{products:[{id:pizza,name:'Alte Pizza'}]}};
 const alt={id:id(8),kind:'category.archive',batchId:BATCH,payload:{categoryId:K4},before:{name:'Alt',isActive:true},categoryName:'Alt',emptiedByBatch:true};
 const rpc=(name,args,rpcs)=>args.p_proposal_id===id(8)&&!rpcs.some(r=>r[1].p_proposal_id===id(7))
  ?{data:null,error:{code:'22023',hint:'category_not_empty',message:'Noch Produkte in der Kategorie: Alte Pizza'}}:accepted(name,args);
 const tab=tabStorage();
 try{
  const t=await mount({answer:'Vorbereitet.',proposals:[weg,alt],dropped:[]},rpc);
  try{
   await t.run(s=>s.send('Alte Pizza weg und Kategorie Alt archivieren',true));
   assert.equal(t.ref.session.messages.some(m=>m.kind==='draft'),false);
   const card=t.card('Kategorie „Alt“ archivieren');
   await t.run(s=>s.approve(card.id));
   assert.equal(t.ref.session.messages.at(-1).text,'Erst die Produkte annehmen (archivieren oder verschieben), dann die Kategorie.');
  }finally{await t.done()}
 }finally{tab.restore()}
});
