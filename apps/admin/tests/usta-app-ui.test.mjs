// Usta als App, the screen (src/UstaRoot.tsx, docs/USTA_APP.md): sign-in for owners and admins; other roles see one line
// and nothing is loaded; the feed with the urgent events first, "Ansehen" into the admin page of the event in this
// business, "Erledigt" through set_usta_event_status_v1 (it moves to Erledigt and can be opened again), "Usta fragen"
// puts the event as a question into Usta's chat on the same screen (only its title and reason); the settings: push not
// set up / not possible in this browser, the person's phones and "Abmelden" per phone, privacy. jsdom with a Supabase
// stub and a mocked Worker; synthetic data, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountComponent} from './mount-shell.mjs';

const T='aaaaaaaa-0000-4000-8000-00000000000a',U='11111111-0000-4000-8000-000000000001';
const E1='e0000000-0000-4000-8000-000000000001',E2='e0000000-0000-4000-8000-000000000002',E3='e0000000-0000-4000-8000-000000000003',ORDER='0a000000-0000-4000-8000-000000000001';
const PHONE='90000000-0000-4000-8000-000000000001';
const now=Date.now();
const iso=min=>new Date(now-min*60_000).toISOString();
const EVENTS=[
 {id:E1,kind:'document_new',severity:'info',title:'Neuer Beleg erkannt: Rechnung',reason:'Rechnung · 119,00 €, zu prüfen.',admin_view:'documents',order_id:null,item_count:1,occurred_at:iso(5),status:'open',done_at:null,resolved_at:null},
 {id:E2,kind:'order_unaccepted',severity:'critical',title:'Bestellung Nr. 512 wartet auf Annahme',reason:'Seit 25 Min. nicht angenommen (Hinweis ab 20 Min.).',admin_view:'orders',order_id:ORDER,item_count:1,occurred_at:iso(25),status:'open',done_at:null,resolved_at:null},
 {id:E3,kind:'payment_pending',severity:'warning',title:'Online-Zahlungen ohne Abschluss',reason:'1 Zahlungsversuch seit über 30 Min. offen.',admin_view:'orders',order_id:null,item_count:1,occurred_at:iso(90),status:'resolved',done_at:null,resolved_at:iso(10)},
];

function fakeDb({role='owner',user=true}={}){
 const rpcs=[];
 const session={access_token:'user-jwt',user:{id:U,email:'inhaber@example.com'}};
 const db={rpcs,
  auth:{
   getUser:async()=>({data:{user:user?session.user:null}}),
   getSession:async()=>({data:{session:user?session:null}}),
   onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}}),
   signInWithPassword:async()=>({error:null}),signOut:async()=>({error:null}),
  },
  from(table){
   const q={};for(const m of ['select','eq','order','in'])q[m]=()=>q;
   q.then=(resolve,reject)=>Promise.resolve({data:table==='tenant_users'?[{tenant_id:T}]:table==='tenants'?[{id:T,name:'Köfteman'}]:[],error:null}).then(resolve,reject);
   return q;
  },
  async rpc(name,args){
   rpcs.push({name,args});
   if(name==='get_tenant_access_v1')return {data:{tenantId:T,userId:U,role,tenantActive:true},error:null};
   if(name==='set_usta_event_status_v1')return {data:args.p_done?'done':'open',error:null};
   if(name==='usta_push_devices_v1')return {data:[{id:PHONE,deviceLabel:'iPhone · Safari',createdAt:iso(60*24),lastSuccessAt:iso(30)}],error:null};
   if(name==='revoke_usta_push_v1')return {data:true,error:null};
   return {data:null,error:null};
  },
 };
 return db;
}

function worker({agent=true,push=null}={}){
 const calls=[];const original=globalThis.fetch;
 globalThis.fetch=async(path,init={})=>{
  const body=init.body?JSON.parse(init.body):null;
  calls.push({path:String(path),body,auth:init.headers?.authorization});
  const ok=b=>new Response(JSON.stringify(b),{status:200,headers:{'content-type':'application/json'}});
  if(path==='/api/usta/events')return ok({events:EVENTS,stale:false,push});
  if(path==='/api/agent/kitchen/status')return ok({active:agent,readOnly:false});
  if(path==='/api/agent/sortiment/status')return ok({active:false});
  if(path==='/api/agent/kitchen/chat')return ok({answer:'Nr. 512 wartet seit 25 Minuten. Soll ich sie dir zum Annehmen vorlegen?',proposals:[],actions:[]});
  throw new Error('unexpected '+path);
 };
 return {calls,restore(){globalThis.fetch=original}};
}
const text=page=>page.doc.body.textContent;

test('signed out: the sign-in for Usta, nothing loaded',async()=>{
 const w=worker();
 const page=await mountComponent('UstaRoot.tsx',{db:fakeDb({user:false})},{screen:'phone'});
 try{
  assert.ok(page.$('#usta-email')&&page.$('#usta-password'));
  assert.ok(page.button('Anmelden'));
  assert.equal(w.calls.length,0);
 }finally{await page.done();w.restore()}
});

test('a role other than owner or admin: one line, no feed, no chat',async()=>{
 for(const role of ['staff','kitchen','cashier']){
  const w=worker();
  const page=await mountComponent('UstaRoot.tsx',{db:fakeDb({role})},{screen:'phone'});
  try{
   assert.ok(text(page).includes('Nur für Inhaber und Admins'),role);
   assert.equal(w.calls.length,0,`${role}: ${w.calls.map(c=>c.path)}`);
  }finally{await page.done();w.restore()}
 }
});

test('owner: the feed of the business, urgent first, closed below; "Ansehen" leads to the admin page of the event in this business',async()=>{
 const w=worker();
 const page=await mountComponent('UstaRoot.tsx',{db:fakeDb()},{screen:'phone'});
 try{
  const feed=w.calls.find(c=>c.path==='/api/usta/events');
  assert.deepEqual(feed.body,{tenantId:T,source:'admin_ui'});
  assert.equal(feed.auth,'Bearer user-jwt');
  assert.ok(text(page).includes('2 offen, davon 1 dringend'));
  const titles=page.$$('.usta-event h2').map(h=>h.textContent);
  assert.deepEqual(titles,['Bestellung Nr. 512 wartet auf Annahme','Neuer Beleg erkannt: Rechnung']);
  const open=page.$(`#usta-event-${E2} a`);
  assert.equal(open.textContent.trim(),'Ansehen');
  assert.equal(open.getAttribute('href'),`/?ansicht=orders&bestellung=${ORDER}&betrieb=${T}`);
  assert.equal(open.getAttribute('target'),'_blank');
  await page.click(page.$('.usta-closed-toggle'));
  assert.ok(page.$(`#usta-event-${E3}`).textContent.includes('Hat sich erledigt'));
  assert.ok(page.$('.agent-bar'),'the chat bar on the same screen');
 }finally{await page.done();w.restore()}
});

test('"Erledigt": the person\'s own decision through the RPC; the event moves to Erledigt and can be opened again',async()=>{
 const w=worker();const db=fakeDb();
 const page=await mountComponent('UstaRoot.tsx',{db},{screen:'phone'});
 try{
  const card=()=>page.$(`#usta-event-${E1}`);
  await page.click([...card().querySelectorAll('button')].find(b=>b.textContent.trim()==='Erledigt'));
  assert.deepEqual(db.rpcs.find(r=>r.name==='set_usta_event_status_v1').args,{p_tenant_id:T,p_event_id:E1,p_done:true,p_source:'admin_ui'});
  assert.ok(text(page).includes('1 offen, davon 1 dringend'));
  await page.click(page.$('.usta-closed-toggle'));
  await page.click([...card().querySelectorAll('button')].find(b=>b.textContent.trim()==='Wieder öffnen'));
  assert.equal(db.rpcs.filter(r=>r.name==='set_usta_event_status_v1').at(-1).args.p_done,false);
  assert.ok(text(page).includes('2 offen'));
 }finally{await page.done();w.restore()}
});

test('"Usta fragen": the chat opens on the same screen and gets the event as a question (title and reason only); Usta answers',async()=>{
 const w=worker();
 const page=await mountComponent('UstaRoot.tsx',{db:fakeDb()},{screen:'phone'});
 try{
  const ask=[...page.$(`#usta-event-${E2}`).querySelectorAll('button')].find(b=>b.textContent.trim()==='Usta fragen');
  assert.ok(!ask.disabled,'Usta ready');
  await page.click(ask);
  await new Promise(r=>setTimeout(r,20));await page.click(page.doc.body);
  const chat=w.calls.find(c=>c.path==='/api/agent/kitchen/chat');
  assert.ok(chat,'no question to Usta');
  assert.equal(chat.body.question,'Ereignis „Bestellung Nr. 512 wartet auf Annahme“: Seit 25 Min. nicht angenommen (Hinweis ab 20 Min.). Was ist da los, und was schlägst du vor?');
  assert.equal(chat.body.tenantId,T);
  assert.ok(page.$('.agent-panel-sheet'),'the chat sheet is open');
  assert.ok(text(page).includes('Soll ich sie dir zum Annehmen vorlegen?'));
 }finally{await page.done();w.restore()}
});

test('Usta not live for the business: "Usta fragen" is off, the feed still works',async()=>{
 const w=worker({agent:false});
 const page=await mountComponent('UstaRoot.tsx',{db:fakeDb()},{screen:'phone'});
 try{
  const ask=[...page.$(`#usta-event-${E2}`).querySelectorAll('button')].find(b=>b.textContent.trim()==='Usta fragen');
  assert.ok(ask.disabled);
  assert.ok(text(page).includes('2 offen'));
 }finally{await page.done();w.restore()}
});

test('settings: push not set up; the person\'s phones with "Abmelden"; privacy; wide screens show the chat as a column',async()=>{
 const w=worker();const db=fakeDb();
 const page=await mountComponent('UstaRoot.tsx',{db},{screen:'desktop'});
 try{
  assert.ok(page.$('.usta-chat-column .agent-panel-column'),'chat column on a wide screen');
  await page.click(page.$('button[aria-label="Einstellungen"]'));
  assert.ok(text(page).includes('Push ist für diese Installation noch nicht eingerichtet'));
  assert.ok(text(page).includes('iPhone · Safari'));
  assert.ok(text(page).includes('Ereignisse werden nach 30 Tagen gelöscht'));
  await page.click(page.$$('.usta-devices button').find(b=>b.textContent.trim()==='Abmelden'));
  assert.deepEqual(db.rpcs.find(r=>r.name==='revoke_usta_push_v1').args,{p_tenant_id:T,p_subscription_id:PHONE});
 }finally{await page.done();w.restore()}
});

test('settings with push set up: a browser without push gets the hint instead of the button',async()=>{
 const w=worker({push:{publicKey:'BPublicKeyFiktiv'}});
 const page=await mountComponent('UstaRoot.tsx',{db:fakeDb()},{screen:'phone'});
 try{
  await page.click(page.$('button[aria-label="Einstellungen"]'));
  assert.ok(text(page).includes('Dieser Browser kann keine Push-Mitteilungen empfangen.'));
  assert.ok(!page.button('Push auf diesem Handy einschalten'));
 }finally{await page.done();w.restore()}
});
