// DEV-002 Package A regressions from the independent PR #4 review (N-01, N-02, N-03, N-07, N-08).
// Mocked Supabase and payment providers only; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const worker=await loadWorker();
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'mock',STRIPE_SECRET_KEY:'sk_test_mock',
 STRIPE_WEBHOOK_SECRET:'whsec_new',PAYPAL_CLIENT_ID:'mock',PAYPAL_CLIENT_SECRET:'mock',PAYPAL_WEBHOOK_ID:'wh',
 PAYPAL_PARTNER_ATTRIBUTION_ID:'bn',ASSETS:{fetch:()=>new Response('not found',{status:404})}};
const ok=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
const sig=(secret,t,payload)=>createHmac('sha256',secret).update(t+'.'+payload).digest('hex');
const now=()=>Math.floor(Date.now()/1000);
const stripeReq=(payload,header)=>new Request('https://ordering.example/api/stripe/webhook',{method:'POST',headers:{'stripe-signature':header},body:payload});
const event=(extra={})=>JSON.stringify({id:'evt_x',type:'checkout.session.completed',account:'acct_merchant',
 data:{object:{id:'cs_x',amount_total:1500,currency:'eur',payment_status:'paid',metadata:{order_id:'legacy-order'}}},...extra});
const rpcName=url=>String(url).replace(/^.*\/rpc\//,'');
async function withFetch(mock,fn){const prev=globalThis.fetch;globalThis.fetch=mock;try{return await fn()}finally{globalThis.fetch=prev}}
async function captureLogs(fn){
 const prev={error:console.error,warn:console.warn},lines=[];
 console.error=line=>lines.push({level:'error',...JSON.parse(line)});console.warn=line=>lines.push({level:'warn',...JSON.parse(line)});
 try{return {result:await fn(),lines}}finally{Object.assign(console,prev)}
}

// F-09
test('N-01 Stripe secret rotation: a valid v1 is accepted wherever it appears in the header',async()=>{
 const payload=event(),t=now();
 for(const header of[`t=${t},v1=${sig('whsec_new',t,payload)},v1=${sig('whsec_old',t,payload)}`,
  `t=${t},v1=${sig('whsec_old',t,payload)},v1=${sig('whsec_new',t,payload)}`,
  `t=${t},v0=${sig('whsec_test',t,payload)},v1=${sig('whsec_old',t,payload)},v1=${sig('whsec_new',t,payload)}`]){
  const calls=[];
  const res=await withFetch(async url=>{calls.push(rpcName(url));return ok(true)},()=>worker.fetch(stripeReq(payload,header),env));
  // The Stripe request after it reads the card fingerprint for the fraud signals (docs/BETRUGSSIGNALE.md).
  assert.equal(res.status,200,header);assert.deepEqual(calls.filter(c=>!c.startsWith('https://api.stripe.com/')),['apply_checkout_event_v2']);
 }
});

test('N-01 Stripe signature header with only foreign or malformed v1 values is rejected before DB access',async()=>{
 const payload=event(),t=now();
 for(const header of[`t=${t},v1=${sig('whsec_old',t,payload)},v1=${sig('whsec_other',t,payload)}`,
  `t=${t},v1=${sig('whsec_new',t,payload).slice(0,63)}`,`t=${t},v1=zz${sig('whsec_new',t,payload).slice(2)}`,`t=${t}`]){
  let db=0;
  const res=await withFetch(async()=>{db++;return ok(true)},()=>worker.fetch(stripeReq(payload,header),env));
  assert.equal(res.status,400,header);assert.equal(db,0);
 }
});

test('N-08 Stripe timestamp must be numeric, single and inside the tolerance',async()=>{
 const payload=event(),t=now();
 for(const header of[`t=x,v1=${sig('whsec_new','x',payload)}`,`t=${t}.5,v1=${sig('whsec_new',t+'.5',payload)}`,
  `t=${t-301},v1=${sig('whsec_new',t-301,payload)}`,`t=${t},t=${t},v1=${sig('whsec_new',t,payload)}`]){
  let db=0;
  const res=await withFetch(async()=>{db++;return ok(true)},()=>worker.fetch(stripeReq(payload,header),env));
  assert.equal(res.status,400,header);assert.equal(db,0);
 }
});

// F-04
test('N-02 signed Stripe event for a legacy in-flight order is acknowledged 2xx and logged as an alert',async()=>{
 const payload=event(),t=now();let explain;
 const {result:res,lines}=await captureLogs(()=>withFetch(async(url,init)=>{
  if(rpcName(url)==='explain_checkout_event_v1'){explain=JSON.parse(init.body);return ok('legacy_order')}
  assert.equal(JSON.parse(init.body).p_reference,'cs_x');return ok(false)},
  ()=>worker.fetch(stripeReq(payload,`t=${t},v1=${sig('whsec_new',t,payload)}`),env)));
 assert.equal(res.status,200);
 assert.deepEqual(await res.json(),{received:true,ignored:'legacy_order'});
 assert.deepEqual(explain,{p_provider:'stripe',p_account:'acct_merchant',p_reference:'cs_x',p_amount_cents:1500,p_currency:'eur'});
 assert.equal(lines.length,1);
 assert.deepEqual({level:lines[0].level,event:lines[0].event,provider:lines[0].provider,reason:lines[0].reason,alert:lines[0].alert,
  eventId:lines[0].eventId,reference:lines[0].reference,orderHint:lines[0].orderHint},
  {level:'error',event:'checkout_webhook_ignored',provider:'stripe',reason:'legacy_order',alert:true,
   eventId:'evt_x',reference:'cs_x',orderHint:'legacy-order'});
});

test('N-02 a session the restaurant created outside the platform is acknowledged without alert',async()=>{
 const payload=event(),t=now();
 const {result:res,lines}=await captureLogs(()=>withFetch(async url=>ok(rpcName(url)==='explain_checkout_event_v1'?'unknown_reference':false),
  ()=>worker.fetch(stripeReq(payload,`t=${t},v1=${sig('whsec_new',t,payload)}`),env)));
 assert.equal(res.status,200);
 assert.deepEqual(lines.map(l=>[l.level,l.reason,l.alert]),[['warn','unknown_reference',false]]);
});

test('F-04 an unexplainable rejection is still acknowledged and raised as an alert',async()=>{
 const payload=event(),t=now();
 const {result:res,lines}=await captureLogs(()=>withFetch(async url=>{
  if(rpcName(url)==='explain_checkout_event_v1')throw Error('network');return ok(false)},
  ()=>worker.fetch(stripeReq(payload,`t=${t},v1=${sig('whsec_new',t,payload)}`),env)));
 assert.equal(res.status,200);
 assert.deepEqual(lines.map(l=>[l.level,l.reason,l.alert]),[['error','unclassified',true]]);
});

test('N-03 signed Stripe event without account (non-Connect endpoint) is acknowledged with an alert, no DB call',async()=>{
 const payload=event({account:undefined}),t=now();let db=0;
 const {result:res,lines}=await captureLogs(()=>withFetch(async()=>{db++;return ok(true)},
  ()=>worker.fetch(stripeReq(payload,`t=${t},v1=${sig('whsec_new',t,payload)}`),env)));
 assert.equal(res.status,200);assert.equal(db,0);
 assert.deepEqual(await res.json(),{received:true,ignored:'missing_account'});
 assert.deepEqual(lines.map(l=>[l.level,l.reason,l.alert]),[['error','missing_account',true]]);
});

test('F-04 signed Stripe event without amount or currency is acknowledged with an alert, no DB call',async()=>{
 const t=now();
 for(const object of[{id:'cs_x',currency:'eur',payment_status:'paid'},{id:'cs_x',amount_total:15.5,currency:'eur'},{amount_total:1500,currency:'eur'}]){
  const payload=event({data:{object}});let db=0;
  const {result:res,lines}=await captureLogs(()=>withFetch(async()=>{db++;return ok(true)},
   ()=>worker.fetch(stripeReq(payload,`t=${t},v1=${sig('whsec_new',t,payload)}`),env)));
  assert.equal(res.status,200);assert.equal(db,0);
  assert.deepEqual(lines.map(l=>l.reason),['incomplete_event']);
 }
});

test('F-04 transient DB failure on a Stripe event stays retryable (503)',async()=>{
 const payload=event(),t=now();
 for(const mock of[async()=>{throw Error('network')},async()=>ok({message:'down'},503),async()=>new Response('not json',{status:200})]){
  const res=await withFetch(mock,()=>worker.fetch(stripeReq(payload,`t=${t},v1=${sig('whsec_new',t,payload)}`),env));
  assert.equal(res.status,503);
 }
});

const paypalEvent=(resource)=>({id:'WH-ONE',event_type:'PAYMENT.CAPTURE.COMPLETED',resource});
const paypalReq=body=>new Request('https://ordering.example/api/paypal/webhook',{method:'POST',body:JSON.stringify(body)});
// A partner-mode tenant: the read-only tenant lookup by PayPal order finds no direct-mode tenant.
const paypalVerified=next=>async(url,init)=>{
 if(String(url).endsWith('/v1/oauth2/token'))return ok({access_token:'t'});
 if(rpcName(url)==='paypal_reference_tenant_v1')return ok(null);
 if(String(url).endsWith('/verify-webhook-signature'))return ok({verification_status:'SUCCESS'});
 return next(url,init);
};

// Without payee the account is looked up by reference (F-14, apps/ordering/tests/paypal-webhook-fixture.test.mjs).
test('F-04 verified PayPal event without a valid amount or payee is acknowledged with an alert, no DB call',async()=>{
 for(const resource of[{supplementary_data:{related_ids:{order_id:'PP-1'}},amount:{currency_code:'EUR',value:'15'}},
  {supplementary_data:{related_ids:{order_id:'PP-1'}},amount:{currency_code:'EUR',value:'15'},payee:{merchant_id:'m'}},
  {supplementary_data:{related_ids:{order_id:'PP-1'}},amount:{currency_code:'EUR',value:'15.00'},payee:{merchant_id:42}}]){
  let db=0;
  const {result:res,lines}=await captureLogs(()=>withFetch(paypalVerified(async()=>{db++;return ok(true)}),
   ()=>worker.fetch(paypalReq(paypalEvent(resource)),env)));
  assert.equal(res.status,200);assert.equal(db,0);
  assert.deepEqual(lines.map(l=>[l.provider,l.reason,l.alert]),[['paypal','incomplete_event',true]]);
 }
});

test('F-04 verified PayPal event with an account mismatch is acknowledged and raised as an alert',async()=>{
 const resource={supplementary_data:{related_ids:{order_id:'PP-1'}},amount:{currency_code:'EUR',value:'15.00'},
  payee:{merchant_id:'merchant_other'},custom_id:'order-1'};
 const {result:res,lines}=await captureLogs(()=>withFetch(paypalVerified(async url=>ok(rpcName(url)==='explain_checkout_event_v1'?'account_mismatch':false)),
  ()=>worker.fetch(paypalReq(paypalEvent(resource)),env)));
 assert.equal(res.status,200);
 assert.deepEqual(lines.map(l=>[l.reason,l.alert,l.account,l.orderHint]),[['account_mismatch',true,'merchant_other','order-1']]);
});

// F-12
const order='11111111-1111-4111-8111-111111111111',tenant='22222222-2222-4222-8222-222222222222',token='a'.repeat(64);
const checkout=(provider,body)=>new Request(`https://ordering.example/api/${provider}/checkout`,{method:'POST',
 headers:{'content-type':'application/json'},body:JSON.stringify(body)});

test('N-07 malformed orderId or tenantId is answered 400 without DB access',async()=>{
 for(const provider of['stripe','paypal'])for(const body of[{orderId:'x',tenantId:tenant,checkoutToken:token},
  {orderId:order,tenantId:'x',checkoutToken:token},{orderId:123,tenantId:tenant,checkoutToken:token}]){
  let calls=0;
  const res=await withFetch(async()=>{calls++;throw Error('unexpected')},()=>worker.fetch(checkout(provider,body),env));
  assert.equal(res.status,400,JSON.stringify(body));assert.equal(calls,0);
 }
});

test('N-07 malformed checkout token is answered 403 without DB access',async()=>{
 for(const checkoutToken of['x','A'.repeat(64),'a'.repeat(65),['a'.repeat(64)]]){
  let calls=0;
  const res=await withFetch(async()=>{calls++;throw Error('unexpected')},
   ()=>worker.fetch(checkout('stripe',{orderId:order,tenantId:tenant,checkoutToken}),env));
  assert.equal(res.status,403);assert.equal(calls,0);
 }
});

test('N-07 PostgREST input rejection maps to 400; transport failure stays 503',async()=>{
 const reject=async()=>ok({code:'22P02',message:'invalid input syntax for type uuid'},400);
 assert.equal((await withFetch(reject,()=>worker.fetch(checkout('stripe',{orderId:order,tenantId:tenant,checkoutToken:token}),env))).status,400);
 for(const mock of[async()=>{throw Error('network')},async()=>ok({message:'down'},503),async()=>ok({message:'jwt'},401)]){
  const res=await withFetch(mock,()=>worker.fetch(checkout('paypal',{orderId:order,tenantId:tenant,checkoutToken:token}),env));
  assert.equal(res.status,503);
 }
});

test('F-12 a throwing completion or tenant lookup is a handled 5xx, not an unhandled exception',async()=>{
 const claimed={id:'33333333-3333-4333-8333-333333333333',status:'reserved',amountCents:1500,currency:'EUR',
  providerAccount:'acct_merchant',providerReference:null,approvalUrl:null,customerEmail:null,mayInitiate:true};
 const mock=failing=>async(url)=>{const u=String(url);
  if(u.endsWith('/rpc/claim_checkout_attempt_v1'))return ok(claimed);
  if(u.includes('/rest/v1/tenants?')){if(failing==='tenant')throw Error('network');return ok([{name:'RV'}])}
  if(u==='https://api.stripe.com/v1/checkout/sessions')return ok({id:'cs_new',url:'https://checkout.stripe.com/x'});
  if(u.endsWith('/rpc/complete_checkout_attempt_v1'))throw Error('network');
  if(u.endsWith('/rpc/paypal_direct_credentials_v1'))return ok(null);
  throw Error('unexpected '+u)};
 const body={orderId:order,tenantId:tenant,checkoutToken:token};
 assert.equal((await withFetch(mock('tenant'),()=>worker.fetch(checkout('stripe',body),env))).status,502);
 assert.equal((await withFetch(mock('complete'),()=>worker.fetch(checkout('stripe',body),env))).status,503);
});

// F-06: the return is a browser navigation, so malformed input and outages redirect to the shop instead of 4xx/5xx JSON.
test('N-07 PayPal return with malformed order or tenant redirects without DB access; a DB failure offers a retry',async()=>{
 const ret=(o,t)=>new Request(`https://ordering.example/api/paypal/return?order=${o}&tenant=${t}&token=PP-1`);
 let calls=0;
 for(const [o,t,location] of[['x',tenant,'https://ordering.example/'],[order,'x',`https://ordering.example/?payment=failed&order=${order}`]]){
  const res=await withFetch(async()=>{calls++;throw Error('unexpected')},()=>worker.fetch(ret(o,t),env));
  assert.equal(res.status,303);assert.equal(res.headers.get('location'),location);
 }
 assert.equal(calls,0);
 for(const [mock,location] of[[async()=>{throw Error('network')},'payment=failed&reason=error'],[async()=>ok({message:'down'},503),'payment=failed&reason=error'],
  [async u=>rpcName(u)==='paypal_direct_credentials_v1'?ok(null):ok({code:'22P02'},400),'payment=failed&order']]){
  const res=await withFetch(mock,()=>worker.fetch(ret(order,tenant),env));
  assert.equal(res.status,303);assert.match(res.headers.get('location'),new RegExp('/\\?'+location.replace('?','\\?')));
 }
});
