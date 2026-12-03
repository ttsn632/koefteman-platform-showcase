// DEV-002 F-14: PayPal capture webhooks as PayPal documents them (fixtures/paypal/webhook-*.json).
// Those events carry no resource.payee, and PayPal verifies the event exactly as delivered.
// The fixtures are shaped after PayPal's published samples with synthetic IDs, not recorded from a
// sandbox account; one real sandbox event through the deployed staging stack stays a go-live check.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';
const worker=await loadWorker();
const raw=name=>readFileSync(new URL(`./fixtures/paypal/${name}.json`,import.meta.url),'utf8');

const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'mock',PAYPAL_CLIENT_ID:'client',
 PAYPAL_CLIENT_SECRET:'secret',PAYPAL_WEBHOOK_ID:'WH-ID',ASSETS:{fetch:()=>new Response('asset')}};
const headers={'paypal-auth-algo':'SHA256withRSA','paypal-cert-url':'https://api.sandbox.paypal.com/v1/notifications/certs/CERT-360caa42-fca2a594-a5cafa77',
 'paypal-transmission-id':'69cd13f0-d67a-11e5-baa3-778b53f4ae55','paypal-transmission-sig':'sig','paypal-transmission-time':'2026-10-15T09:41:23Z'};
const ok=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}});

async function deliver(body,{rpc={},verification='SUCCESS'}={}){
 const prev=globalThis.fetch,calls=[];
 // Partner-mode tenant: no attempt names a direct-mode tenant, so the platform app verifies.
 rpc={paypal_reference_tenant_v1:()=>ok(null),...rpc};
 globalThis.fetch=async(input,init={})=>{
  const url=String(input),call={url,body:init.body};calls.push(call);
  if(url.endsWith('/v1/oauth2/token'))return ok({access_token:'token'});
  if(url.endsWith('/v1/notifications/verify-webhook-signature'))return ok({verification_status:verification});
  const name=url.match(/\/rest\/v1\/rpc\/(\w+)$/)?.[1];
  if(!name||!rpc[name])throw Error('unexpected request '+url);
  call.rpc=name;call.args=JSON.parse(init.body);return rpc[name](call.args);
 };
 const logs=[],log=console.error,warn=console.warn;
 console.error=l=>logs.push(JSON.parse(l));console.warn=l=>logs.push(JSON.parse(l));
 try{
  const response=await worker.fetch(new Request('https://ordering.example/api/paypal/webhook',{method:'POST',headers,body}),env);
  return {response,calls,logs,rpcs:name=>calls.filter(c=>c.rpc===name).map(c=>c.args)};
 }finally{globalThis.fetch=prev;console.error=log;console.warn=warn}
}

test('fixture: the documented capture event has no payee but names the PayPal order',()=>{
 const event=JSON.parse(raw('webhook-capture-completed'));
 assert.equal(event.resource.payee,undefined);
 assert.equal(event.resource.supplementary_data.related_ids.order_id,'5O190127TN364715T');
 assert.match(raw('webhook-capture-completed'),/\\u20ac/,'an escape that re-serialization would rewrite');
});

test('verification sends the event byte for byte, not re-serialized',async()=>{
 const body=raw('webhook-capture-completed');
 const r=await deliver(body,{verification:'FAILURE'});
 assert.equal(r.response.status,400);
 const sent=r.calls.find(c=>c.url.endsWith('/verify-webhook-signature')).body;
 assert.ok(sent.includes(`"webhook_event":${body.trim()}}`),'raw event embedded unchanged');
 assert.notEqual(JSON.stringify(JSON.parse(body)),body.trim(),'the fixture differs from its re-serialization');
 assert.deepEqual(JSON.parse(sent),{auth_algo:headers['paypal-auth-algo'],cert_url:headers['paypal-cert-url'],
  transmission_id:headers['paypal-transmission-id'],transmission_sig:'sig',transmission_time:headers['paypal-transmission-time'],
  webhook_id:'WH-ID',webhook_event:JSON.parse(body)});
 // Before verification only the read-only lookup of which tenant's app verifies the event.
 assert.deepEqual(r.calls.filter(c=>c.rpc).map(c=>c.rpc),['paypal_reference_tenant_v1'],'no write before verification');
});

test('COMPLETED without payee: the account comes from the attempt that owns the PayPal order',async()=>{
 const r=await deliver(raw('webhook-capture-completed'),{rpc:{paypal_reference_account_v1:()=>ok('MERCHANT1SANDBOX'),apply_checkout_event_v2:()=>ok(true)}});
 assert.equal(r.response.status,200);
 assert.deepEqual(r.rpcs('paypal_reference_account_v1'),[{p_reference:'5O190127TN364715T'}]);
 assert.deepEqual(r.rpcs('apply_checkout_event_v2'),[{p_provider:'paypal',p_account:'MERCHANT1SANDBOX',
  p_event_id:'WH-7Y7254563A4550640-11V2185806837105M',p_reference:'5O190127TN364715T',p_amount_cents:1500,p_currency:'EUR',
  p_new_status:'paid',p_source:'webhook'}]);
});

test('DENIED and PENDING fixtures map to failed and pending',async()=>{
 for(const [name,status] of [['webhook-capture-denied','failed'],['webhook-capture-pending','pending']]){
  const r=await deliver(raw(name),{rpc:{paypal_reference_account_v1:()=>ok('MERCHANT1SANDBOX'),apply_checkout_event_v2:()=>ok(true)}});
  assert.equal(r.response.status,200);
  assert.equal(r.rpcs('apply_checkout_event_v2')[0].p_new_status,status,name);
 }
});

test('a payee in the event is used as sent and never replaced by the lookup',async()=>{
 const event=JSON.parse(raw('webhook-capture-completed'));event.resource.payee={merchant_id:'MERCHANT1SANDBOX',email_address:'merchant@example.invalid'};
 const r=await deliver(JSON.stringify(event),{rpc:{apply_checkout_event_v2:()=>ok(true)}});
 assert.equal(r.response.status,200);
 assert.equal(r.rpcs('paypal_reference_account_v1').length,0);
 assert.equal(r.rpcs('apply_checkout_event_v2')[0].p_account,'MERCHANT1SANDBOX');
});

test('an order no attempt owns is acknowledged as unknown_reference (no alert); a lookup failure is retryable',async()=>{
 const unknown=await deliver(raw('webhook-capture-completed'),{rpc:{paypal_reference_account_v1:()=>ok(null)}});
 assert.equal(unknown.response.status,200);
 assert.deepEqual(await unknown.response.json(),{received:true,ignored:'unknown_reference'});
 assert.deepEqual(unknown.logs.map(l=>[l.reason,l.alert,l.reference]),[['unknown_reference',false,'5O190127TN364715T']]);
 for(const lookup of[()=>ok({message:'down'},503),()=>{throw Error('network')}]){
  const failed=await deliver(raw('webhook-capture-completed'),{rpc:{paypal_reference_account_v1:lookup}});
  assert.equal(failed.response.status,503);
 }
});

test('a non-object JSON body is rejected before any PayPal call',async()=>{
 for(const body of['null','[]','"x"']){
  const r=await deliver(body);
  assert.equal(r.response.status,400);assert.equal(r.calls.length,0);
 }
});
