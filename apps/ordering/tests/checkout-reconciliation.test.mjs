// DEV-002 AP5: Worker reconciliation with mocked Supabase, Stripe and PayPal (no live traffic).
// Reconciliation may only read provider state; every test asserts that no payment action is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const worker=await loadWorker();
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'mock',STRIPE_SECRET_KEY:'sk_test_mock',
 STRIPE_WEBHOOK_SECRET:'whsec_mock',PAYPAL_CLIENT_ID:'mock',PAYPAL_CLIENT_SECRET:'mock',PAYPAL_PARTNER_ATTRIBUTION_ID:'mock',
 RECONCILIATION_ENABLED:'true',ASSETS:{fetch:()=>new Response('not found',{status:404})}};
const orderId='11111111-1111-4111-8111-111111111111';
const tenantId='22222222-2222-4222-8222-222222222222';
const attemptId='33333333-3333-4333-8333-333333333333';
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
const timeout=()=>Promise.reject(new DOMException('The operation was aborted due to timeout','TimeoutError'));
const stale=(over={})=>({id:attemptId,orderId,tenantId,provider:'stripe',kind:'reserved',amountCents:1500,currency:'EUR',
 providerAccount:'acct_merchant',providerReference:null,createdEpoch:1791500000,mayAbandon:false,...over});
const session=(over={})=>({id:'cs_test_lost',url:'https://checkout.stripe.test/lost',status:'open',payment_status:'unpaid',
 amount_total:1500,currency:'eur',metadata:{order_id:orderId,tenant_id:tenantId},...over});
const paypalOrder=(over={},captures)=>({id:'PAYPAL-ORDER',status:'APPROVED',...over,purchase_units:[{payee:{merchant_id:'merchant_one'},
 amount:{currency_code:'EUR',value:'15.00'},...(captures?{payments:{captures}}:{})}]});
const paypalAttempt=(over={})=>stale({provider:'paypal',kind:'paypal_capture',providerAccount:'merchant_one',providerReference:'PAYPAL-ORDER',...over});

// Routes the mocked network: Supabase RPCs by name, everything else to the provider handler.
// Records every request and fails the test on any provider call that could move money.
async function run(attempts,{provider=()=>{throw new Error('No provider call expected')},rpc={}}={},fetchOverride){
 const calls=[],rpcCalls=[];const previous=globalThis.fetch;
 globalThis.fetch=fetchOverride??(async(input,init={})=>{
  const url=String(input),method=init.method??'GET';
  calls.push({url,method,headers:init.headers??{},signal:init.signal});
  if(url.startsWith('https://supabase.mock/rest/v1/rpc/')){
   const name=url.slice('https://supabase.mock/rest/v1/rpc/'.length),body=JSON.parse(init.body);
   rpcCalls.push({name,body});
   if(name==='claim_checkout_reconciliation_v1')return ok(attempts);
   // The expiry of unpaid online orders runs in the same cron (order-expiry.test.mjs); it never calls a provider.
   if(name==='expire_unpaid_online_orders_v1')return ok({expired:0});
   // Every cron run also purges expired SMS codes (phone-verification.test.mjs), unconfirmed newsletter addresses
   // (newsletter.test.mjs), old tracking consent logs (consent.test.mjs) and student data past its date.
   if(name==='purge_phone_verification_codes_v1')return ok({deleted:0});
   if(name==='purge_newsletter_v1')return ok({subscribers:0,accessEvents:0});
   if(name==='purge_tracking_consent_v1')return ok({events:0});
   if(name==='purge_student_data_v1')return ok({statuses:0,raffleEntries:0});
   if(rpc[name])return rpc[name](body);
   return ok(true);
  }
  if(method!=='GET'&&!url.endsWith('/v1/oauth2/token'))throw new Error('Provider payment action attempted: '+method+' '+url);
  if(url.endsWith('/v1/oauth2/token'))return ok({access_token:'mock_access'});
  return provider(url,init);
 });
 try{
  const pending=[];
  await worker.scheduled({},env,{waitUntil:p=>pending.push(p)});
  const [results=[]]=await Promise.all(pending);
  return {results,calls:calls.filter(c=>!/\/rpc\/(expire_unpaid_online_orders_v1|purge_phone_verification_codes_v1|purge_newsletter_v1|purge_tracking_consent_v1|purge_student_data_v1)$/.test(c.url)),
   rpcCalls,named:name=>rpcCalls.filter(c=>c.name===name).map(c=>c.body)};
 }finally{globalThis.fetch=previous;}
}

test('scheduled reconciliation is disabled unless RECONCILIATION_ENABLED is true',async()=>{
 const previous=globalThis.fetch;let calls=0;const pending=[];
 globalThis.fetch=async input=>{if(String(input).endsWith('/rpc/purge_phone_verification_codes_v1'))return ok({deleted:0});if(String(input).endsWith('/rpc/purge_newsletter_v1'))return ok({subscribers:0,accessEvents:0});if(String(input).endsWith('/rpc/purge_tracking_consent_v1'))return ok({events:0});if(String(input).endsWith('/rpc/purge_student_data_v1'))return ok({statuses:0,raffleEntries:0});calls++;throw new Error('No request expected');};
 try{
  for(const value of [undefined,'false','1','TRUE']){
   await worker.scheduled({},{...env,RECONCILIATION_ENABLED:value},{waitUntil:p=>pending.push(p)});
  }
  const purged=[0,{subscribers:0,accessEvents:0},{events:0},{statuses:0,raffleEntries:0}];
  assert.deepEqual(await Promise.all(pending),[...purged,...purged,...purged,...purged],'only the purges of SMS codes, newsletter addresses and consent logs run');assert.equal(calls,0);
 }finally{globalThis.fetch=previous;}
});

test('claim outage or malformed claim stops the run before any provider request',async()=>{
 for(const claim of [()=>ok({error:'db down'},503),()=>ok({id:attemptId}),()=>new Response('not json'),()=>Promise.reject(new TypeError('network down'))]){
  let further=0;
  const {results}=await run(null,{},async(input)=>{
   if(String(input).endsWith('/rpc/claim_checkout_reconciliation_v1'))return claim();
   if(String(input).endsWith('/rpc/expire_unpaid_online_orders_v1'))return ok({expired:0});
   if(String(input).endsWith('/rpc/purge_phone_verification_codes_v1'))return ok({deleted:0});
   if(String(input).endsWith('/rpc/purge_newsletter_v1'))return ok({subscribers:0,accessEvents:0});
   if(String(input).endsWith('/rpc/purge_tracking_consent_v1'))return ok({events:0});
   if(String(input).endsWith('/rpc/purge_student_data_v1'))return ok({statuses:0,raffleEntries:0});
   further++;throw new Error('No further request expected');
  });
  assert.deepEqual(results,[]);assert.equal(further,0);
 }
});

test('claim forwards the configured grace windows',async()=>{
 const {named}=await run([]);
 assert.deepEqual(named('claim_checkout_reconciliation_v1'),[{p_limit:20,p_reserved_grace_seconds:120,
  p_abandon_after_seconds:1800,p_stale_seconds:600}]);
});

test('stripe: lost checkout start is recovered and the customer retry gets the same session',async()=>{
 const previous=globalThis.fetch;
 const saved={id:attemptId,status:'reserved',amountCents:1500,currency:'EUR',providerAccount:'acct_merchant',
  providerReference:null,approvalUrl:null,customerEmail:null};
 let claimed=false,creates=0,lists=0;
 globalThis.fetch=async(input,init={})=>{
  const url=String(input),method=init.method??'GET';
  if(url.endsWith('/rpc/claim_checkout_attempt_v1')){const winner=!claimed;claimed=true;return ok({...saved,mayInitiate:winner});}
  if(url.includes('/rest/v1/tenants?'))return ok([{name:'Köfteman'}]);
  if(url==='https://api.stripe.com/v1/checkout/sessions'&&method==='POST'){creates++;return timeout();}
  if(url.endsWith('/rpc/claim_checkout_reconciliation_v1'))return ok([stale()]);
  if(url.startsWith('https://api.stripe.com/v1/checkout/sessions?')&&method==='GET'){
   lists++;
   assert.equal(init.headers['stripe-account'],'acct_merchant');
   assert.ok(init.signal instanceof AbortSignal,'provider reads carry a timeout');
   const q=new URL(url).searchParams;
   assert.equal(q.get('created[gte]'),String(1791500000-300));
   return ok({data:[session({id:'cs_other',metadata:{order_id:'other',tenant_id:tenantId}}),session()],has_more:false});
  }
  if(url.endsWith('/rpc/adopt_checkout_reference_v1')){
   const body=JSON.parse(init.body);
   assert.deepEqual(body,{p_attempt_id:attemptId,p_reference:'cs_test_lost',p_url:'https://checkout.stripe.test/lost'});
   saved.providerReference=body.p_reference;saved.approvalUrl=body.p_url;saved.status='ready';return ok(true);
  }
  if(url.endsWith('/rpc/resolve_checkout_reconciliation_v1'))return ok(true);
  if(url.endsWith('/rpc/paypal_direct_credentials_v1'))return ok(null);
  throw new Error('Unexpected request: '+method+' '+url);
 };
 const checkout=()=>new Request('https://ordering.example/api/stripe/checkout',{method:'POST',
  headers:{'content-type':'application/json'},body:JSON.stringify({orderId,tenantId,checkoutToken:'a'.repeat(64)})});
 try{
  assert.equal((await worker.fetch(checkout(),env)).status,502,'start timeout');
  assert.equal((await worker.fetch(checkout(),env)).status,409,'retry before reconciliation');
  const pending=[];await worker.scheduled({},env,{waitUntil:p=>pending.push(p)});
  assert.deepEqual((await Promise.all(pending))[0],[{id:attemptId,outcome:'provider_open'}]);
  const retry=await worker.fetch(checkout(),env);
  assert.equal(retry.status,200);
  assert.equal((await retry.json()).url,'https://checkout.stripe.test/lost');
  assert.equal(creates,1,'no second checkout session');assert.equal(lists,1);
 }finally{globalThis.fetch=previous;}
});

test('stripe: reserved attempt whose lost session was already paid is adopted then marked paid by provider status',async()=>{
 const {results,named}=await run([stale()],{provider:()=>ok({data:[session({status:'complete',payment_status:'paid',url:null})],has_more:false})});
 assert.deepEqual(named('adopt_checkout_reference_v1'),[{p_attempt_id:attemptId,p_reference:'cs_test_lost',p_url:null}]);
 assert.deepEqual(named('apply_checkout_event_v2'),[{p_provider:'stripe',p_account:'acct_merchant',
  p_event_id:'reconcile:cs_test_lost:paid',p_reference:'cs_test_lost',p_amount_cents:1500,p_currency:'EUR',
  p_new_status:'paid',p_source:'reconciliation'}]);
 assert.deepEqual(results,[{id:attemptId,outcome:'provider_paid'}]);
});

test('stripe: missing session abandons only once the DB allows it',async()=>{
 const empty={provider:()=>ok({data:[],has_more:false})};
 const early=await run([stale()],empty);
 assert.deepEqual(early.named('resolve_checkout_reconciliation_v1'),[{p_attempt_id:attemptId,p_action:'note',p_outcome:'provider_session_missing'}]);
 const late=await run([stale({mayAbandon:true})],empty);
 assert.deepEqual(late.named('resolve_checkout_reconciliation_v1'),[{p_attempt_id:attemptId,p_action:'abandon',p_outcome:'abandoned_no_stripe_session'}]);
 assert.equal(late.named('apply_checkout_event_v2').length,0);
 const refused=await run([stale({mayAbandon:true})],{...empty,rpc:{resolve_checkout_reconciliation_v1:b=>ok(b.p_action==='note')}});
 assert.deepEqual(refused.results,[{id:attemptId,outcome:'abandon_rejected'}]);
 assert.deepEqual(refused.named('resolve_checkout_reconciliation_v1').at(-1),{p_attempt_id:attemptId,p_action:'note',p_outcome:'abandon_rejected'});
});

test('stripe: session list is paginated and an unfinished search never abandons',async()=>{
 let page=0;
 const found=await run([stale({mayAbandon:true})],{provider:(url)=>{
  page++;
  if(page===1){assert.equal(new URL(url).searchParams.get('starting_after'),null);return ok({data:[session({id:'cs_a',metadata:{order_id:'x'}})],has_more:true});}
  assert.equal(new URL(url).searchParams.get('starting_after'),'cs_a');
  return ok({data:[session()],has_more:false});
 }});
 assert.equal(found.named('adopt_checkout_reference_v1').length,1);
 const endless=await run([stale({mayAbandon:true})],{provider:()=>ok({data:[session({id:'cs_z',metadata:{order_id:'x'}})],has_more:true})});
 assert.equal(endless.calls.filter(c=>c.url.startsWith('https://api.stripe.com')).length,5);
 assert.deepEqual(endless.results,[{id:attemptId,outcome:'provider_inconclusive'}]);
 assert.equal(endless.named('resolve_checkout_reconciliation_v1')[0].p_action,'note');
});

test('stripe: provider timeout, error or mismatch changes nothing',async()=>{
 const cases=[
  [()=>timeout(),'provider_unavailable'],
  [()=>ok({error:{message:'down'}},500),'provider_unavailable'],
  [()=>ok({data:[session({amount_total:999})],has_more:false}),'provider_mismatch'],
  [()=>ok({data:[session({metadata:{order_id:orderId,tenant_id:'other-tenant'}})],has_more:false}),'provider_mismatch'],
  [()=>ok({data:[session({currency:'usd'})],has_more:false}),'provider_mismatch'],
  [()=>ok({data:[session({id:'cs_1'}),session({id:'cs_2'})],has_more:false}),'provider_ambiguous'],
 ];
 for(const [provider,outcome] of cases){
  const {results,named}=await run([stale({mayAbandon:true})],{provider});
  assert.deepEqual(results,[{id:attemptId,outcome}]);
  assert.equal(named('adopt_checkout_reference_v1').length,0);
  assert.equal(named('apply_checkout_event_v2').length,0);
  assert.deepEqual(named('resolve_checkout_reconciliation_v1'),[{p_attempt_id:attemptId,p_action:'note',p_outcome:outcome}]);
 }
});

test('stripe: ready session without webhook is settled from provider status',async()=>{
 const attempt=stale({kind:'stripe_ready',providerReference:'cs_test_lost'});
 const cases=[
  [session({status:'complete',payment_status:'paid'}),'provider_paid','paid','reconcile:cs_test_lost:paid'],
  [session({status:'expired',url:null}),'provider_failed','failed','reconcile:cs_test_lost:expired'],
  [session({status:'open'}),'provider_open'],
  [session({status:'complete',payment_status:'unpaid'}),'provider_pending'],
  [session({id:'cs_swapped'}),'provider_mismatch'],
 ];
 for(const [body,outcome,status,eventId] of cases){
  const {results,named,calls}=await run([attempt],{provider:(url)=>{
   assert.equal(url,'https://api.stripe.com/v1/checkout/sessions/cs_test_lost');return ok(body);}});
  assert.deepEqual(results,[{id:attemptId,outcome}]);
  assert.equal(calls.filter(c=>c.url.startsWith('https://api.stripe.com')).length,1);
  assert.deepEqual(named('apply_checkout_event_v2').map(b=>[b.p_new_status,b.p_event_id,b.p_source]),status?[[status,eventId,'reconciliation']]:[]);
 }
 const missing=await run([attempt],{provider:()=>ok({error:{}},404)});
 assert.deepEqual(missing.results,[{id:attemptId,outcome:'provider_not_found'}]);
});

test('paypal: completed capture found after capture timeout marks paid without a second capture',async()=>{
 const {results,named,calls}=await run([paypalAttempt()],{provider:(url,init)=>{
  assert.equal(url,'https://api-m.sandbox.paypal.com/v2/checkout/orders/PAYPAL-ORDER');
  assert.ok(init.headers['paypal-auth-assertion']);assert.ok(init.signal instanceof AbortSignal);
  return ok(paypalOrder({status:'COMPLETED'},[{id:'CAPTURE-1',status:'COMPLETED',amount:{currency_code:'EUR',value:'15.00'}}]));
 }});
 assert.deepEqual(named('apply_checkout_event_v2'),[{p_provider:'paypal',p_account:'merchant_one',
  p_event_id:'capture:CAPTURE-1',p_reference:'PAYPAL-ORDER',p_amount_cents:1500,p_currency:'EUR',
  p_new_status:'paid',p_source:'reconciliation'}]);
 assert.deepEqual(results,[{id:attemptId,outcome:'provider_paid'}]);
 assert.equal(calls.filter(c=>c.url.includes('/capture')).length,0);
});

test('paypal: replayed reconciliation uses the capture event ID of the return path',async()=>{
 const provider=()=>ok(paypalOrder({status:'COMPLETED'},[{id:'CAPTURE-1',status:'COMPLETED',amount:{currency_code:'EUR',value:'15.00'}}]));
 const first=await run([paypalAttempt()],{provider});
 const replay=await run([paypalAttempt()],{provider,rpc:{apply_checkout_event_v2:()=>ok(true)}});
 assert.equal(first.named('apply_checkout_event_v2')[0].p_event_id,'capture:CAPTURE-1');
 assert.equal(replay.named('apply_checkout_event_v2')[0].p_event_id,'capture:CAPTURE-1');
});

test('paypal: order without capture releases the reservation instead of capturing',async()=>{
 for(const status of ['APPROVED','CREATED','PAYER_ACTION_REQUIRED']){
  const {results,named,calls}=await run([paypalAttempt()],{provider:()=>ok(paypalOrder({status}))});
  assert.deepEqual(named('resolve_checkout_reconciliation_v1'),[{p_attempt_id:attemptId,p_action:'release_capture',p_outcome:'capture_not_found'}]);
  assert.deepEqual(results,[{id:attemptId,outcome:'capture_not_found'}]);
  assert.equal(named('apply_checkout_event_v2').length,0);
  assert.equal(calls.filter(c=>c.method==='POST'&&!c.url.endsWith('/v1/oauth2/token')&&!c.url.includes('supabase.mock')).length,0);
 }
});

test('paypal: declined, pending, voided and refunded captures map conservatively',async()=>{
 const cases=[
  [paypalOrder({},[{id:'CAP-D',status:'DECLINED'}]),'provider_failed',[['failed','capture:CAP-D:declined']]],
  [paypalOrder({},[{id:'CAP-F',status:'FAILED'}]),'provider_failed',[['failed','capture:CAP-F:failed']]],
  [paypalOrder({},[{id:'CAP-P',status:'PENDING'}]),'provider_pending',[]],
  [paypalOrder({status:'VOIDED'}),'provider_failed',[['failed','reconcile:PAYPAL-ORDER:voided']]],
  [paypalOrder({status:'COMPLETED'},[{id:'CAP-R',status:'REFUNDED'}]),'provider_unhandled',[]],
 ];
 for(const [body,outcome,events] of cases){
  const {results,named}=await run([paypalAttempt()],{provider:()=>ok(body)});
  assert.deepEqual(results,[{id:attemptId,outcome}]);
  assert.deepEqual(named('apply_checkout_event_v2').map(b=>[b.p_new_status,b.p_event_id]),events);
 }
});

test('paypal: timeout, auth failure, unknown order or mismatching order change nothing',async()=>{
 const cases=[
  [()=>timeout(),'provider_unavailable'],
  [()=>ok({error:'not found'},404),'provider_not_found'],
  [()=>ok({error:'down'},503),'provider_unavailable'],
  [()=>ok({...paypalOrder(),purchase_units:[{payee:{merchant_id:'attacker'},amount:{currency_code:'EUR',value:'15.00'}}]}),'provider_mismatch'],
  [()=>ok({...paypalOrder(),purchase_units:[{payee:{merchant_id:'merchant_one'},amount:{currency_code:'EUR',value:'0.15'}}]}),'provider_mismatch'],
  [()=>ok(paypalOrder({id:'OTHER-ORDER'})),'provider_mismatch'],
  [()=>ok(paypalOrder({status:'COMPLETED'},[{id:'CAP',status:'COMPLETED',amount:{currency_code:'EUR',value:'1.00'}}])),'provider_mismatch'],
 ];
 for(const [provider,outcome] of cases){
  const {results,named}=await run([paypalAttempt()],{provider});
  assert.deepEqual(results,[{id:attemptId,outcome}]);
  assert.equal(named('apply_checkout_event_v2').length,0);
  assert.deepEqual(named('resolve_checkout_reconciliation_v1'),[{p_attempt_id:attemptId,p_action:'note',p_outcome:outcome}]);
 }
 const previous=globalThis.fetch;const rpcCalls=[];
 globalThis.fetch=async(input,init={})=>{
  const url=String(input);
  if(url.endsWith('/rpc/claim_checkout_reconciliation_v1'))return ok([paypalAttempt()]);
  if(url.endsWith('/v1/oauth2/token'))return ok({error_description:'invalid client'},401);
  if(url.endsWith('/rpc/expire_unpaid_online_orders_v1'))return ok({expired:0});
  if(url.endsWith('/rpc/purge_phone_verification_codes_v1'))return ok({deleted:0});
  if(url.endsWith('/rpc/purge_newsletter_v1'))return ok({subscribers:0,accessEvents:0});
  if(url.endsWith('/rpc/purge_tracking_consent_v1'))return ok({events:0});
  if(url.endsWith('/rpc/purge_student_data_v1'))return ok({statuses:0,raffleEntries:0});
  if(url.includes('/rpc/')){rpcCalls.push([url.split('/rpc/')[1],JSON.parse(init.body)]);return ok(true);}
  throw new Error('No order lookup without access token: '+url);
 };
 try{
  const pending=[];await worker.scheduled({},env,{waitUntil:p=>pending.push(p)});
  assert.deepEqual((await Promise.all(pending))[0],[{id:attemptId,outcome:'provider_unavailable'}]);
  assert.deepEqual(rpcCalls,[['paypal_direct_credentials_v1',{p_tenant_id:tenantId}],
   ['resolve_checkout_reconciliation_v1',{p_attempt_id:attemptId,p_action:'note',p_outcome:'provider_unavailable'}]]);
 }finally{globalThis.fetch=previous;}
});

test('paypal: stale reservation without reference is abandoned without provider calls',async()=>{
 const late=await run([stale({provider:'paypal',providerAccount:'merchant_one',mayAbandon:true})]);
 assert.deepEqual(late.named('resolve_checkout_reconciliation_v1'),[{p_attempt_id:attemptId,p_action:'abandon',p_outcome:'abandoned_no_paypal_reference'}]);
 const early=await run([stale({provider:'paypal',providerAccount:'merchant_one'})]);
 assert.deepEqual(early.named('resolve_checkout_reconciliation_v1'),[{p_attempt_id:attemptId,p_action:'note',p_outcome:'awaiting_abandon_window'}]);
 assert.equal(late.calls.filter(c=>!c.url.includes('supabase.mock')).length+early.calls.filter(c=>!c.url.includes('supabase.mock')).length,0);
});

test('one failing provider does not stop the rest of the batch',async()=>{
 const second={...paypalAttempt(),id:'44444444-4444-4444-8444-444444444444'};
 const {results}=await run([stale({kind:'stripe_ready',providerReference:'cs_test_lost'}),second],{provider:(url)=>{
  if(url.startsWith('https://api.stripe.com'))throw new TypeError('network down');
  return ok(paypalOrder({status:'COMPLETED'},[{id:'CAPTURE-2',status:'COMPLETED',amount:{currency_code:'EUR',value:'15.00'}}]));
 }});
 assert.deepEqual(results,[{id:attemptId,outcome:'provider_unavailable'},{id:second.id,outcome:'provider_paid'}]);
});

test('late provider confirmation after failure is forwarded as verified webhook (DB-10)',async()=>{
 // DB side (late-paid mark + restaurant notification) is covered by the isolated SQL suite.
 const previous=globalThis.fetch;const applied=[];let status='pending';
 globalThis.fetch=async(input,init)=>{
  assert.match(String(input),/\/rpc\/apply_checkout_event_v2$/);
  const body=JSON.parse(init.body);applied.push(body);
  if(status==='failed'&&body.p_new_status==='paid')status='paid_late';else if(status==='pending')status=body.p_new_status;
  return ok(true);
 };
 const send=(id,type,payment_status)=>{
  const payload=JSON.stringify({id,type,account:'acct_merchant',data:{object:{id:'cs_one',amount_total:1500,currency:'eur',payment_status}}});
  const t=Math.floor(Date.now()/1000),v1=createHmac('sha256',env.STRIPE_WEBHOOK_SECRET).update(t+'.'+payload).digest('hex');
  return worker.fetch(new Request('https://ordering.example/api/stripe/webhook',{method:'POST',headers:{'stripe-signature':`t=${t},v1=${v1}`},body:payload}),env);
 };
 try{
  assert.equal((await send('evt_fail','checkout.session.async_payment_failed','unpaid')).status,200);
  assert.equal((await send('evt_late','checkout.session.async_payment_succeeded','paid')).status,200);
  assert.deepEqual(applied.map(b=>[b.p_event_id,b.p_new_status,b.p_source]),[['evt_fail','failed','webhook'],['evt_late','paid','webhook']]);
  assert.equal(status,'paid_late');
  const forged=JSON.stringify({id:'evt_forged',type:'checkout.session.async_payment_succeeded',account:'acct_merchant',
   data:{object:{id:'cs_one',amount_total:1500,currency:'eur',payment_status:'paid'}}});
  const response=await worker.fetch(new Request('https://ordering.example/api/stripe/webhook',{method:'POST',
   headers:{'stripe-signature':`t=${Math.floor(Date.now()/1000)},v1=${'0'.repeat(64)}`},body:forged}),env);
  assert.equal(response.status,400);assert.equal(applied.length,2,'unsigned confirmation never reaches the DB');
 }finally{globalThis.fetch=previous;}
});
