// Usta in Öffnungszeiten und Statistiken in the admin Worker (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md):
// POST /api/agent/hours/status|chat and /api/agent/stats/status|chat. Off unless the database opens the area for the
// caller (usta_hours_access_v1 / usta_stats_access_v1 under the caller's JWT); Öffnungszeiten for every role the matrix
// releases (proposals only with access propose), Statistiken for owner and admin. Reads run under the caller's JWT; the
// Worker never writes (no set_opening_hours_v1, add_closed_day_v1 or set_order_acceptance_v1 here); the budget is asked
// before and the tokens recorded as agent.hours / agent.stats. Mocked PostgREST and Anthropic API; synthetic data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const agentOn={...base,AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const message=content=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content,
 stop_reason:content.some(b=>b.type==='tool_use')?'tool_use':'end_turn',usage:{input_tokens:700,output_tokens:40,cache_read_input_tokens:0,cache_creation_input_tokens:0}});
const week=[1,2,3,4,5,6,7].map(w=>({weekday:w,closed:w===7,opens:w===7?null:'11:00',closes:w===7?null:'22:00'}));
const hoursRead={timezone:'Europe/Berlin',week,closedDays:[{day:'2099-12-24',note:'Heiligabend'}],status:{accepting_orders:true,state:'open',paused_until:null,next_opening_at:null}};
// A day a few days ahead (a closed day is taken from today up to a year ahead).
const SOON=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
const WRITES=['set_opening_hours_v1','add_closed_day_v1','remove_closed_day_v1','set_order_acceptance_v1'];

function harness({role='owner',hoursGate={enabled:true,released:true,role:'owner',access:'propose'},statsGate={enabled:true,released:true,role:'owner',access:'read'},
 demo={masked:false},revenue,anthropic}={}){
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
  if(call.rpc==='usta_hours_access_v1')return ok(hoursGate);
  if(call.rpc==='usta_stats_access_v1')return ok(statsGate);
  if(call.rpc==='get_tenant_demo_mode_v1')return ok(demo);
  if(call.rpc==='kitchen_agent_budget_allows_v1')return ok({allowed:true});
  if(call.rpc==='record_ai_usage_v1')return ok({recorded:true});
  if(call.rpc==='usta_hours_read_v1')return ok(hoursRead);
  if(call.rpc==='usta_hours_status_v1')return ok({accepting_orders:false,state:'closed',closedDay:null});
  if(call.rpc==='usta_stats_revenue_v1')return revenue?revenue(call.args):ok({orders:8,revenueCents:13850,averageCents:1731,notCounted:3,openOnline:{orders:1,revenueCents:1500},customerName:'Erika Mustermann'});
  if(call.rpc==='usta_stats_top_products_v1')return ok({products:[],others:{},quantity:0});
  if(call.rpc==='usta_stats_peak_hours_v1')return ok({days:1,orders:0,hours:[],weekdays:[]});
  throw new Error('unexpected request '+url);
 };
 return {calls,logs,fetch,rpcs:name=>calls.filter(c=>c.rpc===name)};
}
async function post(h,path,body,env){
 const prev=globalThis.fetch,keep={log:console.log,warn:console.warn,error:console.error};
 globalThis.fetch=h.fetch;for(const level of ['log','warn','error'])console[level]=(...a)=>h.logs.push(a.map(String).join(' '));
 try{
  const res=await worker.fetch(new Request(`https://admin.example${path}`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer user-jwt'},
   body:JSON.stringify({tenantId:TENANT,source:'admin_ui',...body})}),env);
  return {status:res.status,body:await res.json()};
 }finally{globalThis.fetch=prev;Object.assign(console,keep)}
}

test('hours status: every role the database releases; access propose or read; closed says why; asked under the caller',async()=>{
 const h=harness();
 assert.deepEqual((await post(h,'/api/agent/hours/status',{},agentOn)).body,{active:true,access:'propose',questions:true});
 assert.equal(h.rpcs('usta_hours_access_v1')[0].auth,'Bearer user-jwt');
 assert.deepEqual((await post(harness({role:'staff',hoursGate:{enabled:true,released:true,role:'staff',access:'read'}}),'/api/agent/hours/status',{},base)).body,
  {active:true,access:'read',questions:false});
 assert.deepEqual((await post(harness({role:'kitchen',hoursGate:{enabled:true,released:false}}),'/api/agent/hours/status',{},agentOn)).body,{active:false,reason:'role_not_released'});
 assert.deepEqual((await post(harness({hoursGate:{enabled:false,released:false}}),'/api/agent/hours/status',{},agentOn)).body,{active:false,reason:'agent_off'});
});

test('stats status: owner and admin only, before the database is asked',async()=>{
 for(const role of ['staff','cashier','kitchen']){const h=harness({role});assert.equal((await post(h,'/api/agent/stats/status',{},agentOn)).status,403,role);assert.equal(h.rpcs('usta_stats_access_v1').length,0)}
 assert.deepEqual((await post(harness({role:'admin'}),'/api/agent/stats/status',{},agentOn)).body,{active:true,questions:true});
 assert.deepEqual((await post(harness({statsGate:{enabled:false,released:false}}),'/api/agent/stats/status',{},agentOn)).body,{active:false,reason:'agent_off'});
});

test('hours chat: a proposal comes back as a card and nothing is written; read under the caller; recorded as agent.hours',async()=>{
 const h=harness({anthropic:(req,n)=>n===1
  ?message([{type:'tool_use',id:'t1',name:'propose_closing_day',input:{day:SOON,note:'Silvester'}}])
  :message([{type:'text',text:'Vorschlag steht als Karte bereit.'}])});
 const r=await post(h,'/api/agent/hours/chat',{question:'In drei Tagen bleiben wir zu.'},agentOn);
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(r.body.proposals,[{kind:'hours.closing_day',day:SOON,note:'Silvester'}]);
 assert.equal(h.rpcs('usta_hours_read_v1')[0].auth,'Bearer user-jwt');
 assert.deepEqual(h.rpcs('usta_hours_read_v1')[0].args,{p_tenant_id:TENANT});
 for(const fn of WRITES)assert.equal(h.rpcs(fn).length,0,fn);
 assert.deepEqual(h.rpcs('record_ai_usage_v1').map(c=>c.args.p_feature),['agent.hours','agent.hours']);
 const paths=h.calls.map(c=>c.rpc??c.host);
 assert.ok(paths.indexOf('kitchen_agent_budget_allows_v1')<paths.indexOf('api.anthropic.com'));
 assert.ok(!h.logs.join('\n').includes('Silvester'),'no note in the logs');
});

test('hours chat with read access: no propose tools offered, no cards',async()=>{
 const h=harness({role:'cashier',hoursGate:{enabled:true,released:true,role:'cashier',access:'read'},anthropic:()=>message([{type:'text',text:'Das ändern Inhaber oder Admin.'}])});
 const r=await post(h,'/api/agent/hours/chat',{question:'Mach montags um 10 auf.'},agentOn);
 assert.equal(r.status,200);assert.deepEqual(r.body.proposals,[]);
 assert.deepEqual(h.calls.find(c=>c.ai).ai.tools.map(t=>t.name),['opening_hours','closed_days','open_status']);
});

test('stats chat: sums under the caller, no customer data to the model, recorded as agent.stats; the area closed late ends it',async()=>{
 const h=harness({anthropic:(req,n)=>n===1
  ?message([{type:'tool_use',id:'t1',name:'revenue',input:{from:'2026-11-01',to:'2026-11-30',groupBy:'none'}}])
  :message([{type:'text',text:'November: **123,50 €** aus **7** Bestellungen.'}])});
 const r=await post(h,'/api/agent/stats/chat',{question:'Wie lief der November?'},agentOn);
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.answer,'November: **123,50 €** aus **7** Bestellungen.');
 const [read]=h.rpcs('usta_stats_revenue_v1');
 assert.equal(read.auth,'Bearer user-jwt');
 assert.deepEqual(read.args,{p_tenant_id:TENANT,p_from:'2026-11-01',p_to:'2026-11-30',p_group_by:'none'});
 const sent=JSON.stringify(h.calls.filter(c=>c.ai).map(c=>c.ai));
 assert.ok(!sent.includes('Erika'),'no customer');assert.match(sent,/138,50 €/);assert.match(sent,/davonOnlineNochOffen.*15,00 €/);
 assert.deepEqual(h.rpcs('record_ai_usage_v1').map(c=>c.args.p_feature),['agent.stats','agent.stats']);
 const late=harness({revenue:()=>ok({code:'42501',hint:'agent_off',message:'off'},403),
  anthropic:()=>message([{type:'tool_use',id:'t1',name:'revenue',input:{from:'2026-11-01',to:'2026-11-30',groupBy:'none'}}])});
 const l=await post(late,'/api/agent/stats/chat',{question:'Umsatz November?'},agentOn);
 assert.equal(l.status,403);assert.equal(l.body.code,'agent_off');
});

test('chat refusals: model off, role outside the area, Statistiken not for service; a key never reaches the model',async()=>{
 assert.equal((await post(harness(),'/api/agent/hours/chat',{question:'x'},base)).body.code,'agent_disabled');
 const kitchen=await post(harness({role:'kitchen',hoursGate:{enabled:true,released:false}}),'/api/agent/hours/chat',{question:'Offen?'},agentOn);
 assert.equal(kitchen.status,403);assert.equal(kitchen.body.code,'role_not_released');
 assert.equal((await post(harness({role:'staff'}),'/api/agent/stats/chat',{question:'Umsatz?'},agentOn)).status,403);
 const key=harness({anthropic:()=>{throw new Error('no model call')}});
 const k=await post(key,'/api/agent/stats/chat',{question:'Mein Stripe Key ist sk_live_51HxyzFAKEFAKEFAKE0000'},agentOn);
 assert.equal(k.status,200);assert.equal(key.calls.filter(c=>c.ai).length,0);
});
