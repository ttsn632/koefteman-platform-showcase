// DEV-003 negative authorization tests for the koefteman-admin Worker.
// Mocked Supabase PostgREST, Stripe and PayPal; no network, no credentials.
// Each test asserts the SECURE expectation: a failing test is a reproduced gap.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadModule} from './load-module.mjs';

const worker=(await loadModule('../src/worker.ts')).default;

const TENANT_A='aaaaaaaa-0000-4000-8000-00000000000a'; // victim restaurant
const TENANT_B='bbbbbbbb-0000-4000-8000-00000000000b'; // attacker-controlled tenant
const env={PAYMENT_MODE:'test',VITE_SUPABASE_URL:'https://supabase.mock',VITE_SUPABASE_ANON_KEY:'anon-mock',SUPABASE_SERVICE_ROLE_KEY:'service-mock',
 STRIPE_SECRET_KEY:'sk_test_mock_platform',PAYPAL_CLIENT_ID:'pp-client',PAYPAL_CLIENT_SECRET:'pp-secret',
 PAYPAL_PARTNER_ID:'PARTNER',PAYPAL_PARTNER_ATTRIBUTION_ID:'BN-CODE',ASSETS:{fetch:()=>new Response('asset')}};

// Bearer tokens: JWTs the mock PostgREST understands. 'customer' is any self-registered
// Supabase user (ordering or admin sign-up) with no tenant_users row.
const USERS={'jwt-owner-a':{tenant:TENANT_A,role:'owner'},'jwt-driver-a':{tenant:TENANT_A,role:'driver'},
 'jwt-admin-a':{tenant:TENANT_A,role:'admin'},'jwt-staff-a':{tenant:TENANT_A,role:'staff'},'jwt-kitchen-a':{tenant:TENANT_A,role:'kitchen'},
 'jwt-owner-b':{tenant:TENANT_B,role:'owner'},'jwt-customer':null};
const userId=token=>`user-${token}`;
const roleOf=(actor,tenant)=>{const u=Object.entries(USERS).find(([t])=>userId(t)===actor||t===actor)?.[1];return u?.tenant===tenant?u.role:null;};

// Emulates PostgREST on the migrated schema (supabase/migrations/20261010180*_admin_authz_*.sql):
// rpc/get_tenant_access_v1 under the user JWT; tenant_integrations readable by owner/admin (RLS), never
// writable with a user JWT (grants revoked: 42501 -> 403); writes only through the service-role RPC
// save_tenant_integration_v1, which re-checks the actor role and keeps one provider account per tenant.
// Bad JWT -> 401.
function harness({integrations={},merchants={},stripeAccounts={},suspended=[]}={}){
 const calls=[];const rows=structuredClone(integrations);let accountSeq=0;const audit=[];
 const accounts=structuredClone(stripeAccounts);const idempotent={};
 for(const [key,row] of Object.entries(rows)){const [tenant]=key.split(':');if(row.external_account_id?.startsWith('acct_')&&!accounts[row.external_account_id])accounts[row.external_account_id]={metadata:{tenant_id:tenant}};}
 const fetch=async(input,init={})=>{
  const url=new URL(String(input)),method=init.method??'GET';
  calls.push({host:url.host,path:url.pathname,method,search:url.search,body:init.body,headers:init.headers});
  const ok=(v,s=200)=>new Response(JSON.stringify(v),{status:s,headers:{'content-type':'application/json'}});
  if(url.host==='supabase.mock'){
   const token=String(init.headers?.authorization??'').replace(/^Bearer /,'');
   if(url.pathname==='/rest/v1/rpc/save_tenant_integration_v1'){
    if(init.headers?.apikey!==env.SUPABASE_SERVICE_ROLE_KEY||token!==env.SUPABASE_SERVICE_ROLE_KEY)return ok({code:'42501',message:'permission denied'},403);
    const b=JSON.parse(init.body);
    if(!['owner','admin'].includes(roleOf(b.p_actor_user_id,b.p_tenant_id))||suspended.includes(b.p_tenant_id))return ok({code:'42501'},403);
    const key=`${b.p_tenant_id}:${b.p_provider}`;const prev=rows[key]??{external_account_id:null,status:'not_connected'};
    const next={...prev,external_account_id:b.p_external_account_id??prev.external_account_id,status:b.p_status,last_error:b.p_last_error,...(b.p_configuration?{configuration:b.p_configuration}:{})};
    if(next.external_account_id&&Object.entries(rows).some(([k,r])=>k!==key&&k.endsWith(':'+b.p_provider)&&r.external_account_id===next.external_account_id))return ok({code:'23505'},409);
    if(next.external_account_id!==prev.external_account_id||next.status!==prev.status)audit.push({actor:b.p_actor_user_id,source:b.p_source,tenant:b.p_tenant_id,provider:b.p_provider,from:prev.external_account_id,to:next.external_account_id,status:next.status});
    rows[key]=next;return ok({provider:b.p_provider,status:next.status,externalAccountId:next.external_account_id,connected:next.status==='connected'});
   }
   if(!(token in USERS))return ok({code:'PGRST301',message:'JWT invalid'},401);
   if(url.pathname==='/rest/v1/rpc/get_tenant_access_v1'){
    const tenant=JSON.parse(init.body).p_tenant_id;
    return ok({tenantId:tenant,userId:userId(token),role:roleOf(token,tenant),tenantActive:!suspended.includes(tenant)});
   }
   const tenant=url.searchParams.get('tenant_id')?.replace(/^eq\./,''),provider=url.searchParams.get('provider')?.replace(/^eq\./,'');
   const visible=['owner','admin'].includes(roleOf(token,tenant));const key=`${tenant}:${provider}`;
   if(method==='GET')return ok(visible&&rows[key]?[rows[key]]:[]);
   if(method==='PATCH'||method==='POST'||method==='DELETE')return ok({code:'42501',message:'permission denied for table tenant_integrations'},403);
   return ok({message:'unexpected'},500);
  }
  if(url.host==='api.stripe.com'){
   if(url.pathname==='/v1/accounts'&&method==='POST'){
    const key=init.headers?.['idempotency-key'];if(key&&idempotent[key])return ok(idempotent[key]);
    const id=`acct_new_${++accountSeq}`;accounts[id]={metadata:{tenant_id:new URLSearchParams(init.body).get('metadata[tenant_id]')}};
    const account={id,...accounts[id]};if(key)idempotent[key]=account;return ok(account);
   }
   if(url.pathname.startsWith('/v1/accounts/')){const id=url.pathname.split('/').pop();return ok({id,details_submitted:true,charges_enabled:true,payouts_enabled:true,...accounts[id]});}
   if(url.pathname==='/v1/account_links')return ok({url:'https://connect.stripe.com/setup/e/mock'});
  }
  if(url.host==='api-m.sandbox.paypal.com'){
   if(url.pathname==='/v1/oauth2/token')return ok({access_token:'pp-token'});
   if(url.pathname==='/v2/customer/partner-referrals')return ok({links:[{rel:'action_url',href:'https://www.sandbox.paypal.com/bizsignup/mock'}]});
   if(url.pathname.endsWith('/merchant-integrations')&&url.searchParams.has('tracking_id')){
    const found=Object.entries(merchants).find(([,m])=>m.tracking_id===url.searchParams.get('tracking_id'));
    return found?ok({merchant_id:found[0],tracking_id:found[1].tracking_id}):ok({name:'RESOURCE_NOT_FOUND'},404);
   }
   const m=url.pathname.match(/merchant-integrations\/(.+)$/);
   if(m){const info=merchants[decodeURIComponent(m[1])];return info?ok({merchant_id:m[1],payments_receivable:true,primary_email_confirmed:true,oauth_third_party:[{partner_client_id:'pp-client'}],...info}):ok({message:'RESOURCE_NOT_FOUND'},404);}
  }
  throw new Error(`unexpected upstream call ${method} ${url}`);
 };
 return {calls,rows,audit,fetch,upstream:host=>calls.filter(c=>c.host===host)};
}
async function call(h,path,{token,body,method='POST',env:e=env}={}){
 const prev=globalThis.fetch;globalThis.fetch=h.fetch;
 try{
  const headers={'content-type':'application/json'};if(token)headers.authorization=`Bearer ${token}`;
  const res=await worker.fetch(new Request(`https://admin.example${path}`,{method,headers,body:method==='GET'?undefined:JSON.stringify(body??{})}),e);
  return {status:res.status,body:await res.json().catch(()=>null)};
 }finally{globalThis.fetch=prev;}
}
const ROUTES=['/api/stripe/connect','/api/stripe/status','/api/paypal/connect','/api/paypal/complete','/api/paypal/status'];

// ---------- Controls that hold today ----------
test('control: every admin integration route rejects a missing bearer token before any upstream call',async()=>{
 for(const route of ROUTES){
  const h=harness();const r=await call(h,route,{body:{tenantId:TENANT_A,merchantIdInPayPal:'M'}});
  assert.equal(r.status,401,route);assert.equal(h.calls.length,0,route);
 }
});
test('control: integration routes only accept POST',async()=>{
 for(const route of ROUTES){const h=harness();const r=await call(h,route,{method:'GET'});assert.equal(r.status,405,route);assert.equal(h.calls.length,0);}
});
test('control: /api/config returns only the public Supabase URL and anon key',async()=>{
 const h=harness();const r=await call(h,'/api/config',{method:'GET'});
 assert.deepEqual(Object.keys(r.body).sort(),['supabaseAnonKey','supabaseUrl']);
 assert.ok(!JSON.stringify(r.body).includes(env.STRIPE_SECRET_KEY));assert.ok(!JSON.stringify(r.body).includes(env.PAYPAL_CLIENT_SECRET));
});
test('control: an invalid JWT on /api/stripe/connect stops at Supabase, no Stripe call',async()=>{
 const h=harness();const r=await call(h,'/api/stripe/connect',{token:'forged',body:{tenantId:TENANT_A}});
 assert.notEqual(r.status,200);assert.equal(h.upstream('api.stripe.com').length,0);
});
test('control: /api/stripe/status for a non-member is refused without Stripe call',async()=>{
 const h=harness({integrations:{[`${TENANT_A}:stripe`]:{external_account_id:'acct_victim',status:'connected'}}});
 const r=await call(h,'/api/stripe/status',{token:'jwt-customer',body:{tenantId:TENANT_A}});
 assert.equal(r.status,403);assert.notEqual(r.body.connected,true);assert.equal(h.upstream('api.stripe.com').length,0);
});

// ---------- Gaps reproduced on security/dev-002-checkout-hardening@bfc5ed7; regressions since the fix ----------
test('F-01: /api/stripe/connect refuses an authenticated non-member and makes no Stripe call',async()=>{
 const h=harness();
 const r=await call(h,'/api/stripe/connect',{token:'jwt-customer',body:{tenantId:TENANT_A}});
 const stripe=h.upstream('api.stripe.com');
 assert.ok(r.status===403,`status ${r.status}; Stripe calls: ${stripe.map(c=>c.method+' '+c.path).join(', ')}; body ${JSON.stringify(r.body)}`);
 assert.equal(stripe.length,0);
});
test('F-01: repeated /api/stripe/connect without a tenant_integrations row does not mint a new Stripe account each time',async()=>{
 const h=harness();// member, but no stripe row exists yet: PATCH matches 0 rows and still returns 204
 await call(h,'/api/stripe/connect',{token:'jwt-owner-a',body:{tenantId:TENANT_A}});
 await call(h,'/api/stripe/connect',{token:'jwt-owner-a',body:{tenantId:TENANT_A}});
 const created=h.calls.filter(c=>c.host==='api.stripe.com'&&c.path==='/v1/accounts');
 assert.ok(created.length<=1,`${created.length} Stripe connected accounts created, none persisted (rows: ${JSON.stringify(h.rows)})`);
});
test('F-02: /api/paypal/connect refuses a non-member before creating a partner referral for that tenant',async()=>{
 const h=harness();
 const r=await call(h,'/api/paypal/connect',{token:'jwt-customer',body:{tenantId:TENANT_A}});
 const referral=h.calls.find(c=>c.path==='/v2/customer/partner-referrals');
 assert.ok(!referral,`partner referral created with tracking_id=${referral&&JSON.parse(referral.body).tracking_id}; status ${r.status} ${JSON.stringify(r.body)}`);
 assert.equal(r.status,403);
});
test('F-03: /api/paypal/complete does not bind a merchant onboarded for a different tenant (tracking_id mismatch)',async()=>{
 const h=harness({integrations:{[`${TENANT_A}:paypal`]:{external_account_id:null,status:'not_connected'}},
  merchants:{ATTACKER_MERCHANT:{tracking_id:TENANT_B}}});
 // The victim owner opens https://admin…/?paypal=return&merchantIdInPayPal=ATTACKER_MERCHANT (App.tsx:18 posts it).
 const r=await call(h,'/api/paypal/complete',{token:'jwt-owner-a',body:{tenantId:TENANT_A,merchantIdInPayPal:'ATTACKER_MERCHANT'}});
 const row=h.rows[`${TENANT_A}:paypal`];
 assert.notEqual(row.external_account_id,'ATTACKER_MERCHANT',`tenant A PayPal payee is now ${row.external_account_id} (${row.status}); response ${r.status} ${JSON.stringify(r.body)}`);
});
test('F-03: integration writes require owner/admin role (driver is refused) — docs/SECURITY_INTEGRATIONS.md',async()=>{
 const h=harness({integrations:{[`${TENANT_A}:paypal`]:{external_account_id:'MERCHANT_A',status:'connected'}},
  merchants:{DRIVER_MERCHANT:{tracking_id:TENANT_A}}});
 const r=await call(h,'/api/paypal/complete',{token:'jwt-driver-a',body:{tenantId:TENANT_A,merchantIdInPayPal:'DRIVER_MERCHANT'}});
 const row=h.rows[`${TENANT_A}:paypal`];
 assert.ok(row.external_account_id==='MERCHANT_A',`driver rebound tenant A PayPal payee to ${row.external_account_id} (${row.status}); response ${r.status} ${JSON.stringify(r.body)}`);
});
test('F-04: /api/paypal/complete by a non-member is refused and does not query merchant status',async()=>{
 const h=harness({merchants:{SOME_MERCHANT:{tracking_id:TENANT_B}}});
 const r=await call(h,'/api/paypal/complete',{token:'jwt-customer',body:{tenantId:TENANT_A,merchantIdInPayPal:'SOME_MERCHANT'}});
 const lookups=h.calls.filter(c=>c.path.includes('merchant-integrations'));
 assert.ok(r.status===403,`status ${r.status} body ${JSON.stringify(r.body)}; merchant-status lookups with partner credentials: ${lookups.length}`);
 assert.equal(lookups.length,0);
});
test('F-11: provider error text is not forwarded verbatim to the browser',async()=>{
 const h=harness();const inner=h.fetch;
 h.fetch=async(input,init)=>String(input)==='https://api.stripe.com/v1/accounts'
  ?new Response(JSON.stringify({error:{message:'Invalid API Key provided: sk_test_****form'}}),{status:401}):inner(input,init);
 const r=await call(h,'/api/stripe/connect',{token:'jwt-owner-a',body:{tenantId:TENANT_A}});
 assert.ok(!JSON.stringify(r.body).includes('sk_test_'),`response ${r.status} ${JSON.stringify(r.body)}`);
});
// ---------- Admin authorization package: owner/admin only, provider-verified binding, audited writes ----------
const userWrites=h=>h.calls.filter(c=>c.host==='supabase.mock'&&c.path==='/rest/v1/tenant_integrations'&&c.method!=='GET');
const providerCalls=h=>h.calls.filter(c=>c.host!=='supabase.mock');

test('authz: staff, kitchen and driver are refused on every integration route before any provider call',async()=>{
 for(const token of ['jwt-staff-a','jwt-kitchen-a','jwt-driver-a'])for(const route of ROUTES){
  const h=harness({integrations:{[`${TENANT_A}:stripe`]:{external_account_id:'acct_a',status:'connected'},[`${TENANT_A}:paypal`]:{external_account_id:'MERCHANT_A',status:'connected'}},merchants:{MERCHANT_A:{tracking_id:TENANT_A}}});
  const r=await call(h,route,{token,body:{tenantId:TENANT_A}});
  assert.equal(r.status,403,`${token} ${route}`);assert.equal(providerCalls(h).length,0,`${token} ${route}`);assert.equal(h.audit.length,0);
 }
});
test('authz: a suspended restaurant cannot change integrations',async()=>{
 for(const route of ROUTES){
  const h=harness({suspended:[TENANT_A]});const r=await call(h,route,{token:'jwt-owner-a',body:{tenantId:TENANT_A}});
  assert.equal(r.status,403,route);assert.equal(providerCalls(h).length,0,route);
 }
});
test('authz: a malformed tenant id or an unknown source is rejected before the database is asked',async()=>{
 for(const body of [{tenantId:'not-a-uuid'},{tenantId:TENANT_A,source:'browser'}]){
  const h=harness();const r=await call(h,'/api/paypal/complete',{token:'jwt-owner-a',body});
  assert.equal(r.status,400,JSON.stringify(body));assert.equal(h.calls.length,0);
 }
});
test('authz: when the access check fails the Worker fails closed (503) without provider calls',async()=>{
 const h=harness();const inner=h.fetch;
 h.fetch=async(input,init)=>String(input).endsWith('/rpc/get_tenant_access_v1')?new Response('boom',{status:500}):inner(input,init);
 const r=await call(h,'/api/stripe/connect',{token:'jwt-owner-a',body:{tenantId:TENANT_A}});
 assert.equal(r.status,503);assert.equal(providerCalls(h).length,0);assert.ok(!JSON.stringify(r.body).includes('boom'));
});
test('authz: without the service-role key nothing is created at Stripe',async()=>{
 const h=harness();const r=await call(h,'/api/stripe/connect',{token:'jwt-owner-a',body:{tenantId:TENANT_A},env:{...env,SUPABASE_SERVICE_ROLE_KEY:''}});
 assert.equal(r.status,503);assert.equal(h.upstream('api.stripe.com').length,0);
});
test('PayPal complete: the owner binds the merchant PayPal reports for tracking_id = tenant, audited as admin_ui',async()=>{
 const h=harness({integrations:{[`${TENANT_A}:paypal`]:{external_account_id:null,status:'pending'}},merchants:{MERCHANT_A:{tracking_id:TENANT_A},ATTACKER_MERCHANT:{tracking_id:TENANT_B}}});
 const r=await call(h,'/api/paypal/complete',{token:'jwt-owner-a',body:{tenantId:TENANT_A,source:'admin_ui'}});
 assert.equal(r.status,200,JSON.stringify(r.body));assert.equal(r.body.connected,true);
 assert.equal(h.rows[`${TENANT_A}:paypal`].external_account_id,'MERCHANT_A');
 assert.deepEqual(h.audit,[{actor:'user-jwt-owner-a',source:'admin_ui',tenant:TENANT_A,provider:'paypal',from:null,to:'MERCHANT_A',status:'connected'}]);
 assert.equal(userWrites(h).length,0,'the Worker must not write tenant_integrations with the user JWT');
});
test('PayPal complete: a browser-supplied merchant id that differs from PayPal\'s record for the tenant is refused',async()=>{
 const h=harness({integrations:{[`${TENANT_A}:paypal`]:{external_account_id:'MERCHANT_A',status:'connected'}},merchants:{MERCHANT_A:{tracking_id:TENANT_A},ATTACKER_MERCHANT:{tracking_id:TENANT_B}}});
 const r=await call(h,'/api/paypal/complete',{token:'jwt-owner-a',body:{tenantId:TENANT_A,merchantIdInPayPal:'ATTACKER_MERCHANT'}});
 assert.equal(r.status,409);assert.equal(h.rows[`${TENANT_A}:paypal`].external_account_id,'MERCHANT_A');assert.equal(h.audit.length,0);
 assert.ok(!h.calls.some(c=>c.path.includes('ATTACKER_MERCHANT')),'the browser-supplied merchant is never queried with partner credentials');
});
test('PayPal complete: nothing is bound while no merchant was onboarded for this tenant',async()=>{
 const h=harness({merchants:{ATTACKER_MERCHANT:{tracking_id:TENANT_B}}});
 const r=await call(h,'/api/paypal/complete',{token:'jwt-admin-a',body:{tenantId:TENANT_A}});
 assert.equal(r.status,409);assert.equal(h.rows[`${TENANT_A}:paypal`],undefined);assert.equal(h.audit.length,0);
});
test('PayPal status: a stored merchant onboarded for another tenant stops checkout (status error) instead of syncing',async()=>{
 const h=harness({integrations:{[`${TENANT_A}:paypal`]:{external_account_id:'ATTACKER_MERCHANT',status:'connected'}},merchants:{ATTACKER_MERCHANT:{tracking_id:TENANT_B}}});
 const r=await call(h,'/api/paypal/status',{token:'jwt-owner-a',body:{tenantId:TENANT_A}});
 assert.equal(r.status,409);assert.equal(h.rows[`${TENANT_A}:paypal`].status,'error');
});
test('PayPal connect: revisiting onboarding keeps a connected payee connected',async()=>{
 const h=harness({integrations:{[`${TENANT_A}:paypal`]:{external_account_id:'MERCHANT_A',status:'connected'}}});
 const r=await call(h,'/api/paypal/connect',{token:'jwt-owner-a',body:{tenantId:TENANT_A}});
 assert.equal(r.status,200);assert.equal(h.rows[`${TENANT_A}:paypal`].status,'connected');
 const referral=JSON.parse(h.calls.find(c=>c.path==='/v2/customer/partner-referrals').body);assert.equal(referral.tracking_id,TENANT_A);
});
test('Stripe connect: a new account carries the tenant id and an idempotency key; it is bound through the service RPC',async()=>{
 const h=harness();
 const r=await call(h,'/api/stripe/connect',{token:'jwt-admin-a',body:{tenantId:TENANT_A}});
 assert.equal(r.status,200,JSON.stringify(r.body));
 const create=h.calls.find(c=>c.path==='/v1/accounts');
 assert.equal(new URLSearchParams(create.body).get('metadata[tenant_id]'),TENANT_A);assert.ok(create.headers['idempotency-key']?.includes(TENANT_A));
 assert.equal(h.rows[`${TENANT_A}:stripe`].external_account_id,'acct_new_1');assert.equal(h.audit[0].actor,'user-jwt-admin-a');
 assert.equal(userWrites(h).length,0);
});
test('Stripe connect: a stored account that was not created for this tenant is replaced, not onboarded',async()=>{
 const h=harness({integrations:{[`${TENANT_A}:stripe`]:{external_account_id:'acct_foreign',status:'pending'}},stripeAccounts:{acct_foreign:{metadata:{tenant_id:TENANT_B}}}});
 const r=await call(h,'/api/stripe/connect',{token:'jwt-owner-a',body:{tenantId:TENANT_A}});
 assert.equal(r.status,200);
 const link=h.calls.find(c=>c.path==='/v1/account_links');assert.equal(new URLSearchParams(link.body).get('account'),'acct_new_1');
 assert.equal(h.rows[`${TENANT_A}:stripe`].external_account_id,'acct_new_1');assert.equal(h.audit[0].from,'acct_foreign');
});
test('Stripe status: an account owned by another tenant is never marked connected',async()=>{
 const h=harness({integrations:{[`${TENANT_A}:stripe`]:{external_account_id:'acct_foreign',status:'pending'}},stripeAccounts:{acct_foreign:{metadata:{tenant_id:TENANT_B}}}});
 const r=await call(h,'/api/stripe/status',{token:'jwt-owner-a',body:{tenantId:TENANT_A}});
 assert.equal(r.status,409);assert.equal(h.rows[`${TENANT_A}:stripe`].status,'error');
});
test('Stripe status: the owner syncs a verified account through the service RPC',async()=>{
 const h=harness({integrations:{[`${TENANT_A}:stripe`]:{external_account_id:'acct_a',status:'pending'}}});
 const r=await call(h,'/api/stripe/status',{token:'jwt-owner-a',body:{tenantId:TENANT_A,source:'ai'}});
 assert.equal(r.status,200);assert.equal(r.body.connected,true);assert.equal(h.rows[`${TENANT_A}:stripe`].status,'connected');
 assert.equal(h.audit[0].source,'ai');assert.equal(userWrites(h).length,0);
});

