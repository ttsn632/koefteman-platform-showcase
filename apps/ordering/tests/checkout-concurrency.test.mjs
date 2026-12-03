// Worker-level concurrency tests with mocked Supabase and payment providers.
// These do NOT prove PostgreSQL row locking; test that separately in isolated DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const worker=await loadWorker();
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'mock-service-role',
 STRIPE_SECRET_KEY:'sk_test_mock',PAYPAL_CLIENT_ID:'mock',PAYPAL_CLIENT_SECRET:'mock',
 PAYPAL_PARTNER_ATTRIBUTION_ID:'mock',ASSETS:{fetch:()=>new Response('not found',{status:404})}};
const orderId='11111111-1111-4111-8111-111111111111';
const tenantId='22222222-2222-4222-8222-222222222222';
const token='a'.repeat(64);
const attempt={id:'33333333-3333-4333-8333-333333333333',status:'reserved',
 amountCents:1500,currency:'EUR',providerAccount:'acct_mock',providerReference:null,
 approvalUrl:null,customerEmail:null,mayInitiate:false};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const checkout=(provider,checkoutToken=token)=>new Request('https://ordering.example/api/'+provider+'/checkout',
 {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({orderId,tenantId,checkoutToken})});

for(const provider of ['stripe','paypal']){
 test(provider+': ten simultaneous checkout requests initiate provider once',async()=>{
  const previous=globalThis.fetch;
  let claimed=false,providerCalls=0,completions=0;
  const saved={...attempt};
  globalThis.fetch=async(input,init={})=>{
   const url=String(input);
   if(url.endsWith('/rpc/claim_checkout_attempt_v1')){
    const body=JSON.parse(init.body);
    assert.equal(body.p_provider,provider);
    if(body.p_token!==token)return ok(null);
    // Simulates the single-winner response contract of the SQL RPC.
    const winner=!claimed;claimed=true;
    return ok({...saved,mayInitiate:winner});
   }
   if(url.includes('/rest/v1/tenants?'))return ok([{name:'Köfteman'}]);
   if(url.endsWith('/rpc/complete_checkout_attempt_v1')){
    completions++;
    const body=JSON.parse(init.body);
    saved.providerReference=body.p_reference;saved.approvalUrl=body.p_url;saved.status='ready';
    return ok(true);
   }
   if(url==='https://api.stripe.com/v1/checkout/sessions'){
    providerCalls++;
    assert.equal(init.headers['idempotency-key'],attempt.id);
    return ok({id:'cs_test_one',url:'https://checkout.stripe.test/session'});
   }
   if(url.endsWith('/v1/oauth2/token'))return ok({access_token:'mock_access'});
   if(url.endsWith('/v2/checkout/orders')){
    providerCalls++;
    assert.equal(init.headers['paypal-request-id'],attempt.id);
    return ok({id:'PAYPAL_ORDER_ONE',links:[{rel:'payer-action',href:'https://paypal.test/approve'}]});
   }
   if(url.endsWith('/rpc/paypal_direct_credentials_v1'))return ok(null);
   throw new Error('Unexpected request: '+url);
  };
  try{
   const responses=await Promise.all(Array.from({length:10},()=>worker.fetch(checkout(provider),env)));
   assert.equal(providerCalls,1);
   assert.equal(completions,1);
   assert.equal(responses.filter(r=>r.status===200).length,1);
   assert.equal(responses.filter(r=>r.status===409).length,9);
   const retry=await worker.fetch(checkout(provider),env);
   assert.equal(retry.status,200);
   assert.equal(providerCalls,1);
   assert.equal((await retry.json()).url,saved.approvalUrl);
  }finally{globalThis.fetch=previous;}
 });
}

for(const provider of ['stripe','paypal']){
 test(provider+': provider failure leaves attempt blocked, never starts a second payment',async()=>{
  const previous=globalThis.fetch;
  let claimed=false,providerCalls=0;
  globalThis.fetch=async(input,init={})=>{
   const url=String(input);
   if(url.endsWith('/rpc/claim_checkout_attempt_v1')){
    const winner=!claimed;claimed=true;
    return ok({...attempt,mayInitiate:winner});
   }
   if(url.includes('/rest/v1/tenants?'))return ok([{name:'Köfteman'}]);
   if(url==='https://api.stripe.com/v1/checkout/sessions'){
    providerCalls++;
    return ok({error:'provider unavailable'},503);
   }
   if(url.endsWith('/v1/oauth2/token'))return ok({access_token:'mock_access'});
   if(url.endsWith('/v2/checkout/orders')){
    providerCalls++;
    return ok({error:'provider unavailable'},503);
   }
   if(url.endsWith('/rpc/paypal_direct_credentials_v1'))return ok(null);
   throw new Error('Unexpected request: '+url);
  };
  try{
   const first=await worker.fetch(checkout(provider),env);
   assert.equal(first.status,502);
   const retry=await worker.fetch(checkout(provider),env);
   assert.equal(retry.status,409);
   assert.equal(providerCalls,1,'do not initiate another payment after ambiguous failure');
  }finally{globalThis.fetch=previous;}
 });
}
