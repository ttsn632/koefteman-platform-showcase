// DEV-017: /api/health of the ordering Worker (mocked Supabase, no network).
// Public answer: {status} only. With x-health-token = HEALTH_TOKEN: which configuration is present
// (booleans, never values) and the job heartbeats. Degraded (503) when the database is unreachable or a
// switched-on job is silent, so an external uptime check also catches a dead alert cron.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const worker=await loadWorker();

const HEALTH_TOKEN='health-token-0123456789abcdef';
const env={PAYMENT_MODE:'test',SUPABASE_URL:'https://supabase.mock',SUPABASE_SERVICE_ROLE_KEY:'service-secret-mock',
 STRIPE_SECRET_KEY:'sk_test_supersecret',STRIPE_WEBHOOK_SECRET:'whsec_supersecret',RESEND_API_KEY:'re_supersecret',HEALTH_TOKEN,
 ASSETS:{fetch:()=>new Response('asset')}};
const ok=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const ago=minutes=>new Date(Date.now()-minutes*60000).toISOString();
const status=(over={})=>({jobStaleMinutes:20,alertRecipientsConfigured:true,opsAlertsLastRunAt:ago(3),opsAlertsMailFailed:0,
 notificationSweeperLastRunAt:ago(4),lastReconciledAt:ago(30),...over});

async function check({reply=()=>ok(status()),over={},headers={}}={}){
 const previous={fetch:globalThis.fetch,log:console.log,warn:console.warn,error:console.error},calls=[];
 globalThis.fetch=async(url,init={})=>{calls.push({url:String(url),init});return reply(String(url))};
 console.log=console.warn=console.error=()=>{};
 try{
  const response=await worker.fetch(new Request('https://bestellen.example/api/health',{headers}),{...env,...over});
  return {response,body:await response.json(),calls};
 }finally{Object.assign(globalThis,{fetch:previous.fetch});Object.assign(console,{log:previous.log,warn:previous.warn,error:previous.error})}
}

test('healthy: 200 {status:ok}, no-store, one database call and no provider call',async()=>{
 const {response,body,calls}=await check();
 assert.equal(response.status,200);
 assert.deepEqual(body,{status:'ok'});
 assert.equal(response.headers.get('cache-control'),'no-store');
 assert.deepEqual(calls.map(c=>c.url),['https://supabase.mock/rest/v1/rpc/ops_status_v1']);
 assert.ok(calls[0].init.signal,'database probe has a timeout');
});

test('database down, unreachable or not configured: 503 degraded',async()=>{
 for(const reply of [()=>ok({message:'down'},500),()=>{throw new TypeError('fetch failed')}]){
  const {response,body}=await check({reply});
  assert.equal(response.status,503);assert.deepEqual(body,{status:'degraded'});
 }
 const {response,calls}=await check({over:{SUPABASE_SERVICE_ROLE_KEY:undefined}});
 assert.equal(response.status,503);assert.equal(calls.length,0);
});

test('a switched-on job that went silent degrades; a switched-off one does not',async()=>{
 const silent=status({opsAlertsLastRunAt:ago(45),notificationSweeperLastRunAt:null});
 assert.equal((await check({reply:()=>ok(silent)})).response.status,200,'jobs off: heartbeats are not checked');
 assert.equal((await check({reply:()=>ok(silent),over:{OPS_ALERTS_ENABLED:'true'}})).response.status,503);
 assert.equal((await check({reply:()=>ok(silent),over:{NOTIFICATION_RETRY_ENABLED:'true'}})).response.status,503);
 const on={OPS_ALERTS_ENABLED:'true',NOTIFICATION_RETRY_ENABLED:'true'};
 assert.equal((await check({over:on})).response.status,200);
 // The watcher must be able to mail: recipients configured, Resend key present, last run sent its mails.
 assert.equal((await check({over:on,reply:()=>ok(status({alertRecipientsConfigured:false}))})).response.status,503);
 assert.equal((await check({over:{...on,RESEND_API_KEY:undefined}})).response.status,503);
 assert.equal((await check({over:on,reply:()=>ok(status({opsAlertsMailFailed:1}))})).response.status,503);
});

test('detail only with the right token; it holds booleans and timestamps, never a secret value',async()=>{
 for(const headers of [{},{'x-health-token':'wrong'},{'x-health-token':HEALTH_TOKEN.slice(0,-1)}]){
  assert.deepEqual((await check({headers})).body,{status:'ok'});
 }
 // A short HEALTH_TOKEN never enables detail.
 assert.deepEqual((await check({headers:{'x-health-token':'short'},over:{HEALTH_TOKEN:'short'}})).body,{status:'ok'});
 const {body}=await check({headers:{'x-health-token':HEALTH_TOKEN},over:{RECONCILIATION_ENABLED:'true',OPS_ALERTS_ENABLED:'true'}});
 assert.equal(body.status,'ok');
 assert.deepEqual(body.checks,{supabaseConfig:true,database:true,paymentConfig:true,paymentMode:'test',stripe:true,stripeWebhook:true,
  paypal:false,paypalWebhook:false,resend:true,addressLookup:false,phoneVerification:false});
 assert.equal(body.jobs.opsAlerts.enabled,true);assert.equal(body.jobs.opsAlerts.ok,true);assert.equal(body.jobs.opsAlerts.recipientsConfigured,true);
 assert.equal(body.jobs.reconciliation.enabled,true);assert.equal(body.jobs.notificationRetry.enabled,false);
 const text=JSON.stringify(body);
 for(const secret of ['supersecret','service-secret-mock',HEALTH_TOKEN,'supabase.mock'])assert.ok(!text.includes(secret),`detail leaks ${secret}`);
});

test('only GET and HEAD',async()=>{
 const previous=console.warn;console.warn=()=>{};
 try{
  const response=await worker.fetch(new Request('https://bestellen.example/api/health',{method:'POST'}),env);
  assert.equal(response.status,405);
 }finally{console.warn=previous}
});
