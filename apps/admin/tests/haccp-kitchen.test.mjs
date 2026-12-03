// HACCP-Temperaturprotokoll on the kitchen page (src/KitchenApp.tsx, src/Haccp.tsx, docs/HACCP_TEMPERATUREN.md): while a
// round is due the reminder dialog stands over every tab (here the Theke) until the values are entered; "Später
// erinnern" hides it; a value out of limit is red and needs a corrective action before anything is sent; the round
// goes to record_haccp_readings_v1 with the device ids, the values, the initials and the business date; Nachtragen asks
// for the day and the slot, starts empty and sends p_backfill. jsdom with a Supabase stub; no network, synthetic data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountKitchen} from './mount-kitchen.mjs';

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
// Open around the clock, so a round is due whatever time the test runs (opening most of the day, closing at the end).
const HOURS=[1,2,3,4,5,6,7].map(weekday=>({weekday,is_closed:false,opens_at:'00:00:00',closes_at:'23:59:00'}));
const DEVICES=[
 {id:'dev-1',name:'Kühlschrank Küche',kind:'cooling',max_celsius:7,is_active:true,sort_order:1,external_id:null},
 {id:'dev-2',name:'Hackfleisch',kind:'minced_meat',max_celsius:2,is_active:true,sort_order:2,external_id:null},
];

function stub({devices=DEVICES,readings=[]}={}){
 const results={tenant_users:[{tenant_id:TENANT}],tenants:{name:'Köfteman'},orders:[],categories:[],products:[],
  tenant_opening_hours:HOURS,haccp_devices:devices,haccp_temperature_readings:readings,haccp_settings:null};
 const rpcCalls=[];
 const db={
  auth:{async getUser(){return {data:{user:{id:'u-kitchen',email:'kueche@example.test'}}}},
   onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}}},async signOut(){return {error:null}},
   async getSession(){return {data:{session:{access_token:'jwt-u-kitchen'}}}}},
  from(table){const q={};for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
   q.maybeSingle=async()=>({data:Array.isArray(results[table])?null:results[table]??null,error:null});q.single=q.maybeSingle;
   q.then=(resolve,reject)=>Promise.resolve({data:Array.isArray(results[table])?results[table]:[],error:null}).then(resolve,reject);return q},
  async rpc(name,args){rpcCalls.push({name,args});
   if(name==='get_tenant_access_v1')return {data:{role:'kitchen',tenantActive:true},error:null};
   if(name==='get_product_options_v1')return {data:{groups:[],items:[]},error:null};
   if(name==='record_haccp_readings_v1'){
    // The saved round is in the log from now on (the page reloads it).
    for(const e of args.p_entries)results.haccp_temperature_readings=[...results.haccp_temperature_readings,{id:`r-${results.haccp_temperature_readings.length}`,kind:'device',
     device_id:e.deviceId,device_name:'x',core_type:null,product:null,round:args.p_round,celsius:e.celsius,limit_type:'max',limit_celsius:7,out_of_limit:false,
     corrective_action:e.action??null,source:'manual',business_date:args.p_business_date,measured_at:new Date().toISOString(),is_backfill:!!args.p_backfill,
     entered_at:new Date().toISOString(),recorded_role:'kitchen',recorded_by_name:args.p_recorded_by_name}];
    return {data:{ids:[],businessDate:args.p_business_date,outOfLimit:0,backfill:!!args.p_backfill},error:null};
   }
   return {data:null,error:null}},
  channel(){const c={on:()=>c,subscribe:()=>c};return c},removeChannel(){},
 };
 return {db,rpcCalls};
}

const {act}=await import('react');
async function type(p,input,text){
 assert.ok(input,'input to type into');
 const proto=input.tagName==='TEXTAREA'?p.win.HTMLTextAreaElement.prototype:p.win.HTMLInputElement.prototype;
 await act(async()=>{Object.getOwnPropertyDescriptor(proto,'value').set.call(input,text);input.dispatchEvent(new p.win.Event('input',{bubbles:true}))});
 await p.wait(0);
}
const dialog=p=>p.win.document.querySelector('.haccp-sheet');
const field=(p,label)=>{const l=[...dialog(p).querySelectorAll('label')].find(x=>x.textContent.trim().startsWith(label));return l&&p.win.document.getElementById(l.htmlFor)};
const recorded=calls=>calls.filter(c=>c.name==='record_haccp_readings_v1');

test('kitchen page: the reminder dialog stands over every tab while a round is due; "Später erinnern" hides it',async()=>{
 const {db}=stub();
 const p=await mountKitchen({db,hash:'#theke'});
 try{
  await p.wait(0);
  assert.deepEqual(p.current(),['Theke']);
  assert.ok(dialog(p),'no reminder dialog over the Theke');
  assert.match(dialog(p).querySelector('h2').textContent,/^Temperaturen eintragen · (Öffnung|Schluss)$/);
  assert.ok(field(p,'Kühlschrank Küche'),'device field missing');
  assert.equal(field(p,'Kühlschrank Küche').value,'','a value was suggested');
  assert.ok(!p.button('Abbrechen'),'the reminder can be cancelled for good');
  await p.click(p.button(`Später erinnern (15 Min.)`));
  assert.equal(dialog(p),null,'still shown after "Später erinnern"');
  // Another tab: still hidden for this round (snoozed), the tab works.
  await p.click(p.button('Temperaturen'));
  assert.deepEqual(p.current(),['Temperaturen']);
  assert.equal(dialog(p),null);
  assert.ok(p.main().textContent.includes('Kühlschrank Küche'),'today table missing');
 }finally{await p.done()}
});

test('kitchen page: out of limit is red and needs a corrective action; the round is sent with ids, values, initials and day',async()=>{
 const {db,rpcCalls}=stub();
 const p=await mountKitchen({db,hash:'#bestellungen'});
 try{
  await p.wait(0);
  assert.ok(dialog(p),'no reminder dialog');
  await type(p,field(p,'Kühlschrank Küche'),'4,5');
  await type(p,field(p,'Hackfleisch'),'3,2');
  const out=dialog(p).querySelectorAll('.haccp-value-out');
  assert.equal(out.length,1,'out-of-limit value not marked');
  assert.ok(out[0].textContent.includes('Hackfleisch'));
  assert.ok(field(p,'Maßnahme'),'no Maßnahme field');
  await type(p,field(p,'Kürzel'),'AK');
  await p.click(p.button('Speichern'));
  assert.equal(recorded(rpcCalls).length,0,'sent without a corrective action');
  assert.match(dialog(p).textContent,/Maßnahme/);
  await type(p,field(p,'Maßnahme'),'Ware umgelagert, nachgemessen');
  await p.click(p.button('Speichern'));
  const [call]=recorded(rpcCalls);
  assert.ok(call,'round not sent');
  assert.equal(call.args.p_tenant_id,TENANT);
  assert.match(call.args.p_round,/^(opening|closing)$/);
  assert.equal(call.args.p_recorded_by_name,'AK');
  assert.equal(call.args.p_backfill,false);
  assert.match(call.args.p_business_date,/^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(call.args.p_entries,[{deviceId:'dev-1',celsius:4.5,action:undefined},{deviceId:'dev-2',celsius:3.2,action:'Ware umgelagert, nachgemessen'}]);
  // Every device has its value: the reminder is gone after the reload.
  await p.wait(0);
  assert.equal(dialog(p),null,'reminder still shown after the round was entered');
  assert.equal(p.win.localStorage.getItem('koefteman-haccp-initials'),'AK','initials not kept for the next round');
 }finally{await p.done()}
});

test('kitchen page: Nachtragen asks for the day and morning/evening, starts empty, shows the hint and sends p_backfill',async()=>{
 const {db,rpcCalls}=stub();
 const p=await mountKitchen({db,hash:'#temperaturen'});
 try{
  await p.wait(0);
  await p.click(p.button('Später erinnern (15 Min.)'));
  await p.click(p.button('Nachtragen'));
  assert.equal(dialog(p).querySelector('h2').textContent,'Temperaturen nachtragen');
  assert.ok(dialog(p).textContent.includes('Nur tatsächlich gemessene Werte eintragen (z. B. von Notizen). Nicht gemessene Tage leer lassen.'));
  const date=field(p,'Tag der Messung');
  assert.equal(date.min,'2026-11-06');
  assert.equal(date.value,'');
  for(const input of dialog(p).querySelectorAll('.haccp-input input'))assert.equal(input.value,'','backfill suggests a value');
  await type(p,date,'2026-11-12');
  await p.click([...dialog(p).querySelectorAll('[role="radio"]')].find(b=>b.textContent.includes('abends')));
  await type(p,field(p,'Kühlschrank Küche'),'5');
  await type(p,field(p,'Kürzel'),'MK');
  await p.click(p.button('Speichern'));
  const [call]=recorded(rpcCalls);
  assert.ok(call,'backfill not sent');
  assert.equal(call.args.p_backfill,true);
  assert.equal(call.args.p_round,'closing');
  assert.equal(call.args.p_business_date,'2026-11-12');
  assert.deepEqual(call.args.p_entries,[{deviceId:'dev-1',celsius:5,action:undefined}],'an empty device was sent');
 }finally{await p.done()}
});

test('kitchen page: without devices there is no reminder, and the tab says who sets them up',async()=>{
 const {db}=stub({devices:[]});
 const p=await mountKitchen({db,hash:'#temperaturen'});
 try{
  await p.wait(0);
  assert.equal(dialog(p),null);
  assert.ok(p.main().textContent.includes('Noch keine Kühlgeräte angelegt.'));
  assert.ok(!p.button('Geräte anlegen'),'the kitchen is offered device management');
  assert.ok(!p.main().textContent.includes('Verlauf'),'the kitchen sees the history tab');
 }finally{await p.done()}
});
