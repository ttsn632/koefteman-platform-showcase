// Z-Bericht from HelloCash (src/hellocashZReports.ts, docs/BELEGE.md "Z-Berichte aus HelloCash"): when the day's run is
// due (from 06:00 Berlin time, once a day: the database claims each tenant's day once), which days it reads, and that
// each closing is handed on at most once. HelloCash mocked, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {zReportRunDate,zReportWindow,zReportDate,berlinDateHour,collectZReports,zReportFailure,zReportSkipped,ZReportRejected,Z_REPORT_MAX_PER_RUN}=await load('hellocashZReports.ts');
const {HelloCashError}=await load('hellocash.ts');

test('the run is due from 06:00 Berlin time, for that Berlin day; earlier ticks run nothing (winter and summer time)',()=>{
 // Winter (UTC+1): 04:59 UTC is 05:59 Berlin, 05:00 UTC is 06:00.
 assert.equal(zReportRunDate(new Date('2026-11-13T04:59:59Z')),null);
 assert.equal(zReportRunDate(new Date('2026-11-13T05:00:00Z')),'2026-11-13');
 assert.equal(zReportRunDate(new Date('2026-11-13T22:59:00Z')),'2026-11-13');
 // 23:00 UTC is already the next Berlin day, before 06:00: nothing.
 assert.equal(zReportRunDate(new Date('2026-11-13T23:00:00Z')),null);
 // Summer (UTC+2): 04:00 UTC is 06:00 Berlin.
 assert.equal(zReportRunDate(new Date('2026-07-01T03:59:00Z')),null);
 assert.equal(zReportRunDate(new Date('2026-07-01T04:00:00Z')),'2026-07-01');
 assert.deepEqual(berlinDateHour(new Date('2026-03-29T01:30:00Z')),{date:'2026-03-29',hour:3},'the night of the switch to summer time');
});

test('every 5-minute tick of a day names the same run date: one run per day once the database claimed it',()=>{
 const days=new Set();
 for(let t=Date.parse('2026-11-12T23:00:00Z');t<Date.parse('2026-11-13T23:00:00Z');t+=5*60*1000){const d=zReportRunDate(new Date(t));if(d)days.add(d)}
 assert.deepEqual([...days],['2026-11-13']);
});

test('the window starts at the day of the last stored closing (or yesterday), at most 31 days back, and ends today',()=>{
 assert.deepEqual(zReportWindow('2026-11-13',null),{from:'2026-11-12',to:'2026-11-13'});
 assert.deepEqual(zReportWindow('2026-11-13','2026-11-12T22:41:07Z'),{from:'2026-11-12',to:'2026-11-13'});
 assert.deepEqual(zReportWindow('2026-11-13','2026-11-09T23:30:00Z'),{from:'2026-11-10',to:'2026-11-13'},'the Berlin date of the closing');
 assert.deepEqual(zReportWindow('2026-11-13','2026-01-01T12:00:00Z'),{from:'2026-10-13',to:'2026-11-13'});
 assert.equal(zReportDate('2026-11-12T23:30:00Z'),'2026-11-13');
});

function hellocash(closings){
 const calls=[];
 return {calls,client:{
  async listDailyReports(range){calls.push(['list',range]);return closings.map(({id,number,closedAt})=>({id,number,closedAt,grossSales:1,currency:'EUR'}))},
  async getDailyReport(number){calls.push(['get',number]);const c=closings.filter(x=>x.number===number).at(-1);return {...c,totals:{gross:1,subTotalGross:1,discount:0,cancellationsGross:0},vat:[],payments:[],cancellations:[]}},
 }};
}

test('each closing is handed on once, oldest first; closings already stored are not read again',async()=>{
 const h=hellocash([{id:3,number:12,closedAt:'2026-11-12T22:00:00Z'},{id:2,number:11,closedAt:'2026-11-11T22:00:00Z'},{id:1,number:10,closedAt:'2026-11-10T22:00:00Z'}]);
 const stored=[];
 const run=await collectZReports(h.client,{tenantId:'t',lastClosedAt:'2026-11-10T22:00:00Z',knownReportIds:[1]},'2026-11-13',async r=>{stored.push(r.number);return 'stored'});
 assert.deepEqual(stored,[11,12]);
 assert.deepEqual(run,{stored:2,duplicates:0,skipped:[],remaining:0});
 assert.deepEqual(h.calls[0],['list',{from:'2026-11-10',to:'2026-11-13'}]);
 assert.deepEqual(h.calls.filter(c=>c[0]==='get').map(c=>c[1]),[11,12],'the known closing is not even fetched');
 // The same morning again (a second Worker, a retry): the store answers duplicate, nothing new.
 const again=await collectZReports(h.client,{tenantId:'t',lastClosedAt:'2026-11-12T22:00:00Z',knownReportIds:[1,2,3]},'2026-11-13',async()=>assert.fail('nothing to store'));
 assert.deepEqual(again,{stored:0,duplicates:0,skipped:[],remaining:0});
 const raced=await collectZReports(h.client,{tenantId:'t',lastClosedAt:null,knownReportIds:[]},'2026-11-13',async()=>'duplicate');
 assert.equal(raced.duplicates,3);
});

test('a number that now belongs to a newer closing (sequence reset) is skipped, not stored under the wrong closing',async()=>{
 const h=hellocash([{id:50,number:1,closedAt:'2026-11-11T22:00:00Z'},{id:51,number:1,closedAt:'2026-11-12T22:00:00Z'}]);
 const stored=[];
 const run=await collectZReports(h.client,{tenantId:'t',lastClosedAt:null,knownReportIds:[]},'2026-11-13',async r=>{stored.push(r.id);return 'stored'});
 assert.deepEqual(stored,[51]);
 assert.deepEqual(run.skipped,[{id:50,number:1,code:'number_reused'}]);
});

test('a malformed closing or one store rejects is skipped with its code, the closings after it still go through',async()=>{
 const h=hellocash([{id:1,number:10,closedAt:'2026-11-10T22:00:00Z'},{id:2,number:11,closedAt:'2026-11-11T22:00:00Z'},{id:3,number:12,closedAt:'2026-11-12T22:00:00Z'}]);
 const read=h.client.getDailyReport;
 h.client.getDailyReport=async n=>{if(n===10)throw new HelloCashError('invalid_response',200,'invalid_daily_report');return read(n)};
 const stored=[];
 const run=await collectZReports(h.client,{tenantId:'t',lastClosedAt:null,knownReportIds:[]},'2026-11-13',async r=>{if(r.id===2)throw new ZReportRejected('render_failed');stored.push(r.id);return 'stored'});
 assert.deepEqual(stored,[3]);
 assert.deepEqual(run,{stored:1,duplicates:0,skipped:[{id:1,number:10,code:'invalid_daily_report'},{id:2,number:11,code:'render_failed'}],remaining:0});
 const skipped=zReportSkipped(run.skipped);
 assert.deepEqual([skipped.code,skipped.retry],['closings_skipped',false]);
 assert.match(skipped.message,/Tagesabschluss Nr\. 10, 11\./);
 assert.equal(zReportSkipped([]),null);
});

test('HelloCash not reachable or cut off, a refused token or a store outage end the run instead of skipping closings',async()=>{
 for(const error of [new HelloCashError('invalid_response',200,'invalid_json'),new HelloCashError('invalid_response',200,'invalid_envelope'),
  new HelloCashError('invalid_response',200,'too_many_pages'),new HelloCashError('not_found',404,'not_found'),new HelloCashError('unavailable',503,'http_503'),new HelloCashError('network',0,'timeout'),new HelloCashError('rate_limited',429,'rate_limited'),
  new HelloCashError('unauthorized',401,'unauthorized'),new HelloCashError('forbidden',403,'forbidden')]){
  const h=hellocash([{id:1,number:10,closedAt:'2026-11-10T22:00:00Z'},{id:2,number:11,closedAt:'2026-11-11T22:00:00Z'}]);
  h.client.getDailyReport=async()=>{throw error};
  await assert.rejects(collectZReports(h.client,{tenantId:'t',lastClosedAt:null,knownReportIds:[]},'2026-11-13',async()=>'stored'),e=>e===error,error.code);
 }
 const h=hellocash([{id:1,number:10,closedAt:'2026-11-10T22:00:00Z'},{id:2,number:11,closedAt:'2026-11-11T22:00:00Z'}]);
 const stored=[];
 await assert.rejects(collectZReports(h.client,{tenantId:'t',lastClosedAt:null,knownReportIds:[]},'2026-11-13',async r=>{stored.push(r.id);throw new Error('storage down')}),/storage down/);
 assert.deepEqual(stored,[1],'the run stops at the first closing; it is taken again later');
 const skipped=[];
 const mixed=hellocash([{id:1,number:10,closedAt:'2026-11-10T22:00:00Z'},{id:2,number:11,closedAt:'2026-11-11T22:00:00Z'}]);
 mixed.client.getDailyReport=async n=>{throw n===10?new HelloCashError('invalid_response',200,'invalid_daily_report'):new HelloCashError('unavailable',503,'http_503')};
 await assert.rejects(collectZReports(mixed.client,{tenantId:'t',lastClosedAt:null,knownReportIds:[]},'2026-11-13',async()=>'stored',skipped),/http_503/);
 assert.deepEqual(skipped,[{id:1,number:10,code:'invalid_daily_report'}],'the caller still knows the closing skipped before the outage');
 const both=zReportSkipped(skipped,{code:'hellocash_unavailable',retry:true,message:'HelloCash war gerade nicht erreichbar.'});
 assert.deepEqual([both.code,both.retry],['hellocash_unavailable',true]);
 assert.match(both.message,/^HelloCash war gerade nicht erreichbar\. Nicht als Z-Bericht abgelegt: Tagesabschluss Nr\. 10\./);
 assert.equal(zReportSkipped([],null),null);
});

test('at most 20 closings per run; the rest follow the next morning',async()=>{
 const h=hellocash(Array.from({length:25},(_,i)=>({id:i+1,number:i+1,closedAt:`2026-11-${String(10+Math.floor(i/10)).padStart(2,'0')}T${String(10+i%10).padStart(2,'0')}:00:00Z`})));
 const run=await collectZReports(h.client,{tenantId:'t',lastClosedAt:null,knownReportIds:[]},'2026-11-13',async()=>'stored');
 assert.equal(run.stored,Z_REPORT_MAX_PER_RUN);
 assert.equal(run.remaining,5);
});

test('failures: a missing reports:read scope or a rejected token wait for a human, outages retry within the day',()=>{
 assert.deepEqual(zReportFailure(new HelloCashError('forbidden',403,'forbidden')).code,'hellocash_forbidden');
 assert.match(zReportFailure(new HelloCashError('forbidden',403,'forbidden')).message,/reports:read/);
 assert.equal(zReportFailure(new HelloCashError('forbidden',403,'forbidden')).retry,false);
 assert.equal(zReportFailure(new HelloCashError('unauthorized',401,'unauthorized')).retry,false);
 for(const e of [new HelloCashError('unavailable',503,'http_503'),new HelloCashError('network',0,'timeout'),new HelloCashError('rate_limited',429,'rate_limited',60)])
  assert.equal(zReportFailure(e).retry,true,e.kind);
 assert.deepEqual(zReportFailure(new Error('db')),{code:'store_failed',retry:true,message:zReportFailure(new Error('x')).message});
 assert.equal(zReportFailure(Object.assign(new Error('storage'),{status:503})).retry,true,'an outage of Storage or the database retries within the day');
 const refused=zReportFailure(Object.assign(new Error('storage'),{status:400}));
 assert.equal(refused.code,'store_refused');
 assert.equal(refused.retry,false,'a refusal does not change within the hour');
 assert.match(zReportFailure(new HelloCashError('validation',422,'demo_mode_not_supported')).message,/demo_mode_not_supported/);
});
