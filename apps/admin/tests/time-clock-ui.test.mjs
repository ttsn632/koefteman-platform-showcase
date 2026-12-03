// Zeiterfassung in jsdom (src/TimeClock.tsx, docs/ZEITERFASSUNG.md): the clock on the kitchen host's tab Stempeluhr (name,
// Kommen, PIN, confirmation; a wrong PIN), the page Arbeitszeiten (the shared devices get only the clock; owners only the
// monthly list with a correction that needs a reason, never the clock) and the Stempeluhr-PIN on the Personal page. Supabase stubs, no network,
// synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountKitchen} from './mount-kitchen.mjs';
import {mountComponent,mountFunction,srcModule} from './mount-shell.mjs';

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const query=()=>{const q={};for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
 q.maybeSingle=async()=>({data:null,error:null});q.single=q.maybeSingle;q.then=(resolve,reject)=>Promise.resolve({data:[],error:null}).then(resolve,reject);return q};

function stub(answers){
 const calls=[];
 const db={
  auth:{async getUser(){return {data:{user:{id:'u-kitchen',email:'kueche@example.test'}}}},onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},
   async signOut(){return {error:null}},async getSession(){return {data:{session:{access_token:'jwt'}}}}},
  from(table){const q=query();if(table==='tenant_users')q.then=(r,j)=>Promise.resolve({data:[{tenant_id:TENANT}],error:null}).then(r,j);
   if(table==='tenants')q.maybeSingle=async()=>({data:{name:'Testbetrieb'},error:null});return q},
  async rpc(name,args){calls.push({name,args});
   if(name==='get_tenant_access_v1')return {data:{role:'kitchen',tenantActive:true},error:null};
   const a=answers[name];if(typeof a==='function')return a(args);return a??{data:null,error:null}},
  channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){},
 };
 return {db,calls};
}
// Types into an input or textarea the way React sees it (the prototype's value setter, then an input event).
async function type(page,el,value){
 assert.ok(el,'field to type into');
 const proto=el.tagName==='TEXTAREA'?page.win.HTMLTextAreaElement.prototype:page.win.HTMLInputElement.prototype;
 const {act}=await import('react');
 await act(async()=>{Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);el.dispatchEvent(new page.win.Event('input',{bubbles:true}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)));
}
const ROSTER={data:{staff:[{id:'s1',name:'Ayse K.',state:'out',since:null,missingOut:false,lockedUntil:null},
 {id:'s2',name:'Ben L.',state:'in',since:'2026-12-02T08:02:00Z',missingOut:false,lockedUntil:null}],timeZone:'Europe/Berlin',serverTime:'2026-12-02T09:00:00Z'},error:null};

test('kitchen host: tab Stempeluhr shows the names; Kommen with the PIN books it and shows the confirmation',async()=>{
 const {db,calls}=stub({time_clock_roster_v1:ROSTER,
  time_clock_punch_v1:args=>({data:{ok:true,action:args.p_action,at:'2026-12-02T08:05:00Z',state:'in',name:'Ayse K.',missingOut:false},error:null})});
 const p=await mountKitchen({db,hash:'#stempeluhr'});
 try{
  assert.deepEqual(p.current(),['Stempeluhr']);
  const tiles=p.$$('.timeclock-tile').map(b=>b.textContent);
  assert.deepEqual(tiles,['Ayse K.nicht da','Ben L.da seit 09:02']);
  await p.click(p.$$('.timeclock-tile')[0]);
  assert.ok(p.button('Kommen'),'Kommen offered');
  assert.ok(!p.button('Gehen'),'Gehen offered to someone who is out');
  await p.click(p.button('Kommen'));
  assert.ok(p.win.document.activeElement?.classList.contains('timeclock'),'the clock takes the focus so a keyboard can type the PIN');
  for(const d of ['2','5','8','0'])await p.click(p.button(d));
  assert.equal(p.$$('.timeclock-dots i.on').length,4);
  await p.click(p.button('OK'));
  const punch=calls.find(c=>c.name==='time_clock_punch_v1');
  assert.deepEqual(punch.args,{p_tenant_id:TENANT,p_staff_record_id:'s1',p_pin:'2580',p_action:'clock_in',p_source:'admin_ui'});
  assert.match(p.main().textContent,/Kommen 09:05 Uhr gebucht\./);
  assert.deepEqual(p.fetched,[],'no Worker route: the clock talks to the database only');
 }finally{await p.done()}
});

test('kitchen host: a wrong PIN says how many attempts are left and books nothing; the person in sees Pause and Gehen',async()=>{
 const {db}=stub({time_clock_roster_v1:ROSTER,time_clock_punch_v1:{data:{ok:false,error:'wrong_pin',attemptsLeft:4},error:null}});
 const p=await mountKitchen({db,hash:'#stempeluhr'});
 try{
  await p.click(p.$$('.timeclock-tile')[1]);
  assert.ok(p.button('Pause')&&p.button('Gehen'),'Pause and Gehen');
  assert.ok(!p.button('Kommen'));
  await p.click(p.button('Gehen'));
  for(const d of ['1','9','7','3'])await p.click(p.button(d));
  await p.click(p.button('OK'));
  assert.match(p.main().textContent,/PIN falsch\. Noch 4 Versuche\./);
  assert.equal(p.$$('.timeclock-dots i.on').length,0,'the PIN is cleared');
  await p.click(p.button('Zurück'));
  assert.equal(p.$$('.timeclock-tile').length,2);
 }finally{await p.done()}
});

test('kitchen host: without any PIN the clock says where the owner sets them',async()=>{
 const {db}=stub({time_clock_roster_v1:{data:{staff:[],timeZone:'Europe/Berlin'},error:null}});
 const p=await mountKitchen({db,hash:'#stempeluhr'});
 try{assert.match(p.main().textContent,/Verwaltung → Personal/)}finally{await p.done()}
});

const month=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit'}).format(new Date()).slice(0,7);
const MONTH={data:{timeZone:'Europe/Berlin',month:`${month}-01`,serverTime:new Date().toISOString(),
 staff:[{id:'s1',firstName:'Ayse',lastName:'Kaya',weeklyHours:40,startDate:null,exitDate:null,hasPin:true}],
 entries:[{id:'e1',seq:1,staffRecordId:'s1',kind:'clock_in',occurredAt:`${month}-01T08:00:00Z`,origin:'clock',replacesId:null,isVoid:false,reason:null,enteredAt:`${month}-01T08:00:00Z`,recordedRole:'kitchen',recordedBy:'kueche@example.test'},
  {id:'e2',seq:2,staffRecordId:'s1',kind:'clock_out',occurredAt:`${month}-01T15:00:00Z`,origin:'clock',replacesId:null,isVoid:false,reason:null,enteredAt:`${month}-01T15:00:00Z`,recordedRole:'kitchen',recordedBy:'kueche@example.test'}]},error:null};

test('Arbeitszeiten: kitchen and cashier get only the clock, never the monthly list',async()=>{
 for(const role of ['kitchen','cashier']){
  const {db,calls}=stub({time_clock_roster_v1:ROSTER});
  const p=await mountComponent('TimeClock.tsx',{db,tenantId:TENANT,role,tenantName:'Testbetrieb'});
  try{
   assert.ok(!p.button('Monatsliste & Korrekturen'),role);
   assert.ok(p.$$('.timeclock-tile').length===2,role);
   assert.ok(!calls.some(c=>c.name==='staff_time_month_v1'),role);
  }finally{await p.done()}
 }
});

test('Arbeitszeiten (owner, admin): only the monthly list, no clock to punch from a personal account',async()=>{
 for(const role of ['owner','admin']){
  const {db,calls}=stub({time_clock_roster_v1:ROSTER,staff_time_month_v1:MONTH});
  const p=await mountComponent('TimeClock.tsx',{db,tenantId:TENANT,role,tenantName:'Testbetrieb'});
  try{
   assert.ok(!p.button('Stempeluhr'),role);
   assert.equal(p.$$('.timeclock-tile').length,0,role);
   assert.ok(!calls.some(c=>c.name==='time_clock_roster_v1'),role);
   assert.ok(calls.some(c=>c.name==='staff_time_month_v1'),role);
  }finally{await p.done()}
 }
});

test('Arbeitszeiten (owner): monthly list with totals, per employee the shifts; a correction needs a reason and keeps the before',async()=>{
 const {db,calls}=stub({time_clock_roster_v1:ROSTER,staff_time_month_v1:MONTH,correct_staff_time_v1:{data:{id:'e3',action:'change'},error:null}});
 const p=await mountComponent('TimeClock.tsx',{db,tenantId:TENANT,role:'owner',tenantName:'Testbetrieb'});
 try{
  assert.deepEqual(calls.find(c=>c.name==='staff_time_month_v1').args,{p_tenant_id:TENANT,p_month:`${month}-01`,p_source:'admin_ui'});
  assert.match(p.doc.body.textContent,/Ayse Kaya/);
  assert.match(p.doc.body.textContent,/7:00 Std\./,'7 hours, no break needed');
  await p.click(p.button('Öffnen'));
  assert.match(p.doc.body.textContent,/09:00/);
  assert.match(p.doc.body.textContent,/16:00/);
  await p.click(p.button('Korrigieren'));
  const change=p.$$('.timeclock-entries li').find(li=>li.textContent.startsWith('Gehen'));
  await p.click([...change.querySelectorAll('button')].find(b=>b.textContent==='Ändern'));
  assert.match(p.doc.body.textContent,/Vorher: Gehen/);
  await type(p,p.$('input[type="datetime-local"]'),`${month}-01T17:30`);
  await p.click(p.button('Speichern'));
  assert.ok(!calls.some(c=>c.name==='correct_staff_time_v1'),'saved without a reason');
  assert.match(p.doc.body.textContent,/Begründung/);
  await type(p,p.$('textarea'),'Gehen vergessen, laut Dienstplan');
  await p.click(p.button('Speichern'));
  const fix=calls.find(c=>c.name==='correct_staff_time_v1');
  assert.equal(fix.args.p_action,'change');
  assert.equal(fix.args.p_entry_id,'e2');
  assert.equal(fix.args.p_kind,'clock_out');
  assert.equal(fix.args.p_reason,'Gehen vergessen, laut Dienstplan');
  assert.equal(new Date(fix.args.p_occurred_at).toISOString().slice(11,16),new Date(`${month}-01T17:30:00+01:00`).toISOString().slice(11,16));
  assert.match(p.doc.body.textContent,/Der alte Eintrag bleibt im Protokoll/);
 }finally{await p.done()}
});

test('Personal: Stempeluhr-PIN set twice, easy PINs refused before any call, only the PIN goes to the database',async()=>{
 const {TimePinPanel}=await srcModule('TimeClock.tsx');
 const {db,calls}=stub({staff_time_pins_v1:{data:[],error:null},set_staff_time_pin_v1:{data:{pinSet:true},error:null}});
 const p=await mountFunction(TimePinPanel,{db,tenantId:TENANT,recordId:'s1',name:'Ayse Kaya',exited:false});
 try{
  assert.match(p.doc.body.textContent,/Keine PIN gesetzt/);
  await p.click(p.button('PIN setzen'));
  const [pin,repeat]=p.$$('input[type="password"]');
  await type(p,pin,'1234');await type(p,repeat,'1234');
  await p.click(p.button('Speichern'));
  assert.match(p.doc.body.textContent,/zu leicht/);
  assert.ok(!calls.some(c=>c.name==='set_staff_time_pin_v1'));
  await type(p,pin,'2580');await type(p,repeat,'2580');
  await p.click(p.button('Speichern'));
  assert.deepEqual(calls.find(c=>c.name==='set_staff_time_pin_v1').args,{p_tenant_id:TENANT,p_staff_record_id:'s1',p_pin:'2580',p_source:'admin_ui'});
  assert.match(p.doc.body.textContent,/PIN gespeichert/);
 }finally{await p.done()}
});
