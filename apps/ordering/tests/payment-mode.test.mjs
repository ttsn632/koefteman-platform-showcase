// PAYMENT_MODE selects PayPal sandbox or live and refuses payment endpoints when the mode is
// missing or the Stripe key belongs to the other mode. Mocked providers only (no live traffic).
import test from 'node:test';
import assert from 'node:assert/strict';
// The admin Worker imports the workspace package @koefteman/integrations; the admin test loader resolves it.
import {loadModule} from '../../admin/tests/load-module.mjs';

const load=async app=>(await loadModule(`../../${app}/src/worker.ts`)).default;
const workers={ordering:await load('ordering'),admin:await load('admin')};
const base={SUPABASE_URL:'https://supabase.mock',SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'mock',
 VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon',STRIPE_WEBHOOK_SECRET:'whsec_mock',
 PAYPAL_CLIENT_ID:'client',PAYPAL_CLIENT_SECRET:'secret',PAYPAL_WEBHOOK_ID:'webhook',
 PAYPAL_PARTNER_ID:'partner',PAYPAL_PARTNER_ATTRIBUTION_ID:'bn',ASSETS:{fetch:()=>new Response('asset')}};
const post=(path,body={})=>new Request(`https://app.example${path}`,{method:'POST',
 headers:{authorization:'Bearer user','content-type':'application/json'},body:JSON.stringify(body)});
const paymentPaths={ordering:['/api/stripe/checkout','/api/stripe/webhook','/api/paypal/checkout','/api/paypal/return','/api/paypal/webhook'],
 admin:['/api/stripe/connect','/api/stripe/status','/api/paypal/connect','/api/paypal/complete','/api/paypal/status']};
const misconfigured={
 'unset mode':{STRIPE_SECRET_KEY:'sk_test_x'},
 'unknown mode':{PAYMENT_MODE:'toString',STRIPE_SECRET_KEY:'sk_test_x'},
 'live mode with a test key':{PAYMENT_MODE:'live',STRIPE_SECRET_KEY:'sk_test_x'},
 'test mode with a restricted live key':{PAYMENT_MODE:'test',STRIPE_SECRET_KEY:'rk_live_x'},
};
async function withFetch(handler,run){
 const previous=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,init)=>{calls.push(String(url));return handler(String(url),init)};
 try{await run();return calls}finally{globalThis.fetch=previous}
}

for(const [app,worker] of Object.entries(workers)){
 for(const [label,overrides] of Object.entries(misconfigured)){
  test(`${app}: ${label} refuses every payment endpoint with 503 before any outbound call`,async()=>{
   const calls=await withFetch(()=>{throw Error('no outbound call expected')},async()=>{
    for(const path of paymentPaths[app]){
     const response=await worker.fetch(post(path,{tenantId:'t'}),{...base,...overrides});
     assert.equal(response.status,503,path);
     assert.deepEqual(await response.json(),{error:'Zahlungskonfiguration fehlt.'});
    }
   });
   assert.deepEqual(calls,[]);
  });
 }
 test(`${app}: /api/config and static assets keep working without a payment mode`,async()=>{
  const config=await worker.fetch(new Request('https://app.example/api/config'),base);
  assert.equal(config.status,200);
  assert.equal((await config.json()).supabaseUrl,'https://supabase.mock');
  assert.equal(await (await worker.fetch(new Request('https://app.example/menu'),base)).text(),'asset');
 });
}

const paypalHosts={test:'https://api-m.sandbox.paypal.com',live:'https://api-m.paypal.com'};
for(const [mode,host] of Object.entries(paypalHosts)){
 const env={...base,PAYMENT_MODE:mode,STRIPE_SECRET_KEY:`sk_${mode}_x`};
 test(`ordering: PayPal calls use ${host} in ${mode} mode`,async()=>{
  const calls=await withFetch(url=>{
   if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'token'}));
   return new Response(JSON.stringify({verification_status:'FAILURE'}));
  },async()=>{
   const response=await workers.ordering.fetch(new Request('https://app.example/api/paypal/webhook',
    {method:'POST',headers:{'paypal-transmission-id':'t'},body:JSON.stringify({id:'WH',event_type:'X'})}),env);
   assert.equal(response.status,400);
  });
  assert.ok(calls.length>0);
  for(const url of calls)assert.ok(url.startsWith(`${host}/`),url);
 });
 test(`admin: PayPal onboarding uses ${host} in ${mode} mode`,async()=>{
  const calls=await withFetch(url=>{
   if(url.endsWith('/v1/oauth2/token'))return new Response(JSON.stringify({access_token:'token'}));
   if(url.endsWith('/v2/customer/partner-referrals'))return new Response(JSON.stringify({links:[{rel:'action_url',href:'https://paypal.example/onboard'}]}));
   // The caller is the tenant owner; onboarding is refused before any PayPal call otherwise.
   if(url.endsWith('/rest/v1/rpc/get_tenant_access_v1'))return new Response(JSON.stringify({userId:'u',role:'owner',tenantActive:true}));
   if(url.includes('/rest/v1/tenant_integrations?'))return new Response(JSON.stringify([]));
   return new Response(null,{status:204});
  },async()=>{
   const response=await workers.admin.fetch(post('/api/paypal/connect',{tenantId:'aaaaaaaa-0000-4000-8000-00000000000a'}),env);
   assert.equal(response.status,200);
  });
  const paypal=calls.filter(url=>!url.startsWith('https://supabase.mock/'));
  assert.equal(paypal.length,2);
  for(const url of paypal)assert.ok(url.startsWith(`${host}/`),url);
 });
}

test('ordering: scheduled reconciliation does not run with a mismatched payment mode',async()=>{
 const pending=[];
 const calls=await withFetch(()=>{throw Error('no outbound call expected')},async()=>{
  await workers.ordering.scheduled({},{...base,RECONCILIATION_ENABLED:'true',PAYMENT_MODE:'live',STRIPE_SECRET_KEY:'sk_test_x'},
   {waitUntil:p=>pending.push(p)});
  await Promise.all(pending);
 });
 // Only the purges of expired SMS codes, of unconfirmed newsletter addresses, of old tracking consent logs and of student
 // data past its date run (phone-verification.test.mjs, newsletter.test.mjs, consent.test.mjs, schueler.test.mjs).
 assert.deepEqual(calls.map(url=>new URL(url).pathname),['/rest/v1/rpc/purge_phone_verification_codes_v1','/rest/v1/rpc/purge_newsletter_v1','/rest/v1/rpc/purge_tracking_consent_v1','/rest/v1/rpc/purge_student_data_v1']);assert.equal(pending.length,4);
});
