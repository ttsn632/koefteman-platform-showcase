// Usta in Sortiment: allergens from the restaurant's list in the admin (src/sortimentAgentModel.ts, src/useKitchenAgent.ts;
// migration 202611031501). A card per product: the letters before → after with their names, the line of the list, the
// note that the supplier's specifications are binding; a part in brackets is decided on the card and sent as
// p_allergen_choice; "Annehmen" and "Alle annehmen" wait for that decision. jsdom with a mocked Worker and database
// client; no network; made-up allergen data.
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
const ui=await loadModule('../src/ui/AgentMessages.tsx');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001',BATCH='b0000000-0000-4000-8000-000000000003';
const id=n=>`c1000000-0000-4000-8000-00000000000${n}`;
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const classic={id:id(1),kind:'product.allergens',batchId:BATCH,
 payload:{productId:'d1',letters:['A','C','I','J'],uncertain:[],sourceLine:'Köfte Classic: A, C, I, J + Soße nach Wahl',
  legend:{A:'gluten',C:'eggs',I:'celery',J:'mustard'},choice:'Soße nach Wahl'},
 before:{name:'Köfte Classic',declaration:null}};
const orient={id:id(2),kind:'product.allergens',batchId:BATCH,
 payload:{productId:'d2',letters:['A','K'],uncertain:[{letters:['G'],text:'(G, falls mit Joghurt)'}],sourceLine:'Falafel Orient: A, K (G, falls mit Joghurt)',
  legend:{A:'gluten',G:'milk',K:'sesame'}},
 before:{name:'Falafel Orient',declaration:{allergens:['gluten'],additives:['1']}}};

test('model: the card shows the allergens by name with the shop\'s letters before → after, the list\'s letters, the line, the choice and the binding note',()=>{
 const p=sm.parseAgentProposal(classic);
 assert.ok(p,'the kind parses');
 const c=sm.proposalApprovalCard(p,'x');
 assert.equal(c.title,'Allergene „Köfte Classic“ erfassen');
 assert.deepEqual(c.rows,[
  {label:'Allergene',before:'fehlen',after:'Gluten (A), Eier (C), Sellerie (L), Senf (M)'},
  {label:'In der Liste',before:'—',after:'A, C, I, J · gelesen mit Standard-Legende A–N (A = Gluten, C = Eier, I = Sellerie, J = Senf)'},
  {label:'Auswahl',before:'—',after:'Soße nach Wahl: Allergene kommen über die gewählte Option'},
  {label:'Quelle',before:'—',after:'„Köfte Classic: A, C, I, J + Soße nach Wahl“'}]);
 assert.equal(c.categoryChoice,undefined,'nothing to decide');
 assert.match(c.consequences,/^Angaben stammen aus der vom Betrieb gegebenen Liste; verbindlich sind die Spezifikationen der Lieferanten\./);
 assert.match(c.consequences,/im Shop bestellbar; Zusatzstoffe bleiben unverändert \(keine erfasst\)/);
 const o=sm.parseAgentProposal(orient);
 let d=sm.proposalApprovalCard(o,'y');
 assert.equal(d.title,'Allergene „Falafel Orient“ ändern');
 assert.deepEqual(d.rows.slice(0,3),[{label:'Allergene',before:'Gluten (A)',after:'Gluten (A), Sesam (N) (+ offen)'},
  {label:'In der Liste',before:'—',after:'A, K (G) · gelesen mit Standard-Legende A–N (A = Gluten, G = Milch/Laktose, K = Sesam)'},
  {label:'Unsicher',before:'—',after:'(G, falls mit Joghurt) = Milch/Laktose (G) – bitte entscheiden'}]);
 assert.deepEqual(d.categoryChoice,{label:'Gilt die Angabe in Klammern?',options:[{value:'allergens:G',label:'Gilt: mit Milch/Laktose (G)'},{value:'allergens:',label:'Gilt nicht: ohne Milch/Laktose (G)'}]},
  'no default: the person decides');
 assert.match(d.consequences,/Bitte entscheide zuerst, ob die Angabe in Klammern gilt\./);
 assert.match(d.consequences,/Zusatzstoffe bleiben wie sie sind \(1\)/);
 d=sm.proposalApprovalCard(o,'y','allergens:G');
 assert.deepEqual([d.rows[0].after,d.rows[2].after,d.categoryChoice.value],['Gluten (A), Milch/Laktose (G), Sesam (N)','(G, falls mit Joghurt) = Milch/Laktose (G) – gilt','allergens:G']);
 d=sm.proposalApprovalCard(o,'y','allergens:');
 assert.deepEqual([d.rows[0].after,d.rows[2].after],['Gluten (A), Sesam (N)','(G, falls mit Joghurt) = Milch/Laktose (G) – gilt nicht']);
 // The person's own legend (the shop's letters): named as such.
 const own=sm.parseAgentProposal({...classic,payload:{...classic.payload,letters:['A','L'],legend:{A:'gluten',L:'celery'},legendSource:'Legende: A Gluten, L Sellerie'}});
 assert.deepEqual(sm.proposalApprovalCard(own,'z').rows.slice(0,2).map(r=>r.after),['Gluten (A), Sellerie (L)','A, L · gelesen mit deiner Legende (A = Gluten, L = Sellerie)']);
 assert.deepEqual(sm.parseSortimentChat({answer:'Ich lese die Buchstaben nach der Standard-Legende A–N … Stimmt das?',proposals:[],replies:['Ja, Standard-Legende',7]}).replies,['Ja, Standard-Legende'],'the one-click answer');
 assert.deepEqual(sm.parseSortimentChat({answer:'x',proposals:[]}).replies,[]);
 assert.deepEqual(sm.allergenChoiceArg('allergens:G'),{include:['G']});
 assert.deepEqual(sm.allergenChoiceArg('allergens:'),{include:[]});
 assert.equal(sm.allergenChoiceArg('archive'),null);
 assert.equal(sm.categoryChoiceArg('allergens:G'),null,'never sent as a category choice');
 const two=sm.allergenChoiceOptions({...o,payload:{...o.payload,legend:{...o.payload.legend,L:'sulphites'},uncertain:[{letters:['G'],text:'(G möglich)'},{letters:['K','L'],text:'(K, L je nach Brot)'}]}});
 assert.equal(two.length,8,'every combination of up to three letters');
 assert.equal(sm.ownCard(o),true,'always its own card');
 assert.match(sm.proposalError({hint:'allergens_open'}),/ob die Angabe in Klammern gilt/);
 assert.match(sm.SORTIMENT_AGENT_FOOTER,/Allergene nur aus deiner Liste/);
 const html=renderToStaticMarkup(h(ui.ApprovalCard,{approval:sm.proposalApprovalCard(o,'y'),onApprove(){},onReject(){},onChoice(){}}));
 assert.match(html,/Gilt die Angabe in Klammern\?/);
 assert.match(html,/<option value="allergens:G">Gilt: mit Milch\/Laktose \(G\)<\/option>/);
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

test('"Annehmen" and "Alle annehmen" wait for the decision on the brackets; then it goes along as p_allergen_choice',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({answer:'Ich habe deine Liste zugeordnet.\n\n2 von 2 Produkten übernommen – vollständig.',proposals:[classic,orient],dropped:[]});
  try{
   await t.run(s=>s.send('Köfte Classic: A, C, I, J + Soße nach Wahl\nFalafel Orient: A, K (G, falls mit Joghurt)',true));
   const card=t.card('Allergene „Falafel Orient“ ändern');
   assert.ok(card&&t.card('Allergene „Köfte Classic“ erfassen'),'a card per product');
   await t.run(s=>s.approve(card.id));
   assert.deepEqual(t.rpcs,[],'nothing runs before the decision');
   assert.match(t.ref.session.messages.at(-1).text,/Bitte entscheide zuerst in der Karte, ob die Angabe in Klammern gilt/);
   const bar=t.ref.session.messages.find(m=>m.kind==='batch');
   await t.run(s=>s.acceptAll(bar.id));
   await t.until(()=>t.rpcs.length>=1&&!t.ref.session.busy);
   assert.deepEqual(t.rpcs,[['accept_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:id(1)}]],'"Alle annehmen" runs the plain card only');
   assert.match(t.ref.session.messages.at(-1).text,/1 Produkt wartet auf deine Entscheidung in der Karte, ob die Allergen-Angabe in Klammern gilt\./);
   await t.run(s=>s.cardChoice(card.id,'allergens:H'));
   assert.equal(t.card('Allergene „Falafel Orient“ ändern').approval.categoryChoice.value,undefined,'only offered values');
   await t.run(s=>s.cardChoice(card.id,'allergens:G'));
   await t.run(s=>s.approve(card.id));
   assert.deepEqual(t.rpcs.at(-1),['accept_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:id(2),p_allergen_choice:{include:['G']}}]);
   assert.equal(t.card('Allergene „Falafel Orient“ ändern').approval.state,'approved');
  }finally{await t.done()}
 }finally{tab.restore()}
});

test('the question about the default legend comes with the one-click answer "Ja, Standard-Legende" in the chat',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({answer:'Ich habe deine Liste gelesen.\n\nIch lese die Buchstaben nach der Standard-Legende A–N: A = Gluten, … Stimmt das?',proposals:[],dropped:[],replies:['Ja, Standard-Legende']});
  try{
   await t.run(s=>s.send('Köfte Classic: A, C, I, J',true));
   const last=t.ref.session.messages.at(-1);
   assert.deepEqual([last.kind,last.replies],['agent',['Ja, Standard-Legende']]);
   assert.equal(t.ref.session.messages.some(m=>m.kind==='approval'),false,'no card before the answer');
   const html=renderToStaticMarkup(h(ui.AgentMessageView,{message:last,onReply(){}}));
   assert.match(html,/<button[^>]*>Ja, Standard-Legende<\/button>/);
  }finally{await t.done()}
 }finally{tab.restore()}
});

