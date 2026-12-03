// Usta in Belege in the admin Worker (docs/USTA_BELEGE.md): POST /api/agent/belege/status, /upload and /chat. Owners and
// admins only; off unless the database opens the area for the caller (usta_belege_access_v1 under the caller's JWT). The
// chat's upload files a Beleg exactly as Belege does (the bytes checked, the private bucket with the service role,
// register_accounting_document_v1 as the person with source ai), also when the receipt AI is off ("Auslesen ist aus");
// questions read sums under the caller's JWT, the model sees no file, path or id, the budget is asked before and the
// tokens recorded as agent.belege. Mocked PostgREST, Storage and Anthropic API; synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;
const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const agentOn={...base,AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const readingOn={...agentOn,DOCUMENT_AI_PROVIDER:'anthropic'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const PDF=new TextEncoder().encode('%PDF-1.7\nSynthetischer Beleg Lieferant Muster\n');
const open={enabled:true,released:true,role:'owner',access:'propose'};
const message=content=>ok({id:'msg_1',type:'message',role:'assistant',model:'claude-haiku-5-5',content,
 stop_reason:content.some(b=>b.type==='tool_use')?'tool_use':'end_turn',usage:{input_tokens:700,output_tokens:40,cache_read_input_tokens:0,cache_creation_input_tokens:0}});

function harness({role='owner',gate=open,register,totals,anthropic,receiptEmail=null}={}){
 const calls=[],logs=[];
 const fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const headers=new Headers(input instanceof Request?input.headers:init.headers);
  const body=input instanceof Request?await input.text():init.body;
  const call={host:url.host,path:url.pathname,method:init.method??'GET',auth:headers.get('authorization'),body};
  calls.push(call);
  if(url.host==='api.anthropic.com'){call.ai=JSON.parse(body);return anthropic(call.ai,calls.filter(c=>c.ai).length)}
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role,tenantActive:true});
  if(url.pathname==='/storage/v1/bucket/accounting-documents')return ok({id:'accounting-documents',public:false});
  if(url.pathname.startsWith('/storage/v1/object/')){call.storage=`${call.method} ${url.pathname}`;return call.method==='DELETE'?ok([]):ok({Key:'x'})}
  call.rpc=url.pathname.split('/').pop();call.args=body?JSON.parse(body):null;
  if(call.rpc==='usta_belege_access_v1')return ok(gate);
  if(call.rpc==='get_accounting_document_settings_v1')return ok({receiptEmail});
  if(call.rpc==='register_accounting_document_v1')return register?register(call.args):ok({id:call.args.p_document_id,status:'review',documentType:'receipt_unspecified',
   extractionStatus:call.args.p_ai_ready?'pending':'unavailable',fileName:call.args.p_file_name,path:call.args.p_path,hints:[]});
  if(call.rpc==='claim_integration_jobs_v1')return ok([]);
  if(call.rpc==='queue_waiting_accounting_documents_v1')return ok(0);
  if(call.rpc==='kitchen_agent_budget_allows_v1')return ok({allowed:true});
  if(call.rpc==='record_ai_usage_v1')return ok({recorded:true});
  if(call.rpc==='usta_receipt_totals_v1')return totals?totals(call.args):ok({count:2,totalCents:17850,vatCents:2850,netCents:15000,toCheck:1,approved:1,sent:0,
   id:'0b000000-0000-4000-8000-000000000001',path:'x/0b.pdf'});
  if(call.rpc==='usta_receipt_latest_v1')return ok({receipts:[]});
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
async function upload(h,env,{bytes=PDF,name='beleg-synthetisch.pdf'}={}){
 const form=new FormData();form.set('tenantId',TENANT);form.set('source','admin_ui');if(bytes)form.set('file',new File([bytes],name,{type:'application/pdf'}));
 const waits=[];
 return run(h,async()=>{
  const res=await worker.fetch(new Request('https://admin.example/api/agent/belege/upload',{method:'POST',headers:{authorization:'Bearer user-jwt'},body:form}),env,{waitUntil:p=>waits.push(p)});
  await Promise.all(waits);
  return {status:res.status,body:await res.json()};
 });
}
const STATUS='/api/agent/belege/status',CHAT='/api/agent/belege/chat';

test('status: owner and admin only; the area closed says inactive; questions, reading and sending as the platform has them',async()=>{
 for(const role of ['kitchen','cashier','staff']){const h=harness({role});assert.equal((await post(h,STATUS,{},agentOn)).status,403,role);assert.equal(h.rpcs('usta_belege_access_v1').length,0)}
 assert.deepEqual((await post(harness({gate:{enabled:false,released:false}}),STATUS,{},agentOn)).body,{active:false,reason:'agent_off'});
 assert.deepEqual((await post(harness({gate:{enabled:true,released:false}}),STATUS,{},agentOn)).body,{active:false,reason:'role_not_released'});
 const h=harness({role:'admin'});
 assert.deepEqual((await post(h,STATUS,{},agentOn)).body,{active:true,questions:true,reading:false,sending:false});
 assert.equal(h.rpcs('usta_belege_access_v1')[0].auth,'Bearer user-jwt','the gate is asked under the caller');
 assert.deepEqual((await post(harness(),STATUS,{},readingOn)).body,{active:true,questions:true,reading:true,sending:false});
 assert.deepEqual((await post(harness(),STATUS,{},base)).body,{active:true,questions:false,reading:false,sending:false},'filing works without the model');
 const lex=harness({receiptEmail:'belege@lexware.invalid'});
 assert.deepEqual((await post(lex,STATUS,{},readingOn)).body,{active:true,questions:true,reading:true,sending:true},'the Lexware address set: the card can send');
 assert.equal(lex.rpcs('get_accounting_document_settings_v1')[0].auth,'Bearer user-jwt');
});

test('upload: filed as Belege files it (service role, the person as actor, source ai, kind open); the card has no path',async()=>{
 const h=harness();
 const r=await upload(h,readingOn);
 assert.equal(r.status,201);
 assert.equal(r.body.reading,true);
 assert.equal(r.body.receipt.extractionStatus,'pending');
 assert.equal(r.body.receipt.fileName,'beleg-synthetisch.pdf');
 assert.ok(!('path' in r.body.receipt),'no storage path to the browser card');
 const [reg]=h.rpcs('register_accounting_document_v1');
 assert.equal(reg.auth,'Bearer service-mock');
 assert.equal(reg.args.p_actor_user_id,USER);assert.equal(reg.args.p_source,'ai');assert.equal(reg.args.p_document_type,'receipt_unspecified');
 assert.equal(reg.args.p_ai_ready,true);assert.equal(reg.args.p_sensitive,false);
 assert.match(reg.args.p_path,new RegExp(`^${TENANT}/[0-9a-f-]{36}\\.pdf$`));
 assert.equal(h.calls.filter(c=>c.storage?.startsWith('POST')).length,1,'stored once');
 assert.ok(h.calls.some(c=>c.rpc==='claim_integration_jobs_v1'),'reading started at once');
 assert.ok(!h.logs.join('\n').includes('beleg-synthetisch'),'no file name in the logs');
});

test('upload with the receipt AI off: filed all the same, reading false',async()=>{
 const h=harness();
 const r=await upload(h,agentOn);
 assert.equal(r.status,201);
 assert.equal(r.body.reading,false);
 assert.equal(h.rpcs('register_accounting_document_v1')[0].args.p_ai_ready,false);
});

test('upload refusals: closed area, wrong role, not a document, a mail; nothing stored',async()=>{
 for(const [h,status] of [[harness({gate:{enabled:false,released:false}}),403],[harness({role:'kitchen'}),403]]){
  assert.equal((await upload(h,agentOn)).status,status);
  assert.equal(h.calls.filter(c=>c.storage||c.rpc==='register_accounting_document_v1').length,0);
 }
 const exe=harness();
 const r=await upload(exe,agentOn,{bytes:new TextEncoder().encode('MZ not a receipt'),name:'x.exe'});
 assert.equal(r.status,415);assert.equal(exe.calls.filter(c=>c.storage||c.rpc==='register_accounting_document_v1').length,0);
 const msg=harness();
 const cfb=new Uint8Array(1024);cfb.set([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
 const m=await upload(msg,agentOn,{bytes:cfb,name:'mail.msg'});
 assert.equal(m.status,415);assert.equal(m.body.code,'mail_in_belege');
});

test('chat: sums read under the caller, no id or path to the model, budget before, recorded as agent.belege',async()=>{
 const h=harness({anthropic:(req,n)=>n===1
  ?message([{type:'tool_use',id:'t1',name:'receipt_totals',input:{from:'2026-11-01',to:'2026-11-30',groupBy:'none',supplier:'Le Patron'}}])
  :message([{type:'text',text:'Le Patron im November: **178,50 €** brutto.'}])});
 const r=await post(h,CHAT,{question:'Was hat Le Patron im November gekostet?'},agentOn);
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.answer,'Le Patron im November: **178,50 €** brutto.');
 const [read]=h.rpcs('usta_receipt_totals_v1');
 assert.equal(read.auth,'Bearer user-jwt');
 assert.deepEqual(read.args,{p_tenant_id:TENANT,p_from:'2026-11-01',p_to:'2026-11-30',p_group_by:'none',p_supplier:'Le Patron',p_category:null});
 const sent=JSON.stringify(h.calls.filter(c=>c.ai).map(c=>c.ai));
 for(const leak of ['0b000000','x/0b.pdf',TENANT])assert.ok(!sent.includes(leak),leak);
 assert.match(sent,/178,50 €/);
 const paths=h.calls.map(c=>c.rpc??c.host);
 assert.ok(paths.indexOf('kitchen_agent_budget_allows_v1')<paths.indexOf('api.anthropic.com'));
 assert.deepEqual(h.rpcs('record_ai_usage_v1').map(c=>c.args.p_feature),['agent.belege','agent.belege']);
});

test('chat refusals: model off, area closed (also when the read says so), a key in the question never reaches the model',async()=>{
 assert.equal((await post(harness(),CHAT,{question:'x'},base)).body.code,'agent_disabled');
 const closed=await post(harness({gate:{enabled:true,released:false}}),CHAT,{question:'x'},agentOn);
 assert.equal(closed.status,403);assert.equal(closed.body.code,'role_not_released');
 const late=harness({totals:()=>ok({code:'42501',hint:'agent_off',message:'off'},403),
  anthropic:()=>message([{type:'tool_use',id:'t1',name:'receipt_totals',input:{from:'2026-11-01',to:'2026-11-30',groupBy:'none'}}])});
 const r=await post(late,CHAT,{question:'Summe November?'},agentOn);
 assert.equal(r.status,403);assert.equal(r.body.code,'agent_off');
 const key=harness({anthropic:()=>{throw new Error('no model call')}});
 const k=await post(key,CHAT,{question:'Mein Lexware API-Key ist sk_live_51HxyzFAKEFAKEFAKE0000'},agentOn);
 assert.equal(k.status,200);assert.equal(key.calls.filter(c=>c.ai).length,0);
});
