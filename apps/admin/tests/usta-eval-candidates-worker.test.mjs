// Usta-Testküche, learning from operation, in the admin Worker (docs/USTA_TESTKUECHE.md, migration 202611031701): a
// failed Usta answer is recorded as a scrubbed candidate with the service role (record_usta_eval_candidate_v1); a
// good answer, with or without stored proposals, records nothing; no customer data in what is recorded; a failing record never changes the answer. Mocked PostgREST and
// Anthropic API; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001',JWT='user-jwt-mock';
const CAT='1c000000-0000-4000-8000-000000000001',LINSEN='1d000000-0000-4000-8000-000000000001',BATCH='b0000000-0000-4000-8000-000000000001';
const env={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')},AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const catalog={role:'owner',productCount:1,categories:[{id:CAT,name:'Haupt',isActive:true}],
 products:[{id:LINSEN,name:'Linsen Teller',categoryId:CAT,priceCents:1200,taxRate:7,description:null,isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:true}],openProposals:[]};
const message=(content,stop)=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content,
 stop_reason:stop??(content.some(b=>b.type==='tool_use')?'tool_use':'end_turn'),usage:{input_tokens:900,output_tokens:60,cache_read_input_tokens:40,cache_creation_input_tokens:10}});
const QUESTION='Frau Lena Fiktiv (lena.fiktiv@example.com, 0170 1234567) sagt: Linsen Teller kostet jetzt 13,50';

async function call(path,body,{anthropic,candidate=()=>ok({recorded:true})}={}){
 const calls=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;const logs=[];
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const bodyText=input instanceof Request?await input.text():init.body;
  calls.push({path:url.pathname,host:url.host,body:bodyText,auth:Object.fromEntries(new Headers(input instanceof Request?input.headers:init.headers)).authorization});
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role:'owner',tenantActive:true});
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_access_v1'||url.pathname==='/rest/v1/rpc/kitchen_agent_access_v1')return ok({enabled:true,released:true,role:'owner'});
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_read_v1')return ok(catalog);
  if(url.pathname==='/rest/v1/rpc/usta_price_basis_v1')return ok({priceFactor:3,priceFeePercent:7,costs:[]});
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_orders_v1')return ok({role:'owner',receiptsEnabled:false,orders:[]});
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_day_overview_v1')return ok({});
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_budget_allows_v1')return ok({allowed:true});
  if(url.pathname==='/rest/v1/rpc/record_ai_usage_v1')return ok({recorded:true});
  if(url.pathname==='/rest/v1/rpc/record_agent_proposals_v1')return ok({batchId:BATCH,proposals:JSON.parse(bodyText).p_proposals.map((p,i)=>({id:`c0000000-0000-4000-8000-00000000000${i+1}`,
   kind:p.kind,targetId:LINSEN,payload:p.payload,before:{name:'Linsen Teller',priceCents:1200},status:'proposed'})),dropped:[]});
  if(url.pathname==='/rest/v1/rpc/record_usta_eval_candidate_v1')return candidate(JSON.parse(bodyText));
  if(url.host==='api.anthropic.com')return anthropic(JSON.parse(bodyText));
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request(`https://admin.koefteman.example${path}`,{method:'POST',
   headers:{'content-type':'application/json',authorization:`Bearer ${JWT}`},body:JSON.stringify({tenantId:TENANT,source:'ai',...body})}),env);
  const candidates=calls.filter(c=>c.path==='/rest/v1/rpc/record_usta_eval_candidate_v1');
  return {status:res.status,body:await res.json(),calls,logs,candidates:candidates.map(c=>({...JSON.parse(c.body),auth:c.auth}))};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const CHAT='/api/agent/sortiment/chat';
const noGuest=c=>{const all=JSON.stringify(c);for(const g of ['Lena Fiktiv','lena.fiktiv@example.com','0170 1234567'])assert.ok(!all.includes(g),`no ${g}: ${all}`)};

test('a refused answer becomes a candidate with the service role: scrubbed text, codes, tokens; the business by id only for its switch',async()=>{
 const r=await call(CHAT,{question:QUESTION,history:[{role:'user',content:'Hallo, hier Lena Fiktiv'},{role:'assistant',content:'Hallo!'}]},
  {anthropic:()=>message([],'refusal')});
 assert.equal(r.status,422);
 assert.equal(r.candidates.length,1);
 const c=r.candidates[0];
 assert.equal(c.auth,'Bearer service-mock');
 assert.equal(c.p_tenant_id,TENANT);
 assert.deepEqual([c.p_area,c.p_outcome,c.p_model,c.p_input_tokens,c.p_output_tokens,c.p_cache_write_tokens,c.p_cache_read_tokens,'p_batch_id' in c],
  ['sortiment','model_refused','anthropic:claude-haiku-5-5',900,60,10,40,false]);
 assert.match(c.p_request_text,/Linsen Teller kostet jetzt 13,50$/);
 assert.equal(c.p_history.length,2);
 assert.deepEqual(c.p_detail,{code:'model_refused'});
 noGuest(c);
});

test('an answer whose proposals are all stored records nothing',async()=>{
 const r=await call(CHAT,{question:QUESTION},{anthropic:()=>message([{type:'text',text:'Vorbereitet.'},{type:'tool_use',id:'t1',name:'propose_product_change',input:{product:'P1',priceEuro:13.5}}])});
 assert.equal(r.status,200);
 assert.equal(r.body.proposals.length,1);
 assert.equal(r.candidates.length,0);
});

test('proposals the checks leave out make a candidate (dropped)',async()=>{
 const r=await call(CHAT,{question:QUESTION},{anthropic:()=>message([{type:'text',text:'Vorbereitet.'},{type:'tool_use',id:'t1',name:'propose_product_change',input:{product:'P9',priceEuro:13.5}}])});
 assert.equal(r.status,200);
 assert.deepEqual(r.candidates.map(c=>[c.p_outcome,c.p_detail.dropped]),[['dropped',{unknown_product:1}]]);
});

test('a good answer without proposals records nothing; a failing record never changes the answer',async()=>{
 const quiet=await call(CHAT,{question:'Was kostet der Linsen Teller?'},{anthropic:()=>message([{type:'text',text:'**12,00 €**'}])});
 assert.equal(quiet.status,200);
 assert.equal(quiet.candidates.length,0);
 const broken=await call(CHAT,{question:QUESTION},{anthropic:()=>message([],'refusal'),candidate:()=>ok({message:'down'},500)});
 assert.equal(broken.status,422);
 assert.equal(broken.candidates.length,1);
 assert.ok(broken.logs.some(l=>l.includes('usta_eval_candidate_not_recorded')));
 assert.ok(!broken.logs.join('\n').includes('Lena'),'logs carry codes only');
});

test('orders: a refused question is a candidate of the area orders',async()=>{
 const r=await call('/api/agent/kitchen/chat',{question:'Was ist mit der Bestellung von Frau Lena Fiktiv, 0170 1234567?'},{anthropic:()=>message([],'refusal')});
 assert.equal(r.status,422);
 assert.deepEqual(r.candidates.map(c=>[c.p_area,c.p_outcome]),[['orders','model_refused']]);
 noGuest(r.candidates[0]);
});
