// Admin chat of the Wissenskern (docs/WISSENSKERN.md) in the admin Worker: POST /api/knowledge/chat. Owners and admins
// only, off until the platform switches it on, the search runs under the caller's JWT, question and sources reach
// Vertex only pseudonymised (EU host), the answer comes back restored with sources, and the log line carries codes
// only; the tenant's AI budget is asked (service role) before the first Vertex call and the paid calls are recorded.
// Mocked PostgREST, Google OAuth and Vertex; synthetic data; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001',JWT='user-jwt-mock';
const EMAIL='erika.beispiel@example.invalid',IBAN='DE89370400440532013000';
const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const KEY=JSON.stringify({type:'service_account',client_email:'chat@koefteman-test.iam.gserviceaccount.com',private_key:privateKey.export({type:'pkcs8',format:'pem'})});
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const on={...base,KNOWLEDGE_CHAT_ENABLED:'true',KNOWLEDGE_CHAT_MODEL:'claude-test-model',KNOWLEDGE_VERTEX_PROJECT:'koefteman-test',KNOWLEDGE_VERTEX_LOCATION:'eu',
 KNOWLEDGE_VERTEX_CREDENTIALS:KEY,KNOWLEDGE_EMBEDDINGS_ENABLED:'true',KNOWLEDGE_VERTEX_MODEL:'gemini-embedding-001'};
const EMBED_PATH='/v1/projects/koefteman-test/locations/eu/publishers/google/models/gemini-embedding-001:predict';
const embedded=()=>ok({predictions:[{embeddings:{values:Array(3072).fill(0.1),statistics:{token_count:6}}}]});
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const hits=[{chunkId:'c1',documentId:'d1',page:2,chunkIndex:1,content:`Metro Tomaten 24,00 EUR, Rückfragen an ${EMAIL}, IBAN ${IBAN}`,score:0.4,
 document:{type:'invoice',supplierName:'Metro',documentDate:'2026-10-03',invoiceNumber:'R-9',fileName:'Metro.pdf'}}];

async function call(env,body,{role='owner',vertex,embed=embedded,budget={allowed:true,reason:null}}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(String(input));
  calls.push({url:String(url),auth:init.headers?.authorization,body:init.body});
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role,tenantActive:true});
  if(url.pathname==='/rest/v1/rpc/search_knowledge_chunks_v1')return ok({hits});
  if(url.pathname==='/rest/v1/rpc/ai_budget_allows_v1')return ok(budget);
  if(url.pathname==='/rest/v1/rpc/record_ai_usage_v1')return ok({recorded:true});
  if(String(url)==='https://oauth2.googleapis.com/token')return ok({access_token:'google-token',expires_in:3600});
  if(url.host==='aiplatform.eu.rep.googleapis.com'&&url.pathname===EMBED_PATH)return embed(JSON.parse(init.body));
  if(url.host==='aiplatform.eu.rep.googleapis.com')return vertex(JSON.parse(init.body));
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request('https://admin.koefteman.example/api/knowledge/chat',{method:'POST',
   headers:{'content-type':'application/json',authorization:`Bearer ${JWT}`},body:JSON.stringify({tenantId:TENANT,source:'admin_ui',...body})}),env);
  return {status:res.status,retryAfter:res.headers.get('retry-after'),body:await res.json(),calls,logs};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}

test('off by default: owners get 503 chat_disabled and nothing leaves for a model or the search',async()=>{
 const r=await call(base,{question:'Was kosteten Tomaten?'});
 assert.equal(r.status,503);assert.equal(r.body.code,'chat_disabled');
 assert.deepEqual(r.calls.map(c=>new URL(c.url).pathname),['/rest/v1/rpc/get_tenant_access_v1']);
 const line=JSON.parse(r.logs.find(l=>l.includes('api_request')));
 assert.deepEqual([line.route,line.errorClass,line.reason],['/api/knowledge/chat','config_missing','disabled']);
});

test('chat on but embeddings off: 503 chat_disabled before any search, embedding or model call',async()=>{
 const {KNOWLEDGE_EMBEDDINGS_ENABLED,...noEmbeddings}=on;
 const r=await call(noEmbeddings,{question:'Was kosteten Tomaten?'},{vertex:()=>{throw new Error('model called')}});
 assert.equal(r.status,503);assert.equal(r.body.code,'chat_disabled');
 assert.deepEqual(r.calls.map(c=>new URL(c.url).pathname),['/rest/v1/rpc/get_tenant_access_v1']);
 const line=JSON.parse(r.logs.find(l=>l.includes('api_request')));
 assert.deepEqual([line.errorClass,line.reason],['config_missing','embeddings_disabled']);
});

test('embedding service down: 503 search_unavailable with a message, no search and no model call',async()=>{
 const r=await call(on,{question:'Was kosteten Tomaten?'},{embed:()=>new Response('{}',{status:503}),vertex:()=>{throw new Error('model called')}});
 assert.equal(r.status,503);assert.equal(r.body.code,'search_unavailable');assert.match(r.body.error,/Suche/);
 assert.ok(!r.calls.some(c=>c.url.endsWith('/rpc/search_knowledge_chunks_v1')),'searched');
 assert.ok(!r.calls.some(c=>c.url.includes(':rawPredict')),'model called');
});

test('staff and other roles are refused before config, search or model',async()=>{
 for(const role of ['staff','cashier','kitchen','driver']){
  const r=await call(on,{question:'Tomaten?'},{role});
  assert.equal(r.status,403);assert.equal(r.calls.length,1);
 }
});

test('on: search under the caller JWT, Vertex EU sees only placeholders, the answer comes back restored with sources',async()=>{
 const question=`Was haben Tomaten gekostet und wer ist ${EMAIL}?`;
 let prompt,embeddedText;
 const r=await call(on,{question},{embed:body=>{embeddedText=body.instances[0].content;return embedded()},vertex:body=>{prompt=body;
  const email=body.messages[0].content.match(/EMAIL_\d+/)[0];
  return ok({content:[{type:'text',text:`Tomaten kosteten 24,00 EUR, Kontakt ${email} [1].`}],stop_reason:'end_turn',usage:{input_tokens:50,output_tokens:12}})}});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.answer,`Tomaten kosteten 24,00 EUR, Kontakt ${EMAIL} [1].`);
 assert.ok(!('mode' in r.body));
 assert.ok(!embeddedText.includes(EMAIL),'embedded question carries the e-mail address');
 assert.deepEqual(r.body.sources.map(s=>[s.n,s.cited,s.chunkId,s.documentId,s.page,s.supplierName]),[[1,true,'c1','d1',2,'Metro']]);
 const search=r.calls.find(c=>c.url.endsWith('/rpc/search_knowledge_chunks_v1'));
 assert.equal(search.auth,`Bearer ${JWT}`,'search not under the caller JWT');
 const args=JSON.parse(search.body);
 assert.deepEqual(Object.keys(args).sort(),['p_embedding_model','p_limit','p_query_embedding','p_tenant_id']);
 assert.deepEqual([args.p_tenant_id,args.p_embedding_model,args.p_limit,args.p_query_embedding.length],[TENANT,'vertex:gemini-embedding-001',8,3072]);
 const vertex=r.calls.find(c=>c.url.includes(':rawPredict'));
 assert.equal(vertex.url,'https://aiplatform.eu.rep.googleapis.com/v1/projects/koefteman-test/locations/eu/publishers/anthropic/models/claude-test-model:rawPredict');
 assert.equal(vertex.auth,'Bearer google-token');
 assert.equal(prompt.anthropic_version,'vertex-2023-10-16');
 for(const value of [EMAIL,IBAN])assert.ok(!vertex.body.includes(value),`Vertex request carries ${value}`);
 for(const value of [EMAIL,IBAN,'Tomaten'])assert.ok(!r.logs.some(l=>l.includes(value)),`log carries ${value}`);
});

test('model and check failures map to German errors with codes; nothing of the answer is shown or logged',async()=>{
 const limited=await call(on,{question:'Tomaten?'},{vertex:()=>new Response('{}',{status:429,headers:{'retry-after':'20'}})});
 assert.deepEqual([limited.status,limited.body.code,limited.retryAfter],[429,'chat_rate_limited','20']);
 const leaked=await call(on,{question:'Tomaten?'},{vertex:()=>ok({content:[{type:'text',text:`Schreib an ${EMAIL}.`}],stop_reason:'end_turn',usage:{}})});
 assert.deepEqual([leaked.status,leaked.body.code],[502,'answer_check_failed']);
 assert.ok(!JSON.stringify(leaked.body).includes(EMAIL)&&!leaked.logs.some(l=>l.includes(EMAIL)));
 const empty=await call(on,{question:'  '},{vertex:()=>{throw new Error('model called')}});
 assert.deepEqual([empty.status,empty.body.code],[400,'invalid_question']);
});

test('AI budget: asked under the service role before any Vertex call; used up -> 429 budget_exhausted, nothing sent to Vertex',async()=>{
 const r=await call(on,{question:'Was kosteten Tomaten?'},{budget:{allowed:false,reason:'budget_exhausted',message:'aufgebraucht'},
  embed:()=>{throw new Error('embedded')},vertex:()=>{throw new Error('model called')}});
 assert.equal(r.status,429);assert.equal(r.body.code,'budget_exhausted');
 const guard=r.calls.find(c=>c.url.endsWith('/rest/v1/rpc/ai_budget_allows_v1'));
 assert.equal(guard.auth,'Bearer service-mock');assert.deepEqual(JSON.parse(guard.body),{p_tenant_id:TENANT});
 assert.ok(!r.calls.some(c=>new URL(c.url).host==='aiplatform.eu.rep.googleapis.com'),'Vertex called');
 assert.ok(!r.calls.some(c=>c.url.endsWith('/rpc/record_ai_usage_v1')),'usage recorded without a call');
});

test('AI budget: an answered question records the chat call and the question embedding (counts only, service role)',async()=>{
 const r=await call(on,{question:'Was kosteten Tomaten?'},{vertex:()=>ok({content:[{type:'text',text:'Tomaten kosteten 24,00 EUR [1].'}],stop_reason:'end_turn',usage:{input_tokens:50,output_tokens:12}})});
 assert.equal(r.status,200,JSON.stringify(r.body));
 const paths=r.calls.map(c=>new URL(c.url).pathname);
 assert.ok(paths.indexOf('/rest/v1/rpc/ai_budget_allows_v1')<paths.findIndex(p=>p===EMBED_PATH),'guard after the embedding');
 const records=r.calls.filter(c=>c.url.endsWith('/rpc/record_ai_usage_v1'));
 assert.ok(records.every(c=>c.auth==='Bearer service-mock'));
 assert.deepEqual(records.map(c=>JSON.parse(c.body)),[
  {p_tenant_id:TENANT,p_feature:'chat',p_model:'vertex:claude-test-model',p_input_tokens:50,p_output_tokens:12,p_request_id:null},
  {p_tenant_id:TENANT,p_feature:'embedding',p_model:'vertex:gemini-embedding-001',p_input_tokens:6,p_output_tokens:0,p_request_id:null}]);
 assert.ok(!records.some(c=>c.body.includes('Tomaten')),'text in a usage record');
});
