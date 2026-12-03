// DEV-017: structured, PII-free logs of the ordering Worker (mocked Supabase and providers, no network).
// Every /api request ends in exactly one api_request line with route, outcome, error class, tenant and
// request id; no line may carry customer data, a checkout token, a signature, a key or a provider body.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const worker=await loadWorker();

const orderId='11111111-1111-4111-8111-111111111111',tenantId='22222222-2222-4222-8222-222222222222';
const token='a'.repeat(64),email='guest.person@example.com';
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service-secret-mock',
 STRIPE_SECRET_KEY:'sk_test_supersecret',STRIPE_WEBHOOK_SECRET:'whsec_supersecret',PAYPAL_CLIENT_ID:'pp-client',
 PAYPAL_CLIENT_SECRET:'pp-secret',PAYPAL_WEBHOOK_ID:'WH-ID',PAYPAL_PARTNER_ATTRIBUTION_ID:'BN',
 ASSETS:{fetch:()=>new Response('asset')}};
const ok=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
// Values that must never appear in any log line.
const FORBIDDEN=[email,token,'whsec_supersecret','sk_test_supersecret','service-secret-mock','pp-secret','Bearer','@'];

async function capture(fetchMock,fn){
 const previous={log:console.log,warn:console.warn,error:console.error,fetch:globalThis.fetch},lines=[];
 for(const level of ['log','warn','error'])console[level]=(...args)=>lines.push({level,raw:args.map(String).join(' ')});
 globalThis.fetch=fetchMock;
 try{return {result:await fn(),lines}}finally{Object.assign(console,{log:previous.log,warn:previous.warn,error:previous.error});globalThis.fetch=previous.fetch}
}
function parse(lines){
 for(const line of lines){
  for(const value of FORBIDDEN)assert.ok(!line.raw.includes(value),`log line leaks ${value}: ${line.raw}`);
 }
 return lines.map(l=>({console:l.level,...JSON.parse(l.raw)}));
}
const requestLine=lines=>{const r=parse(lines).filter(l=>l.event==='api_request');assert.equal(r.length,1,'exactly one request line');return r[0]};
const checkout=(path,body,headers={})=>new Request(`https://bestellen.example${path}`,{method:'POST',headers:{'content-type':'application/json','cf-ray':'8b1c2d3e4f5a6b7c-FRA',...headers},body:JSON.stringify(body)});
const validBody={orderId,tenantId,checkoutToken:token};
const attempt={id:'33333333-3333-4333-8333-333333333333',status:'reserved',amountCents:1500,currency:'EUR',providerAccount:'acct_1',
 providerReference:null,approvalUrl:null,customerEmail:email,mayInitiate:true};

test('a successful Stripe checkout logs one ok line with route, tenant and request id; never the customer e-mail',async()=>{
 const {result,lines}=await capture(async(url,init={})=>{
  url=String(url);
  if(url.endsWith('/rpc/claim_checkout_attempt_v1'))return ok(attempt);
  if(url.includes('/rest/v1/tenants'))return ok([{name:'Testküche'}]);
  if(url==='https://api.stripe.com/v1/checkout/sessions'){assert.match(String(init.body),/customer_email=guest/);return ok({id:'cs_1',url:'https://checkout.stripe.test/cs_1'})}
  if(url.endsWith('/rpc/complete_checkout_attempt_v1'))return ok(true);
  throw new Error('unexpected '+url);
 },()=>worker.fetch(checkout('/api/stripe/checkout',validBody),env));
 assert.equal(result.status,200);
 const line=requestLine(lines);
 assert.deepEqual({...line,ms:0},{console:'log',event:'api_request',level:'info',requestId:'8b1c2d3e4f5a6b7c-FRA',route:'/api/stripe/checkout',
  method:'POST',status:200,outcome:'ok',tenantId,ms:0});
});

test('failure paths are classified: database, provider, token, input, conflict',async()=>{
 const cases=[
  ['claim RPC down',url=>url.endsWith('/rpc/claim_checkout_attempt_v1')?ok({message:'boom'},500):null,503,'db_unavailable'],
  ['Supabase unreachable',()=>{throw new TypeError('fetch failed')},503,'db_unavailable'],
  ['token refused',url=>url.endsWith('/rpc/claim_checkout_attempt_v1')?ok(null):null,403,'unauthorized'],
  ['Stripe down',url=>url.endsWith('/rpc/claim_checkout_attempt_v1')?ok(attempt):url.includes('/tenants')?ok([{name:'X'}]):url.includes('api.stripe.com')?ok({error:{message:email}},500):null,502,'provider_unavailable'],
  ['Stripe rejects',url=>url.endsWith('/rpc/claim_checkout_attempt_v1')?ok(attempt):url.includes('/tenants')?ok([{name:'X'}]):url.includes('api.stripe.com')?ok({error:{message:email}},400):null,502,'provider_rejected'],
  ['already starting',url=>url.endsWith('/rpc/claim_checkout_attempt_v1')?ok({...attempt,mayInitiate:false}):null,409,'conflict'],
 ];
 for(const [name,handler,status,errorClass] of cases){
  const {result,lines}=await capture(async url=>handler(String(url))??assert.fail(`${name}: unexpected ${url}`),
   ()=>worker.fetch(checkout('/api/stripe/checkout',validBody),env));
  assert.equal(result.status,status,name);
  const line=requestLine(lines);
  assert.equal(line.errorClass,errorClass,name);
  assert.equal(line.tenantId,tenantId,name);
  assert.equal(line.console,status>=500?'error':'warn',name);
 }
 const {result,lines}=await capture(async()=>assert.fail('no request'),()=>worker.fetch(checkout('/api/stripe/checkout',{orderId:'x',tenantId:email,checkoutToken:token}),env));
 assert.equal(result.status,400);
 assert.equal(requestLine(lines).errorClass,'invalid_input');
 assert.equal(requestLine(lines).tenantId,undefined);
});

test('an exception becomes a logged 503 instead of a Cloudflare error page',async()=>{
 // Every handler catches its own provider and database failures; anything else (here the asset binding)
 // used to escape as an uncaught exception.
 const broken={...env,ASSETS:{fetch:()=>{throw new TypeError(`asset failure for ${email}`)}}};
 const {result,lines}=await capture(async()=>assert.fail('no request'),()=>worker.fetch(new Request('https://bestellen.example/api/missing'),broken));
 assert.equal(result.status,503);
 assert.deepEqual(await result.json(),{error:'Vorübergehender Fehler. Bitte erneut versuchen.'});
 const line=requestLine(lines);
 assert.deepEqual([line.console,line.route,line.errorClass,line.errorName],['error','unknown','exception','TypeError']);
 const wrong=await capture(async()=>assert.fail('no request'),()=>worker.fetch(checkout('/api/paypal/return',{}),env));
 assert.equal(wrong.result.status,405);
 assert.equal(requestLine(wrong.lines).errorClass,'method_not_allowed');
});

test('webhooks: forged signature, PayPal outage and PayPal refusal are told apart',async()=>{
 const payload='{"id":"evt_1"}';
 const stripe=await capture(async()=>assert.fail('no request'),()=>worker.fetch(new Request('https://bestellen.example/api/stripe/webhook',
  {method:'POST',headers:{'stripe-signature':`t=1,v1=${'f'.repeat(64)}`},body:payload}),env));
 assert.equal(stripe.result.status,400);
 assert.equal(requestLine(stripe.lines).errorClass,'invalid_signature');
 const paypal=(verify)=>capture(async url=>{
  url=String(url);
  if(url.endsWith('/v1/oauth2/token'))return ok({access_token:'tok'});
  if(url.endsWith('/verify-webhook-signature'))return verify();
  throw new Error('unexpected '+url);
 },()=>worker.fetch(new Request('https://bestellen.example/api/paypal/webhook',{method:'POST',body:JSON.stringify({id:'WH-1',payer:{email_address:email}})}),env));
 const outage=await paypal(()=>ok({name:'INTERNAL_SERVER_ERROR'},503));
 assert.equal(outage.result.status,502);
 assert.equal(requestLine(outage.lines).errorClass,'provider_unavailable');
 const forged=await paypal(()=>ok({verification_status:'FAILURE'}));
 assert.equal(forged.result.status,400);
 assert.equal(requestLine(forged.lines).errorClass,'invalid_signature');
 const malformed=await paypal(()=>ok({name:'VALIDATION_ERROR'},400));
 assert.equal(malformed.result.status,400);
 assert.equal(requestLine(malformed.lines).errorClass,'invalid_signature');
});

test('a verified Stripe webhook logs ok and leaves the alert line of an ignored event intact',async()=>{
 const event=JSON.stringify({id:'evt_1',type:'checkout.session.completed',account:'acct_1',
  data:{object:{id:'cs_1',amount_total:1500,currency:'eur',payment_status:'paid',customer_details:{email}}}});
 const t=Math.floor(Date.now()/1000),v1=createHmac('sha256',env.STRIPE_WEBHOOK_SECRET).update(`${t}.${event}`).digest('hex');
 const {result,lines}=await capture(async url=>String(url).endsWith('/rpc/explain_checkout_event_v1')?ok('amount_mismatch'):ok(false),
  ()=>worker.fetch(new Request('https://bestellen.example/api/stripe/webhook',{method:'POST',headers:{'stripe-signature':`t=${t},v1=${v1}`},body:event}),env));
 assert.equal(result.status,200);
 const parsed=parse(lines);
 assert.deepEqual(parsed.map(l=>l.event),['checkout_webhook_ignored','api_request']);
 assert.equal(parsed[1].outcome,'ok');
});

test('payment configuration errors and unknown routes are logged by class, health is a known route',async()=>{
 const bad=await capture(async()=>assert.fail('no request'),()=>worker.fetch(checkout('/api/stripe/checkout',validBody),{...env,STRIPE_SECRET_KEY:'sk_live_supersecret'}));
 assert.equal(bad.result.status,503);
 assert.equal(requestLine(bad.lines).errorClass,'config_stripe_key_mode');
 const unknown=await capture(async()=>assert.fail('no request'),()=>worker.fetch(new Request(`https://bestellen.example/api/${email}`),env));
 assert.equal(requestLine(unknown.lines).route,'unknown');
 const page=await capture(async()=>assert.fail('no request'),()=>worker.fetch(new Request('https://bestellen.example/menu'),env));
 assert.equal(page.lines.length,0,'pages are served by assets without a log line');
});

test('cron jobs log one summary line with counts only',async()=>{
 const due=[{id:'row-1',dispatchToken:'tok-1'},{id:'row-2',dispatchToken:'tok-2'}];
 const sweep=await capture(async url=>String(url).endsWith('/rpc/claim_due_order_notifications_v1')?ok(due):ok({error:email},502),
  async()=>{const pending=[];await worker.scheduled({},{...env,NOTIFICATION_RETRY_ENABLED:'true'},{waitUntil:p=>pending.push(p)});return Promise.all(pending)});
 const sweepLine=parse(sweep.lines).find(l=>l.event==='cron_job'&&l.job==='notification_retry');
 assert.deepEqual({job:sweepLine.job,counts:sweepLine.counts,console:sweepLine.console},
  {job:'notification_retry',counts:{due:2,sent:0,failed:2,unreachable:0},console:'warn'});
 const stale={id:'33333333-3333-4333-8333-333333333333',orderId,tenantId,provider:'stripe',kind:'stripe_ready',amountCents:1500,currency:'EUR',
  providerAccount:'acct_1',providerReference:'cs_1',createdEpoch:1791500000,mayAbandon:false};
 const recon=await capture(async url=>{
  url=String(url);
  if(url.endsWith('/rpc/claim_checkout_reconciliation_v1'))return ok([stale,{...stale,id:'44444444-4444-4444-8444-444444444444'}]);
  if(url.startsWith('https://api.stripe.com/'))return ok({id:'cs_1',status:'open',amount_total:1500,currency:'eur',customer_details:{email},metadata:{order_id:orderId,tenant_id:tenantId}});
  if(url.endsWith('/rpc/expire_unpaid_online_orders_v1'))return ok({expired:3});
  return ok(true);
 },async()=>{const pending=[];await worker.scheduled({},{...env,RECONCILIATION_ENABLED:'true'},{waitUntil:p=>pending.push(p)});return Promise.all(pending)});
 const reconLine=parse(recon.lines).find(l=>l.event==='cron_job'&&l.job==='reconciliation');
 assert.deepEqual({job:reconLine.job,counts:reconLine.counts},{job:'reconciliation',counts:{attempts:2,provider_open:2}});
 // The expiry of unpaid online orders runs with the reconciliation and logs its count only.
 const expiryLine=parse(recon.lines).find(l=>l.event==='cron_job'&&l.job==='order_expiry');
 assert.deepEqual({outcome:expiryLine.outcome,counts:expiryLine.counts,console:expiryLine.console},{outcome:'ok',counts:{expired:3},console:'log'});
 const down=await capture(async()=>ok({message:'down'},503),
  async()=>{const pending=[];await worker.scheduled({},{...env,RECONCILIATION_ENABLED:'true'},{waitUntil:p=>pending.push(p)});return Promise.all(pending)});
 assert.deepEqual(parse(down.lines).map(l=>[l.job,l.outcome,l.errorClass,l.console]).sort(),
  [['newsletter_purge','error','db_unavailable','error'],['order_expiry','error','db_unavailable','error'],['phone_code_purge','error','db_unavailable','error'],
   ['reconciliation','error','db_unavailable','error'],['student_purge','error','db_unavailable','error'],['tracking_consent_purge','error','db_unavailable','error']]);
});
