// Usta on Claude on Vertex AI in the EU (src/config.ts AGENT_AI_PROVIDER=vertex, src/vertex.ts, src/provider.ts) against
// a mocked fetch: the switch with the Wissenskern's Google project, location "eu" and service account, the token
// exchange at Google and the request at the EU multi-region endpoint (the Anthropic API's request without the model, plus
// anthropic_version), the billed tokens as 'vertex:<model>', the error mapping with the provider's detail for the log,
// and the privacy gate. No network, no real key (a key pair made for the test), synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const c=await load('config.ts');
const {createAgentModel}=await load('provider.ts');
const {createVertexAgentModel}=await load('vertex.ts');
const {AgentModelError}=await load('model.ts');
const {ACCEPT_ORDER_TOOL}=await load('kitchen.ts');

const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const pkcs8=Buffer.from(await crypto.subtle.exportKey('pkcs8',pair.privateKey)).toString('base64');
const pem=`-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
const KEY=JSON.stringify({type:'service_account',project_id:'koefteman-test',client_email:'usta@koefteman-test.iam.gserviceaccount.com',private_key:pem});
const env={AGENT_AI_PROVIDER:'vertex',KNOWLEDGE_VERTEX_PROJECT:'koefteman-test',KNOWLEDGE_VERTEX_LOCATION:'eu',KNOWLEDGE_VERTEX_CREDENTIALS:KEY};
const HOST='https://aiplatform.eu.rep.googleapis.com';
const URL_HAIKU=`${HOST}/v1/projects/koefteman-test/locations/eu/publishers/anthropic/models/claude-haiku-5-5:rawPredict`;
const TOKEN_URL='https://oauth2.googleapis.com/token';

const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
const message=(content,extra={})=>json({id:'msg_v1',type:'message',role:'assistant',model:'claude-haiku-5-5',content,stop_reason:'end_turn',
 usage:{input_tokens:100,output_tokens:20,cache_read_input_tokens:10,cache_creation_input_tokens:30},...extra});
const input={system:'S',messages:[{role:'user',content:'Frage'}],tools:[ACCEPT_ORDER_TOOL],maxTokens:2048};

// A Vertex model on the real config (and token source) with a fetch that answers Google's token endpoint with a new
// token each time and every model request with answer(n).
function vertex(answer,options={},overrides={}){
 const calls=[];let tokens=0;
 const config=c.agentAiConfig({...env,...overrides});
 const m=createAgentModel(config.config,{...options,fetch:async(url,init)=>{
  const call={url:String(url),headers:Object.fromEntries(new Headers(init.headers)),raw:String(init.body)};
  calls.push(call);
  if(call.url===TOKEN_URL)return json({access_token:`ya29.test-token-${++tokens}`,expires_in:3600,token_type:'Bearer'});
  call.body=JSON.parse(call.raw);
  return answer(calls.filter(x=>x.url!==TOKEN_URL).length);
 }});
 return {m,calls,model:calls=>calls.filter(x=>x.url!==TOKEN_URL),tokenCalls:()=>calls.filter(x=>x.url===TOKEN_URL)};
}

test('switch: vertex with the Wissenskern\'s project, location "eu" and service account; Claude Haiku 5.5 by default; no Anthropic key needed',()=>{
 const r=c.agentAiConfig(env);
 assert.equal(r.config.provider,'vertex');
 assert.deepEqual({...r.config,serviceAccount:undefined},{provider:'vertex',project:'koefteman-test',location:'eu',host:'aiplatform.eu.rep.googleapis.com',
  model:'claude-haiku-5-5',serviceAccount:undefined});
 assert.equal(r.config.serviceAccount.clientEmail,'usta@koefteman-test.iam.gserviceaccount.com');
 assert.equal(c.agentAiConfig({...env,AGENT_AI_PROVIDER:' Vertex '}).config.provider,'vertex');
 assert.equal(c.agentAiConfig({...env,AGENT_AI_MODEL:'claude-sonnet-5-5'}).config.model,'claude-sonnet-5-5');
 // The import of a menu: the same switch and credentials, Claude Sonnet 5.5.
 assert.equal(c.agentImportConfig(env).config.provider,'vertex');
 assert.equal(c.agentImportConfig(env).config.model,'claude-sonnet-5-5');
 assert.equal(c.agentAiConfig(env).config.model,'claude-haiku-5-5','the chat keeps its model');
});

test('switch: vertex refused without its settings, outside the EU multi-region, with a dated or foreign model id, a bad project or key; never with the key',()=>{
 const outcome=over=>{const r=c.agentAiConfig({...env,...over});return r.refused??r.config.provider};
 for(const name of ['KNOWLEDGE_VERTEX_PROJECT','KNOWLEDGE_VERTEX_LOCATION','KNOWLEDGE_VERTEX_CREDENTIALS'])
  for(const value of [undefined,'  '])assert.equal(outcome({[name]:value}),'vertex_not_configured',`${name}=${value}`);
 for(const location of ['europe-west3','europe-west1','us','global','EU'])assert.equal(outcome({KNOWLEDGE_VERTEX_LOCATION:location}),'vertex_location_not_allowed',location);
 for(const model of ['claude-haiku-5-5@20261001','anthropic.claude-haiku-5-5','gemini-3-flash','claude-haiku-5.5'])assert.equal(outcome({AGENT_AI_MODEL:model}),'model_not_allowed',model);
 assert.equal(c.agentImportConfig({...env,AGENT_IMPORT_MODEL:'claude-sonnet-5-5@20261001'}).refused,'model_not_allowed');
 for(const project of ['Koefteman','ab','koefteman_test','-koefteman-test'])assert.equal(outcome({KNOWLEDGE_VERTEX_PROJECT:project}),'vertex_invalid_project',project);
 for(const key of ['{}','not json',JSON.stringify({type:'service_account',client_email:'x@example.com',private_key:pem})])
  assert.equal(outcome({KNOWLEDGE_VERTEX_CREDENTIALS:key}),'vertex_invalid_credentials');
 for(const over of [{KNOWLEDGE_VERTEX_LOCATION:'us'},{AGENT_AI_MODEL:'x'},{KNOWLEDGE_VERTEX_PROJECT:'X'}])
  assert.doesNotMatch(JSON.stringify(c.agentAiConfig({...env,...over})),/PRIVATE KEY|koefteman-test\.iam/,'a refusal never carries the key');
 assert.equal(outcome({AGENT_AI_PROVIDER:'anthropic'}),'missing_key','the service account is no Anthropic key');
});

test('request: a Google token for the service account, the EU multi-region endpoint, the model in the URL, the Anthropic API\'s body; billed as vertex:<model>',async()=>{
 const {m,calls,model,tokenCalls}=vertex(()=>message([{type:'thinking',thinking:'',signature:'x'},{type:'text',text:'Nr. 512 wartet. '},
  {type:'tool_use',id:'tu_1',name:'propose_accept_order',input:{orderNumber:512}}],{stop_reason:'tool_use'}));
 const r=await m.complete(input);
 assert.deepEqual(r,{text:'Nr. 512 wartet.',toolCalls:[{id:'tu_1',name:'propose_accept_order',input:{orderNumber:512}}],
  replay:[{type:'thinking',thinking:'',signature:'x'},{type:'text',text:'Nr. 512 wartet. '},{type:'tool_use',id:'tu_1',name:'propose_accept_order',input:{orderNumber:512}}],
  model:'vertex:claude-haiku-5-5',inputTokens:100,outputTokens:20,cacheWriteTokens:30,cacheReadTokens:10});
 assert.equal(m.model,'vertex:claude-haiku-5-5');
 // The token: a JWT bearer grant at Google's token endpoint, signed with the service account's key.
 const [token]=tokenCalls();
 const form=new URLSearchParams(token.raw);
 assert.equal(form.get('grant_type'),'urn:ietf:params:oauth:grant-type:jwt-bearer');
 const claims=JSON.parse(Buffer.from(form.get('assertion').split('.')[1],'base64url').toString());
 assert.equal(claims.iss,'usta@koefteman-test.iam.gserviceaccount.com');
 assert.equal(claims.scope,'https://www.googleapis.com/auth/cloud-platform');
 // The model request.
 const [call]=model(calls);
 assert.equal(call.url,URL_HAIKU);
 assert.equal(call.headers.authorization,'Bearer ya29.test-token-1');
 assert.equal(call.headers['x-api-key'],undefined,'no Anthropic key');
 assert.equal(call.body.anthropic_version,'vertex-2023-10-16');
 assert.equal(call.body.model,undefined,'the model goes in the URL');
 assert.equal(call.body.max_tokens,2048);
 assert.deepEqual(call.body.output_config,{effort:'low'});
 assert.deepEqual(call.body.system,[{type:'text',text:'S',cache_control:{type:'ephemeral'}}]);
 assert.deepEqual(call.body.cache_control,{type:'ephemeral'});
 assert.deepEqual(call.body.tool_choice,{type:'auto'});
 assert.deepEqual(call.body.tools,[{name:'propose_accept_order',description:ACCEPT_ORDER_TOOL.description,input_schema:ACCEPT_ORDER_TOOL.inputSchema,strict:true}]);
 assert.deepEqual(call.body.messages,[{role:'user',content:'Frage'}]);
 assert.equal(call.body.fallbacks,undefined);
 assert.ok(!call.raw.includes('PRIVATE KEY'));
});

test('request: exactly the body the Anthropic API gets (without the model), for a tool loop and for the files of the import',async()=>{
 const sent={};
 const capture=name=>async(url,init)=>{
  if(String(url)===TOKEN_URL)return json({access_token:'ya29.t',expires_in:3600});
  sent[name]=JSON.parse(init.body);return message([{type:'text',text:'ok'}]);
 };
 const turns=[{role:'user',content:'Karte',attachments:[{kind:'image',mediaType:'image/png',data:'iVBO',label:'Seite 1 von 2:'},{kind:'pdf',data:'JVBE'}]},
  {role:'assistant',content:'',replay:[{type:'tool_use',id:'tu_7',name:'read_orders',input:{}}]},
  {role:'user',content:'',toolResults:[{id:'tu_7',content:'{}'},{id:'tu_8',content:'Nein.',isError:true}]}];
 const request={...input,messages:turns,tools:[ACCEPT_ORDER_TOOL,{...ACCEPT_ORDER_TOOL,name:'loose',strict:false}]};
 await createAgentModel(c.agentImportConfig(env).config,{effort:'medium',fetch:capture('vertex')}).complete(request);
 await createAgentModel(c.agentImportConfig({AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key'}).config,{effort:'medium',fetch:capture('anthropic')}).complete(request);
 const {anthropic_version,...vertexBody}=sent.vertex;
 const {model,...anthropicBody}=sent.anthropic;
 assert.equal(anthropic_version,'vertex-2023-10-16');
 assert.equal(model,'claude-sonnet-5-5');
 assert.deepEqual(vertexBody,anthropicBody);
 assert.deepEqual(vertexBody.output_config,{effort:'medium'});
});

test('token: cached across calls; a 401 or 403 drops it, the next call gets a new one',async()=>{
 let status=200;
 const {m,calls,model,tokenCalls}=vertex(()=>status===200?message([{type:'text',text:'ok'}]):json({error:{code:status,status:'UNAUTHENTICATED',message:'x'}},status));
 await m.complete(input);await m.complete(input);
 assert.equal(tokenCalls().length,1,'one token for both calls');
 status=401;
 await assert.rejects(m.complete(input),e=>e.code==='model_auth'&&e.status===401);
 status=200;
 await m.complete(input);
 assert.equal(tokenCalls().length,2,'a new token after the 401');
 assert.equal(model(calls).at(-1).headers.authorization,'Bearer ya29.test-token-2');
});

test('errors: rate limit with retry-after, permission, a model not offered or not enabled, the service down, the network; detail for the log without the message',async()=>{
 const run=async(answer,options={})=>{
  const seen=[];const {m,calls}=vertex(answer,{onProviderError:f=>seen.push(f),...options});
  try{await m.complete(input);return {code:'ok',seen}}catch(e){return {code:e.code,status:e.status,retry:e.retryAfterSeconds,seen,calls:calls.length,error:e}}
 };
 const limited=await run(()=>json({error:{code:429,status:'RESOURCE_EXHAUSTED',message:'Quota exceeded for aiplatform.googleapis.com/online_prediction_requests_per_base_model'}},429,{'retry-after':'30'}));
 assert.deepEqual([limited.code,limited.status,limited.retry,limited.seen],['model_rate_limited',429,30,[]],'a rate limit is not a platform failure');
 assert.equal((await run(()=>json({error:{code:429,status:'RESOURCE_EXHAUSTED'}},429))).retry,60);
 const denied=await run(()=>json({error:{code:403,status:'PERMISSION_DENIED',message:'Permission aiplatform.endpoints.predict denied on resource koefteman-test'}},403));
 assert.equal(denied.code,'model_auth');
 assert.deepEqual(denied.seen,[{code:'model_auth',status:403,type:'PERMISSION_DENIED'}]);
 const missing=await run(()=>json({error:{code:404,status:'NOT_FOUND',message:'Publisher Model `projects/koefteman-test/locations/eu/publishers/anthropic/models/claude-haiku-5-5` not found.'}},404,{'x-request-id':'req_v_404'}));
 assert.equal(missing.code,'model_rejected');
 assert.deepEqual(missing.seen,[{code:'model_rejected',status:404,type:'NOT_FOUND',requestId:'req_v_404'}]);
 assert.ok(!JSON.stringify(missing.seen).includes('Publisher'),'no provider message');
 const invalid=await run(()=>json({type:'error',error:{type:'invalid_request_error',message:'Schema is too complex for compilation.'}},400,{'request-id':'req_v_400'}));
 assert.deepEqual(invalid.seen,[{code:'model_rejected',status:400,type:'invalid_request_error',requestId:'req_v_400'}]);
 for(const status of [500,503,529,408])assert.equal((await run(()=>json({type:'error',error:{type:'overloaded_error'}},status))).code,'model_unavailable',String(status));
 const offline=await run(()=>{throw new TypeError('fetch failed')});
 assert.deepEqual([offline.code,offline.seen],['model_unavailable',[{code:'model_unavailable',type:'TypeError'}]]);
 // A throwing log hook never changes the error.
 assert.equal((await run(()=>json({error:{code:403,status:'PERMISSION_DENIED'}},403),{onProviderError:()=>{throw new Error('log down')}})).code,'model_auth');
});

test('errors: a token Google refuses is model_auth before any model request; Google down is model_unavailable',async()=>{
 for(const [status,code] of [[400,'model_auth'],[401,'model_auth'],[503,'model_unavailable']]){
  const seen=[];const calls=[];
  const m=createVertexAgentModel(c.agentAiConfig(env).config,{onProviderError:f=>seen.push(f),fetch:async url=>{calls.push(String(url));
   return String(url)===TOKEN_URL?json({error:'invalid_grant'},status):message([{type:'text',text:'ok'}])}});
  await assert.rejects(m.complete(input),e=>e.code===code);
  assert.deepEqual(calls,[TOKEN_URL],'no model request');
  assert.deepEqual(seen.map(f=>[f.code,f.type]),[[code,'google_token']]);
 }
});

test('answers: refusal and max_tokens with the billed tokens; allowTruncated keeps the text and leaves out a cut tool call; a broken answer',async()=>{
 const code=async(answer,extra={})=>{const {m}=vertex(answer);try{await m.complete({...input,...extra});return 'ok'}catch(e){return {code:e.code,tokens:[e.inputTokens,e.outputTokens,e.cacheWriteTokens,e.cacheReadTokens],model:e.model}}};
 assert.deepEqual(await code(()=>message([],{stop_reason:'refusal'})),{code:'model_refused',tokens:[100,20,30,10],model:'vertex:claude-haiku-5-5'});
 assert.equal((await code(()=>message([{type:'text',text:'…'}],{stop_reason:'max_tokens'}))).code,'model_truncated');
 assert.equal((await code(()=>new Response('not json',{status:200}))).code,'model_invalid_response');
 assert.equal((await code(()=>json({stop_reason:'end_turn',usage:{input_tokens:5}}))).code,'model_invalid_response');
 const {m}=vertex(()=>message([{type:'text',text:'Teil 1'},{type:'tool_use',id:'tu_9',name:'propose_menu_draft',input:{}}],{stop_reason:'max_tokens'}));
 const r=await m.complete({...input,allowTruncated:true});
 assert.deepEqual([r.text,r.toolCalls,r.truncated,r.cut,r.replay],['Teil 1',[],true,'propose_menu_draft',undefined]);
});

test('privacy gate: a clear value is refused before the token and before any request',async()=>{
 const {m,calls}=vertex(()=>message([{type:'text',text:'ok'}]));
 await assert.rejects(m.complete({...input,messages:[{role:'user',content:'Ruf Erika unter +49 170 2223334 an'}]}),
  e=>e instanceof AgentModelError&&e.code==='model_input_not_pseudonymised'&&!/2223334/.test(e.message));
 assert.equal(calls.length,0,'nothing sent, not even the token request');
});

test('provider: the switch picks the client; anthropic stays the fallback on api.anthropic.com',async()=>{
 const urls=[];
 const fetch=async url=>{urls.push(String(url));return String(url)===TOKEN_URL?json({access_token:'ya29.t',expires_in:3600}):message([{type:'text',text:'ok'}])};
 const a=createAgentModel(c.agentAiConfig({AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key'}).config,{fetch});
 assert.equal(a.model,'anthropic:claude-haiku-5-5');
 await a.complete(input);
 assert.deepEqual(urls,['https://api.anthropic.com/v1/messages']);
 urls.length=0;
 const v=createAgentModel(c.agentAiConfig(env).config,{fetch});
 assert.equal(v.model,'vertex:claude-haiku-5-5');
 await v.complete(input);
 assert.deepEqual(urls,[TOKEN_URL,URL_HAIKU]);
});

// Server-sent events as :streamRawPredict and the Anthropic API stream them.
const sse=events=>new Response(events.map(([event,data])=>`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''),{headers:{'content-type':'text/event-stream'}});
const brokenStream=()=>sse([
 ['message_start',{type:'message_start',message:{id:'msg_s1',type:'message',role:'assistant',model:'claude-haiku-5-5',content:[],stop_reason:null,
  usage:{input_tokens:900,output_tokens:1,cache_read_input_tokens:500,cache_creation_input_tokens:0}}}],
 ['content_block_start',{type:'content_block_start',index:0,content_block:{type:'text',text:''}}],
 ['content_block_delta',{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'Heute läuft'}}],
 ['error',{type:'error',error:{type:'overloaded_error',message:'Overloaded'}}]]);

test('a stream that breaks after it began: model_unavailable with the tokens it already reported (budget and usage count them)',async()=>{
 const seen=[];
 const v=vertex(()=>brokenStream(),{onProviderError:r=>seen.push(r)});
 const texts=[];
 const error=await v.m.complete({...input,onText:t=>texts.push(t)}).then(()=>null,e=>e);
 assert.ok(error instanceof AgentModelError);
 assert.equal(error.code,'model_unavailable');
 assert.deepEqual([error.model,error.inputTokens,error.cacheReadTokens,error.cacheWriteTokens],['vertex:claude-haiku-5-5',900,500,0]);
 assert.ok(error.outputTokens>=1,'the output reported so far');
 assert.equal(v.model(v.calls)[0].url.endsWith(':streamRawPredict'),true);
 assert.equal(seen.length,1);
 const {createAnthropicAgentModel}=await load('anthropic.ts');
 const a=createAnthropicAgentModel({provider:'anthropic',apiKey:'test-key',model:'claude-haiku-5-5'},{fetch:async()=>brokenStream()});
 const ae=await a.complete({...input,onText:()=>{}}).then(()=>null,e=>e);
 assert.ok(ae instanceof AgentModelError);
 assert.deepEqual([ae.model,ae.inputTokens,ae.cacheReadTokens],['anthropic:claude-haiku-5-5',900,500],'the Anthropic API stream counts the same way');
});
