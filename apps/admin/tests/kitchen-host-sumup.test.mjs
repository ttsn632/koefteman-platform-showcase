// SumUp Solo at the Theke of the kitchen host (docs/KUECHE_SUBDOMAIN.md, docs/SUMUP.md): on kueche.koefteman.example the
// Worker answers exactly the Theke's Solo checkout routes (reader status, start, status, cancel), for a kitchen session
// in its own business only, counted per client network first; every other SumUp route (credentials, pairing, the on/off
// switch, the detailed status, the webhook) stays a 404. Mocked Supabase and SumUp; synthetic keys, no network, no payment.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const KITCHEN='https://kueche.koefteman.example';
const ADMIN='https://admin.koefteman.example';
const TENANT_A='aaaaaaaa-0000-4000-8000-00000000000a';
const TENANT_B='bbbbbbbb-0000-4000-8000-00000000000b';
const API_KEY='sup_sk_synthetic_test_value_0001';
const AFFILIATE='sup_afk_synthetic_test_value_0001';
const MERCHANT='MSYNTH01';
const READER='rdr_SYNTHETIC0000000000000001';
const IDEM='bbbbbbbb-0000-4000-8000-0000000000b1';
const CLIENT_TX='cccccccc-0000-4000-8000-0000000000c1';
const CHECKOUT_ID='dddddddd-0000-4000-8000-0000000000d1';
const CREDS={merchantCode:MERCHANT,apiKey:API_KEY,affiliateKey:AFFILIATE,affiliateAppId:'de.koefteman.admin',readerId:READER,readerName:'Theke',
 readerModel:'solo',enabled:true};
// Token -> role per business.
const ACCOUNTS={'jwt-kitchen':{id:'u-kitchen',roles:{[TENANT_A]:'kitchen'}},'jwt-owner':{id:'u-owner',roles:{[TENANT_A]:'owner'}},
 'jwt-cashier':{id:'u-cashier',roles:{[TENANT_A]:'cashier'}},'jwt-staff':{id:'u-staff',roles:{[TENANT_A]:'staff'}},
 'jwt-customer':{id:'u-customer',roles:{}}};
const THEKE_ROUTES=['/api/sumup/theke-status','/api/sumup/checkout','/api/sumup/checkout/status','/api/sumup/checkout/cancel'];
const ok=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});

function harness({creds=CREDS,checkout=null,limiter=()=>({allowed:true,retryAfterSeconds:0}),sumup={}}={}){
 const calls=[];let row=checkout;
 const env={KITCHEN_HOSTS:'kueche.koefteman.example',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',
  SUPABASE_SERVICE_ROLE_KEY:'service-mock',PAYMENT_MODE:'test',STRIPE_SECRET_KEY:'sk_test_mock',ASSETS:{fetch:async()=>new Response('asset')}};
 const fetch=async(input,init={})=>{
  const url=new URL(String(input));const headers=init.headers??{};const args=init.body?JSON.parse(init.body):{};
  const call={host:url.host,path:url.pathname,method:init.method??'GET',headers,args};calls.push(call);
  if(url.host==='supabase.mock'){
   call.rpc=url.pathname.split('/').pop();
   if(call.rpc==='get_tenant_access_v1'){
    const account=ACCOUNTS[String(headers.authorization).replace(/^Bearer /,'')];
    if(!account)return ok({code:'PGRST301'},401);
    return ok({tenantId:args.p_tenant_id,userId:account.id,role:account.roles[args.p_tenant_id]??null,tenantActive:true});
   }
   assert.equal(headers.authorization,'Bearer service-mock',`service role for ${call.rpc}`);
   if(call.rpc==='consume_rate_limit_v1'){const v=limiter(args);return v instanceof Response?v:ok(v)}
   // Every SumUp RPC is bound to the business of the session; the mock holds Solo data for TENANT_A only.
   assert.equal(args.p_tenant_id,TENANT_A,`${call.rpc} for another business`);
   if(call.rpc==='sumup_credentials_v1')return ok(creds);
   if(call.rpc==='sumup_theke_status_v1')return ok({connected:!!creds,enabled:creds?.enabled===true,readerReady:!!(creds?.readerId&&creds?.enabled),
    readerName:creds?.readerName??null,readerModel:creds?.readerModel??null});
   if(call.rpc==='sumup_claim_checkout_v1'){
    if(row&&row.idempotencyKey===args.p_idempotency_key)return ok({...row,created:false});
    row={id:'chk-1',idempotencyKey:args.p_idempotency_key,amountCents:args.p_amount_cents,currency:args.p_currency,readerId:args.p_reader_id,
     clientTransactionId:null,checkoutId:null,status:'pending',failureReason:null,created:true};
    return ok(row);
   }
   if(call.rpc==='sumup_bind_checkout_v1'){row={...row,clientTransactionId:args.p_client_transaction_id,checkoutId:args.p_checkout_id};return ok(row)}
   if(call.rpc==='sumup_checkout_by_idempotency_v1')return ok(row&&row.idempotencyKey===args.p_idempotency_key?row:null);
   if(call.rpc==='sumup_set_checkout_status_v1'){row={...row,status:args.p_status,failureReason:args.p_status==='successful'?null:args.p_failure_reason};return ok(row)}
   throw new Error('unexpected rpc '+call.rpc);
  }
  if(url.host==='api.sumup.com'){
   call.step=url.pathname.includes('/terminate')?'terminate':url.pathname.includes('/checkout/')?'getCheckout':url.pathname.endsWith('/checkout')?'checkout':'other';
   call.body=args;
   const handler=sumup[call.step]??{
    checkout:()=>ok({data:{checkout_id:CHECKOUT_ID,client_transaction_id:CLIENT_TX}}),
    getCheckout:()=>ok({data:{checkout_id:CHECKOUT_ID,client_transaction_id:CLIENT_TX,status:'pending'}}),
    terminate:()=>new Response(null,{status:204}),
   }[call.step];
   if(!handler)throw new Error('unexpected sumup '+url.pathname);
   return handler(call);
  }
  throw new Error('unexpected host '+url.host);
 };
 return {env,calls,fetch,getRow:()=>row,
  rpcs:name=>calls.filter(c=>c.rpc===name),steps:()=>calls.filter(c=>c.step).map(c=>c.step)};
}

async function send(h,path,{base=KITCHEN,token='jwt-kitchen',tenantId=TENANT_A,body={},method='POST',ip='198.51.100.7'}={}){
 const logs=[];const prev={fetch:globalThis.fetch,log:console.log,warn:console.warn,error:console.error};
 globalThis.fetch=h.fetch;console.log=console.warn=console.error=line=>logs.push(String(line));
 try{
  const headers={'content-type':'application/json','cf-connecting-ip':ip,...(token?{authorization:`Bearer ${token}`}:{})};
  const res=await worker.fetch(new Request(base+path,{method,headers,...(method==='GET'||method==='HEAD'?{}:{body:JSON.stringify({tenantId,source:'admin_ui',...body})})}),h.env);
  const text=await res.text();
  // No key leaves the Worker, neither in the answer nor in the log.
  for(const secret of [API_KEY,AFFILIATE,MERCHANT,READER])assert.ok(!text.includes(secret)&&!logs.join('\n').includes(secret),`${path} leaked a SumUp value`);
  return {status:res.status,body:text?JSON.parse(text):null,headers:res.headers,logs};
 }finally{globalThis.fetch=prev.fetch;console.log=prev.log;console.warn=prev.warn;console.error=prev.error}
}

test('kitchen host: theke-status reports whether the Solo is ready, without keys; counted per network, then the kitchen session',async()=>{
 const h=harness();
 const r=await send(h,'/api/sumup/theke-status');
 assert.equal(r.status,200);
 assert.deepEqual(r.body,{readerReady:true,enabled:true,connected:true,readerName:'Theke'});
 assert.deepEqual(h.calls.map(c=>c.rpc),['consume_rate_limit_v1','get_tenant_access_v1','get_tenant_access_v1','sumup_theke_status_v1']);
 assert.deepEqual(h.calls[0].args,{p_action:'kitchen_sumup_poll',p_client_ip:'198.51.100.7'});
 // The Cloud API switched off (or never on): not ready, so the Theke stays with "Karte bezahlt" by hand.
 for(const creds of [{...CREDS,enabled:false},null]){
  const off=harness({creds});
  assert.equal((await send(off,'/api/sumup/theke-status')).body.readerReady,false);
 }
});

test('kitchen host: a card payment goes to the Solo (start, poll, successful) without a return_url; cancel reaches SumUp',async()=>{
 let polls=0;
 const h=harness({sumup:{getCheckout:()=>ok({data:{checkout_id:CHECKOUT_ID,client_transaction_id:CLIENT_TX,status:++polls>=2?'successful':'pending'}})}});
 const started=await send(h,'/api/sumup/checkout',{body:{idempotencyKey:IDEM,amountCents:850,currency:'EUR'}});
 assert.equal(started.status,200);
 assert.deepEqual(started.body,{idempotencyKey:IDEM,status:'pending',amountCents:850,currency:'EUR',failureReason:null,bound:true});
 assert.deepEqual(h.calls[0].args,{p_action:'kitchen_sumup_start',p_client_ip:'198.51.100.7'});
 const create=h.calls.find(c=>c.step==='checkout');
 assert.equal(create.body.total_amount.value,850);
 // No webhook on this host: SumUp gets no return_url pointing at it; the status poll asks SumUp itself.
 assert.ok(!('return_url' in create.body),`return_url sent: ${create.body.return_url}`);
 assert.equal(h.rpcs('sumup_claim_checkout_v1')[0].args.p_actor_user_id,'u-kitchen');
 const pending=await send(h,'/api/sumup/checkout/status',{body:{idempotencyKey:IDEM}});
 assert.equal(pending.body.status,'pending');
 const paid=await send(h,'/api/sumup/checkout/status',{body:{idempotencyKey:IDEM}});
 assert.equal(paid.status,200);
 assert.equal(paid.body.status,'successful');
 assert.equal(h.steps().filter(s=>s==='checkout').length,1);
 // The same key again (a resume after a reload) does not put a second amount on the Solo.
 assert.equal((await send(h,'/api/sumup/checkout',{body:{idempotencyKey:IDEM,amountCents:850}})).body.status,'successful');
 assert.equal(h.steps().filter(s=>s==='checkout').length,1);
 for(const c of h.rpcs('consume_rate_limit_v1').slice(1))assert.match(c.args.p_action,/^kitchen_sumup_(start|poll)$/);

 const c=harness();
 await send(c,'/api/sumup/checkout',{body:{idempotencyKey:IDEM,amountCents:850}});
 c.calls.length=0;
 const cancelled=await send(c,'/api/sumup/checkout/cancel',{body:{idempotencyKey:IDEM}});
 assert.equal(cancelled.status,200);
 assert.equal(c.calls[0].args.p_action,'kitchen_sumup_poll');
 assert.ok(c.steps().includes('terminate'),'the Solo was not stopped');
});

test('kitchen host: the admin host keeps its return_url and counts nothing',async()=>{
 const h=harness();
 const r=await send(h,'/api/sumup/checkout',{base:ADMIN,body:{idempotencyKey:IDEM,amountCents:850}});
 assert.equal(r.status,200);
 assert.equal(h.calls.find(c=>c.step==='checkout').body.return_url,`${ADMIN}/api/sumup/webhook`);
 assert.deepEqual(h.rpcs('consume_rate_limit_v1'),[]);
});

test('kitchen host: only a kitchen session opens the Solo routes; owner, cashier, staff, customers and missing tokens are refused before SumUp',async()=>{
 for(const path of THEKE_ROUTES){
  for(const token of ['jwt-owner','jwt-cashier','jwt-staff','jwt-customer']){
   const h=harness();
   const r=await send(h,path,{token,body:{idempotencyKey:IDEM,amountCents:850}});
   assert.equal(r.status,403,`${path} ${token}`);
   assert.deepEqual(h.calls.map(c=>c.rpc),['consume_rate_limit_v1','get_tenant_access_v1'],`${path} ${token}`);
  }
  for(const token of [null,'jwt-unknown']){
   const h=harness();
   assert.equal((await send(h,path,{token,body:{idempotencyKey:IDEM,amountCents:850}})).status,401,`${path} ${token}`);
   assert.ok(!h.calls.some(c=>c.host==='api.sumup.com'||/^sumup_/.test(c.rpc??'')),`${path} ${token} reached SumUp`);
  }
 }
});

test('kitchen host: the business comes from the kitchen session; another business is refused before any SumUp data is read',async()=>{
 for(const path of THEKE_ROUTES){
  for(const tenantId of [TENANT_B,'not-a-uuid',null]){
   const h=harness();
   const r=await send(h,path,{tenantId,body:{idempotencyKey:IDEM,amountCents:850}});
   assert.ok(r.status===403||r.status===400,`${path} ${tenantId}: ${r.status}`);
   assert.ok(!h.calls.some(c=>c.host==='api.sumup.com'||/^sumup_/.test(c.rpc??'')),`${path} ${tenantId} reached SumUp data`);
  }
 }
});

test('kitchen host: too many requests from one network get 429 with the wait, before the session or SumUp is touched',async()=>{
 for(const path of THEKE_ROUTES){
  const h=harness({limiter:()=>({allowed:false,retryAfterSeconds:120})});
  const r=await send(h,path,{body:{idempotencyKey:IDEM,amountCents:850}});
  assert.equal(r.status,429,path);
  assert.equal(r.body.code,'rate_limited');
  assert.equal(r.body.retryAfterSeconds,120);
  assert.equal(r.headers.get('retry-after'),'120');
  assert.deepEqual(h.calls.map(c=>c.rpc),['consume_rate_limit_v1'],path);
  assert.equal(h.calls[0].args.p_action,path==='/api/sumup/checkout'?'kitchen_sumup_start':'kitchen_sumup_poll');
  assert.ok(!r.logs.join('\n').includes('198.51.100.7'),'client address logged');
 }
 // The limiter unreachable (or its migration missing): the Theke keeps working, as everywhere in the Worker.
 const down=harness({limiter:()=>ok({code:'22023',message:'unknown rate limit action'},400)});
 const r=await send(down,'/api/sumup/theke-status');
 assert.equal(r.status,200);
 assert.ok(r.logs.some(l=>/rate_limit_unavailable/.test(l)));
});

test('kitchen host: credentials, pairing, the on/off switch, the detailed status and the webhook stay 404, also for a kitchen session',async()=>{
 const routes=['/api/sumup/status','/api/sumup/connect','/api/sumup/disconnect','/api/sumup/pair','/api/sumup/unpair','/api/sumup/enabled',
  '/api/sumup/webhook','/api/sumup/refund','/api/sumup/checkout/refund','/api/sumup/readers','/api/sumup/theke-status/','/api/sumup/checkout/x'];
 for(const path of routes){
  for(const token of ['jwt-kitchen','jwt-owner',null]){
   const h=harness();
   const r=await send(h,path,{token,body:{merchantCode:MERCHANT,apiKey:API_KEY,affiliateKey:AFFILIATE,pairingCode:'ABCD1234',enabled:true}});
   assert.equal(r.status,404,`${path} ${token}`);
   assert.deepEqual(h.calls,[],`${path} ${token} reached ${JSON.stringify(h.calls.map(c=>c.rpc??c.path))}`);
  }
 }
 // The Theke routes exist for POST only.
 for(const path of THEKE_ROUTES)for(const method of ['GET','HEAD','PUT','DELETE']){
  const h=harness();
  assert.equal((await send(h,path,{method})).status,404,`${method} ${path}`);
  assert.deepEqual(h.calls,[],`${method} ${path}`);
 }
});
