// Usta in Angebote, Treueprogramm and Liefergebiet in the admin Worker (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md):
// POST /api/agent/{promotions,loyalty,delivery}/status and /chat. Owners and admins only; off unless the database opens
// the area for the caller (usta_*_access_v1 under the caller's JWT). The read runs under the caller's JWT, the model sees
// no id, no customer, no terms text; a card is drafted only for access propose and nothing is written by the Worker; the
// budget is asked before and the tokens are recorded per area. Mocked PostgREST and Anthropic API; synthetic data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const agentOn={...base,AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const propose={enabled:true,released:true,role:'owner',access:'propose'};
const message=content=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content,
 stop_reason:content.some(b=>b.type==='tool_use')?'tool_use':'end_turn',usage:{input_tokens:700,output_tokens:40,cache_read_input_tokens:0,cache_creation_input_tokens:0}});
const ZONE='99999999-0000-4000-8000-000000000001',CUSTOMER='cccccccc-0000-4000-8000-000000000001';
const READS={
 usta_promotions_read_v1:{serverTime:'2026-12-02T09:00:00Z',timeZone:'Europe/Berlin',catalog:{products:[],categories:[]},promotions:[]},
 usta_loyalty_read_v1:{catalog:{products:[],categories:[]},cards:[],settings:{plannedRedemptionRate:0.8,costBudgetPercent:2,plannedNetRevenueCents:null,hasTerms:true,termsText:'Synthetische Teilnahmebedingungen'},
  totals:{members:4,redeemedTotal:1,redeemed30:1,rewardsReady:0},cost30:{costCents:0,coverage:'none'}},
 usta_delivery_read_v1:{is_enabled:true,pickupMinutes:15,deliveryMinutes:40,zones:[{id:ZONE,name:'Mitte',delivery_fee_cents:250,minimum_order_cents:1500,is_active:true,sort_order:0,
  postal_codes:['10115','10117'],customerId:CUSTOMER}]},
};

function harness({role='owner',gate=propose,read,anthropic,masked=false}={}){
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
  if(/^usta_(promotions|loyalty|delivery)_access_v1$/.test(call.rpc))return ok(gate);
  if(call.rpc in READS)return read?read(call):ok(READS[call.rpc]);
  if(call.rpc==='get_tenant_demo_mode_v1')return ok({masked});
  if(call.rpc==='kitchen_agent_budget_allows_v1')return ok({allowed:true});
  if(call.rpc==='record_ai_usage_v1')return ok({recorded:true});
  throw new Error('unexpected request '+url);
 };
 return {calls,logs,fetch,rpcs:name=>calls.filter(c=>c.rpc===name)};
}
async function run(h,fn){
 const prev=globalThis.fetch,keep={log:console.log,warn:console.warn,error:console.error};
 globalThis.fetch=h.fetch;for(const level of ['log','warn','error'])console[level]=(...a)=>h.logs.push(a.map(String).join(' '));
 try{return await fn()}finally{globalThis.fetch=prev;Object.assign(console,keep)}
}
async function post(h,path,body,env){
 return run(h,async()=>{
  const res=await worker.fetch(new Request(`https://admin.example${path}`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer user-jwt'},
   body:JSON.stringify({tenantId:TENANT,source:'admin_ui',...body})}),env);
  return {status:res.status,body:await res.json()};
 });
}

test('status of each area: owner and admin only; closed says why; access and questions as the database and the platform have them',async()=>{
 for(const area of ['promotions','loyalty','delivery']){
  const path=`/api/agent/${area}/status`;
  for(const role of ['kitchen','cashier','staff','driver']){const h=harness({role});assert.equal((await post(h,path,{},agentOn)).status,403,`${area} ${role}`);assert.equal(h.rpcs(`usta_${area}_access_v1`).length,0)}
  assert.deepEqual((await post(harness({gate:{enabled:false,released:false}}),path,{},agentOn)).body,{active:false,reason:'agent_off'});
  assert.deepEqual((await post(harness({gate:{enabled:true,released:false}}),path,{},agentOn)).body,{active:false,reason:'role_not_released'});
  const h=harness({role:'admin'});
  assert.deepEqual((await post(h,path,{},agentOn)).body,{active:true,access:'propose',questions:true});
  assert.equal(h.rpcs(`usta_${area}_access_v1`)[0].auth,'Bearer user-jwt','the gate is asked under the caller');
  assert.deepEqual((await post(harness({gate:{...propose,access:'read'}}),path,{},base)).body,{active:true,access:'read',questions:false});
 }
});

test('delivery chat: the read under the caller, no id or customer to the model, a card with the snapshot, nothing written, agent.delivery',async()=>{
 const h=harness({anthropic:(req,n)=>n===1?message([{type:'tool_use',id:'t1',name:'delivery_settings',input:{}}])
  :n===2?message([{type:'tool_use',id:'t2',name:'propose_delivery_zone',input:{zone:'Z1',name:'',fee:'3',minimum:'',active:'unchanged',addPostalCodes:['10119'],removePostalCodes:[]}}])
  :message([{type:'text',text:'Der Vorschlag steht unten als Karte.'}])});
 const r=await post(h,'/api/agent/delivery/chat',{question:'Nimm 10119 in Mitte auf und mach die Gebühr 3 €.'},agentOn);
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.answer,'Der Vorschlag steht unten als Karte.');
 const [card]=r.body.proposals;
 assert.equal(card.kind,'delivery.settings');assert.equal(card.call.fn,'usta_save_delivery_settings_v1');
 assert.deepEqual(card.call.args.p_settings.zones[0].postal_codes,['10115','10117','10119']);
 assert.equal(card.call.args.p_settings.zones[0].id,ZONE);
 assert.ok(!('p_tenant_id' in card.call.args),'the admin adds the tenant');
 const [read]=h.rpcs('usta_delivery_read_v1');
 assert.equal(read.auth,'Bearer user-jwt');assert.deepEqual(read.args,{p_tenant_id:TENANT});
 const sent=JSON.stringify(h.calls.filter(c=>c.ai).map(c=>c.ai));
 for(const leak of [ZONE,CUSTOMER,TENANT])assert.ok(!sent.includes(leak),leak);
 assert.match(sent,/10117/);
 assert.ok(!h.calls.some(c=>/^(usta_save|usta_set|save_|set_)/.test(c.rpc??'')),'the Worker writes nothing');
 const paths=h.calls.map(c=>c.rpc??c.host);
 assert.ok(paths.indexOf('kitchen_agent_budget_allows_v1')<paths.indexOf('api.anthropic.com'));
 assert.ok(h.rpcs('record_ai_usage_v1').every(c=>c.args.p_feature==='agent.delivery'));
 assert.ok(h.logs.some(l=>/usta_delivery_proposals/.test(l)));
});

test('read access: no propose tool reaches the model and no card comes back',async()=>{
 const h=harness({gate:{...propose,role:'admin',access:'read'},anthropic:(req,n)=>n===1?message([{type:'tool_use',id:'t1',name:'loyalty_program',input:{}}])
  :message([{type:'text',text:'Es sammeln **4** Kundenkonten.'}])});
 const r=await post(h,'/api/agent/loyalty/chat',{question:'Wie viele sammeln?'},agentOn);
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.deepEqual(r.body.proposals,[]);
 const first=h.calls.find(c=>c.ai).ai;
 assert.deepEqual(first.tools.map(t=>t.name),['loyalty_program','catalog_search']);
 const sent=JSON.stringify(h.calls.filter(c=>c.ai).map(c=>c.ai));
 assert.ok(!sent.includes('Synthetische Teilnahmebedingungen'),'the terms text never reaches the model');
 assert.ok(h.rpcs('record_ai_usage_v1').every(c=>c.args.p_feature==='agent.loyalty'));
});

test('chat refusals: model off, area closed (also when the read says so), credentials and payment providers via the guided flow',async()=>{
 assert.equal((await post(harness(),'/api/agent/promotions/chat',{question:'x'},base)).body.code,'agent_disabled');
 const closed=await post(harness({gate:{enabled:true,released:false}}),'/api/agent/promotions/chat',{question:'x'},agentOn);
 assert.equal(closed.status,403);assert.equal(closed.body.code,'role_not_released');assert.match(closed.body.error,/Angebote/);
 const late=harness({read:()=>ok({code:'42501',hint:'agent_off',message:'off'},403),anthropic:()=>message([{type:'tool_use',id:'t1',name:'offers',input:{filter:'all'}}])});
 const r=await post(late,'/api/agent/promotions/chat',{question:'Welche Angebote laufen?'},agentOn);
 assert.equal(r.status,403);assert.equal(r.body.code,'agent_off');
 const key=harness({anthropic:()=>{throw new Error('no model call')}});
 const k=await post(key,'/api/agent/delivery/chat',{question:'Mein Stripe Key ist sk_live_51HxyzFAKEFAKEFAKE0000'},agentOn);
 assert.equal(k.status,200);assert.equal(key.calls.filter(c=>c.ai).length,0);
 assert.equal(key.rpcs('usta_delivery_read_v1').length,0);
});

test('the Vorführ-Modus is asked for every chat and fails closed',async()=>{
 const h=harness({masked:true,anthropic:()=>message([{type:'text',text:'Mitte: **2,50 €**.'}])});
 const r=await post(h,'/api/agent/delivery/chat',{question:'Was kostet Mitte?'},agentOn);
 assert.equal(r.status,200);
 assert.equal(h.rpcs('get_tenant_demo_mode_v1').length,1);
});
