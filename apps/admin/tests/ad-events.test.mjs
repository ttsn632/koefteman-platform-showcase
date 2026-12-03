// Werbe-Tracking step 3 in the admin Worker (docs/WERBE_TRACKING.md): the cron sends the server purchase events of the
// outbox (kind ads.purchase) to the Meta Conversions API and the TikTok Events API, only while ADS_EVENTS_ENABLED is
// "true". The event ID is the order ID, the one the browser pixel sends (deduplication). Mocked Supabase, Meta and
// TikTok; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',OTHER='aaaaaaaa-0000-4000-8000-00000000000b';
const ORDER='bbbbbbbb-0000-4000-8000-000000000001',ORDER2='bbbbbbbb-0000-4000-8000-000000000002';
const env={VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service',ASSETS:{fetch:()=>new Response('asset')},ADS_EVENTS_ENABLED:'true'};
const META_TOKEN='EAAGm0PX4ZCpsBAKZCZBmetaSecretToken0123456789',TIKTOK_TOKEN='a1b2c3d4e5f6tiktokSecretToken0123456789';
const PIXEL='123456789012345',TT_PIXEL='CABCDEFGHIJ1234567890';
const EMAIL_HASH='a'.repeat(64),PHONE_HASH='b'.repeat(64),PHONE_E164_HASH='c'.repeat(64),EXTERNAL_HASH='d'.repeat(64);
const SECRETS=new RegExp([META_TOKEN,TIKTOK_TOKEN,EMAIL_HASH,PHONE_HASH,PHONE_E164_HASH,EXTERNAL_HASH,'198\\.51\\.100\\.23','fb\\.1\\.17','Mozilla/5\\.0 \\(Test\\)'].join('|'));
const ok=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
const job=(provider,over={})=>({id:`job-${provider}`,tenantId:TENANT,provider,kind:'ads.purchase',subjectType:'order',subjectId:ORDER,payload:{},attempts:1,maxAttempts:8,leaseToken:`lease-${provider}`,...over});
const minutesAgo=m=>new Date(Date.now()-m*60000).toISOString();
function context(provider,{event={},order={},user,channel={}}={}){
 return {event:{status:'queued',eventId:ORDER,queuedAt:minutesAgo(5),consentGranted:true,
   match:provider==='meta'?{ip:'198.51.100.23',userAgent:'Mozilla/5.0 (Test)',fbp:'fb.1.1700000000000.42',fbc:'fb.1.1700000000000.AbC'}
    :{ip:'198.51.100.23',userAgent:'Mozilla/5.0 (Test)',ttp:'01HTTP',ttclid:'E.C.P.click'},...event},
  order:{id:ORDER,status:'confirmed',paymentStatus:'pending',totalCents:1925,currency:'EUR',
   contents:[{id:'cccccccc-0000-4000-8000-000000000001',quantity:2,priceCents:750},{id:'cccccccc-0000-4000-8000-000000000002',quantity:1,priceCents:250}],...order},
  user:user??{emailHash:EMAIL_HASH,phoneHash:PHONE_HASH,phoneE164Hash:PHONE_E164_HASH,externalIdHash:EXTERNAL_HASH},
  channel:{enabled:true,serverEvents:true,advancedMatching:true,...channel},shopUrl:'https://bestellen.koefteman.de/'};
}

function harness({jobs={meta:[job('meta')],tiktok:[]},ctx=(provider)=>context(provider),channels={meta:{testMode:false,testEventCode:null},tiktok:{testMode:true,testEventCode:'TEST12345'}},
 stored={meta:META_TOKEN,tiktok:TIKTOK_TOKEN},meta,tiktok}={}){
 const calls=[];
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),call={url:String(input),host:url.host,path:url.pathname,method:init.method??'GET',headers:init.headers??{},body:init.body};calls.push(call);
  if(url.host==='supabase.mock'){
   const args=JSON.parse(init.body);call.rpc=url.pathname.split('/').pop();call.args=args;
   assert.equal(init.headers.authorization,'Bearer service','outbox RPCs go through the service role');
   if(call.rpc==='claim_integration_jobs_v1')return ok(jobs[args.p_provider]??[]);
   if(call.rpc==='order_ad_event_context_v1')return ok(ctx(args.p_provider,args));
   if(call.rpc==='ad_channel_token_v1'){
    const token=stored[args.p_provider];
    return ok(token?{token,pixelId:args.p_provider==='meta'?PIXEL:TT_PIXEL,...channels[args.p_provider]}:null);
   }
   if(call.rpc==='finish_order_ad_event_v1')return ok(true);
   if(call.rpc==='finish_integration_job_v1')return ok('succeeded');
   throw Error('unexpected rpc '+url.pathname);
  }
  if(url.host==='graph.facebook.com'){call.provider='meta';call.json=JSON.parse(init.body);return meta?meta(call):ok({events_received:1,fbtrace_id:'x'})}
  if(url.host==='business-api.tiktok.com'){call.provider='tiktok';call.json=JSON.parse(init.body);return tiktok?tiktok(call):ok({code:0,message:'OK'})}
  throw Error('unexpected request '+url);
 };
 return {calls,fetch,rpcs:name=>calls.filter(c=>c.rpc===name).map(c=>c.args),providerCalls:()=>calls.filter(c=>c.provider)};
}
async function cron(h,over={}){
 const prev=globalThis.fetch,logs=[],keep={log:console.log,warn:console.warn,error:console.error};
 globalThis.fetch=h.fetch;for(const level of ['log','warn','error'])console[level]=(...a)=>logs.push(a.map(String).join(' '));
 const waits=[];
 try{await worker.scheduled({},{...env,...over},{waitUntil:p=>waits.push(p)});await Promise.all(waits)}
 finally{globalThis.fetch=prev;Object.assign(console,keep)}
 assert.doesNotMatch(logs.join('\n'),SECRETS,'no token, hash, IP address or user agent in a log line');
 for(const c of h.calls)assert.doesNotMatch(c.url,SECRETS,'no token or customer data in a URL');
 return {waits,logs:logs.map(l=>{try{return JSON.parse(l)}catch{return {raw:l}}})};
}
const finishes=h=>h.rpcs('finish_integration_job_v1').map(f=>[f.p_job_id,f.p_outcome,f.p_error_code]);
const eventFinishes=h=>h.rpcs('finish_order_ad_event_v1').map(f=>[f.p_provider,f.p_status,f.p_error_code,f.p_test]);

test('kill switch: nothing is claimed or sent unless ADS_EVENTS_ENABLED is exactly "true"',async()=>{
 for(const flag of [undefined,'false','1','TRUE']){
  const h=harness();
  const {waits}=await cron(h,{ADS_EVENTS_ENABLED:flag});
  assert.equal(waits.length,0,String(flag));
  assert.equal(h.calls.length,0,String(flag));
 }
 const h=harness();
 const {logs}=await cron(h);
 assert.deepEqual(h.rpcs('claim_integration_jobs_v1'),[
  {p_provider:'meta',p_limit:50,p_lease_seconds:60,p_tenant_id:null,p_kinds:['ads.purchase']},
  {p_provider:'tiktok',p_limit:50,p_lease_seconds:60,p_tenant_id:null,p_kinds:['ads.purchase']}]);
 const line=logs.find(l=>l.event==='cron_job');
 assert.deepEqual([line.job,line.outcome,line.count],['ad_events','ok',1]);
});

test('meta: Purchase over the Conversions API with the order ID as event ID, the final total and hashed customer data',async()=>{
 const h=harness();
 const {logs}=await cron(h);
 assert.deepEqual(h.rpcs('order_ad_event_context_v1'),[{p_tenant_id:TENANT,p_provider:'meta',p_order_id:ORDER}]);
 const [call]=h.providerCalls();
 assert.equal(call.method,'POST');
 assert.equal(call.url,`https://graph.facebook.com/v23.0/${PIXEL}/events`);
 assert.equal(call.headers.authorization,`Bearer ${META_TOKEN}`);
 assert.equal(call.json.test_event_code,undefined,'no test code outside test mode');
 const [event]=call.json.data;
 assert.equal(event.event_name,'Purchase');
 assert.equal(event.event_id,ORDER,'same event ID as the browser pixel (order ID)');
 assert.equal(event.action_source,'website');
 assert.equal(event.event_source_url,'https://bestellen.koefteman.de/');
 assert.ok(Math.abs(event.event_time-Math.floor((Date.now()-5*60000)/1000))<5,'event time is the purchase moment');
 assert.deepEqual(event.user_data,{client_ip_address:'198.51.100.23',client_user_agent:'Mozilla/5.0 (Test)',fbp:'fb.1.1700000000000.42',fbc:'fb.1.1700000000000.AbC',
  em:[EMAIL_HASH],ph:[PHONE_HASH],external_id:[EXTERNAL_HASH]});
 assert.deepEqual(event.custom_data,{currency:'EUR',value:19.25,order_id:ORDER,content_type:'product',
  content_ids:['cccccccc-0000-4000-8000-000000000001','cccccccc-0000-4000-8000-000000000002'],num_items:3,
  contents:[{id:'cccccccc-0000-4000-8000-000000000001',quantity:2,item_price:7.5},{id:'cccccccc-0000-4000-8000-000000000002',quantity:1,item_price:2.5}]});
 assert.deepEqual(eventFinishes(h),[['meta','sent',null,false]]);
 assert.deepEqual(finishes(h),[['job-meta','succeeded',null]]);
 assert.deepEqual(logs.filter(l=>l.event==='ads_event').map(l=>[l.provider,l.outcome,l.tenantId]),[['meta','sent',TENANT]]);
});

test('tiktok: CompletePayment over the Events API with the test event code in test mode, phone hashed in E.164',async()=>{
 const h=harness({jobs:{meta:[],tiktok:[job('tiktok')]}});
 await cron(h);
 const [call]=h.providerCalls();
 assert.equal(call.url,'https://business-api.tiktok.com/open_api/v1.3/event/track/');
 assert.equal(call.headers['access-token'],TIKTOK_TOKEN);
 assert.equal(call.json.event_source,'web');
 assert.equal(call.json.event_source_id,TT_PIXEL);
 assert.equal(call.json.test_event_code,'TEST12345');
 const [event]=call.json.data;
 assert.equal(event.event,'CompletePayment');
 assert.equal(event.event_id,ORDER,'same event ID as the browser pixel (order ID)');
 assert.deepEqual(event.user,{email:EMAIL_HASH,phone:PHONE_E164_HASH,external_id:EXTERNAL_HASH,ttp:'01HTTP',ttclid:'E.C.P.click',ip:'198.51.100.23',user_agent:'Mozilla/5.0 (Test)'});
 assert.deepEqual(event.page,{url:'https://bestellen.koefteman.de/'});
 assert.deepEqual(event.properties,{currency:'EUR',value:19.25,order_id:ORDER,content_type:'product',contents:[
  {content_id:'cccccccc-0000-4000-8000-000000000001',content_type:'product',quantity:2,price:7.5},
  {content_id:'cccccccc-0000-4000-8000-000000000002',content_type:'product',quantity:1,price:2.5}]});
 assert.deepEqual(eventFinishes(h),[['tiktok','sent',null,true]],'recorded as test event');
});

test('without advanced matching only the browser IDs, IP address and user agent go along',async()=>{
 const h=harness({ctx:p=>context(p,{user:{},channel:{advancedMatching:false}})});
 await cron(h);
 const [event]=h.providerCalls()[0].json.data;
 assert.deepEqual(Object.keys(event.user_data).sort(),['client_ip_address','client_user_agent','fbc','fbp']);
});

test('nothing is sent when the consent was withdrawn, the channel is off, the order cancelled, the purchase too old or the token missing',async()=>{
 const cases=[
  [{event:{consentGranted:false}},'consent_withdrawn'],
  [{channel:{enabled:false}},'channel_off'],
  [{channel:{serverEvents:false}},'channel_off'],
  [{order:{status:'cancelled'}},'cancelled'],
  [{order:{paymentStatus:'refunded'}},'cancelled'],
  [{event:{queuedAt:minutesAgo(8*24*60)}},'expired'],
 ];
 for(const [over,code] of cases){
  const h=harness({ctx:p=>context(p,over)});
  const {logs}=await cron(h);
  assert.deepEqual(h.providerCalls(),[],code);
  assert.deepEqual(eventFinishes(h),[['meta','skipped',code,false]],code);
  assert.deepEqual(finishes(h),[['job-meta','skipped',code]],code);
  assert.deepEqual(logs.filter(l=>l.event==='ads_event').map(l=>[l.outcome,l.errorClass]),[['skipped',code]],code);
 }
 let h=harness({stored:{}});
 await cron(h);
 assert.deepEqual(h.providerCalls(),[]);
 assert.deepEqual(eventFinishes(h),[['meta','skipped','token_missing',false]]);
 // An event that is not queued (already finished, expired by the purge) is left alone.
 h=harness({ctx:p=>context(p,{event:{status:'skipped'}})});
 await cron(h);
 assert.deepEqual(h.providerCalls(),[]);
 assert.deepEqual(eventFinishes(h),[]);
 assert.deepEqual(finishes(h),[['job-meta','skipped','nothing_to_send']]);
 h=harness({ctx:()=>({event:null})});
 await cron(h);
 assert.deepEqual([h.providerCalls().length,finishes(h)],[0,[['job-meta','skipped','nothing_to_send']]]);
});

test('provider answers: rejected token fails and shows on the card, rate limit pauses the restaurant, outage retries',async()=>{
 let h=harness({meta:()=>ok({error:{code:190,message:'Invalid OAuth access token'}},400)});
 await cron(h);
 assert.deepEqual(eventFinishes(h),[['meta','failed','token_invalid',false]]);
 assert.deepEqual(finishes(h),[['job-meta','failed','token_invalid']]);
 h=harness({meta:()=>ok({error:{code:100,message:'Invalid parameter'}},400)});
 await cron(h);
 assert.deepEqual(eventFinishes(h),[['meta','failed','rejected',false]]);
 // Rate limit: deferred with a pause; the second job of the same restaurant waits without a request, another
 // restaurant's job still goes out.
 const jobs={meta:[job('meta'),job('meta',{id:'job-meta-2',leaseToken:'l2',subjectId:ORDER2}),job('meta',{id:'job-meta-3',leaseToken:'l3',tenantId:OTHER})],tiktok:[]};
 let first=true;
 h=harness({jobs,meta:()=>{if(first){first=false;return ok({error:{code:17,message:'User request limit reached'}},400)}return ok({events_received:1})}});
 await cron(h);
 assert.equal(h.providerCalls().length,2);
 assert.deepEqual(h.rpcs('finish_integration_job_v1').map(f=>[f.p_job_id,f.p_outcome,f.p_retry_after_seconds]),
  [['job-meta','deferred',300],['job-meta-2','deferred',300],['job-meta-3','succeeded',null]]);
 assert.deepEqual(eventFinishes(h),[['meta','sent',null,false]],'a deferred event stays queued');
 h=harness({jobs:{meta:[],tiktok:[job('tiktok')]},tiktok:()=>ok({code:40100,message:'Too many requests'})});
 await cron(h);
 assert.deepEqual(finishes(h),[['job-tiktok','deferred','rate_limited']]);
 h=harness({meta:()=>ok({error:{message:'down'}},503)});
 await cron(h);
 assert.deepEqual(finishes(h),[['job-meta','retry','provider_unavailable']]);
 assert.deepEqual(eventFinishes(h),[],'an outage keeps the event queued for the retry');
 h=harness({meta:()=>{throw new TypeError('fetch failed')}});
 await cron(h);
 assert.deepEqual(finishes(h),[['job-meta','retry','provider_unavailable']]);
});

test('a database outage is one error line, no request to a provider',async()=>{
 const h=harness();
 h.fetch=(orig=>async(input,init)=>String(input).includes('claim_integration_jobs_v1')?ok({code:'57014',message:'canceling statement'},500):orig(input,init))(h.fetch);
 const {logs}=await cron(h);
 assert.deepEqual(h.providerCalls(),[]);
 const line=logs.find(l=>l.event==='cron_job'&&l.job==='ad_events');
 assert.equal(line.outcome,'failed');
});
