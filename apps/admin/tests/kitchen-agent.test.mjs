// Usta, the kitchen agent, in the admin Worker: POST /api/agent/kitchen/status and /api/agent/kitchen/chat. Off unless
// the platform switches the model on (AGENT_AI_PROVIDER) and the database switches the restaurant on and releases the
// caller's role; the read model runs under the caller's JWT; the model request carries no name, phone, e-mail,
// address, note or order id; the budget (month and the agent's day: kitchen_agent_budget_allows_v1) is asked (service
// role) before every model call and the tokens are recorded as feature agent; the day status (overview of the day asked
// for, else today) runs under the caller's JWT too and costs only itself when it fails; a read tool of the model runs
// under the caller's JWT; Claude Haiku 5.5 with the fixed part cached; nothing is written; the log line carries codes
// only; with AGENT_AI_PROVIDER=vertex the same question goes to Claude on Vertex AI in the EU with the Wissenskern's
// service account and is billed as vertex:claude-haiku-5-5. Mocked PostgREST, Anthropic API and Google (token endpoint,
// EU multi-region); synthetic data; a placeholder key string and a key pair made for the test; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',USER='11111111-0000-4000-8000-000000000001',JWT='user-jwt-mock';
const ORDER_ID='0f000000-0000-4000-8000-000000000002',NEW_ID='0f000000-0000-4000-8000-000000000003';
const base={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 ASSETS:{fetch:()=>new Response('asset')}};
const on={...base,AGENT_AI_PROVIDER:'anthropic',ANTHROPIC_API_KEY:'test-key-placeholder'};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const leak={customerName:'Erika Mustermann',customerPhone:'+49 170 2223334',customerEmail:'erika@example.invalid',notes:'Allergie: Nüsse',
 deliveryAddress:{address_line1:'Teststraße 7',city:'Berlin'}};
const order=(over={})=>({id:ORDER_ID,orderNumber:34646,channel:'online',orderType:'pickup',status:'picked_up',paymentMethod:'cash',paymentStatus:'pending',
 subtotalCents:2400,deliveryFeeCents:0,discountCents:0,totalCents:2400,createdAt:'2026-11-01T17:02:11+00:00',updatedAt:'2026-11-01T17:40:00+00:00',
 estimatedReadyAt:null,paymentExpiredAt:null,items:[{name:'Köfte Teller',quantity:2}],receiptsVisible:true,receipts:[],printJobs:[],...leak,...over});
const message=(content,usage={input_tokens:900,output_tokens:60,cache_read_input_tokens:0,cache_creation_input_tokens:0})=>ok({id:'msg_1',type:'message',
 role:'assistant',model:'claude-haiku-5-5',content,stop_reason:content.some(b=>b.type==='tool_use')?'tool_use':'end_turn',usage});

async function call(path,env,body,{role='kitchen',gate={enabled:true,released:true,role:'kitchen'},orders=()=>ok({role:'kitchen',receiptsEnabled:true,orders:[order()]}),
 dayOrders=args=>ok({role:'kitchen',receiptsEnabled:true,day:args.p_day,total:1,orders:[order()]}),
 overview=args=>ok({role:'kitchen',day:args.p_day,total:3,byStatus:{new:1,picked_up:2},byType:{pickup:3},byChannel:{online:2,counter:1},totalCents:5400,
  paid:{count:1,cents:1200},openPayments:{count:2,cents:4200},handedOverUnpaid:{count:1,cents:2400},failedPayments:0,refunded:0,receiptsVisibleOrders:3,
  receiptProblems:0,printFailed:1,firstAt:'2026-11-01T10:00:00+00:00',lastAt:'2026-11-01T17:02:11+00:00',...leak}),
 anthropic=()=>message([{type:'text',text:'Nr. 34646 ist abgeholt, aber die Barzahlung wurde nicht bestätigt; deshalb gibt es noch keinen Kassenbeleg.'}]),
 budget={allowed:true,reason:null},tenantActive=true,demo={enabled:false,masked:false,canChange:false,updatedAt:null}}={}){
 const calls=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  const headers=Object.fromEntries(new Headers(input instanceof Request?input.headers:init.headers));
  const bodyText=input instanceof Request?await input.text():init.body;
  calls.push({url:String(url),path:url.pathname,auth:headers.authorization,apiKey:headers['x-api-key'],body:bodyText});
  if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:USER,role,tenantActive});
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_access_v1')return ok(gate);
  if(url.pathname==='/rest/v1/rpc/get_tenant_demo_mode_v1')return ok(demo);
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_orders_v1')return orders(JSON.parse(bodyText));
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_orders_of_day_v1')return dayOrders(JSON.parse(bodyText));
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_day_overview_v1')return overview(JSON.parse(bodyText));
  if(url.pathname==='/rest/v1/rpc/kitchen_agent_budget_allows_v1'){const b=typeof budget==='function'?budget():budget;return b instanceof Response?b:ok(b);}
  if(url.pathname==='/rest/v1/rpc/record_ai_usage_v1')return ok({recorded:true});
  if(url.host==='api.anthropic.com')return anthropic(JSON.parse(bodyText),calls.filter(c=>c.path==='/v1/messages').length);
  if(url.host==='oauth2.googleapis.com'&&url.pathname==='/token')return ok({access_token:'ya29.mock-token',expires_in:3600,token_type:'Bearer'});
  if(url.host==='aiplatform.eu.rep.googleapis.com')return anthropic(JSON.parse(bodyText),calls.filter(c=>c.path.endsWith(':rawPredict')).length);
  throw new Error('unexpected request '+url);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request(`https://admin.koefteman.example${path}`,{method:'POST',
   headers:{'content-type':'application/json',authorization:`Bearer ${JWT}`},body:JSON.stringify({tenantId:TENANT,source:'ai',...body})}),env);
  return {status:res.status,body:await res.json(),calls,logs,line:JSON.parse(logs.find(l=>l.includes('api_request'))??'{}')};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}
const STATUS='/api/agent/kitchen/status',CHAT='/api/agent/kitchen/chat';
const paths=r=>r.calls.map(c=>c.path);

test('off by default: no model switch means inactive, the chat answers 503 and nothing reaches the database gate or a model',async()=>{
 const s=await call(STATUS,base);
 assert.deepEqual([s.status,s.body],[200,{active:false,reason:'platform_off'}]);
 const r=await call(CHAT,base,{question:'Was ist mit 34646?'});
 assert.equal(r.status,503);assert.equal(r.body.code,'agent_disabled');
 assert.deepEqual(paths(r),['/rest/v1/rpc/get_tenant_access_v1']);
 assert.deepEqual([r.line.route,r.line.errorClass,r.line.reason],[CHAT,'config_missing','off']);
 for(const env of [{...base,AGENT_AI_PROVIDER:'vertex',ANTHROPIC_API_KEY:'k'},{...base,AGENT_AI_PROVIDER:'anthropic'}]){
  const v=await call(CHAT,env,{question:'Was ist mit 34646?'});
  assert.equal(v.status,503);assert.ok(!v.calls.some(c=>/anthropic|googleapis/.test(c.url)));
 }
});

// Usta on Claude on Vertex AI in the EU (owner's word of 18.11.2026): the Wissenskern's project, location and service
// account (docs/WISSENSKERN.md); a key pair made for the test, never a real key.
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
const pkcs8=Buffer.from(await crypto.subtle.exportKey('pkcs8',pair.privateKey)).toString('base64');
const SERVICE_ACCOUNT=JSON.stringify({type:'service_account',client_email:'usta@koefteman-test.iam.gserviceaccount.com',
 private_key:`-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`});
const onVertex={...base,AGENT_AI_PROVIDER:'vertex',KNOWLEDGE_VERTEX_PROJECT:'koefteman-test',KNOWLEDGE_VERTEX_LOCATION:'eu',KNOWLEDGE_VERTEX_CREDENTIALS:SERVICE_ACCOUNT};
const RAW_PREDICT='/v1/projects/koefteman-test/locations/eu/publishers/anthropic/models/claude-haiku-5-5:rawPredict';

test('vertex: the same question goes to Claude Haiku 5.5 on Vertex AI in the EU, no personal data, billed as vertex:claude-haiku-5-5',async()=>{
 const s=await call(STATUS,onVertex);
 assert.deepEqual([s.status,s.body.active],[200,true]);
 let request;
 const r=await call(CHAT,onVertex,{question:'was ist mit der bestellung 34646 los'},{anthropic:body=>{request=body;return message([{type:'text',text:'Nr. 34646 ist abgeholt, aber die Barzahlung wurde nicht bestätigt.'}])}});
 assert.equal(r.status,200);
 assert.deepEqual(r.body,{answer:'Nr. 34646 ist abgeholt, aber die Barzahlung wurde nicht bestätigt.',proposals:[],actions:[]});
 assert.ok(!r.calls.some(c=>c.url.includes('api.anthropic.com')),'nothing goes to the Anthropic API');
 const model=r.calls.find(c=>c.path===RAW_PREDICT);
 assert.equal(new URL(model.url).host,'aiplatform.eu.rep.googleapis.com','the EU multi-region');
 assert.equal(model.auth,'Bearer ya29.mock-token');assert.equal(model.apiKey,undefined);
 for(const value of ['Erika','Mustermann','2223334','erika@example.invalid','Nüsse','Teststraße','Berlin',ORDER_ID,TENANT,USER,'PRIVATE KEY'])
  assert.ok(!model.body.includes(value),`${value} reached the model`);
 assert.equal(request.anthropic_version,'vertex-2023-10-16');
 assert.equal(request.model,undefined,'the model goes in the URL');
 assert.equal(request.fallbacks,undefined);
 assert.equal(request.system[0].cache_control.type,'ephemeral');
 assert.match(request.messages.at(-1).content,/Barzahlung bestätigen/);
 const budget=r.calls.findIndex(c=>c.path==='/rest/v1/rpc/kitchen_agent_budget_allows_v1'),sent=r.calls.findIndex(c=>c.path===RAW_PREDICT);
 assert.ok(budget>=0&&budget<sent,'the budget is asked before the model call');
 const usage=r.calls.find(c=>c.path==='/rest/v1/rpc/record_ai_usage_v1');
 assert.deepEqual(JSON.parse(usage.body),{p_tenant_id:TENANT,p_feature:'agent.orders',p_model:'vertex:claude-haiku-5-5',p_input_tokens:900,p_output_tokens:60,p_request_id:null,
  p_cache_write_tokens:0,p_cache_read_tokens:0});
 assert.ok(!r.logs.join('\n').match(/34646|Barzahlung|Erika|ya29|PRIVATE/),'log carries codes only');
});

test('vertex: incomplete or non-EU settings keep Usta off (no Google call); a provider failure is one plain line, the log names vertex and the Google status',async()=>{
 for(const [over,reason] of [[{KNOWLEDGE_VERTEX_CREDENTIALS:undefined},'vertex_not_configured'],[{KNOWLEDGE_VERTEX_LOCATION:'europe-west3'},'vertex_location_not_allowed'],
  [{KNOWLEDGE_VERTEX_CREDENTIALS:'{"type":"authorized_user"}'},'vertex_invalid_credentials']]){
  const s=await call(STATUS,{...onVertex,...over});
  assert.deepEqual(s.body,{active:false,reason:'platform_off'});
  const r=await call(CHAT,{...onVertex,...over},{question:'Was ist mit 34646?'});
  assert.deepEqual([r.status,r.body.code,r.line.reason],[503,'agent_disabled',reason]);
  assert.ok(!r.calls.some(c=>/googleapis|anthropic/.test(c.url)));
 }
 const r=await call(CHAT,onVertex,{question:'Was ist mit 34646?'},{anthropic:()=>ok({error:{code:404,status:'NOT_FOUND',
  message:'Publisher Model `projects/koefteman-test/locations/eu/publishers/anthropic/models/claude-haiku-5-5` not found.'}},404)});
 assert.deepEqual([r.status,r.body.code,r.body.error],[502,'model_rejected','Usta hat gerade einen technischen Fehler, wir sind informiert.']);
 const line=r.logs.map(l=>{try{return JSON.parse(l)}catch{return null}}).find(l=>l?.event==='agent_provider_error');
 assert.deepEqual(line,{event:'agent_provider_error',level:'warn',tenantId:TENANT,area:'orders',provider:'vertex',outcome:'model_rejected',providerStatus:404,providerType:'NOT_FOUND'});
 assert.ok(!r.logs.join('\n').includes('Publisher Model'),'no provider message in the log');
 // No quota in eu: Google answers 429; Usta keeps the rate limit's own text, no provider error line.
 const busy=await call(CHAT,onVertex,{question:'Was ist mit 34646?'},{anthropic:()=>ok({error:{code:429,status:'RESOURCE_EXHAUSTED',message:'Quota exceeded'}},429)});
 assert.deepEqual([busy.status,busy.body.code],[429,'model_rate_limited']);
 assert.ok(!busy.logs.some(l=>l.includes('agent_provider_error')));
});

test('restaurant switched off or role not released: inactive, chat 403, no read and no model call',async()=>{
 for(const [gate,reason] of [[{enabled:false,released:false,role:'kitchen'},'agent_off'],[{enabled:true,released:false,role:'staff'},'role_not_released']]){
  const s=await call(STATUS,on,{},{gate});
  assert.deepEqual(s.body,{active:false,reason});
  const r=await call(CHAT,on,{question:'Was ist mit 34646?'},{gate});
  assert.equal(r.status,403);assert.equal(r.body.code,reason);
  assert.deepEqual(paths(r),['/rest/v1/rpc/get_tenant_access_v1','/rest/v1/rpc/kitchen_agent_access_v1']);
  assert.equal(r.calls[1].auth,`Bearer ${JWT}`,'the gate is asked under the caller JWT');
 }
 const s=await call(STATUS,on);
 assert.deepEqual(s.body,{active:true,access:'propose'},'the kitchen proposes in the orders (central role matrix)');
});

test('"was ist mit 34646": read under the caller JWT, model sees no personal data, answer back, budget (month and day) and usage as feature agent.orders',async()=>{
 let request;
 const r=await call(CHAT,on,{question:'was ist mit der bestellung 34646 los'},{anthropic:body=>{request=body;return message([{type:'text',text:'Nr. 34646 ist abgeholt, aber die Barzahlung wurde nicht bestätigt.'}])}});
 assert.equal(r.status,200);
 assert.deepEqual(r.body,{answer:'Nr. 34646 ist abgeholt, aber die Barzahlung wurde nicht bestätigt.',proposals:[],actions:[]});
 assert.deepEqual(paths(r),['/rest/v1/rpc/get_tenant_access_v1','/rest/v1/rpc/kitchen_agent_access_v1','/rest/v1/rpc/kitchen_agent_budget_allows_v1',
  '/rest/v1/rpc/get_tenant_demo_mode_v1','/rest/v1/rpc/kitchen_agent_day_overview_v1','/rest/v1/rpc/kitchen_agent_orders_v1','/v1/messages','/rest/v1/rpc/record_ai_usage_v1'],
  'the budget is asked once the gates are open, next to the reads, and before the model call');
 assert.equal(r.calls.find(c=>c.path==='/rest/v1/rpc/kitchen_agent_budget_allows_v1').auth,'Bearer service-mock');
 const read=r.calls.find(c=>c.path==='/rest/v1/rpc/kitchen_agent_orders_v1');
 assert.equal(read.auth,`Bearer ${JWT}`,'read model under the caller JWT, never the service role');
 assert.deepEqual(JSON.parse(read.body),{p_tenant_id:TENANT,p_order_numbers:[34646],p_limit:30});
 const model=r.calls.find(c=>c.path==='/v1/messages');
 assert.equal(model.apiKey,'test-key-placeholder');assert.equal(new URL(model.url).host,'api.anthropic.com');
 for(const value of ['Erika','Mustermann','2223334','erika@example.invalid','Nüsse','Teststraße','Berlin',ORDER_ID,TENANT,USER])
  assert.ok(!model.body.includes(value),`${value} reached the model`);
 assert.match(request.messages.at(-1).content,/Barzahlung bestätigen/);
 assert.match(request.messages.at(-1).content,/"tagesueberblick":\{"tag":"[^"]+ \(heute\)"/,'the day status of today goes along with an order by number');
 assert.equal(request.fallbacks,undefined,'only the configured model answers: no server-side fallback');
 assert.equal(request.model,'claude-haiku-5-5','the default model: Claude Haiku 5.5');
 assert.equal(request.system[0].cache_control.type,'ephemeral');
 const usage=r.calls.find(c=>c.path==='/rest/v1/rpc/record_ai_usage_v1');
 assert.equal(usage.auth,'Bearer service-mock');
 assert.deepEqual(JSON.parse(usage.body),{p_tenant_id:TENANT,p_feature:'agent.orders',p_model:'anthropic:claude-haiku-5-5',p_input_tokens:900,p_output_tokens:60,p_request_id:null,
  p_cache_write_tokens:0,p_cache_read_tokens:0});
 assert.ok(!r.logs.join('\n').match(/34646|Barzahlung|Erika/),'log carries codes only');
 assert.deepEqual([r.line.route,r.line.status,r.line.tenantId],[CHAT,200,TENANT]);
 assert.ok(!r.calls.some(c=>/accept_order|\/rest\/v1\/orders/.test(c.path)),'nothing is written');
});

test('proposal: only "accept" of a new order comes back as a proposal; the Worker itself changes nothing',async()=>{
 const orders=()=>ok({role:'kitchen',receiptsEnabled:false,orders:[order({id:NEW_ID,orderNumber:512,status:'new'}),order()]});
 const r=await call(CHAT,on,{question:'Nimm 512 und 34646 an'},{orders,anthropic:()=>message([{type:'text',text:'Nr. 512 kann angenommen werden; Nr. 34646 ist schon abgeholt.'},
  {type:'tool_use',id:'t1',name:'propose_accept_order',input:{orderNumber:512}},{type:'tool_use',id:'t2',name:'propose_accept_order',input:{orderNumber:34646}}])});
 assert.equal(r.status,200);
 assert.deepEqual(r.body.proposals,[{action:'accept_order',orderId:NEW_ID,orderNumber:512,channel:'online',orderType:'pickup',paymentMethod:'cash',paymentStatus:'pending',
  totalCents:2400,items:[{name:'Köfte Teller',quantity:2}]}]);
 assert.ok(!r.calls.some(c=>/accept_order/.test(c.path)));
});

test('the database refuses the read (switch turned off meanwhile): 403 with its code, no model call',async()=>{
 const r=await call(CHAT,on,{question:'Was ist mit 34646?'},{orders:()=>ok({code:'42501',message:'off',hint:'agent_off'},403)});
 assert.equal(r.status,403);assert.equal(r.body.code,'agent_off');
 assert.ok(!r.calls.some(c=>c.path==='/v1/messages'));
});

test('budget used up: 429, no model call; suspended restaurants and non-members are refused before any gate',async()=>{
 const r=await call(CHAT,on,{question:'Was ist mit 34646?'},{budget:{allowed:false,reason:'budget_exhausted'}});
 assert.equal(r.status,429);assert.equal(r.body.code,'budget_exhausted');
 assert.ok(!r.calls.some(c=>c.path==='/v1/messages'));
 const s=await call(CHAT,on,{question:'x'},{tenantActive:false});
 assert.equal(s.status,403);assert.deepEqual(paths(s),['/rest/v1/rpc/get_tenant_access_v1']);
 const n=await call(STATUS,on,{},{role:null});
 assert.equal(n.status,403);assert.deepEqual(paths(n),['/rest/v1/rpc/get_tenant_access_v1']);
});

test('"hatte ich gestern eine Bestellung?": the orders of yesterday under the caller JWT; the model gets the date and local times',async()=>{
 let request;
 const r=await call(CHAT,on,{question:'hatte ich gestern eine Bestellung?'},{anthropic:body=>{request=body;return message([{type:'text',text:'Ja, gestern gab es Nr. 34646.'}])}});
 assert.equal(r.status,200);
 assert.deepEqual(paths(r),['/rest/v1/rpc/get_tenant_access_v1','/rest/v1/rpc/kitchen_agent_access_v1','/rest/v1/rpc/kitchen_agent_budget_allows_v1',
  '/rest/v1/rpc/get_tenant_demo_mode_v1','/rest/v1/rpc/kitchen_agent_day_overview_v1','/rest/v1/rpc/kitchen_agent_orders_of_day_v1','/v1/messages','/rest/v1/rpc/record_ai_usage_v1']);
 const read=r.calls.find(c=>c.path==='/rest/v1/rpc/kitchen_agent_orders_of_day_v1');
 assert.equal(read.auth,`Bearer ${JWT}`,'read under the caller JWT, never the service role');
 const args=JSON.parse(read.body);
 const overviewRead=r.calls.find(c=>c.path==='/rest/v1/rpc/kitchen_agent_day_overview_v1');
 assert.equal(overviewRead.auth,`Bearer ${JWT}`,'the overview under the caller JWT too');
 assert.deepEqual(JSON.parse(overviewRead.body),{p_tenant_id:TENANT,p_day:args.p_day},'the overview of the same day');
 assert.deepEqual(Object.keys(args).sort(),['p_day','p_limit','p_tenant_id']);
 assert.match(args.p_day,/^\d{4}-\d{2}-\d{2}$/);assert.equal(args.p_limit,30);
 const ctx=JSON.parse(/<bestellungen>\n(.*)\n<\/bestellungen>/s.exec(request.messages.at(-1).content)[1]);
 assert.match(ctx.jetzt,/^(Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag), \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2} Uhr$/);
 assert.match(ctx.auswahl,/^Alle Bestellungen vom .* \(gestern\)$/);
 assert.ok(ctx.bestellungenKurz[0].startsWith('Nr. 34646 · Abgeholt'),ctx.bestellungenKurz[0]);
 assert.ok(ctx.bestellungenKurz[0].includes(' 18:02'),'Berlin local time: '+ctx.bestellungenKurz[0]);
 const model=r.calls.find(c=>c.path==='/v1/messages');
 for(const value of ['Erika','Mustermann','2223334','erika@example.invalid','Nüsse','Teststraße','Berlin',ORDER_ID,TENANT,USER])
  assert.ok(!model.body.includes(value),`${value} reached the model`);
 assert.ok(!/TELEFON_\d/.test(JSON.stringify(request.messages)),'no time became a phone placeholder');
 assert.match(ctx.tagesueberblick.tag,/ \(gestern\)$/);
 assert.equal(ctx.tagesueberblick.bestellungen,3);
});

test('"Wie läuft der Tag?": current orders and today\'s overview; without the overview function (not migrated yet) the answer still comes',async()=>{
 let request;
 const anthropic=body=>{request=body;return message([{type:'text',text:'Heute 3 Bestellungen, eine wartet auf Annahme.'}])};
 const r=await call(CHAT,on,{question:'Wie läuft der Tag bisher?'},{anthropic});
 assert.equal(r.status,200);
 assert.deepEqual(paths(r).slice(4,6),['/rest/v1/rpc/kitchen_agent_day_overview_v1','/rest/v1/rpc/kitchen_agent_orders_v1']);
 assert.deepEqual(JSON.parse(r.calls.find(c=>c.path==='/rest/v1/rpc/kitchen_agent_orders_v1').body),{p_tenant_id:TENANT,p_order_numbers:null,p_limit:30});
 const ctx=JSON.parse(/<bestellungen>\n(.*)\n<\/bestellungen>/s.exec(request.messages.at(-1).content)[1]);
 assert.match(ctx.tagesueberblick.tag,/ \(heute\)$/);
 assert.deepEqual([ctx.tagesueberblick.bestellungen,ctx.tagesueberblick.summeOhneStornierte,ctx.tagesueberblick.offeneZahlungen,ctx.tagesueberblick.druckFehler],
  [3,'54,00 €',{anzahl:2,summe:'42,00 €'},1]);
 const model=r.calls.find(c=>c.path==='/v1/messages');
 for(const value of ['Erika','Mustermann','2223334','erika@example.invalid','Nüsse','Teststraße','Berlin',ORDER_ID,TENANT,USER])
  assert.ok(!model.body.includes(value),`${value} reached the model`);
 const missing=await call(CHAT,on,{question:'Wie läuft der Tag bisher?'},{anthropic,overview:()=>ok({code:'PGRST202',message:'not found'},404)});
 assert.equal(missing.status,200);
 assert.equal('tagesueberblick' in JSON.parse(/<bestellungen>\n(.*)\n<\/bestellungen>/s.exec(request.messages.at(-1).content)[1]),false);
 const byNumber=await call(CHAT,on,{question:'Was ist mit 34646?',pageContext:false});
 assert.ok(!paths(byNumber).includes('/rest/v1/rpc/kitchen_agent_day_overview_v1'),'"Sieht: …" off: no day status for orders by number');
});

test('daily budget used up: 429 "Tagesbudget erreicht", no model call; the month\'s refusal keeps its own message',async()=>{
 const r=await call(CHAT,on,{question:'Was ist mit 34646?'},{budget:{allowed:false,reason:'daily_budget_exhausted',message:'Tagesbudget erreicht: Usta hat heute 1.00 von 1.00 € verbraucht.'}});
 assert.equal(r.status,429);assert.equal(r.body.code,'daily_budget_exhausted');assert.match(r.body.error,/^Tagesbudget erreicht/);
 assert.ok(!r.calls.some(c=>c.path==='/v1/messages'));
 assert.deepEqual([r.line.errorClass,r.line.reason],['rate_limited','daily_budget_exhausted'],'logged with its code');
 for(const budget of [null,{allowed:'yes'},{}]){
  const odd=await call(CHAT,on,{question:'Was ist mit 34646?'},{budget});
  assert.equal(odd.body.code,'budget_exhausted','an unexpected answer refuses (fail closed)');assert.ok(!odd.calls.some(c=>c.path==='/v1/messages'));
 }
});

test('budget check fails (guard RPC 500): 503 model_unavailable, logged as budget_check_failed, no model call; the month\'s refusal keeps its monthly text',async()=>{
 const r=await call(CHAT,on,{question:'Was ist mit 34646?'},{budget:()=>ok({message:'boom'},500)});
 assert.equal(r.status,503);assert.equal(r.body.code,'model_unavailable');
 assert.equal(r.body.error,'Der KI-Dienst ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal.');
 assert.equal(r.line.reason,'budget_check_failed');assert.ok(!r.calls.some(c=>c.path==='/v1/messages'));
 const day=await call(CHAT,on,{question:'Was ist mit 34646?'},{budget:{allowed:false,reason:'daily_budget_exhausted'}});
 assert.equal(day.body.error,'Tagesbudget erreicht: Das KI-Tagesbudget für Usta ist für heute aufgebraucht. Usta antwortet morgen wieder.');
 const month=await call(CHAT,on,{question:'Was ist mit 34646?'},{budget:{allowed:false,reason:'budget_exhausted'}});
 assert.equal(month.status,429);assert.equal(month.body.code,'budget_exhausted');
 assert.equal(month.body.error,'Das KI-Budget deines Betriebs für diesen Monat ist aufgebraucht.');
});

test('a read tool of the model runs in the Worker under the caller JWT; the answer comes back; budget and usage for each call',async()=>{
 const bodies=[];
 const anthropic=(body,n)=>{bodies.push(body);return n===1
  ?message([{type:'thinking',thinking:'',signature:'s'},{type:'tool_use',id:'tu_1',name:'read_orders',input:{orderNumbers:[48213]}}],{input_tokens:300,output_tokens:40,cache_read_input_tokens:0,cache_creation_input_tokens:2000})
  :message([{type:'text',text:'Nr. 48213 ist in Zubereitung.'}],{input_tokens:200,output_tokens:30,cache_read_input_tokens:2400,cache_creation_input_tokens:0})};
 const orders=args=>ok({role:'kitchen',receiptsEnabled:true,orders:args.p_order_numbers?[order({orderNumber:48213,status:'in_preparation'})]:[order()]});
 const r=await call(CHAT,on,{question:'Was ist in Zubereitung?'},{anthropic,orders});
 assert.equal(r.status,200);assert.equal(r.body.answer,'Nr. 48213 ist in Zubereitung.');
 const reads=r.calls.filter(c=>c.path==='/rest/v1/rpc/kitchen_agent_orders_v1');
 assert.deepEqual(reads.map(c=>[c.auth,JSON.parse(c.body).p_order_numbers]),[[`Bearer ${JWT}`,null],[`Bearer ${JWT}`,[48213]]]);
 assert.equal(r.calls.filter(c=>c.path==='/rest/v1/rpc/kitchen_agent_budget_allows_v1').length,2,'budget before each model call');
 assert.deepEqual(r.calls.filter(c=>c.path==='/rest/v1/rpc/record_ai_usage_v1').map(c=>JSON.parse(c.body)).map(b=>[b.p_feature,b.p_input_tokens,b.p_output_tokens,b.p_cache_write_tokens,b.p_cache_read_tokens]),
  [['agent.orders',300,40,2000,0],['agent.orders',200,30,0,2400]],'cache writes and reads recorded on their own (priced by the database)');
 assert.deepEqual(bodies[1].messages.at(-2).content[1],{type:'tool_use',id:'tu_1',name:'read_orders',input:{orderNumbers:[48213]}});
 const result=bodies[1].messages.at(-1).content[0];
 assert.equal(result.tool_use_id,'tu_1');assert.match(result.content,/"nummer":48213/);
 for(const value of ['Erika','Mustermann','2223334','erika@example.invalid','Nüsse','Teststraße','Berlin',ORDER_ID,TENANT,USER])
  assert.ok(!JSON.stringify(bodies).includes(value),`${value} reached the model`);
 assert.ok(!r.calls.some(c=>/accept_order|\/rest\/v1\/orders/.test(c.path)),'nothing is written');
});

test('wrangler.jsonc: Usta runs on Claude Haiku 5.5 in production and staging (a var, no secret command)',()=>{
 const text=readFileSync(new URL('../wrangler.jsonc',import.meta.url),'utf8').replace(/^\s*\/\/.*$/gm,'');
 const config=JSON.parse(text);
 assert.equal(config.vars.AGENT_AI_MODEL,'claude-haiku-5-5');
 assert.equal(config.env.staging.vars.AGENT_AI_MODEL,'claude-haiku-5-5');
 // The menu import from a photo or PDF in Sortiment (docs/USTA_SORTIMENT.md S3): Sonnet 5.5 only there.
 assert.equal(config.vars.AGENT_IMPORT_MODEL,'claude-sonnet-5-5');
 assert.equal(config.env.staging.vars.AGENT_IMPORT_MODEL,'claude-sonnet-5-5');
 assert.equal(config.vars.PAYMENT_MODE,'live');assert.equal(config.env.staging.vars.PAYMENT_MODE,'test');
});

test('Vorführ-Modus: the switch is read under the caller JWT; the answer carries masked values, the model never the real ones',async()=>{
 let request;
 const anthropic=body=>{request=body;const q=body.messages.at(-1).content.split('Frage: ')[1];const [person]=/PERSON_[A-Z]{1,2}/.exec(q);
  return message([{type:'text',text:`${person} wartet auf Nr. 34646.`}])};
 const question='Frau Mustermann hat angerufen: was ist mit 34646?';
 const r=await call(CHAT,on,{question},{anthropic,demo:{enabled:true,masked:true,canChange:false,updatedAt:null}});
 assert.equal(r.status,200);
 assert.equal(r.calls.find(c=>c.path==='/rest/v1/rpc/get_tenant_demo_mode_v1').auth,`Bearer ${JWT}`);
 assert.ok(!JSON.stringify(request).includes('Mustermann'),'the name never reaches the model');
 assert.equal(r.body.answer,'M*** wartet auf Nr. 34646.');
 const off=await call(CHAT,on,{question},{anthropic});
 assert.equal(off.body.answer,'Mustermann wartet auf Nr. 34646.','off: the real value comes back as before');
 const unknown=await call(CHAT,on,{question},{anthropic,demo:null});
 assert.equal(unknown.body.answer,'M*** wartet auf Nr. 34646.','switch not readable: masked');
});
