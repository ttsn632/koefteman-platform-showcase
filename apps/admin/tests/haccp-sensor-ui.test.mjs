// Funk-Thermometer on the HACCP page (src/Haccp.tsx, docs/HACCP_TEMPERATUREN.md): an open sensor alarm stands on top of
// the day for everyone who records temperatures and is closed with its corrective action and initials; a device with a
// thermometer shows its last value; owners connect SwitchBot (token and secret leave the form and are never shown
// again) and map a thermometer to a cold store. jsdom with a Supabase stub and a mocked admin Worker; synthetic data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mountComponent} from './mount-shell.mjs';

const T='aaaaaaaa-0000-4000-8000-00000000000a';
const HOURS=[1,2,3,4,5,6,7].map(weekday=>({weekday,is_closed:false,opens_at:'00:00:00',closes_at:'23:59:00'}));
const DEVICES=[
 {id:'dev-1',name:'Tiefkühltruhe',kind:'freezer',max_celsius:-18,is_active:true,sort_order:1,external_id:'D1A2B3C4D5E6',sensor_provider:'switchbot',sensor_name:'Truhe'},
 {id:'dev-2',name:'Kühlschrank Küche',kind:'cooling',max_celsius:7,is_active:true,sort_order:2,external_id:null,sensor_provider:null,sensor_name:null},
];
const minutesAgo=m=>new Date(Date.now()-m*60000).toISOString();
const ALARM={id:'alarm-1',device_id:'dev-1',device_name:'Tiefkühltruhe',kind:'out_of_range',limit_celsius:-18,started_at:minutesAgo(50),raised_at:minutesAgo(20),
 last_celsius:-9.4,peak_celsius:-8.8,last_reading_at:minutesAgo(5),ended_at:null,closed_at:null,closed_by_name:null,closed_role:null,corrective_action:null,values_unchanged:false};
const SENSOR={id:'r-1',tenant_id:T,device_id:'dev-1',device_name:'Tiefkühltruhe',kind:'device',round:'spot',celsius:-9.4,limit_celsius:-18,out_of_limit:true,
 corrective_action:null,source:'sensor',measured_at:minutesAgo(5),entered_at:minutesAgo(5),is_backfill:false,recorded_role:null,recorded_by_name:null};

function fakeDb({alarms=[ALARM],readings=[SENSOR],status={connected:false,status:null,connectedAt:null,lastSuccessAt:null,lastErrorCode:null,callsToday:0,dailyLimit:10000,mappedDevices:1}}={}){
 const rpcs=[];
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin'}).format(new Date());
 const results={tenants:{timezone:'Europe/Berlin'},tenant_opening_hours:HOURS,haccp_devices:DEVICES,haccp_settings:null,haccp_sensor_alarms:alarms,
  haccp_temperature_readings:readings.map(r=>({...r,business_date:today}))};
 const db={rpcs,status,
  auth:{getSession:async()=>({data:{session:{access_token:'user-jwt'}}})},
  from(table){
   const q={};let op='select';
   for(const m of ['select','eq','neq','in','order','limit','gte','lt','is','not','or','filter','range'])q[m]=()=>q;
   for(const m of ['insert','update','upsert'])q[m]=()=>{op=m;return q};
   q.maybeSingle=async()=>({data:Array.isArray(results[table])?null:results[table]??null,error:null});
   q.then=(resolve,reject)=>Promise.resolve({data:op==='select'?(Array.isArray(results[table])?results[table]:[]):null,error:null}).then(resolve,reject);
   return q},
  async rpc(name,args){
   rpcs.push({name,args});
   if(name==='get_haccp_sensor_status_v1')return {data:db.status,error:null};
   if(name==='close_haccp_sensor_alarm_v1'){results.haccp_sensor_alarms=[];return {data:{closed:true},error:null}}
   return {data:null,error:null};
  },
 };
 return db;
}

async function withWorker(handler,run){
 const original=globalThis.fetch;const calls=[];
 globalThis.fetch=async(path,init)=>{calls.push({path:String(path),headers:init.headers,body:JSON.parse(init.body)});return handler(String(path))};
 try{return await run(calls)}finally{globalThis.fetch=original}
}
const json=body=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});

async function type(page,input,text){
 assert.ok(input,'input to type into');
 const {act}=await import('react');
 const proto=input.tagName==='TEXTAREA'?page.win.HTMLTextAreaElement.prototype:input.tagName==='SELECT'?page.win.HTMLSelectElement.prototype:page.win.HTMLInputElement.prototype;
 await act(async()=>{Object.getOwnPropertyDescriptor(proto,'value').set.call(input,text);input.dispatchEvent(new page.win.Event(input.tagName==='SELECT'?'change':'input',{bubbles:true}))});
 await act(()=>new Promise(resolve=>setTimeout(resolve,0)));
}
const labelled=(page,text)=>{const l=page.$$('label').find(x=>x.textContent.trim().startsWith(text));return l&&page.doc.getElementById(l.htmlFor)};
const tab=(page,name)=>page.$$('[role="tab"]').find(t=>t.textContent.trim()===name);

test('kitchen: an open alarm on top of the day; the corrective action is required and saved with the initials',async()=>{
 const db=fakeDb();
 const page=await mountComponent('Haccp.tsx',{db,tenantId:T,role:'kitchen',tenantName:'Testbetrieb'});
 try{
  const panel=page.$('.haccp-alarms');
  assert.ok(panel,'no alarm panel');
  assert.match(panel.textContent,/Alarme der Funk-Thermometer \(1\)/);
  assert.match(panel.textContent,/Tiefkühltruhe.*über dem Grenzwert/);
  assert.match(panel.textContent,/-9,4 °C seit/);
  // The day table: the thermometer's last value in its own column.
  const row=page.$$('.haccp-today tbody tr').find(r=>r.textContent.includes('Tiefkühltruhe'));
  assert.match(row.textContent,/Funk: Truhe/);assert.match(row.textContent,/-9,4 °C/);
  await page.click(page.button('Maßnahme eintragen'));
  await type(page,labelled(page,'Kürzel'),'AK');
  await page.click(page.button('Speichern'));
  assert.equal(db.rpcs.filter(r=>r.name==='close_haccp_sensor_alarm_v1').length,0,'saved without an action');
  assert.equal(labelled(page,'Maßnahme').required,true,'the action is not required');
  await type(page,labelled(page,'Maßnahme'),'Deckel war offen, geschlossen; Ware geprüft');
  await page.click(page.button('Speichern'));
  const close=db.rpcs.find(r=>r.name==='close_haccp_sensor_alarm_v1');
  assert.deepEqual(close.args,{p_tenant_id:T,p_alarm_id:'alarm-1',p_action:'Deckel war offen, geschlossen; Ware geprüft',p_initials:'AK',p_source:'admin_ui'});
  assert.equal(page.$('.haccp-alarms'),null,'alarm still shown');
  assert.equal(db.rpcs.filter(r=>r.name==='get_haccp_sensor_status_v1').length,0,'kitchen reads the connection');
 }finally{await page.done()}
});

test('owner: connect SwitchBot (credentials cleared, never shown again), then map a thermometer to a cold store',async()=>{
 const db=fakeDb({alarms:[],readings:[]});
 await withWorker(()=>json({devices:[{id:'C1A2B3C4D5E6',name:'Kühlung Küche',type:'MeterPlus',cloud:true},{id:'D1A2B3C4D5E6',name:'Truhe',type:'WoIOSensor',cloud:true}]}),async calls=>{
  const page=await mountComponent('Haccp.tsx',{db,tenantId:T,role:'owner',tenantName:'Testbetrieb'});
  try{
   await page.click(tab(page,'Geräte'));
   const panel=()=>page.$('.haccp-sensors');
   assert.ok(panel(),'no SwitchBot panel');
   const token=labelled(page,'Token'),secret=labelled(page,'Secret');
   assert.equal(token.type,'password');assert.equal(secret.type,'password');
   await type(page,token,'TESTTOKEN0123456789abcdef');
   await type(page,secret,'TESTSECRET01');
   db.status={...db.status,connected:true,status:'connected',connectedAt:minutesAgo(0)};
   await page.click(page.button('Verbinden'));
   const connect=calls.find(c=>c.path==='/api/haccp/switchbot/connect');
   assert.equal(connect.headers.authorization,'Bearer user-jwt');
   assert.deepEqual(connect.body,{token:'TESTTOKEN0123456789abcdef',secret:'TESTSECRET01',tenantId:T,source:'admin_ui'});
   assert.ok(!page.doc.body.innerHTML.includes('TESTSECRET01')&&!page.doc.body.innerHTML.includes('TESTTOKEN0123456789abcdef'),'credentials still on the page');
   assert.match(panel().textContent,/Verbunden\. 2 Thermometer gefunden/);
   assert.match(panel().textContent,/verbunden/);
   const select=page.$$('.haccp-sensor-map select').find(s=>s.getAttribute('aria-label')==='Kühlgerät für Kühlung Küche');
   assert.equal(select.value,'');
   assert.equal(page.$$('.haccp-sensor-map select').find(s=>s.getAttribute('aria-label')==='Kühlgerät für Truhe').value,'dev-1');
   await type(page,select,'dev-2');
   const map=db.rpcs.find(r=>r.name==='set_haccp_device_sensor_v1');
   assert.deepEqual(map.args,{p_tenant_id:T,p_device_id:'dev-2',p_external_id:'C1A2B3C4D5E6',p_sensor_name:'Kühlung Küche',p_source:'admin_ui'});
   assert.match(panel().textContent,/Kühlung Küche misst jetzt Kühlschrank Küche/);
   assert.ok(labelled(page,'Alarm, wenn zu warm'),'alarm delay setting');
  }finally{await page.done()}
 });
});

test('kitchen: a missing alarm with unchanged values says so and points to sensor, battery and hub',async()=>{
 const stale={...ALARM,id:'alarm-2',kind:'missing',started_at:minutesAgo(80),last_celsius:-21.5,peak_celsius:null,values_unchanged:true};
 const dead={...ALARM,id:'alarm-3',device_id:'dev-2',device_name:'Kühlschrank Küche',kind:'missing',started_at:minutesAgo(80),last_celsius:4,peak_celsius:null};
 const db=fakeDb({alarms:[stale,dead]});
 const page=await mountComponent('Haccp.tsx',{db,tenantId:T,role:'kitchen',tenantName:'Testbetrieb'});
 try{
  const items=page.$$('.haccp-alarm').map(li=>li.textContent);
  const staleText=items.find(t=>t.includes('Tiefkühltruhe')),deadText=items.find(t=>t.includes('Kühlschrank Küche'));
  assert.ok(staleText&&deadText,items.join(' | '));
  assert.ok(staleText.includes('Werte unverändert seit '),staleText);
  assert.ok(staleText.includes('(immer -21,5 °C). Sensor, Batterie und Hub prüfen'),staleText);
  assert.ok(!/Kein Wert|WLAN/.test(staleText),staleText);
  assert.ok(deadText.includes('Kein Wert seit ')&&deadText.includes('Batterie, Hub und WLAN prüfen'),deadText);
 }finally{await page.done()}
});

test('staff: no SwitchBot settings, but the open alarm',async()=>{
 const db=fakeDb();
 const page=await mountComponent('Haccp.tsx',{db,tenantId:T,role:'staff',tenantName:'Testbetrieb'});
 try{
  assert.ok(page.$('.haccp-alarms'));
  assert.equal(page.$('.haccp-sensors'),null);
  assert.equal(db.rpcs.filter(r=>r.name==='get_haccp_sensor_status_v1').length,0);
 }finally{await page.done()}
});
