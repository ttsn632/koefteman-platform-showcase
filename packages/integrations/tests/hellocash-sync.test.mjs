// HelloCash module on the outbox (src/hellocashSync.ts): article push and deactivation, the deviation rule (never
// overwrite a change made in HelloCash), error handling per HelloCash answer, and the periodic check. Fake store and
// fake HelloCash client; no database, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {load} from './load.mjs';

const {HelloCashError}=await load('hellocash.ts');
const {helloCashHandlers,checkDeviations,errorResult}=await load('hellocashSync.ts');
const T='tenant-1',P='product-1';
const article=(over={})=>({id:101,name:'Köfte im Brot',code:'K1',ean:'',grossSellingPrice:9.9,taxRate:19,status:'active',categoryId:7,
 takeAwayPriceDiffers:true,takeAwayGrossSellingPrice:8.5,takeAwayTaxRate:7,updatedAt:'2026-10-20T08:00:00Z',...over});
const BASELINE={name:'Köfte im Brot',takeAwayGrossCents:850,takeAwayTaxRate:7,categoryId:'7',status:'active'};
const context=(over={})=>({product:{id:P,name:'Köfte im Brot',grossCents:850,taxRate:'7.00',categoryId:'c1',sku:'K1',ean:null},
 category:{id:'c1',name:'Köfte'},categoryExternalId:'7',
 mapping:{externalId:'101',syncStatus:'pending',metadata:{baseline:BASELINE,remoteUpdatedAt:'2026-10-20T08:00:00Z'}},...over});
const job=(over={})=>({id:'job-1',tenantId:T,provider:'hellocash',kind:'article.push',subjectType:'product',subjectId:P,payload:{},attempts:1,maxAttempts:8,leaseToken:'l',...over});

function setup({ctx=context(),remote=article(),client:overrides={},connected=true}={}){
 const calls=[],records=[],rejected=[],categories=[];
 const client={
  getArticle:async id=>{calls.push(['get',String(id)]);return typeof remote==='function'?remote():remote},
  updateArticle:async(id,change)=>{calls.push(['put',String(id),change]);const r=typeof remote==='function'?remote():remote;return {...r,...(change.name?{name:change.name}:{}),
   ...(change.take_away_gross_selling_price!==undefined?{takeAwayPriceDiffers:true,takeAwayGrossSellingPrice:change.take_away_gross_selling_price,takeAwayTaxRate:change.take_away_tax_rate}:{}),
   ...(change.category_id!==undefined?{categoryId:change.category_id}:{}),...(change.status?{status:change.status}:{}),updatedAt:'2026-10-20T12:00:00Z'}},
  listCategories:async()=>{calls.push(['categories']);return [{id:7,name:'Köfte',status:'active'},{id:8,name:'Getränke',status:'active'}]},
  createCategory:async name=>{calls.push(['createCategory',name]);return {id:30,name,status:'active'}},
  ...overrides};
 const store={
  articleContext:async()=>ctx,
  recordArticle:async(tenant,product,external,state,data)=>{records.push({tenant,product,external,state,...data});return true},
  recordCategory:async(tenant,category,external,name)=>{categories.push([category,external,name]);return external},
  tokenRejected:async tenant=>{rejected.push(tenant)}};
 const handlers=helloCashHandlers({clientFor:async()=>connected?client:null,store});
 return {handlers,calls,records,rejected,categories};
}
const fail=(kind,status,code='x',retry=null,fields=[])=>async()=>{throw new HelloCashError(kind,status,code,retry,fields)};

test('push: nothing differs -> no write, the read state becomes the baseline',async()=>{
 const s=setup();
 const r=await s.handlers['article.push'](job());
 assert.equal(r.outcome,'skipped');
 assert.deepEqual(s.calls,[['get','101']]);
 assert.deepEqual(s.records,[{tenant:T,product:P,external:'101',state:'synced',baseline:BASELINE,remoteUpdatedAt:'2026-10-20T08:00:00Z'}]);
});

test('push: only the changed fields go out; the answer becomes the new baseline',async()=>{
 const s=setup({ctx:context({product:{...context().product,name:'Köfte XL',grossCents:950}})});
 const r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.detail.fields],['succeeded',['name','takeAwayGrossCents']]);
 assert.deepEqual(s.calls[1],['put','101',{name:'Köfte XL',take_away_price_differs:true,take_away_gross_selling_price:9.5,take_away_tax_rate:7,take_away_net_selling_price:8.8785}]);
 assert.deepEqual(s.records[0],{tenant:T,product:P,external:'101',state:'synced',remoteUpdatedAt:'2026-10-20T12:00:00Z',
  baseline:{name:'Köfte XL',takeAwayGrossCents:950,takeAwayTaxRate:7,categoryId:'7',status:'active'}});
});

test('push: HelloCash changed one of our fields since the last push -> no write, deviation, the job waits for a human',async()=>{
 const s=setup({ctx:context({product:{...context().product,grossCents:950}}),remote:article({takeAwayGrossSellingPrice:8.9,updatedAt:'2026-10-20T10:00:00Z'})});
 const r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.errorCode,r.detail.fields],['held','deviation',['takeAwayGrossCents']]);
 assert.ok(!s.calls.some(c=>c[0]==='put'),'overwrote a change made in HelloCash');
 assert.equal(s.records[0].state,'deviation');
 assert.deepEqual(s.records[0].deviation.remote,{...BASELINE,takeAwayGrossCents:890});
 assert.deepEqual(s.records[0].deviation.fields,['takeAwayGrossCents']);
 assert.equal(s.records[0].deviation.remoteUpdatedAt,'2026-10-20T10:00:00Z');
});

test('push: HelloCash already holds what we want (someone typed the same change) -> synced, no deviation',async()=>{
 const s=setup({ctx:context({product:{...context().product,grossCents:890}}),remote:article({takeAwayGrossSellingPrice:8.9,updatedAt:'2026-10-20T10:00:00Z'})});
 assert.equal((await s.handlers['article.push'](job())).outcome,'skipped');
 assert.equal(s.records[0].state,'synced');
});

test('push: a field we do not manage (category of a product without category) is no deviation',async()=>{
 const s=setup({ctx:context({product:{...context().product,categoryId:null,name:'Neu'},category:null,categoryExternalId:null}),
  remote:article({categoryId:9,updatedAt:'2026-10-20T10:00:00Z'})});
 const r=await s.handlers['article.push'](job());
 assert.equal(r.outcome,'succeeded');
 assert.deepEqual(s.calls[1],['put','101',{name:'Neu'}]);
});

test('push: an archived product is treated like a hidden one: its article inactive in HelloCash stays inactive (archive, migration 202611030401)',async()=>{
 const archived=context({product:{...context().product,name:'Köfte alt',isArchived:true}});
 const s=setup({ctx:archived,remote:article({status:'inactive'})});
 const r=await s.handlers['article.push'](job());
 assert.equal(r.outcome,'succeeded');
 assert.deepEqual(s.calls[1],['put','101',{name:'Köfte alt'}],'the name goes out, the status does not');
 const same=setup({ctx:context({product:{...context().product,isArchived:true}}),remote:article({status:'inactive'})});
 assert.equal((await same.handlers['article.push'](job())).outcome,'skipped','nothing to push: never set active again');
 assert.ok(!same.calls.some(c=>c[0]==='put'));
});

test('push: a coming-soon product ("Bald verfügbar", migration 202611032001) goes out inactive, so the till does not sell it before its day, and leaves the coming-soon marker',async()=>{
 const soon=context({product:{...context().product,comingSoon:true}});
 const s=setup({ctx:soon});
 const r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.detail.fields],['succeeded',['status']]);
 assert.deepEqual(s.calls[1],['put','101',{status:'inactive'}]);
 assert.deepEqual([s.records[0].baseline.status,s.records[0].remoteUpdatedAt,s.records[0].comingSoonInactive],['inactive','2026-10-20T12:00:00Z',true]);
 const same=setup({ctx:soon,remote:article({status:'inactive'})});
 assert.equal((await same.handlers['article.push'](job())).outcome,'skipped','already inactive: nothing to push');
 assert.ok(!('comingSoonInactive' in same.records[0]),'inactive at the till before, not by our push: no marker');
});

const INACTIVE={...BASELINE,status:'inactive'};
const pushedInactive=(marker={baseline:INACTIVE,remoteUpdatedAt:'2026-10-20T12:00:00+00:00'})=>context({mapping:{externalId:'101',syncStatus:'pending',
 metadata:{baseline:INACTIVE,remoteUpdatedAt:'2026-10-20T12:00:00+00:00',...(marker?{comingSoonInactive:marker}:{})}}});

test('push: from its day on, an article our push set inactive for coming soon and untouched since is set active without a click',async()=>{
 const s=setup({ctx:pushedInactive(),remote:article({status:'inactive',updatedAt:'2026-10-20T12:00:00Z'})});
 const r=await s.handlers['article.push'](job());
 assert.equal(r.outcome,'succeeded');
 assert.deepEqual(s.calls[1],['put','101',{status:'active'}]);
 assert.equal(s.records[0].state,'synced');
 assert.ok(!('comingSoonInactive' in s.records[0]),'the marker is used up');
 const later=setup({ctx:{...pushedInactive(),product:{...context().product,name:'Spießbraten',comingSoon:true}},remote:article({status:'inactive',updatedAt:'2026-10-20T12:00:00Z'})});
 assert.equal((await later.handlers['article.push'](job())).outcome,'succeeded','still coming soon, renamed');
 assert.deepEqual([later.calls[1],later.records[0].comingSoonInactive],[['put','101',{name:'Spießbraten'}],true],'the marker follows our own later push');
});

test('push: without the coming-soon marker an article inactive in HelloCash is held for a human, as every reactivation',async()=>{
 const s=setup({ctx:pushedInactive(null),remote:article({status:'inactive',updatedAt:'2026-10-20T12:00:00Z'})});
 const r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.errorCode],['held','deviation']);
 assert.ok(!s.calls.some(c=>c[0]==='put'),'never set active on its own');
 assert.equal(s.records[0].deviation.origin,'inactive');
 const ctx=pushedInactive(null);
 const approved=setup({ctx:{...ctx,mapping:{...ctx.mapping,metadata:{...ctx.mapping.metadata,reactivate:true}}},remote:article({status:'inactive',updatedAt:'2026-10-20T12:00:00Z'})});
 assert.equal((await approved.handlers['article.push'](job())).outcome,'succeeded');
 assert.deepEqual(approved.calls[1],['put','101',{status:'active'}],'after "Unseren Stand übertragen"');
});

test('push: an article changed at the till after the coming-soon push is held, marker or not',async()=>{
 for(const remote of [article({status:'inactive',updatedAt:'2026-10-25T09:00:00Z'}),article({status:'inactive',name:'Spieß (Kasse)',updatedAt:'2026-10-20T12:00:00Z'})]){
  const s=setup({ctx:pushedInactive(),remote});
  const r=await s.handlers['article.push'](job());
  assert.deepEqual([r.outcome,r.errorCode],['held','deviation']);
  assert.ok(!s.calls.some(c=>c[0]==='put'),'set active although HelloCash changed it');
  assert.equal(s.records[0].deviation.origin,'inactive');
 }
});

test('push: a link in deviation, a deleted or unlinked product, a missing connection',async()=>{
 let s=setup({ctx:context({mapping:{...context().mapping,syncStatus:'deviation'}})});
 assert.deepEqual([(await s.handlers['article.push'](job())).outcome,s.calls.length],['held',0]);
 s=setup({ctx:context({product:null})});
 assert.equal((await s.handlers['article.push'](job())).outcome,'skipped');
 s=setup({ctx:context({mapping:null})});
 assert.equal((await s.handlers['article.push'](job())).outcome,'skipped');
 s=setup({connected:false});
 const r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.errorCode,r.pauseTenant],['deferred','not_connected',true]);
});

test('push: a category without link is linked by name, or created, before the article moves into it',async()=>{
 let s=setup({ctx:context({categoryExternalId:null}),remote:article({categoryId:null})});
 await s.handlers['article.push'](job());
 assert.deepEqual(s.categories,[['c1','7','Köfte']]);
 assert.deepEqual(s.calls.at(-1),['put','101',{category_id:7}]);
 s=setup({ctx:context({categoryExternalId:null,category:{id:'c9',name:'Suppen'}}),remote:article({categoryId:null})});
 await s.handlers['article.push'](job());
 assert.deepEqual(s.calls.filter(c=>c[0]==='createCategory'),[['createCategory','Suppen']]);
 assert.deepEqual(s.categories,[['c9','30','Suppen']]);
 assert.deepEqual(s.calls.at(-1),['put','101',{category_id:30}]);
});

test('push errors: rate limit and rejected token pause the restaurant, outages retry, the rest stops with a reason',async()=>{
 const product={...context().product,name:'Neu'};
 let s=setup({ctx:context({product}),client:{getArticle:fail('rate_limited',429,'rate_limited',17)}});
 let r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.retryAfterSeconds,r.pauseTenant],['deferred',17,true]);
 s=setup({ctx:context({product}),client:{getArticle:fail('unauthorized',401,'unauthorized')}});
 r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.errorCode,r.pauseTenant,s.rejected],['deferred','token_invalid',true,[T]]);
 s=setup({ctx:context({product}),client:{getArticle:fail('unavailable',503,'http_503')}});
 assert.equal((await s.handlers['article.push'](job())).outcome,'retry');
 s=setup({ctx:context({product}),client:{getArticle:fail('not_found',404,'not_found')}});
 r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.errorCode,s.records[0].state],['failed','remote_missing','error']);
 s=setup({ctx:context({product}),client:{updateArticle:fail('forbidden',403,'forbidden')}});
 r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.errorCode,r.detail.scope],['failed','forbidden','articles:write']);
 assert.match(r.message,/articles:write/);
 s=setup({ctx:context({product}),client:{updateArticle:fail('validation',422,'invalid_tax_rate',null,['take_away_tax_rate'])}});
 r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.errorCode,r.detail.fields],['failed','validation:invalid_tax_rate',['take_away_tax_rate']]);
 s=setup({ctx:context({categoryExternalId:null}),client:{listCategories:fail('forbidden',403,'forbidden')}});
 assert.equal((await s.handlers['article.push'](job())).detail.scope,'article_categories:read');
 assert.equal(errorResult(new Error('boom')).outcome,'retry');
});

test('push stopped for good: the link turns error with the reason (permanent error or last retry); retries and pauses leave it',async()=>{
 const product={...context().product,name:'Neu'};
 let s=setup({ctx:context({product}),client:{updateArticle:fail('forbidden',403,'forbidden')}});
 let r=await s.handlers['article.push'](job());
 assert.deepEqual(s.records,[{tenant:T,product:P,external:'101',state:'error',error:r.message}]);
 assert.match(s.records[0].error,/articles:write/);
 s=setup({ctx:context({product}),client:{updateArticle:fail('validation',422,'invalid_tax_rate',null,['take_away_tax_rate'])}});
 r=await s.handlers['article.push'](job());
 assert.deepEqual([s.records.length,s.records[0].state,s.records[0].error],[1,'error',r.message]);
 s=setup({ctx:context({product}),client:{getArticle:fail('not_found',404,'not_found')}});
 await s.handlers['article.push'](job());
 assert.deepEqual(s.records.map(x=>[x.state,x.error]),[['error','Den verknüpften Artikel gibt es in HelloCash nicht mehr.']]);
 s=setup({ctx:context({product}),client:{getArticle:fail('unavailable',503,'http_503')}});
 assert.equal((await s.handlers['article.push'](job({attempts:3,maxAttempts:8}))).outcome,'retry');
 assert.equal(s.records.length,0,'a retry that comes again is no error yet');
 r=await s.handlers['article.push'](job({attempts:8,maxAttempts:8}));
 assert.deepEqual([r.outcome,s.records.length,s.records[0].state,s.records[0].error],['retry',1,'error',r.message]);
 assert.doesNotMatch(r.message,/automatisch/,'the last attempt promises no further retry');
 assert.match(r.message,/abgebrochen.*Bitte erneut versuchen/);
 s=setup({ctx:context({product}),client:{getArticle:fail('unavailable',503,'http_503')}});
 r=await s.handlers['article.push'](job({attempts:3,maxAttempts:8}));
 assert.match(r.message,/automatisch erneut/,'an earlier attempt still says it retries');
 s=setup({client:{getArticle:fail('network',null,'timeout')}});
 r=await s.handlers['article.deactivate'](job({kind:'article.deactivate',payload:{externalId:'101'},attempts:8,maxAttempts:8}));
 assert.deepEqual([r.outcome,/automatisch/.test(r.message)],['retry',false]);
 s=setup({ctx:context({product}),client:{getArticle:async()=>{throw new Error('boom')}}});
 r=await s.handlers['article.push'](job({attempts:8,maxAttempts:8}));
 assert.match(r.message,/^Unerwarteter Fehler.*abgebrochen/);
 s=setup({ctx:context({product}),client:{getArticle:fail('rate_limited',429,'rate_limited',30)}});
 await s.handlers['article.push'](job({attempts:8,maxAttempts:8}));
 assert.equal(s.records.length,0,'a deferred job is not stopped');
});

// Guard (report "Speisen wieder da", option 5): an article inactive in HelloCash is never set active again by the sync.
const INACTIVE_BASELINE={...BASELINE,status:'inactive'};
test('guard: inactive in HelloCash, baseline already inactive (no new updated_at) -> no write, held as deviation origin inactive',async()=>{
 const s=setup({ctx:context({mapping:{externalId:'101',syncStatus:'synced',metadata:{baseline:INACTIVE_BASELINE,remoteUpdatedAt:'2026-10-20T08:00:00Z'}}}),
  remote:article({status:'inactive'})});
 const r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.errorCode,r.detail.fields],['held','deviation',['status']]);
 assert.match(r.message,/nicht automatisch wieder aktiviert/);
 assert.ok(!s.calls.some(c=>c[0]==='put'),'reactivated an article that is inactive in HelloCash');
 assert.deepEqual([s.records.length,s.records[0].state,s.records[0].deviation.origin,s.records[0].deviation.fields,s.records[0].deviation.remote.status],
  [1,'deviation','inactive',['status'],'inactive']);
});

test('guard: our own change (price) does not carry a reactivation along; HelloCash switched it off since the push -> held, nothing written',async()=>{
 let s=setup({ctx:context({product:{...context().product,grossCents:950},mapping:{externalId:'101',syncStatus:'pending',metadata:{baseline:INACTIVE_BASELINE,remoteUpdatedAt:'2026-10-20T08:00:00Z'}}}),
  remote:article({status:'inactive'})});
 let r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.detail.fields,s.calls.filter(c=>c[0]==='put').length],['held',['status'],0]);
 s=setup({remote:article({status:'inactive',updatedAt:'2026-10-21T08:00:00Z'})});
 r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.detail.fields,s.records[0].deviation.origin,s.calls.filter(c=>c[0]==='put').length],['held',['status'],'inactive',0]);
});

test('guard: an owner\'s explicit decision (reactivate approval on the link) sets the article active once',async()=>{
 const approved={externalId:'101',syncStatus:'pending',metadata:{baseline:INACTIVE_BASELINE,remoteUpdatedAt:'2026-10-20T08:00:00Z',reactivate:true}};
 let s=setup({ctx:context({mapping:approved}),remote:article({status:'inactive'})});
 let r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.detail.fields],['succeeded',['status']]);
 assert.deepEqual(s.calls[1],['put','101',{status:'active'}]);
 assert.deepEqual([s.records[0].state,s.records[0].baseline.status],['synced','active']);
 // HelloCash changed the article again after the decision: the approval does not cover that, a human decides again.
 s=setup({ctx:context({mapping:approved}),remote:article({status:'inactive',name:'Köfte alt',updatedAt:'2026-10-22T08:00:00Z'})});
 r=await s.handlers['article.push'](job());
 assert.deepEqual([r.outcome,r.detail.fields,s.calls.filter(c=>c[0]==='put').length],['held',['name'],0]);
});

test('guard: hidden in the shop stays active in HelloCash (no status change sent for an active article)',async()=>{
 const s=setup({ctx:context({product:{...context().product,isAvailable:false}})});
 assert.equal((await s.handlers['article.push'](job())).outcome,'skipped');
 assert.ok(!s.calls.some(c=>c[0]==='put'));
});

test('deactivate: the article of a deleted product goes inactive, an inactive or missing one is left alone',async()=>{
 const deactivate=job({kind:'article.deactivate',payload:{externalId:'101',name:'Köfte im Brot'}});
 let s=setup();
 assert.equal((await s.handlers['article.deactivate'](deactivate)).outcome,'succeeded');
 assert.deepEqual(s.calls,[['get','101'],['put','101',{status:'inactive'}]]);
 s=setup({remote:article({status:'inactive'})});
 assert.equal((await s.handlers['article.deactivate'](deactivate)).outcome,'skipped');
 s=setup({client:{getArticle:fail('not_found',404,'not_found')}});
 assert.equal((await s.handlers['article.deactivate'](deactivate)).outcome,'skipped');
 s=setup();
 assert.equal((await s.handlers['article.deactivate'](job({kind:'article.deactivate',payload:{externalId:'x'}}))).outcome,'failed');
});

test('periodic check: unchanged -> checked; changed in our fields -> deviation; token, rate limit and missing article handled',async()=>{
 const due=(over={})=>({tenantId:T,productId:P,externalId:'101',baseline:BASELINE,remoteUpdatedAt:'2026-10-20T08:00:00Z',managesCategory:true,...over});
 let s=setup();
 const store={recordArticle:async(...a)=>{s.records.push(a);return true},tokenRejected:async t=>s.rejected.push(t)};
 const clientWith=get=>async()=>({getArticle:get});
 let r=await checkDeviations({clientFor:clientWith(async()=>article()),store,due:[due()]});
 assert.deepEqual(r,{checked:1,deviations:0,errors:0});
 assert.equal(s.records[0][3],'checked');
 assert.deepEqual(s.records[0][4].expected,{baseline:BASELINE,remoteUpdatedAt:'2026-10-20T08:00:00Z'},'the check names the state it compared against');
 s.records.length=0;
 r=await checkDeviations({clientFor:clientWith(async()=>article({name:'Kasse',updatedAt:'2026-10-21T00:00:00Z'})),store,due:[due()]});
 assert.deepEqual([r.deviations,s.records[0][3],s.records[0][4].deviation.fields],[1,'deviation',['name']]);
 s.records.length=0;
 r=await checkDeviations({clientFor:clientWith(async()=>article({categoryId:9,updatedAt:'2026-10-21T00:00:00Z'})),store,due:[due({managesCategory:false})]});
 assert.deepEqual([r.deviations,s.records[0][3]],[0,'checked']);
 let reads=0;
 r=await checkDeviations({clientFor:clientWith(async()=>{reads++;throw new HelloCashError('unauthorized',401,'unauthorized')}),store,due:[due(),due({productId:'p2'}),due({tenantId:'t2'})]});
 assert.deepEqual([reads,s.rejected,r.errors],[2,[T,'t2'],2]);
 reads=0;
 r=await checkDeviations({clientFor:clientWith(async()=>{reads++;throw new HelloCashError('rate_limited',429,'rate_limited',30)}),store,due:[due(),due({productId:'p2'})]});
 assert.equal(reads,1);
 s.records.length=0;
 await checkDeviations({clientFor:clientWith(fail('not_found',404,'not_found')),store,due:[due()]});
 assert.equal(s.records[0][3],'error');
 assert.deepEqual(s.records[0][4].expected,{baseline:BASELINE,remoteUpdatedAt:'2026-10-20T08:00:00Z'});
 r=await checkDeviations({clientFor:async()=>null,store,due:[due()]});
 assert.deepEqual(r,{checked:0,deviations:0,errors:0});
});

test('periodic check: a deviation the store refuses (a push moved the link on meanwhile) is not counted',async()=>{
 const records=[];
 const store={recordArticle:async(...a)=>{records.push(a);return false},tokenRejected:async()=>{}};
 const r=await checkDeviations({clientFor:async()=>({getArticle:async()=>article({name:'Köfte XL',updatedAt:'2026-10-21T00:00:00Z'})}),store,
  due:[{tenantId:T,productId:P,externalId:'101',baseline:BASELINE,remoteUpdatedAt:'2026-10-20T08:00:00Z',managesCategory:true}]});
 assert.deepEqual([r.deviations,r.checked,records[0][3]],[0,1,'deviation']);
});
