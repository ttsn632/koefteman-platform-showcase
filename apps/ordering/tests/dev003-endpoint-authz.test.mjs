// DEV-003 negative authorization / abuse tests for the koefteman-ordering Worker.
// Mocked Supabase, Stripe and PayPal; no network, no credentials.
// Each test asserts the SECURE expectation: a failing test is a reproduced gap. Gaps owned by another
// package are marked todo (reported, not failing) until that package lands; then drop the marker.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const worker=await loadWorker();
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-role-mock',
 STRIPE_SECRET_KEY:'sk_test_mock',STRIPE_WEBHOOK_SECRET:'whsec_mock',PAYPAL_CLIENT_ID:'pp-client',PAYPAL_CLIENT_SECRET:'pp-secret',
 PAYPAL_WEBHOOK_ID:'WH-ID',PAYPAL_PARTNER_ATTRIBUTION_ID:'BN',ASSETS:{fetch:()=>new Response('asset')}};
const ok=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{'content-type':'application/json'}});
const ORDER='00000000-0000-4000-8000-000000000001',TENANT='aaaaaaaa-0000-4000-8000-00000000000a';

async function run(request,{responder=()=>{throw Error('no upstream call expected')},environment=env}={}){
 const prev=globalThis.fetch;const calls=[];
 globalThis.fetch=async(input,init={})=>{const url=new URL(String(input));calls.push({host:url.host,path:url.pathname,method:init.method??'GET',body:init.body});return responder(url,init,calls);};
 try{const res=await worker.fetch(request,environment);return {res,calls,body:await res.clone().json().catch(()=>null)};}
 finally{globalThis.fetch=prev;}
}
const post=(path,body,headers={})=>new Request(`https://ordering.example${path}`,{method:'POST',headers:{'content-type':'application/json',...headers},body:typeof body==='string'?body:JSON.stringify(body)});
const stripeSig=(payload,{t=Math.floor(Date.now()/1000),secret=env.STRIPE_WEBHOOK_SECRET}={})=>`t=${t},v1=${createHmac('sha256',secret).update(t+'.'+payload).digest('hex')}`;
const stripeEvent=(extra={})=>({id:'evt_1',type:'checkout.session.completed',account:'acct_merchant',livemode:false,
 data:{object:{id:'cs_1',amount_total:1500,currency:'eur',payment_status:'paid'}},...extra});

// ---------- Controls that hold today ----------
test('control: /api/config exposes only the public URL, anon key and sign-in providers, never the service-role key',async()=>{
 const {body}=await run(new Request('https://ordering.example/api/config'));
 assert.deepEqual(Object.keys(body).sort(),['authProviders','supabaseAnonKey','supabaseUrl']);
 for(const secret of [env.SUPABASE_SERVICE_ROLE_KEY,env.STRIPE_SECRET_KEY,env.PAYPAL_CLIENT_SECRET,env.STRIPE_WEBHOOK_SECRET])
  assert.ok(!JSON.stringify(body).includes(secret));
});
for(const provider of ['stripe','paypal']){
 test(`control: /api/${provider}/checkout without a checkout token is 403 with zero upstream calls`,async()=>{
  const {res,calls}=await run(post(`/api/${provider}/checkout`,{orderId:ORDER,tenantId:TENANT}));
  assert.equal(res.status,403);assert.equal(calls.length,0);
 });
 test(`control: /api/${provider}/checkout with a rejected token makes only the claim RPC, no provider call`,async()=>{
  const {res,calls}=await run(post(`/api/${provider}/checkout`,{orderId:ORDER,tenantId:TENANT,checkoutToken:'f'.repeat(64)}),
   {responder:(url)=>{assert.equal(url.pathname,'/rest/v1/rpc/claim_checkout_attempt_v1');return ok(null);}});
  assert.equal(res.status,403);assert.deepEqual(calls.map(c=>c.host),['supabase.mock']);
 });
 test(`control: /api/${provider}/checkout rejects GET`,async()=>{
  const {res,calls}=await run(new Request(`https://ordering.example/api/${provider}/checkout`));
  assert.equal(res.status,405);assert.equal(calls.length,0);
 });
}
test('control: /api/paypal/return without all parameters redirects with zero calls, and without a DB reservation never reaches PayPal',async()=>{
 const missing=await run(new Request(`https://ordering.example/api/paypal/return?order=${ORDER}&tenant=${TENANT}`));
 assert.equal(missing.res.status,303);assert.equal(missing.calls.length,0);
 const unreserved=await run(new Request(`https://ordering.example/api/paypal/return?order=${ORDER}&tenant=${TENANT}&token=PP-ORDER`),
  {responder:(url)=>{assert.equal(url.pathname,'/rest/v1/rpc/reserve_paypal_capture_v2');return ok({outcome:'unknown'});}});
 assert.equal(unreserved.res.status,303);assert.deepEqual(unreserved.calls.map(c=>c.host),['supabase.mock']);
});
test('control: Stripe webhook rejects a correctly signed but stale (>300 s) event without DB access',async()=>{
 const payload=JSON.stringify(stripeEvent());
 const {res,calls}=await run(post('/api/stripe/webhook',payload,{'stripe-signature':stripeSig(payload,{t:Math.floor(Date.now()/1000)-301})}));
 assert.equal(res.status,400);assert.equal(calls.length,0);
});
test('control: no API route grants CORS; a cross-origin preflight is refused',async()=>{
 for(const path of ['/api/stripe/checkout','/api/paypal/checkout','/api/stripe/webhook','/api/paypal/webhook']){
  const {res,calls}=await run(new Request(`https://ordering.example${path}`,{method:'OPTIONS',headers:{origin:'https://evil.example','access-control-request-method':'POST'}}));
  assert.equal(res.status,405,path);assert.equal(res.headers.get('access-control-allow-origin'),null,path);assert.equal(calls.length,0);
 }
});

// ---------- Gaps (expected to FAIL on security/dev-002-checkout-hardening@bfc5ed7) ----------
test('F-05: an unsigned PayPal webhook (no PayPal transmission headers) is rejected locally, without PayPal API calls',{todo:'open gap, owned by DEV-003 PKG-3 (ordering webhook hardening)'},async()=>{
 const {res,calls}=await run(post('/api/paypal/webhook',{id:'WH-X',event_type:'PAYMENT.CAPTURE.COMPLETED'}),
  {responder:(url)=>url.pathname==='/v1/oauth2/token'?ok({access_token:'t'}):ok({verification_status:'FAILURE'})});
 assert.ok(calls.length===0,`status ${res.status}; anonymous request caused ${calls.length} credentialed PayPal calls: ${calls.map(c=>c.method+' '+c.host+c.path).join(', ')}`);
});
test('F-05: PayPal OAuth tokens are reused across requests (10 webhook hits -> at most 1 token request)',{todo:'open gap, owned by DEV-003 PKG-3 (ordering webhook hardening)'},async()=>{
 let tokens=0;
 for(let i=0;i<10;i++){
  await run(post('/api/paypal/webhook',{id:`WH-${i}`},{'paypal-transmission-id':'x','paypal-transmission-sig':'x','paypal-cert-url':'https://api.paypal.com/cert','paypal-auth-algo':'SHA256withRSA','paypal-transmission-time':new Date().toISOString()}),
   {responder:(url)=>{if(url.pathname==='/v1/oauth2/token'){tokens++;return ok({access_token:'t',expires_in:32400});}return ok({verification_status:'FAILURE'});}});
 }
 assert.ok(tokens<=1,`${tokens} client_credentials token requests for 10 anonymous webhook hits`);
});
// Closed by PAYMENT_MODE (DEV-002 package C, I-1); payment-mode.test.mjs covers every PayPal path.
test('F-06: with live PayPal configuration the Worker does not talk to the PayPal sandbox',async()=>{
 const {calls}=await run(post('/api/paypal/webhook',{id:'WH-1'},{'paypal-transmission-id':'x'}),
  {environment:{...env,PAYMENT_MODE:'live',STRIPE_SECRET_KEY:'sk_live_mock'},responder:(url)=>url.pathname==='/v1/oauth2/token'?ok({access_token:'t'}):ok({verification_status:'FAILURE'})});
 const hosts=[...new Set(calls.map(c=>c.host))];
 assert.ok(!hosts.includes('api-m.sandbox.paypal.com'),`PayPal host is hardcoded: ${hosts.join(', ')} (worker.ts:128)`);
});
test('F-07: a test-mode Stripe event (livemode:false) is not applied when the Worker runs with a live key',{todo:'open gap, owned by DEV-003 PKG-2 (environment separation)'},async()=>{
 const payload=JSON.stringify(stripeEvent({livemode:false}));
 const {res,calls}=await run(post('/api/stripe/webhook',payload,{'stripe-signature':stripeSig(payload)}),
  {environment:{...env,STRIPE_SECRET_KEY:'sk_live_mock'},responder:()=>ok(true)});
 const applied=calls.filter(c=>c.path==='/rest/v1/rpc/apply_checkout_event_v2');
 assert.ok(applied.length===0,`status ${res.status}; livemode:false event applied as ${applied.map(c=>JSON.parse(c.body).p_new_status).join(',')}`);
});
test('F-08: Stripe signature check accepts the valid v1 when the header carries several (secret rotation)',async()=>{
 const payload=JSON.stringify(stripeEvent());const t=Math.floor(Date.now()/1000);
 const valid=createHmac('sha256',env.STRIPE_WEBHOOK_SECRET).update(t+'.'+payload).digest('hex');
 const stale=createHmac('sha256','whsec_rotated_out').update(t+'.'+payload).digest('hex');
 const {res}=await run(post('/api/stripe/webhook',payload,{'stripe-signature':`t=${t},v1=${valid},v1=${stale}`}),{responder:()=>ok(true)});
 assert.ok(res.status===200,`status ${res.status}: only the last v1 entry is compared (worker.ts:97)`);
});
