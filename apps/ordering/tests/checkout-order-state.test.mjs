// DEV-002 Package B: Worker side of the order-state binding, with mocked Supabase and providers.
// The SQL side (cancelled orders, lock order, alert guard) is proven in supabase/tests/dev002_pkgb.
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
const attempt={id:'33333333-3333-4333-8333-333333333333',status:'reserved',amountCents:1500,currency:'EUR',
 providerAccount:'acct_mock',providerReference:null,approvalUrl:null,customerEmail:null,mayInitiate:true};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const now=()=>Math.floor(Date.now()/1000);
const checkout=provider=>new Request('https://ordering.example/api/'+provider+'/checkout',
 {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({orderId,tenantId,checkoutToken:token})});

// Returns the form Stripe received, or null when no session was requested.
async function stripeSession(claimed){
 const previous=globalThis.fetch;let form=null;
 globalThis.fetch=async(input,init={})=>{
  const url=String(input);
  if(url.endsWith('/rpc/claim_checkout_attempt_v1'))return ok(claimed);
  if(url.includes('/rest/v1/tenants?'))return ok([{name:'Test Restaurant'}]);
  if(url.endsWith('/rpc/complete_checkout_attempt_v1'))return ok(true);
  if(url==='https://api.stripe.com/v1/checkout/sessions'){
   form=new URLSearchParams(String(init.body));
   return ok({id:'cs_test_state',url:'https://checkout.stripe.test/state'});
  }
  if(url.endsWith('/rpc/paypal_direct_credentials_v1'))return ok(null);
  throw new Error('Unexpected request: '+url);
 };
 try{
  const response=await worker.fetch(checkout('stripe'),env);
  return {response,form};
 }finally{globalThis.fetch=previous;}
}
function assertNear(actual,expected){assert.ok(Math.abs(Number(actual)-expected)<=2,`expires_at ${actual} not near ${expected}`)}

test('F-10 stripe session expires 31 minutes after creation, the earliest Stripe allows after the 15-minute guest window',async()=>{
 const before=now();
 const {response,form}=await stripeSession(attempt);
 assert.equal(response.status,200);
 assert.match(form.get('expires_at'),/^\d+$/);
 assertNear(form.get('expires_at'),before+1860);
});

test('F-05 a claim the database rejects (e.g. cancelled order) starts no provider checkout',async()=>{
 for(const provider of ['stripe','paypal']){
  const previous=globalThis.fetch;let other=0;
  globalThis.fetch=async input=>{
   if(String(input).endsWith('/rpc/claim_checkout_attempt_v1'))return ok(null);
   other++;throw new Error('No request expected: '+input);
  };
  try{
   const response=await worker.fetch(checkout(provider),env);
   assert.equal(response.status,403);assert.equal(other,0);
  }finally{globalThis.fetch=previous;}
 }
});

test('F-05 a capture reservation the database rejects (e.g. cancelled order) never reaches PayPal',async()=>{
 const previous=globalThis.fetch;let other=0;
 globalThis.fetch=async input=>{
  if(String(input).endsWith('/rpc/reserve_paypal_capture_v2'))return ok({outcome:'cancelled'});
  if(String(input).endsWith('/rpc/paypal_direct_credentials_v1'))return ok(null);
  other++;throw new Error('No request expected: '+input);
 };
 try{
  const response=await worker.fetch(new Request(`https://ordering.example/api/paypal/return?order=${orderId}&tenant=${tenantId}&token=PAYPAL-CANCELLED`),env);
  assert.equal(response.status,303);assert.equal(other,0);
  assert.equal(response.headers.get('location'),`https://ordering.example/?payment=failed&order=${orderId}`);
 }finally{globalThis.fetch=previous;}
});
