// Werbe-Tracking in the admin Worker (docs/WERBE_TRACKING.md): owners and admins store the access token of Meta or
// TikTok (/api/ads/token) and send a test event (/api/ads/test). The token goes only to the service-role RPC, never
// into a response or a log line; the AI may test but never store a token. Mocked Supabase, Meta and TikTok.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
const env={VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service',ASSETS:{fetch:()=>new Response('asset')}};
const META_TOKEN='EAAGm0PX4ZCpsBAKZCZBmetaSecretToken0123456789',TIKTOK_TOKEN='a1b2c3d4e5f6tiktokSecretToken0123456789';
const PIXEL='123456789012345',TT_PIXEL='CABCDEFGHIJ1234567890';
const ok=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
const channel=(provider,over={})=>({provider,status:'connected',enabled:true,pixelId:provider==='meta'?PIXEL:TT_PIXEL,tokenStored:false,testMode:true,testEventCode:'TEST12345',...over});

function harness({role='owner',channels=[channel('meta'),channel('tiktok')],stored={meta:META_TOKEN,tiktok:TIKTOK_TOKEN},meta,tiktok}={}){
 const calls=[];
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),call={url:String(input),host:url.host,path:url.pathname,method:init.method??'GET',headers:init.headers??{},body:init.body};calls.push(call);
  if(url.host==='supabase.mock'){
   if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:'user-1',role,tenantActive:true});
   if(url.pathname==='/rest/v1/tenants')return ok([{domain:'bestellen.koefteman.de'}]);
   const args=JSON.parse(init.body);call.rpc=url.pathname.split('/').pop();call.args=args;
   if(call.rpc==='get_ad_channels_v1'){
    assert.equal(init.headers.authorization,'Bearer jwt','channels are read under the caller');
    return ok({channels,canEdit:true});
   }
   assert.equal(init.headers.authorization,'Bearer service','token RPCs go through the service role');
   if(call.rpc==='save_ad_channel_token_v1')return ok({provider:args.p_provider,tokenStored:true});
   if(call.rpc==='ad_channel_token_v1'){
    const c=channels.find(x=>x.provider===args.p_provider);const token=stored[args.p_provider];
    return ok(token?{token,pixelId:c?.pixelId??null,testMode:c?.testMode??false,testEventCode:c?.testEventCode??null}:null);
   }
   if(call.rpc==='record_ad_channel_test_v1')return ok({provider:args.p_provider});
   throw Error('unexpected rpc '+url.pathname);
  }
  if(url.host==='graph.facebook.com'){call.provider='meta';return meta?meta(call):ok(call.method==='POST'?{events_received:1,fbtrace_id:'x'}:{id:PIXEL})}
  if(url.host==='business-api.tiktok.com'){call.provider='tiktok';return tiktok?tiktok(call):ok({code:0,message:'OK'})}
  throw Error('unexpected request '+url);
 };
 return {calls,fetch,rpcs:name=>calls.filter(c=>c.rpc===name).map(c=>c.args),providerCalls:()=>calls.filter(c=>c.provider)};
}
async function send(h,path,body){
 const prev=globalThis.fetch,logs=[],log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=h.fetch;console.log=l=>logs.push(l);console.warn=l=>logs.push(l);console.error=l=>logs.push(l);
 try{
  const response=await worker.fetch(new Request(`https://admin.example${path}`,{method:'POST',headers:{authorization:'Bearer jwt','content-type':'application/json'},
   body:JSON.stringify({tenantId:TENANT,source:'admin_ui',...body})}),env);
  const text=await response.text();
  assert.doesNotMatch(text,new RegExp(`${META_TOKEN}|${TIKTOK_TOKEN}`),'a token is never returned');
  assert.doesNotMatch(logs.join('\n'),new RegExp(`${META_TOKEN}|${TIKTOK_TOKEN}`),'a token is never logged');
  for(const c of h.calls)assert.doesNotMatch(c.url,new RegExp(`${META_TOKEN}|${TIKTOK_TOKEN}`),'a token never goes into a URL');
  return {status:response.status,body:JSON.parse(text),logs};
 }finally{globalThis.fetch=prev;console.log=log;console.warn=warn;console.error=error}
}

test('meta token: checked with the Graph API against the saved dataset, then stored through the audited service-role RPC',async()=>{
 const h=harness();
 const r=await send(h,'/api/ads/token',{provider:'meta',token:` ${META_TOKEN} `});
 assert.equal(r.status,200,JSON.stringify(r.body));
 const check=h.providerCalls();
 assert.equal(check.length,1);
 assert.equal(check[0].method,'GET');
 assert.equal(check[0].path,`/v23.0/${PIXEL}`);
 assert.equal(check[0].headers.authorization,`Bearer ${META_TOKEN}`);
 assert.deepEqual(h.rpcs('save_ad_channel_token_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,p_provider:'meta',p_token:META_TOKEN,p_verified:true,p_source:'admin_ui'}]);
 assert.equal(r.body.verified,true);
 assert.equal(r.body.channels.length,2);
});

test('tiktok token: stored unverified (checked by the first test event); no event is sent on save',async()=>{
 const h=harness();
 const r=await send(h,'/api/ads/token',{provider:'tiktok',token:TIKTOK_TOKEN,source:'api'});
 assert.equal(r.status,200);
 assert.deepEqual(h.providerCalls(),[]);
 assert.equal(h.rpcs('save_ad_channel_token_v1')[0].p_verified,false);
 assert.equal(h.rpcs('save_ad_channel_token_v1')[0].p_source,'api');
});

test('a token is never stored through the AI, by a non-manager, malformed, without a dataset, or when Meta rejects it',async()=>{
 const ai=harness();
 const r=await send(ai,'/api/ads/token',{provider:'meta',token:META_TOKEN,source:'ai'});
 assert.equal(r.status,403);
 assert.equal(r.body.code,'ai_not_allowed');
 assert.deepEqual(ai.providerCalls(),[]);
 for(const role of ['staff','kitchen','driver',null]){
  for(const path of ['/api/ads/token','/api/ads/test']){
   const h=harness({role});
   assert.equal((await send(h,path,{provider:'meta',token:META_TOKEN})).status,403,`${role} ${path}`);
   assert.deepEqual(h.providerCalls(),[]);
   assert.equal(h.calls.filter(c=>c.rpc&&c.rpc!=='get_tenant_access_v1').length,0);
  }
 }
 for(const body of [{provider:'meta',token:'short'},{provider:'meta'},{provider:'meta',token:'has spaces in the middle of it 0123'},{provider:'google_ads',token:META_TOKEN},{provider:'stripe',token:META_TOKEN}]){
  const h=harness();
  assert.equal((await send(h,'/api/ads/token',body)).status,400,JSON.stringify(body));
  assert.equal(h.rpcs('save_ad_channel_token_v1').length,0);
 }
 const noPixel=harness({channels:[channel('meta',{pixelId:null})]});
 const missing=await send(noPixel,'/api/ads/token',{provider:'meta',token:META_TOKEN});
 assert.equal(missing.status,409);
 assert.equal(missing.body.code,'pixel_id_missing');
 for(const [answer,code,text] of [
  [ok({error:{code:190,error_subcode:463,message:'Error validating access token: Session has expired',fbtrace_id:'A1'}},400),'token_invalid','(Meta-Fehler 190, Untercode 463)'],
  [ok({error:{code:190,message:'Invalid OAuth access token'}},401),'token_invalid','(Meta-Fehler 190)'],
  [ok({error:{code:100,error_subcode:33,message:"Unsupported get request. Object with ID '123456789012345' does not exist"}},400),'pixel_unknown','(Meta-Fehler 100, Untercode 33)'],
  [ok({error:{code:803,message:'(#803) Some of the aliases you requested do not exist'}},404),'pixel_unknown','(Meta-Fehler 803)'],
 ]){
  const h=harness({meta:()=>answer});
  const rejected=await send(h,'/api/ads/token',{provider:'meta',token:META_TOKEN});
  assert.equal(rejected.status,400);
  assert.equal(rejected.body.code,code);
  assert.ok(rejected.body.error.includes(text),rejected.body.error);
  assert.doesNotMatch(rejected.body.error,/Testereignis|Unsupported|alias|expired|OAuth/,'a token check is no test event and never shows Meta\'s message');
  assert.equal(h.rpcs('save_ad_channel_token_v1').length,0);
  const line=JSON.parse(rejected.logs.find(l=>l.includes('api_request')));
  assert.equal(line.reason,`meta_${code}:${text.match(/\d+/g).join('.')}`);
 }
 const down=harness({meta:()=>ok({},503)});
 assert.equal((await send(down,'/api/ads/token',{provider:'meta',token:META_TOKEN})).status,502);
 assert.equal(down.rpcs('save_ad_channel_token_v1').length,0);
});

test('meta token of the Events Manager without scopes: Meta refuses the dataset read, the token is stored unverified and checked by the test event',async()=>{
 // "Zugriffstoken generieren" in Events Manager → Conversions API: a system user token with an empty scope list. It may
 // post events to its dataset, but GET /{dataset-id} is refused with a permission error.
 for(const [error,text] of [[{code:100,message:'(#100) Missing Permission',type:'OAuthException',fbtrace_id:'A1'},'(Meta-Fehler 100)'],
  [{code:200,error_subcode:1815694,message:'(#200) Missing Permissions'},'(Meta-Fehler 200, Untercode 1815694)'],[{code:10,message:'(#10) Application does not have permission for this action'},'(Meta-Fehler 10)']]){
  const h=harness({meta:call=>call.method==='GET'?ok({error},400):ok({events_received:1,fbtrace_id:'x'})});
  const r=await send(h,'/api/ads/token',{provider:'meta',token:META_TOKEN});
  assert.equal(r.status,200,JSON.stringify(r.body));
  assert.equal(r.body.verified,false);
  assert.ok(r.body.message.includes(`nicht das Lesen des Datasets ${text}`),r.body.message);
  assert.match(r.body.message,/„Testereignis senden“/);
  assert.doesNotMatch(r.body.message,/Missing|Application/);
  assert.deepEqual(h.providerCalls().map(c=>c.method),['GET'],'saving sends no event');
  assert.deepEqual(h.rpcs('save_ad_channel_token_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,p_provider:'meta',p_token:META_TOKEN,p_verified:false,p_source:'admin_ui'}]);
  const line=JSON.parse(r.logs.find(l=>l.includes('ads_token_check')));
  assert.equal(line.outcome,'unverified');
  assert.equal(line.reason,`meta_unverified:${text.match(/\d+/g).join('.')}`);
  const test=await send(h,'/api/ads/test',{provider:'meta'});
  assert.equal(test.body.ok,true,'the test event (POST /events with the test code) verifies the token');
  assert.equal(h.rpcs('record_ad_channel_test_v1')[0].p_error,null);
 }
});

test('meta token check: any other refusal is not stored and names Meta\'s code, never its message',async()=>{
 const h=harness({meta:()=>ok({error:{code:4,message:'(#4) Application request limit reached'}},400)});
 const r=await send(h,'/api/ads/token',{provider:'meta',token:META_TOKEN});
 assert.equal(r.status,400);
 assert.equal(r.body.code,'rejected');
 assert.equal(r.body.error,'Meta hat die Prüfung des Zugriffsschlüssels abgelehnt (Meta-Fehler 4). Bitte Dataset-ID und Schlüssel prüfen.');
 assert.equal(h.rpcs('save_ad_channel_token_v1').length,0);
 const noCode=await send(harness({meta:()=>new Response('nope',{status:400})}),'/api/ads/token',{provider:'meta',token:META_TOKEN});
 assert.equal(noCode.body.error,'Meta hat die Prüfung des Zugriffsschlüssels abgelehnt. Bitte Dataset-ID und Schlüssel prüfen.');
});

test('meta test event: synthetic Purchase with the test code and no customer data, recorded with its result',async()=>{
 const h=harness();
 const r=await send(h,'/api/ads/test',{provider:'meta',source:'ai'});
 assert.equal(r.status,200,JSON.stringify(r.body));
 assert.equal(r.body.ok,true);
 assert.equal(r.body.result,'ok');
 const [event]=h.providerCalls();
 assert.equal(event.method,'POST');
 assert.equal(event.path,`/v23.0/${PIXEL}/events`);
 assert.equal(event.headers.authorization,`Bearer ${META_TOKEN}`);
 const body=JSON.parse(event.body);
 assert.equal(body.test_event_code,'TEST12345');
 assert.equal(body.data.length,1);
 const [e]=body.data;
 assert.equal(e.event_name,'Purchase');
 assert.equal(e.action_source,'website');
 assert.equal(e.event_source_url,'https://bestellen.koefteman.de/');
 assert.deepEqual(e.custom_data,{currency:'EUR',value:0.01,order_id:e.event_id});
 assert.deepEqual(Object.keys(e.user_data).sort(),['client_user_agent','external_id']);
 assert.match(e.user_data.external_id[0],/^[0-9a-f]{64}$/);
 assert.deepEqual(h.rpcs('record_ad_channel_test_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,p_provider:'meta',p_error:null,p_source:'ai'}]);
});

test('tiktok test event: Events API with the token in the header, the pixel code and the test code',async()=>{
 const h=harness();
 const r=await send(h,'/api/ads/test',{provider:'tiktok'});
 assert.equal(r.status,200);
 const [event]=h.providerCalls();
 assert.equal(event.path,'/open_api/v1.3/event/track/');
 assert.equal(event.headers['access-token'],TIKTOK_TOKEN);
 const body=JSON.parse(event.body);
 assert.equal(body.event_source,'web');
 assert.equal(body.event_source_id,TT_PIXEL);
 assert.equal(body.test_event_code,'TEST12345');
 assert.equal(body.data[0].event,'CompletePayment');
 assert.deepEqual(Object.keys(body.data[0].user).sort(),['external_id','user_agent']);
 assert.equal(body.data[0].properties.value,0.01);
});

test('test results: a rejected token or unknown pixel is recorded and shown; an outage records nothing',async()=>{
 const cases=[
  ['tiktok',{tiktok:()=>ok({code:40105,message:'Access token is incorrect or has been revoked.'})},'token_invalid'],
  ['tiktok',{tiktok:()=>ok({code:40002,message:'Invalid pixel code'})},'pixel_unknown'],
  ['meta',{meta:()=>ok({error:{code:190}},401)},'token_invalid'],
  ['meta',{meta:()=>ok({error:{code:100,message:'Invalid parameter'}},400)},'rejected'],
 ];
 for(const [provider,providers,result] of cases){
  const h=harness(providers);
  const r=await send(h,'/api/ads/test',{provider});
  assert.equal(r.status,200,`${provider} ${result}`);
  assert.equal(r.body.ok,false);
  assert.equal(r.body.result,result);
  assert.equal(h.rpcs('record_ad_channel_test_v1')[0].p_error,result);
 }
 const meta=await send(harness({meta:()=>ok({error:{code:100,error_subcode:2804019,message:'Invalid parameter',error_user_msg:'secret detail'}},400)}),'/api/ads/test',{provider:'meta'});
 assert.equal(meta.body.message,'Der Anbieter hat das Testereignis abgelehnt (Meta-Fehler 100, Untercode 2804019). Bitte ID, Schlüssel und Test-Code prüfen.');
 assert.equal(JSON.parse(meta.logs.find(l=>l.includes('"ads_test"'))).reason,'meta_rejected:100.2804019');
 assert.doesNotMatch(meta.logs.join('\n'),/secret detail|Invalid parameter/);
 const down=harness({tiktok:()=>ok({},502)});
 assert.equal((await send(down,'/api/ads/test',{provider:'tiktok'})).status,502);
 assert.equal(down.rpcs('record_ad_channel_test_v1').length,0);
});

test('no test event without token, pixel, or test mode with its code; Google Ads has none',async()=>{
 const cases=[
  [{stored:{}},'token_missing'],
  [{channels:[channel('meta',{pixelId:null})]},'pixel_id_missing'],
  [{channels:[channel('meta',{testMode:false})]},'test_mode_off'],
  [{channels:[channel('meta',{testEventCode:null})]},'test_mode_off'],
 ];
 for(const [options,code] of cases){
  const h=harness(options);
  const r=await send(h,'/api/ads/test',{provider:'meta'});
  assert.equal(r.status,409,code);
  assert.equal(r.body.code,code);
  assert.deepEqual(h.providerCalls(),[]);
  assert.equal(h.rpcs('record_ad_channel_test_v1').length,0);
 }
 for(const provider of ['google_ads','google_analytics']){
  const google=await send(harness(),'/api/ads/test',{provider});
  assert.equal(google.status,400,provider);
  assert.equal(google.body.code,'not_supported',provider);
  const token=await send(harness(),'/api/ads/token',{provider,token:META_TOKEN});
  assert.equal(token.status,400,provider);
 }
});

test('the request log names the route and a reason code, never a token',async()=>{
 const r=await send(harness(),'/api/ads/token',{provider:'meta',token:META_TOKEN,source:'ai'});
 const line=JSON.parse(r.logs.find(l=>l.includes('api_request')));
 assert.equal(line.route,'/api/ads/token');
 assert.equal(line.reason,'ads_token_ai');
});
