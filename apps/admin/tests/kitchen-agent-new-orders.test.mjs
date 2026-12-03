// New orders in Usta's chat (src/kitchenAgentModel.ts, src/useKitchenAgent.ts, src/ui/AgentMessages.tsx, src/AdminShell.tsx;
// owner's word 02.11.2026: "in seinem chat soll auch die neueste bestellung auftauchen. so bei v2 artefakt"): a new order
// the admin's alarm reports appears by itself as a card, read through the agent's read model by number under the
// person's login, without a model call; the card shows number, type, channel, Berlin time, items and counts, total and
// payment and never a guest's name, phone, e-mail, address or note; "Annehmen" is accept_order_v1 with source ai under the
// person; "Öffnen" opens the order; each order once per chat (also across a reload); a card whose order is accepted
// elsewhere shrinks. Mocked database client; jsdom; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,mountShell,srcModule} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const m=await srcModule('kitchenAgentModel.ts');
const text=el=>el?.textContent.replace(/\s+/g,' ').trim();

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',PERSON='11111111-0000-4000-8000-000000000001';
const A='0f000000-0000-4000-8000-00000000000a',B='0f000000-0000-4000-8000-00000000000b';
// Rows as kitchen_agent_orders_v1 answers them, plus fields that must never reach a card even if a read returned them.
const leak={customerName:'Erika Mustermann',customer_name:'Erika Mustermann',customerPhone:'+49 170 2223334',customerEmail:'erika@example.invalid',
 deliveryAddress:{address_line1:'Teststraße 7',city:'Berlin'},notes:'Allergie: Nüsse, bitte bei Mustermann klingeln'};
const row=(over={})=>({id:A,orderNumber:512,channel:'online',orderType:'pickup',status:'new',paymentMethod:'cash',paymentStatus:'pending',subtotalCents:2400,
 deliveryFeeCents:0,discountCents:0,totalCents:2400,createdAt:'2026-11-02T13:05:42.123456+00:00',updatedAt:'2026-11-02T13:05:42+00:00',estimatedReadyAt:null,
 paymentExpiredAt:null,items:[{name:'Köfte Teller',quantity:2},{name:'Freie Position',quantity:1}],receiptsVisible:true,receipts:[],printJobs:[],...leak,...over});
const PII=/erika|mustermann|2223334|example\.invalid|teststraße|berlin|nüsse|klingeln|customer|phone|email|address|notes/i;
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

test('the card of a new order: number, type, channel, Berlin time, items with counts, total and payment; nothing personal',()=>{
 const [order]=m.newOrdersFromRead({role:'kitchen',orders:[row(),row({id:B,orderNumber:513,status:'confirmed'})]});
 assert.deepEqual(Object.keys(order).sort(),['channel','createdAt','items','orderId','orderNumber','orderType','paymentMethod','paymentStatus','totalCents'],
  'only the allow-listed fields; orders no longer new are left out');
 const card=m.newOrderCard(order,'pending',new Date('2026-11-02T13:10:00Z'));
 assert.deepEqual(card,{orderId:A,orderNumber:512,state:'pending',title:'Nr. 512 · Abholung',meta:'Online · 14:05 Uhr',
  items:['2× Köfte Teller','1× Freie Position'],total:'24,00 €',payment:'Barzahlung · offen'});
 assert.ok(!PII.test(JSON.stringify(card)),JSON.stringify(card));
 assert.equal(m.newOrderCard({...order,orderType:'delivery',channel:'phone',paymentMethod:'stripe',paymentStatus:'paid'},'pending',new Date('2026-11-03T09:00:00Z')).meta,
  'Telefon · 02.11., 14:05 Uhr','another day: with the date');
 assert.equal(m.parseNewOrder({...order,orderId:'nope'}),null);
 assert.equal(m.parseNewOrder({...order,createdAt:'gestern'}),null);
 assert.deepEqual(m.ordersToAnnounce([{id:A,order_number:512},{id:B,order_number:513}],new Set([A]),new Map([[B,1000]]),1000+m.NEW_ORDER_RETRY_MS-1),[],
  'announced, or tried a moment ago: not read again');
 assert.deepEqual(m.ordersToAnnounce([{id:A,order_number:512},{id:B,order_number:513}],new Set([A]),new Map([[B,1000]]),1000+m.NEW_ORDER_RETRY_MS),
  [{id:B,order_number:513}]);
});

// This tab's sessionStorage (each mount gets its own unless a test shares one across mounts: a reload).
function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {data,restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}

async function mount({incoming={loaded:true,orders:[{id:A,order_number:512}]},status={active:true},read=()=>({data:{role:'kitchen',orders:[row()]},error:null}),
 accept=async()=>({data:{orderId:A,orderNumber:512,status:'confirmed',changed:true},error:null}),user=PERSON,shared=false}={}){
 const requests=[],rpcs=[];const original=globalThis.fetch;const own=shared?null:tabStorage();
 globalThis.fetch=async(url,init={})=>{
  requests.push(String(url));
  if(String(url)==='/api/agent/kitchen/status')return json(status);
  if(String(url)==='/api/hellocash/receipts/run')return json({});
  throw new Error('unexpected '+url);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',user:{id:user}}}})},
  rpc:(name,args)=>{rpcs.push([name,args]);return name==='kitchen_agent_orders_v1'?read(args):accept(args)}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,TENANT,'kitchen',props.incoming);return null}
 const page=await mountFunction(Harness,{db,incoming});
 const settle=async()=>{for(let i=0;i<3;i++)await act(()=>new Promise(r=>setTimeout(r,0)))};
 await settle();
 return {ref,rpcs,requests,
  async feed(next){await page.rerender({incoming:next});await settle()},
  async run(fn){await act(async()=>{fn(ref.session)});await settle()},
  async done(){await page.done();globalThis.fetch=original;own?.restore()}};
}

test('a new order appears by itself: read by number under the person (no model call, no Worker), once, with the card',async()=>{
 const t=await mount();
 try{
  assert.deepEqual(t.rpcs,[['kitchen_agent_orders_v1',{p_tenant_id:TENANT,p_order_numbers:[512],p_limit:10}]]);
  assert.ok(!t.requests.includes('/api/agent/kitchen/chat'),'no question, no model');
  const cards=t.ref.session.messages.filter(x=>x.kind==='order');
  assert.equal(cards.length,1);
  assert.deepEqual([cards[0].order.title,cards[0].order.state,cards[0].order.items],['Nr. 512 · Abholung','pending',['2× Köfte Teller','1× Freie Position']]);
  assert.ok(!PII.test(JSON.stringify(t.ref.session.messages)),'no personal data in the chat');
  await t.feed({loaded:true,orders:[{id:A,order_number:512}]});
  assert.equal(t.rpcs.length,1,'the same order is not read or shown again');
  await t.feed({loaded:true,orders:[{id:A,order_number:512},{id:B,order_number:513}]});
  assert.deepEqual(t.rpcs[1],['kitchen_agent_orders_v1',{p_tenant_id:TENANT,p_order_numbers:[513],p_limit:10}]);
 }finally{await t.done()}
});

test('nothing before the agent is live or the alarm list has loaded; a failed read is retried later, not on every poll',async()=>{
 const off=await mount({status:{active:false,reason:'agent_off'}});
 try{assert.deepEqual(off.rpcs,[]);assert.deepEqual(off.ref.session.messages,[])}finally{await off.done()}
 const loading=await mount({incoming:{loaded:false,orders:[]}});
 try{assert.deepEqual(loading.rpcs,[])}finally{await loading.done()}
 const failing=await mount({read:()=>({data:null,error:{code:'42501',hint:'agent_off'}})});
 try{
  assert.equal(failing.rpcs.length,1);
  await failing.feed({loaded:true,orders:[{id:A,order_number:512}]});
  assert.equal(failing.rpcs.length,1,'tried a moment ago');
  assert.deepEqual(failing.ref.session.messages,[]);
 }finally{await failing.done()}
});

test('"Annehmen" on the card: accept_order_v1 with source ai under the person; the card shrinks to "Angenommen"; it never runs twice',async()=>{
 const t=await mount();
 try{
  const card=t.ref.session.messages.find(x=>x.kind==='order');
  await t.run(s=>s.acceptOrder(card.id));
  assert.deepEqual(t.rpcs.slice(1),[['accept_order_v1',{p_tenant_id:TENANT,p_order_id:A,p_source:'ai'}]]);
  const after=t.ref.session.messages.find(x=>x.id===card.id);
  assert.deepEqual([after.order.state,after.order.decidedBy],['accepted','dir']);
  await t.run(s=>s.acceptOrder(card.id));
  assert.equal(t.rpcs.length,2,'a decided card does not run again');
  assert.ok(t.requests.includes('/api/hellocash/receipts/run'),'receipts are kicked as after "Annehmen" on the board');
 }finally{await t.done()}
});

test('someone was faster: the card says so and nothing changed; a refusal leaves it open with a German note',async()=>{
 const faster=await mount({accept:async()=>({data:{orderId:A,orderNumber:512,status:'in_preparation',changed:false},error:null})});
 try{
  const card=faster.ref.session.messages.find(x=>x.kind==='order');
  await faster.run(s=>s.acceptOrder(card.id));
  const after=faster.ref.session.messages.find(x=>x.id===card.id);
  assert.deepEqual([after.order.state,after.order.note],['gone','Nr. 512 ist schon in Zubereitung. Es wurde nichts geändert.']);
 }finally{await faster.done()}
 const refused=await mount({accept:async()=>({data:null,error:{code:'42501',hint:'role_not_released'}})});
 try{
  const card=refused.ref.session.messages.find(x=>x.kind==='order');
  await refused.run(s=>s.acceptOrder(card.id));
  assert.equal(refused.ref.session.messages.find(x=>x.id===card.id).order.state,'pending');
  assert.match(refused.ref.session.messages.at(-1).text,/nicht freigegeben/);
 }finally{await refused.done()}
});

test('accepted elsewhere (the alarm no longer reports it): the open card shrinks to "Nicht mehr neu"',async()=>{
 const t=await mount();
 try{
  await t.feed({loaded:true,orders:[]});
  const card=t.ref.session.messages.find(x=>x.kind==='order');
  assert.deepEqual([card.order.state,card.order.note],['gone',m.GONE_ELSEWHERE]);
  await t.run(s=>s.acceptOrder(card.id));
  assert.equal(t.rpcs.length,1,'no accept on a card that is no longer new');
 }finally{await t.done()}
});

test('the cards are kept with the chat: after a reload the same card, no second one; "Neuer Chat" does not bring it back',async()=>{
 const tab=tabStorage();
 try{
  const first=await mount({shared:true});
  try{assert.equal(first.ref.session.messages.length,1)}finally{await first.done()}
  const stored=tab.data.get(m.kitchenChatKey(PERSON,TENANT));
  assert.deepEqual(JSON.parse(stored).items.map(i=>[i.kind,i.state]),[['order','pending']]);
  assert.ok(!PII.test(stored),'only what the card shows: '+stored);
  const again=await mount({shared:true});
  try{
   assert.deepEqual(again.rpcs,[],'restored, not read again');
   const card=again.ref.session.messages.find(x=>x.kind==='order');
   assert.equal(card.order.title,'Nr. 512 · Abholung');
   await again.run(s=>s.acceptOrder(card.id));
   assert.deepEqual(again.rpcs,[['accept_order_v1',{p_tenant_id:TENANT,p_order_id:A,p_source:'ai'}]],'a restored card can still be accepted');
   await again.run(s=>s.reset());
   await again.feed({loaded:true,orders:[{id:A,order_number:512}]});
   assert.deepEqual(again.ref.session.messages,[],'"Neuer Chat": the announced order does not come back');
  }finally{await again.done()}
 }finally{tab.restore()}
});

test('in the panel (v2 card): Neue Bestellung with its order, "Annehmen" and "Öffnen"; decided cards shrink; no personal data',async()=>{
 const order=m.newOrdersFromRead({orders:[row()]})[0];
 const calls={accept:[],open:[],select:[]};
 const pending={kind:'order',id:'order-512-1',order:m.newOrderCard(order,'pending',new Date('2026-11-02T13:10:00Z'))};
 const session={active:true,views:m.KITCHEN_AGENT_VIEWS,messages:[pending],busy:false,send(){},approve(){},reject(){},reset(){},acceptOrder:id=>calls.accept.push(id)};
 const page=await mountShell({openAgent:true,current:'products',role:'kitchen',allowed:['overview','orders','products'],agentSession:session,onOpenOrder:id=>calls.open.push(id)});
 try{
  const card=page.$('.order-card');
  assert.equal(card.getAttribute('aria-label'),'Neue Bestellung: Nr. 512 · Abholung');
  assert.equal(text(card.querySelector('.approval-head')),'Neue BestellungNeu');
  assert.deepEqual([...card.querySelectorAll('.approval-action > *')].map(text),['Bestellung','Nr. 512 · Abholung','Online · 14:05 Uhr']);
  assert.deepEqual([...card.querySelectorAll('.order-card-items li')].map(text),['2× Köfte Teller','1× Freie Position']);
  assert.equal(text(card.querySelector('.approval-why')),'24,00 € · Barzahlung · offen');
  assert.deepEqual([...card.querySelectorAll('.approval-buttons button')].map(text),['Annehmen','Öffnen']);
  assert.ok(!PII.test(card.textContent));
  await page.click([...card.querySelectorAll('button')].find(b=>text(b)==='Annehmen'));
  assert.deepEqual(calls.accept,['order-512-1']);
  await page.click([...card.querySelectorAll('button')].find(b=>text(b)==='Öffnen'));
  assert.deepEqual(calls.open,[A],'"Öffnen": the order in Bestellungen');
 }finally{await page.done()}
 const busy=await mountShell({openAgent:true,current:'orders',role:'kitchen',allowed:['overview','orders'],agentSession:{...session,busy:true}});
 try{assert.equal([...busy.$$('.order-card button')].find(b=>text(b)==='Annehmen').disabled,true,'busy: no accept')}finally{await busy.done()}
 const decided={...session,messages:[{...pending,order:{...pending.order,state:'accepted',decidedBy:'dir',decidedAt:'14:06'}},
  {kind:'order',id:'order-513-1',order:{...pending.order,orderId:B,title:'Nr. 513 · Abholung',state:'gone',note:m.GONE_ELSEWHERE}}]};
 const done=await mountShell({openAgent:true,current:'orders',role:'kitchen',allowed:['overview','orders'],agentSession:decided});
 try{
  const [accepted,gone]=done.$$('.order-card');
  assert.equal(text(accepted.querySelector('.approval-head')),'Angenommen · Nr. 512 · Abholung');
  assert.match(text(accepted),/Von dir · 14:06/);
  assert.equal(text(gone.querySelector('.approval-head')),'Nicht mehr neu · Nr. 513 · Abholung');
  assert.ok(![...done.$$('.order-card button')].some(b=>text(b)==='Annehmen'),'no accept on a decided card');
  assert.equal(done.$$('.order-card button').filter(b=>text(b)==='Öffnen').length,2);
 }finally{await done.done()}
});
