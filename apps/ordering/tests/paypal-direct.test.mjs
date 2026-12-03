// PayPal direct mode: a tenant's own PayPal Business REST app (credentials from paypal_direct_credentials_v1,
// secret from Vault) creates, captures and verifies its checkouts; no platform PayPal secret, no partner
// header, no auth assertion. Each checkout is bound to the app (its client ID is the account) and its stored
// PayPal order ID; the payee PayPal reports is only logged. Amount and idempotency checks stay. Mocked Supabase
// and PayPal; provider bodies are the fixtures in fixtures/paypal. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';
const worker=await loadWorker();
const fixture=name=>readFileSync(new URL(`./fixtures/paypal/${name}.json`,import.meta.url),'utf8');

const ORDER='11111111-1111-4111-8111-111111111111',TENANT='22222222-2222-4222-8222-222222222222',REF='5O190127TN364715T';
const ATTEMPT='33333333-3333-4333-8333-333333333333',APP='tenant-client-id',TOKEN='a'.repeat(64);
// No platform PayPal secret at all: everything PayPal comes from the tenant.
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'mock',ASSETS:{fetch:()=>new Response('asset')}};
const CREDENTIALS={environment:'sandbox',clientId:APP,clientSecret:'tenant-client-secret',webhookId:'WH-TENANT'};
const BASIC=`Basic ${btoa('tenant-client-id:tenant-client-secret')}`;
const ok=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});

// Scripted network: Supabase RPCs by name, PayPal by path; every call is recorded.
async function flow(request,{rpc={},paypal={},environment=env}={}){
 const prev=globalThis.fetch,calls=[];
 const rpcDefaults={paypal_direct_credentials_v1:()=>ok(CREDENTIALS),paypal_reference_tenant_v1:()=>ok({tenantId:TENANT,attemptId:ATTEMPT}),
  claim_checkout_attempt_v1:()=>ok({id:ATTEMPT,status:'reserved',amountCents:1500,currency:'EUR',providerAccount:APP,
   providerReference:null,approvalUrl:null,customerEmail:null,mayInitiate:true}),
  complete_checkout_attempt_v1:()=>ok(true),apply_checkout_event_v2:()=>ok(true),release_paypal_capture_v1:()=>ok(true),
  reserve_paypal_capture_v2:()=>ok({outcome:'reserved',id:ATTEMPT,account:APP,amountCents:1500,currency:'EUR',sequence:1})};
 const paypalDefaults={token:()=>ok({access_token:'tenant-token'}),create:()=>ok({id:REF,links:[{rel:'payer-action',href:'https://paypal.test/approve'}]}),
  order:()=>ok(JSON.parse(fixture('order-approved'))),capture:()=>ok(JSON.parse(fixture('capture-completed')),201),
  verify:()=>ok({verification_status:'SUCCESS'})};
 globalThis.fetch=async(input,init={})=>{
  const url=String(input),call={url,method:init.method??'GET',headers:init.headers??{},body:init.body};calls.push(call);
  if(url.includes('/rest/v1/tenants?'))return ok([{name:'Grill Zwei'}]);
  const rpcName=url.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
  if(rpcName){call.rpc=rpcName;call.args=JSON.parse(init.body);return (rpc[rpcName]??rpcDefaults[rpcName]??(()=>{throw Error('unexpected rpc '+rpcName)}))(call.args)}
  assert.ok(url.startsWith('https://api-m.sandbox.paypal.com/'),'PAYMENT_MODE test uses the sandbox: '+url);
  const step=url.endsWith('/v1/oauth2/token')?'token':url.endsWith('/v2/checkout/orders')?'create':url.endsWith(`/v2/checkout/orders/${REF}/capture`)?'capture':
   url.endsWith(`/v2/checkout/orders/${REF}`)?'order':url.endsWith('/v1/notifications/verify-webhook-signature')?'verify':null;
  if(!step)throw Error('unexpected request '+url);
  call.step=step;return (paypal[step]??paypalDefaults[step])(call);
 };
 const logs=[],log=console.error,warn=console.warn,info=console.log;
 console.error=l=>logs.push(l);console.warn=l=>logs.push(l);console.log=l=>logs.push(l);
 try{
  const response=typeof request==='function'?await request(environment):await worker.fetch(request,environment);
  assert.doesNotMatch(logs.join('\n'),/tenant-client-secret|tenant-token/,'no credential in any log line');
  return {response,calls,logs,steps:calls.filter(c=>c.step),rpcs:name=>calls.filter(c=>c.rpc===name).map(c=>c.args)};
 }finally{globalThis.fetch=prev;console.error=log;console.warn=warn;console.log=info}
}
// Every PayPal call authenticates as the tenant's own app and never acts for a merchant.
function asTenantApp(r){
 for(const s of r.steps){
  const h=s.headers;
  if(s.step==='token')assert.equal(h.authorization,BASIC);else assert.equal(h.authorization,'Bearer tenant-token');
  assert.equal(h['paypal-auth-assertion'],undefined,s.step);
  assert.equal(h['paypal-partner-attribution-id'],undefined,s.step);
 }
}
const payeeLogs=r=>r.logs.map(l=>JSON.parse(l)).filter(l=>l.event==='paypal_direct_payee');
const checkout=()=>new Request('https://shop.example/api/paypal/checkout',{method:'POST',headers:{'content-type':'application/json'},
 body:JSON.stringify({orderId:ORDER,tenantId:TENANT,checkoutToken:TOKEN})});
const ret=()=>new Request(`https://shop.example/api/paypal/return?order=${ORDER}&tenant=${TENANT}&token=${REF}&PayerID=QYR5Z8XDVJNXQ`);
const webhookHeaders={'paypal-auth-algo':'SHA256withRSA','paypal-cert-url':'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-1',
 'paypal-transmission-id':'t-1','paypal-transmission-sig':'sig','paypal-transmission-time':'2026-10-19T09:41:23Z'};
const webhook=(body=fixture('webhook-capture-completed'))=>new Request('https://shop.example/api/paypal/webhook',{method:'POST',headers:webhookHeaders,body});

test('create: the order is created with the tenant app, idempotent per attempt, without payee or partner headers',async()=>{
 const r=await flow(checkout());
 assert.equal(r.response.status,200);
 assert.deepEqual(await r.response.json(),{url:'https://paypal.test/approve'});
 assert.deepEqual(r.rpcs('paypal_direct_credentials_v1'),[{p_tenant_id:TENANT}]);
 assert.deepEqual(r.steps.map(s=>s.step),['token','create']);
 asTenantApp(r);
 const create=r.steps[1],body=JSON.parse(create.body);
 assert.equal(create.headers['paypal-request-id'],ATTEMPT);
 assert.equal(body.purchase_units[0].payee,undefined,'the payee is the app owner itself');
 assert.deepEqual(body.purchase_units[0].amount,{currency_code:'EUR',value:'15.00'});
 assert.equal(body.purchase_units[0].custom_id,ORDER);
 assert.deepEqual(r.rpcs('complete_checkout_attempt_v1'),[{p_attempt_id:ATTEMPT,p_reference:REF,p_url:'https://paypal.test/approve'}]);
});

test('create: without usable tenant credentials nothing reaches PayPal',async()=>{
 for(const [credentials,status] of [[ok({...CREDENTIALS,environment:'live'}),503],[ok(null),503],[ok({message:'down'},503),503]]){
  const r=await flow(checkout(),{rpc:{paypal_direct_credentials_v1:()=>credentials}});
  assert.equal(r.response.status,status);
  assert.equal(r.steps.length,0);
  assert.equal(r.rpcs('complete_checkout_attempt_v1').length,0);
 }
});

test('return: the capture runs with the tenant app after the account and amount check, and is recorded once',async()=>{
 const r=await flow(ret());
 assert.equal(r.response.status,303);
 assert.equal(r.response.headers.get('location'),`https://shop.example/?payment=success&order=${ORDER}`);
 assert.deepEqual(r.steps.map(s=>s.step),['token','order','capture']);
 asTenantApp(r);
 assert.equal(r.steps[2].headers['paypal-request-id'],`capture-${ATTEMPT}-1`);
 assert.deepEqual(r.rpcs('apply_checkout_event_v2'),[{p_provider:'paypal',p_account:APP,p_event_id:'capture:3C679366HH908993F',
  p_reference:REF,p_amount_cents:1500,p_currency:'EUR',p_new_status:'paid',p_source:'capture'}]);
});

test('return: the payee PayPal reports is logged for audit, not compared with a stored merchant ID',async()=>{
 const order=JSON.parse(fixture('order-approved'));order.purchase_units[0].payee.merchant_id='KOEFTEMANLIVE1';
 const r=await flow(ret(),{paypal:{order:()=>ok(order)}});
 assert.equal(r.response.headers.get('location'),`https://shop.example/?payment=success&order=${ORDER}`);
 assert.deepEqual(r.steps.map(s=>s.step),['token','order','capture']);
 assert.deepEqual(payeeLogs(r),[{event:'paypal_direct_payee',level:'info',provider:'paypal',payee:'KOEFTEMANLIVE1',tenantId:TENANT,attemptId:ATTEMPT,reference:REF}]);
});

test('return: an attempt bound to another PayPal app or an order for another amount is never captured',async()=>{
 const reservedFor=account=>()=>ok({outcome:'reserved',id:ATTEMPT,account,amountCents:1500,currency:'EUR',sequence:1});
 const order=JSON.parse(fixture('order-approved'));order.purchase_units[0].amount.value='1.50';
 for(const options of [{rpc:{reserve_paypal_capture_v2:reservedFor('previous-client-id')}},{paypal:{order:()=>ok(order)}}]){
  const r=await flow(ret(),options);
  assert.equal(r.response.headers.get('location'),`https://shop.example/?payment=failed&order=${ORDER}`);
  assert.deepEqual(r.steps.map(s=>s.step),['token','order']);
  assert.equal(r.rpcs('apply_checkout_event_v2').length,0);
 }
});

test('return: without usable tenant credentials nothing is reserved or captured',async()=>{
 const r=await flow(ret(),{rpc:{paypal_direct_credentials_v1:()=>ok({...CREDENTIALS,environment:'live'})}});
 assert.equal(r.response.headers.get('location'),`https://shop.example/?payment=failed&reason=error&order=${ORDER}`);
 assert.equal(r.rpcs('reserve_paypal_capture_v2').length,0);
 assert.equal(r.steps.length,0);
});

test('webhook: verified with the tenant app and the tenant webhook ID, then applied to that attempt',async()=>{
 const raw=fixture('webhook-capture-completed');
 const r=await flow(webhook(raw),{rpc:{paypal_reference_account_v1:()=>ok(APP)}});
 assert.equal(r.response.status,200);
 assert.deepEqual(await r.response.json(),{received:true});
 assert.deepEqual(r.rpcs('paypal_reference_tenant_v1'),[{p_reference:REF}]);
 assert.deepEqual(r.rpcs('paypal_direct_credentials_v1'),[{p_tenant_id:TENANT}]);
 assert.deepEqual(r.steps.map(s=>s.step),['token','verify']);
 asTenantApp(r);
 const sent=JSON.parse(r.steps[1].body);
 assert.equal(sent.webhook_id,'WH-TENANT');
 assert.ok(r.steps[1].body.includes(`"webhook_event":${raw.trim()}}`),'raw event embedded unchanged');
 assert.deepEqual(r.rpcs('apply_checkout_event_v2'),[{p_provider:'paypal',p_account:APP,p_event_id:'WH-7Y7254563A4550640-11V2185806837105M',
  p_reference:REF,p_amount_cents:1500,p_currency:'EUR',p_new_status:'paid',p_source:'webhook'}]);
});

test('webhook: the account comes from the attempt even when the event names a payee; an attempt of another app is ignored',async()=>{
 const event=JSON.parse(fixture('webhook-capture-completed'));event.resource.payee={merchant_id:'KOEFTEMANLIVE1'};
 const r=await flow(webhook(JSON.stringify(event)),{rpc:{paypal_reference_account_v1:()=>ok(APP)}});
 assert.equal(r.response.status,200);
 assert.equal(r.rpcs('apply_checkout_event_v2')[0]?.p_account,APP);
 assert.deepEqual(payeeLogs(r),[{event:'paypal_direct_payee',level:'info',provider:'paypal',payee:'KOEFTEMANLIVE1',tenantId:TENANT,attemptId:ATTEMPT,reference:REF}]);
 const foreign=await flow(webhook(),{rpc:{paypal_reference_account_v1:()=>ok('previous-client-id')}});
 assert.deepEqual(await foreign.response.json(),{received:true,ignored:'account_mismatch'});
 assert.equal(foreign.rpcs('apply_checkout_event_v2').length,0);
});

test('webhook: a failed verification changes nothing; unknown orders are acknowledged without verification',async()=>{
 const forged=await flow(webhook(),{paypal:{verify:()=>ok({verification_status:'FAILURE'})}});
 assert.equal(forged.response.status,400);
 assert.equal(forged.rpcs('apply_checkout_event_v2').length,0);
 const unknown=await flow(webhook(),{rpc:{paypal_reference_tenant_v1:()=>ok(null)}});
 assert.equal(unknown.response.status,200);
 assert.deepEqual(await unknown.response.json(),{received:true,ignored:'unknown_reference'});
 assert.equal(unknown.steps.length,0);
 assert.equal(unknown.rpcs('apply_checkout_event_v2').length,0);
 const down=await flow(webhook(),{rpc:{paypal_reference_tenant_v1:()=>ok({message:'down'},503)}});
 assert.equal(down.response.status,503,'a lookup failure is retried by PayPal');
});

test('reconciliation: reads the order with the tenant app and logs the payee with its attempt and PayPal order',async()=>{
 const stale={id:ATTEMPT,orderId:ORDER,tenantId:TENANT,provider:'paypal',kind:'paypal_capture',amountCents:1500,currency:'EUR',
  providerAccount:APP,providerReference:REF,createdEpoch:1760000000,mayAbandon:false};
 const run=async environment=>{
  const pending=[];
  await worker.scheduled({},{...environment,RECONCILIATION_ENABLED:'true'},{waitUntil:p=>pending.push(p)});
  await Promise.all(pending);
  return new Response(null,{status:204});
 };
 const r=await flow(run,{rpc:{claim_checkout_reconciliation_v1:()=>ok([stale]),resolve_checkout_reconciliation_v1:()=>ok(true)}});
 assert.deepEqual(r.steps.map(s=>s.step),['token','order']);
 asTenantApp(r);
 assert.deepEqual(r.rpcs('resolve_checkout_reconciliation_v1'),[{p_attempt_id:ATTEMPT,p_action:'release_capture',p_outcome:'capture_not_found'}]);
 assert.deepEqual(payeeLogs(r),[{event:'paypal_direct_payee',level:'info',provider:'paypal',payee:'MERCHANT1SANDBOX',tenantId:TENANT,attemptId:ATTEMPT,reference:REF}]);
});
