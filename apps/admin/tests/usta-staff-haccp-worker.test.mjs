// Usta in Arbeitszeiten and HACCP in the admin Worker (docs/USTA_ARBEITSZEITEN_HACCP.md): POST /api/agent/staff/status
// and /chat, /api/agent/haccp/status and /chat. Owners and admins only; off unless the database opens the area for the
// caller (usta_staff_access_v1 / usta_haccp_access_v1 under the caller's JWT). The log is read under the caller's JWT and
// shaped as the monthly list does (shifts, hints, where each one stands); the model sees placeholders for the employees
// and no id; a change comes back as a card (proposals), nothing is written here; the Vorführ-Modus masks the names;
// budget before every call, tokens recorded as agent.staff / agent.haccp. Mocked PostgREST and Anthropic API; synthetic
// data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const data=await loadModule('../src/staffAgentData.ts');
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001';
const AYSE='5a000000-0000-4000-8000-000000000001',BEN='5a000000-0000-4000-8000-000000000002';
const ALARM='7a000000-0000-4000-8000-000000000001',DEVICE='6d000000-0000-4000-8000-000000000001';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const agentOn={...base,AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const open={enabled:true,released:true,role:'owner',access:'propose'};
const message=content=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content,
 stop_reason:content.some(b=>b.type==='tool_use')?'tool_use':'end_turn',usage:{input_tokens:700,output_tokens:40,cache_read_input_tokens:0,cache_creation_input_tokens:0}});
const ago=h=>new Date(Date.now()-h*3_600_000).toISOString();
// usta_staff_time_v1: Ayse in for 3 hours; Ben's Kommen two days ago without Gehen (older than 16 hours: Gehen fehlt).
const log=()=>({timeZone:'Europe/Berlin',serverTime:new Date().toISOString(),
 staff:[{id:AYSE,firstName:'Ayse',lastName:'Kaya',hasPin:true},{id:BEN,firstName:'Ben',lastName:'Lutz',hasPin:false}],
 entries:[{id:'5e000000-0000-4000-8000-000000000001',seq:1,staffRecordId:AYSE,kind:'clock_in',occurredAt:ago(3),origin:'clock',replacesId:null,isVoid:false,enteredAt:ago(3)},
  {id:'5e000000-0000-4000-8000-000000000002',seq:2,staffRecordId:BEN,kind:'clock_in',occurredAt:ago(50),origin:'clock',replacesId:null,isVoid:false,enteredAt:ago(50)}]});
const overview=()=>({timeZone:'Europe/Berlin',today:'2026-12-02',devices:[{id:DEVICE,name:'Kühlung 1',kind:'cooling',maxCelsius:7,sensor:true,
  last:{celsius:9.1,at:ago(0.3),source:'sensor',round:'spot',outOfLimit:true,backfill:false,unchanged:false,day:'2026-12-02'},today:{count:1,min:9.1,max:9.1,outOfLimit:1,manual:0}}],
 alarms:[{id:ALARM,deviceName:'Kühlung 1',kind:'out_of_range',limitCelsius:7,startedAt:ago(1),raisedAt:ago(0.5),endedAt:null,lastCelsius:9.1,peakCelsius:9.4,lastReadingAt:ago(0.3),
  valuesUnchanged:false,closedAt:null,hasAction:false,closedAutomatically:false}],core:[]});

function harness({role='owner',gate=open,demo={masked:false},time,anthropic}={}){
 const calls=[],logs=[];
 const fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const headers=new Headers(input instanceof Request?input.headers:init.headers);
  const body=input instanceof Request?await input.text():init.body;
  const call={host:url.host,path:url.pathname,method:init.method??'GET',auth:headers.get('authorization'),body};
  calls.push(call);
  if(url.host==='api.anthropic.com'){call.ai=JSON.parse(body);return anthropic(call.ai,calls.filter(c=>c.ai).length)}
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role,tenantActive:true});
  call.rpc=url.pathname.split('/').pop();call.args=body?JSON.parse(body):null;
  if(call.rpc==='usta_staff_access_v1'||call.rpc==='usta_haccp_access_v1')return ok(gate);
  if(call.rpc==='get_tenant_demo_mode_v1')return ok(demo);
  if(call.rpc==='kitchen_agent_budget_allows_v1')return ok({allowed:true});
  if(call.rpc==='record_ai_usage_v1')return ok({recorded:true});
  if(call.rpc==='usta_staff_time_v1')return time?time(call.args):ok(log());
  if(call.rpc==='usta_haccp_overview_v1')return ok(overview());
  if(call.rpc==='usta_haccp_readings_v1')return ok({from:call.args.p_from,to:call.args.p_to,days:[],outOfLimit:[]});
  throw new Error('unexpected request '+url);
 };
 return {calls,logs,fetch,rpcs:name=>calls.filter(c=>c.rpc===name),ai:()=>calls.filter(c=>c.ai).map(c=>c.ai)};
}
async function post(h,path,body,env){
 const prev=globalThis.fetch,keep={log:console.log,warn:console.warn,error:console.error};
 globalThis.fetch=h.fetch;for(const level of ['log','warn','error'])console[level]=(...a)=>h.logs.push(a.map(String).join(' '));
 try{
  const res=await worker.fetch(new Request(`https://admin.example${path}`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer user-jwt'},
   body:JSON.stringify({tenantId:TENANT,source:'ai',...body})}),env);
  return {status:res.status,body:await res.json()};
 }finally{globalThis.fetch=prev;Object.assign(console,keep)}
}
// The placeholder the model got for a person (from <team> of the first request).
const textOf=m=>typeof m.content==='string'?m.content:m.content.map(b=>b.text??'').join('');
const placeholderOf=(req,nr)=>JSON.parse(textOf(req.messages[0]).match(/<team>\n(.*)\n<\/team>/s)[1]).find(t=>t.nr===nr).wer;

test('status of both areas: owner and admin only; closed says inactive; propose or read and questions as the platform has them',async()=>{
 for(const area of ['staff','haccp']){
  const path=`/api/agent/${area}/status`,fn=`usta_${area}_access_v1`;
  for(const role of ['kitchen','cashier','staff','driver']){const h=harness({role});assert.equal((await post(h,path,{},agentOn)).status,403,role);assert.equal(h.rpcs(fn).length,0)}
  assert.deepEqual((await post(harness({gate:{enabled:false,released:false}}),path,{},agentOn)).body,{active:false,reason:'agent_off'});
  assert.deepEqual((await post(harness({gate:{enabled:true,released:false}}),path,{},agentOn)).body,{active:false,reason:'role_not_released'});
  const h=harness({role:'admin'});
  assert.deepEqual((await post(h,path,{},agentOn)).body,{active:true,access:'propose',questions:true});
  assert.equal(h.rpcs(fn)[0].auth,'Bearer user-jwt','the gate is asked under the caller');
  assert.deepEqual((await post(harness({gate:{...open,access:'read'}}),path,{},base)).body,{active:true,access:'read',questions:false});
 }
});

test('staff chat: the log read under the caller, names as placeholders, no id; a missing Gehen comes back as a card; metered as agent.staff',async()=>{
 const h=harness({anthropic:(req,n)=>n===1
  ?message([{type:'tool_use',id:'p1',name:'propose_time_fix',input:{action:'add',staff:'M2',kind:'clock_out',day:new Date(Date.now()-48*3_600_000).toISOString().slice(0,10),time:'00:00',reason:'Gehen vergessen'}}])
  :message([{type:'text',text:`${placeholderOf(h.ai()[0],'M1')} ist da. Bei ${placeholderOf(h.ai()[0],'M2')} fehlt Gehen, die Karte liegt bereit.`}])});
 const r=await post(h,'/api/agent/staff/chat',{question:'Wer ist da und wo fehlt Gehen?'},agentOn);
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.answer,'Ayse Kaya ist da. Bei Ben Lutz fehlt Gehen, die Karte liegt bereit.');
 assert.equal(r.body.proposals.length,1);
 assert.deepEqual({...r.body.proposals[0],entry:{kind:r.body.proposals[0].entry.kind}},{kind:'time.add',staffId:BEN,staffName:'Ben Lutz',entry:{kind:'clock_out'},reason:'Gehen vergessen'});
 const [read]=h.rpcs('usta_staff_time_v1');
 assert.equal(read.auth,'Bearer user-jwt');assert.deepEqual(Object.keys(read.args).sort(),['p_from','p_tenant_id','p_to']);
 const sent=JSON.stringify(h.ai());
 for(const leak of ['Ayse','Kaya','Ben','Lutz',AYSE,BEN,'5e000000',TENANT])assert.ok(!sent.includes(leak),leak);
 assert.match(sent,/Gehen fehlt/);
 assert.deepEqual(h.ai()[0].tools.map(t=>t.name),['staff_hours','staff_shifts','propose_shift','propose_time_fix']);
 assert.deepEqual(h.rpcs('record_ai_usage_v1').map(c=>c.args.p_feature),['agent.staff','agent.staff']);
 assert.equal(h.calls.filter(c=>c.rpc==='correct_staff_time_v1').length,0,'nothing written by the Worker');
 assert.ok(!h.logs.join('\n').match(/Ayse|Lutz|Gehen vergessen/),'no name or reason in the log');
});

test('staff chat: read access gets no propose tools and no cards; the Vorführ-Modus masks names; refusals',async()=>{
 const read=harness({gate:{...open,access:'read'},anthropic:()=>message([{type:'text',text:'Nur lesen.'}])});
 const rr=await post(read,'/api/agent/staff/chat',{question:'Wer ist da?'},agentOn);
 assert.deepEqual(rr.body.proposals,[]);assert.deepEqual(read.ai()[0].tools.map(t=>t.name),['staff_hours','staff_shifts']);
 const masked=harness({demo:{masked:true},anthropic:()=>message([{type:'text',text:`${placeholderOf(masked.ai()[0],'M1')} ist da.`}])});
 assert.equal((await post(masked,'/api/agent/staff/chat',{question:'Wer ist da?'},agentOn)).body.answer,'A*** ist da.');
 assert.equal((await post(harness(),'/api/agent/staff/chat',{question:'x'},base)).body.code,'agent_disabled');
 for(const role of ['kitchen','cashier']){const h=harness({role});assert.equal((await post(h,'/api/agent/staff/chat',{question:'x'},agentOn)).status,403)}
 const closed=await post(harness({gate:{enabled:false,released:false}}),'/api/agent/staff/chat',{question:'x'},agentOn);
 assert.equal(closed.status,403);assert.equal(closed.body.code,'agent_off');assert.match(closed.body.error,/Arbeitszeiten/);
 const late=harness({time:()=>ok({code:'42501',hint:'agent_off',message:'off'},403),anthropic:()=>{throw new Error('no model call')}});
 const l=await post(late,'/api/agent/staff/chat',{question:'Wer ist da?'},agentOn);
 assert.equal(l.status,403);assert.equal(l.body.code,'agent_off');
});

test('haccp chat: the overview under the caller, no id to the model; an alarm\'s action as a card; metered as agent.haccp',async()=>{
 const h=harness({anthropic:(req,n)=>n===1
  ?message([{type:'tool_use',id:'p1',name:'propose_alarm_action',input:{alarm:'A1',action:'Tür war offen, geschlossen, nach 30 Min. 5,2 °C'}}])
  :message([{type:'text',text:'Kühlung 1 ist zu warm (9,1 °C). Die Karte liegt bereit.'}])});
 const r=await post(h,'/api/agent/haccp/chat',{question:'Kühlung 1 war offen, jetzt wieder zu. Schließ den Alarm.'},agentOn);
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.proposals.length,1);
 assert.equal(r.body.proposals[0].alarmId,ALARM);assert.equal(r.body.proposals[0].action,'Tür war offen, geschlossen, nach 30 Min. 5,2 °C');
 assert.equal(h.rpcs('usta_haccp_overview_v1')[0].auth,'Bearer user-jwt');
 const sent=JSON.stringify(h.ai());
 for(const leak of [ALARM,DEVICE,'7a000000','6d000000'])assert.ok(!sent.includes(leak),leak);
 assert.ok(textOf(h.ai()[0].messages[0]).includes('"nr":"A1"'));
 assert.deepEqual(h.rpcs('record_ai_usage_v1').map(c=>c.args.p_feature),['agent.haccp','agent.haccp']);
 assert.equal(h.calls.filter(c=>c.rpc==='close_haccp_sensor_alarm_v1').length,0,'nothing written by the Worker');
});

test('staffViewOf: the shifts of the period from the entries that count (a voided and a replaced row left out), hints, where each one stands',()=>{
 const now=new Date('2026-12-02T09:00:00Z');
 const e=(n,staff,kind,at,extra={})=>({id:`5e000000-0000-4000-8000-00000000000${n}`,seq:n,staffRecordId:staff,kind,occurredAt:at,origin:'clock',replacesId:null,isVoid:false,enteredAt:at,...extra});
 const v=data.staffViewOf({timeZone:'Europe/Berlin',staff:[{id:AYSE,firstName:'Ayse',lastName:'Kaya',hasPin:true},{id:BEN,firstName:'Ben',lastName:'Lutz',hasPin:false}],
  entries:[e(1,BEN,'clock_in','2026-12-01T07:00:00Z'),e(2,BEN,'clock_out','2026-12-01T15:00:00Z'),
   e(3,BEN,'clock_out','2026-12-01T19:00:00Z',{origin:'correction',replacesId:'5e000000-0000-4000-8000-000000000002'}),
   e(4,AYSE,'clock_in','2026-12-02T06:00:00Z'),e(5,AYSE,'break_start','2026-12-02T08:30:00Z'),
   e(6,AYSE,'clock_in','2026-11-29T06:00:00Z'),e(7,AYSE,'clock_out','2026-11-29T07:00:00Z',{isVoid:true})]},{from:'2026-11-30',to:'2026-12-02'},now);
 assert.deepEqual(v.staff.map(s=>[s.firstName,s.state,s.since]),[['Ayse','break','2026-12-02T08:30:00Z'],['Ben','out',null]]);
 assert.deepEqual(v.shifts.map(s=>[s.date,s.status,s.workMinutes,s.corrected,s.hints]),[
  ['2026-12-01','complete',720,true,['über 10 Std. (§ 3 ArbZG)','Pause zu kurz (§ 4 ArbZG)']],['2026-12-02','running',150,false,[]]]);
 assert.deepEqual(v.shifts[0].entries.map(x=>x.kind),['clock_in','clock_out']);
 assert.equal(v.shifts[0].entries[1].at,'2026-12-01T19:00:00Z','the correction counts, the replaced row does not');
});
