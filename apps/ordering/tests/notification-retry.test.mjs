// D1: the scheduled outbox sweeper re-dispatches due order e-mails (mocked Supabase, no live traffic).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {loadWorker} from './load-worker.mjs';

const worker=await loadWorker();
const env={SUPABASE_URL:'https://supabase.mock/',SUPABASE_SERVICE_ROLE_KEY:'mock-service',NOTIFICATION_RETRY_ENABLED:'true',
 ASSETS:{fetch:()=>new Response('not found',{status:404})}};
const ok=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

// Every cron run also purges expired SMS codes (phone-verification.test.mjs), unconfirmed newsletter addresses
// (newsletter.test.mjs), old tracking consent logs (consent.test.mjs) and student data past its date; those calls and their counts are left out.
async function sweep(handler,over={}){
 const previous=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,init={})=>{
  if(String(url).endsWith('/rpc/purge_phone_verification_codes_v1'))return ok({deleted:0});
  if(String(url).endsWith('/rpc/purge_newsletter_v1'))return ok({subscribers:0,accessEvents:0});
  if(String(url).endsWith('/rpc/purge_tracking_consent_v1'))return ok({events:0});
  if(String(url).endsWith('/rpc/purge_student_data_v1'))return ok({statuses:0,raffleEntries:0});
  calls.push({url:String(url),init,body:init.body?JSON.parse(init.body):null});return handler(String(url),init)};
 try{
  const pending=[];
  await worker.scheduled({},{...env,...over},{waitUntil:p=>pending.push(p)});
  const results=(await Promise.all(pending)).slice(0,-4);
  return {calls,results};
 }finally{globalThis.fetch=previous}
}

test('sweeper dispatches every due row to the notification function with its dispatch token',async()=>{
 const due=[{id:'row-1',dispatchToken:'tok-1'},{id:'row-2',dispatchToken:'tok-2'}];
 const {calls,results}=await sweep(url=>url.endsWith('/rpc/claim_due_order_notifications_v1')?ok(due):ok({sent:true}));
 assert.equal(calls[0].url,'https://supabase.mock/rest/v1/rpc/claim_due_order_notifications_v1');
 assert.deepEqual(calls[0].body,{p_limit:25});
 assert.equal(calls[0].init.headers.authorization,'Bearer mock-service');
 const dispatches=calls.slice(1);
 assert.deepEqual(dispatches.map(c=>c.url),Array(2).fill('https://supabase.mock/functions/v1/order-notifications'));
 assert.deepEqual(dispatches.map(c=>c.body),[{outbox_id:'row-1',dispatch_token:'tok-1'},{outbox_id:'row-2',dispatch_token:'tok-2'}]);
 assert.ok(dispatches.every(c=>c.init.method==='POST'&&c.init.headers.authorization==='Bearer mock-service'));
 assert.deepEqual(results,[[{id:'row-1',status:200},{id:'row-2',status:200}]]);
});

test('a failing dispatch does not stop the run; the database backoff decides the next try',async()=>{
 const due=[{id:'row-1',dispatchToken:'tok-1'},{id:'row-2',dispatchToken:'tok-2'},{id:'row-3',dispatchToken:'tok-3'}];
 let n=0;
 const {calls,results}=await sweep(url=>{
  if(url.endsWith('/rpc/claim_due_order_notifications_v1'))return ok(due);
  n++;if(n===1)throw new TypeError('network down');if(n===2)return ok({error:'Email delivery failed'},502);return ok({sent:true});
 });
 assert.equal(calls.length,4);
 assert.deepEqual(results,[[{id:'row-1',status:0},{id:'row-2',status:502},{id:'row-3',status:200}]]);
 assert.ok(!calls.some(c=>c.url.includes('record_order_notification_result')),'the worker never records results itself');
});

test('claim outage or malformed claim dispatches nothing',async()=>{
 for(const reply of [()=>ok({message:'down'},503),()=>ok({not:'an array'}),()=>{throw new TypeError('offline')}]){
  const {calls,results}=await sweep(url=>url.includes('/rpc/')?reply():assert.fail('no dispatch expected'));
  assert.equal(calls.length,1);
  assert.deepEqual(results,[[]]);
 }
});

test('sweeper is disabled unless NOTIFICATION_RETRY_ENABLED is true, independent of reconciliation',async()=>{
 const previous=globalThis.fetch;let calls=0;const pending=[];
 globalThis.fetch=async url=>{if(/\/rpc\/(purge_phone_verification_codes_v1|purge_newsletter_v1|purge_tracking_consent_v1|purge_student_data_v1)$/.test(String(url)))return ok({deleted:0,subscribers:0,accessEvents:0,events:0,statuses:0,raffleEntries:0});calls++;throw new Error('No request expected')};
 try{
  for(const value of [undefined,'false','1','TRUE'])
   await worker.scheduled({},{...env,NOTIFICATION_RETRY_ENABLED:value,RECONCILIATION_ENABLED:undefined},{waitUntil:p=>pending.push(p)});
  const answer={deleted:0,subscribers:0,accessEvents:0,events:0,statuses:0,raffleEntries:0},purged=[0,answer,answer,answer];
  assert.deepEqual(await Promise.all(pending),[...purged,...purged,...purged,...purged],'only the purges of SMS codes, newsletter addresses, consent logs and student data run');assert.equal(calls,0);
 }finally{globalThis.fetch=previous}
 const {calls:only}=await sweep(url=>url.endsWith('/rpc/claim_due_order_notifications_v1')?ok([]):assert.fail('unexpected '+url),{RECONCILIATION_ENABLED:'false'});
 assert.deepEqual(only.map(c=>c.url),['https://supabase.mock/rest/v1/rpc/claim_due_order_notifications_v1']);
});
