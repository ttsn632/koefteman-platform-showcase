// The kitchen agent's chat session (src/useKitchenAgent.ts) in jsdom with a mocked Worker and database client: live only
// when the Worker says so; a question goes to /api/agent/kitchen/chat with the person's token, the earlier turns and
// whether the page may be shared; a proposal becomes a card and nothing runs until approve(); approve() runs
// accept_order_v1 with source ai through the person's own client (never the Worker); refusals come back in German;
// reject() changes nothing; the chat survives page changes and reloads in this tab (sessionStorage per person and
// restaurant), never another person's or restaurant's, and signing out or switching the restaurant removes it. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mountFunction,srcModule} from './mount-shell.mjs';

const require=createRequire(new URL('../package.json',import.meta.url));
const {act}=require('react');
const {useKitchenAgent}=await srcModule('useKitchenAgent.ts');
const model=await srcModule('kitchenAgentModel.ts');

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',ORDER='0f000000-0000-4000-8000-000000000003';
const proposal={action:'accept_order',orderId:ORDER,orderNumber:512,channel:'online',orderType:'pickup',paymentMethod:'cash',paymentStatus:'pending',
 totalCents:2400,items:[{name:'Köfte Teller',quantity:2}]};
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

async function mount({status={active:true},chat=()=>json({answer:'Nr. 512 kann angenommen werden. Bitte bestätige unten.',proposals:[proposal]}),
 rpc=async()=>({data:{orderId:ORDER,orderNumber:512,status:'confirmed',changed:true},error:null}),role='kitchen',user=null,tenantId=TENANT,masked=false}={}){
 const requests=[],rpcs=[];const original=globalThis.fetch;
 globalThis.fetch=async(url,init={})=>{
  requests.push({url:String(url),auth:init.headers?.authorization,body:init.body?JSON.parse(init.body):null});
  if(String(url)==='/api/agent/kitchen/status')return json(status);
  if(String(url)==='/api/agent/kitchen/chat')return chat(JSON.parse(init.body));
  if(String(url)==='/api/hellocash/receipts/run')return json({});
  throw new Error('unexpected '+url);
 };
 const db={auth:{getSession:async()=>({data:{session:{access_token:'person-jwt',...(user?{user:{id:user}}:{})}}})},rpc:(name,args)=>{rpcs.push([name,args]);return rpc(name,args)}};
 const ref={};
 function Harness(props){ref.session=useKitchenAgent(props.db,props.tenantId,props.role,undefined,'orders',props.masked);return null}
 const page=await mountFunction(Harness,{db,tenantId,role,masked});
 const run=async fn=>{await act(async()=>{fn(ref.session)});await act(()=>new Promise(r=>setTimeout(r,0)));await act(()=>new Promise(r=>setTimeout(r,0)))};
 return {ref,requests,rpcs,run,rerender:page.rerender,async done(){await page.done();globalThis.fetch=original}};
}

test('inactive unless the Worker says active; asked with the person token',async()=>{
 const off=await mount({status:{active:false,reason:'agent_off'}});
 try{assert.equal(off.ref.session.active,false);assert.equal(off.requests[0].auth,'Bearer person-jwt');assert.deepEqual(off.requests[0].body,{tenantId:TENANT,source:'ai'})}
 finally{await off.done()}
 const on=await mount();
 try{assert.equal(on.ref.session.active,true)}finally{await on.done()}
});

test('streamed answer: the text shows as it arrives, then the finished answer replaces it; the preview is never stored or sent along',async()=>{
 let push;
 const chat=()=>new Response(new ReadableStream({start(c){push=c}}),{headers:{'content-type':'application/x-ndjson; charset=utf-8'}});
 const t=await mount({chat,user:'22222222-0000-4000-8000-000000000002'});
 const line=e=>push.enqueue(new TextEncoder().encode(JSON.stringify(e)+'\n'));
 const tick=()=>act(()=>new Promise(r=>setTimeout(r,0)));
 try{
  await t.run(s=>s.send('Nimm 512 an',true));
  line({type:'delta',text:'Nr. 512 kann angenommen werden.'});await tick();await tick();
  let last=t.ref.session.messages.at(-1);
  assert.deepEqual([last.kind,last.text,last.streaming],['agent','Nr. 512 kann angenommen werden.',true]);
  assert.equal(t.ref.session.busy,true,'still busy while it streams');
  const kept=()=>Object.keys(sessionStorage).map(k=>sessionStorage.getItem(k)).join('');
  assert.ok(kept().includes('Nimm 512 an')&&!kept().includes('kann angenommen'),'the preview is never stored');
  line({type:'reset'});await tick();await tick();
  assert.equal(t.ref.session.messages.at(-1).kind,'user','a withdrawn text disappears');
  line({type:'delta',text:'Nr. 512 kann'});await tick();await tick();
  line({type:'done',status:200,data:{answer:'Nr. 512 kann angenommen werden. Bitte bestätige unten.',proposals:[proposal]}});push.close();
  await tick();await tick();await tick();
  assert.deepEqual(t.ref.session.messages.map(m=>[m.kind,m.streaming??false]),[['user',false],['agent',false],['approval',false]]);
  assert.equal(t.ref.session.messages[1].text,'Nr. 512 kann angenommen werden. Bitte bestätige unten.');
  assert.equal(t.ref.session.busy,false);
  assert.ok(kept().includes('Bitte bestätige unten.'),'the finished answer is');
 }finally{await t.done()}
});

test('streamed refusal: the error event is shown like a refused answer, the preview goes',async()=>{
 const chat=()=>new Response([JSON.stringify({type:'delta',text:'Ich schaue.'}),JSON.stringify({type:'error',status:502,data:{error:'Die Antwort hat die Datenschutzprüfung nicht bestanden und wird nicht angezeigt. Bitte stelle die Frage anders.',code:'answer_check_failed'}})].join('\n'),
  {headers:{'content-type':'application/x-ndjson'}});
 const t=await mount({chat});
 try{
  await t.run(s=>s.send('Wer hat bestellt?',true));
  assert.deepEqual(t.ref.session.messages.map(m=>m.kind),['user','agent']);
  assert.match(t.ref.session.messages[1].text,/Datenschutzprüfung/);
  assert.equal(t.ref.session.messages[1].streaming,undefined);
 }finally{await t.done()}
});

test('question → answer and a card; nothing runs before approve(); approve() runs accept_order_v1 with source ai under the person',async()=>{
 const t=await mount();
 try{
  await t.run(s=>s.send('Nimm 512 an',true));
  const chat=t.requests.find(r=>r.url==='/api/agent/kitchen/chat');
  assert.equal(chat.auth,'Bearer person-jwt');
  assert.deepEqual(chat.body,{tenantId:TENANT,source:'ai',question:'Nimm 512 an',history:[],pageContext:true,stream:true},'the answer is asked for streamed');
  const kinds=t.ref.session.messages.map(m=>m.kind);
  assert.deepEqual(kinds,['user','agent','approval']);
  const card=t.ref.session.messages[2];
  assert.equal(card.approval.state,'pending');assert.equal(card.approval.title,'Bestellung Nr. 512 annehmen');
  assert.deepEqual(t.rpcs,[],'nothing runs before the click');
  await t.run(s=>s.send('und die 34646?',false));
  assert.deepEqual(t.requests.filter(r=>r.url==='/api/agent/kitchen/chat')[1].body.history,
   [{role:'user',content:'Nimm 512 an'},{role:'assistant',content:'Nr. 512 kann angenommen werden. Bitte bestätige unten.'}]);
  assert.equal(t.requests.filter(r=>r.url==='/api/agent/kitchen/chat')[1].body.pageContext,false);
  await t.run(s=>s.approve(card.id));
  assert.deepEqual(t.rpcs,[['accept_order_v1',{p_tenant_id:TENANT,p_order_id:ORDER,p_source:'ai'}]]);
  const after=t.ref.session.messages.find(m=>m.id===card.id);
  assert.equal(after.approval.state,'approved');assert.equal(after.approval.decidedBy,'dir');
  assert.equal(t.ref.session.messages.at(-1).text,'Nr. 512 ist angenommen.');
  await t.run(s=>s.approve(card.id));
  assert.equal(t.rpcs.length,1,'a decided card does not run again');
 }finally{await t.done()}
});

test('refusals: the database says no (switch off) → German note, card stays open; reject() changes nothing; Worker errors shown',async()=>{
 const t=await mount({rpc:async()=>({data:null,error:{code:'42501',hint:'agent_off',message:'off'}})});
 try{
  await t.run(s=>s.send('Nimm 512 an',true));
  const card=t.ref.session.messages.find(m=>m.kind==='approval');
  await t.run(s=>s.approve(card.id));
  assert.match(t.ref.session.messages.at(-1).text,/nicht mehr eingeschaltet/);
  assert.equal(t.ref.session.messages.find(m=>m.id===card.id).approval.state,'pending');
  await t.run(s=>s.reject(card.id));
  assert.equal(t.ref.session.messages.find(m=>m.id===card.id).approval.state,'rejected');
  assert.equal(t.rpcs.length,1);
  await t.run(s=>s.approve(card.id));
  assert.equal(t.rpcs.length,1,'a rejected card never runs');
  await t.run(s=>s.reset());
  assert.deepEqual(t.ref.session.messages,[]);
 }finally{await t.done()}
 const e=await mount({chat:()=>json({error:'Das KI-Budget deines Betriebs für diesen Monat ist aufgebraucht.',code:'budget_exhausted'},429)});
 try{
  await e.run(s=>s.send('Was ist mit 34646?',true));
  assert.equal(e.ref.session.messages.at(-1).text,'Das KI-Budget deines Betriebs für diesen Monat ist aufgebraucht.');
  assert.equal(e.ref.session.busy,false);
 }finally{await e.done()}
});

// This tab's sessionStorage, shared by the mounts of one test (a mount after done() is the next page or a reload).
function tabStorage(){
 const data=new Map();
 const storage={get length(){return data.size},key:i=>[...data.keys()][i]??null,getItem:k=>data.has(k)?data.get(k):null,
  setItem:(k,v)=>{data.set(k,String(v))},removeItem:k=>{data.delete(k)},clear:()=>data.clear()};
 const saved=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 Object.defineProperty(globalThis,'sessionStorage',{value:storage,configurable:true,writable:true});
 return {data,restore(){if(saved)Object.defineProperty(globalThis,'sessionStorage',saved);else delete globalThis.sessionStorage}};
}
const PERSON='11111111-0000-4000-8000-000000000001',OTHER='22222222-0000-4000-8000-000000000002',TENANT_B='bbbbbbbb-0000-4000-8000-00000000000b';

test('the chat survives a page change or reload in this tab: questions, answers and the open card, which can still be confirmed',async()=>{
 const tab=tabStorage();
 try{
  const first=await mount({user:PERSON});
  try{await first.run(s=>s.send('Nimm 512 an',true))}finally{await first.done()}
  const key=model.kitchenChatKey(PERSON,TENANT);
  assert.deepEqual([...tab.data.keys()],[key]);
  const stored=tab.data.get(key);
  assert.deepEqual(JSON.parse(stored).items.map(i=>i.kind),['user','agent','approval']);
  assert.ok(!/customer|phone|email|address|notes|person-jwt/i.test(stored),'only what the panel shows: '+stored);
  const again=await mount({user:PERSON});
  try{
   assert.deepEqual(again.ref.session.messages.map(m=>m.kind==='approval'?[m.kind,m.approval.title,m.approval.state]:[m.kind,m.text]),[
    ['user','Nimm 512 an'],['agent','Nr. 512 kann angenommen werden. Bitte bestätige unten.'],['approval','Bestellung Nr. 512 annehmen','pending']]);
   await again.run(s=>s.send('und die 34646?',true));
   assert.deepEqual(again.requests.find(r=>r.url==='/api/agent/kitchen/chat').body.history.map(t=>t.content),
    ['Nimm 512 an','Nr. 512 kann angenommen werden. Bitte bestätige unten.'],'the restored chat is the history of the next question');
   const card=again.ref.session.messages.find(m=>m.kind==='approval');
   await again.run(s=>s.approve(card.id));
   assert.deepEqual(again.rpcs,[['accept_order_v1',{p_tenant_id:TENANT,p_order_id:ORDER,p_source:'ai'}]]);
  }finally{await again.done()}
  const third=await mount({user:PERSON});
  try{
   const card=third.ref.session.messages.find(m=>m.kind==='approval');
   assert.equal(card.approval.state,'approved','a decided card stays decided');
   await third.run(s=>s.approve(card.id));
   assert.deepEqual(third.rpcs,[],'and never runs again');
   await third.run(s=>s.reset());
   assert.equal(tab.data.has(key),false,'"Neuer Chat" removes the saved chat');
  }finally{await third.done()}
 }finally{tab.restore()}
});

test('never another restaurant\'s or person\'s chat; signing out and switching the restaurant remove every saved chat',async()=>{
 const tab=tabStorage();
 try{
  const a=await mount({user:PERSON});
  try{await a.run(s=>s.send('Nimm 512 an',true))}finally{await a.done()}
  const b=await mount({user:PERSON,tenantId:TENANT_B});
  try{assert.deepEqual(b.ref.session.messages,[],'another restaurant starts empty')}finally{await b.done()}
  assert.ok(tab.data.has(model.kitchenChatKey(PERSON,TENANT)));
  const other=await mount({user:OTHER});
  try{assert.deepEqual(other.ref.session.messages,[],'another person in this tab sees nothing')}finally{await other.done()}
  assert.equal(tab.data.has(model.kitchenChatKey(PERSON,TENANT)),false,'and the first person\'s chat is gone');
  const c=await mount({user:OTHER});
  try{await c.run(s=>s.send('Nimm 512 an',true))}finally{await c.done()}
  tab.data.set('koefteman-admin-other','stays');
  model.clearKitchenChats();
  assert.deepEqual([...tab.data.keys()],['koefteman-admin-other'],'sign-out / restaurant switch: every saved chat removed, nothing else');
  const noUser=await mount();
  try{await noUser.run(s=>s.send('Nimm 512 an',true))}finally{await noUser.done()}
  assert.deepEqual([...tab.data.keys()],['koefteman-admin-other'],'without a known person nothing is saved');
 }finally{tab.restore()}
});

test('Vorführ-Modus on (also first loaded as on after a reload): the saved and shown chats are removed; off keeps them',async()=>{
 const tab=tabStorage();
 const clear=()=>json({answer:'Mehmet Yılmaz holt Nr. 512 um 18:30 ab.',proposals:[]});
 try{
  const first=await mount({user:PERSON,chat:clear});
  try{await first.run(s=>s.send('Wer holt 512 ab?',true))}finally{await first.done()}
  const key=model.kitchenChatKey(PERSON,TENANT);
  assert.ok(tab.data.has(key));
  const reload=await mount({user:PERSON,chat:clear});
  try{
   assert.match(reload.ref.session.messages.at(-1).text,/Mehmet Yılmaz/,'restored before the mode has loaded');
   await reload.rerender({masked:true});
   assert.deepEqual(reload.ref.session.messages,[],'no earlier answer stays on screen');
   assert.equal([...tab.data.keys()].some(k=>k.startsWith(model.KITCHEN_CHAT_PREFIX)),false,'nor in this tab\'s storage');
  }finally{await reload.done()}
  const masked=await mount({user:PERSON,masked:true,chat:()=>json({answer:'M*** holt Nr. 512 um 18:30 ab.',proposals:[]})});
  try{
   await masked.run(s=>s.send('Wer holt 512 ab?',true));
   await masked.rerender({masked:false});
   assert.deepEqual(masked.ref.session.messages.map(m=>m.text),['Wer holt 512 ab?','M*** holt Nr. 512 um 18:30 ab.'],'switching off keeps the chat');
   assert.ok(tab.data.has(key));
  }finally{await masked.done()}
 }finally{tab.restore()}
});

test('an answer asked for before the Vorführ-Modus came on is dropped: neither shown nor saved',async()=>{
 const tab=tabStorage();
 let answer;const pending=new Promise(r=>{answer=r});
 try{
  const t=await mount({user:PERSON,chat:()=>pending});
  try{
   await t.run(s=>s.send('Wer holt 512 ab?',true));
   assert.equal(t.ref.session.busy,true);
   await t.rerender({masked:true});
   await t.run(()=>answer(json({answer:'Mehmet Yılmaz holt Nr. 512 um 18:30 ab.',proposals:[proposal]})));
   assert.deepEqual(t.ref.session.messages,[]);
   assert.equal(t.ref.session.busy,false);
   assert.equal([...tab.data.keys()].some(k=>k.startsWith(model.KITCHEN_CHAT_PREFIX)),false);
  }finally{await t.done()}
 }finally{tab.restore()}
});

test('a saved chat is read back strictly: foreign or broken entries are dropped',()=>{
 const store=new Map();const storage={get length(){return store.size},key:i=>[...store.keys()][i]??null,getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
 const key=model.kitchenChatKey(PERSON,TENANT);
 store.set(key,JSON.stringify({v:1,items:[{kind:'user',id:'user-1',text:'Hallo'},{kind:'tool',id:'t-1',text:'x'},{kind:'agent',id:'bad id!',text:'x'},
  {kind:'approval',id:'accept-1',state:'pending',proposal:{...proposal,orderId:'nope'}},{kind:'approval',id:'accept-2',state:'odd',proposal},
  {kind:'approval',id:'accept-3',state:'pending',proposal:{...proposal,customerName:'Erika'}},{kind:'user',id:'user-1',text:'doppelt'}]}));
 const chat=model.loadKitchenChat(storage,key);
 assert.deepEqual(chat.messages.map(m=>m.id),['user-1','accept-3']);
 assert.deepEqual(Object.keys(chat.proposals.get('accept-3')).sort(),Object.keys(proposal).sort(),'extra fields are dropped');
 for(const raw of ['not json','{"v":2,"items":[]}','null']){store.set(key,raw);assert.deepEqual(model.loadKitchenChat(storage,key).messages,[])}
 assert.deepEqual(model.loadKitchenChat(null,key).messages,[]);
});
