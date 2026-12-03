// PayPal direct mode in the admin Worker: owners and admins verify and save the credentials of their own
// PayPal REST app (/api/paypal/direct), disconnect it (/api/paypal/disconnect) and read its status. The
// secret goes only to the service-role RPC, never into a response or a log line. Mocked Supabase and PayPal.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';
const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a';
// No platform PayPal secret: direct mode needs none.
const env={PAYMENT_MODE:'live',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service',ASSETS:{fetch:()=>new Response('asset')}};
const CLIENT_ID='AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',SECRET='EFAKE_placeholder_paypal_client_secret_for_tests_only_000000',WEBHOOK='WH00000000000000TESTFAKE';
const ok=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});

function harness({role='owner',integration=null,paypal={}}={}){
 const calls=[];
 const defaults={token:()=>ok({access_token:'live-token'}),webhook:()=>ok({id:WEBHOOK,url:'https://bestellen.koefteman.de/api/paypal/webhook',
  event_types:[{name:'PAYMENT.CAPTURE.COMPLETED'},{name:'PAYMENT.CAPTURE.DENIED'},{name:'PAYMENT.CAPTURE.PENDING'}]})};
 let row=integration;
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),call={url:String(input),path:url.pathname,host:url.host,headers:init.headers??{},body:init.body};calls.push(call);
  if(url.host==='supabase.mock'){
   if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1')return ok({tenantId:TENANT,userId:'user-1',role,tenantActive:true});
   if(url.pathname==='/rest/v1/tenant_integrations')return ok(row?[row]:[]);
   const args=JSON.parse(init.body);call.rpc=url.pathname.split('/').pop();call.args=args;
   assert.equal(init.headers.authorization,'Bearer service','writes go through the service role');
   if(call.rpc==='save_paypal_direct_credentials_v1'){
    row={external_account_id:args.p_client_id,status:'connected',configuration:{mode:'direct',environment:args.p_environment,webhook_id:args.p_webhook_id,verified_at:'2026-10-20T08:00:00Z'}};
    return ok({provider:'paypal',status:'connected',connected:true});
   }
   if(call.rpc==='clear_paypal_direct_credentials_v1'){row=null;return ok({status:'not_connected'})}
   throw Error('unexpected rpc '+url.pathname);
  }
  assert.equal(url.host,'api-m.paypal.com','PAYMENT_MODE live uses the live API');
  const step=url.pathname==='/v1/oauth2/token'&&init.method==='POST'?'token':url.pathname.startsWith('/v1/notifications/webhooks/')&&!init.method?'webhook':null;
  if(!step)throw Error('unexpected request '+url);
  call.step=step;return (paypal[step]??defaults[step])(call);
 };
 return {calls,fetch,rpcs:name=>calls.filter(c=>c.rpc===name).map(c=>c.args),steps:()=>calls.filter(c=>c.step).map(c=>c.step)};
}
async function send(h,path,body){
 const prev=globalThis.fetch,logs=[],log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=h.fetch;console.log=l=>logs.push(l);console.warn=l=>logs.push(l);console.error=l=>logs.push(l);
 try{
  const response=await worker.fetch(new Request(`https://admin.example${path}`,{method:'POST',headers:{authorization:'Bearer jwt','content-type':'application/json'},
   body:JSON.stringify({tenantId:TENANT,source:'admin_ui',...body})}),env);
  const text=await response.text();
  assert.doesNotMatch(text,new RegExp(SECRET),'the secret is never returned');
  assert.doesNotMatch(logs.join('\n'),new RegExp(`${SECRET}|live-token`),'the secret is never logged');
  return {status:response.status,body:JSON.parse(text)};
 }finally{globalThis.fetch=prev;console.log=log;console.warn=warn;console.error=error}
}
const credentials={clientId:CLIENT_ID,clientSecret:SECRET,webhookId:WEBHOOK};

test('save: checks token and webhook with PayPal live, creates no PayPal order, then binds the app client ID via the audited service-role RPC',async()=>{
 const h=harness();
 const r=await send(h,'/api/paypal/direct',credentials);
 assert.equal(r.status,200);
 assert.deepEqual(h.steps(),['token','webhook']);
 assert.equal(h.calls.find(c=>c.step==='token').headers.authorization,`Basic ${btoa(`${CLIENT_ID}:${SECRET}`)}`);
 const hook=h.calls.find(c=>c.step==='webhook');
 assert.ok(hook.path.endsWith(`/v1/notifications/webhooks/${WEBHOOK}`));
 assert.equal(hook.headers.authorization,'Bearer live-token');
 assert.deepEqual(h.rpcs('save_paypal_direct_credentials_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,
  p_client_id:CLIENT_ID,p_client_secret:SECRET,p_webhook_id:WEBHOOK,p_environment:'live',p_source:'admin_ui'}]);
 assert.equal(r.body.connected,true);
 assert.equal(r.body.environment,'live');
 assert.equal(r.body.clientId,CLIENT_ID);
});

test('only owners and admins may save or disconnect; nothing reaches PayPal or the RPCs otherwise',async()=>{
 for(const role of ['staff','cashier','kitchen','driver',null]){
  for(const path of ['/api/paypal/direct','/api/paypal/disconnect']){
   const h=harness({role});
   const r=await send(h,path,credentials);
   assert.equal(r.status,403,`${role} ${path}`);
   assert.deepEqual(h.steps(),[]);
   assert.equal(h.calls.filter(c=>c.rpc).length,0);
  }
 }
 for(const role of ['owner','admin'])assert.equal((await send(harness({role}),'/api/paypal/direct',credentials)).status,200,role);
});

test('rejected credentials or a foreign or misdirected webhook save nothing',async()=>{
 const cases=[
  [{token:()=>ok({error:'invalid_client'},401)},400,'invalid_credentials'],
  [{webhook:()=>ok({name:'INVALID_RESOURCE_ID'},404)},400,'invalid_webhook'],
  [{webhook:()=>ok({id:WEBHOOK,url:'https://bestellen.koefteman.de/other',event_types:[{name:'*'}]})},400,'invalid_webhook'],
  [{webhook:()=>ok({id:WEBHOOK,url:'https://bestellen.koefteman.de/api/paypal/webhook',event_types:[{name:'PAYMENT.CAPTURE.COMPLETED'}]})},400,'invalid_webhook'],
  [{token:()=>ok({},503)},502,undefined],
  [{webhook:()=>ok({},500)},502,undefined],
 ];
 for(const [paypal,status,code] of cases){
  const h=harness({paypal});
  const r=await send(h,'/api/paypal/direct',credentials);
  assert.equal(r.status,status,JSON.stringify(r.body));
  assert.equal(r.body.code,code);
  assert.equal(h.rpcs('save_paypal_direct_credentials_v1').length,0);
 }
 for(const bad of [{clientSecret:'short'},{clientId:''},{clientId:'not a client id'},{webhookId:undefined}]){
  const malformed=harness();
  assert.equal((await send(malformed,'/api/paypal/direct',{...credentials,...bad})).status,400,JSON.stringify(bad));
  assert.deepEqual(malformed.steps(),[]);
  assert.equal(malformed.rpcs('save_paypal_direct_credentials_v1').length,0);
 }
});

test('disconnect goes through the audited service-role RPC',async()=>{
 const h=harness({integration:{external_account_id:CLIENT_ID,status:'connected',configuration:{mode:'direct',environment:'live'}}});
 const r=await send(h,'/api/paypal/disconnect',{});
 assert.equal(r.status,200);
 assert.deepEqual(h.rpcs('clear_paypal_direct_credentials_v1'),[{p_actor_user_id:'user-1',p_tenant_id:TENANT,p_source:'admin_ui'}]);
 assert.equal(r.body.connected,false);
});

test('status of a direct-mode tenant: no partner call, no secret, connected only for the current environment',async()=>{
 const row=environment=>({external_account_id:CLIENT_ID,status:'connected',configuration:{mode:'direct',environment,webhook_id:WEBHOOK}});
 const live=harness({integration:row('live')});
 const r=await send(live,'/api/paypal/status',{});
 assert.equal(r.status,200);
 assert.deepEqual(r.body,{mode:'direct',status:'connected',connected:true,environment:'live',credentialsEnvironment:'live',environmentMatches:true,
  clientId:CLIENT_ID,webhookId:WEBHOOK,verifiedAt:null});
 assert.deepEqual(live.steps(),[]);
 const sandbox=await send(harness({integration:row('sandbox')}),'/api/paypal/status',{});
 assert.equal(sandbox.body.connected,false);
 assert.equal(sandbox.body.environmentMatches,false);
});
