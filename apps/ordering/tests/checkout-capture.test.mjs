// DEV-002 package C (F-06, I-1, I-6): the PayPal return is a browser navigation. Every outcome is a
// 303 to a shop page, a definitive decline releases the capture reservation for a new attempt, and a
// repeated return is answered from the database without another capture. Mocked Supabase and PayPal;
// provider bodies are the fixtures in fixtures/paypal (shaped after PayPal's documented responses).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';
const worker=await loadWorker();
const fixture=name=>JSON.parse(readFileSync(new URL(`./fixtures/paypal/${name}.json`,import.meta.url),'utf8'));

const ORDER='11111111-1111-4111-8111-111111111111',TENANT='22222222-2222-4222-8222-222222222222',REF='5O190127TN364715T';
const ATTEMPT='33333333-3333-4333-8333-333333333333',MERCHANT='MERCHANT1SANDBOX';
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'mock',PAYPAL_CLIENT_ID:'client',
 PAYPAL_CLIENT_SECRET:'secret',PAYPAL_PARTNER_ATTRIBUTION_ID:'BN-CODE',ASSETS:{fetch:()=>new Response('asset')}};
const SHOP='https://ordering.example/?';
const req=(query=`order=${ORDER}&tenant=${TENANT}&token=${REF}&PayerID=QYR5Z8XDVJNXQ`,init)=>
 new Request(`https://ordering.example/api/paypal/return?${query}`,init);
const ok=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});
const reserved=(sequence=1)=>({outcome:'reserved',id:ATTEMPT,account:MERCHANT,amountCents:1500,currency:'EUR',sequence});
const captureWith=(status,id='3C679366HH908993F',value='15.00')=>{const body=fixture('capture-completed');
 Object.assign(body.purchase_units[0].payments.captures[0],{id,status,amount:{currency_code:'EUR',value}});return body};

// Scripted Supabase and PayPal: `rpc` and `paypal` override single endpoints; every call is recorded.
async function returnFlow({rpc={},paypal={},environment=env,request=req(),count=1}={}){
 const prev=globalThis.fetch,calls=[];
 const rpcDefaults={paypal_direct_credentials_v1:()=>ok(null),reserve_paypal_capture_v2:()=>ok(reserved()),release_paypal_capture_v1:()=>ok(true),apply_checkout_event_v2:()=>ok(true),
  record_payment_fingerprint_v1:()=>ok(true)};
 const paypalDefaults={token:()=>ok({access_token:'token'}),order:()=>ok(fixture('order-approved')),capture:()=>ok(captureWith('COMPLETED'),201)};
 globalThis.fetch=async(input,init={})=>{
  const url=String(input),call={url,method:init.method??'GET',headers:init.headers??{},body:init.body};calls.push(call);
  const rpcName=url.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
  if(rpcName){call.rpc=rpcName;call.args=JSON.parse(init.body);return (rpc[rpcName]??rpcDefaults[rpcName]??(()=>{throw Error('unexpected rpc '+rpcName)}))(call.args,calls)}
  const step=url.endsWith('/v1/oauth2/token')?'token':url.endsWith(`/v2/checkout/orders/${REF}/capture`)?'capture':
   url.endsWith(`/v2/checkout/orders/${REF}`)?'order':null;
  if(!step)throw Error('unexpected request '+url);
  call.step=step;return (paypal[step]??paypalDefaults[step])(call,calls);
 };
 const logs=[],log=console.error,warn=console.warn,info=console.log;
 console.error=line=>logs.push(line);console.warn=line=>logs.push(line);console.log=line=>logs.push(line);
 try{
  const responses=await Promise.all(Array.from({length:count},()=>worker.fetch(request.clone(),environment)));
  const response=responses[0];
  return {response,responses,location:response.headers.get('location'),calls,
   rpcs:name=>calls.filter(c=>c.rpc===name).map(c=>c.args),steps:calls.filter(c=>c.step).map(c=>c.step),
   // The PayPal return's own log line (DEV-017 allowlisted fields); api_request lines are separate.
   logs:logs.map(l=>{try{return JSON.parse(l)}catch{return l}}).filter(l=>l.event==='paypal_return'),
   request:logs.map(l=>{try{return JSON.parse(l)}catch{return l}}).find(l=>l.event==='api_request')};
 }finally{globalThis.fetch=prev;console.error=log;console.warn=warn;console.log=info}
}
const isRedirect=(r,target)=>{assert.equal(r.response.status,303);assert.equal(r.location,target);
 assert.doesNotMatch(r.response.headers.get('content-type')??'',/json/,'a browser navigation never ends on JSON')};

test('success: verified capture is recorded and the customer lands on the success page',async()=>{
 const r=await returnFlow();
 isRedirect(r,`${SHOP}payment=success&order=${ORDER}`);
 assert.deepEqual(r.steps,['token','order','capture']);
 assert.deepEqual(r.rpcs('reserve_paypal_capture_v2'),[{p_order_id:ORDER,p_tenant_id:TENANT,p_reference:REF}]);
 assert.deepEqual(r.rpcs('apply_checkout_event_v2'),[{p_provider:'paypal',p_account:MERCHANT,p_event_id:'capture:3C679366HH908993F',
  p_reference:REF,p_amount_cents:1500,p_currency:'EUR',p_new_status:'paid',p_source:'capture'}]);
 assert.equal(r.rpcs('release_paypal_capture_v1').length,0);
 const capture=r.calls.find(c=>c.step==='capture');
 assert.equal(capture.headers['paypal-request-id'],`capture-${ATTEMPT}-1`);
 assert.equal(capture.headers['paypal-partner-attribution-id'],'BN-CODE');
 assert.ok(capture.headers['paypal-auth-assertion']);
});

test('decline: INSTRUMENT_DECLINED releases the reservation and offers a new attempt',async()=>{
 const r=await returnFlow({paypal:{capture:()=>ok(fixture('capture-instrument-declined'),422)}});
 isRedirect(r,`${SHOP}payment=failed&reason=declined&order=${ORDER}`);
 assert.deepEqual(r.rpcs('release_paypal_capture_v1'),[{p_attempt_id:ATTEMPT,p_sequence:1,p_reason:'instrument_declined'}]);
 assert.equal(r.rpcs('apply_checkout_event_v2').length,0,'the order stays pending so the customer can pay again');
 assert.deepEqual(r.logs.map(l=>[l.level,l.outcome,l.reason,l.errorClass,l.released,l.tenantId,l.provider]),
  [['warn','declined','instrument_declined','INSTRUMENT_DECLINED',true,TENANT,'paypal']]);
 assert.deepEqual([r.request.status,r.request.errorClass,r.request.tenantId],[303,'instrument_declined',TENANT],'the request line says why');
});

test('decline: the next attempt reaches PayPal with a new request ID, not its idempotency cache',async()=>{
 const r=await returnFlow({rpc:{reserve_paypal_capture_v2:()=>ok(reserved(2))}});
 isRedirect(r,`${SHOP}payment=success&order=${ORDER}`);
 assert.equal(r.calls.find(c=>c.step==='capture').headers['paypal-request-id'],`capture-${ATTEMPT}-2`);
});

test('decline: other definitive refusals release and offer a retry; payer issues read as declines',async()=>{
 const cases=[
  [ok({name:'UNPROCESSABLE_ENTITY',details:[{issue:'PAYER_ACTION_REQUIRED'}]},422),'declined','payer_action_required'],
  [ok({name:'UNPROCESSABLE_ENTITY',details:[{issue:'ORDER_NOT_APPROVED'}]},422),'declined','order_not_approved'],
  [ok({name:'UNPROCESSABLE_ENTITY',details:[{issue:'TRANSACTION_REFUSED'}]},422),'declined','transaction_refused'],
  [ok({name:'NOT_AUTHORIZED',details:[{issue:'PERMISSION_DENIED'}]},403),'error','capture_rejected'],
  [ok({name:'RESOURCE_NOT_FOUND',details:[{issue:'INVALID_RESOURCE_ID'}]},404),'error','capture_rejected'],
  [new Response('not json',{status:400}),'error','capture_rejected'],
 ];
 for(const [response,reason,released] of cases){
  const r=await returnFlow({paypal:{capture:()=>response.clone()}});
  isRedirect(r,`${SHOP}payment=failed&reason=${reason}&order=${ORDER}`);
  assert.deepEqual(r.rpcs('release_paypal_capture_v1'),[{p_attempt_id:ATTEMPT,p_sequence:1,p_reason:released}],released);
  assert.equal(r.rpcs('apply_checkout_event_v2').length,0);
 }
});

test('pending: a capture PayPal holds for review keeps the reservation and shows "Zahlung wird geprüft"',async()=>{
 const r=await returnFlow({paypal:{capture:()=>ok(captureWith('PENDING'),201)}});
 isRedirect(r,`${SHOP}payment=pending&order=${ORDER}`);
 assert.equal(r.rpcs('release_paypal_capture_v1').length,0);
 assert.equal(r.rpcs('apply_checkout_event_v2').length,0,'the webhook or reconciliation settles it');
});

test('pending: an ambiguous capture result never releases, so no second capture can start',async()=>{
 const cases={lost:()=>{throw Error('network')},server:()=>ok({name:'INTERNAL_SERVER_ERROR'},500),
  conflict:()=>ok({name:'RESOURCE_CONFLICT'},409),already:()=>ok(fixture('capture-already-captured'),422),
  unreadable:()=>new Response('<html>',{status:201}),noCapture:()=>ok({id:REF,status:'COMPLETED'},201)};
 for(const [label,capture] of Object.entries(cases)){
  const r=await returnFlow({paypal:{capture}});
  isRedirect(r,`${SHOP}payment=pending&order=${ORDER}`);
  assert.equal(r.rpcs('release_paypal_capture_v1').length,0,label);
  assert.equal(r.logs[0].level,'error',label);
 }
});

test('pending: a completed capture that cannot be recorded stays reserved for reconciliation',async()=>{
 for(const apply of[()=>ok({message:'down'},503),()=>ok(false),()=>{throw Error('network')}]){
  const r=await returnFlow({rpc:{apply_checkout_event_v2:apply}});
  isRedirect(r,`${SHOP}payment=pending&order=${ORDER}`);
  assert.equal(r.rpcs('release_paypal_capture_v1').length,0);
 }
 const mismatch=await returnFlow({paypal:{capture:()=>ok(captureWith('COMPLETED','3C679366HH908993F','14.00'),201)}});
 isRedirect(mismatch,`${SHOP}payment=pending&order=${ORDER}`);
 assert.equal(mismatch.rpcs('apply_checkout_event_v2').length,0);
 assert.equal(mismatch.logs[0].reason,'provider_mismatch');
});

test('failed: a capture PayPal declined outright marks the payment failed with the reconciliation event ID',async()=>{
 const r=await returnFlow({paypal:{capture:()=>ok(captureWith('DECLINED','CAP-D'),201)}});
 isRedirect(r,`${SHOP}payment=failed&order=${ORDER}`);
 assert.deepEqual(r.rpcs('apply_checkout_event_v2').map(a=>[a.p_new_status,a.p_event_id,a.p_source]),[['failed','capture:CAP-D:declined','capture']]);
 assert.equal(r.rpcs('release_paypal_capture_v1').length,0);
});

test('before capture: an unreachable or mismatching PayPal order releases without capturing',async()=>{
 const cases=[
  [{token:()=>ok({error_description:'down'},503)},'payment=failed&reason=error','provider_unavailable'],
  [{order:()=>{throw Error('network')}},'payment=failed&reason=error','provider_unavailable'],
  [{order:()=>ok({name:'INTERNAL_SERVER_ERROR'},500)},'payment=failed&reason=error','provider_unavailable'],
  [{order:()=>{const o=fixture('order-approved');o.purchase_units[0].payee.merchant_id='OTHER';return ok(o)}},'payment=failed','provider_mismatch'],
  [{order:()=>{const o=fixture('order-approved');o.purchase_units[0].amount.value='1.50';return ok(o)}},'payment=failed','provider_mismatch'],
 ];
 for(const [paypal,target,reason] of cases){
  const r=await returnFlow({paypal});
  isRedirect(r,`${SHOP}${target}&order=${ORDER}`);
  assert.ok(!r.steps.includes('capture'),reason);
  assert.deepEqual(r.rpcs('release_paypal_capture_v1'),[{p_attempt_id:ATTEMPT,p_sequence:1,p_reason:reason}]);
 }
});

test('a release the database refuses still redirects; reconciliation clears the reservation later',async()=>{
 const r=await returnFlow({paypal:{capture:()=>ok(fixture('capture-instrument-declined'),422)},rpc:{release_paypal_capture_v1:()=>ok({message:'down'},503)}});
 isRedirect(r,`${SHOP}payment=failed&reason=declined&order=${ORDER}`);
 assert.equal(r.logs[0].released,false);
});

test('duplicate return: answered from the database without any PayPal call',async()=>{
 const outcomes={paid:'payment=success',in_progress:'payment=pending',failed:'payment=failed',cancelled:'payment=failed',unknown:'payment=failed'};
 for(const [outcome,target] of Object.entries(outcomes)){
  const r=await returnFlow({rpc:{reserve_paypal_capture_v2:()=>ok({outcome})}});
  isRedirect(r,`${SHOP}${target}&order=${ORDER}`);
  assert.deepEqual(r.steps,[],outcome);
  assert.deepEqual(r.calls.map(c=>c.rpc),['paypal_direct_credentials_v1','reserve_paypal_capture_v2'],outcome);
 }
});

test('duplicate return: ten concurrent returns capture exactly once',async()=>{
 // The database serializes the reservation: the first return wins, the others see the capture in progress.
 let first=true;
 const rpc={reserve_paypal_capture_v2:()=>{const r=first?reserved():{outcome:'in_progress'};first=false;return ok(r)}};
 const r=await returnFlow({rpc,count:10});
 assert.equal(r.steps.filter(s=>s==='capture').length,1);
 assert.deepEqual(r.responses.map(x=>x.headers.get('location')).sort(),
  [...Array(9).fill(`${SHOP}payment=pending&order=${ORDER}`),`${SHOP}payment=success&order=${ORDER}`].sort());
});

test('the reservation database is down: nothing is reserved or captured, the customer may retry',async()=>{
 for(const reserve of[()=>{throw Error('network')},()=>ok({message:'down'},503),()=>ok(null)]){
  const r=await returnFlow({rpc:{reserve_paypal_capture_v2:reserve}});
  isRedirect(r,`${SHOP}payment=failed&reason=error&order=${ORDER}`);
  assert.deepEqual(r.steps,[]);
 }
 const rejected=await returnFlow({rpc:{reserve_paypal_capture_v2:()=>ok({code:'22P02'},400)}});
 isRedirect(rejected,`${SHOP}payment=failed&order=${ORDER}`);
});

test('missing or malformed parameters redirect without any call; POST is refused',async()=>{
 const cases=[[`tenant=${TENANT}&token=${REF}`,'https://ordering.example/'],[`order=${ORDER}&tenant=${TENANT}`,`${SHOP}payment=failed&order=${ORDER}`],
  [`order=${ORDER}&token=${REF}`,`${SHOP}payment=failed&order=${ORDER}`],[`order=x&tenant=${TENANT}&token=${REF}`,'https://ordering.example/']];
 for(const [query,target] of cases){
  const r=await returnFlow({request:req(query)});
  isRedirect(r,target);assert.equal(r.calls.length,0,query);
 }
 const post=await returnFlow({request:req(undefined,{method:'POST'})});
 assert.equal(post.response.status,405);assert.equal(post.calls.length,0);
});

test('I-6: without a partner attribution ID nothing is reserved or captured, and "undefined" is never sent',async()=>{
 const {PAYPAL_PARTNER_ATTRIBUTION_ID:_,...unset}=env;
 const r=await returnFlow({environment:unset});
 isRedirect(r,`${SHOP}payment=failed&reason=error&order=${ORDER}`);
 assert.deepEqual(r.calls.map(c=>c.rpc),['paypal_direct_credentials_v1'],'only the credentials lookup, no reservation or PayPal call');
});

test('a payment configuration error redirects the return instead of answering JSON',async()=>{
 const r=await returnFlow({environment:{...env,PAYMENT_MODE:undefined}});
 isRedirect(r,`${SHOP}payment=failed&reason=error&order=${ORDER}`);
 assert.equal(r.calls.length,0);
});

test('I-1: PAYMENT_MODE selects the PayPal host of the return path',async()=>{
 for(const [mode,host] of [['test','https://api-m.sandbox.paypal.com/'],['live','https://api-m.paypal.com/']]){
  const r=await returnFlow({environment:{...env,PAYMENT_MODE:mode}});
  isRedirect(r,`${SHOP}payment=success&order=${ORDER}`);
  const paypal=r.calls.filter(c=>c.step);
  assert.equal(paypal.length,3);
  for(const call of paypal)assert.ok(call.url.startsWith(host),call.url);
 }
});

test('fraud signals: a recorded capture passes the PayPal payer id (docs/BETRUGSSIGNALE.md); a decline none; a failing call changes nothing',async()=>{
 const r=await returnFlow();
 assert.deepEqual(r.rpcs('record_payment_fingerprint_v1'),[{p_provider:'paypal',p_reference:REF,p_fingerprint:'QYR5Z8XDVJNXQ'}]);
 const declined=await returnFlow({paypal:{capture:()=>ok(fixture('capture-instrument-declined'),422)}});
 assert.equal(declined.rpcs('record_payment_fingerprint_v1').length,0);
 const down=await returnFlow({rpc:{record_payment_fingerprint_v1:()=>ok({message:'down'},503)}});
 isRedirect(down,`${SHOP}payment=success&order=${ORDER}`);
});
