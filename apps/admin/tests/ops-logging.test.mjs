// DEV-017: structured, PII-free logs of the admin Worker (mocked Supabase, Stripe and PayPal, no network).
// One api_request line per request; provider and database failures are logged as a code, never as the
// body (which can hold e-mail addresses, names or PostgREST detail text).
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT='aaaaaaaa-0000-4000-8000-00000000000a',email='owner.person@example.com';
const env={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-secret-mock',
 STRIPE_SECRET_KEY:'sk_test_supersecret',PAYPAL_CLIENT_ID:'pp-client',PAYPAL_CLIENT_SECRET:'pp-secret',PAYPAL_PARTNER_ID:'PARTNER',
 PAYPAL_PARTNER_ATTRIBUTION_ID:'BN',ASSETS:{fetch:()=>new Response('asset')}};
const ok=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const FORBIDDEN=[email,'jwt-owner','sk_test_supersecret','service-secret-mock','pp-secret','@','Bearer'];

async function call(path,handler,body={tenantId:TENANT,source:'admin_ui'}){
 const previous={fetch:globalThis.fetch,log:console.log,warn:console.warn,error:console.error},lines=[];
 globalThis.fetch=async(url,init={})=>handler(new URL(String(url)),init);
 for(const level of ['log','warn','error'])console[level]=(...args)=>lines.push({level,raw:args.map(String).join(' ')});
 try{
  const response=await worker.fetch(new Request(`https://admin.example${path}`,{method:'POST',
   headers:{authorization:'Bearer jwt-owner','content-type':'application/json','cf-ray':'7a1b-FRA'},body:JSON.stringify(body)}),env);
  for(const line of lines)for(const value of FORBIDDEN)assert.ok(!line.raw.includes(value),`log line leaks ${value}: ${line.raw}`);
  return {response,lines:lines.map(l=>({console:l.level,...JSON.parse(l.raw)}))};
 }finally{Object.assign(globalThis,{fetch:previous.fetch});Object.assign(console,{log:previous.log,warn:previous.warn,error:previous.error})}
}
const owner=(url)=>url.pathname==='/rest/v1/rpc/get_tenant_access_v1'?ok({tenantId:TENANT,userId:'user-1',role:'owner',tenantActive:true}):null;

test('a Stripe error body is reduced to its code; one error line with tenant and request id',async()=>{
 const {response,lines}=await call('/api/stripe/connect',url=>owner(url)
  ??(url.pathname==='/rest/v1/tenant_integrations'?ok([]):null)
  ??(url.host==='api.stripe.com'?ok({error:{code:'email_invalid',type:'invalid_request_error',message:`Invalid email: ${email}`}},400):assert.fail('unexpected '+url)));
 assert.equal(response.status,502);
 assert.deepEqual(await response.json(),{error:'Stripe-Konto konnte nicht erstellt werden.'});
 assert.equal(lines.length,1);
 const [line]=lines;
 assert.deepEqual({...line,ms:0},{console:'error',event:'api_request',level:'error',requestId:'7a1b-FRA',route:'/api/stripe/connect',method:'POST',
  status:502,outcome:'server_error',errorClass:'upstream_error',reason:'email_invalid',tenantId:TENANT,ms:0});
});

test('a database error body is never logged; its PostgREST code is',async()=>{
 const {response,lines}=await call('/api/stripe/status',url=>owner(url)
  ??(url.pathname==='/rest/v1/tenant_integrations'?ok({code:'42P01',message:'relation missing',details:`owner ${email}`},500):assert.fail('unexpected '+url)));
 assert.equal(response.status,503);
 assert.deepEqual([lines.length,lines[0].errorClass,lines[0].reason],[1,'upstream_error','42P01']);
});

test('an unsafe provider code and a thrown network error are logged by class only',async()=>{
 const odd=await call('/api/stripe/connect',url=>owner(url)??(url.pathname==='/rest/v1/tenant_integrations'?ok([]):ok({error:{code:email}},400)));
 assert.equal(odd.lines[0].reason,'[redacted]');
 const thrown=await call('/api/paypal/connect',url=>{
  if(owner(url))return owner(url);
  if(url.pathname==='/rest/v1/tenant_integrations')return ok([]);
  throw new TypeError(`connect to ${email} failed`);
 });
 assert.equal(thrown.response.status,502);
 assert.deepEqual([thrown.lines[0].errorClass,thrown.lines[0].reason],['upstream_error','TypeError']);
});

test('refusals are classified and carry no tenant until the tenant id is valid',async()=>{
 const kitchen=await call('/api/stripe/connect',url=>url.pathname==='/rest/v1/rpc/get_tenant_access_v1'
  ?ok({tenantId:TENANT,userId:'user-2',role:'kitchen',tenantActive:true}):assert.fail('unexpected '+url));
 assert.deepEqual([kitchen.response.status,kitchen.lines[0].console,kitchen.lines[0].errorClass,kitchen.lines[0].tenantId],[403,'warn','forbidden',TENANT]);
 const invalid=await call('/api/stripe/connect',()=>assert.fail('no request'),{tenantId:email});
 assert.deepEqual([invalid.response.status,invalid.lines[0].errorClass,invalid.lines[0].tenantId],[400,'invalid_input',undefined]);
});

test('an exception becomes a logged 503; pages are not logged',async()=>{
 const previous={log:console.log,warn:console.warn,error:console.error},lines=[];
 for(const level of ['log','warn','error'])console[level]=line=>lines.push({level,...JSON.parse(line)});
 try{
  const broken={...env,ASSETS:{fetch:()=>{throw new TypeError('asset binding failed')}}};
  const response=await worker.fetch(new Request('https://admin.example/api/unknown'),broken);
  assert.equal(response.status,503);
  assert.deepEqual(lines.map(l=>[l.level,l.route,l.errorClass,l.errorName]),[['error','unknown','exception','TypeError']]);
  lines.length=0;
  await worker.fetch(new Request('https://admin.example/orders'),env);
  assert.equal(lines.length,0);
 }finally{Object.assign(console,previous)}
});
