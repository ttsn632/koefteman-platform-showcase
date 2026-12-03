// Checkout payment methods: only methods the tenant has connected and the Worker can start are offered.
// Mocked Supabase client, fetch and Worker env (no network).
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
const {loadPaymentAvailability,selectablePaymentMethods,effectivePaymentMethod,cashLocked,isPaymentMethodUnavailableError,isCashRequiresAccountError,CASH_ONLY}=await load('../src/paymentMethods.ts');
const worker=await loadWorker();
const tenantId='33333333-3333-4333-8333-333333333333';

function client(response){
 const calls=[];
 return {calls,rpc:async(name,args)=>{calls.push({name,args});if(response instanceof Error)throw response;return response}};
}
function server(body,{ok=true}={}){
 const calls=[];
 const fetchImpl=async url=>{calls.push(url);if(body instanceof Error)throw body;return {ok,json:async()=>body}};
 return {calls,fetchImpl};
}
const tenantData=(over={})=>({data:{cash:true,stripe:true,paypal:false,...over},error:null});

test('Stripe connected and PayPal not: only Stripe and cash are offered',async()=>{
 const supabase=client(tenantData()),api=server({stripe:true,paypal:true});
 const availability=await loadPaymentAvailability(supabase,tenantId,api.fetchImpl);
 assert.deepEqual(availability,{stripe:true,paypal:false,cash:true});
 assert.deepEqual(supabase.calls,[{name:'get_checkout_payment_methods_v1',args:{p_tenant_id:tenantId}}]);
 assert.deepEqual(api.calls,[`/api/payment-methods?tenant=${tenantId}`]);
});
test('a provider the Worker cannot start is hidden even when the tenant connected it',async()=>{
 const availability=await loadPaymentAvailability(client(tenantData({paypal:true})),tenantId,server({stripe:true,paypal:false}).fetchImpl);
 assert.deepEqual(availability,{stripe:true,paypal:false,cash:true});
});
test('unknown tenant data offers cash only',async()=>{
 for(const response of [{data:null,error:{message:'missing'}},{data:null,error:null},new Error('offline')])
  assert.deepEqual(await loadPaymentAvailability(client(response),tenantId,server({stripe:true,paypal:true}).fetchImpl),CASH_ONLY);
});
test('unknown Worker readiness offers no online method',async()=>{
 for(const api of [server(null,{ok:false}),server(new Error('offline')),server('<!doctype html>')])
  assert.deepEqual(await loadPaymentAvailability(client(tenantData({paypal:true})),tenantId,api.fetchImpl),CASH_ONLY);
});
test('only literal true counts as available',async()=>{
 const availability=await loadPaymentAvailability(client({data:{cash:'true',stripe:1,paypal:true},error:null}),tenantId,server({stripe:true,paypal:'yes'}).fetchImpl);
 assert.deepEqual(availability,{stripe:false,paypal:false,cash:false});
});

const pickup={orderType:'pickup',signedIn:true},guestPickup={orderType:'pickup',signedIn:false},guestDelivery={orderType:'delivery',signedIn:false},accountDelivery={orderType:'delivery',signedIn:true};
test('cash is only for registered customers: guests get no cash for pickup or delivery',()=>{
 assert.equal(cashLocked(pickup),false,'registered pickup keeps cash');assert.equal(cashLocked(accountDelivery),false);
 assert.equal(cashLocked(guestPickup),true,'guest pickup');assert.equal(cashLocked(guestDelivery),true,'guest delivery');
 const all={stripe:true,paypal:true,cash:true};
 assert.deepEqual(selectablePaymentMethods(all,pickup),['stripe','paypal','cash']);
 assert.deepEqual(selectablePaymentMethods(all,accountDelivery),['stripe','paypal','cash']);
 assert.deepEqual(selectablePaymentMethods(all,guestPickup),['stripe','paypal']);
 assert.deepEqual(selectablePaymentMethods(all,guestDelivery),['stripe','paypal']);
});
test('a guest whose cash choice is locked falls back to an online method, or has none',()=>{
 assert.equal(effectivePaymentMethod('cash',selectablePaymentMethods({stripe:true,paypal:false,cash:true},guestPickup)),'stripe');
 assert.equal(effectivePaymentMethod('cash',selectablePaymentMethods(CASH_ONLY,guestPickup)),null);
 assert.equal(effectivePaymentMethod('cash',selectablePaymentMethods(CASH_ONLY,pickup)),'cash','registered pickup keeps cash');
});
test('the order RPC refusal for guest cash is recognised',()=>{
 assert.equal(isCashRequiresAccountError({code:'22023',message:'Cash payment requires a customer account',hint:'cash_requires_account'}),true);
 assert.equal(isCashRequiresAccountError({code:'22023',message:'payment method not available: paypal'}),false);
 assert.equal(isCashRequiresAccountError({code:'P0001',hint:'cash_requires_account'}),false);
 assert.equal(isCashRequiresAccountError(null),false);
});
test('default is the first usable method: Stripe, then PayPal, then cash',()=>{
 assert.equal(effectivePaymentMethod(null,selectablePaymentMethods({stripe:true,paypal:true,cash:true},pickup)),'stripe');
 assert.equal(effectivePaymentMethod(null,selectablePaymentMethods({stripe:false,paypal:true,cash:true},pickup)),'paypal');
 assert.equal(effectivePaymentMethod(null,selectablePaymentMethods(CASH_ONLY,pickup)),'cash');
});
test('a choice that becomes unavailable falls back to a usable method',()=>{
 const stripeOnly={stripe:true,paypal:false,cash:true};
 assert.equal(effectivePaymentMethod('paypal',selectablePaymentMethods(stripeOnly,pickup)),'stripe');
 assert.equal(effectivePaymentMethod('cash',selectablePaymentMethods(stripeOnly,guestDelivery)),'stripe','switching to delivery as a guest leaves cash');
 assert.equal(effectivePaymentMethod('cash',selectablePaymentMethods(stripeOnly,pickup)),'cash','a usable choice is kept');
});
test('guest delivery without an online provider has no usable method',()=>{
 assert.equal(effectivePaymentMethod('cash',selectablePaymentMethods(CASH_ONLY,guestDelivery)),null);
});
test('the order RPC refusal for an unconnected provider is recognised',()=>{
 assert.equal(isPaymentMethodUnavailableError({code:'22023',message:'payment method not available: paypal'}),true);
 assert.equal(isPaymentMethodUnavailableError({code:'22023',message:'allergen information missing: Ayran'}),false);
 assert.equal(isPaymentMethodUnavailableError({code:'P0001',message:'payment method not available: paypal'}),false);
 assert.equal(isPaymentMethodUnavailableError(null),false);
});

const env={SUPABASE_URL:'https://supabase.mock',SUPABASE_ANON_KEY:'anon',SUPABASE_SERVICE_ROLE_KEY:'service-secret',PAYMENT_MODE:'test',
 STRIPE_SECRET_KEY:'sk_test_secret',STRIPE_WEBHOOK_SECRET:'whsec_secret',PAYPAL_CLIENT_ID:'client',PAYPAL_CLIENT_SECRET:'paypal-secret',
 PAYPAL_WEBHOOK_ID:'webhook',PAYPAL_PARTNER_ID:'partner',PAYPAL_PARTNER_ATTRIBUTION_ID:'bn',ASSETS:{fetch:()=>new Response('asset')}};
const readiness=async over=>{
 const response=await worker.fetch(new Request('https://bestellen.example/api/payment-methods'),{...env,...over});
 assert.equal(response.status,200);
 return response.json();
};
test('Worker reports both providers when fully configured, as booleans only',async()=>{
 const body=await readiness({});
 assert.deepEqual(body,{stripe:true,paypal:true});
});
test('Worker reports PayPal off when its credentials or partner attribution are missing',async()=>{
 for(const key of ['PAYPAL_CLIENT_ID','PAYPAL_CLIENT_SECRET','PAYPAL_PARTNER_ATTRIBUTION_ID'])
  assert.deepEqual(await readiness({[key]:''}),{stripe:true,paypal:false},key);
});
test('Worker reports Stripe off without a key and both off with a broken payment mode',async()=>{
 assert.deepEqual(await readiness({STRIPE_SECRET_KEY:''}),{stripe:false,paypal:true});
 assert.deepEqual(await readiness({PAYMENT_MODE:undefined}),{stripe:false,paypal:false});
 assert.deepEqual(await readiness({PAYMENT_MODE:'live'}),{stripe:false,paypal:false},'test key in live mode');
});

// PayPal direct mode: the tenant's own PayPal app makes PayPal available without any platform PayPal secret, but
// only for the environment PAYMENT_MODE selects. The check asks paypal_direct_ready_v1, which never reads the secret.
// `saved` is the environment the tenant's direct-mode credentials were saved for, null for a partner tenant.
async function tenantReadiness(over,saved){
 const prev=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,init)=>{const args=JSON.parse(init.body);calls.push([String(url),args]);
  if(saved instanceof Error)throw saved;
  return new Response(JSON.stringify(saved===null?null:args.p_environment===saved),{status:200,headers:{'content-type':'application/json'}})};
 try{
  const response=await worker.fetch(new Request(`https://bestellen.example/api/payment-methods?tenant=${tenantId}`),{...env,...over});
  return {body:await response.json(),calls};
 }finally{globalThis.fetch=prev}
}
const noPlatformPayPal={PAYPAL_CLIENT_ID:'',PAYPAL_CLIENT_SECRET:'',PAYPAL_WEBHOOK_ID:'',PAYPAL_PARTNER_ID:'',PAYPAL_PARTNER_ATTRIBUTION_ID:''};
test('direct mode: a tenant with its own PayPal credentials gets PayPal without platform PayPal secrets',async()=>{
 const {body,calls}=await tenantReadiness(noPlatformPayPal,'sandbox');
 assert.deepEqual(body,{stripe:true,paypal:true});
 assert.deepEqual(calls,[['https://supabase.mock/rest/v1/rpc/paypal_direct_ready_v1',{p_tenant_id:tenantId,p_environment:'sandbox'}]],'no credential lookup');
 const live=await tenantReadiness({...env,PAYMENT_MODE:'live',STRIPE_SECRET_KEY:'sk_live_x',...noPlatformPayPal},'live');
 assert.deepEqual(live.body,{stripe:true,paypal:true});
 assert.equal(live.calls[0][1].p_environment,'live');
});
test('direct mode: credentials verified for the other environment, a failed lookup or none at all hide PayPal',async()=>{
 assert.deepEqual((await tenantReadiness(noPlatformPayPal,'live')).body,{stripe:true,paypal:false},'live credentials in test mode');
 assert.deepEqual((await tenantReadiness({...env,PAYMENT_MODE:'live',STRIPE_SECRET_KEY:'sk_live_x'},'sandbox')).body,{stripe:true,paypal:false},'sandbox credentials in live mode');
 assert.deepEqual((await tenantReadiness({},'live')).body,{stripe:true,paypal:false},'never falls back to the platform app');
 assert.deepEqual((await tenantReadiness(noPlatformPayPal,new Error('offline'))).body,{stripe:true,paypal:false},'lookup failed');
 assert.deepEqual((await tenantReadiness(noPlatformPayPal,null)).body,{stripe:true,paypal:false},'partner tenant without platform app');
 assert.deepEqual((await tenantReadiness({},null)).body,{stripe:true,paypal:true},'partner tenant with platform app');
});

