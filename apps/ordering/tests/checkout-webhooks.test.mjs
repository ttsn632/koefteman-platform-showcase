// Runtime webhook tests with mocked payment providers and DB (no live traffic).
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const worker=await loadWorker();
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'mock',
 STRIPE_WEBHOOK_SECRET:'whsec_mock',PAYPAL_CLIENT_ID:'mock',PAYPAL_CLIENT_SECRET:'mock',
 PAYPAL_WEBHOOK_ID:'webhook_mock',ASSETS:{fetch:()=>new Response('not found')}};
const ok=(value,status=200)=>new Response(JSON.stringify(value),{status});
const stripeEvent={id:'evt_one',type:'checkout.session.completed',account:'acct_merchant',
 data:{object:{id:'cs_one',amount_total:1500,currency:'eur',payment_status:'paid'}}};
const signed=(payload)=>{
 const t=Math.floor(Date.now()/1000);
 const v1=createHmac('sha256',env.STRIPE_WEBHOOK_SECRET).update(t+'.'+payload).digest('hex');
 return 't='+t+',v1='+v1;
};
const stripeRequest=(payload,signature)=>new Request('https://ordering.example/api/stripe/webhook',
 {method:'POST',headers:{'stripe-signature':signature},body:payload});
const paypalEvent={id:'WH-ONE',event_type:'PAYMENT.CAPTURE.COMPLETED',
 resource:{supplementary_data:{related_ids:{order_id:'PAYPAL-ORDER'}},
 amount:{currency_code:'EUR',value:'15.00'},payee:{merchant_id:'merchant_one'}}};
const paypalRequest=()=>new Request('https://ordering.example/api/paypal/webhook',
 {method:'POST',headers:{'paypal-transmission-id':'test'},body:JSON.stringify(paypalEvent)});

test('Stripe webhook rejects invalid signature before DB mutation',async()=>{
 const prev=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;throw Error('DB must not be called');};
 try{
  const response=await worker.fetch(stripeRequest(JSON.stringify(stripeEvent),'t=1,v1=bad'),env);
  assert.equal(response.status,400);assert.equal(calls,0);
 }finally{globalThis.fetch=prev;}
});

test('Stripe signed webhook forwards provider, account, amount and event ID',async()=>{
 const prev=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url,init)=>{
  assert.match(String(url),/\/rpc\/apply_checkout_event_v2$/);calls++;
  assert.deepEqual(JSON.parse(init.body),{p_provider:'stripe',p_account:'acct_merchant',
   p_event_id:'evt_one',p_reference:'cs_one',p_amount_cents:1500,
   p_currency:'eur',p_new_status:'paid',p_source:'webhook'});
  return ok(true);
 };
 try{
  const payload=JSON.stringify(stripeEvent);
  const response=await worker.fetch(stripeRequest(payload,signed(payload)),env);
  assert.equal(response.status,200);assert.equal(calls,1);
 }finally{globalThis.fetch=prev;}
});

test('PayPal webhook rejects failed signature verification before DB mutation',async()=>{
 const prev=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url)=>{
  if(String(url).endsWith('/v1/oauth2/token'))return ok({access_token:'mock'});
  if(String(url).endsWith('/verify-webhook-signature'))return ok({verification_status:'FAILURE'});
  if(String(url).endsWith('/rpc/paypal_reference_tenant_v1'))return ok(null);
  calls++;throw Error('DB must not be called');
 };
 try{
  const response=await worker.fetch(paypalRequest(),env);
  assert.equal(response.status,400);assert.equal(calls,0);
 }finally{globalThis.fetch=prev;}
});

test('PayPal verified webhook forwards merchant, amount and event ID',async()=>{
 const prev=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url,init)=>{
  if(String(url).endsWith('/v1/oauth2/token'))return ok({access_token:'mock'});
  if(String(url).endsWith('/verify-webhook-signature'))return ok({verification_status:'SUCCESS'});
  if(String(url).endsWith('/rpc/paypal_reference_tenant_v1'))return ok(null);
  assert.match(String(url),/\/rpc\/apply_checkout_event_v2$/);calls++;
  assert.deepEqual(JSON.parse(init.body),{p_provider:'paypal',p_account:'merchant_one',
   p_event_id:'WH-ONE',p_reference:'PAYPAL-ORDER',p_amount_cents:1500,
   p_currency:'EUR',p_new_status:'paid',p_source:'webhook'});
  return ok(true);
 };
 try{
  const response=await worker.fetch(paypalRequest(),env);
  assert.equal(response.status,200);assert.equal(calls,1);
 }finally{globalThis.fetch=prev;}
});

// F-04: an event that can never be applied is acknowledged (no multi-day provider retries) and logged.
async function captureLogs(fn){
 const prev={error:console.error,warn:console.warn},lines=[];
 console.error=line=>lines.push(['error',JSON.parse(line)]);console.warn=line=>lines.push(['warn',JSON.parse(line)]);
 try{return {result:await fn(),lines}}finally{Object.assign(console,prev);}
}

test('Stripe signed webhook acknowledges a DB reference mismatch with 2xx and an alert log line',async()=>{
 const prev=globalThis.fetch;const calls=[];
 globalThis.fetch=async(url,init)=>{
  calls.push(String(url).replace(/^.*\/rpc\//,''));
  if(String(url).endsWith('/rpc/explain_checkout_event_v1')){
   assert.deepEqual(JSON.parse(init.body),{p_provider:'stripe',p_account:'acct_merchant',p_reference:'cs_one',
    p_amount_cents:1500,p_currency:'eur'});
   return ok('amount_mismatch');
  }
  return ok(false);
 };
 try{
  const payload=JSON.stringify(stripeEvent);
  const {result:response,lines}=await captureLogs(()=>worker.fetch(stripeRequest(payload,signed(payload)),env));
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{received:true,ignored:'amount_mismatch'});
  assert.deepEqual(calls,['apply_checkout_event_v2','explain_checkout_event_v1']);
  assert.equal(lines.length,1);
  assert.equal(lines[0][0],'error');
  assert.equal(lines[0][1].event,'checkout_webhook_ignored');
  assert.equal(lines[0][1].reason,'amount_mismatch');
  assert.equal(lines[0][1].alert,true);
  assert.equal(lines[0][1].reference,'cs_one');
 }finally{globalThis.fetch=prev;}
});

test('Stripe signed webhook returns retryable error when DB is unavailable',async()=>{
 const prev=globalThis.fetch;
 globalThis.fetch=async()=>ok({error:'db unavailable'},503);
 try{
  const payload=JSON.stringify(stripeEvent);
  const response=await worker.fetch(stripeRequest(payload,signed(payload)),env);
  assert.equal(response.status,503);
 }finally{globalThis.fetch=prev;}
});

test('PayPal verified webhook acknowledges an unknown reference with 2xx and a non-alert log line',async()=>{
 const prev=globalThis.fetch;const calls=[];
 globalThis.fetch=async(url,init)=>{
  if(String(url).endsWith('/v1/oauth2/token'))return ok({access_token:'mock'});
  if(String(url).endsWith('/verify-webhook-signature'))return ok({verification_status:'SUCCESS'});
  if(String(url).endsWith('/rpc/paypal_reference_tenant_v1'))return ok(null);
  calls.push(String(url).replace(/^.*\/rpc\//,''));
  if(String(url).endsWith('/rpc/explain_checkout_event_v1')){
   assert.deepEqual(JSON.parse(init.body),{p_provider:'paypal',p_account:'merchant_one',p_reference:'PAYPAL-ORDER',
    p_amount_cents:1500,p_currency:'EUR'});
   return ok('unknown_reference');
  }
  return ok(false);
 };
 try{
  const {result:response,lines}=await captureLogs(()=>worker.fetch(paypalRequest(),env));
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{received:true,ignored:'unknown_reference'});
  assert.deepEqual(calls,['apply_checkout_event_v2','explain_checkout_event_v1']);
  assert.deepEqual(lines.map(([level,line])=>[level,line.reason,line.alert]),[['warn','unknown_reference',false]]);
 }finally{globalThis.fetch=prev;}
});

test('PayPal verified webhook returns retryable error when DB is unavailable',async()=>{
 const prev=globalThis.fetch;
 globalThis.fetch=async(url)=>{
  if(String(url).endsWith('/v1/oauth2/token'))return ok({access_token:'mock'});
  if(String(url).endsWith('/verify-webhook-signature'))return ok({verification_status:'SUCCESS'});
  if(String(url).endsWith('/rpc/paypal_reference_tenant_v1'))return ok(null);
  return ok({error:'db unavailable'},503);
 };
 try{
  const response=await worker.fetch(paypalRequest(),env);
  assert.equal(response.status,503);
 }finally{globalThis.fetch=prev;}
});

// Fraud signals (docs/BETRUGSSIGNALE.md): after a paid session is applied, the Worker reads the card fingerprint of the
// session's charge from the connected account and hands it to record_payment_fingerprint_v1. Best effort only.
async function stripeFingerprintFlow({applied=true,status='paid',stripe=()=>ok({payment_intent:{latest_charge:{payment_method_details:{card:{fingerprint:'Fp1234abcd'}}}}}),record=()=>ok(true)}={}){
 const prev=globalThis.fetch,calls=[],warn=console.warn,error=console.error;
 globalThis.fetch=async(url,init={})=>{
  const u=String(url),call={url:u,headers:init.headers??{},body:init.body?JSON.parse(init.body):null};calls.push(call);
  if(u.endsWith('/rpc/apply_checkout_event_v2'))return ok(applied);
  if(u.endsWith('/rpc/explain_checkout_event_v1'))return ok('unknown_reference');
  if(u.endsWith('/rpc/record_payment_fingerprint_v1'))return record();
  if(u.startsWith('https://api.stripe.com/'))return stripe(call);
  throw Error('unexpected request '+u);
 };
 console.warn=()=>{};console.error=()=>{};
 try{
  const event={...stripeEvent,type:status==='failed'?'checkout.session.async_payment_failed':'checkout.session.completed'};
  const payload=JSON.stringify(event);
  const response=await worker.fetch(stripeRequest(payload,signed(payload)),{...env,STRIPE_SECRET_KEY:'sk_test_mock'});
  return {response,calls,stripe:calls.filter(c=>c.url.startsWith('https://api.stripe.com/')),
   records:calls.filter(c=>c.url.endsWith('/rpc/record_payment_fingerprint_v1')).map(c=>c.body)};
 }finally{globalThis.fetch=prev;console.warn=warn;console.error=error}
}

test('Stripe paid webhook records the card fingerprint of the session charge',async()=>{
 const r=await stripeFingerprintFlow();
 assert.equal(r.response.status,200);
 assert.equal(r.stripe.length,1);
 assert.equal(r.stripe[0].url,'https://api.stripe.com/v1/checkout/sessions/cs_one?expand[]=payment_intent.latest_charge');
 assert.equal(r.stripe[0].headers['stripe-account'],'acct_merchant');
 assert.deepEqual(r.records,[{p_provider:'stripe',p_reference:'cs_one',p_fingerprint:'Fp1234abcd'}]);
});

test('Stripe fingerprint: none for an ignored or failed event, and a failing lookup or record keeps the webhook answer',async()=>{
 const ignored=await stripeFingerprintFlow({applied:false});
 assert.equal(ignored.response.status,200);assert.equal(ignored.stripe.length,0);assert.equal(ignored.records.length,0);
 const failed=await stripeFingerprintFlow({status:'failed'});
 assert.equal(failed.stripe.length,0);assert.equal(failed.records.length,0);
 const noCard=await stripeFingerprintFlow({stripe:()=>ok({payment_intent:{latest_charge:{payment_method_details:{type:'sepa_debit'}}}})});
 assert.equal(noCard.response.status,200);assert.equal(noCard.records.length,0);
 const down=await stripeFingerprintFlow({stripe:()=>{throw Error('offline')}});
 assert.equal(down.response.status,200);assert.equal(down.records.length,0);
 const dbDown=await stripeFingerprintFlow({record:()=>ok({message:'down'},503)});
 assert.equal(dbDown.response.status,200);assert.equal(dbDown.records.length,1);
});
