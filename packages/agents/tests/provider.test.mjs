// The platform switch of the agents' model (src/config.ts) and Claude through the Anthropic API (src/anthropic.ts)
// against a mocked fetch: off unless switched on with a key (Claude on Vertex AI: tests/vertex.test.mjs), the request shape
// (strict tool, tool_choice auto, no fallback model, fixed host, no retries, cache breakpoints on the fixed part), tool
// results and the echoed answer in a tool loop, the billed tokens with cache writes and reads apart, and the error mapping. No
// network, no real key (a placeholder string only).
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const c=await load('config.ts');
const {createAnthropicAgentModel}=await load('anthropic.ts');
const {billedTokens}=await load('messages.ts');
const {ACCEPT_ORDER_TOOL}=await load('kitchen.ts');

test('switch: off unless AGENT_AI_PROVIDER=anthropic with the key; vertex without its Google settings refused; unknown providers refused',()=>{
 const outcome=env=>{const r=c.agentAiConfig(env);return r.refused??r.config.provider};
 assert.equal(outcome({}),'off');
 assert.equal(outcome({ANTHROPIC_API_KEY:'test-key'}),'off','a key alone switches nothing on');
 assert.equal(outcome({AGENT_AI_PROVIDER:' OFF ',ANTHROPIC_API_KEY:'test-key'}),'off');
 assert.equal(outcome({AGENT_AI_PROVIDER:'anthropic'}),'missing_key');
 assert.equal(outcome({AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'  '}),'missing_key');
 assert.equal(outcome({AGENT_AI_PROVIDER:'vertex',ANTHROPIC_API_KEY:'test-key'}),'vertex_not_configured','the Anthropic key is no Vertex setting');
 for(const p of ['bedrock','openai','local'])assert.equal(outcome({AGENT_AI_PROVIDER:p,ANTHROPIC_API_KEY:'test-key'}),'unknown_provider',p);
 assert.equal(outcome({AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key',AGENT_AI_MODEL:'anthropic.claude-opus-5-5'}),'model_not_allowed');
 assert.deepEqual(c.agentAiConfig({AGENT_AI_PROVIDER:' Anthropic ',ANTHROPIC_API_KEY:'test-key'}),{config:{provider:'anthropic',apiKey:'test-key',model:'claude-haiku-5-5'}},'default: Claude Haiku 5.5, the owner\'s cheaper model');
 assert.equal(c.AGENT_DEFAULT_MODEL,'claude-haiku-5-5');
 assert.equal(c.agentAiConfig({AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key',AGENT_AI_MODEL:'claude-sonnet-5-5'}).config.model,'claude-sonnet-5-5');
 assert.deepEqual([...c.AGENT_AI_PROVIDERS],['off','anthropic','vertex']);
});

const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
function model(answer){
 const calls=[];
 const m=createAnthropicAgentModel({provider:'anthropic',apiKey:'test-key',model:'claude-opus-5-5'},{fetch:async(url,init)=>{
  calls.push({url:String(url),headers:Object.fromEntries(new Headers(init.headers)),body:JSON.parse(init.body)});
  return answer(calls.length);
 }});
 return {m,calls};
}
const input={system:'S',messages:[{role:'user',content:'Frage'}],tools:[ACCEPT_ORDER_TOOL],maxTokens:2048};
const message=(content,extra={})=>json({id:'msg_1',type:'message',role:'assistant',model:'claude-opus-5-5',content,stop_reason:'end_turn',
 usage:{input_tokens:100,output_tokens:20,cache_read_input_tokens:10,cache_creation_input_tokens:0},...extra});

test('request: fixed host, the key as header, strict tool with auto choice, no fallback model, cached fixed part; text, tool calls and the answer back',async()=>{
 const {m,calls}=model(()=>message([{type:'thinking',thinking:'',signature:'x'},{type:'text',text:'Nr. 512 wartet. '},
  {type:'tool_use',id:'tu_1',name:'propose_accept_order',input:{orderNumber:512}}],{stop_reason:'tool_use'}));
 const r=await m.complete(input);
 assert.deepEqual(r,{text:'Nr. 512 wartet.',toolCalls:[{id:'tu_1',name:'propose_accept_order',input:{orderNumber:512}}],
  replay:[{type:'thinking',thinking:'',signature:'x'},{type:'text',text:'Nr. 512 wartet. '},{type:'tool_use',id:'tu_1',name:'propose_accept_order',input:{orderNumber:512}}],
  model:'anthropic:claude-opus-5-5',inputTokens:100,outputTokens:20,cacheWriteTokens:0,cacheReadTokens:10},'cache reads reported on their own');
 assert.equal(calls.length,1);
 const [call]=calls;
 assert.equal(call.url,'https://api.anthropic.com/v1/messages');
 assert.equal(call.headers['x-api-key'],'test-key');
 assert.equal(call.headers['anthropic-beta'],undefined);
 assert.equal(call.body.model,'claude-opus-5-5');assert.equal(call.body.max_tokens,2048);
 assert.deepEqual(call.body.output_config,{effort:'low'});
 assert.deepEqual(call.body.system,[{type:'text',text:'S',cache_control:{type:'ephemeral'}}],'tools and system prompt: one cached prefix');
 assert.deepEqual(call.body.cache_control,{type:'ephemeral'},'the whole prompt too, for the next call of the same question');
 assert.equal(call.body.fallbacks,undefined);
 assert.deepEqual(call.body.tool_choice,{type:'auto'});
 assert.deepEqual(call.body.tools,[{name:'propose_accept_order',description:ACCEPT_ORDER_TOOL.description,input_schema:ACCEPT_ORDER_TOOL.inputSchema,strict:true}]);
 assert.equal(call.body.thinking,undefined,'adaptive thinking is the model default');
 assert.deepEqual(call.body.messages,[{role:'user',content:'Frage'}]);
 assert.equal(m.model,'anthropic:claude-opus-5-5');
});

test('errors: rate limit with retry-after, auth, rejected, refusal and max_tokens with billed tokens, no retries',async()=>{
 const code=async answer=>{const {m,calls}=model(answer);try{await m.complete(input);return 'ok'}catch(e){return {code:e.code,status:e.status,retry:e.retryAfterSeconds,tokens:[e.inputTokens,e.outputTokens,e.cacheWriteTokens,e.cacheReadTokens],calls:calls.length}}};
 assert.deepEqual(await code(()=>json({type:'error',error:{type:'rate_limit_error',message:'slow'}},429,{'retry-after':'30'})),{code:'model_rate_limited',status:429,retry:30,tokens:[0,0,0,0],calls:1});
 assert.equal((await code(()=>json({type:'error',error:{type:'authentication_error',message:'x'}},401))).code,'model_auth');
 assert.equal((await code(()=>json({type:'error',error:{type:'billing_error',message:'x'}},402))).code,'model_auth');
 assert.equal((await code(()=>json({type:'error',error:{type:'invalid_request_error',message:'x'}},400))).code,'model_rejected');
 assert.equal((await code(()=>json({type:'error',error:{type:'api_error',message:'x'}},500))).code,'model_unavailable');
 assert.deepEqual((await code(()=>message([],{stop_reason:'refusal'}))).tokens,[100,20,0,10]);
 assert.equal((await code(()=>message([],{stop_reason:'refusal'}))).code,'model_refused');
 assert.equal((await code(()=>message([{type:'text',text:'…'}],{stop_reason:'max_tokens'}))).code,'model_truncated');
 assert.equal((await code(()=>{throw new TypeError('network')})).code,'model_unavailable');
});

test('tool loop: the answer goes back unchanged (thinking included), tool results answer its calls by id',async()=>{
 const {m,calls}=model(()=>message([{type:'text',text:'Nr. 512 ist neu.'}]));
 const replay=[{type:'thinking',thinking:'',signature:'sig'},{type:'tool_use',id:'tu_7',name:'read_orders',input:{orderNumbers:[512]}}];
 await m.complete({...input,messages:[{role:'user',content:'Frage'},{role:'assistant',content:'',replay},
  {role:'user',content:'',toolResults:[{id:'tu_7',content:'{"bestellungen":[]}'},{id:'tu_8',content:'Nein.',isError:true}]}]});
 assert.deepEqual(calls[0].body.messages,[{role:'user',content:'Frage'},{role:'assistant',content:replay},
  {role:'user',content:[{type:'tool_result',tool_use_id:'tu_7',content:'{"bestellungen":[]}'},{type:'tool_result',tool_use_id:'tu_8',content:'Nein.',is_error:true}]}]);
});

test('billed tokens: uncached input, output, cache writes and cache reads apart (the database prices each)',()=>{
 assert.deepEqual(billedTokens({input_tokens:300,output_tokens:40,cache_creation_input_tokens:2000,cache_read_input_tokens:7}),
  {inputTokens:300,outputTokens:40,cacheWriteTokens:2000,cacheReadTokens:7});
 assert.deepEqual(billedTokens(null),{inputTokens:0,outputTokens:0,cacheWriteTokens:0,cacheReadTokens:0});
 assert.deepEqual(billedTokens({input_tokens:50,cache_creation_input_tokens:null,cache_read_input_tokens:null}),{inputTokens:50,outputTokens:0,cacheWriteTokens:0,cacheReadTokens:0});
});

test('import model (S3): AGENT_IMPORT_MODEL, default Claude Sonnet 5.5; the same switch and key as the chat, whose model stays Haiku',()=>{
 const on={AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key',AGENT_AI_MODEL:'claude-haiku-5-5'};
 assert.equal(c.AGENT_IMPORT_DEFAULT_MODEL,'claude-sonnet-5-5');
 assert.deepEqual(c.agentImportConfig(on),{config:{provider:'anthropic',apiKey:'test-key',model:'claude-sonnet-5-5'}});
 assert.equal(c.agentAiConfig(on).config.model,'claude-haiku-5-5','the chat keeps its model');
 assert.equal(c.agentImportConfig({...on,AGENT_IMPORT_MODEL:' claude-opus-5-5 '}).config.model,'claude-opus-5-5');
 assert.equal(c.agentImportConfig({...on,AGENT_IMPORT_MODEL:'anthropic.claude-sonnet-5-5'}).refused,'model_not_allowed');
 assert.equal(c.agentImportConfig({AGENT_IMPORT_MODEL:'claude-sonnet-5-5',ANTHROPIC_API_KEY:'test-key'}).refused,'off','the import model switches nothing on');
 assert.equal(c.agentImportConfig({AGENT_AI_PROVIDER:'anthropic'}).refused,'missing_key');
});

test('files (S3): a photo or page images as image blocks with their label, a PDF as a document block, before the text; effort as configured',async()=>{
 const calls=[];
 const m=createAnthropicAgentModel({provider:'anthropic',apiKey:'test-key',model:'claude-sonnet-5-5'},{effort:'medium',fetch:async(url,init)=>{
  calls.push(JSON.parse(init.body));return message([{type:'text',text:'Gelesen.'}]);
 }});
 await m.complete({...input,messages:[{role:'user',content:'Karte',attachments:[
  {kind:'image',mediaType:'image/png',data:'iVBO',label:'Seite 1 von 2:'},{kind:'image',mediaType:'image/jpeg',data:'/9j/'},{kind:'pdf',data:'JVBE'}]}]});
 assert.deepEqual(calls[0].messages,[{role:'user',content:[
  {type:'text',text:'Seite 1 von 2:'},{type:'image',source:{type:'base64',media_type:'image/png',data:'iVBO'}},
  {type:'image',source:{type:'base64',media_type:'image/jpeg',data:'/9j/'}},
  {type:'document',source:{type:'base64',media_type:'application/pdf',data:'JVBE'}},
  {type:'text',text:'Karte'}]}]);
 assert.deepEqual(calls[0].output_config,{effort:'medium'});
 assert.equal(calls[0].model,'claude-sonnet-5-5');
});

// A failure of the provider (not a rate limit) hands its detail to onProviderError: our code, status, error type and the
// request id; never the provider's message (it can quote the request).
test('onProviderError: the detail of a failed request without its message; not called for a rate limit',async()=>{
 const seen=[];
 const run=async(status,body,headers={})=>{
  const m=createAnthropicAgentModel({provider:'anthropic',apiKey:'test-key',model:'claude-haiku-5-5'},{onProviderError:r=>seen.push(r),fetch:async()=>json(body,status,headers)});
  try{await m.complete(input);return 'ok'}catch(e){return e.code}
 };
 assert.equal(await run(400,{type:'error',error:{type:'invalid_request_error',message:'Schema is too complex\u0000 for compilation. sk-ant-api03-abcdefghijk eyJhbGciOiJIUzI1NiJ9 '+'x'.repeat(300)}},{'request-id':'req_1'}),'model_rejected');
 assert.equal(seen.length,1);
 assert.deepEqual(seen[0],{code:'model_rejected',status:400,type:'invalid_request_error',requestId:'req_1'});
 assert.ok(!JSON.stringify(seen[0]).includes('Schema is too complex'),'no provider message');
 assert.equal(await run(404,{type:'error',error:{type:'not_found_error',message:'model: claude-x'}}),'model_rejected');
 assert.deepEqual(seen[1],{code:'model_rejected',status:404,type:'not_found_error'});
 await run(429,{type:'error',error:{type:'rate_limit_error',message:'slow'}},{'retry-after':'5'});
 assert.equal(seen.length,2,'a rate limit is not reported');
 for(const [status,type] of [[401,'authentication_error'],[402,'billing_error'],[500,'api_error']])await run(status,{type:'error',error:{type,message:'x'}});
 assert.deepEqual(seen.slice(2).map(f=>[f.code,f.status,f.type]),[['model_auth',401,'authentication_error'],['model_auth',402,'billing_error'],['model_unavailable',500,'api_error']]);
 // A throwing hook never changes the error.
 const m=createAnthropicAgentModel({provider:'anthropic',apiKey:'test-key',model:'claude-haiku-5-5'},{onProviderError:()=>{throw new Error('log down')},
  fetch:async()=>json({type:'error',error:{type:'invalid_request_error',message:'x'}},400)});
 await assert.rejects(m.complete(input),e=>e.code==='model_rejected');
});

test('strict: a tool marked strict false goes without strict, every other tool with it',async()=>{
 const {m,calls}=model(()=>message([{type:'text',text:'ok'}]));
 await m.complete({...input,tools:[ACCEPT_ORDER_TOOL,{...ACCEPT_ORDER_TOOL,name:'loose',strict:false}]});
 assert.deepEqual(calls[0].body.tools.map(t=>[t.name,t.strict]),[['propose_accept_order',true],['loose',false]]);
});
