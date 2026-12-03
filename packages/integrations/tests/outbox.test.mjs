// Integration outbox runner (src/outbox.ts): provider-neutral. Jobs run one after the other through the handler of
// their kind; a paused restaurant's remaining jobs are handed back without counting; a throwing handler is retried;
// the time budget hands remaining jobs back. Fake store, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {runOutbox}=await load('outbox.ts');
const job=(id,tenantId='t1',kind='article.push')=>({id,tenantId,provider:'x',kind,subjectType:'product',subjectId:id,payload:{},attempts:1,maxAttempts:8,leaseToken:'l-'+id});
function store(jobs){
 const finished=[];let limit;
 return {finished,limit:()=>limit,claim:async n=>{limit=n;return jobs},finish:async(j,r)=>{finished.push([j.id,r]);return r.outcome}};
}

test('each claimed job goes to the handler of its kind, in order, and is finished with its result',async()=>{
 const s=store([job('a'),job('b',undefined,'article.deactivate')]),seen=[];
 const run=await runOutbox({store:s,limit:7,handlers:{
  'article.push':async j=>{seen.push(j.id);return {outcome:'succeeded'}},
  'article.deactivate':async j=>{seen.push(j.id);return {outcome:'skipped',message:'nichts zu tun'}}}});
 assert.equal(s.limit(),7);
 assert.deepEqual(seen,['a','b']);
 assert.deepEqual(s.finished,[['a',{outcome:'succeeded'}],['b',{outcome:'skipped',message:'nichts zu tun'}]]);
 assert.deepEqual(run,{claimed:2,outcomes:{succeeded:1,skipped:1}});
});

test('a paused restaurant: its remaining jobs are deferred with the same wait, other restaurants go on',async()=>{
 const s=store([job('a','t1'),job('b','t1'),job('c','t2')]),seen=[];
 await runOutbox({store:s,handlers:{'article.push':async j=>{seen.push(j.id);
  return j.id==='a'?{outcome:'deferred',errorCode:'rate_limited',message:'bremst',retryAfterSeconds:17,pauseTenant:true}:{outcome:'succeeded'}}}});
 assert.deepEqual(seen,['a','c']);
 assert.deepEqual(s.finished[1],['b',{outcome:'deferred',errorCode:'rate_limited',message:'bremst',retryAfterSeconds:17}]);
 assert.equal(s.finished[2][1].outcome,'succeeded');
});

test('a throwing handler is a temporary error; an unknown kind fails; the error text never reaches the store',async()=>{
 const s=store([job('a'),job('b','t1','receipt.create')]);
 const run=await runOutbox({store:s,handlers:{'article.push':async()=>{throw new TypeError('token=secret')}}});
 assert.deepEqual([s.finished[0][1].outcome,s.finished[0][1].errorCode,s.finished[0][1].detail],['retry','handler_error',{errorName:'TypeError'}]);
 assert.doesNotMatch(JSON.stringify(s.finished),/secret/);
 assert.deepEqual([s.finished[1][1].outcome,s.finished[1][1].errorCode],['failed','unknown_kind']);
 assert.deepEqual(run.outcomes,{retry:1,failed:1});
 assert.match(s.finished[0][1].message,/automatisch erneut/);
 const last=store([{...job('c'),attempts:8}]);
 await runOutbox({store:last,handlers:{'article.push':async()=>{throw new TypeError('x')}}});
 assert.doesNotMatch(last.finished[0][1].message,/automatisch/,'the last attempt promises no further retry');
});

test('after the time budget the remaining jobs are handed back at once',async()=>{
 const s=store([job('a'),job('b')]);
 let calls=0;
 await runOutbox({store:s,deadline:Date.now()-1,handlers:{'article.push':async()=>{calls++;return {outcome:'succeeded'}}}});
 assert.equal(calls,0);
 assert.deepEqual(s.finished.map(([id,r])=>[id,r.outcome,r.errorCode,r.retryAfterSeconds]),[['a','deferred','time_budget',1],['b','deferred','time_budget',1]]);
});

test('nothing due: no handler runs',async()=>{
 const run=await runOutbox({store:store([]),handlers:{}});
 assert.deepEqual(run,{claimed:0,outcomes:{}});
});
