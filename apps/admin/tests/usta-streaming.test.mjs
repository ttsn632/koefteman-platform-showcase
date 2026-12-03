// Usta's streamed answers in the admin Worker (body stream: true; ustaAnswer): the model request streams (Anthropic
// API: stream true; Vertex: :streamRawPredict), the admin gets NDJSON with the answer's text as it arrives (checked and
// restored, answerStream.ts), a reset when a call ends in a read tool, and last exactly the JSON of the unstreamed
// answer. Gates, guided replies and refusals before the model stay plain JSON. A text that fails the privacy check is
// never sent. Mocked PostgREST and model APIs; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001',JWT='user-jwt-mock';
const ORDER_ID='0f000000-0000-4000-8000-000000000002';
const CAT='1c000000-0000-4000-8000-000000000001',KOEFTE='1d000000-0000-4000-8000-000000000001',BATCH='b0000000-0000-4000-8000-000000000001';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const on={...base,AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const order={id:ORDER_ID,orderNumber:34646,channel:'online',orderType:'pickup',status:'picked_up',paymentMethod:'cash',paymentStatus:'pending',
 totalCents:2400,createdAt:'2026-11-01T17:02:11+00:00',items:[{name:'Köfte Teller',quantity:2}],customerName:'Erika Mustermann',customerPhone:'+49 170 2223334'};
const catalog={role:'owner',productCount:1,categories:[{id:CAT,name:'Haupt',isActive:true}],
 products:[{id:KOEFTE,name:'Köfte Teller',categoryId:CAT,priceCents:1200,taxRate:7,description:'Mit Reis',isAvailable:true,isSoldOut:false,isMenu:false,foodInfo:true}],openProposals:[]};

// A Messages API answer as server-sent events: the text in pieces, then the tool calls (input as one JSON delta).
function sse(blocks,{pieces=3}={}){
 const events=[['message_start',{type:'message_start',message:{id:'msg_s',type:'message',role:'assistant',model:'claude-haiku-5-5',content:[],stop_reason:null,stop_sequence:null,
  usage:{input_tokens:900,output_tokens:1,cache_read_input_tokens:0,cache_creation_input_tokens:0}}}]];
 blocks.forEach((b,index)=>{
  if(b.type==='text'){
   events.push(['content_block_start',{type:'content_block_start',index,content_block:{type:'text',text:''}}]);
   const size=Math.ceil(b.text.length/pieces);
   for(let i=0;i<b.text.length;i+=size)events.push(['content_block_delta',{type:'content_block_delta',index,delta:{type:'text_delta',text:b.text.slice(i,i+size)}}]);
  }else{
   events.push(['content_block_start',{type:'content_block_start',index,content_block:{type:'tool_use',id:b.id,name:b.name,input:{}}}]);
   events.push(['content_block_delta',{type:'content_block_delta',index,delta:{type:'input_json_delta',partial_json:JSON.stringify(b.input)}}]);
  }
  events.push(['content_block_stop',{type:'content_block_stop',index}]);
 });
 events.push(['message_delta',{type:'message_delta',delta:{stop_reason:blocks.some(b=>b.type==='tool_use')?'tool_use':'end_turn',stop_sequence:null},usage:{output_tokens:60}}]);
 events.push(['message_stop',{type:'message_stop'}]);
 return new Response(events.map(([e,d])=>`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`).join(''),{status:200,headers:{'content-type':'text/event-stream'}});
}

async function call(path,env,body,{gate={enabled:true,released:true,role:'owner'},model}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const bodyText=input instanceof Request?await input.text():init.body;
  calls.push({path:url.pathname,host:url.host,body:bodyText});
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role:'owner',tenantActive:true});
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_access_v1'||url.pathname==='/rest/v1/rpc/usta_sortiment_access_v1')return ok(gate);
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_orders_v1')return ok({role:'owner',receiptsEnabled:true,orders:[order]});
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_day_overview_v1')return ok({role:'owner',day:JSON.parse(bodyText).p_day,total:1});
  if(url.pathname==='/rest/v1/rpc/usta_sortiment_read_v1')return ok(catalog);
  if(url.pathname==='/rest/v1/rpc/usta_price_basis_v1')return ok({priceFactor:3,priceFeePercent:7,costs:[]});
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_budget_allows_v1')return ok({allowed:true});
  if(url.pathname==='/rest/v1/rpc/record_ai_usage_v1')return ok({recorded:true});
  if(url.pathname==='/rest/v1/rpc/record_usta_eval_candidate_v1')return ok({recorded:true});
  if(url.pathname==='/rest/v1/rpc/record_agent_proposals_v1')return ok({batchId:BATCH,proposals:JSON.parse(bodyText).p_proposals.map((p,i)=>({id:`c0000000-0000-4000-8000-00000000000${i+1}`,
   kind:p.kind,targetId:KOEFTE,payload:p.payload,before:{name:'Köfte Teller',priceCents:1200},status:'proposed'})),dropped:[]});
  if(url.host==='api.anthropic.com')return model(JSON.parse(bodyText),calls.filter(c=>c.host==='api.anthropic.com').length);
  if(url.host==='oauth2.googleapis.com')return ok({access_token:'ya29.mock-token',expires_in:3600,token_type:'Bearer'});
  if(url.host==='aiplatform.eu.rep.googleapis.com')return model(JSON.parse(bodyText),calls.filter(c=>c.host==='aiplatform.eu.rep.googleapis.com').length,url.pathname);
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request(`https://admin.koefteman.example${path}`,{method:'POST',
   headers:{'content-type':'application/json',authorization:`Bearer ${JWT}`},body:JSON.stringify({tenantId:TENANT,source:'ai',...body})}),env);
  const type=res.headers.get('content-type')??'';
  const text=await res.text();
  const events=type.includes('application/x-ndjson')?text.split('\n').filter(Boolean).map(l=>JSON.parse(l)):null;
  return {status:res.status,type,events,body:events?null:JSON.parse(text),calls,logs};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const KITCHEN='/api/agent/kitchen/chat',SORTIMENT='/api/agent/sortiment/chat';
const deltas=events=>events.filter(e=>e.type==='delta').map(e=>e.text);

test('orders, streamed: the model request streams, the text arrives in sentences, the last event is the unstreamed answer',async()=>{
 const answer='Nr. 34646 ist abgeholt. Die Barzahlung ist noch offen.\nDeshalb gibt es noch keinen Kassenbeleg.';
 let request;
 const r=await call(KITCHEN,on,{question:'was ist mit 34646',stream:true},{model:body=>{request=body;return sse([{type:'text',text:answer}],{pieces:7})}});
 assert.equal(r.status,200);assert.match(r.type,/application\/x-ndjson/);
 assert.equal(request.stream,true,'the model request streams');
 const last=r.events.at(-1);
 assert.deepEqual(last,{type:'done',status:200,data:{answer,proposals:[],actions:[]}});
 const pieces=deltas(r.events);
 assert.ok(pieces.length>=2,'more than one piece before the end');
 assert.ok(answer.startsWith(pieces.join('')),'the pieces are the start of the answer');
 for(const p of pieces.slice(0,-1))assert.match(p,/[.!?:\n]$/,'a piece ends at a sentence or a line');
 const time=JSON.parse(r.logs.find(l=>l.includes('usta_answer_time')));
 assert.deepEqual([time.area,time.status,time.stream,typeof time.firstMs,typeof time.ms],['orders',200,true,'number','number']);
 for(const line of r.logs)assert.ok(!line.includes('Barzahlung'),'no answer text in the log');
});

test('orders, unstreamed (no stream flag): one JSON answer and a plain model request, as before',async()=>{
 let request;
 const r=await call(KITCHEN,on,{question:'was ist mit 34646'},{model:body=>{request=body;return ok({id:'m',type:'message',role:'assistant',model:'claude-haiku-5-5',
  content:[{type:'text',text:'Nr. 34646 ist abgeholt.'}],stop_reason:'end_turn',usage:{input_tokens:900,output_tokens:20}})}});
 assert.equal(r.status,200);assert.equal(r.events,null);
 assert.deepEqual(r.body,{answer:'Nr. 34646 ist abgeholt.',proposals:[],actions:[]});
 assert.equal(request.stream,undefined);
});

test('orders, streamed: a call that reads first is withdrawn (reset), the answer after the read follows',async()=>{
 const r=await call(KITCHEN,on,{question:'was ist mit 34646',stream:true},{model:(body,n)=>n===1
  ?sse([{type:'text',text:'Ich schaue nach. '},{type:'tool_use',id:'tu_1',name:'read_orders',input:{orderNumbers:[34646]}}])
  :sse([{type:'text',text:'Nr. 34646 ist abgeholt. Alles gut.'}])});
 const types=r.events.map(e=>e.type);
 assert.ok(types.indexOf('reset')>types.indexOf('delta'),'what was shown of the first call is withdrawn');
 const after=r.events.slice(types.indexOf('reset')+1);
 assert.equal(deltas(after).join(''),'Nr. 34646 ist abgeholt.');
 assert.equal(r.events.at(-1).data.answer,'Nr. 34646 ist abgeholt. Alles gut.');
});

test('orders, streamed: a clear phone number in the model text is never sent; the end is the privacy refusal',async()=>{
 const r=await call(KITCHEN,on,{question:'was ist mit 34646',stream:true},{model:()=>sse([{type:'text',text:'Nr. 34646 ist abgeholt. Ruf an unter +49 170 2223334. Danke.'}],{pieces:9})});
 assert.ok(!r.events.some(e=>e.type==='delta'&&/2223334|170/.test(e.text)),'the number never goes out');
 assert.deepEqual([r.events.at(-1).type,r.events.at(-1).status,r.events.at(-1).data.code],['error',502,'answer_check_failed']);
 const time=JSON.parse(r.logs.find(l=>l.includes('usta_answer_time')));
 assert.deepEqual([time.level,time.status,time.stream,time.errorClass,time.reason],['error',502,true,'upstream_error','answer_check_failed']);
 for(const line of r.logs)assert.ok(!line.includes('2223334'),'no answer text in the log');
});

test('streamed: a closed gate and a platform switched off stay plain JSON, without a model call',async()=>{
 const closed=await call(KITCHEN,on,{question:'was ist mit 34646',stream:true},{gate:{enabled:false,released:false}});
 assert.equal(closed.status,403);assert.equal(closed.events,null);assert.equal(closed.body.code,'agent_off');
 assert.ok(!closed.calls.some(c=>c.host==='api.anthropic.com'));
 const off=await call(SORTIMENT,base,{question:'Was kostet der Köfte Teller?',stream:true});
 assert.equal(off.status,503);assert.equal(off.events,null);
});

test('Sortiment, streamed: text first, then the done event with the stored proposals',async()=>{
 const r=await call(SORTIMENT,on,{question:'Köfte Teller kostet jetzt 13,50',history:[],stream:true},{model:()=>sse([
  {type:'text',text:'Ich habe den neuen Preis vorbereitet. Bitte prüfe ihn unten.'},{type:'tool_use',id:'t1',name:'propose_product_change',input:{product:'P1',priceEuro:13.5}}])});
 assert.equal(r.status,200);
 assert.equal(deltas(r.events)[0],'Ich habe den neuen Preis vorbereitet.');
 const done=r.events.at(-1);
 assert.equal(done.type,'done');assert.equal(done.data.answer,'Ich habe den neuen Preis vorbereitet. Bitte prüfe ihn unten.');
 assert.equal(done.data.proposals.length,1);assert.equal(done.data.proposals[0].batchId,BATCH);
});

test('Vertex, streamed: :streamRawPredict with stream true, the same events',async()=>{
 const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
 const pkcs8=Buffer.from(await crypto.subtle.exportKey('pkcs8',pair.privateKey)).toString('base64');
 const account=JSON.stringify({type:'service_account',client_email:'usta-stream@koefteman-test.iam.gserviceaccount.com',
  private_key:`-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`});
 const env={...base,AGENT_AI_PROVIDER:'vertex',KNOWLEDGE_VERTEX_PROJECT:'koefteman-test',KNOWLEDGE_VERTEX_LOCATION:'eu',KNOWLEDGE_VERTEX_CREDENTIALS:account};
 let path,request;
 const r=await call(KITCHEN,env,{question:'was ist mit 34646',stream:true},{model:(body,n,p)=>{path=p;request=body;return sse([{type:'text',text:'Nr. 34646 ist abgeholt. Alles gut.'}])}});
 assert.equal(path,'/v1/projects/koefteman-test/locations/eu/publishers/anthropic/models/claude-haiku-5-5:streamRawPredict');
 assert.equal(request.stream,true);assert.equal(request.model,undefined);
 assert.equal(deltas(r.events)[0],'Nr. 34646 ist abgeholt.');
 assert.deepEqual(r.events.at(-1),{type:'done',status:200,data:{answer:'Nr. 34646 ist abgeholt. Alles gut.',proposals:[],actions:[]}});
});
