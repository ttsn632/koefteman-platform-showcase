// Usta's chats per area and Usta in Sortiment (src/useKitchenAgent.ts, src/sortimentAgentModel.ts, src/AdminShell.tsx,
// src/ui/AgentPanel.tsx) in jsdom with a mocked Worker and database client. Owner's word of 02.11.2026: "der chat in
// sortiment soll nicht wieder erscheinen wenn ich auf übersicht gehe. jeder chat soll in seinem bereich gespeichert
// werden": every page keeps its own chat (sessionStorage per person, restaurant and area), new orders go into the chats
// of Bestellungen and Übersicht only, signing out removes every chat. In Sortiment (owner/admin, released by the Worker)
// questions go to /api/agent/sortiment/chat; each stored proposal is a card that runs only on "Annehmen"
// (accept_agent_proposal_v1 under the person's own client), "Ablehnen" is reject_agent_proposal_v1, "Alle annehmen" runs
// new categories first, "Darüber chatten" fills the composer. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,mountShell,srcModule} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const model=await srcModule('kitchenAgentModel.ts');
const sm=await srcModule('sortimentAgentModel.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001';
const ORDER='0f000000-0000-4000-8000-000000000003',BATCH='b0000000-0000-4000-8000-000000000001';
const P_CAT='c0000000-0000-4000-8000-000000000001',P_COLA='c0000000-0000-4000-8000-000000000002',P_PRICE='c0000000-0000-4000-8000-000000000003';
const KOEFTE='d0000000-0000-4000-8000-000000000001';
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const stored=[
 {id:P_CAT,kind:'category.create',batchId:BATCH,payload:{name:'Getränke'},before:null,status:'proposed'},
 {id:P_COLA,kind:'product.create',batchId:BATCH,payload:{name:'Cola',priceCents:250,taxRate:19,categoryName:'Getränke',isAvailable:true},before:null,status:'proposed'},
 {id:P_PRICE,kind:'product.update',batchId:BATCH,payload:{productId:KOEFTE,changes:{priceCents:1350}},before:{name:'Köfte Teller',priceCents:1200},status:'proposed'},
];

function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {data,restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}

async function mount({view='products',role='owner',kitchen={active:true},sortiment={active:true},incoming,
 chat=()=>json({answer:'Ich habe drei Vorschläge vorbereitet.',proposals:stored,dropped:[]}),
 rpc=async(name,args)=>({data:{proposalId:args.p_proposal_id,status:name==='reject_agent_proposal_v1'?'rejected':'accepted',changed:true},error:null})}={}){
 const requests=[],rpcs=[],events=[];const original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  const body=init.body?JSON.parse(init.body):null;requests.push({url:String(url),auth:init.headers?.authorization,body});
  if(String(url)==='/api/agent/kitchen/status')return json(kitchen);
  if(String(url)==='/api/agent/sortiment/status')return json(sortiment);
  if(String(url)==='/api/agent/sortiment/chat')return chat(body);
  if(String(url)==='/api/agent/kitchen/chat')return json({answer:'Keine neuen Bestellungen.',proposals:[]});
  if(String(url)==='/api/hellocash/receipts/run')return json({});
  throw new Error('unexpected '+url);
 };
 const onCatalog=()=>events.push('catalog');
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:PERSON}}}})},
  rpc:(name,args)=>{rpcs.push([name,args]);if(name==='kitchen_agent_orders_v1')return Promise.resolve({data:{orders:[{id:ORDER,orderNumber:512,status:'new',channel:'online',orderType:'pickup',
   createdAt:'2026-11-02T12:00:00+00:00',paymentMethod:'cash',paymentStatus:'pending',totalCents:1200,items:[{name:'Köfte Teller',quantity:1}]}]},error:null});return rpc(name,args)}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,props.role,props.incoming,props.view);return null}
 const page=await mountFunction(Harness,{db,role,view,incoming});
 // The page's window exists once mounted: the catalog listens there (ProductCatalog.tsx).
 const win=globalThis.window;win.addEventListener(sm.CATALOG_CHANGED,onCatalog);
 const settle=async()=>{for(let i=0;i<4;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,requests,rpcs,events,
  async go(next){await page.rerender(next);await settle()},
  async run(fn){await act(async()=>{fn(ref.session)});await settle();await settle()},
  async until(check){for(let i=0;i<50&&!check();i++)await settle()},
  async done(){win.removeEventListener(sm.CATALOG_CHANGED,onCatalog);await page.done();globalThis.fetch=original}};
}

test('each page keeps its own chat: a Sortiment question does not show on Übersicht, and comes back on Sortiment and after a reload',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({view:'products'});
  try{
   assert.equal(t.ref.session.agent,'sortiment');
   await t.run(s=>s.send('Lege Getränke mit Cola an',true));
   assert.equal(t.ref.session.messages[0].text,'Lege Getränke mit Cola an');
   await t.go({view:'overview'});
   assert.equal(t.ref.session.agent,'orders');
   assert.deepEqual(t.ref.session.messages,[],'Übersicht has its own (empty) chat');
   await t.run(s=>s.send('Wie läuft der Tag?',true));
   await t.go({view:'products'});
   assert.equal(t.ref.session.messages[0].text,'Lege Getränke mit Cola an','Sortiment keeps its chat');
   assert.ok(!t.ref.session.messages.some(m=>m.text==='Wie läuft der Tag?'));
  }finally{await t.done()}
  assert.deepEqual([...tab.data.keys()].sort(),[model.kitchenChatKey(PERSON,TENANT,'overview'),model.kitchenChatKey(PERSON,TENANT,'products')].sort());
  const again=await mount({view:'overview'});
  try{
   assert.deepEqual(again.ref.session.messages.filter(m=>m.kind==='user').map(m=>m.text),['Wie läuft der Tag?']);
   await again.go({view:'products'});
   const card=again.ref.session.messages.find(m=>m.kind==='approval');
   assert.equal(card.approval.title,'Kategorie „Getränke“ anlegen','the cards come back with the reload');
   await again.run(s=>s.approve(card.id));
   assert.deepEqual(again.rpcs,[['accept_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:P_CAT}]],'and can still be accepted');
  }finally{await again.done()}
  model.clearKitchenChats();
  assert.deepEqual([...tab.data.keys()],[],'signing out / switching the restaurant removes every area\'s chat');
 }finally{tab.restore()}
});

test('a new order\'s card goes into the chats of Bestellungen and Übersicht, not into Sortiment; accepted in one, settled in both',async()=>{
 const tab=tabStorage();
 try{
  const t=await mount({view:'products',incoming:{loaded:true,orders:[{id:ORDER,order_number:512}]},
   rpc:async name=>name==='accept_order_v1'?{data:{orderId:ORDER,orderNumber:512,status:'confirmed',changed:true},error:null}:{data:null,error:null}});
  try{
   assert.deepEqual(t.ref.session.messages,[],'no order card in Sortiment');
   await t.go({view:'orders'});
   const card=t.ref.session.messages.find(m=>m.kind==='order');
   assert.equal(card.order.title,'Nr. 512 · Abholung');
   await t.go({view:'overview'});
   assert.equal(t.ref.session.messages.filter(m=>m.kind==='order').length,1,'the same order in Übersicht');
   await t.run(s=>s.acceptOrder(t.ref.session.messages.find(m=>m.kind==='order').id));
   assert.equal(t.rpcs.filter(r=>r[0]==='accept_order_v1').length,1);
   assert.equal(t.ref.session.messages.find(m=>m.kind==='order').order.state,'accepted');
   await t.go({view:'orders'});
   assert.equal(t.ref.session.messages.find(m=>m.kind==='order').order.state,'accepted','its card in Bestellungen follows');
  }finally{await t.done()}
 }finally{tab.restore()}
});

test('Sortiment: owner/admin only; the question goes to the Sortiment endpoint; cards run only on the click; outcomes and refusals in German',async()=>{
 const tab=tabStorage();
 try{
 const kitchenRole=await mount({role:'kitchen'});
 try{
  assert.ok(!kitchenRole.requests.some(r=>r.url==='/api/agent/sortiment/status'),'the kitchen never asks for Sortiment');
  assert.equal(kitchenRole.ref.session.agent,'orders','in Sortiment the kitchen keeps Usta for the orders');
 }finally{await kitchenRole.done()}
 const off=await mount({sortiment:{active:false,reason:'role_not_released'}});
 try{assert.equal(off.ref.session.agent,'orders')}finally{await off.done()}

 let outcome={status:'stale',changed:false,result:{reason:'changed_since'}};
 const t=await mount({rpc:async(name,args)=>name==='accept_agent_proposal_v1'&&args.p_proposal_id===P_PRICE?{data:outcome,error:null}
  :name==='accept_agent_proposal_v1'&&args.p_proposal_id===P_COLA?{data:null,error:{code:'22023',hint:'category_pending',message:'x'}}
  :{data:{status:name==='reject_agent_proposal_v1'?'rejected':'accepted',changed:true},error:null}});
 try{
  const status=t.requests.find(r=>r.url==='/api/agent/sortiment/status');
  assert.equal(status.auth,'Bearer person-jwt');
  await t.run(s=>s.send('Neue Getränke und Köfte Teller 13,50',true));
  const chat=t.requests.find(r=>r.url==='/api/agent/sortiment/chat');
  assert.deepEqual(chat.body,{tenantId:TENANT,source:'ai',question:'Neue Getränke und Köfte Teller 13,50',history:[],stream:true});
  assert.deepEqual(t.ref.session.messages.map(m=>m.kind),['user','agent','approval','approval','approval','batch']);
  const [cat,cola,price]=t.ref.session.messages.filter(m=>m.kind==='approval');
  assert.deepEqual(cola.approval.rows.map(r=>[r.label,r.after]),[['Preis','2,50 €'],['MwSt.','19 %'],['Kategorie','Getränke'],['Im Shop','Ja']]);
  assert.deepEqual(price.approval.rows,[{label:'Preis',before:'12,00 €',after:'13,50 €'}]);
  assert.equal(price.approval.discuss,true);
  assert.deepEqual(t.rpcs,[],'nothing runs before the click');
  await t.run(s=>s.approve(cola.id));
  assert.match(t.ref.session.messages.at(-1).text,/zuerst die neue Kategorie/,'refusal in German, card stays open');
  assert.equal(t.ref.session.messages.find(m=>m.id===cola.id).approval.state,'pending');
  await t.run(s=>s.approve(price.id));
  const stale=t.ref.session.messages.find(m=>m.id===price.id).approval;
  assert.equal(stale.state,'rejected');assert.equal(stale.rejectedLabel,'Nicht mehr aktuell');assert.match(stale.rejectedNote,/von Hand geändert/);
  assert.deepEqual(t.events,[],'nothing changed: the catalog does not reload');
  await t.run(s=>s.reject(cat.id));
  assert.deepEqual(t.rpcs.at(-1),['reject_agent_proposal_v1',{p_tenant_id:TENANT,p_proposal_id:P_CAT}]);
  assert.equal(t.ref.session.messages.find(m=>m.id===cat.id).approval.state,'rejected');
  const calls=t.rpcs.length;
  await t.run(s=>s.approve(cat.id));
  assert.equal(t.rpcs.length,calls,'a decided card does not run again');
 }finally{await t.done()}
 }finally{tab.restore()}
});

test('"Alle annehmen": the open cards of the answer, new categories first, each its own call; the catalog reloads',async()=>{
 const tab=tabStorage();
 try{
 const t=await mount({chat:()=>json({answer:'Drei Vorschläge.',proposals:[stored[1],stored[2],stored[0]],dropped:[]})});
 try{
  await t.run(s=>s.send('Getränke',true));
  const bar=t.ref.session.messages.find(m=>m.kind==='batch');
  assert.equal(bar.batch.title,'3 Vorschläge von Usta');
  await t.run(s=>s.acceptAll(bar.id));
  await t.until(()=>t.rpcs.length>=3&&!t.ref.session.busy);
  assert.deepEqual(t.rpcs.map(r=>r[1].p_proposal_id),[P_CAT,P_COLA,P_PRICE],'category first');
  assert.ok(t.rpcs.every(r=>r[0]==='accept_agent_proposal_v1'));
  assert.ok(t.ref.session.messages.filter(m=>m.kind==='approval').every(m=>m.approval.state==='approved'));
  assert.ok(t.events.length>=1,'the catalog is told to reload');
  await t.run(s=>s.acceptAll(bar.id));
  assert.equal(t.rpcs.length,3,'nothing open: nothing runs');
 }finally{await t.done()}
 }finally{tab.restore()}
});

test('what was not stored is part of the answer: how many, which and why; a description left out is named too',async()=>{
 const tab=tabStorage();
 try{
 const t=await mount({chat:()=>json({answer:'Ich habe 4 Produkte vorbereitet.',proposals:[stored[1]],dropped:[
  {item:'Ayran',reason:'product_exists'},{item:'Wasser',reason:'unknown_category'},{item:'Vegane Suppe',reason:'claim'},
  {item:'Cola',reason:'claim',field:'description'}]})});
 try{
  await t.run(s=>s.send('Cola, Ayran, Wasser und vegane Suppe',true));
  const answer=t.ref.session.messages.find(m=>m.kind==='agent').text;
  assert.equal(answer,['Ich habe 4 Produkte vorbereitet.','',
   '3 Vorschläge wurden nicht übernommen:','– „Ayran“: gibt es schon','– „Wasser“: Kategorie unbekannt',
   '– „Vegane Suppe“: Gesundheits-/Allergenangabe nicht übernommen – bitte selbst eintragen',
   'Beschreibung nicht übernommen:','– „Cola“: Gesundheits-/Allergenangabe nicht übernommen – bitte selbst eintragen'].join('\n'));
  assert.equal(t.ref.session.messages.filter(m=>m.kind==='approval').length,1);
 }finally{await t.done()}
 const none=await mount({chat:()=>json({answer:'Ich habe 2 Produkte vorbereitet.',proposals:[],dropped:[{item:'Ayran',reason:'product_exists'},{item:'',reason:'duplicate'}]})});
 try{
  await none.run(s=>s.send('Ayran zweimal',true));
  assert.match(none.ref.session.messages.findLast(m=>m.kind==='agent').text,/\n\n2 Vorschläge wurden nicht übernommen:\n– „Ayran“: gibt es schon\n– doppelt$/,'all dropped: no card, but said');
  assert.equal(none.ref.session.messages.at(-1).kind,'agent','no card after it');
 }finally{await none.done()}
 }finally{tab.restore()}
});

test('in the panel: Usta in Sortiment with its texts, no page chip; Annehmen / Ablehnen / Darüber chatten; the bar "Alle annehmen"',async()=>{
 const text=el=>el?.textContent.replace(/\s+/g,' ').trim();
 const calls={approve:[],reject:[],acceptAll:[]};
 const p=sm.parseAgentProposal(stored[2]);
 const card=sm.proposalApprovalCard(p,'p-'+P_PRICE);
 const card2=sm.proposalApprovalCard(sm.parseAgentProposal(stored[0]),'p-'+P_CAT);
 const messages=[{kind:'agent',id:'a1',text:'Zwei Vorschläge.'},{kind:'approval',id:card2.id,approval:card2},{kind:'approval',id:card.id,approval:card},
  {kind:'batch',id:'batch-1',batch:{title:sm.batchTitle(2),cardIds:[card2.id,card.id]}}];
 const agentSession={active:true,agent:'sortiment',views:sm.SORTIMENT_AGENT_VIEWS,messages,busy:false,send:()=>{},approve:id=>calls.approve.push(id),
  reject:id=>calls.reject.push(id),acceptOrder:()=>{},acceptAll:id=>calls.acceptAll.push(id),rejectAll:()=>{},reset:()=>{}};
 const page=await mountShell({openAgent:true,current:'products',role:'owner',allowed:['overview','orders','products'],agentSession});
 try{
  assert.equal(text(page.$('.agent-status')),sm.SORTIMENT_AGENT_STATUS);
  assert.equal(page.$('.agent-ctx'),null,'no "Sieht: …" chip');
  assert.deepEqual(page.$$('.agent-prompt').map(text),sm.SORTIMENT_AGENT_PROMPTS);
  assert.equal(text(page.$('.agent-legal')),sm.SORTIMENT_AGENT_FOOTER);
  const group=page.$(`[aria-label="Freigabe nötig: ${card.title}"]`);
  assert.deepEqual([...group.querySelectorAll('.approval-buttons button')].map(text),['Annehmen','Ablehnen','Darüber chatten']);
  await page.click([...group.querySelectorAll('button')].find(b=>text(b)==='Annehmen'));
  assert.deepEqual(calls.approve,[card.id]);
  await page.click([...group.querySelectorAll('button')].find(b=>text(b)==='Ablehnen'));
  assert.deepEqual(calls.reject,[card.id]);
  await page.click([...group.querySelectorAll('button')].find(b=>text(b)==='Darüber chatten'));
  await act(()=>new Promise(r=>setTimeout(r,0)));
  assert.equal(page.$('.agent-composer textarea').value,'Zu „„Köfte Teller“ ändern“: ');
  assert.match(text(page.$('.agent-batch')),/2 Vorschläge von Usta.*2 offen/);
  await page.click(page.button('Alle annehmen'));
  assert.deepEqual(calls.acceptAll,['batch-1']);
 }finally{await page.done()}
});

test('model: proposals parsed strictly; cards for every kind; outcome and refusal texts; categories first',()=>{
 assert.equal(sm.parseAgentProposal({...stored[0],id:'nope'}),null);
 assert.equal(sm.parseAgentProposal({...stored[0],kind:'product.archive'})?.kind,'product.archive','archive since S2 (never delete)');
 assert.equal(sm.parseAgentProposal({...stored[0],kind:'product.delete'}),null);
 assert.equal(sm.parseSortimentChat({answer:'',proposals:[]}),null);
 const listing=sm.proposalApprovalCard(sm.parseAgentProposal({id:P_PRICE,kind:'product.listing',batchId:BATCH,payload:{productId:KOEFTE,isAvailable:false},before:{name:'Ayran',isAvailable:true}}),'x');
 assert.equal(listing.title,'„Ayran“ aus dem Shop nehmen');assert.match(listing.consequences,/nichts wird gelöscht/);
 assert.match(sm.proposalApprovalCard(sm.parseAgentProposal(stored[1]),'y').consequences,/Allergene und Zusatzstoffe trägst du danach im Produkt ein/);
 assert.deepEqual(sm.proposalOutcome({status:'accepted',changed:true}),{state:'approved',changed:true});
 assert.equal(sm.proposalOutcome({status:'expired'}).label,'Abgelaufen');
 assert.match(sm.proposalError({hint:'agent_off'}),/nicht mehr eingeschaltet/);
 assert.match(sm.proposalError({code:'P0001',message:'Ein Menü ohne Bestandteile kann nicht in den Shop.'}),/^Nicht übernommen: Ein Menü/);
 assert.deepEqual(sm.acceptOrder([{kind:'product.create'},{kind:'category.create'}]).map(p=>p.kind),['category.create','product.create']);
});

test('a credential typed into Usta is never kept: the chat and the tab storage hold "[Zugangsdaten entfernt]", the next question\'s history too',async()=>{
 const tab=tabStorage();
 const key='sk_live_51HxyzFAKEFAKEFAKE0000';
 try{
  const t=await mount({view:'products',chat:()=>json({answer:'Bitte keine Zugangsdaten in den Chat schreiben. So trägst du sie selbst sicher ein:',guide:'payment_providers',proposals:[],dropped:[]})});
  try{
   await t.run(s=>s.send(`Hier ist mein Stripe API-Key: ${key}`,true));
   assert.equal(t.ref.session.messages[0].text,'[Zugangsdaten entfernt]');
   assert.ok(t.ref.session.messages.some(m=>m.kind==='guide'&&m.guide==='payment_providers'));
   assert.ok(![...tab.data.values()].some(v=>v.includes(key)),'not in the tab storage');
   await t.run(s=>s.send('Bilder von https://example.com/images/menu/doener-teller-2026.jpg, dazu das Familien-Sparmenue-4-Personen',true));
   assert.ok(t.ref.session.messages.some(m=>m.kind==='user'&&m.text.startsWith('Bilder von https://example.com/')),'an ordinary message is kept as typed');
   const menu='Secret Sauce Burger 9,90\nPommes 3,50\n'+'Linsensuppe 5,50\n'.repeat(20)+'Kartenzahlung und PayPal möglich';
   await t.run(s=>s.send(menu,true));
   assert.ok(t.ref.session.messages.some(m=>m.kind==='user'&&m.text===menu),'a long menu is kept as typed');
   await t.run(s=>s.send('Und jetzt?',true));
   const last=t.requests.filter(r=>r.url==='/api/agent/sortiment/chat').at(-1);
   assert.ok(!JSON.stringify(last.body.history).includes(key),'not in the history sent along');
  }finally{await t.done()}
 }finally{tab.restore()}
});
