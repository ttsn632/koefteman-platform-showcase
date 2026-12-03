// Usta in Sortiment: a changed purchase price (EK) in the admin (src/sortimentAgentModel.ts, src/useKitchenAgent.ts,
// src/ProductCatalog.tsx; migration 202611032401). The database files the proposal "EK von X auf Y → neuer Preis Z
// (bisher W)"; the chat of Sortiment loads the open ones when Usta is live (also when the chat was closed at the change)
// and after the product form saved, shows each once as a card with the calculation, accepts and rejects it like every
// proposal and closes a card whose proposal a newer EK replaced. jsdom with a mocked Worker and database client; no
// network; made-up prices.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,srcModule} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const sm=await srcModule('sortimentAgentModel.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001';
const id=n=>`c2000000-0000-4000-8000-00000000000${n}`,batch=n=>`b2000000-0000-4000-8000-00000000000${n}`;
const LINE='EK brutto 2,46 € × 3 = 7,38 € + 7 % = 7,90 € → 7,90 €';
// A row of agent_proposals as the database writes it (usta_cost_price_check).
const row=(n,over={})=>({id:id(n),kind:'product.update',batch_id:batch(n),
 payload:{productId:'d1',changes:{priceCents:790},costChange:{fromCents:200,toCents:230,fromGrossCents:214,toGrossCents:246,taxRate:7,factor:3,feePercent:7,
  text:'EK von 2,14 € auf 2,46 € → neuer Preis 7,90 € (bisher 7,50 €)',calculation:LINE}},
 before:{priceCents:750,name:'Köfte'},...over});
const cola=row(2,{payload:{productId:'d2',changes:{priceCents:450},costChange:{toCents:150,toGrossCents:179,taxRate:19,factor:2.5,feePercent:0,
 calculation:'EK brutto 1,79 € × 2,5 = 4,48 € → 4,50 €'}},before:{priceCents:300,name:'Cola'}});

test('model: the card says "EK von X auf Y → neuer Preis Z (bisher W)", shows price and EK gross/net and the calculation',()=>{
 const [p]=sm.costChangeProposals([row(1)]);
 assert.ok(p,'parses');
 assert.deepEqual([p.id,p.batchId,p.calculation],[id(1),batch(1),LINE]);
 assert.equal(sm.costChangeText(p),'EK von 2,14 € auf 2,46 € → neuer Preis 7,90 € (bisher 7,50 €)');
 const c=sm.proposalApprovalCard(p,'x');
 assert.equal(c.title,'„Köfte“: EK von 2,14 € auf 2,46 € → neuer Preis 7,90 € (bisher 7,50 €)');
 assert.deepEqual(c.rows,[{label:'Preis',before:'7,50 €',after:'7,90 €'},{label:'EK brutto / netto',before:'2,14 € / 2,00 €',after:'2,46 € / 2,30 €'}]);
 assert.equal(c.calculation,LINE);
 assert.equal(c.risk,'mittel');
 assert.match(c.consequences,/^Der Einkaufspreis hat sich geändert\. Preis nach deiner Preisformel \(Sortiment → Kalkulation\), bitte prüfen\. Der Preis bleibt, bis du annimmst/);
 assert.match(c.consequences,/Ausgeführt wird erst mit deinem Klick/);
 const [first]=sm.costChangeProposals([cola]);
 assert.equal(sm.proposalApprovalCard(first,'y').title,'„Cola“: EK neu 1,79 € → neuer Preis 4,50 € (bisher 3,00 €)','a first EK');
 assert.deepEqual(sm.proposalApprovalCard(first,'y').rows[1],{label:'EK brutto / netto',before:'—',after:'1,79 € / 1,50 €'});
 // Only EK proposals with a price: anything else the read might return is left out.
 assert.deepEqual(sm.costChangeProposals([{...row(3),payload:{productId:'d1',changes:{priceCents:790}}},{...row(4),kind:'product.listing'},
  {...row(5),payload:{...row(5).payload,changes:{}}},'x',null]),[]);
 // A replaced proposal says so on "Annehmen".
 assert.deepEqual(sm.proposalOutcome({status:'stale',changed:false,result:{reason:'cost_changed'}},'product.update'),
  {state:'rejected',label:'Nicht mehr aktuell',changed:false,note:'Der Einkaufspreis hat sich seitdem wieder geändert. Es wurde nichts geändert; weicht der Preis ab, kommt ein neuer Vorschlag.'});
});

function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}
// The database client: the read of agent_proposals (recorded as its filters) and the RPCs.
async function mount(state,{sortiment=true,role='owner'}={}){
 const rpcs=[],reads=[];const original=globalThis.fetch;
 globalThis.fetch=async url=>{
  const body=String(url)==='/api/agent/sortiment/status'?{active:sortiment}:String(url)==='/api/agent/kitchen/status'?{active:true}:null;
  if(!body)throw new Error('unexpected '+url);
  return new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
 };
 const from=table=>{
  const q={table,filters:[]};
  const chain={select(c){q.select=c;return chain},eq(k,v){q.filters.push(['eq',k,v]);return chain},not(k,o,v){q.filters.push(['not',k,o,v]);return chain},
   gt(k){q.filters.push(['gt',k]);return chain},order(k){q.order=k;return chain},limit(n){q.limit=n;reads.push(q);return Promise.resolve({data:state.rows,error:null})}};
  return chain;
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},from,
  rpc:(name,args)=>{rpcs.push([name,args]);return Promise.resolve({data:{proposalId:args.p_proposal_id,status:name==='reject_agent_proposal_v1'?'rejected':'accepted',changed:true},error:null})}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,role,undefined,'products');return null}
 const page=await mountFunction(Harness,{db});
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,rpcs,reads,settle,
  async run(fn){await act(async()=>{fn(ref.session)});await settle();await settle()},
  cards(){return ref.session.messages.filter(m=>m.kind==='approval')},
  async done(){await page.done();globalThis.fetch=original}};
}

test('the chat of Sortiment loads the open EK proposals as cards, once; accept and reject as every proposal',async()=>{
 const tab=tabStorage();
 try{
  const state={rows:[row(1),cola]};
  const t=await mount(state);
  try{
   assert.equal(t.reads.length,1,'read once Usta is live');
   assert.deepEqual(t.reads[0].filters,[['eq','tenant_id',TENANT],['eq','status','proposed'],['eq','kind','product.update'],['not','payload->costChange','is',null],['gt','expires_at']]);
   assert.equal(t.reads[0].select,'id, kind, batch_id, payload, before');
   const msgs=t.ref.session.messages;
   assert.equal(msgs[0].text,'Bei 2 Produkten hat sich der Einkaufspreis geändert. Nach deiner Preisformel passen die Preise nicht mehr, hier meine Vorschläge:');
   assert.deepEqual(t.cards().map(c=>c.approval.title),['„Köfte“: EK von 2,14 € auf 2,46 € → neuer Preis 7,90 € (bisher 7,50 €)','„Cola“: EK neu 1,79 € → neuer Preis 4,50 € (bisher 3,00 €)']);
   assert.ok(msgs.some(m=>m.kind==='batch'),'"Alle annehmen" under several');
   // The product form saved: read again; the same proposals are not shown twice.
   await act(async()=>{window.dispatchEvent(new window.Event(sm.COST_PROPOSALS_CHECK))});await t.settle();
   assert.equal(t.reads.length,2);
   assert.equal(t.cards().length,2,'no duplicates');
   await t.run(s=>s.approve(t.cards()[0].id));
   assert.deepEqual(t.rpcs,[['accept_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:id(1)}]]);
   assert.equal(t.cards()[0].approval.state,'approved');
   await t.run(s=>s.reject(t.cards()[1].id));
   assert.deepEqual(t.rpcs.at(-1),['reject_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:id(2)}]);
   // A newer EK replaced a proposal: its card closes, the new one comes with its own line.
   state.rows=[row(6,{payload:{...row(6).payload,changes:{priceCents:990},costChange:{...row(6).payload.costChange,fromGrossCents:246,fromCents:230,toGrossCents:278,toCents:260}}})];
   await act(async()=>{window.dispatchEvent(new window.Event(sm.COST_PROPOSALS_CHECK))});await t.settle();
   assert.equal(t.cards().at(-1).approval.title,'„Köfte“: EK von 2,46 € auf 2,78 € → neuer Preis 9,90 € (bisher 7,50 €)');
   assert.equal(t.ref.session.messages.filter(m=>m.kind==='agent').at(-1).text,'Der Einkaufspreis eines Produkts hat sich geändert. Nach deiner Preisformel passt der Preis nicht mehr, hier mein Vorschlag:');
   state.rows=[];
   await act(async()=>{window.dispatchEvent(new window.Event(sm.COST_PROPOSALS_CHECK))});await t.settle();
   const replaced=t.cards().at(-1).approval;
   assert.deepEqual([replaced.state,replaced.rejectedLabel],['rejected','Nicht mehr offen'],'closed when no longer open');
   assert.deepEqual([t.cards()[0].approval.state,t.cards()[1].approval.state],['approved','rejected'],'decided cards stay as they are');
  }finally{await t.done()}
 }finally{tab.restore()}
});

test('nothing is read when Usta in Sortiment is not live for the person',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({rows:[row(1)]},{sortiment:false});
  try{
   assert.equal(t.reads.length,0);
   assert.equal(t.cards().length,0);
  }finally{await t.done()}
  const staff=await mount({rows:[row(1)]},{role:'staff'});
  try{assert.equal(staff.reads.length,0,'staff: no Sortiment chat')}finally{await staff.done()}
 }finally{tab.restore()}
});
