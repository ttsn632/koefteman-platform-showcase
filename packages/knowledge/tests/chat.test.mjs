// Wissenskern part 2: the privacy hook of the indexer (default @koefteman/privacy), the search client
// (search_knowledge_chunks_v1), Claude through Vertex AI in the EU (config, request, errors) and the admin chat pipeline
// (pseudonymise -> search -> model -> check -> restore -> citations). Fake embedder, fake search, fake model and fake
// fetch; synthetic data only; no network. Acceptance: nothing that reaches a model carries a clear name, e-mail
// address, phone number or IBAN; the search gets only the embedding of the pseudonymised question.
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {load} from './load.mjs';
import {load as loadIntegrations} from '../../integrations/tests/load.mjs';

const {knowledgeIndexHandler,DOCUMENT_INDEXABLE}=await load('indexer.ts');
const {privacyPseudonymizeHook}=await load('privacy.ts');
const {knowledgeRpcSearch,KnowledgeSearchError}=await load('search.ts');
const {vertexChatConfig,createVertexChatModel,ChatModelError,ANTHROPIC_VERTEX_VERSION}=await load('claude-vertex.ts');
const {answerKnowledgeQuestion,citedNumbers,NO_SOURCES_ANSWER,CHAT_SYSTEM_PROMPT}=await load('chat.ts');
const {unmeteredUsage}=await load('usage.ts');
const {EmbeddingError}=await load('embeddings.ts');
const {runOutbox}=await loadIntegrations('outbox.ts');

const EMAIL='max.mustermann@example.invalid',IBAN='DE89 3704 0044 0532 0130 00',PHONE='0176 12345678',NAME='Max Mustermann';
const CLEAR=[EMAIL,IBAN,IBAN.replace(/\s/g,''),PHONE,NAME,'Mustermann'];
const noClear=(text,what)=>{for(const value of CLEAR)assert.ok(!text.includes(value),`${what} carries ${value}`)};

// ---------------------------------------------------------------------------------------------------------------
// Indexer: embeddings from pseudonymised text by default
// ---------------------------------------------------------------------------------------------------------------
test('indexer: without an explicit hook @koefteman/privacy pseudonymises every chunk; the stored chunk keeps the original',async()=>{
 const text=`Metro Deutschland GmbH\nAnsprechpartner ${NAME}, ${EMAIL}, Tel. ${PHONE}\nIBAN ${IBAN}\nTomaten 12,00 EUR`;
 const calls=[];
 const store={subject:async()=>({indexable:true,subject:{documentType:'invoice',textHash:'a'.repeat(64),pages:[{page:1,text}]}}),
  state:async()=>({chunks:0,sourceTextHash:null,embeddingModel:null,chunkerVersion:null,consistent:true}),
  replace:async input=>{calls.push(input);return {stored:true,chunks:input.chunks.length}},remove:async()=>0};
 const seen=[];
 const embedder={model:'fake:embedder-1',dimensions:3072,embed:async(texts,purpose)=>{seen.push(...texts);return {vectors:texts.map(()=>Array(3072).fill(0.1)),tokenCounts:texts.map(()=>5)}}};
 const finished=[];
 await runOutbox({store:{claim:async()=>[{id:'j',tenantId:'t1',provider:'knowledge',kind:DOCUMENT_INDEXABLE,subjectType:'accounting_document',subjectId:'d1',payload:{},attempts:1,maxAttempts:8,leaseToken:'l'}],
  finish:async(_,r)=>{finished.push(r);return r.outcome}},handlers:{[DOCUMENT_INDEXABLE]:knowledgeIndexHandler({store,embedder,meter:{allows:async()=>({allowed:true,reason:null}),record:async()=>{}}})}});
 assert.equal(finished[0].outcome,'succeeded',JSON.stringify(finished[0]));
 assert.ok(seen.length>0);
 for(const t of seen){noClear(t,'embedded text');assert.match(t,/Tomaten 12,00 EUR/);assert.match(t,/EMAIL_\d+/);assert.match(t,/IBAN_\d+/)}
 assert.equal(calls[0].chunks[0].content.includes(EMAIL),true,'stored chunk keeps the original wording');
 assert.ok(!JSON.stringify(finished[0]).includes('Mustermann'),'result carries content');
});

test('privacy hook: answers pseudonymised text, refuses an empty one, fails closed',async()=>{
 const hook=privacyPseudonymizeHook();
 const safe=await hook({tenantId:'t',subjectType:'accounting_document',subjectId:'d',page:1,text:`Kontakt ${EMAIL}`});
 assert.ok('text' in safe);noClear(safe.text,'hook');
 assert.deepEqual(await hook({tenantId:'t',subjectType:'accounting_document',subjectId:'d',page:1,text:'   '}),{refused:'empty'});
 const broken=privacyPseudonymizeHook({nameDetectors:[{name:'boom',kind:'person',find(){throw new Error('x')}}]});
 assert.deepEqual(await broken({tenantId:'t',subjectType:'accounting_document',subjectId:'d',page:1,text:'Herr Beispiel'}),{refused:'pseudonymization_failed'});
});

// ---------------------------------------------------------------------------------------------------------------
// Search client
// ---------------------------------------------------------------------------------------------------------------
const hit=(over={})=>({chunkId:'c1',documentId:'d1',page:2,chunkIndex:1,content:'Tomaten 24,00 EUR',score:0.93,
 document:{type:'invoice',supplierName:'Metro',documentDate:'2026-10-03',invoiceNumber:null,fileName:'Metro.pdf'},...over});

test('search: calls search_knowledge_chunks_v1 with embedding and model only; checks the answer',async()=>{
 const calls=[];
 const search=knowledgeRpcSearch(async(name,args)=>{calls.push([name,args]);return {hits:[hit()]}});
 const vec=Array(3072).fill(0.5);
 assert.deepEqual(await search({tenantId:'t1',embedding:vec,embeddingModel:'fake:embedder-1'}),{hits:[hit()]});
 assert.deepEqual(calls[0],['search_knowledge_chunks_v1',{p_tenant_id:'t1',p_query_embedding:vec,p_embedding_model:'fake:embedder-1',p_limit:8}]);
 await search({tenantId:'t1',embedding:vec,embeddingModel:'fake:embedder-1',limit:3});
 assert.deepEqual(calls[1][1],{p_tenant_id:'t1',p_query_embedding:vec,p_embedding_model:'fake:embedder-1',p_limit:3});
 for(const bad of [null,{hits:null},{hits:[{chunkId:1}]},{hits:[hit({document:null})]}]){
  await assert.rejects(knowledgeRpcSearch(async()=>bad)({tenantId:'t1',embedding:vec,embeddingModel:'fake:embedder-1'}),KnowledgeSearchError);
 }
});

// ---------------------------------------------------------------------------------------------------------------
// Claude through Vertex AI (EU)
// ---------------------------------------------------------------------------------------------------------------
const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const KEY=JSON.stringify({type:'service_account',client_email:'chat@koefteman-test.iam.gserviceaccount.com',private_key:privateKey.export({type:'pkcs8',format:'pem'})});
const chatEnv=(over={})=>({KNOWLEDGE_CHAT_ENABLED:'true',KNOWLEDGE_CHAT_MODEL:'claude-test-model',KNOWLEDGE_VERTEX_PROJECT:'koefteman-test',
 KNOWLEDGE_VERTEX_LOCATION:'eu',KNOWLEDGE_VERTEX_CREDENTIALS:KEY,...over});

test('chat config: off unless switched on and complete; only eu; a Claude model id from the settings; key never in a refusal',()=>{
 assert.deepEqual(vertexChatConfig({}),{refused:'disabled'});
 assert.deepEqual(vertexChatConfig(chatEnv({KNOWLEDGE_CHAT_ENABLED:'yes'})),{refused:'disabled'});
 assert.deepEqual(vertexChatConfig(chatEnv({KNOWLEDGE_CHAT_MODEL:''})),{refused:'not_configured'});
 assert.deepEqual(vertexChatConfig(chatEnv({KNOWLEDGE_VERTEX_LOCATION:'europe-west3'})),{refused:'location_not_allowed'});
 assert.deepEqual(vertexChatConfig(chatEnv({KNOWLEDGE_VERTEX_LOCATION:'global'})),{refused:'location_not_allowed'});
 assert.deepEqual(vertexChatConfig(chatEnv({KNOWLEDGE_CHAT_MODEL:'gemini-pro'})),{refused:'model_not_allowed'});
 assert.deepEqual(vertexChatConfig(chatEnv({KNOWLEDGE_VERTEX_PROJECT:'X'})),{refused:'invalid_project'});
 assert.deepEqual(vertexChatConfig(chatEnv({KNOWLEDGE_VERTEX_CREDENTIALS:'{"type":"user"}'})),{refused:'invalid_credentials'});
 const ok=vertexChatConfig(chatEnv());
 assert.equal(ok.config.host,'aiplatform.eu.rep.googleapis.com');assert.equal(ok.config.model,'claude-test-model');
});

const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
const token=Object.assign(async()=>'tok',{invalidate(){token.dropped=true}});

test('chat model: rawPredict on the eu host, model in the URL, Anthropic body with the Vertex version; text and usage back',async()=>{
 const {config}=vertexChatConfig(chatEnv());
 const seen=[];
 const model=createVertexChatModel(config,{accessToken:token,fetch:async(url,init)=>{seen.push({url,init});
  return json({content:[{type:'text',text:'Antwort [1]'}],stop_reason:'end_turn',usage:{input_tokens:120,output_tokens:9}})}});
 assert.equal(model.model,'vertex:claude-test-model');
 const out=await model.complete({system:'S',messages:[{role:'user',content:'F'}],maxTokens:100});
 assert.deepEqual(out,{text:'Antwort [1]',inputTokens:120,outputTokens:9});
 assert.equal(seen[0].url,'https://aiplatform.eu.rep.googleapis.com/v1/projects/koefteman-test/locations/eu/publishers/anthropic/models/claude-test-model:rawPredict');
 assert.equal(seen[0].init.headers.authorization,'Bearer tok');
 assert.deepEqual(JSON.parse(seen[0].init.body),{anthropic_version:ANTHROPIC_VERTEX_VERSION,max_tokens:100,system:'S',messages:[{role:'user',content:'F'}]});
 assert.equal(ANTHROPIC_VERTEX_VERSION,'vertex-2023-10-16');
});

test('chat model errors: rate limit, auth (token dropped), temporary, rejected, refusal, truncated, wrong shape; no content',async()=>{
 const {config}=vertexChatConfig(chatEnv());
 const cases=[[()=>json({},429,{'retry-after':'30'}),'chat_rate_limited',30],[()=>json({},403),'chat_auth'],[()=>json({},503),'chat_unavailable'],
  [()=>{throw new TypeError('net')},'chat_unavailable'],[()=>json({error:'not found'},404),'chat_rejected'],
  [()=>json({content:[],stop_reason:'refusal'}),'chat_refused'],[()=>json({content:[{type:'text',text:'halb'}],stop_reason:'max_tokens'}),'chat_truncated'],
  [()=>json({foo:1}),'chat_invalid_response'],[()=>json({content:[{type:'text',text:'  '}],stop_reason:'end_turn'}),'chat_invalid_response']];
 for(const [respond,code,retry] of cases){
  token.dropped=false;
  const model=createVertexChatModel(config,{accessToken:token,fetch:async()=>respond()});
  const error=await model.complete({system:'S',messages:[{role:'user',content:'geheim'}],maxTokens:10}).catch(e=>e);
  assert.ok(error instanceof ChatModelError,code);assert.equal(error.code,code);
  if(retry)assert.equal(error.retryAfterSeconds,retry);
  if(code==='chat_auth')assert.equal(token.dropped,true,'token not dropped');
  assert.ok(!String(error.message).includes('geheim'));
 }
 const failingToken=async()=>{throw new EmbeddingError('embedding_auth',{status:400})};
 const e=await createVertexChatModel(config,{accessToken:failingToken,fetch:async()=>json({})}).complete({system:'S',messages:[],maxTokens:1}).catch(x=>x);
 assert.equal(e.code,'chat_auth');
});

// ---------------------------------------------------------------------------------------------------------------
// Chat pipeline
// ---------------------------------------------------------------------------------------------------------------
const personHit=hit({chunkId:'c9',documentId:'d9',page:1,chunkIndex:0,content:`Ansprechpartner ${NAME}, ${EMAIL}, Tel. ${PHONE}, IBAN ${IBAN}`,
 document:{type:'invoice',supplierName:'Metro',documentDate:'2026-10-03',invoiceNumber:'R-1',fileName:`Rechnung ${NAME}.pdf`}});

function fakeModel(answer){
 const seen=[];
 return {seen,model:'vertex:claude-test-model',complete:async input=>{seen.push(input);
  const prompt=input.messages[0].content;
  return {text:typeof answer==='function'?answer(prompt):answer,inputTokens:100,outputTokens:20}}};
}
function fakeSearch(hits=[hit(),personHit]){
 const seen=[];
 return Object.assign(async request=>{seen.push(request);return {hits}},{seen});
}
const fakeEmbedder=(fail)=>{const seen=[];return {seen,model:'fake:embedder-1',dimensions:3072,embed:async(texts,purpose)=>{seen.push({texts,purpose});if(fail)throw fail;
 return {vectors:texts.map(()=>Array(3072).fill(0.2)),tokenCounts:texts.map(()=>4)}}}};
function usageSpy(allow=true){const records=[];return {records,allow:async()=>allow,record:async u=>{records.push(u)}}}

test('chat: question and sources pseudonymised for the model, answer checked and restored, sources cited',async()=>{
 const embedder=fakeEmbedder(),search=fakeSearch(),usage=usageSpy();
 const model=fakeModel(prompt=>{
  const email=prompt.match(/EMAIL_\d+/)[0],iban=prompt.match(/IBAN_\d+/)[0];
  return `Tomaten kosteten 24,00 EUR [1]. Ansprechpartner ist erreichbar unter ${email}, IBAN ${iban} [2].`});
 const question=`Was haben Tomaten gekostet und wie erreiche ich ${EMAIL}?`;
 const r=await answerKnowledgeQuestion({tenantId:'t1',question,search,model,usage,embedder});
 assert.equal(r.ok,true,JSON.stringify(r));
 // To the models: only pseudonymised text.
 noClear(embedder.seen[0].texts[0],'embedded question');assert.equal(embedder.seen[0].purpose,'query');
 noClear(model.seen[0].messages[0].content,'model prompt');noClear(model.seen[0].system,'system prompt');
 assert.ok(!model.seen[0].messages[0].content.includes('Rechnung Max'),'file name sent');
 assert.match(model.seen[0].messages[0].content,/\[1\] Rechnung · Metro · 03\.10\.2026 · Seite 2\nTomaten 24,00 EUR/);
 assert.equal(model.seen[0].system,CHAT_SYSTEM_PROMPT);
 // The search: only the embedding of the pseudonymised question, with its model.
 assert.deepEqual(Object.keys(search.seen[0]).sort(),['embedding','embeddingModel','tenantId']);
 assert.equal(search.seen[0].embeddingModel,'fake:embedder-1');assert.equal(search.seen[0].embedding.length,3072);
 // The answer: real values back, citations.
 assert.equal(r.answer,`Tomaten kosteten 24,00 EUR [1]. Ansprechpartner ist erreichbar unter ${EMAIL}, IBAN ${IBAN} [2].`);
 assert.ok(!('mode' in r));
 assert.deepEqual(r.sources.map(s=>[s.n,s.cited,s.chunkId,s.documentId,s.page]),[[1,true,'c1','d1',2],[2,true,'c9','d9',1]]);
 assert.equal(r.sources[0].supplierName,'Metro');assert.equal(r.sources[0].excerpt,'Tomaten 24,00 EUR');
 // Usage hook: counts only.
 assert.deepEqual(usage.records,[{tenantId:'t1',feature:'chat',model:'vertex:claude-test-model',inputTokens:100,outputTokens:20,embeddingModel:'fake:embedder-1',embeddingTokens:4}]);
});

test('chat: a failing query embedding is search_unavailable, never a silent "nothing found"; no search, no model call',async()=>{
 for(const fail of [new EmbeddingError('embedding_unavailable'),new EmbeddingError('embedding_rate_limited')]){
  const search=fakeSearch([hit()]),model=fakeModel('24,00 EUR [1]');
  const r=await answerKnowledgeQuestion({tenantId:'t1',question:'Tomaten?',search,model,usage:unmeteredUsage,embedder:fakeEmbedder(fail)});
  assert.deepEqual(r,{ok:false,code:'search_unavailable'});
  assert.equal(search.seen.length,0,'searched');assert.equal(model.seen.length,0,'model called');
 }
});

test('chat: no hits answers without a model call; budget used up, invalid question, search down: no model call',async()=>{
 const model=fakeModel('x');
 const base={tenantId:'t1',question:'Tomaten?',model,embedder:fakeEmbedder(),usage:unmeteredUsage};
 assert.deepEqual(await answerKnowledgeQuestion({...base,search:fakeSearch([])}),{ok:true,answer:NO_SOURCES_ANSWER,sources:[]});
 assert.deepEqual(await answerKnowledgeQuestion({...base,search:fakeSearch(),usage:usageSpy(false)}),{ok:false,code:'budget_exhausted'});
 for(const question of ['',' ','x'.repeat(1001),null])assert.deepEqual(await answerKnowledgeQuestion({...base,question,search:fakeSearch()}),{ok:false,code:'invalid_question'});
 assert.deepEqual(await answerKnowledgeQuestion({...base,search:async()=>{throw new Error('down')}}),{ok:false,code:'search_unavailable'});
 assert.deepEqual(await answerKnowledgeQuestion({...base,search:fakeSearch([hit({sensitive:true})])}),{ok:false,code:'special_category'});
 assert.equal(model.seen.length,0,'model called');
});

test('chat: an answer with a placeholder never issued or a clear value is not shown; model errors come back as codes',async()=>{
 const base={tenantId:'t1',question:`Wer ist ${EMAIL}?`,search:fakeSearch(),usage:unmeteredUsage,embedder:fakeEmbedder()};
 const invented=await answerKnowledgeQuestion({...base,model:fakeModel('Das ist KUNDE_ZZ [2].')});
 assert.deepEqual(invented,{ok:false,code:'answer_check_failed',issues:['unknown_placeholder']});
 const leaked=await answerKnowledgeQuestion({...base,model:fakeModel(`Schreib an ${EMAIL} [2].`)});
 assert.equal(leaked.code,'answer_check_failed');assert.ok(!JSON.stringify(leaked).includes(EMAIL));
 const limited=await answerKnowledgeQuestion({...base,model:{model:'m',complete:async()=>{throw new ChatModelError('chat_rate_limited',{retryAfterSeconds:12})}}});
 assert.deepEqual(limited,{ok:false,code:'chat_rate_limited',retryAfterSeconds:12});
});

test('citations: [n], [n][m], [n, m]; numbers outside the sources are ignored',()=>{
 assert.deepEqual([...citedNumbers('a [1] b [2][3] c [1, 4] d [9] [0]',4)].sort(),[1,2,3,4]);
});

test('chat budget: asked before the question is embedded; refused -> no embedding, no search, no model, nothing recorded',async()=>{
 const embedder=fakeEmbedder(),search=fakeSearch(),model=fakeModel('x'),usage=usageSpy(false);
 assert.deepEqual(await answerKnowledgeQuestion({tenantId:'t1',question:'Tomaten?',search,model,usage,embedder}),{ok:false,code:'budget_exhausted'});
 assert.equal(embedder.seen.length,0,'embedded');assert.equal(search.seen.length,0,'searched');assert.equal(model.seen.length,0,'model called');
 assert.deepEqual(usage.records,[]);
});

test('chat budget: paid calls are recorded when the chat stops before or at the model (embedding only, chat tokens 0)',async()=>{
 const only={tenantId:'t1',feature:'chat',model:'vertex:claude-test-model',inputTokens:0,outputTokens:0,embeddingModel:'fake:embedder-1',embeddingTokens:4};
 const cases=[[fakeSearch([]),fakeModel('x')],[async()=>{throw new Error('down')},fakeModel('x')],[fakeSearch([hit({sensitive:true})]),fakeModel('x')],
  [fakeSearch(),{model:'vertex:claude-test-model',complete:async()=>{throw new ChatModelError('chat_unavailable',{status:503})}}]];
 for(const [search,model] of cases){
  const usage=usageSpy();
  await answerKnowledgeQuestion({tenantId:'t1',question:'Tomaten?',search,model,usage,embedder:fakeEmbedder()});
  assert.deepEqual(usage.records,[only]);
 }
 // The embedding itself failed: nothing paid, nothing recorded.
 const usage=usageSpy();
 await answerKnowledgeQuestion({tenantId:'t1',question:'Tomaten?',search:fakeSearch(),model:fakeModel('x'),usage,embedder:fakeEmbedder(new EmbeddingError('embedding_unavailable'))});
 assert.deepEqual(usage.records,[]);
 // A failing record does not cost the owner the answer.
 const broken={allow:async()=>true,record:async()=>{throw new Error('db down')}};
 const r=await answerKnowledgeQuestion({tenantId:'t1',question:'Tomaten?',search:fakeSearch([hit()]),model:fakeModel('24,00 EUR [1]'),usage:broken,embedder:fakeEmbedder()});
 assert.equal(r.ok,true);
});

test('chat budget: a billed Vertex answer that is rejected (truncated, refused, empty) still records its tokens; counts only',async()=>{
 const {config}=vertexChatConfig(chatEnv());
 const usageBody={input_tokens:3000,output_tokens:4096};
 const cases=[[{content:[{type:'text',text:'halb'}],stop_reason:'max_tokens',usage:usageBody},'chat_truncated'],
  [{content:[],stop_reason:'refusal',usage:usageBody},'chat_refused'],
  [{content:[{type:'text',text:' '}],stop_reason:'end_turn',usage:usageBody},'chat_invalid_response']];
 for(const [body,code] of cases){
  const model=createVertexChatModel(config,{accessToken:token,fetch:async()=>json(body)});
  const usage=usageSpy();
  const r=await answerKnowledgeQuestion({tenantId:'t1',question:`Wer ist ${EMAIL}?`,search:fakeSearch(),model,usage,embedder:fakeEmbedder()});
  assert.equal(r.code,code);
  assert.deepEqual(usage.records,[{tenantId:'t1',feature:'chat',model:'vertex:claude-test-model',inputTokens:3000,outputTokens:4096,embeddingModel:'fake:embedder-1',embeddingTokens:4}]);
  noClear(JSON.stringify(usage.records),'usage record');assert.ok(!JSON.stringify(usage.records).includes('halb'));
 }
});

test('chat budget: a query embedding rejected after billed calls records the billed tokens',async()=>{
 const billed={model:'fake:embedder-1',dimensions:3072,embed:async()=>{throw new EmbeddingError('embedding_invalid_response',{billedTokens:6})}};
 const wrongDims={model:'fake:embedder-1',dimensions:3072,embed:async()=>({vectors:[[0.1,0.2]],tokenCounts:[5]})};
 for(const [embedder,tokens] of [[billed,6],[wrongDims,5]]){
  const usage=usageSpy(),search=fakeSearch();
  const r=await answerKnowledgeQuestion({tenantId:'t1',question:'Tomaten?',search,model:fakeModel('x'),usage,embedder});
  assert.deepEqual(r,{ok:false,code:'search_unavailable'});assert.equal(search.seen.length,0);
  assert.deepEqual(usage.records,[{tenantId:'t1',feature:'chat',model:'vertex:claude-test-model',inputTokens:0,outputTokens:0,embeddingModel:'fake:embedder-1',embeddingTokens:tokens}]);
 }
});
