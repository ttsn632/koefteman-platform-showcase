// Abuse protection in the ordering Worker and shop (docs/MISSBRAUCHSSCHUTZ.md): the checkout start counts against the
// limit per client address before anything else, an outage of the limiter never blocks a customer, the address is
// never logged, the cron expires unpaid online orders, and the shop shows a neutral German text for a refused order.
// The limits themselves are tested in supabase/tests/abuse_protection. Mocked Supabase; no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const load=async path=>{
 const source=readFileSync(new URL(path,import.meta.url),'utf8');
 const js=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
};
const worker=await loadWorker();
const {isOrderRateLimitedError,orderRateLimitMessage}=await load('../src/rateLimit.ts');

const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',STRIPE_SECRET_KEY:'sk_test_mock',
 PAYPAL_CLIENT_ID:'mock',PAYPAL_CLIENT_SECRET:'mock',PAYPAL_PARTNER_ATTRIBUTION_ID:'mock',ASSETS:{fetch:()=>new Response('asset')}};
const tenantId='22222222-2222-4222-8222-222222222222';
const orderId='11111111-1111-4111-8111-111111111111';
const IP='198.51.100.23';
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

// limiter: the consume_rate_limit_v1 answer (a Response, or a function throwing). The claim refuses, so an allowed
// request ends with 403 without any provider call.
async function start(path,{limiter=()=>ok({allowed:true,retryAfterSeconds:0}),ip=IP}={}){
 const rpcs=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const url=String(input);
  if(!url.startsWith('https://supabase.mock/rest/v1/rpc/'))throw new Error('unexpected request '+url);
  const name=url.slice('https://supabase.mock/rest/v1/rpc/'.length);
  rpcs.push({name,body:JSON.parse(init.body)});
  if(name==='consume_rate_limit_v1')return limiter();
  if(name==='claim_checkout_attempt_v1')return ok(null);
  throw new Error('unexpected rpc '+name);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const res=await worker.fetch(new Request(`https://bestellen.koefteman.example${path}`,{method:'POST',
   headers:{'content-type':'application/json','cf-ray':'8b1c2d3e4f5a6b7c-FRA',...(ip?{'cf-connecting-ip':ip}:{})},
   body:JSON.stringify({orderId,tenantId,checkoutToken:'a'.repeat(64)})}),env);
  return {status:res.status,retryAfter:res.headers.get('retry-after'),body:await res.json(),rpcs,logs};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}

for(const path of ['/api/stripe/checkout','/api/paypal/checkout']){
 test(`${path}: over the limit the start is refused with 429, Retry-After and a neutral German text before the claim`,async()=>{
  const r=await start(path,{limiter:()=>ok({allowed:false,retryAfterSeconds:240})});
  assert.equal(r.status,429);assert.equal(r.retryAfter,'240');
  assert.deepEqual(r.body,{error:'Zu viele Versuche in kurzer Zeit. Bitte warte ein paar Minuten und versuche es dann erneut.',code:'rate_limited',retryAfterSeconds:240});
  assert.deepEqual(r.rpcs,[{name:'consume_rate_limit_v1',body:{p_action:'checkout_start',p_client_ip:IP}}]);
  const line=JSON.parse(r.logs.find(l=>l.includes('api_request')));
  assert.equal(line.errorClass,'rate_limited');assert.equal(line.status,429);
  assert.ok(!r.logs.some(l=>l.includes(IP)),'client address logged');
 });

 test(`${path}: within the limit the request goes on to the claim`,async()=>{
  const r=await start(path);
  assert.equal(r.status,403);
  assert.deepEqual(r.rpcs.map(c=>c.name),['consume_rate_limit_v1','claim_checkout_attempt_v1']);
 });

 test(`${path}: without a client address or with the limiter down the customer is not blocked`,async()=>{
  const none=await start(path,{ip:null});
  assert.deepEqual(none.rpcs.map(c=>c.name),['claim_checkout_attempt_v1']);
  for(const limiter of [()=>ok({message:'down'},503),()=>{throw new TypeError('network down')},()=>ok(null),()=>ok({allowed:'no'})]){
   const r=await start(path,{limiter});
   assert.equal(r.status,403);
   assert.deepEqual(r.rpcs.map(c=>c.name),['consume_rate_limit_v1','claim_checkout_attempt_v1']);
   assert.ok(!r.logs.some(l=>l.includes(IP)),'client address logged');
  }
 });
}

test('a refused start without a usable wait still tells the browser when to retry',async()=>{
 const r=await start('/api/stripe/checkout',{limiter:()=>ok({allowed:false,retryAfterSeconds:'soon'})});
 assert.equal(r.status,429);assert.equal(r.retryAfter,'60');assert.equal(r.body.retryAfterSeconds,60);
});

// Cron: the expiry runs with the reconciliation (RECONCILIATION_ENABLED and a valid payment configuration).
async function cron(flags,expiry=()=>ok({expired:2})){
 const rpcs=[],logs=[];const original=globalThis.fetch,log=console.log,warn=console.warn,error=console.error;
 globalThis.fetch=async(input,init={})=>{
  const name=String(input).split('/rpc/')[1];
  rpcs.push({name,body:JSON.parse(init.body)});
  if(name==='claim_checkout_reconciliation_v1')return ok([]);
  if(name==='expire_unpaid_online_orders_v1')return expiry();
  throw new Error('unexpected request '+input);
 };
 console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const pending=[];await worker.scheduled({},{...env,...flags},{waitUntil:p=>pending.push(p)});await Promise.all(pending);
  return {rpcs,lines:logs.map(l=>JSON.parse(l)).filter(l=>l.job==='order_expiry')};
 }finally{globalThis.fetch=original;console.log=log;console.warn=warn;console.error=error;}
}

test('the cron expires unpaid online orders with the reconciliation and logs the count only',async()=>{
 const r=await cron({RECONCILIATION_ENABLED:'true'});
 assert.deepEqual(r.rpcs.find(c=>c.name==='expire_unpaid_online_orders_v1').body,{p_limit:200});
 assert.deepEqual(r.lines,[{event:'cron_job',level:'info',job:'order_expiry',outcome:'ok',counts:{expired:2}}]);
 for(const expiry of [()=>ok({message:'down'},503),()=>{throw new TypeError('network down')},()=>ok(true)]){
  const down=await cron({RECONCILIATION_ENABLED:'true'},expiry);
  assert.deepEqual(down.lines,[{event:'cron_job',level:'error',job:'order_expiry',outcome:'error',errorClass:'db_unavailable'}]);
 }
 for(const flags of [{},{RECONCILIATION_ENABLED:'false'},{RECONCILIATION_ENABLED:'true',PAYMENT_MODE:'live'}]){
  const off=await cron(flags);
  assert.ok(!off.rpcs.some(c=>c.name==='expire_unpaid_online_orders_v1'),JSON.stringify(flags));
 }
});

test('shop: a refused order is recognised by its code and explained without naming a limit',()=>{
 assert.equal(isOrderRateLimitedError({code:'rate_limited',message:'too many orders',hint:'rate_limited'}),true);
 assert.equal(isOrderRateLimitedError({hint:'rate_limited'}),true);
 for(const other of [null,undefined,'rate_limited',{code:'22023',message:'payment method not available: stripe'},{code:'PT429'}])
  assert.equal(isOrderRateLimitedError(other),false,JSON.stringify(other));
 const base='Von diesem Anschluss kamen gerade sehr viele Bestellungen. Bitte versuche es ';
 assert.equal(orderRateLimitMessage({code:'rate_limited',retryAfterSeconds:45}),base+'in einer Minute erneut.');
 assert.equal(orderRateLimitMessage({code:'rate_limited',retryAfterSeconds:301}),base+'in etwa 6 Minuten erneut.');
 assert.equal(orderRateLimitMessage({code:'rate_limited',retryAfterSeconds:40000}),base+'später erneut.');
 assert.equal(orderRateLimitMessage({code:'rate_limited'}),base+'später erneut.');
});

test('shop: the checkout maps the refused order before the generic error',()=>{
 const source=readFileSync(new URL('../src/CheckoutFlow.tsx',import.meta.url),'utf8');
 const limited=source.indexOf('isOrderRateLimitedError(rpcError)'),generic=source.indexOf("if(rpcError||!data)");
 assert.ok(limited>0&&limited<generic,'rate-limit branch missing or after the generic error');
});
